import { cors, json } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';

// POST { lines: [{ id, qty }], pickup: 'YYYY-MM-DD', returnUrl } -> { url } for Square-hosted checkout.
// Prices always come from Square via the variation id, never from the browser.
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false }, 405);

  const d = await req.json().catch(() => null);
  const lines = Array.isArray(d?.lines) ? d.lines : [];
  const pickup = String(d?.pickup ?? '');
  if (!lines.length || lines.length > 40) return json({ ok: false, error: 'Empty cart' }, 400);
  for (const l of lines) {
    if (typeof l.id !== 'string' || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 20) return json({ ok: false }, 400);
  }

  // Pick-up is Tuesday (2) or Saturday (6), tomorrow or later (Pacific time).
  const day = /^\d{4}-\d{2}-\d{2}$/.test(pickup) ? new Date(pickup + 'T12:00:00Z').getUTCDay() : -1;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  if (![2, 6].includes(day) || pickup <= today) return json({ ok: false, error: 'Invalid pick-up date' }, 400);

  let redirect: string | undefined;
  try { redirect = new URL(String(d.returnUrl)).origin + '/farmers-market.html?order=thanks'; } catch { /* no redirect */ }

  try {
    const data = await square('/v2/online-checkout/payment-links', {
      method: 'POST',
      body: {
        idempotency_key: crypto.randomUUID(),
        order: {
          location_id: LOCATION_ID(),
          line_items: lines.map((l: { id: string; qty: number }) => ({ catalog_object_id: l.id, quantity: String(l.qty) })),
          ticket_name: `Pick-up ${day === 2 ? 'Tue' : 'Sat'} ${pickup}`,
          metadata: { pickup }
        },
        checkout_options: { redirect_url: redirect, ask_for_shipping_address: false },
        payment_note: `Pick-up ${pickup}`
      }
    });
    return json({ ok: true, url: data.payment_link.url });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
