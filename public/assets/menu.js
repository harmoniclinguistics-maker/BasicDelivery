// The menu (/). Each product, as on the WhiteLabel menu: a small photo (tap it to see it big and swipe
// through the others), the name and price, how much is left, the description behind a Description
// button, and Add. A product with more than one price opens its options under the line (and under the
// big photo, where each option has its own Add).
import { esc, toast } from './ui.js';
import { money, availableText, priceFrom, usedInCart, priceCart } from './rules.js';
import { photoThumb, bindPhotos } from './photo.js';
import { startPage, getCart, addToCart, cartBar } from './shop.js';

const page = document.getElementById('page');
let store = null;
let cat = '';
try { cat = sessionStorage.getItem('bd-cat') || ''; } catch { /* private mode */ }
const openAbout = new Set(), openOpts = new Set();

const inStock = () => store.products.filter(p => p.available > 0);
const byId = id => store.products.find(p => p.id === id);
const fits = (p, o) => usedInCart(getCart(), p) + Number(o.uses) <= Number(p.available) + 1e-9;
const countOf = (p, label) => getCart().filter(c => c.id === p.id && c.label === label).reduce((s, c) => s + c.qty, 0);
const totalInCart = p => getCart().filter(c => c.id === p.id).reduce((s, c) => s + c.qty, 0);

function add(p, o, { quiet = true } = {}) {
  if (!fits(p, o)) { if (!quiet) toast(`That's all of ${p.name} we have right now.`); return false; }
  addToCart(p.id, o.label);
  if (!quiet) toast(`Added ${p.prices.length > 1 ? o.label + ' of ' : ''}${p.name}`);
  updateBar();
  return true;
}
function updateBar() { cartBar(priceCart(getCart(), store.products, store.delivery).subtotal); }

const optButtons = p => `<div class="opts">${p.prices.map(o => {
  const n = countOf(p, o.label);
  return `<button type="button" class="opt" data-opt="${esc(o.label)}" ${fits(p, o) ? '' : 'disabled'} aria-label="Add ${esc(o.label)} for ${esc(money(o.price))}">
    <span>${esc(o.label)}</span><b>${esc(money(o.price))}</b>${n ? `<span class="n">${n} in cart</span>` : `<span class="n">Add</span>`}</button>`;
}).join('')}</div>`;

function row(p) {
  const multi = p.prices.length > 1, n = totalInCart(p), aboutOn = openAbout.has(p.id), optsOn = openOpts.has(p.id);
  const one = p.prices[0], canAdd = multi || (one && fits(p, one));
  return `<li class="item" data-id="${esc(p.id)}">
    <div class="main">${photoThumb(p)}<div class="body">
      <div class="left"><h2>${esc(p.name)}</h2>
        <div class="meta"><span class="amt">${esc(availableText(p.available, p.unit))}</span>
          ${p.description ? `<button type="button" class="pill" data-about aria-expanded="${aboutOn}"><span>Description</span><span class="chev" aria-hidden="true">${aboutOn ? '▾' : '▸'}</span></button>` : ''}</div>
        ${n ? `<div class="incart">${n} in cart</div>` : ''}</div>
      <div class="right"><span class="price">${esc(priceFrom(p.prices))}</span>
        <button type="button" class="addbtn" data-add ${multi ? `aria-expanded="${optsOn}"` : ''} ${canAdd ? '' : 'disabled'}>${multi ? (optsOn ? 'Hide' : 'Add') : canAdd ? 'Add' : 'All in cart'}</button></div>
    </div></div>
    ${p.description ? `<div class="about" ${aboutOn ? '' : 'hidden'}>${esc(p.description).replace(/\n+/g, '<br><br>')}</div>` : ''}
    ${multi && optsOn ? optButtons(p) : ''}
  </li>`;
}

