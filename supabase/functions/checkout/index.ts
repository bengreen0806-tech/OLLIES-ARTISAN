import { cors, json } from '../_shared/lib.ts';
import { LOCATION_ID, square } from '../_shared/square.ts';
import { upcoming } from '../_shared/schedule.ts';

// POST { lines: [{ id, qty }], pickup: 'YYYY-MM-DD', address?: { street, city, zip }, billing?: string, returnUrl }
//   -> { url } for Square-hosted checkout.
// The date must be in the shared schedule; its type decides market pick-up vs delivery.
// Prices always come from Square via the variation id, never from the browser.

// Order rules (amounts in cents).
const MIN_ORDER = 1500;
const SMALL_ORDER_FEE = 500; // delivery orders under SMALL_ORDER_LIMIT
const SMALL_ORDER_LIMIT = 1500;
const FAR_MILES = 10;
const MAX_MILES = 20; // reaches St. Helena (about 16 miles) and Sonoma (about 6 miles), but not Calistoga (about 23 miles)
const FAR_FEE = 1500;
const FAR_FREE_OVER = 5000;
const BAKERY = { lat: 38.30168, lon: -122.34492 }; // 1132 Estates Dr, Napa, CA 94558

const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

type Point = { lat: number; lon: number };

// US Census geocoder first (reliable from servers), OpenStreetMap as a fallback.
async function geocode(q: string): Promise<Point | null> {
  try {
    const res = await fetch(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(q)}`);
    const hit = (await res.json())?.result?.addressMatches?.[0];
    if (hit) return { lat: Number(hit.coordinates.y), lon: Number(hit.coordinates.x) };
  } catch { /* try the fallback */ }
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': 'ollies-artisan-checkout/1.0 (olliesbread@gmail.com)' }
    });
    const hit = (await res.json())?.[0];
    if (hit) return { lat: Number(hit.lat), lon: Number(hit.lon) };
  } catch { /* not found */ }
  return null;
}

// Straight-line distance in miles.
function miles(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const r = (x: number) => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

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

  const street = text(d.address?.street, 150), city = text(d.address?.city, 80), zip = text(d.address?.zip, 10);
  if (delivery && (!street || !city || !/^\d{5}$/.test(zip))) {
    return json({ ok: false, error: 'Please enter your full delivery address.' }, 400);
  }

  let redirect: string | undefined;
  try { redirect = new URL(String(d.returnUrl)).origin + '/preorder.html?order=thanks'; } catch { /* no redirect */ }
  const label = `${delivery ? 'Delivery' : 'Market pick-up'} ${pickup}`;

  try {
    const ids = [...new Set<string>(lines.map((l: { id: string }) => l.id))];
    const found = await square('/v2/catalog/batch-retrieve', { method: 'POST', body: { object_ids: ids } });
    const prices = new Map<string, number>((found.objects ?? []).map((o: any) => [o.id, Number(o.item_variation_data?.price_money?.amount ?? 0)]));
    if (ids.some(id => !prices.get(id))) return json({ ok: false, error: 'Item unavailable' }, 400);
    const subtotal = lines.reduce((s: number, l: { id: string; qty: number }) => s + prices.get(l.id)! * l.qty, 0);
    if (subtotal < MIN_ORDER) return json({ ok: false, error: 'The minimum order is $15.00.' }, 400);

    let fee = 0;
    let feeLabel = '';
    let address = '';
    if (delivery) {
      address = `${street}, ${city}, CA ${zip}`;
      const to = await geocode(address);
      if (!to) return json({ ok: false, error: 'We couldn’t find that address. Please check it or call (707) 321-1778.' }, 400);
      const away = miles(BAKERY, to);
      if (away > MAX_MILES) return json({ ok: false, error: 'Sorry, that address is outside our delivery area (Napa, Sonoma and St. Helena). Please call (707) 321-1778.' }, 400);
      if (away > FAR_MILES) {
        if (subtotal < FAR_FREE_OVER) { fee = FAR_FEE; feeLabel = 'Delivery fee (over 10 miles)'; }
      } else if (subtotal < SMALL_ORDER_LIMIT) {
        fee = SMALL_ORDER_FEE; feeLabel = 'Small order delivery fee';
      }
    }

    const metadata: Record<string, string> = { pickup, fulfillment: delivery ? 'delivery' : 'pickup' };
    if (delivery) {
      metadata.delivery_address = address;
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
        ...(delivery ? {
          pre_populated_data: { buyer_address: { address_line_1: street, locality: city, administrative_district_level_1: 'CA', postal_code: zip, country: 'US' } }
        } : {}),
        payment_note: delivery ? `${label} – ${address}${metadata.billing_address ? ` – Billing: ${metadata.billing_address}` : ''}`.slice(0, 500) : label
      }
    });
    return json({ ok: true, url: data.payment_link.url });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
