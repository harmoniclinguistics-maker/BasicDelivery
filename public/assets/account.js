// The customer's account (/account/): sign in or sign up, their orders (cancel until it's on the way),
// their name and address, Telegram for order updates, and signing out.
import { api, esc, busy, toast, when, sheet } from './ui.js';
import { money } from './rules.js';
import { startPage, setCart } from './shop.js';
import { signIn } from './signin.js';

const page = document.getElementById('page');
let store = null, me = null, methods = {};
const STATUS = { open: 'Booked', out: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled' };

function orderHtml(o) {
  const items = o.items.map(i => `${i.qty} × ${esc(i.name)}${i.label && !/^(each|1 \w+)$/i.test(i.label) ? ` (${esc(i.label)})` : ''}`).join(', ');
  return `<div class="order"><div class="top"><b>#${o.number}</b><span class="status ${o.status}">${STATUS[o.status] || o.status}</span></div>
    <div class="muted small">${o.window ? esc(o.window.long) : `Placed ${esc(when(o.placedAt))}`}</div>
    <p style="margin:6px 0">${items}</p>
    <div class="top"><span>${money(o.total)}</span>${o.status === 'open' ? `<button class="btn line sm" data-cancel="${o.id}">Cancel order</button>` : ''}</div>
    ${o.status === 'cancelled' && o.cancelReason ? `<p class="small muted" style="margin:6px 0 0">${esc(o.cancelReason)}</p>` : ''}</div>`;
}

async function render() {
  if (!me) {
    page.innerHTML = '<section class="panel" id="si"></section>';
    signIn(page.querySelector('#si'), { onDone: user => { me = user; render(); } });
    return;
  }
  const { orders } = await api('GET', '/api/account/orders');
  const staff = me.role !== 'customer';
  page.innerHTML = `<h1 class="page-title">Hi${me.name ? ', ' + esc(me.name.split(' ')[0]) : ''}</h1>
    ${staff ? `<div class="notice">You're on the team list. <a href="/app/">Open the dashboard</a></div>` : ''}
    <section class="panel"><h2>Your orders</h2>${orders.length ? orders.map(orderHtml).join('') : '<p class="muted">No orders yet. <a href="/">See the menu</a></p>'}</section>
    <section class="panel" id="tg"></section>
    <section class="panel"><h2>Your details</h2>
      <label class="field"><span>Name</span><input id="a-name" autocomplete="name" value="${esc(me.name)}"></label>
      <label class="field"><span>Street address</span><input id="a-street" autocomplete="street-address" value="${esc(me.street)}"></label>
      <div class="grid2"><label class="field"><span>Town or city</span><input id="a-city" autocomplete="address-level2" value="${esc(me.city)}"></label>
        <label class="field"><span>ZIP</span><input id="a-zip" inputmode="numeric" maxlength="5" autocomplete="postal-code" value="${esc(me.zip)}"></label></div>
      <p class="muted small" style="margin:0 0 14px">Mobile number: ${esc(me.phonePretty)}</p>
      <button class="btn" id="a-save">Save</button><p class="error" id="a-err"></p></section>
    <p style="text-align:center"><button class="btn line" id="out">Sign out</button></p>`;
  page.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => sheet(`<h3>Cancel this order?</h3><p class="muted">Everything in it goes back on the menu.</p>
    <div style="display:grid;gap:10px"><button class="btn danger wide" id="c-yes">Cancel order</button><button class="btn line wide" id="c-no">Keep it</button></div><p class="error" id="c-err"></p>`, (box, close) => {
    box.querySelector('#c-no').onclick = close;
    const yes = box.querySelector('#c-yes');
    yes.onclick = () => busy(yes, async () => { await api('POST', `/api/account/orders/${b.dataset.cancel}/cancel`, {}); close(); toast('Order cancelled.'); render(); }, box.querySelector('#c-err'));
  }));
  const save = page.querySelector('#a-save');
  save.onclick = () => busy(save, async () => {
    const r = await api('PUT', '/api/account', { name: page.querySelector('#a-name').value, street: page.querySelector('#a-street').value, city: page.querySelector('#a-city').value, zip: page.querySelector('#a-zip').value });
    me = r.user; toast('Saved.');
  }, page.querySelector('#a-err'));
  page.querySelector('#out').onclick = async () => { await api('POST', '/api/auth/logout', {}); setCart([]); me = null; render(); };
  renderTelegram();
}

function renderTelegram() {
  const el = page.querySelector('#tg');
  if (!methods.telegram) { el.remove(); return; }
  if (me.telegram) { el.innerHTML = `<h2>Order updates</h2><p class="muted" style="margin:0">Telegram is connected. We'll message you there when your order is confirmed and when it's on the way, and send your sign-in codes there.</p>`; return; }
  el.innerHTML = `<h2>Order updates</h2><p class="muted">Connect Telegram to get a message when your order is confirmed and when it's on the way.</p><button class="btn quiet" id="tg-go">Connect Telegram</button>`;
  el.querySelector('#tg-go').onclick = () => signIn(el, { fixed: { phone: me.phone, channel: 'telegram' }, askName: false,
    onDone: user => { me = user; toast('Telegram is connected.'); render(); } });
}

(async () => {
  try {
    store = await startPage('account');
    methods = await api('GET', '/api/auth/methods').catch(() => ({}));
    try { me = (await api('GET', '/api/me')).user; } catch (e) { if (e.status !== 401) throw e; }
    await render();
  } catch (e) { page.innerHTML = `<p class="state"><b>Your account couldn't load.</b>${esc(e.message)}</p>`; }
})();
