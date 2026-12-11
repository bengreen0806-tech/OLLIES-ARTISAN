import { json, OWNER, sendMail } from '../_shared/lib.ts';
import { square } from '../_shared/square.ts';

// Square webhook: when an order placed through the website is paid, email the owner the full order
// (Square's own payment-link receipt doesn't list the items). Set up in Square Developer > Webhooks
// for event "payment.updated". SQUARE_WEBHOOK_SIGNATURE_KEY and SQUARE_WEBHOOK_URL must match that subscription.
const money = (c: unknown) => '$' + (Number(c ?? 0) / 100).toFixed(2);

async function validSignature(body: string, signature: string) {
  const key = Deno.env.get('SQUARE_WEBHOOK_SIGNATURE_KEY');
  const url = Deno.env.get('SQUARE_WEBHOOK_URL');
  if (!key || !url || !signature) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(url + body)));
  const expected = btoa(String.fromCharCode(...mac));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

const day = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso)
  ? new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
  : iso;

const addr = (a: any) => a ? [a.address_line_1, a.address_line_2, a.locality, a.administrative_district_level_1, a.postal_code].filter(Boolean).join(', ') : '';

async function notify(payment: any) {
  const { order } = await square(`/v2/orders/${payment.order_id}`);
  // Only orders created by the website carry this metadata; market POS sales are ignored.
  const meta = order.metadata ?? {};
  if (!meta.fulfillment) return false;
  const ship = (order.fulfillments ?? []).find((f: any) => f.shipment_details)?.shipment_details;
  let name = ship?.recipient?.display_name ?? '';
  let phone = ship?.recipient?.phone_number ?? payment.buyer_phone_number ?? '';
  const customerId = payment.customer_id ?? order.customer_id;
  if (customerId && (!name || !phone)) {
    try {
      const { customer } = await square(`/v2/customers/${customerId}`);
      name = name || [customer.given_name, customer.family_name].filter(Boolean).join(' ');
      phone = phone || customer.phone_number || '';
    } catch { /* optional details */ }
  }
  name = name || payment.shipping_address?.first_name && [payment.shipping_address.first_name, payment.shipping_address.last_name].filter(Boolean).join(' ') || '';

  const delivery = meta.fulfillment === 'delivery';
  const when = day(meta.pickup ?? '');
  const lines = (order.line_items ?? []).map((i: any) =>
    `  ${i.quantity} × ${i.name}${i.variation_name && i.variation_name !== 'Regular' ? ` (${i.variation_name})` : ''}  –  ${money(i.total_money?.amount)}`);
  const fees = (order.service_charges ?? []).filter((s: any) => Number(s.total_money?.amount) > 0)
    .map((s: any) => `  ${s.name}  –  ${money(s.total_money?.amount)}`);
  const address = meta.delivery_address || addr(ship?.recipient?.address) || addr(payment.shipping_address);

  const kind = delivery ? 'DELIVERY' : 'MARKET PICK-UP';
  const text = [
    `NEW ONLINE ORDER – ${kind}${when ? `: ${when}` : ''}`,
    meta.pickup ? '' : `(${order.ticket_name ?? 'Subscription'})`,
    '',
    `Customer: ${name || 'Not provided'}`,
    `Email: ${payment.buyer_email_address ?? 'Not provided'}`,
    `Phone: ${phone || 'Not provided'}`,
    ...(delivery ? [`Delivery address: ${address || 'Not provided'}`, `Billing address: ${meta.billing_address || 'Same as delivery'}`] : []),
    '',
    'Items:',
    ...lines,
    ...fees,
    '',
    `Total paid: ${money(payment.total_money?.amount)}`,
    '',
    order.ticket_name ? `Order: ${order.ticket_name}` : '',
    `Square order: https://app.squareup.com/dashboard/orders/overview/${order.id}`
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');

  await sendMail({
    to: OWNER,
    replyTo: payment.buyer_email_address,
    subject: `New order: ${delivery ? 'Delivery' : 'Market pick-up'}${when ? ` ${when}` : ''} – ${money(payment.total_money?.amount)}${name ? ` – ${name}` : ''}`,
    text,
    idempotencyKey: `order-${order.id}`
  });
  return true;
}

Deno.serve(async req => {
  if (req.method !== 'POST') return json({ ok: false }, 405);

  // Re-send the email for an order that was missed: POST ?order=<square order id> with x-admin-secret.
  const resend = new URL(req.url).searchParams.get('order');
  if (resend) {
    const secret = Deno.env.get('ADMIN_SECRET');
    if (!secret || req.headers.get('x-admin-secret') !== secret) return json({ ok: false }, 401);
    try {
      const { order } = await square(`/v2/orders/${resend}`);
      const { payment } = await square(`/v2/payments/${order.tenders?.[0]?.payment_id}`);
      return json({ ok: true, sent: await notify(payment) });
    } catch (err) {
      console.error(err);
      return json({ ok: false }, 500);
    }
  }

  const body = await req.text();
  if (!(await validSignature(body, req.headers.get('x-square-hmacsha256-signature') ?? ''))) return json({ ok: false }, 401);

  let event: any;
  try { event = JSON.parse(body); } catch { return json({ ok: false }, 400); }
  const payment = event?.data?.object?.payment;
  if (event?.type !== 'payment.updated' || payment?.status !== 'COMPLETED' || !payment?.order_id) return json({ ok: true, ignored: true });

  try {
    await notify(payment);
    return json({ ok: true });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
