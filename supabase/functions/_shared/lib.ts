import { createClient } from 'npm:@supabase/supabase-js@2';

export const OWNER = 'olliesbread@gmail.com';
const FROM = Deno.env.get('MAIL_FROM') ?? "Ollie's Artisan <onboarding@resend.dev>";

export const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'content-type, authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically in Edge Functions.
export const db = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

export async function sendMail(m: { to: string; subject: string; text: string; replyTo?: string }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: m.to, subject: m.subject, text: m.text, reply_to: m.replyTo })
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}
