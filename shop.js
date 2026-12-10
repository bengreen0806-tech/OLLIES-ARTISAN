// Renders the live Square catalog into [data-shop] containers and runs the cart.
// If the catalog can't load, the static products already in the page stay as a fallback.
const API = 'https://ypkavtswovnqmermrkzk.supabase.co/functions/v1';
const CART_KEY = 'ollies-cart';

const money = c => '$' + (c / 100).toFixed(2);
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

let cart = [];
try { cart = JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch { cart = []; }
if (new URLSearchParams(location.search).get('order') === 'thanks') {
  cart = [];
  localStorage.removeItem(CART_KEY);
}
const lookup = new Map(); // variation id -> { name, price }

const save = () => { localStorage.setItem(CART_KEY, JSON.stringify(cart)); renderCart(); };
const count = () => cart.reduce((n, l) => n + l.qty, 0);

function add(id) {
  const line = cart.find(l => l.id === id);
  if (line) line.qty = Math.min(line.qty + 1, 20); else cart.push({ id, qty: 1 });
  save();
  openCart();
}

// Order dates come from the catalog response (see supabase/functions/_shared/schedule.ts).
const NOTES = {
  market: 'Napa Farmers Market pick-up, 8am&ndash;12pm. Items not collected by close of market are donated.',
  delivery: 'Home delivery. You&rsquo;ll enter your delivery address at checkout.'
};
let schedule = [];

const drawer = document.createElement('aside');
drawer.className = 'cart';
drawer.setAttribute('aria-label', 'Your pre-order');
drawer.innerHTML = `
  <div class="cart-head"><h2>Your pre-order</h2><button type="button" class="cart-close" aria-label="Close cart">&times;</button></div>
  <div class="cart-lines"></div>
  <div class="cart-foot">
    <label>Date<select class="cart-pickup"></select></label>
    <p class="cart-note"></p>
    <div class="cart-total"><span>Total</span><b></b></div>
    <button type="button" class="btn-primary cart-checkout">Checkout</button>
    <p class="form-status cart-status" role="status" aria-live="polite"></p>
  </div>`;
const toggle = document.createElement('button');
toggle.type = 'button';
toggle.className = 'cart-toggle';
toggle.hidden = true;
toggle.innerHTML = 'Cart <span class="cart-count">0</span>';
document.body.append(drawer, toggle);

const openCart = () => drawer.classList.add('open');
toggle.addEventListener('click', openCart);
// "Pre-order" links open the cart once the catalog has loaded; otherwise they go to the old store.
document.addEventListener('click', e => {
  if (!lookup.size || !e.target.closest('a[data-cart]')) return;
  e.preventDefault();
  openCart();
  const shop = document.querySelector('[data-shop]');
  if (shop) shop.scrollIntoView({ behavior: 'smooth' });
});
drawer.querySelector('.cart-close').addEventListener('click', () => drawer.classList.remove('open'));

const pickupSel = drawer.querySelector('.cart-pickup');
const noteEl = drawer.querySelector('.cart-note');
const showNote = () => {
  const slot = schedule.find(s => s.date === pickupSel.value);
  noteEl.innerHTML = slot ? NOTES[slot.type] : 'No order dates are open right now. Please call (707) 321-1778.';
};
pickupSel.addEventListener('change', showNote);
function setSchedule(list) {
  schedule = list;
  pickupSel.innerHTML = list.map(s => {
    const label = new Date(s.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    return `<option value="${s.date}">${label} &ndash; ${s.type === 'delivery' ? 'Delivery' : 'Market pick-up'}</option>`;
  }).join('');
  drawer.querySelector('.cart-checkout').disabled = !list.length || !cart.length;
  showNote();
}
showNote();

function renderCart() {
  const known = cart.filter(l => lookup.has(l.id));
  if (known.length !== cart.length && lookup.size) { cart = known; localStorage.setItem(CART_KEY, JSON.stringify(cart)); }
  const linesEl = drawer.querySelector('.cart-lines');
  linesEl.innerHTML = cart.length ? cart.map(l => {
    const v = lookup.get(l.id);
    return v ? `<div class="cart-line" data-id="${esc(l.id)}">
      <span class="n">${esc(v.name)}</span>
      <span class="q"><button type="button" data-d="-1" aria-label="Remove one">&minus;</button>${l.qty}<button type="button" data-d="1" aria-label="Add one">+</button></span>
      <span class="p">${money(v.price * l.qty)}</span></div>` : '';
  }).join('') : '<p class="cart-empty">Your cart is empty.</p>';
  const total = cart.reduce((s, l) => s + (lookup.get(l.id)?.price ?? 0) * l.qty, 0);
  drawer.querySelector('.cart-total b').textContent = money(total);
  drawer.querySelector('.cart-checkout').disabled = !cart.length || !schedule.length;
  toggle.querySelector('.cart-count').textContent = count();
  toggle.hidden = !lookup.size || !count();
}

drawer.querySelector('.cart-lines').addEventListener('click', e => {
  const btn = e.target.closest('button[data-d]');
  if (!btn) return;
  const line = cart.find(l => l.id === btn.closest('.cart-line').dataset.id);
  line.qty += Number(btn.dataset.d);
  if (line.qty < 1) cart = cart.filter(l => l !== line);
  save();
});

drawer.querySelector('.cart-checkout').addEventListener('click', async e => {
  const status = drawer.querySelector('.cart-status');
  e.target.disabled = true;
  status.textContent = 'Taking you to secure checkout…';
  try {
    const res = await fetch(`${API}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines: cart, pickup: drawer.querySelector('.cart-pickup').value, returnUrl: location.href })
    });
    const data = await res.json();
    if (!data.ok) throw new Error('checkout');
    location.href = data.url;
  } catch {
    status.textContent = 'Something went wrong. Please call (707) 321-1778 to order.';
    e.target.disabled = false;
  }
});

function card(item) {
  const options = item.variations;
  const multi = options.length > 1;
  const first = options.find(v => !v.soldOut) ?? options[0];
  const img = item.image
    ? `<img src="${esc(item.image)}" alt="${esc(item.name)}" loading="lazy">`
    : '<div class="ph" aria-hidden="true"></div>';
  return `<article class="product reveal in">${img}<div class="body">
    <div class="row"><h3>${esc(item.name)}</h3><span class="price">${multi ? 'From ' : ''}${money(Math.min(...options.map(v => v.price)))}</span></div>
    ${item.description ? `<p>${esc(item.description)}</p>` : ''}
    <div class="buy">
      ${multi ? `<select aria-label="Choose ${esc(item.name)} option">${options.map(v => `<option value="${esc(v.id)}"${v.soldOut ? ' disabled' : ''}>${esc(v.name)} &ndash; ${money(v.price)}${v.soldOut ? ' (sold out)' : ''}</option>`).join('')}</select>` : ''}
      <button type="button" class="btn-primary add" data-id="${esc(first.id)}"${options.every(v => v.soldOut) ? ' disabled>Sold out' : '>Add to cart'}</button>
    </div></div></article>`;
}

async function init() {
  const hosts = [...document.querySelectorAll('[data-shop]')];
  if (!hosts.length) return;
  try {
    const res = await fetch(`${API}/catalog`);
    const { ok, items, schedule: dates } = await res.json();
    if (!ok || !items.length) return;
    setSchedule(dates ?? []);
    items.forEach(i => i.variations.forEach(v => lookup.set(v.id, { name: i.variations.length > 1 ? `${i.name} (${v.name})` : i.name, price: v.price })));

    hosts.forEach(host => {
      const wanted = (host.dataset.shop || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const shown = wanted.length ? items.filter(i => wanted.includes(i.category.toLowerCase())) : items;
      if (!shown.length) return;
      host.innerHTML = `<div class="products">${shown.map(card).join('')}</div>`;
      host.addEventListener('click', e => {
        const btn = e.target.closest('.add');
        if (!btn) return;
        const sel = btn.parentElement.querySelector('select');
        add(sel ? sel.value : btn.dataset.id);
      });
    });
    renderCart();
  } catch (err) {
    console.error(err);
  }
}

init();
