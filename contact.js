// No backend yet: the form opens the visitor's email app with the message pre-filled.
const ORDER_EMAIL = 'hello@olliesartisan.com';

const form = document.getElementById('order-form');
const statusEl = document.getElementById('order-status');

form.addEventListener('submit', e => {
  e.preventDefault();
  const data = new FormData(form);
  if (data.get('nickname')) return; // honeypot

  const subject = `${data.get('topic')} from ${data.get('name')}`;
  const body = [
    data.get('message') || '',
    '',
    `Name: ${data.get('name')}`,
    `Email: ${data.get('email')}`,
    data.get('phone') ? `Phone: ${data.get('phone')}` : ''
  ].join('\n');

  statusEl.textContent = 'Opening your email app to send your message…';
  location.href = `mailto:${ORDER_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
});
