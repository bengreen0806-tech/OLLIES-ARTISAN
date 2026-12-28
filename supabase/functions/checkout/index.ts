import { cors, isAllowedOrigin, json, rateLimited, serve } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { orderingState } from '../_shared/schedule.ts';
import { inCategory, listCatalog, maxQuantity, shopCategory, stockCounts } from '../_shared/shop.ts';
import {
  EXTRA_FEE, EXTRA_FEE_MILES, FAR_FEE, FAR_FREE_OVER, FAR_MILES, MIN_ORDER, SMALL_ORDER_FEE, SMALL_ORDER_LIMIT,
  buyerAddress, deliveryDistance, readAddress, text
} from '../_shared/delivery.ts';

// POST { lines: [{ id, qty }], pickup: 'YYYY-MM-DD', type?, address?: { street, city, zip }, billing?: string, returnUrl, requestId? }
//   -> { url } for Square-hosted checkout.
// Ordering must be open and the date listed and before its cutoff; the listed type decides market pick-up vs delivery.
// Only shop items in stock can be ordered; prices always come from Square, never from the browser.
serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false }, 405);
  const state = orderingState();
  if (!state.ordering) return json({ ok: false, closed: true, error: 'Online ordering is paused right now.' }, 503);

  const d = await req.json().catch(() => null);
  const lines = Array.isArray(d?.lines) ? d.lines : [];
  const pickup = String(d?.pickup ?? '');
  if (!lines.length || lines.length > 40) return json({ ok: false, error: 'Empty cart' }, 400);
  // Totalled per item, so repeating a line can't get around the limits.
  const wanted = new Map<string, number>();
  for (const l of lines) {
    if (typeof l?.id !== 'string' || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 20) return json({ ok: false }, 400);
    wanted.set(l.id, (wanted.get(l.id) ?? 0) + l.qty);
  }
  if ([...wanted.values()].some(qty => qty > 20)) return json({ ok: false, error: 'The most you can order of one item is 20.' }, 400);

  const slot = state.schedule.find(s => s.date === pickup && (!d.type || s.type === d.type));
  if (!slot) return json({ ok: false, error: 'Orders for that date are closed. Please choose another date.' }, 400);
  const delivery = slot.type === 'delivery';

  const address = delivery ? readAddress(d.address) : null;
  if (typeof address === 'string') return json({ ok: false, error: address }, 400);

  if (await rateLimited(req, 'checkout', 20, 600)) return json({ ok: false, error: 'Too many tries. Please wait a few minutes.' }, 429);

  // Square sends the customer here after paying, so only our own site is accepted.
  let origin = 'https://www.olliespizzabakingco.com';
  try {
    const asked = new URL(String(d.returnUrl)).origin;
    if (isAllowedOrigin(asked)) origin = asked;
  } catch { /* keep the live site */ }
  const redirect = origin + '/preorder.html?order=thanks';
  const label = `${delivery ? 'Delivery' : 'Market pick-up'} ${pickup}`;

  try {
    const ids = [...wanted.keys()];
    const shop = inCategory(await listCatalog(), shopCategory()).items;
    const variations = new Map<string, any>(shop.flatMap(i => i.item_data.variations ?? []).map((v: any) => [v.id, v]));
    const prices = new Map<string, number>(ids.map(id => [id, Number(variations.get(id)?.item_variation_data?.price_money?.amount ?? 0)]));
    if (ids.some(id => !prices.get(id))) return json({ ok: false, error: 'Item unavailable' }, 400);
    const stock = await stockCounts(ids);
    if (ids.some(id => wanted.get(id)! > maxQuantity(variations.get(id), stock))) {
      return json({ ok: false, error: 'Sorry, we don’t have that many left. Please refresh the page and check your cart.' }, 400);
    }
    const subtotal = lines.reduce((s: number, l: { id: string; qty: number }) => s + prices.get(l.id)! * l.qty, 0);
    if (delivery && subtotal < MIN_ORDER) return json({ ok: false, error: 'The minimum delivery order is $15.00.' }, 400);

    let fee = 0;
    let feeLabel = '';
    if (address) {
      const away = await deliveryDistance(address);
      if (typeof away === 'string') return json({ ok: false, error: away }, 400);
      if (away > FAR_MILES) {
        if (subtotal < FAR_FREE_OVER) {
          const beyond = away > EXTRA_FEE_MILES;
          fee = FAR_FEE + (beyond ? EXTRA_FEE : 0);
          feeLabel = `Delivery fee (over ${beyond ? EXTRA_FEE_MILES : FAR_MILES} miles)`;
        }
      } else if (subtotal < SMALL_ORDER_LIMIT) {
        fee = SMALL_ORDER_FEE; feeLabel = 'Small order delivery fee';
      }
    }

    const metadata: Record<string, string> = { pickup, fulfillment: delivery ? 'delivery' : 'pickup' };
    if (address) {
      metadata.delivery_address = address.full;
      const billing = text(d.billing, 200);
      if (billing) metadata.billing_address = billing;
    }

    const data = await square('/v2/online-checkout/payment-links', {
      method: 'POST',
      body: {
        // The browser repeats its id on a double click or retry, so Square returns the same checkout.
        idempotency_key: /^[0-9a-f-]{36}$/i.test(String(d.requestId)) ? d.requestId : crypto.randomUUID(),
        order: {
          location_id: LOCATION_ID(),
          line_items: lines.map((l: { id: string; qty: number }) => ({ catalog_object_id: l.id, quantity: String(l.qty) })),
          ...(fee ? { service_charges: [{ name: feeLabel, amount_money: { amount: fee, currency: 'USD' }, calculation_phase: 'SUBTOTAL_PHASE' }] } : {}),
          ticket_name: label,
          metadata
        },
        checkout_options: { redirect_url: redirect, ask_for_shipping_address: delivery },
        ...(address ? { pre_populated_data: { buyer_address: buyerAddress(address) } } : {}),
        payment_note: address ? `${label} – ${address.full}${metadata.billing_address ? ` – Billing: ${metadata.billing_address}` : ''}`.slice(0, 500) : label
      }
    });
    return json({ ok: true, url: data.payment_link.url });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
