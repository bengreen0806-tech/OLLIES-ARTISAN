// No backend yet: forms open the visitor's email app with the message pre-filled.
const INBOX = 'olliesbread@gmail.com';

document.querySelectorAll('form[data-mailto]').forEach(form => {
  const status = form.querySelector('.form-status');

  form.addEventListener('submit', e => {
    e.preventDefault();
    if (form.elements.nickname && form.elements.nickname.value) return; // honeypot

    const lines = [];
    let who = '';
    [...form.elements].forEach(el => {
      if (!el.name || el.name === 'nickname' || el.type === 'submit' || !el.value) return;
      if (el.name === 'name') who = el.value;
      lines.push(`${el.dataset.label || el.name}: ${el.value}`);
    });

    const subject = `${form.dataset.mailto}${who ? ' from ' + who : ''}`;
    if (status) status.textContent = 'Opening your email app to send your message…';
    location.href = `mailto:${INBOX}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\n'))}`;
  });
});
