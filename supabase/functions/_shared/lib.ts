import { createClient } from 'npm:@supabase/supabase-js@2';
import { AsyncLocalStorage } from 'node:async_hooks';

export const OWNER = 'olliesbread@gmail.com';
const FROM = Deno.env.get('MAIL_FROM') ?? "Ollie's Artisan <onboarding@resend.dev>";

// Browsers may call these functions only from the live site (and localhost for development).
// ALLOWED_ORIGINS overrides the list with comma-separated origins.
const ALLOWED = (Deno.env.get('ALLOWED_ORIGINS') ??
  'https://www.olliespizzabakingco.com,https://olliespizzabakingco.com,http://localhost:3000,http://127.0.0.1:3000')
  .split(',').map(s => s.trim());
export const isAllowedOrigin = (origin: string | null) => Boolean(origin && ALLOWED.includes(origin));
const requestOrigin = new AsyncLocalStorage<string>();

// Spread into response headers; the origin is resolved per request by serve().
export const cors = {
  get 'Access-Control-Allow-Origin'() {
    const origin = requestOrigin.getStore() ?? '';
    return ALLOWED.includes(origin) ? origin : ALLOWED[0];
  },
  'Vary': 'Origin',
  'Access-Control-Allow-Headers': 'content-type, authorization, x-admin-secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

export const serve = (handler: (req: Request) => Response | Promise<Response>) =>
  Deno.serve(req => requestOrigin.run(req.headers.get('origin') ?? '', () => handler(req)));

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically in Edge Functions.
export const db = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

// True when this visitor (or the given key) has gone over `max` requests in the window. Lets requests
// through if the limiter can't be reached, so forms keep working before its migration has been run.
export async function rateLimited(req: Request, bucket: string, max: number, seconds: number, who?: string) {
  try {
    const visitor = who ?? req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown';
    // Only a hash is stored, never the address itself.
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(visitor)));
    const key = `${bucket}:${Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')}`;
    const { data, error } = await db().rpc('hit_rate_limit', { p_key: key, p_max: max, p_window_seconds: seconds });
    if (error) throw error;
    return data === false;
  } catch (err) {
    console.error('Rate limit unavailable', err);
    return false;
  }
}

// idempotencyKey makes Resend ignore a repeat send of the same message (e.g. a retried webhook).
export async function sendMail(m: { to: string; subject: string; text: string; replyTo?: string; idempotencyKey?: string }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
      'Content-Type': 'application/json',
      ...(m.idempotencyKey ? { 'Idempotency-Key': m.idempotencyKey } : {})
    },
    body: JSON.stringify({ from: FROM, to: m.to, subject: m.subject, text: m.text, reply_to: m.replyTo })
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}
