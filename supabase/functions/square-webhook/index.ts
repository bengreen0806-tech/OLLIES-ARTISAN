import { db, json, OWNER, sendMail } from '../_shared/lib.ts';
import { square } from '../_shared/square.ts';
import { beforeCutoff, SCHEDULE, switchedOn } from '../_shared/schedule.ts';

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
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

async function notify(payment: any) {
  const { order } = await square(`/v2/orders/${payment.order_id}`);
  // Only orders created by the website carry this metadata; market POS sales are ignored.
  const meta = order.metadata ?? {};
  if (!['delivery', 'pickup', 'market'].includes(meta.fulfillment)) return false;

  const supabase = db();
  const { data: settings, error: settingsError } = await supabase
    .from('order_email_settings').select('enabled_after').eq('id', true).single();
  if (settingsError) throw settingsError;
  const orderCreatedAt = Date.parse(order.created_at ?? '');
  const enabledAfter = Date.parse(settings.enabled_after);
  if (!Number.isFinite(orderCreatedAt) || !Number.isFinite(enabledAfter)) {
    throw new Error(`Invalid order or email activation timestamp for Square order ${order.id}`);
  }
  // Checkout orders can exist before their payment; don't treat those as already-paid orders.
  if (orderCreatedAt <= enabledAfter) {
    const captured = payment.card_details?.card_payment_timeline?.captured_at;
    if (captured != null) {
      const capturedAt = Date.parse(captured);
      if (!Number.isFinite(capturedAt)) throw new Error(`Invalid payment capture timestamp for Square order ${order.id}`);
      if (capturedAt <= enabledAfter) return false;
    } else {
      const paymentCreatedAt = Date.parse(payment.created_at ?? '');
      if (!Number.isFinite(paymentCreatedAt)) throw new Error(`Invalid payment creation timestamp for Square order ${order.id}`);
      if (paymentCreatedAt <= enabledAfter) {
        const paymentUpdatedAt = Date.parse(payment.updated_at ?? '');
        if (!Number.isFinite(paymentUpdatedAt)) throw new Error(`Invalid payment update timestamp for Square order ${order.id}`);
        if (paymentUpdatedAt <= enabledAfter) return false;
        throw new Error(`Cannot determine payment completion time for Square order ${order.id}; manual review required`);
      }
    }
  }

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
  // Closing a checkout link can't stop a payment already under way, so tell the owner about a late pre-order.
  // Subscriptions are left out because their renewals are expected while ordering is paused.
  const slot = SCHEDULE.find(s => s.date === meta.pickup && (s.type === 'delivery') === delivery);
  const late = !meta.pickup ? ''
    : slot && !beforeCutoff(slot, new Date(payment.created_at)) ? 'paid after the order cutoff'
    : !switchedOn() ? 'received while ordering is paused'
    : '';
  const text = [
    ...(late ? [`PLEASE CHECK: this order was ${late}. Fill it, or refund it in Square.`, ''] : []),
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

  const sendOnce = async (recipient: 'owner' | 'customer', message: Parameters<typeof sendMail>[0]) => {
    const { data: claim, error: claimError } = await supabase.rpc('claim_order_email', {
      p_order_id: order.id, p_recipient: recipient, p_message: message
    }).single();
    if (claimError) throw claimError;
    if (!isRecord(claim) || typeof claim.status !== 'string') {
      throw new Error(`Invalid order email claim: ${order.id} (${recipient})`);
    }
    if (claim.status === 'sent') return;
    if (claim.status !== 'claimed') {
      throw new Error(`Order email ${claim.status}: ${order.id} (${recipient})`);
    }
    const saved = claim.message;
    if (!isRecord(saved) || typeof saved.to !== 'string' || typeof saved.subject !== 'string' ||
        typeof saved.text !== 'string' || typeof saved.idempotencyKey !== 'string' ||
        (saved.replyTo !== undefined && typeof saved.replyTo !== 'string') || typeof claim.claim_id !== 'string') {
      throw new Error(`Invalid saved order email: ${order.id} (${recipient})`);
    }
    await sendMail({
      to: saved.to, subject: saved.subject, text: saved.text,
      replyTo: saved.replyTo, idempotencyKey: saved.idempotencyKey
    });
    const { data: updated, error: updateError } = await supabase.from('order_email_notifications')
      .update({ sent_at: new Date().toISOString() })
      .eq('square_order_id', order.id).eq('recipient', recipient).eq('claim_id', claim.claim_id)
      .select('square_order_id').maybeSingle();
    if (updateError) throw updateError;
    if (!updated) throw new Error(`Order email claim expired before completion: ${order.id} (${recipient})`);
  };

  await sendOnce('owner', {
    to: OWNER,
    replyTo: payment.buyer_email_address,
    subject: `${late ? 'CHECK – ' : ''}New order: ${delivery ? 'Delivery' : 'Market pick-up'}${when ? ` ${when}` : ''} – ${money(payment.total_money?.amount)}${name ? ` – ${name}` : ''}`,
    text,
    idempotencyKey: `order-${order.id}`
  });

  // Confirmation to the customer, which lists what they ordered (Square's receipt only shows the total).
  const to = payment.buyer_email_address;
  if (to) {
    const first = name.split(' ')[0];
    const isOrder = Boolean(meta.pickup);
    const how = delivery
      ? [`We'll deliver on ${when}${address ? ` to:\n  ${address}` : ''}.`, "Deliveries are made during a window on that day. If you'd like a specific time, just reply to this email and we'll do our best."]
      : [`Pick up at our booth at the Napa Farmers Market on ${when}, 8am to 12pm.`, 'Items not collected by the close of market are donated.'];
    await sendOnce('customer', {
      to,
      replyTo: OWNER,
      subject: isOrder ? `Your Ollie's order is confirmed – ${when}` : "Your Ollie's bread subscription is confirmed",
      text: [
        `Hi${first ? ` ${first}` : ''},`,
        '',
        isOrder ? "Thank you for your order! Here's what we'll have ready for you." : 'Thank you for subscribing! Here is what is in your box.',
        '',
        ...(isOrder ? [kind === 'DELIVERY' ? 'DELIVERY' : 'MARKET PICK-UP', ...how, ''] : [`${order.ticket_name ?? 'Bread subscription'}`, delivery ? 'We will deliver your box to the address you gave us.' : 'Collect your box at the Napa Farmers Market.', '']),
        'Your order:',
        ...lines,
        ...fees,
        `Total paid: ${money(payment.total_money?.amount)}`,
        '',
        isOrder ? '' : 'You can skip or cancel any time by replying to this email or calling us. Changes apply from your next billing date.',
        'Questions or changes? Just reply to this email or call (707) 321-1778.',
        '',
        "Ollie's Artisan Baking Co.",
        'Napa, California',
        'https://www.olliespizzabakingco.com'
      ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n'),
      idempotencyKey: `customer-${order.id}`
    });
  }
  return true;
}

Deno.serve(async req => {
  if (req.method !== 'POST') return json({ ok: false }, 405);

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
