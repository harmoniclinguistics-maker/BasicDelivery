// The cart and checkout (/cart/). The cart is kept on this phone until the order is placed. Checking
// out needs a signed-in account (phone number and code); the server checks prices, stock, the minimum
// and the window again when the order is placed.
import { api, esc, busy } from './ui.js';
import { money, priceCart, usedInCart } from './rules.js';
import { startPage, getCart, setCart } from './shop.js';
import { signIn } from './signin.js';

const page = document.getElementById('page');
let store = null, me = null, co = null, pick = null, placed = null, clientId = null, problem = '', allDays = false;
const form = {};   // what's been typed, kept across redraws

const newClientId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

function linesHtml(priced, cart) {
  return `<ul class="cartlines">${priced.lines.map(l => {
    const p = store.products.find(x => x.id === l.id), o = p.prices.find(x => x.label === l.label);
    const more = usedInCart(cart, p) + Number(o.uses) <= Number(p.available) + 1e-9;
    return `<li class="cartline"><div class="what"><b>${esc(l.name)}</b><span>${p.prices.length > 1 ? esc(l.label) + ', ' : ''}${esc(money(l.price))} each</span></div>
      <div class="stepper"><button type="button" data-less="${esc(l.id)}|${esc(l.label)}" aria-label="One less">−</button><span>${l.qty}</span><button type="button" data-more="${esc(l.id)}|${esc(l.label)}" aria-label="One more" ${more ? '' : 'disabled'}>+</button></div>
      <span class="sum">${esc(money(l.lineTotal))}</span></li>`;
  }).join('')}</ul>`;
}

function windowsHtml() {
  const w = co && co.windows;
  if (!w) return '';
  if (!w.days.length) return `<div class="notice alert">${esc(w.message || 'There are no delivery windows open right now.')}</div>`;
  return `<h3 style="font-size:18px;margin:6px 0 10px">Delivery time</h3>${w.message ? `<p class="small muted" style="margin:0 0 10px">${esc(w.message)}</p>` : ''}
    <div class="windows">${w.days.filter((d, i) => allDays || i < 2 || (pick && pick.date === d.date)).map(d => `<div class="windays"><h3>${esc(d.label)}</h3><div class="winrow">${d.windows.map(x => {
      const on = pick && pick.date === d.date && pick.start === x.start;
      return `<button type="button" class="win" data-date="${d.date}" data-start="${x.start}" aria-pressed="${on}" ${x.full ? 'disabled' : ''}>${esc(x.label)}${x.full ? '<small>Full</small>' : x.remaining === 1 ? '<small>Last spot</small>' : ''}</button>`;
    }).join('')}</div></div>`).join('')}</div>
    ${!allDays && w.days.length > 2 ? '<p style="margin:10px 0 0"><button type="button" class="link" id="moredays">Show later days</button></p>' : ''}`;
}

function render() {
  if (placed) return renderPlaced();
  const cart = getCart(), priced = priceCart(cart, store.products, store.delivery);
  if (!priced.lines.length && !priced.problems.length) {
    page.innerHTML = `<h1 class="page-title">Your cart</h1><div class="panel empty">Your cart is empty.<p><a class="btn" href="/">See the menu</a></p></div>`;
    return;
  }
  const d = store.delivery;
  page.innerHTML = `<h1 class="page-title">Your cart</h1>
    <section class="panel">
      ${priced.problems.map(x => `<div class="notice alert">${esc(x.text)}${x.kind === 'gone' ? ` <button class="link" data-drop="${esc(x.id)}|${esc(x.label || '')}">Take it out</button>` : ''}</div>`).join('')}
      ${linesHtml(priced, cart)}
      <div class="totals"><div><span>Subtotal</span><span>${money(priced.subtotal)}</span></div>
        <div><span>Delivery</span><span>${priced.fee ? money(priced.fee) : 'Free'}</span></div>
        <div class="grand"><span>Total</span><span>${money(priced.total)}</span></div></div>
      ${priced.short ? `<div class="notice" style="margin:12px 0 0">The order minimum is ${money(d.minimum)}. Add ${money(priced.short)} more to check out.</div>` : ''}
    </section>
    <section class="panel" id="checkout"></section>`;
  page.querySelectorAll('[data-less],[data-more]').forEach(b => b.onclick = () => {
    const [id, label] = (b.dataset.less || b.dataset.more).split('|');
    const c = getCart(), line = c.find(x => x.id === id && x.label === label);
    if (!line) return;
    line.qty += b.dataset.more ? 1 : -1;
    setCart(c.filter(x => x.qty > 0)); clientId = null; render();
  });
  page.querySelectorAll('[data-drop]').forEach(b => b.onclick = () => {
    const [id, label] = b.dataset.drop.split('|');
    setCart(getCart().filter(x => !(x.id === id && (!label || x.label === label)))); render();
  });
  renderCheckout(priced);
}