// Under the big photo: how much is left, every price with Add, and the description.
function photoExtra(id, el) {
  const p = byId(id);
  if (!p) { el.innerHTML = ''; return; }
  const draw = () => {
    el.innerHTML = `<p class="pvamt">${esc(availableText(p.available, p.unit))}</p>${optButtons(p)}
      ${p.description ? `<div class="desc"><button type="button" class="pill" aria-expanded="false"><span>Description</span><span class="chev" aria-hidden="true">▸</span></button><p hidden>${esc(p.description).replace(/\n+/g, '<br><br>')}</p></div>` : ''}`;
    el.querySelectorAll('[data-opt]').forEach(b => b.onclick = () => { const o = p.prices.find(x => x.label === b.dataset.opt); if (o && add(p, o, { quiet: true })) { draw(); redrawRow(p.id); } });
    const d = el.querySelector('.desc .pill');
    if (d) d.onclick = () => { const on = d.getAttribute('aria-expanded') !== 'true'; d.setAttribute('aria-expanded', on); d.querySelector('.chev').textContent = on ? '▾' : '▸'; el.querySelector('.desc p').hidden = !on; };
  };
  draw();
}

function bindRow(li) {
  const p = byId(li.dataset.id);
  const a = li.querySelector('[data-about]');
  if (a) a.onclick = () => { openAbout.has(p.id) ? openAbout.delete(p.id) : openAbout.add(p.id); redrawRow(p.id); };
  li.querySelector('[data-add]').onclick = () => {
    if (p.prices.length > 1) { openOpts.has(p.id) ? openOpts.delete(p.id) : openOpts.add(p.id); redrawRow(p.id); }
    else if (add(p, p.prices[0])) redrawRow(p.id);
  };
  li.querySelectorAll('[data-opt]').forEach(b => b.onclick = () => { const o = p.prices.find(x => x.label === b.dataset.opt); if (o && add(p, o)) redrawRow(p.id); });
}
function redrawRow(id) {
  const li = page.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
  const p = byId(id);
  if (!li || !p) return;
  const t = document.createElement('template');
  t.innerHTML = row(p).trim();
  const fresh = t.content.firstElementChild;
  li.replaceWith(fresh);
  bindRow(fresh);
  bindPhotos(page, { extra: photoExtra });
}

function render() {
  const items = inStock();
  const cats = [...new Set(items.map(p => p.category).filter(Boolean))];
  if (cat && !cats.includes(cat)) cat = '';
  const shown = cat ? items.filter(p => p.category === cat) : items;
  const d = store.delivery;
  const line = [d.fee ? `Delivery ${money(d.fee)}` : 'Free delivery', d.minimum ? `${money(d.minimum)} minimum` : '', d.payment].filter(Boolean).join('. ');
  page.innerHTML = `${items.length ? `<p class="deliveryline">${esc(line)}.</p>` : ''}
    ${cats.length > 1 ? `<div class="cats" role="tablist">${['', ...cats].map(c => `<button type="button" role="tab" data-cat="${esc(c)}" class="${c === cat ? 'on' : ''}" aria-selected="${c === cat}">${esc(c || 'All')}</button>`).join('')}</div>` : ''}
    ${shown.length ? `<ul class="list">${shown.map(row).join('')}</ul>` : '<div class="list empty">Nothing is on the menu right now. Check back soon.</div>'}`;
  page.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { cat = b.dataset.cat; try { sessionStorage.setItem('bd-cat', cat); } catch { /* private mode */ } render(); });
  page.querySelectorAll('.item').forEach(bindRow);
  bindPhotos(page, { extra: photoExtra });
  updateBar();
}

async function load(first = false) {
  try { store = await startPage('menu'); render(); }
  catch (e) { if (first || !store) page.innerHTML = `<p class="state"><b>The menu couldn't load.</b>${esc(e.message)}</p>`; }
}
load(true);
// Stays current when the page comes back to the screen (stock changes as things sell).
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && store && !document.querySelector('.photoview')) load(); });
