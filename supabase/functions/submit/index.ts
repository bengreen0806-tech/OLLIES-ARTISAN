import { cors, db, json, OWNER, sendMail, serve } from '../_shared/lib.ts';

const TYPES: Record<string, string> = { 'Pizza pop-up inquiry': 'pizza_popup', 'Special event inquiry': 'special_event' };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false }, 405);

  let d: Record<string, unknown>;
  try { d = await req.json(); } catch { return json({ ok: false }, 400); }
  const email = str(d.email, 254);
  if (!email || !EMAIL_RE.test(email)) return json({ ok: false, error: 'Invalid email' }, 400);

  const supabase = db();
  try {
    if (d.type === 'Mailing list signup') {
      const { error } = await supabase.from('subscribers')
        .upsert({ email: email.toLowerCase() }, { onConflict: 'email', ignoreDuplicates: true });
      if (error) throw error;
      await sendMail({
        to: email,
        replyTo: OWNER,
        subject: "You're on the list! | Ollie's Artisan Baking Co.",
        text: [
          "Thanks for joining the Ollie's mailing list!",
          '',
          "We'll send you the latest from our bakery in Napa, including our pizza pop-up dates and what's fresh for pre-order.",
          '',
          'Pre-order bread and bagels: https://www.olliespizzabakingco.com/preorder.html',
          '',
          "Didn't sign up, or want off the list? Just reply to this email and we'll remove you.",
          '',
          "Ollie's Artisan Baking Co.",
          'Napa, California',
          '(707) 321-1778'
        ].join('\n')
      }).catch(err => console.error(err));
      return json({ ok: true });
    }

    const type = TYPES[d.type as string];
    const name = str(d.name, 200);
    if (!type || !name) return json({ ok: false }, 400);
    const guests = parseInt(String(d.guests), 10);
    const date = String(d.date ?? '');
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
    const details = str(d.message, 5000);
    // The page marks these required; enforce it here too so a blank inquiry can never be emailed.
    if (!details || (type === 'pizza_popup' && (!validDate || !Number.isFinite(guests) || guests < 1))) {
      return json({ ok: false, error: 'Please fill in all required fields.' }, 400);
    }
    const row = {
      type, name, email,
      phone: str(d.phone, 50),
      event_date: validDate ? date : null,
      event_time: str(d.time, 20),
      guests: Number.isFinite(guests) ? guests : null,
      details
    };
    const { error } = await supabase.from('inquiries').insert(row);
    if (error) throw error;

    // The inquiry is already saved; a failed notification shouldn't fail the request.
    await sendMail({
      to: OWNER,
      replyTo: email,
      subject: `New ${d.type} from ${name}`,
      text: [
        ['Name', row.name],
        ['Email', row.email],
        ['Phone', row.phone],
        ['Event date', row.event_date],
        ['Event time', row.event_time],
        ['Guests', row.guests],
        ['Details', row.details]
      ].map(([label, v]) => `${label}: ${v ?? 'Not provided'}`).join('\n')
    }).catch(err => console.error(err));
    return json({ ok: true });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
