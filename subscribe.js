// Bread subscription form: plans, items and prices come from Square via the subscribe function.
const API = 'https://ypkavtswovnqmermrkzk.supabase.co/functions/v1/subscribe';
const form = document.getElementById('subscribe-form');

if (form) {
  const freq = form.elements.frequency;
  const how = form.elements.fulfillment;
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('.form-status');
  const note = document.getElementById('subscribe-note');
  const itemsEl = document.getElementById('sub-items');
  const totalEl = document.getElementById('sub-total');
  const perEl = document.getElementById('sub-per');
  const money = c => '$' + (c / 100).toFixed(2);
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const LABELS = { weekly: 'Weekly', biweekly: 'Every other week', monthly: 'Monthly' };
  const PER = { weekly: 'week', biweekly: 'two weeks', monthly: 'month' };
  const ORDER = ['weekly', 'biweekly', 'monthly'];
  const NOTES = {
    market: 'Collect your box fresh at the Napa Farmers Market.',
    delivery: 'Napa home delivery within Napa, Sonoma and St. Helena. Enter your delivery address below.'
  };
  const MIN_ORDER = 1500; // keep in sync with supabase/functions/_shared/delivery.ts
  const deliveryEl = document.getElementById('sub-delivery');
  let plans = [];
  let tooLow = false;
  let open = false; // stays false while ordering is paused or its status is unknown
  const thanks = new URLSearchParams(location.search).get('subscribed') === 'thanks';

  const current = () => plans.find(p => p.frequency === freq.value);
  const lines = () => [...itemsEl.querySelectorAll('input')]
    .map(i => ({ id: i.dataset.id, qty: Number(i.value) || 0 })).filter(l => l.qty > 0);

  function update() {
    const plan = current();
    const total = lines().reduce((s, l) => s + (plan?.items.find(i => i.id === l.id)?.price ?? 0) * l.qty, 0);
    totalEl.textContent = money(total);
    perEl.textContent = plan ? `per ${PER[plan.frequency]}` : '';
    tooLow = total > 0 && total < MIN_ORDER;
    button.disabled = !open || !total || tooLow;
    if (open && tooLow) status.textContent = `The minimum order is ${money(MIN_ORDER)}. Add ${money(MIN_ORDER - total)} more.`;
    else if (status.dataset.min) status.textContent = '';
    status.dataset.min = open && tooLow ? '1' : '';
  }

  function showItems() {
    const plan = current();
    itemsEl.innerHTML = plan ? plan.items.map(i => `<div class="sub-row">
      <span>${esc(i.name)}</span><span class="price">${money(i.price)}</span>
      <input type="number" min="0" max="10" value="0" step="1" inputmode="numeric" data-id="${esc(i.id)}" aria-label="Quantity of ${esc(i.name)}">
    </div>`).join('') : '';
    update();
  }

  how.addEventListener('change', () => { note.textContent = NOTES[how.value]; deliveryEl.hidden = how.value !== 'delivery'; });
  freq.addEventListener('change', showItems);
  itemsEl.addEventListener('input', update);

  (async () => {
    try {
      const data = await (await fetch(API)).json();
      if (!data.ok || !data.plans.length) throw new Error('no plans');
      plans = data.plans.sort((a, b) => ORDER.indexOf(a.frequency) - ORDER.indexOf(b.frequency));
      freq.innerHTML = plans.map(p => `<option value="${esc(p.frequency)}">${esc(LABELS[p.frequency])}</option>`).join('');
      freq.disabled = false;
      showItems();
    } catch {
      freq.innerHTML = '<option value="">Unavailable</option>';
      status.textContent = 'Subscriptions are unavailable right now. Please call (707) 321-1778.';
    }
  })();

  // An unchanged signup keeps its id, so a double click or retry can't create a second checkout.
  let attempt;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!open) return;
    const val = n => form.elements[n].value.trim();
    const delivery = how.value === 'delivery';
    if (delivery && (!val('street') || !val('city') || !/^\d{5}$/.test(val('zip')))) {
      status.textContent = 'Please enter your full delivery address, including a 5-digit zip.';
      return;
    }
    button.disabled = true;
    status.textContent = 'Taking you to secure checkout…';
    try {
      const signup = {
        frequency: freq.value,
        fulfillment: how.value,
        lines: lines(),
        ...(delivery ? { address: { street: val('street'), city: val('city'), zip: val('zip') }, billing: val('billing') } : {}),
        returnUrl: location.href
      };
      const same = JSON.stringify(signup);
      if (attempt?.signup !== same) attempt = { signup: same, id: crypto.randomUUID() };
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...signup, requestId: attempt.id })
      });
      const data = await res.json();
      if (!data.ok) { attempt = undefined; throw new Error(data.error || 'subscribe'); }
      location.href = data.url;
    } catch (err) {
      status.textContent = err.message && err.message !== 'subscribe' && !/fetch|Failed|Load/i.test(err.message)
        ? err.message
        : 'Something went wrong. Please call (707) 321-1778 to subscribe.';
      button.disabled = false;
    }
  });

  window.orderingStatus.then(s => {
    open = s.open;
    if (!open && !thanks) status.textContent = s.message || 'New subscriptions are paused right now.';
    update();
  });

  if (thanks) {
    status.textContent = 'Thank you for subscribing! We’ll be in touch with your first box details.';
  }
}
