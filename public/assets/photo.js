// Product photos on the menu (from the WhiteLabel buyer menu, Dec 2026): a small square on each line,
// and tapping it to see it big. Swipe for the next or previous product's photo (wrapping around; ‹ ›
// or the arrow keys on a computer), pinch or double-tap to zoom up to 4x and drag to look around.
// Under the big photo: the product's name, how much is left and its prices, each with an Add button
// (the menu fills that part in, so a customer can shop just by swiping). Closes with the X, Esc, or a
// tap on the dark area.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const touch = () => window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

// p: { id, name, photo: { full, thumb } }. Nothing when there's no photo.
export function photoThumb(p) {
  if (!p.photo) return '';
  return `<button type="button" class="thumb" data-photo="${esc(p.photo.full)}" data-id="${esc(p.id)}" data-label="${esc(p.name)}" aria-label="See the photo of ${esc(p.name)}">`
    + `<img src="${esc(p.photo.thumb)}" alt="" loading="lazy" decoding="async"></button>`;
}
// Tapping a photo opens the big view with every photo shown on the page, in page order.
// extra(id, el): fills in the part under the name (the menu's prices and Add buttons).
export function bindPhotos(root = document, { extra } = {}) {
  root.querySelectorAll('[data-photo]').forEach(b => {
    b.onclick = e => {
      e.preventDefault();
      const all = [...root.querySelectorAll('[data-photo]')].filter(x => x === b || x.getClientRects().length);
      const items = all.map(x => { const t = x.querySelector('img'); return { id: x.dataset.id, full: x.dataset.photo, thumb: t ? (t.currentSrc || t.src) : '', label: x.dataset.label || '' }; });
      openPhotos(items, Math.max(0, all.indexOf(b)), { extra });
    };
  });
}

// The big view. Each photo opens at once with its small copy (already loaded), then swaps in the full one.
export function openPhotos(items, start = 0, { extra } = {}) {
  if (!items.length) return;
  const back = document.activeElement, phone = touch(), many = items.length > 1;
  const hint = many ? (phone ? 'Swipe for more' : '← → for more') : (phone ? 'Pinch or double-tap to zoom' : 'Scroll or double-click to zoom');
  const o = document.createElement('div');
  o.className = 'photoview'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true');
  o.innerHTML = `<figure><div class="pvstage"><img alt="" draggable="false"></div>`
    + `<figcaption aria-live="polite"><span class="pvname"></span><div class="pvextra"></div></figcaption><p class="pvhint"></p></figure>`
    + (many ? `<p class="pvcount"></p><button type="button" class="pvnav prev" aria-label="Previous photo">‹</button><button type="button" class="pvnav next" aria-label="Next photo">›</button>` : '')
    + `<button type="button" class="pvclose" aria-label="Close">✕</button>`;
  const img = o.querySelector('img'), name = o.querySelector('.pvname'), more = o.querySelector('.pvextra'), note = o.querySelector('.pvhint'), count = o.querySelector('.pvcount');
  const loaded = new Set();
  let i = Math.min(Math.max(0, start), items.length - 1), shown = 0;
  const show = () => {
    const it = items[i], t = ++shown;
    name.textContent = it.label;
    if (extra) extra(it.id, more); else more.innerHTML = '';
    img.alt = it.label; o.setAttribute('aria-label', it.label || 'Photo');
    if (count) count.textContent = `${i + 1} of ${items.length}`;
    if (loaded.has(it.full) || !it.thumb || it.thumb === it.full) { img.src = it.full; note.textContent = hint; return; }
    img.src = it.thumb; note.textContent = 'Loading the full photo…';
    const full = new Image();
    full.onload = () => { loaded.add(it.full); if (t === shown && o.isConnected) { img.src = it.full; note.textContent = hint; } };
    full.onerror = () => { if (t === shown) note.textContent = "The full photo didn't load. Try again in a moment."; };
    full.src = it.full;
  };
  const go = dir => { if (many) z.slide(dir, () => { i = (i + dir + items.length) % items.length; show(); }); };
  const z = zoomable(o.querySelector('.pvstage'), img, many ? go : null);
  show();
  const close = () => { o.remove(); document.removeEventListener('keydown', key); document.body.style.overflow = ''; if (back && back.focus) back.focus(); };
  const key = e => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else z.key(e.key);
  };
  o.onclick = e => { if (e.target === o || e.target.tagName === 'FIGURE') close(); };
  o.querySelector('.pvclose').onclick = close;
  if (many) { o.querySelector('.pvnav.prev').onclick = () => go(-1); o.querySelector('.pvnav.next').onclick = () => go(1); }
  o.addEventListener('gesturestart', e => e.preventDefault());   // Safari: zoom the photo, not the page
  document.addEventListener('keydown', key);
  document.body.style.overflow = 'hidden';
  document.body.append(o);
  o.querySelector('.pvclose').focus();
  return { refresh: show, close };
}

