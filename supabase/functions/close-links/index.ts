import { json } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { orderingState } from '../_shared/schedule.ts';

// A Square checkout page stays payable after it is opened. This deletes unpaid website payment links once the site
// would no longer accept that order (paused, date removed, or past its cutoff). A cron job calls it every minute
// (see supabase/migrations). Orders with a payment and subscription order templates are never touched.
const WEBSITE = ['delivery', 'pickup', 'market'];

const unpaid = (o: any) => ['DRAFT', 'OPEN'].includes(o.state) && !o.tenders?.length && o.net_amount_due_money?.amount !== 0;

async function paymentLinks() {
  const links: any[] = [];
  let cursor = '';
  do {
    const data = await square(`/v2/online-checkout/payment-links?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    links.push(...(data.payment_links ?? []));
    cursor = data.cursor ?? '';
  } while (cursor);
  return links;
}

async function subscriptionTemplates() {
  const ids = new Set<string>();
  let cursor = '';
  do {
    const data = await square('/v2/subscriptions/search', {
      method: 'POST',
      body: { limit: 200, query: { filter: { location_ids: [LOCATION_ID()] } }, ...(cursor ? { cursor } : {}) }
    });
    for (const s of data.subscriptions ?? []) for (const p of s.phases ?? []) if (p.order_template_id) ids.add(p.order_template_id);
    cursor = data.cursor ?? '';
  } while (cursor);
  return ids;
}

async function closeLinks() {
  const { ordering, schedule } = orderingState();
  const stillOrderable = (meta: any) => ordering && (!meta.pickup ||
    schedule.some(s => s.date === meta.pickup && (s.type === 'delivery') === (meta.fulfillment === 'delivery')));

  const links = await paymentLinks();
  const orders = new Map<string, any>();
  const ids = links.map(l => l.order_id).filter(Boolean);
  for (let i = 0; i < ids.length; i += 100) {
    const data = await square('/v2/orders/batch-retrieve', {
      method: 'POST', body: { location_id: LOCATION_ID(), order_ids: ids.slice(i, i + 100) }
    });
    for (const o of data.orders ?? []) orders.set(o.id, o);
  }

  let templates: Set<string> | undefined;
  let closed = 0, failed = 0;
  for (const link of links) {
    const order = orders.get(link.order_id);
    const meta = order?.metadata ?? {};
    if (!order || !WEBSITE.includes(meta.fulfillment) || !unpaid(order) || stillOrderable(meta)) continue;
    try {
      // Subscription orders carry no date. If the template check fails, the link is left alone.
      if (!meta.pickup && (templates ??= await subscriptionTemplates()).has(order.id)) continue;
      const result = await square(`/v2/online-checkout/payment-links/${link.id}`, { method: 'DELETE' });
      if (!result.cancelled_order_id) console.warn(`Payment link ${link.id} deleted without cancelling order ${order.id}`);
      closed++;
    } catch (err) {
      failed++;
      console.error(err);
    }
  }
  return { closed, failed };
}

Deno.serve(async req => {
  if (req.method !== 'POST') return json({ ok: false }, 405);
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ ok: false }, 401);
  try {
    const result = await closeLinks();
    return json({ ok: result.failed === 0, ...result }, result.failed ? 500 : 200);
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
