import { cors, db, isAllowedOrigin, json, OWNER, sendMail, serve } from '../_shared/lib.ts';

const TYPES: Record<string, string> = { 'Pizza pop-up inquiry': 'pizza_popup', 'Special event inquiry': 'special_event' };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const str = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false }, 405);
  if (!isAllowedOrigin(req.headers.get('origin'))) return json({ ok: false }, 403);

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
    if (d.submissionId !== undefined && (typeof d.submissionId !== 'string' || !UUID_RE.test(d.submissionId))) {
      return json({ ok: false, error: 'Invalid submission' }, 400);
    }
    const submissionId = typeof d.submissionId === 'string' ? d.submissionId : crypto.randomUUID();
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
    const { error } = await supabase.from('inquiries').insert({ ...row, submission_id: submissionId });
    if (error?.code === '23505') {
      const { data: existing, error: lookupError } = await supabase.from('inquiries')
        .select('owner_notified_at').eq('submission_id', submissionId).single();
      if (lookupError) throw lookupError;
      return existing.owner_notified_at
        ? json({ ok: true, duplicate: true })
        : json({ ok: false, error: 'Inquiry saved, but notification is not confirmed' }, 503);
    }
    if (error) throw error;

    try {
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
      });
    } catch (err) {
      console.error('Inquiry notification failed', err);
      return json({ ok: false, error: 'Inquiry saved, but notification is not confirmed' }, 503);
    }
    const { error: updateError } = await supabase.from('inquiries')
      .update({ owner_notified_at: new Date().toISOString() }).eq('submission_id', submissionId);
    if (updateError) throw updateError;

    // Confirmation to the person who inquired, with a copy of what they sent.
    const popup = type === 'pizza_popup';
    const prettyDate = row.event_date
      ? new Date(row.event_date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      : null;
    const first = name.split(' ')[0];
    await sendMail({
      to: email,
      replyTo: OWNER,
      subject: popup ? "We got your pizza pop-up inquiry | Ollie's Artisan Baking Co." : "We got your event inquiry | Ollie's Artisan Baking Co.",
      text: [
        `Hi ${first},`,
        '',
        popup
          ? "Thank you for your pizza pop-up inquiry! We've got your details and will get back to you soon to confirm the date and talk through the menu."
          : "Thank you for your event inquiry! We've got your details and will be in touch soon.",
        '',
        "Here's a copy of what you sent us:",
        ...(prettyDate ? [`  Event date: ${prettyDate}`] : []),
        ...(row.event_time ? [`  Event time: ${row.event_time}`] : []),
        ...(row.guests ? [`  Guests: ${row.guests}`] : []),
        ...(row.phone ? [`  Phone: ${row.phone}`] : []),
        `  Details: ${row.details}`,
        '',
        'This is not a booking yet. We will confirm the date and details with you directly.',
        'Need to add or change something? Just reply to this email or call (707) 321-1778.',
        '',
        "Ollie's Artisan Baking Co.",
        'Napa, California',
        'https://www.olliespizzabakingco.com'
      ].join('\n')
    }).catch(err => console.error(err));
    return json({ ok: true });
  } catch (err) {
    console.error(err);
    return json({ ok: false }, 500);
  }
});
