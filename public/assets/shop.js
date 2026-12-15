// The customer pages' shared parts: the store's data, the header (banner logo or name), the tab bar,
// the cart (kept on this phone) and the age question.
import { api, esc, $ } from './ui.js';
import { money } from './rules.js';

// ---------- the store's data ----------
let store = null;
export async function loadStore() {
  store = await api('GET', '/api/store');
  try { localStorage.setItem('bd-store-head', JSON.stringify({ business: store.business, banner: store.banner, budtender: store.budtender })); } catch { /* private mode */ }
  return store;
}
// The last header seen, so the next page shows the logo at once instead of a blank strip.
export function cachedHead() { try { return JSON.parse(localStorage.getItem('bd-store-head') || 'null'); } catch { return null; } }

// ---------- the cart: [{ id, label, qty }] ----------
const KEY = 'bd-cart';
export function getCart() { try { const c = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(c) ? c.filter(x => x && x.id && x.label && x.qty > 0) : []; } catch { return []; } }
export function setCart(c) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* private mode */ } updateTabs(); }
export function addToCart(id, label, n = 1) {
  const c = getCart();
  const line = c.find(x => x.id === id && x.label === label);
  if (line) line.qty += n; else c.push({ id, label, qty: n });
  setCart(c.filter(x => x.qty > 0));
}
export const cartCount = () => getCart().reduce((s, x) => s + x.qty, 0);

// ---------- header and tabs ----------
export function header(head) {
  const el = $('#head');
  if (!el || !head) return;
  const b = head.business || {};
  document.title = document.title.includes('·') ? document.title.replace(/^.*·/, `${b.name} ·`) : b.name;
  el.innerHTML = `<a class="brand" href="/" aria-label="${esc(b.name)}, menu">${head.banner
      ? `<img class="banner" src="${esc(head.banner.url)}" alt="${esc(b.name)}"${head.banner.width ? ` width="${head.banner.width}" height="${head.banner.height}"` : ''}>`
      : `<span class="name">${esc(b.name)}</span>`}</a>
    ${b.phone ? `<a class="call" href="tel:${esc(b.phone.replace(/[^\d+]/g, ''))}">Call ${esc(b.phone)}</a>` : ''}`;
}
export function tabs(head, here) {
  const el = $('#tabs');
  if (!el) return;
  const t = [['/', 'Menu', 'menu'], ['/cart/', 'Cart', 'cart'], ...(head && head.budtender ? [['/ask/', 'Ask', 'ask']] : []), ['/account/', 'Account', 'account']];
  el.innerHTML = t.map(([href, label, k]) => `<a href="${href}" class="${k === here ? 'on' : ''}"${k === here ? ' aria-current="page"' : ''}>${label}${k === 'cart' ? '<span class="count" id="cartcount"></span>' : ''}</a>`).join('');
  updateTabs();
}
function updateTabs() {
  const c = document.getElementById('cartcount');
  if (c) { const n = cartCount(); c.textContent = n ? String(n) : ''; c.hidden = !n; }
}

// ---------- the age question (Settings → Age check) ----------
export function ageGate(age, head) {
  if (!age) return;
  try { if (localStorage.getItem('bd-age') === String(age)) return; } catch { /* ask */ }
  const o = document.createElement('div');
  o.className = 'agegate';
  const b = head && head.business ? head.business : {};
  o.innerHTML = `<div class="agebox" role="dialog" aria-modal="true" aria-labelledby="agettl">
    ${head && head.banner ? `<img class="agebanner" src="${esc(head.banner.url)}" alt="${esc(b.name)}">` : b.name ? `<p class="agename">${esc(b.name)}</p>` : ''}
    <h2 id="agettl">Are you ${age} or older?</h2><p class="muted">You must be ${age} or older to use this site.</p>
    <div class="agebtns"><button class="btn wide" id="age-yes">Yes, I'm ${age} or older</button><button class="btn line wide" id="age-no">No</button></div></div>`;
  document.body.appendChild(o);
  document.body.style.overflow = 'hidden';
  o.querySelector('#age-yes').onclick = () => { try { localStorage.setItem('bd-age', String(age)); } catch { /* ask again next time */ } o.remove(); document.body.style.overflow = ''; };
  o.querySelector('#age-no').onclick = () => { o.querySelector('.agebox').innerHTML = `<h2>Sorry</h2><p class="muted">This site is only for people ${age} and older.</p>`; };
  o.querySelector('#age-yes').focus();
}

// The cart bar on the menu: what's in the cart and a way to it.
export function cartBar(total) {
  const el = $('#cartbar');
  if (!el) return;
  const n = cartCount();
  el.hidden = !n;
  if (n) el.innerHTML = `<a class="cartlink" href="/cart/"><span>View cart <span class="muted-inv">(${n} ${n === 1 ? 'item' : 'items'})</span></span><b>${money(total)}</b></a>`;
}

export async function startPage(here) {
  const head = cachedHead();
  if (head) { header(head); tabs(head, here); }
  const s = await loadStore();
  header(s); tabs(s, here); ageGate(s.ageGate, s);
  return s;
}
