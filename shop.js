// Renders the live Square catalog into [data-shop] containers and runs the cart.
// If the catalog can't load, the static products already in the page stay as a fallback.
const API = 'https://ypkavtswovnqmermrkzk.supabase.co/functions/v1';
const CART_KEY = 'ollies-cart';

const money = c => '$' + (c / 100).toFixed(2);
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

let cart = [];
try { cart = JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch { cart = []; }
cart = Array.isArray(cart) ? cart.filter(l => typeof l?.id === 'string' && Number.isInteger(l.qty) && l.qty > 0) : [];
if (new URLSearchParams(location.search).get('order') === 'thanks') {
  cart = [];
  localStorage.removeItem(CART_KEY);
}
const lookup = new Map(); // variation id -> { name, price, max }

const store = () => localStorage.setItem(CART_KEY, JSON.stringify(cart));
const save = () => { store(); renderCart(); };
const count = () => cart.reduce((n, l) => n + l.qty, 0);
const limit = id => lookup.get(id)?.max ?? 20;

function makeNotice(titleId, html) {
  const el = document.createElement('dialog');
  el.className = 'notice';
  el.setAttribute('aria-labelledby', titleId);
  el.innerHTML = html;
  el.querySelector('.notice-ok').addEventListener('click', () => el.close());
  document.body.append(el);
  return el;
}

// Set from the ordering status (see site.js): true when ordering is paused or the status can't be loaded.
let closed = false;
let pauseMessage = '';
let notice;
function showClosed() {
  if (!notice) {
    notice = makeNotice('notice-title', `
      <span class="eyebrow">Online ordering</span>
      <h2 id="notice-title">Back <em>soon.</em></h2>
      <p>Due to high demand, online ordering isn&rsquo;t available at the moment. We&rsquo;ll update on social media when it&rsquo;s available again.</p>
      <a class="btn-outline" href="https://www.instagram.com/olliespizzaandbakingco/" target="_blank" rel="noopener">Follow us on Instagram</a>
      <button type="button" class="btn-primary notice-ok">OK</button>`);
    if (pauseMessage) notice.querySelector('p').textContent = pauseMessage;
  }
  drawer.classList.remove('open');
  if (!notice.open) notice.showModal();
}

// Saved carts are checked against today's catalog: gone or sold-out items are removed, and the customer
// is told about those and about quantity or price changes.
function recheckCart() {
  const changes = [];
  cart = cart.filter(l => {
    const v = lookup.get(l.id);
    if (!v || !v.max) {
      changes.push(`${v?.name || l.name || 'An item'} is no longer available, so we removed it.`);
      return false;
    }
    if (l.qty > v.max) {
      l.qty = v.max;
      changes.push(`We lowered ${v.name} to ${v.max}, the most available.`);
    }
    if (typeof l.price === 'number' && l.price !== v.price) changes.push(`${v.name} is now ${money(v.price)} (was ${money(l.price)}).`);
    l.name = v.name;
    l.price = v.price;
    return true;
  });
  store();
  if (!changes.length) return;
  const el = makeNotice('cart-changes-title', `
    <span class="eyebrow">Your cart</span>
    <h2 id="cart-changes-title">A few <em>changes.</em></h2>
    <div></div>
    <button type="button" class="btn-primary notice-ok">OK</button>`);
  el.querySelector('div').append(...changes.map(text => Object.assign(document.createElement('p'), { textContent: text })));
  el.showModal();
}

function add(id) {
  if (closed) return showClosed();
  const { name, price } = lookup.get(id);
  const line = cart.find(l => l.id === id);
  if (line) line.qty = Math.min(line.qty + 1, limit(id)); else cart.push({ id, qty: 1, name, price });
  save();
  openCart();
}

// Order dates come from the server (see supabase/functions/_shared/schedule.ts).
const MIN_ORDER = 1500; // delivery only; keep in sync with supabase/functions/checkout/index.ts
const NOTES = {
  market: s => `Napa Farmers Market pick-up, ${s.window}. Order by ${orderingText.cutoff(s.cutoff)}. Items not collected by close of market are donated.`,
  delivery: s => `Home delivery between ${s.window} within about 30 miles of Napa, including Sonoma and St. Helena. Order by ${orderingText.cutoff(s.cutoff)}. Minimum order $15. Free delivery within 10 miles of Napa; beyond 10 miles there is a $15 delivery fee ($20 beyond 20 miles), free on orders of $50 or more.`
};
let schedule = [];

const drawer = document.createElement('aside');
drawer.className = 'cart';
drawer.setAttribute('aria-label', 'Your pre-order');
drawer.innerHTML = `
  <div class="cart-head"><h2>Your pre-order</h2><button type="button" class="cart-close" aria-label="Close cart">&times;</button></div>
  <div class="cart-lines"></div>
  <div class="cart-foot">
    <button type="button" class="cart-clear" hidden>Clear cart</button>
    <label>Date<select class="cart-pickup"></select></label>
    <p class="cart-note"></p>
    <div class="cart-delivery" hidden>
      <label>Delivery address<input type="text" class="cart-street" autocomplete="street-address" maxlength="150" placeholder="Street address"></label>
      <div class="cart-two">
        <label>City<input type="text" class="cart-city" autocomplete="address-level2" maxlength="80" value="Napa"></label>
        <label>Zip<input type="text" class="cart-zip" autocomplete="postal-code" inputmode="numeric" maxlength="5" placeholder="94558"></label>
      </div>
      <label>Billing address, if different<input type="text" class="cart-billing" autocomplete="off" maxlength="200" placeholder="Leave blank if the same"></label>
    </div>
    <div class="cart-total"><span>Total</span><b></b></div>
    <button type="button" class="btn-primary cart-checkout">Checkout</button>
    <p class="cart-note cart-legal">By checking out you agree to our <a href="terms.html">Terms</a> and <a href="privacy.html">Privacy Policy</a>.</p>
    <p class="form-status cart-status" role="status" aria-live="polite"></p>
  </div>`;
const toggle = document.createElement('button');
toggle.type = 'button';
toggle.className = 'cart-toggle';
toggle.hidden = true;
toggle.innerHTML = 'Cart <span class="cart-count">0</span>';
document.body.append(drawer, toggle);

const openCart = () => closed ? showClosed() : drawer.classList.add('open');
toggle.addEventListener('click', openCart);
// "Pre-order" links scroll to the catalog once it has loaded; otherwise they go to the old store.
document.addEventListener('click', e => {
  if (!e.target.closest('a[data-cart]')) return;
  if (closed) { e.preventDefault(); showClosed(); return; }
  if (!lookup.size) return;
  e.preventDefault();
  const shop = document.querySelector('[data-shop]');
  if (shop) shop.scrollIntoView({ behavior: 'smooth' });
});
drawer.querySelector('.cart-close').addEventListener('click', () => drawer.classList.remove('open'));

const pickupSel = drawer.querySelector('.cart-pickup');
const noteEl = drawer.querySelector('.cart-note');
const deliveryEl = drawer.querySelector('.cart-delivery');
const slotKey = s => `${s.date}|${s.type}`;
const chosen = () => schedule.find(s => slotKey(s) === pickupSel.value);
const isDelivery = () => chosen()?.type === 'delivery';
const showNote = () => {
  const slot = chosen();
  noteEl.textContent = slot ? NOTES[slot.type](slot) : 'No order dates are open right now. Please call (707) 321-1778.';
  deliveryEl.hidden = !isDelivery();
};
pickupSel.addEventListener('change', () => { showNote(); renderCart(); });
function setSchedule(list) {
  schedule = list;
  pickupSel.replaceChildren(...list.map(s =>
    new Option(`${orderingText.day(s.date)} – ${s.type === 'delivery' ? 'Delivery' : 'Market pick-up'}`, slotKey(s))));
  drawer.querySelector('.cart-checkout').disabled = !list.length || !cart.length;
  showNote();
}
showNote();

function renderCart() {
  const linesEl = drawer.querySelector('.cart-lines');
  linesEl.innerHTML = cart.length ? cart.map(l => {
    const v = lookup.get(l.id);
    return v ? `<div class="cart-line" data-id="${esc(l.id)}">
      <span class="n">${esc(v.name)}</span>
      <span class="q"><button type="button" data-d="-1" aria-label="Remove one">&minus;</button>${l.qty}<button type="button" data-d="1" aria-label="Add one">+</button></span>
      <span class="p">${money(v.price * l.qty)}</span>
      <button type="button" class="cart-del" data-del aria-label="Remove ${esc(v.name)} from cart"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6"/></svg></button></div>` : '';
  }).join('') : '<p class="cart-empty">Your cart is empty.</p>';
  const total = cart.reduce((s, l) => s + (lookup.get(l.id)?.price ?? 0) * l.qty, 0);
  drawer.querySelector('.cart-total b').textContent = money(total);
  drawer.querySelector('.cart-clear').hidden = !cart.length;
  const status = drawer.querySelector('.cart-status');
  const short = cart.length && isDelivery() && total < MIN_ORDER;
  if (short) status.textContent = `The minimum order is ${money(MIN_ORDER)}. Add ${money(MIN_ORDER - total)} more.`;
  else if (status.dataset.min) status.textContent = '';
  status.dataset.min = short ? '1' : '';
  drawer.querySelector('.cart-checkout').disabled = !cart.length || !schedule.length || short;
  toggle.querySelector('.cart-count').textContent = count();
  toggle.hidden = closed || !lookup.size || !count();
}

drawer.querySelector('.cart-lines').addEventListener('click', e => {
  const line = cart.find(l => l.id === e.target.closest('.cart-line')?.dataset.id);
  if (!line) return;
  if (e.target.closest('[data-del]')) cart = cart.filter(l => l !== line);
  else {
    const btn = e.target.closest('button[data-d]');
    if (!btn) return;
    line.qty = Math.min(line.qty + Number(btn.dataset.d), limit(line.id));
    if (line.qty < 1) cart = cart.filter(l => l !== line);
  }
  save();
});

drawer.querySelector('.cart-clear').addEventListener('click', () => { cart = []; save(); });

// An unchanged order keeps its id, so a double click or retry can't create a second checkout.
let attempt;
drawer.querySelector('.cart-checkout').addEventListener('click', async e => {
  const status = drawer.querySelector('.cart-status');
  const q = s => drawer.querySelector(s).value.trim();
  const delivery = isDelivery();
  const slot = chosen();
  if (delivery && (!q('.cart-street') || !q('.cart-city') || !/^\d{5}$/.test(q('.cart-zip')))) {
    status.textContent = 'Please enter your full delivery address, including a 5-digit zip.';
    return;
  }
  e.target.disabled = true;
  status.textContent = 'Taking you to secure checkout…';
  try {
    const order = {
      lines: cart.map(({ id, qty }) => ({ id, qty })),
      pickup: slot?.date,
      type: slot?.type,
      ...(delivery ? { address: { street: q('.cart-street'), city: q('.cart-city'), zip: q('.cart-zip') }, billing: q('.cart-billing') } : {}),
      returnUrl: location.href
    };
    const same = JSON.stringify(order);
    if (attempt?.order !== same) attempt = { order: same, id: crypto.randomUUID() };
    const res = await fetch(`${API}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...order, requestId: attempt.id })
    });
    const data = await res.json();
    if (data.closed) { closed = true; status.textContent = ''; e.target.disabled = false; renderCart(); showClosed(); return; }
    if (!data.ok) { attempt = undefined; throw new Error(data.error || 'checkout'); }
    location.href = data.url;
  } catch (err) {
    status.textContent = err.message && err.message !== 'checkout' && !/fetch|Failed|Load/i.test(err.message)
      ? err.message
      : 'Something went wrong. Please call (707) 321-1778 to order.';
    e.target.disabled = false;
  }
});

// Square serves multi-megabyte originals, so on Vercel they go through its image resizer (falling back to the original).
const LOCAL = /^(localhost|127\.)/.test(location.hostname);
const shrink = u => LOCAL ? u : `/_vercel/image?url=${encodeURIComponent(u)}&w=640&q=75`;
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.full) return;
  img.src = img.dataset.full;
  delete img.dataset.full;
}, true);

function card(item) {
  const options = item.variations;
  const multi = options.length > 1;
  const first = options.find(v => !v.soldOut) ?? options[0];
  const img = item.image
    ? `<img src="${esc(shrink(item.image))}" alt="${esc(item.name)}" loading="lazy" decoding="async" data-full="${esc(item.image)}">`
    : '<div class="ph" aria-hidden="true"></div>';
  return `<article class="product reveal in">${img}<div class="body">
    <div class="row"><h3>${esc(item.name)}</h3><span class="price">${multi ? 'From ' : ''}${money(Math.min(...options.map(v => v.price)))}</span></div>
    ${item.description ? `<p>${esc(item.description)}</p>` : ''}
    <div class="buy">
      ${multi ? `<select aria-label="Choose ${esc(item.name)} option">${options.map(v => `<option value="${esc(v.id)}"${v.soldOut ? ' disabled' : ''}>${esc(v.name)} &ndash; ${money(v.price)}${v.soldOut ? ' (sold out)' : ''}</option>`).join('')}</select>` : ''}
      <button type="button" class="btn-primary add" data-id="${esc(first.id)}"${options.every(v => v.soldOut) ? ' disabled>Sold out' : closed ? '>Ordering paused' : '>Add to cart'}</button>
    </div></div></article>`;
}

// In-person-only items from the Square "Market Preview" category: no cart or category headings.
function previewCard(item) {
  const img = item.image
    ? `<img src="${esc(shrink(item.image))}" alt="${esc(item.name)}" loading="lazy" decoding="async" data-full="${esc(item.image)}">`
    : '<div class="ph" aria-hidden="true"></div>';
  const price = item.price == null ? '' : `<span class="price">${item.from ? 'From ' : ''}${money(item.price)}</span>`;
  return `<article class="product reveal in">${img}<div class="body"><div class="row"><h3>${esc(item.name)}</h3>${price}</div>${item.description ? `<p>${esc(item.description)}</p>` : ''}</div></article>`;
}

function renderPreview(list) {
  const host = document.querySelector('[data-preview]');
  if (!host || !list?.length) return;
  host.innerHTML = `<div class="products">${list.map(previewCard).join('')}</div>`;
}

async function init() {
  const hosts = [...document.querySelectorAll('[data-shop]')];
  if (!hosts.length && !document.querySelector('[data-preview]')) return;
  const status = await window.orderingStatus;
  closed = !status.open;
  pauseMessage = status.message;
  if (closed) showClosed();
  const unavailable = host => {
    host.innerHTML = '<p class="group-sub">We can&rsquo;t show our items right now. Please call <a href="tel:+17073211778" style="text-decoration:underline">(707) 321-1778</a>.</p>';
  };
  try {
    const res = await fetch(`${API}/catalog`, { signal: AbortSignal.timeout(15000) });
    const { ok, items, preview } = await res.json();
    if (!ok) return hosts.forEach(unavailable);
    renderPreview(preview);
    if (!items.length) return hosts.forEach(unavailable);
    setSchedule(status.schedule);
    items.forEach(i => i.variations.forEach(v => lookup.set(v.id, {
      name: i.variations.length > 1 ? `${i.name} (${v.name})` : i.name,
      price: v.price,
      max: v.soldOut ? 0 : v.max ?? 20
    })));
    if (!closed) recheckCart();
    hosts.forEach(host => {
      const wanted = (host.dataset.shop || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const shown = wanted.length ? items.filter(i => wanted.includes(i.category.toLowerCase())) : items;
      if (!shown.length) return unavailable(host);
      host.innerHTML = `<div class="products">${shown.map(card).join('')}</div>`;
      // Keep heading levels in order where no section heading comes before the items.
      if (!host.closest('section').querySelector('h2')) host.querySelectorAll('h3').forEach(h => h.setAttribute('aria-level', '2'));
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
    hosts.forEach(unavailable);
  }
}

init();
