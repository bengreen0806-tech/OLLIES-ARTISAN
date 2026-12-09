const BASE = Deno.env.get('SQUARE_ENV') === 'sandbox'
  ? 'https://connect.squareupsandbox.com'
  : 'https://connect.squareup.com';

export const LOCATION_ID = () => Deno.env.get('SQUARE_LOCATION_ID')!;

export async function square(path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(BASE + path, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${Deno.env.get('SQUARE_ACCESS_TOKEN')}`,
      'Square-Version': '2025-01-23',
      'Content-Type': 'application/json'
    },
    body: init.body ? JSON.stringify(init.body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Square ${res.status}: ${JSON.stringify(data.errors ?? data)}`);
  return data;
}
