(function () {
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
