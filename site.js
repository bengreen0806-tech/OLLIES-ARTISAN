(function () {
  // Screen reader structure, set here so the pages keep their styling.
  document.querySelectorAll('footer h4, .info-strip h3').forEach(h => h.setAttribute('aria-level', '2'));
  const announce = document.querySelector('.announce');
  announce?.setAttribute('role', 'region');
  announce?.setAttribute('aria-label', 'Announcement');

  // Whether online ordering is open. Pages are written in their paused wording and only switch to the
  // pre-order wording (data-open) once the server confirms it; any failure to check leaves them paused.
  window.orderingStatus = (async () => {
    const paused = { open: false, message: '', schedule: [] };
    try {
      const res = await fetch('https://ypkavtswovnqmermrkzk.supabase.co/functions/v1/catalog?status', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      const data = await res.json();
      const extra = { message: String(data.message || ''), turnstile: data.turnstile };
      if (!data.ok || data.ordering !== true || !data.schedule?.length) return { ...paused, ...extra };
      return { open: true, message: '', schedule: data.schedule, turnstile: data.turnstile };
    } catch {
      return paused;
    }
  })();

  const day = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const clock = hhmm => {
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
  };
  window.orderingText = { day, cutoff: c => `${day(c.slice(0, 10))} at ${clock(c.slice(11))}` };

  // Text for elements that name specific order dates, built from the server's list.
  const DATES = {
    preorder: list => 'Order dates: ' + list.map(s =>
      `${day(s.date)}, ${s.type === 'delivery' ? 'delivery' : 'market pick-up'} ${s.window} (order by ${window.orderingText.cutoff(s.cutoff)})`).join('; ') + '.',
    delivery: list => {
      const dates = list.filter(s => s.type === 'delivery');
      return dates.length
        ? `Delivery is available on ${dates.map(s => `${day(s.date)}, ${s.window}`).join('; ')}. If you'd like a specific time within that window, add it to the Notes section at checkout. We'll do our best to accommodate requests, but can't guarantee exact delivery times.`
        : 'The current order dates are for market pick-up only.';
    },
    market: list => {
      const next = list.find(s => s.type === 'market');
      return next && `These are not available for pre-order. Come see us at the Napa Farmers Market on ${day(next.date)}, ${next.window} – first come, first served.`;
    },
    marketDay: list => {
      const next = list.find(s => s.type === 'market');
      return next && `${day(next.date).split(',')[0]} market preview`;
    }
  };

  // Stands in for the market wording while no market date is listed, e.g. when the market takes a break.
  const DELIVERY_ONLY = {
    'Pre-order bread & bagels for the Napa Farmers Market, Tue & Sat →': 'Pre-order bread & bagels for home delivery →',
    'Pre-order all your favorites for pick-up at the Napa Farmers Market. Your order will be waiting at our booth.': 'Pre-order all your favorites for home delivery, fresh-baked and brought to your doorstep.',
    'Pre-order for the market': 'Pre-order for delivery',
    'Pre-order our sourdough bread, bagels and more for delivery or pick-up at the Napa Farmers Market.': 'Pre-order our sourdough bread, bagels and more for home delivery.',
    'Pre-order a one-off loaf for the next market day instead.': 'Pre-order a one-off loaf for the next delivery day instead.'
  };

  window.orderingStatus.then(({ open, schedule }) => {
    if (!open) return;
    const noMarket = !schedule.some(s => s.type === 'market');
    document.querySelectorAll('[data-open]').forEach(el => {
      el.textContent = (noMarket && DELIVERY_ONLY[el.dataset.open]) || el.dataset.open;
    });
    const headline = document.querySelector('h1 em');
    if (noMarket && headline?.textContent === 'market.') {
      headline.textContent = 'delivery.';
      headline.previousSibling.textContent = 'Pre-order for ';
    }
    document.querySelectorAll('[data-dates]').forEach(el => {
      const text = DATES[el.dataset.dates]?.(schedule);
      if (text) el.textContent = text;
    });
  });

  const menu = document.getElementById('site-menu');
  const openBtn = document.querySelector('.menu-btn');
  if (menu && openBtn) {
    const open = () => { menu.showModal(); openBtn.setAttribute('aria-expanded', 'true'); };
    const close = () => menu.close();
    openBtn.addEventListener('click', open);
    menu.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    // Clicking the dimmed area outside the popover closes it
    menu.addEventListener('click', e => {
      if (e.target === menu) {
        const r = menu.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) close();
      }
    });
    menu.addEventListener('close', () => { openBtn.setAttribute('aria-expanded', 'false'); openBtn.focus(); });
    // Same-page links (e.g. #marketing) must close the menu so the page can scroll
    menu.addEventListener('click', e => { if (e.target.closest('a')) close(); });
  }

  // Logo on the home page scrolls to the top instead of reloading
  const home = document.querySelector('.logo[data-home]');
  if (home) {
    home.addEventListener('click', e => {
      e.preventDefault();
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
  }

  // Fade sections in as they scroll into view
  const items = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(entries => {
      entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { threshold: 0.12 });
    items.forEach(el => io.observe(el));
  } else {
    items.forEach(el => el.classList.add('in'));
  }
})();
