import { cors, json } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { upcoming } from '../_shared/schedule.ts';

// POST { lines: [{ id, qty }], pickup: 'YYYY-MM-DD', returnUrl } -> { url } for Square-hosted checkout.
// The date must be in the shared schedule; its type decides market pick-up vs delivery (Square asks for the address).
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

  const slot = upcoming().find(s => s.date === pickup);
  if (!slot) return json({ ok: false, error: 'Invalid date' }, 400);
  const delivery = slot.type === 'delivery';

  let redirect: string | undefined;
  try { redirect = new URL(String(d.returnUrl)).origin + '/bagels.html?order=thanks'; } catch { /* no redirect */ }
  const label = `${delivery ? 'Delivery' : 'Market pick-up'} ${pickup}`;

  try {
    const data = await square('/v2/online-checkout/payment-links', {
      method: 'POST',
      body: {
        idempotency_key: crypto.randomUUID(),
        order: {
          location_id: LOCATION_ID(),
          line_items: lines.map((l: { id: string; qty: number }) => ({ catalog_object_id: l.id, quantity: String(l.qty) })),
          ticket_name: label,
          metadata: { pickup, fulfillment: delivery ? 'delivery' : 'pickup' }
        },
        checkout_options: { redirect_url: redirect, ask_for_shipping_address: delivery },
        payment_note: label
      }
    });
    return json({ ok: true, url: data.payment_link.url });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