function renderCheckout(priced) {
  const el = page.querySelector('#checkout');
  if (!me) {
    signIn(el, { title: 'Sign in to check out', intro: 'Your mobile number and a code. New here? The same steps make your account.',
      onDone: async user => { me = user; await loadCheckout(); render(); } });
    return;
  }
  if (!co) { el.innerHTML = '<p class="muted">Loading…</p>'; return; }
  const v = k => esc(form[k] ?? co.me[k] ?? '');
  const blocked = priced.problems.length || priced.short || !priced.lines.length;
  el.innerHTML = `<h2>Delivery</h2>
    <label class="field"><span>Your name</span><input id="f-name" autocomplete="name" value="${v('name')}"></label>
    <label class="field"><span>Street address</span><input id="f-street" autocomplete="street-address" value="${v('street')}"></label>
    <div class="grid2"><label class="field"><span>Town or city</span><input id="f-city" autocomplete="address-level2" value="${v('city')}"></label>
      <label class="field"><span>ZIP</span><input id="f-zip" inputmode="numeric" autocomplete="postal-code" maxlength="5" value="${v('zip')}"></label></div>
    ${windowsHtml()}
    <label class="field" style="margin-top:14px"><span>Note for the driver <span class="muted">(optional)</span></span><textarea id="f-note" maxlength="300" placeholder="Gate code, where to park, a good time to call">${esc(form.note || '')}</textarea></label>
    <p class="muted small" style="margin:0 0 14px">${esc(co.delivery.payment)}. Signed in as ${esc(me.phonePretty)}.${co.windows ? '' : ' We\'ll contact you about the delivery time.'}</p>
    ${problem ? `<div class="notice alert">${esc(problem)}</div>` : ''}
    <button class="btn wide" id="place" ${blocked ? 'disabled' : ''}>Place order for ${money(priced.total)}</button>
    <p class="error" id="place-err"></p>`;
  for (const k of ['name', 'street', 'city', 'zip', 'note']) { const i = el.querySelector('#f-' + k); i.oninput = () => { form[k] = i.value; }; }
  const md = el.querySelector('#moredays'); if (md) md.onclick = () => { allDays = true; render(); };
  el.querySelectorAll('.win').forEach(b => b.onclick = () => { pick = { date: b.dataset.date, start: Number(b.dataset.start) }; problem = ''; render(); });
  const btn = el.querySelector('#place'), err = el.querySelector('#place-err');
  btn.onclick = () => busy(btn, async () => {
    if (co.windows && !pick) { err.textContent = 'Pick a delivery time above.'; return; }
    btn.textContent = 'Placing your order…';
    clientId = clientId || newClientId();
    const get = k => el.querySelector('#f-' + k).value;
    try {
      placed = await api('POST', '/api/orders', { items: getCart(), name: get('name'), street: get('street'), city: get('city'), zip: get('zip'), note: get('note'), window: pick, clientId });
      setCart([]); clientId = null; window.scrollTo(0, 0); render();
    } catch (e) {
      if (e.data && e.data.refresh) { problem = e.message; clientId = null; store = await startPage('cart'); await loadCheckout(); render(); return; }
      throw e;
    }
  }, err);
}

function renderPlaced() {
  const o = placed;
  page.innerHTML = `<h1 class="page-title">Thank you, ${esc(o.name.split(' ')[0])}</h1>
    <section class="panel"><h2>Order #${o.number} is in</h2>
      <p>${o.window ? `Delivery: <b>${esc(o.window.long)}</b>.` : 'We\'ll contact you about the delivery time.'}</p>
      <p>To ${esc(o.street)}, ${esc(o.city)}. Total <b>${money(o.total)}</b>, ${esc(store.delivery.payment.toLowerCase())}.</p>
      ${me && !me.telegram && store.telegram ? '<p class="muted small">Want updates when it\'s on the way? Connect Telegram on your account page.</p>' : ''}
      <p style="margin-top:18px;display:flex;gap:10px;flex-wrap:wrap"><a class="btn" href="/account/">See my orders</a><a class="btn line" href="/">Back to the menu</a></p></section>`;
}

async function loadCheckout() {
  co = await api('GET', '/api/checkout');
  if (pick && co.windows && !co.windows.days.some(d => d.date === pick.date && d.windows.some(w => w.start === pick.start && !w.full))) pick = null;
}

(async () => {
  try {
    store = await startPage('cart');
    try { me = (await api('GET', '/api/me')).user; } catch (e) { if (e.status !== 401) throw e; }
    if (me) await loadCheckout();
    render();
  } catch (e) { page.innerHTML = `<p class="state"><b>The cart couldn't load.</b>${esc(e.message)}</p>`; }
})();
