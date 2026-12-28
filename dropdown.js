// Replaces native <select> menus with an on-brand dropdown. The real <select> stays in the page
// (hidden), so forms, change events and scripts that set its value or options keep working.
(function () {
  const OPEN = 'dd-open';
  let uid = 0;

  function enhance(select) {
    if (select.dataset.dd) return;
    select.dataset.dd = '1';

    const wrap = document.createElement('div');
    wrap.className = 'dd';
    select.parentNode.insertBefore(wrap, select);
    select.classList.add('dd-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const id = 'dd' + (++uid);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dd-btn';
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', id);
    const label = select.getAttribute('aria-label') || (select.closest('label')?.firstChild?.textContent || '').trim();
    const text = document.createElement('span');
    text.className = 'dd-text';
    btn.append(text);

    const list = document.createElement('ul');
    list.className = 'dd-list';
    list.id = id;
    list.setAttribute('role', 'listbox');
    list.tabIndex = -1;
    list.hidden = true;
    wrap.append(btn, list, select);

    let active = -1;
    const options = () => [...list.children];

    function render() {
      list.innerHTML = '';
      [...select.options].forEach((o, i) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.className = 'dd-opt';
        li.dataset.i = i;
        li.textContent = o.textContent;
        if (o.disabled) { li.setAttribute('aria-disabled', 'true'); li.classList.add('is-disabled'); }
        li.setAttribute('aria-selected', o.selected ? 'true' : 'false');
        list.append(li);
      });
      sync();
    }

    function sync() {
      const sel = select.options[select.selectedIndex];
      text.textContent = sel ? sel.textContent : '';
      // The spoken name has to include the visible choice, not just the field's label.
      if (label) btn.setAttribute('aria-label', `${label}: ${text.textContent}`);
      btn.disabled = select.disabled || !select.options.length;
      options().forEach((li, i) => li.setAttribute('aria-selected', i === select.selectedIndex ? 'true' : 'false'));
    }

    function setActive(i) {
      const items = options();
      if (!items.length) return;
      active = Math.max(0, Math.min(items.length - 1, i));
      items.forEach((li, n) => li.classList.toggle('is-active', n === active));
      // Scroll only the list itself, never the page.
      const li = items[active];
      if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop - 6;
      else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight + 6;
    }

    function open() {
      if (btn.disabled || !list.hidden) return;
      document.querySelectorAll('.dd.' + OPEN).forEach(d => d.dispatchEvent(new Event('dd-close')));
      list.hidden = false;
      wrap.classList.add(OPEN);
      btn.setAttribute('aria-expanded', 'true');
      // Flip upward when there is more room above, e.g. inside the cart drawer.
      const r = btn.getBoundingClientRect();
      const room = window.innerHeight - r.bottom;
      wrap.classList.toggle('dd-up', room < Math.min(list.scrollHeight, 260) + 16 && r.top > room);
      setActive(select.selectedIndex);
    }

    function close(focus) {
      if (list.hidden) return;
      list.hidden = true;
      wrap.classList.remove(OPEN, 'dd-up');
      btn.setAttribute('aria-expanded', 'false');
      if (focus) btn.focus();
    }

    function choose(i) {
      const o = select.options[i];
      if (!o || o.disabled) return;
      if (select.selectedIndex !== i) {
        select.selectedIndex = i;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sync();
      close(true);
    }

    btn.addEventListener('click', () => (list.hidden ? open() : close(true)));
    list.addEventListener('click', e => {
      const li = e.target.closest('.dd-opt');
      if (li) choose(Number(li.dataset.i));
    });
    list.addEventListener('mousemove', e => {
      const li = e.target.closest('.dd-opt');
      if (li && !li.classList.contains('is-disabled')) setActive(Number(li.dataset.i));
    });
    list.addEventListener('mousedown', e => e.preventDefault());

    btn.addEventListener('keydown', e => {
      const k = e.key;
      if (list.hidden) {
        if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { e.preventDefault(); open(); }
        return;
      }
      const step = dir => {
        let i = active + dir;
        while (options()[i]?.classList.contains('is-disabled')) i += dir;
        if (options()[i]) setActive(i);
      };
      if (k === 'ArrowDown') { e.preventDefault(); step(1); }
      else if (k === 'ArrowUp') { e.preventDefault(); step(-1); }
      else if (k === 'Home') { e.preventDefault(); setActive(0); }
      else if (k === 'End') { e.preventDefault(); setActive(options().length - 1); }
      else if (k === 'Enter' || k === ' ') { e.preventDefault(); choose(active); }
      else if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (k === 'Tab') close(false);
      else if (k.length === 1) {
        const i = [...select.options].findIndex((o, n) => !o.disabled && n !== active && o.textContent.trim().toLowerCase().startsWith(k.toLowerCase()));
        if (i >= 0) setActive(i);
      }
    });

    wrap.addEventListener('dd-close', () => close(false));
    document.addEventListener('click', e => { if (!wrap.contains(e.target)) close(false); });
    select.addEventListener('change', sync);
    new MutationObserver(render).observe(select, { childList: true, subtree: true, characterData: true });
    new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ['disabled'] });
    render();
  }

  const scan = root => (root.querySelectorAll ? root.querySelectorAll('select:not([data-dd])') : []).forEach(enhance);
  scan(document);
  new MutationObserver(muts => {
    for (const m of muts) m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.matches?.('select:not([data-dd])')) enhance(n);
      else scan(n);
    });
  }).observe(document.body, { childList: true, subtree: true });
})();
