import { cors, db, json, sendMail, serve } from '../_shared/lib.ts';

// POST { subject, text } with header "x-admin-secret: <ADMIN_SECRET>" emails every subscriber.
serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false }, 405);
  const secret = Deno.env.get('ADMIN_SECRET');
  if (!secret || req.headers.get('x-admin-secret') !== secret) return json({ ok: false }, 401);

  const { subject, text } = await req.json().catch(() => ({}));
  if (!subject || !text) return json({ ok: false }, 400);

  const { data, error } = await db().from('subscribers').select('email');
  if (error) return json({ ok: false }, 500);

  let sent = 0;
  for (const { email } of data) {
    try { await sendMail({ to: email, subject, text }); sent++; } catch (err) { console.error(err); }
  }
  return json({ ok: true, sent, total: data.length });
});
