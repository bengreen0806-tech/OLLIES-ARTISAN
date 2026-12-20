// Supabase Edge Function (supabase/functions/submit).
const WEBHOOK_URL = 'https://ypkavtswovnqmermrkzk.supabase.co/functions/v1/submit';
const INBOX = 'olliesbread@gmail.com';

document.querySelectorAll('form[data-mailto]').forEach(form => {
  const status = form.querySelector('.form-status');
  const button = form.querySelector('button[type="submit"]');

  form.addEventListener('input', () => { delete form.dataset.submissionId; });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (form.elements.nickname && form.elements.nickname.value) return; // honeypot

    const fields = {};
    [...form.elements].forEach(el => {
      if (!el.name || el.name === 'nickname' || el.type === 'submit' || !el.value) return;
      fields[el.name] = el.value;
    });
    const type = form.dataset.mailto;
    const submissionId = type === 'Mailing list signup'
      ? null
      : form.dataset.submissionId || crypto.randomUUID();
    if (submissionId) form.dataset.submissionId = submissionId;

    if (button) button.disabled = true;
    if (status) status.textContent = 'Sending…';
    try {
      const res = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, ...fields, ...(submissionId ? { submissionId } : {}) })
      });
      if (res.status === 400) throw new Error('invalid');
      if (res.status === 503 && type !== 'Mailing list signup') throw new Error('notification');
      if (!res.ok) throw new Error(res.status);
      form.reset();
      if (submissionId) delete form.dataset.submissionId;
      if (status) status.textContent = type === 'Mailing list signup'
        ? "You're on the list. Thank you!"
        : "Thanks! We got your inquiry and will be in touch soon.";
    } catch (err) {
      if (status) status.textContent = err.message === 'invalid'
        ? 'Please fill in all the required fields and try again.'
        : err.message === 'notification'
        ? `We could not confirm your inquiry was delivered. Please email us at ${INBOX}.`
        : `Something went wrong. Please email us at ${INBOX}.`;
    } finally {
      if (button) button.disabled = false;
    }
  });
});
