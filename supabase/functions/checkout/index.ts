import { cors, json, serve } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { orderingState } from '../_shared/schedule.ts';
import {
  EXTRA_FEE, EXTRA_FEE_MILES, FAR_FEE, FAR_FREE_OVER, FAR_MILES, MIN_ORDER, SMALL_ORDER_FEE, SMALL_ORDER_LIMIT,
  buyerAddress, deliveryDistance, readAddress, text
} from '../_shared/delivery.ts';

// POST { lines: [{ id, qty }], pickup: 'YYYY-MM-DD', type?, address?: { street, city, zip }, billing?: string, returnUrl }
//   -> { url } for Square-hosted checkout.
// Ordering must be open and the date listed and before its cutoff; the listed type decides market pick-up vs delivery.
// Prices always come from Square via the variation id, never from the browser.
serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false }, 405);
  const state = orderingState();
  if (!state.ordering) return json({ ok: false, closed: true, error: 'Online ordering is paused right now.' }, 503);

  const d = await req.json().catch(() => null);
  const lines = Array.isArray(d?.lines) ? d.lines : [];
  const pickup = String(d?.pickup ?? '');
  if (!lines.length || lines.length > 40) return json({ ok: false, error: 'Empty cart' }, 400);
  for (const l of lines) {
    if (typeof l.id !== 'string' || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 20) return json({ ok: false }, 400);
  }

  const slot = state.schedule.find(s => s.date === pickup && (!d.type || s.type === d.type));
  if (!slot) return json({ ok: false, error: 'Orders for that date are closed. Please choose another date.' }, 400);
  const delivery = slot.type === 'delivery';

  const address = delivery ? readAddress(d.address) : null;
  if (typeof address === 'string') return json({ ok: false, error: address }, 400);

  let redirect: string | undefined;
  try { redirect = new URL(String(d.returnUrl)).origin + '/preorder.html?order=thanks'; } catch { /* no redirect */ }
  const label = `${delivery ? 'Delivery' : 'Market pick-up'} ${pickup}`;

  try {
    const ids = [...new Set<string>(lines.map((l: { id: string }) => l.id))];
    const found = await square('/v2/catalog/batch-retrieve', { method: 'POST', body: { object_ids: ids } });
    const prices = new Map<string, number>((found.objects ?? []).map((o: any) => [o.id, Number(o.item_variation_data?.price_money?.amount ?? 0)]));
    if (ids.some(id => !prices.get(id))) return json({ ok: false, error: 'Item unavailable' }, 400);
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
        idempotency_key: crypto.randomUUID(),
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
