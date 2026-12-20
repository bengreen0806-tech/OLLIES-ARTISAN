// Delivery and order rules shared by the cart checkout and the subscription checkout.
// Amounts are in cents.
export const MIN_ORDER = 1500;
export const SMALL_ORDER_FEE = 500; // delivery orders under SMALL_ORDER_LIMIT
export const SMALL_ORDER_LIMIT = 1500;
export const FAR_MILES = 10;
export const EXTRA_FEE_MILES = 20;
export const EXTRA_FEE = 500; // added to FAR_FEE beyond EXTRA_FEE_MILES
export const MAX_MILES = 30; // pre-order delivery; reaches Calistoga (about 23 miles)
export const SUBSCRIPTION_MAX_MILES = 20; // subscriptions have no distance fee, so they keep the original area
export const FAR_FEE = 1500;
export const FAR_FREE_OVER = 5000;
const BAKERY = { lat: 38.30168, lon: -122.34492 }; // 1132 Estates Dr, Napa, CA 94558

export const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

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
function miles(a: Point, b: Point) {
  const r = (x: number) => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

export type Address = { street: string; city: string; zip: string; full: string };

// Reads and validates a delivery address from a request body. Returns an error message when it is incomplete.
export function readAddress(a: any): Address | string {
  const street = text(a?.street, 150), city = text(a?.city, 80), zip = text(a?.zip, 10);
  if (!street || !city || !/^\d{5}$/.test(zip)) return 'Please enter your full delivery address.';
  return { street, city, zip, full: `${street}, ${city}, CA ${zip}` };
}

// Returns the distance from the bakery in miles, or an error message when the address can't be used for delivery.
export async function deliveryDistance(address: Address, maxMiles = MAX_MILES): Promise<number | string> {
  const to = await geocode(address.full);
  if (!to) return 'We couldn’t find that address. Please check it or call (707) 321-1778.';
  const away = miles(BAKERY, to);
  if (away > maxMiles) return 'Sorry, that address is outside our delivery area. Please call (707) 321-1778.';
  return away;
}

export const buyerAddress = (a: Address) => ({
  address_line_1: a.street, locality: a.city, administrative_district_level_1: 'CA', postal_code: a.zip, country: 'US'
});