// Pinch, drag, double-tap and wheel zoom inside a square box (the photo never leaves an edge of the
// box), and, when not zoomed, a sideways swipe that calls onSwipe(1) for the next photo (finger moved
// left) or onSwipe(-1) for the one before. slide(dir, swap) animates the change.
function zoomable(stage, img, onSwipe) {
  const MAX = 4, pts = new Map();   // past 4x a 2400 px photo is blurry on a phone
  const still = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let s = 1, x = 0, y = 0, pinch = null, pan = null, moved = false, lastTap = null, swiping = false, sliding = false;
  const at = e => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }; };
  const clamp = () => {
    const mx = stage.clientWidth * (s - 1) / 2, my = stage.clientHeight * (s - 1) / 2;
    x = Math.max(-mx, Math.min(mx, x)); y = Math.max(-my, Math.min(my, y));
  };
  const apply = anim => {
    img.style.transition = anim ? 'transform .2s ease' : 'none';
    img.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    stage.classList.toggle('zoomed', s > 1.01);
  };
  // zoom to ns, keeping the point c (from the box's center) still
  const zoomTo = (ns, c, anim) => {
    ns = Math.max(1, Math.min(MAX, ns));
    const k = ns / s; x = c.x - (c.x - x) * k; y = c.y - (c.y - y) * k; s = ns;
    clamp(); apply(anim);
  };
  const reset = () => { s = 1; x = 0; y = 0; apply(true); };
  const two = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
  stage.addEventListener('pointerdown', e => {
    if (sliding) return;
    try { stage.setPointerCapture(e.pointerId); } catch { /* already released */ }
    pts.set(e.pointerId, at(e));
    if (pts.size === 1) { pan = { p: at(e), x, y, t: Date.now() }; moved = false; swiping = false; }
    else if (pts.size === 2) { pinch = { m: two(), s, x, y }; pan = null; moved = true; swiping = false; }
  });
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, at(e));
    if (pinch && pts.size >= 2) {
      const m = two(), ns = Math.max(1, Math.min(MAX, pinch.s * m.d / pinch.m.d)), k = ns / pinch.s;
      s = ns;
      x = pinch.m.x - (pinch.m.x - pinch.x) * k + (m.x - pinch.m.x);
      y = pinch.m.y - (pinch.m.y - pinch.y) * k + (m.y - pinch.m.y);
      clamp(); apply(false);
    } else if (pan) {
      const c = at(e), dx = c.x - pan.p.x, dy = c.y - pan.p.y;
      if (Math.hypot(dx, dy) > 6) moved = true;
      if (!moved) return;
      if (s > 1.01) { stage.classList.add('dragging'); x = pan.x + dx; y = pan.y + dy; clamp(); apply(false); }
      else if (onSwipe) { swiping = true; img.style.transition = 'none'; img.style.transform = `translate(${dx}px, 0px)`; }   // the photo follows the finger
    }
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return;
    const c = pts.get(e.pointerId);
    pts.delete(e.pointerId);
    stage.classList.remove('dragging');
    if (pts.size === 1) { pinch = null; swiping = false; pan = { p: [...pts.values()][0], x, y, t: Date.now() }; return; }   // one finger left: keep moving with it
    if (pts.size) return;
    const p0 = pan;
    pinch = null; pan = null;
    if (swiping) {
      swiping = false; lastTap = null;
      const dx = c.x - p0.p.x, dy = c.y - p0.p.y, ms = Math.max(1, Date.now() - p0.t);
      const far = Math.abs(dx) > Math.max(50, stage.clientWidth * 0.18), flick = Math.abs(dx) > 25 && Math.abs(dx) / ms > 0.5;
      if (e.type !== 'pointercancel' && Math.abs(dx) > Math.abs(dy) && (far || flick)) onSwipe(dx < 0 ? 1 : -1);   // finger moved left: the next one
      else { x = 0; y = 0; apply(true); }   // not far enough: back into place
      return;
    }
    if (e.type === 'pointercancel' || moved) { lastTap = null; return; }
    const now = Date.now();
    if (lastTap && now - lastTap.t < 350 && Math.hypot(c.x - lastTap.c.x, c.y - lastTap.c.y) < 30) {
      lastTap = null;
      if (s > 1.01) reset(); else zoomTo(2.5, c, true);
    } else lastTap = { t: now, c };
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', e => { e.preventDefault(); if (!sliding) zoomTo(s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), at(e), false); }, { passive: false });
  return {
    key(k) {
      if (k === '+' || k === '=') zoomTo(s * 1.6, { x: 0, y: 0 }, true);
      else if (k === '-') zoomTo(s / 1.6, { x: 0, y: 0 }, true);
      else if (k === '0') reset();
    },
    // The photo slides out (to the left for the next one), swap() changes it, and the new one slides in.
    slide(dir, swap) {
      if (sliding) return;
      const W = stage.clientWidth;
      const fresh = () => { s = 1; x = 0; y = 0; lastTap = null; stage.classList.remove('zoomed'); };
      if (still()) { swap(); fresh(); apply(false); return; }
      sliding = true;
      img.style.transition = 'transform .16s ease-in, opacity .16s ease-in';
      img.style.transform = `translate(${-dir * W}px, 0px) scale(${s})`;
      img.style.opacity = '0';
      setTimeout(() => {
        swap(); fresh();
        img.style.transition = 'none';
        img.style.transform = `translate(${dir * W}px, 0px) scale(1)`;
        void img.offsetWidth;
        img.style.transition = 'transform .2s ease-out, opacity .2s ease-out';
        img.style.transform = 'translate(0px, 0px) scale(1)';
        img.style.opacity = '1';
        setTimeout(() => { sliding = false; }, 210);
      }, 160);
    },
  };
}
