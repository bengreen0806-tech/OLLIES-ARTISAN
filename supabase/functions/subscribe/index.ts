import { cors, isAllowedOrigin, json, rateLimited, serve } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { MIN_ORDER, SUBSCRIPTION_MAX_MILES, buyerAddress, deliveryDistance, readAddress, text } from '../_shared/delivery.ts';
import { orderingState } from '../_shared/schedule.ts';

// Bread subscription on Square subscription plans (relative pricing: the price is the sum of the chosen items).
// GET  -> { plans: [{ frequency, items: [{ id, name, price, image }] }] } for the page.
// POST { frequency, fulfillment: 'market' | 'delivery', lines: [{ id, qty }], address?, billing?, returnUrl, requestId? } -> { url }
//   for Square-hosted checkout. Delivery needs an address inside the delivery area.
// Only items attached to the plan in Square can be ordered; prices always come from Square.
// SUBSCRIPTION_PLANS names the active plans, default "Weekly Sub,Every Other Week,Monthly Sub".
const CADENCES: Record<string, string> = { WEEKLY: 'weekly', EVERY_TWO_WEEKS: 'biweekly', MONTHLY: 'monthly' };

async function list(types: string) {
  const objects: any[] = [];
  let cursor = '';
  do {
    const data = await square(`/v2/catalog/list?types=${types}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    objects.push(...(data.objects ?? []));
    cursor = data.cursor ?? '';
  } while (cursor);
  return objects.filter(o => !o.is_deleted);
}

async function loadPlans() {
  const names = (Deno.env.get('SUBSCRIPTION_PLANS') ?? 'Weekly Sub,Every Other Week,Monthly Sub').split(',').map(s => s.trim().toLowerCase());
  const objects = await list('SUBSCRIPTION_PLAN,SUBSCRIPTION_PLAN_VARIATION,ITEM,IMAGE');
  const images = new Map(objects.filter(o => o.type === 'IMAGE').map(o => [o.id, o.image_data?.url]));
  const plans = objects.filter(o => o.type === 'SUBSCRIPTION_PLAN' && names.includes(String(o.subscription_plan_data?.name).toLowerCase()));

  const out: { frequency: string; planVariationId: string; items: { id: string; name: string; price: number; image: string | null }[] }[] = [];
  for (const plan of plans) {
    const variation = objects.find(o => o.type === 'SUBSCRIPTION_PLAN_VARIATION' && o.subscription_plan_variation_data?.subscription_plan_id === plan.id);
    const frequency = CADENCES[variation?.subscription_plan_variation_data?.phases?.[0]?.cadence];
    if (!variation || !frequency) continue;
    const items = [];
    for (const o of objects) {
      if (o.type !== 'ITEM' || o.item_data?.is_archived) continue;
      const vars = o.item_data.variations ?? [];
      for (const v of vars) {
        const vd = v.item_variation_data;
        if (!vd?.price_money || !(vd.subscription_plan_ids ?? []).includes(plan.id)) continue;
        items.push({
          id: v.id,
          name: vars.length > 1 && vd.name ? `${o.item_data.name} (${vd.name})` : o.item_data.name,
          price: Number(vd.price_money.amount),
          image: images.get(o.item_data.image_ids?.[0]) ?? null
        });
      }
    }
    if (items.length) out.push({ frequency, planVariationId: variation.id, items });
  }
  return out;
}

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method === 'GET') {
      const plans = (await loadPlans()).map(({ frequency, items }) => ({ frequency, items }));
      return new Response(JSON.stringify({ ok: true, plans }), {
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' }
      });
    }
    if (req.method !== 'POST') return json({ ok: false }, 405);
    // Pausing stops new signups only; existing subscriptions keep billing in Square.
    if (!orderingState().ordering) return json({ ok: false, closed: true, error: 'New subscriptions are paused right now.' }, 503);

    const d = await req.json().catch(() => null);
    const plan = (await loadPlans()).find(p => p.frequency === d?.frequency);
    const lines = Array.isArray(d?.lines) ? d.lines : [];
    if (!plan || !['market', 'delivery'].includes(d?.fulfillment) || !lines.length || lines.length > 20) return json({ ok: false, error: 'Invalid choice' }, 400);
    const allowed = new Set(plan.items.map(i => i.id));
    const wanted = new Map<string, number>();
    for (const l of lines) {
      if (!allowed.has(l?.id) || !Number.isInteger(l.qty) || l.qty < 1) return json({ ok: false, error: 'Invalid item' }, 400);
      wanted.set(l.id, (wanted.get(l.id) ?? 0) + l.qty);
    }
    if ([...wanted.values()].some(qty => qty > 10)) return json({ ok: false, error: 'Invalid item' }, 400);
    if (await rateLimited(req, 'subscribe', 20, 600)) return json({ ok: false, error: 'Too many tries. Please wait a few minutes.' }, 429);
    const delivery = d.fulfillment === 'delivery';
    const prices = new Map(plan.items.map(i => [i.id, i.price]));
    const subtotal = lines.reduce((s: number, l: { id: string; qty: number }) => s + prices.get(l.id)! * l.qty, 0);
    if (subtotal < MIN_ORDER) return json({ ok: false, error: 'The minimum order is $15.00.' }, 400);

    const address = delivery ? readAddress(d.address) : null;
    if (typeof address === 'string') return json({ ok: false, error: address }, 400);
    if (address) {
      const away = await deliveryDistance(address, SUBSCRIPTION_MAX_MILES);
      if (typeof away === 'string') return json({ ok: false, error: away }, 400);
    }

    let origin = 'https://www.olliespizzabakingco.com';
    try {
      const asked = new URL(String(d.returnUrl)).origin;
      if (isAllowedOrigin(asked)) origin = asked;
    } catch { /* keep the live site */ }
    const redirect = origin + '/bread-subscription.html?subscribed=thanks';

    const metadata: Record<string, string> = { fulfillment: d.fulfillment };
    if (address) {
      metadata.delivery_address = address.full;
      const billing = text(d.billing, 200);
      if (billing) metadata.billing_address = billing;
    }

    const label = `Bread subscription (${plan.frequency === 'biweekly' ? 'every other week' : plan.frequency}, ${delivery ? 'Napa delivery' : 'market pick-up'})`;
    const data = await square('/v2/online-checkout/payment-links', {
      method: 'POST',
      body: {
        idempotency_key: /^[0-9a-f-]{36}$/i.test(String(d.requestId)) ? d.requestId : crypto.randomUUID(),
        order: {
          location_id: LOCATION_ID(),
          line_items: lines.map((l: { id: string; qty: number }) => ({ catalog_object_id: l.id, quantity: String(l.qty) })),
          ticket_name: label,
          metadata
        },
        checkout_options: { subscription_plan_id: plan.planVariationId, redirect_url: redirect, ask_for_shipping_address: delivery },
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
