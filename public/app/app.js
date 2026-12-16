// The owner's and drivers' dashboard (/app/): Orders, Products, Customers and Settings.
// Drivers see Orders (start, delivered, cancel) and nothing else.
import { $, $$, esc, api, toast, sheet, busy, when } from '/assets/ui.js';
import { money, availableText, amount } from '/assets/rules.js';
import { signIn } from '/assets/signin.js';
import { shrink } from '/assets/image.js';
import { DAY_NAMES, dayWindows, windowLabel, clock, cutoffFor, localParts, addDays, dayLabel } from '/assets/schedule.js';

let me = null, S = null;   // S: { settings, codes, ai, site }
const isOwner = () => me && me.role === 'owner';
const STATUS = { open: 'Booked', out: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled' };
const TABS = () => [['orders', 'Orders'], ['products', 'Products'], ...(isOwner() ? [['customers', 'Customers'], ['settings', 'Settings']] : [])];
const view = () => { const v = location.hash.slice(1); return TABS().some(t => t[0] === v) ? v : 'orders'; };
const main = () => $('#main');
const tel = p => String(p || '').replace(/[^\d+]/g, '');

// ---------- signing in ----------
async function start() {
  try { me = (await api('GET', '/api/me')).user; }
  catch (e) {
    if (e.status !== 401) { main().innerHTML = `<div class="notice alert">${esc(e.message)}</div>`; return; }
    $('#nav').innerHTML = '';
    main().innerHTML = '<div class="card" style="max-width:480px" id="si"></div>';
    signIn($('#si'), { title: 'Sign in to the dashboard', intro: 'Use the mobile number on the team list.', askName: true, onDone: () => start() });
    return;
  }
  if (me.role === 'customer') {
    $('#nav').innerHTML = '';
    main().innerHTML = `<div class="card" style="max-width:520px"><h2>This number isn't on the team list</h2>
      <p class="muted">You're signed in as ${esc(me.phonePretty)}. The dashboard is for the owner (OWNER_PHONES in Netlify) and drivers (DRIVER_PHONES).</p>
      <p style="display:flex;gap:10px;flex-wrap:wrap"><a class="btn" href="/">Go to the store</a><button class="btn line" id="out">Sign out</button></p></div>`;
    $('#out').onclick = signOut;
    return;
  }
  S = await api('GET', '/api/settings');
  $('#biz').innerHTML = `${esc(S.settings.business.name)}<small>Dashboard</small>`;
  document.title = `${S.settings.business.name} dashboard`;
  $('#who').innerHTML = `<span class="phone">${esc(me.name || me.phonePretty)}${me.role === 'driver' ? ' (driver)' : ''}</span><a href="/">Store</a><button class="link" id="out">Sign out</button>`;
  $('#out').onclick = signOut;
  render();
}
async function signOut() { await api('POST', '/api/auth/logout', {}); location.reload(); }
window.addEventListener('hashchange', () => { if (S) render(); });

let openCount = 0;
function nav() {
  $('#nav').innerHTML = TABS().map(([k, l]) => `<a href="#${k}" class="${view() === k ? 'on' : ''}">${l}${k === 'orders' && openCount ? `<span class="n">${openCount}</span>` : ''}</a>`).join('');
}
function render() {
  nav();
  const v = { orders: vOrders, products: vProducts, customers: vCustomers, settings: vSettings }[view()];
  Promise.resolve(v()).catch(e => { main().innerHTML = `<div class="notice alert">${esc(e.message)}</div>`; });
}

// ---------- Orders ----------
function itemsHtml(o) {
  return o.items.map(i => `<div><span>${i.qty} × ${esc(i.name)}${i.label && !/^(each|1 \w+)$/i.test(i.label) ? ` <span class="muted">(${esc(i.label)})</span>` : ''}</span><span>${money(i.lineTotal)}</span></div>`).join('')
    + (o.fee ? `<div><span class="muted">Delivery fee</span><span>${money(o.fee)}</span></div>` : '');
}
function orderCard(o) {
  const addr = `${o.street}, ${o.city} ${o.zip}`;
  const maps = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addr)}`;
  const acts = o.status === 'open'
    ? `<button class="btn sm" data-act="start" data-id="${o.id}">Start delivery</button><button class="btn sm quiet" data-act="deliver" data-id="${o.id}">Delivered</button><button class="btn sm line" data-act="cancel" data-id="${o.id}">Cancel</button>`
    : o.status === 'out' ? `<button class="btn sm" data-act="deliver" data-id="${o.id}">Delivered</button><button class="btn sm line" data-act="cancel" data-id="${o.id}">Cancel</button>` : '';
  return `<div class="card"><div class="o-top"><b>#${o.number}</b><span class="status ${o.status}">${STATUS[o.status]}</span></div>
    <div class="o-who">${esc(o.name)}</div>
    <div class="o-links"><a href="tel:${esc(tel(o.phone))}">Call ${esc(o.phonePretty)}</a><a href="sms:${esc(tel(o.phone))}">Text</a></div>
    <div><a href="${esc(maps)}" target="_blank" rel="noopener">${esc(addr)}</a></div>
    <div class="o-items">${itemsHtml(o)}</div>
    <div class="o-top"><span class="muted small">Placed ${esc(when(o.placedAt))}${o.startedBy && o.status === 'out' ? `. ${esc(o.startedBy)} started it` : ''}</span><span class="o-total">${money(o.total)}</span></div>
    ${o.note ? `<div class="o-note">${esc(o.note)}</div>` : ''}
    ${o.status === 'cancelled' ? `<p class="small muted">Cancelled by ${esc(o.cancelledBy || 'the store')}${o.cancelReason ? `: ${esc(o.cancelReason)}` : ''}</p>` : ''}
    ${o.status === 'delivered' ? `<p class="small muted">Delivered ${esc(when(o.deliveredAt))}${o.deliveredBy ? ` by ${esc(o.deliveredBy)}` : ''}</p>` : ''}
    ${acts ? `<div class="o-acts">${acts}</div>` : ''}</div>`;
}
async function vOrders() {
  const { open, recent } = await api('GET', '/api/orders');
  openCount = open.length; nav();
  const today = localParts(new Date()).date;
  const groups = new Map();
  for (const o of open) {
    const k = o.window ? `${o.window.date} ${String(o.window.start).padStart(4, '0')}` : '0';
    if (!groups.has(k)) groups.set(k, { label: o.window ? `${dayLabel(o.window.date, today)}, ${windowLabel(o.window.start, o.window.end)}` : (S.settings.windows.enabled ? 'No window picked' : 'Waiting for delivery'), list: [] });
    groups.get(k).list.push(o);
  }
  const keys = [...groups.keys()].sort();
  main().innerHTML = `<div class="head"><h1>Orders</h1>${isOwner() ? '<a class="btn line sm" href="/api/orders.csv">Download all orders (CSV)</a>' : ''}</div>
    ${open.length ? keys.map(k => `<h2 class="sec">${esc(groups.get(k).label)} <span class="muted">(${groups.get(k).list.length})</span></h2><div class="cards">${groups.get(k).list.map(orderCard).join('')}</div>`).join('')
      : '<div class="card muted">No open orders right now. New ones show up here by themselves.</div>'}
    <h2 class="sec">Last 14 days</h2>
    ${recent.length ? `<div class="cards">${recent.map(orderCard).join('')}</div>` : '<p class="muted">Nothing delivered or cancelled in the last 14 days.</p>'}`;
  $$('[data-act]').forEach(b => b.onclick = () => orderAction(b));
}
function orderAction(b) {
  const id = b.dataset.id, act = b.dataset.act;
  if (act === 'cancel') {
    sheet(`<h3>Cancel this order?</h3><p class="muted">Its stock goes back on the menu. The customer gets your reason on Telegram if they use it.</p>
      <label class="field"><span>Reason</span><input id="why" maxlength="200" placeholder="Out of the delivery area, customer asked, …"></label>
      <div style="display:grid;gap:10px"><button class="btn danger wide" id="yes">Cancel order</button><button class="btn line wide" id="no">Keep it</button></div><p class="error" id="err"></p>`, (box, close) => {
      box.querySelector('#no').onclick = close;
      const yes = box.querySelector('#yes');
      yes.onclick = () => busy(yes, async () => { await api('POST', `/api/orders/${id}/cancel`, { reason: box.querySelector('#why').value }); close(); toast('Order cancelled.'); vOrders(); }, box.querySelector('#err'));
    });
    return;
  }
  busy(b, async () => {
    await api('POST', `/api/orders/${id}/${act}`, {});
    toast(act === 'start' ? 'On the way.' : 'Delivered.');
    vOrders();
  });
}
// New orders show up by themselves while the Orders tab is open.
setInterval(() => { if (S && view() === 'orders' && document.visibilityState === 'visible' && !document.querySelector('.layer')) vOrders().catch(() => {}); }, 45000);

// ---------- Products ----------
let units = ['each', 'g', 'oz'];
const stockLine = p => `${availableText(p.available, p.unit)}${p.held ? `, ${amount(p.held)} held by open orders` : ''}`;
const pricesLine = p => p.prices.map(o => `${o.label} ${money(o.price)}`).join(', ');
async function vProducts() {
  const r = await api('GET', '/api/products');
  units = r.units;
  const ps = r.products;
  main().innerHTML = `<div class="head"><h1>Products</h1>${isOwner() ? '<button class="btn" id="add">Add a product</button>' : ''}</div>
    ${ps.length ? `<p class="muted small">The menu shows products in this order, and categories in the order their first product appears. New products start hidden.</p>
      <div class="plist">${ps.map((p, i) => `<div class="prow ${p.visible ? '' : 'hidden'}">
        ${isOwner() ? `<div class="move"><button data-up="${i}" aria-label="Move up" ${i ? '' : 'disabled'}>▲</button><button data-down="${i}" aria-label="Move down" ${i < ps.length - 1 ? '' : 'disabled'}>▼</button></div>` : ''}
        <div class="ph" style="${p.photo ? `background-image:url('${esc(p.photo.thumb)}')` : ''}"></div>
        <div class="info"><b>${esc(p.name)}<span class="tag ${p.visible ? 'on' : ''}">${p.visible ? 'Shown' : 'Hidden'}</span></b>
          <span>${esc(p.category || 'No category')}. ${esc(pricesLine(p))}</span><span>${esc(stockLine(p))}</span></div>
        ${isOwner() ? `<button class="btn sm line" data-edit="${p.id}">Edit</button>` : ''}</div>`).join('')}</div>`
      : `<div class="card">${isOwner() ? 'No products yet. Add your first one: a name, a price or two, and how much you have.' : 'No products yet.'}</div>`}`;
  if (!isOwner()) return;
  $('#add').onclick = () => editProduct(null, ps);
  $$('[data-edit]').forEach(b => b.onclick = async () => editProduct(await api('GET', `/api/products/${b.dataset.edit}`), ps));
  const move = async (i, j) => { const ids = ps.map(p => p.id); [ids[i], ids[j]] = [ids[j], ids[i]]; await api('PUT', '/api/products/order', { ids }); vProducts(); };
  $$('[data-up]').forEach(b => b.onclick = () => move(+b.dataset.up, +b.dataset.up - 1));
  $$('[data-down]').forEach(b => b.onclick = () => move(+b.dataset.down, +b.dataset.down + 1));
}

function priceRows(prices, unit) {
  const u = unit === 'each' ? 'units' : unit;
  return prices.map((o, i) => `<div class="pricerow" data-row="${i}">
    <label><span>Name</span><input data-k="label" value="${esc(o.label)}" placeholder="${unit === 'each' ? 'Each' : 'like 1/8 oz'}" maxlength="30"></label>
    <label><span>Price ($)</span><input data-k="price" inputmode="decimal" value="${esc(o.price ?? '')}" placeholder="35"></label>
    <label><span>Uses (${esc(u)})</span><input data-k="uses" inputmode="decimal" value="${esc(o.uses ?? '')}" placeholder="${unit === 'each' ? '1' : '3.5'}"></label>
    <button type="button" class="x" data-del="${i}" aria-label="Remove this price">✕</button></div>`).join('');
}

function editProduct(p, all) {
  const isNew = !p;
  let prices = p ? p.prices.map(o => ({ ...o })) : [{ label: '', price: '', uses: '' }];
  let unit = p ? p.unit : 'each';
  const cats = [...new Set(all.map(x => x.category).filter(Boolean))];
  sheet(`<h3>${isNew ? 'Add a product' : esc(p.name)}</h3>
    ${!isNew ? `<div class="photo-edit"><div class="ph" id="pe-ph" style="${p.photo ? `background-image:url('${esc(p.photo.thumb)}')` : ''}"></div>
      <div><label class="btn sm quiet" style="cursor:pointer">${p.photo ? 'Replace photo' : 'Add a photo'}<input type="file" accept="image/*" id="pe-file" hidden></label>
      ${p.photo ? '<button class="link" id="pe-nophoto" style="margin-left:12px">Remove</button>' : ''}<p class="small muted" style="margin:6px 0 0">Square works best. It's shrunk on this phone before it's sent.</p></div></div>` : ''}
    <label class="field"><span>Name</span><input id="pe-name" maxlength="80" value="${esc(p ? p.name : '')}"></label>
    <label class="field"><span>Category</span><input id="pe-cat" list="pe-cats" maxlength="40" value="${esc(p ? p.category : '')}" placeholder="Flower, Pre-rolls, Edibles…"><datalist id="pe-cats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <small>The menu has a tab for each category.</small></label>
    <label class="field"><span>Description</span><textarea id="pe-desc" maxlength="4000" placeholder="What it's like. Customers open this with the Description button.">${esc(p ? p.description : '')}</textarea></label>
    <label class="field"><span>Stock is counted in</span><select id="pe-unit">${[...new Set([...units, unit])].map(u => `<option value="${esc(u)}" ${u === unit ? 'selected' : ''}>${esc(u === 'each' ? 'each (pieces, packs, jars)' : u)}</option>`).join('')}</select>
      <small>Grams for flower sold by weight; "each" for things sold by the piece.</small></label>
    <div style="font-weight:600;font-size:14px;margin:0 0 6px">Prices</div>
    <p class="small muted" style="margin:0 0 8px">One line per size or amount. "Uses" is how much stock one of these takes: 3.5 g for an eighth if stock is in grams.</p>
    <div class="pricerows" id="pe-prices"></div>
    <button type="button" class="link" id="pe-addprice">Add another price</button>
    ${isNew ? `<label class="field" style="margin-top:16px"><span>How much you have now (in <span id="pe-u2">${esc(unit)}</span>)</span><input id="pe-stock" inputmode="decimal" placeholder="0"></label>` : ''}
    <div style="display:flex;gap:10px;margin-top:18px"><button class="btn" id="pe-save">${isNew ? 'Add product' : 'Save'}</button></div>
    <p class="error" id="pe-err"></p>
    ${!isNew ? `<hr class="split"><h3 style="font-size:18px">Stock</h3>
      <div class="stockbox"><div><b>${amount(p.available)}</b><span>available</span></div><div><b>${amount(p.held)}</b><span>held by open orders</span></div><div><b>${amount(p.sold)}</b><span>delivered</span></div></div>
      <div class="inline"><label class="field"><span>Add stock (${esc(p.unit)})</span><input id="pe-add" inputmode="decimal" placeholder="28"></label><button class="btn sm" id="pe-addgo" style="min-height:48px">Add</button></div>
      <div class="inline" style="margin-top:10px"><label class="field"><span>Or set the count to</span><input id="pe-set" inputmode="decimal" placeholder="${amount(p.available)}"></label><button class="btn sm line" id="pe-setgo" style="min-height:48px">Set</button></div>
      <p class="error" id="pe-serr"></p>
      ${p.log.length ? `<ul class="log">${p.log.slice(0, 10).map(l => `<li><span>${esc(l.reason)}${l.note ? `, ${esc(l.note)}` : ''}${l.by_name ? ` (${esc(l.by_name)})` : ''}</span><span>${l.change > 0 ? '+' : ''}${amount(l.change)}, ${esc(when(l.at))}</span></li>`).join('')}</ul>` : ''}
      <hr class="split">
      <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn ${p.visible ? 'line' : ''}" id="pe-vis">${p.visible ? 'Hide from the menu' : 'Show on the menu'}</button>
        ${p.hasOrders ? '' : '<button class="btn line" id="pe-del" style="color:var(--alert)">Delete product</button>'}</div>
      ${p.hasOrders ? '<p class="small muted">It has been ordered, so it can be hidden but not deleted.</p>' : ''}` : ''}`, (box, close) => {
    const q = s => box.querySelector(s);
    const readPrices = () => $$('.pricerow', box).map(r => ({ label: r.querySelector('[data-k=label]').value, price: r.querySelector('[data-k=price]').value, uses: r.querySelector('[data-k=uses]').value }));
    const drawPrices = () => {
      q('#pe-prices').innerHTML = priceRows(prices, unit);
      $$('[data-del]', box).forEach(b => b.onclick = () => { prices = readPrices(); prices.splice(+b.dataset.del, 1); if (!prices.length) prices.push({ label: '', price: '', uses: '' }); drawPrices(); });
    };
    drawPrices();
    q('#pe-addprice').onclick = () => { prices = readPrices(); if (prices.length < 8) prices.push({ label: '', price: '', uses: '' }); drawPrices(); };
    q('#pe-unit').onchange = () => { prices = readPrices(); unit = q('#pe-unit').value; drawPrices(); if (q('#pe-u2')) q('#pe-u2').textContent = unit; };
    const save = q('#pe-save');
    save.onclick = () => busy(save, async () => {
      const body = { name: q('#pe-name').value, category: q('#pe-cat').value, description: q('#pe-desc').value, unit, prices: readPrices() };
      if (isNew) { body.stock = q('#pe-stock').value; const np = await api('POST', '/api/products', body); close(); toast('Added. It starts hidden: open it to add a photo and show it.'); await vProducts(); editProduct(np, all); return; }
      await api('PUT', `/api/products/${p.id}`, body); close(); toast('Saved.'); vProducts();
    }, q('#pe-err'));
    if (isNew) return;
    const reopen = async () => { close(); await vProducts(); editProduct(await api('GET', `/api/products/${p.id}`), all); };
    q('#pe-file').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      q('#pe-err').textContent = ''; toast('Preparing the photo…', 6000);
      try {
        const [full, thumb] = await Promise.all([shrink(f, { max: 1600, square: true }), shrink(f, { max: 320, square: true, quality: 0.8 })]);
        await api('POST', `/api/products/${p.id}/photo`, { mime: full.mime, full: full.data, thumb: thumb.data });
        toast('Photo saved.'); reopen();
      } catch (x) { q('#pe-err').textContent = x.message; }
    };
    if (q('#pe-nophoto')) q('#pe-nophoto').onclick = () => busy(q('#pe-nophoto'), async () => { await api('DELETE', `/api/products/${p.id}/photo`); reopen(); }, q('#pe-err'));
    q('#pe-addgo').onclick = () => busy(q('#pe-addgo'), async () => { await api('POST', `/api/products/${p.id}/stock`, { add: q('#pe-add').value }); toast('Stock added.'); reopen(); }, q('#pe-serr'));
    q('#pe-setgo').onclick = () => busy(q('#pe-setgo'), async () => { await api('POST', `/api/products/${p.id}/stock`, { set: q('#pe-set').value }); toast('Count saved.'); reopen(); }, q('#pe-serr'));
    q('#pe-vis').onclick = () => busy(q('#pe-vis'), async () => { await api('POST', `/api/products/${p.id}/visible`, { visible: !p.visible }); toast(p.visible ? 'Hidden from the menu.' : 'Shown on the menu.'); reopen(); });
    if (q('#pe-del')) q('#pe-del').onclick = () => busy(q('#pe-del'), async () => {
      if (q('#pe-del').dataset.sure !== '1') { q('#pe-del').dataset.sure = '1'; q('#pe-del').textContent = 'Tap again to delete'; return; }
      await api('DELETE', `/api/products/${p.id}`); close(); toast('Deleted.'); vProducts();
    }, q('#pe-err'));
  });
}

// ---------- Customers ----------
async function vCustomers() {
  const { customers } = await api('GET', '/api/customers');
  main().innerHTML = `<div class="head"><h1>Customers</h1><span class="muted">${customers.length} ${customers.length === 1 ? 'account' : 'accounts'}</span></div>
    ${customers.length ? `<div class="tablewrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Town</th><th class="num">Delivered</th><th class="num">Spent</th><th>Last order</th><th>Telegram</th><th>Joined</th></tr></thead>
      <tbody>${customers.map(c => `<tr><td>${esc(c.name || '(no name yet)')}</td><td><a href="tel:${esc(tel(c.phone))}">${esc(c.phonePretty)}</a></td><td>${esc(c.city)}</td>
        <td class="num">${c.delivered}</td><td class="num">${money(c.spent)}</td><td>${c.last_order ? esc(when(c.last_order)) : ''}</td><td>${c.telegram ? 'Yes' : ''}</td><td>${esc(new Date(c.created_at).toLocaleDateString('en-US'))}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="card muted">No one has signed up yet.</div>'}`;
}

// ---------- Settings ----------
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMin = v => { const [h, m] = String(v || '').split(':').map(Number); return h * 60 + m; };
async function saveSection(btn, body, err) {
  return busy(btn, async () => { S = await api('PUT', '/api/settings', body); toast('Saved.'); vSettings(); }, err);
}
const sw = (id, on, label) => `<label class="switch" for="${id}"><span>${label}</span><input type="checkbox" role="switch" id="${id}" ${on ? 'checked' : ''}></label>`;

function schedulePreview(sc) {
  const today = localParts(new Date()).date;
  const out = [];
  for (let i = 0; i < 7 && out.length < 3; i++) {
    const d = addDays(today, i), w = dayWindows(sc, d);
    if (w.length) out.push(`${dayLabel(d, today)}: ${w.map(x => windowLabel(x.start, x.end)).join(', ')}. Same-day orders until ${clock(cutoffFor(sc, d))}.`);
  }
  return out.length ? out.join('<br>') : 'No delivery windows: every day is closed.';
}

async function vSettings() {
  if (!isOwner()) return vOrders();
  const s = S.settings, sc = s.schedule, c = S.codes;
  // The windows: when the first one starts on each day, how many, and how long each is.
  const openDays = Object.values(sc.hours).filter(Boolean);
  const firstStart = openDays.length ? openDays[0].open : 600;
  const count = openDays.length ? Math.min(12, Math.max(1, Math.floor((openDays[0].close - openDays[0].open) / sc.windowMinutes))) : 4;
  const lens = [...new Set([30, 60, 90, 120, 150, 180, 240, 300, 360, 480, sc.windowMinutes])].sort((a, b) => a - b);
  main().innerHTML = `<div class="head"><h1>Settings</h1></div><div class="settings">
    <section class="card"><h2>Business</h2><p class="muted">Shown on the store and in Telegram messages.</p>
      <label class="field"><span>Business name</span><input id="b-name" maxlength="80" value="${esc(s.business.name)}"></label>
      <label class="field"><span>Phone number</span><input id="b-phone" type="tel" maxlength="30" value="${esc(s.business.phone)}" placeholder="(207) 555-0123"><small>Customers can tap it to call.</small></label>
      <button class="btn" id="b-save">Save</button><p class="error" id="b-err"></p></section>

    <section class="card"><h2>Banner logo</h2><p class="muted">A wide logo across the top of the store, in place of the name. It keeps its own shape; something like 1200 × 400 pixels works well. PNG keeps a see-through background.</p>
      ${s.banner.version ? `<img class="bannerprev" src="/api/banner?v=${s.banner.version}" alt="Banner logo">` : ''}
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><label class="btn ${s.banner.version ? 'quiet' : ''}" style="cursor:pointer">${s.banner.version ? 'Replace the banner' : 'Upload a banner'}<input type="file" accept="image/png,image/jpeg,image/webp" id="bn-file" hidden></label>
        ${s.banner.version ? '<button class="link" id="bn-del">Remove it</button>' : ''}</div><p class="error" id="bn-err"></p></section>

    <section class="card"><h2>Delivery</h2><p class="muted">Who you deliver to and what it costs.</p>
      <label class="field"><span>ZIP codes you deliver to</span><textarea id="d-zips" placeholder="04530 04579 04011" style="min-height:70px">${esc(s.delivery.zips.join(' '))}</textarea><small>Leave it empty to take orders from any ZIP code.</small></label>
      <div class="row2"><label class="field"><span>Order minimum ($)</span><input id="d-min" inputmode="decimal" value="${s.delivery.minimum || ''}" placeholder="0"></label>
        <label class="field"><span>Delivery fee ($)</span><input id="d-fee" inputmode="decimal" value="${s.delivery.fee || ''}" placeholder="0"></label></div>
      <label class="field"><span>How customers pay</span><input id="d-pay" maxlength="80" value="${esc(s.delivery.payment)}"><small>Shown at checkout, like "Cash on delivery".</small></label>
      <button class="btn" id="d-save">Save</button><p class="error" id="d-err"></p></section>

    <section class="card"><h2>Delivery windows</h2><p class="muted">When it's on, customers pick a delivery time at checkout. When it's off, they just place the order and you arrange the time.</p>
      ${sw('w-on', s.windows.enabled, 'Customers pick a delivery window')}
      <div id="w-more" ${s.windows.enabled ? '' : 'hidden'}>
        <p class="small muted" style="margin:0 0 8px">Tick the days you deliver and when the first window starts. The windows run back to back from there.</p>
        <div class="hours">${DAY_NAMES.map((n, d) => { const h = sc.hours[d]; return `<div class="day"><label class="check"><input type="checkbox" data-open="${d}" ${h ? 'checked' : ''}><span>${n.slice(0, 3)}</span></label>
          <input type="time" data-from="${d}" value="${hhmm(h ? h.open : firstStart)}" ${h ? '' : 'disabled'} aria-label="${n}: first window starts"><span class="ends" data-ends="${d}"></span></div>`; }).join('')}</div>
        <div class="row2"><label class="field"><span>Number of windows a day</span><select id="w-count">${Array.from({ length: 12 }, (_, i) => i + 1).map(k => `<option value="${k}" ${k === count ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
          <label class="field"><span>Hours per window</span><select id="w-len">${lens.map(m => `<option value="${m}" ${m === sc.windowMinutes ? 'selected' : ''}>${m === 30 ? '30 minutes' : `${m / 60} ${m === 60 ? 'hour' : 'hours'}`}</option>`).join('')}</select></label></div>
        <div class="row2"><label class="field"><span>Orders per window</span><input id="w-cap" inputmode="numeric" value="${sc.capacity}"></label>
          <label class="field"><span>Days customers can book ahead</span><input id="w-ahead" inputmode="numeric" value="${sc.bookAheadDays}"></label></div>
        <div class="row2"><label class="field"><span>Same-day orders stop (minutes before the last window ends)</span><input id="w-cut" inputmode="numeric" value="${sc.cutoff.minutes}"></label>
          <label class="field"><span>Prep time (minutes)</span><input id="w-prep" inputmode="numeric" value="${sc.prepMinutes}"><small>Today's windows can be booked until this long before they end.</small></label></div>
        <div style="font-weight:600;font-size:14px;margin:0 0 6px">Closed dates</div>
        <div class="closed" id="w-closed">${sc.closedDates.map((x, i) => `<span>${esc(x.date)}${x.note ? ` ${esc(x.note)}` : ''}<button data-unclose="${i}" aria-label="Remove">✕</button></span>`).join('') || '<span class="muted" style="background:none;padding:0">None</span>'}</div>
        <div class="inline" style="margin-bottom:14px"><label class="field"><span>Date</span><input type="date" id="w-cdate"></label><label class="field"><span>Note</span><input id="w-cnote" maxlength="60" placeholder="Holiday"></label><button class="btn sm line" id="w-cadd" style="min-height:48px">Add</button></div>
        <div class="preview" id="w-prev">${schedulePreview(sc)}</div>
      </div>
      <button class="btn" id="w-save">Save</button><p class="error" id="w-err"></p></section>

    <section class="card"><h2>Ask the budtender</h2><p class="muted">A short chat about the menu for signed-in customers, answered by AI from what's in stock.${S.ai ? '' : ' It needs ANTHROPIC_API_KEY in Netlify before it can be turned on.'}</p>
      ${sw('bt-on', s.budtender.enabled, 'Show Ask on the store')}
      <div class="row2"><label class="field"><span>Questions a day per customer</span><input id="bt-per" inputmode="numeric" value="${s.budtender.perCustomer}"></label>
        <label class="field"><span>Questions a day, whole store</span><input id="bt-site" inputmode="numeric" value="${s.budtender.siteDaily}"></label></div>
      <label class="field"><span>Notes for the budtender <span class="muted">(optional)</span></span><textarea id="bt-notes" maxlength="4000" placeholder="What to mention, house favorites, how to talk about your products">${esc(s.budtender.notes)}</textarea></label>
      <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><button class="btn" id="bt-save">Save</button><button class="link" id="bt-qs">See recent questions</button></div><p class="error" id="bt-err"></p></section>

    <section class="card"><h2>Age check</h2><p class="muted">Asks visitors their age once per phone before they see the store.</p>
      ${sw('ag-on', s.ageGate.enabled, 'Ask visitors their age')}
      <label class="field"><span>Minimum age</span><select id="ag-age">${[18, 21].map(a => `<option ${a === s.ageGate.age ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
      <button class="btn" id="ag-save">Save</button><p class="error" id="ag-err"></p></section>

    <section class="card"><h2>Sign-in codes</h2><p class="muted">How customers, drivers and you get the 6-digit code. These are set in Netlify's environment variables.</p>
      <div class="statusline"><span>Text messages (Twilio)</span><span class="${c.sms ? 'ok-txt' : 'no-txt'}">${c.sms ? 'On' : 'Not set up'}</span></div>
      <div class="statusline"><span>Telegram</span><span class="${c.telegram ? 'ok-txt' : 'no-txt'}">${c.telegram ? (c.bot ? `On: @${esc(c.bot)}` : 'Token refused') : 'Not set up'}</span></div>
      ${c.setup ? '<div class="notice" style="margin-top:12px">Setup mode: codes are printed in Netlify → Logs → Functions → api instead of being sent. Set up Telegram or text messages before you share the store.</div>' : ''}
      ${c.telegram ? '<p style="margin:12px 0 0"><button class="btn sm line" id="tg-hook">Reconnect the Telegram bot</button></p><p class="small muted" style="margin:6px 0 0">Only needed if Telegram codes stop arriving, or after the site\'s address changes.</p>' : ''}
      <p class="error" id="c-err"></p></section>

    <section class="card" id="me-tg"><h2>New orders on Telegram</h2>
      ${!c.telegram ? '<p class="muted" style="margin:0">Set up Telegram (TELEGRAM_BOT_TOKEN) to get new orders as messages.</p>'
        : me.telegram ? '<p class="muted" style="margin:0">On: new orders and customer cancellations come to your Telegram. Drivers who sign in with Telegram get them too.</p>'
        : '<p class="muted">Connect your Telegram to get a message for every new order.</p><button class="btn quiet" id="me-tg-go">Connect Telegram</button>'}</section>
  </div>`;

  const q = s => document.querySelector(s);
  q('#b-save').onclick = () => saveSection(q('#b-save'), { business: { name: q('#b-name').value, phone: q('#b-phone').value } }, q('#b-err'));
  q('#bn-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    q('#bn-err').textContent = ''; toast('Preparing the banner…', 6000);
    try {
      let pic = await shrink(f, { max: 1600, keepAlpha: true });
      if (pic.bytes > 1.4 * 1024 * 1024) pic = await shrink(f, { max: 1000, keepAlpha: true });
      S = await api('POST', '/api/settings/banner', { mime: pic.mime, data: pic.data, width: pic.width, height: pic.height });
      toast('Banner saved.'); vSettings();
    } catch (x) { q('#bn-err').textContent = x.message; }
  };
  if (q('#bn-del')) q('#bn-del').onclick = () => busy(q('#bn-del'), async () => { S = await api('DELETE', '/api/settings/banner'); toast('Banner removed.'); vSettings(); }, q('#bn-err'));
  q('#d-save').onclick = () => saveSection(q('#d-save'), { delivery: { zips: q('#d-zips').value, minimum: q('#d-min').value, fee: q('#d-fee').value, payment: q('#d-pay').value } }, q('#d-err'));

  // Delivery windows
  let closed = sc.closedDates.slice();
  const readSchedule = () => {
    const n = Number(q('#w-count').value), len = Number(q('#w-len').value), hours = {};
    for (let d = 0; d < 7; d++) {
      if (!q(`[data-open="${d}"]`).checked) { hours[d] = null; continue; }
      const open = toMin(q(`[data-from="${d}"]`).value);
      if (!Number.isFinite(open)) throw new Error(`${DAY_NAMES[d]}: enter when the first window starts.`);
      if (open + n * len > 1440) throw new Error(`${DAY_NAMES[d]}: ${n} windows of ${len / 60} ${len === 60 ? 'hour' : 'hours'} starting at ${clock(open)} would run past midnight. Start earlier, or use fewer or shorter windows.`);
      hours[d] = { open, close: open + n * len };
    }
    return { hours, windowMinutes: len, capacity: Number(q('#w-cap').value), bookAheadDays: Number(q('#w-ahead').value),
      cutoff: { mode: 'beforeClose', minutes: Number(q('#w-cut').value) }, prepMinutes: Number(q('#w-prep').value), closedDates: closed };
  };
  // "4 windows, 10 AM to 6 PM" beside each day, and the next few days' windows underneath.
  const preview = () => {
    const n = Number(q('#w-count').value), len = Number(q('#w-len').value);
    for (let d = 0; d < 7; d++) {
      const on = q(`[data-open="${d}"]`).checked, open = toMin(q(`[data-from="${d}"]`).value), end = open + n * len;
      q(`[data-ends="${d}"]`).textContent = !on ? 'No deliveries' : end > 1440 ? 'Runs past midnight' : `until ${clock(end)}`;
    }
    try { const x = readSchedule(); q('#w-prev').innerHTML = schedulePreview({ ...sc, ...x, cutoff: { ...sc.cutoff, ...x.cutoff } }); }
    catch (e) { q('#w-prev').textContent = e.message; }
  };
  q('#w-on').onchange = () => { q('#w-more').hidden = !q('#w-on').checked; };
  $$('[data-open]').forEach(b => b.onchange = () => { q(`[data-from="${b.dataset.open}"]`).disabled = !b.checked; preview(); });
  $$('#w-more input, #w-more select').forEach(i => { i.addEventListener('change', preview); i.addEventListener('input', preview); });
  preview();
  const drawClosed = () => {
    q('#w-closed').innerHTML = closed.map((x, i) => `<span>${esc(x.date)}${x.note ? ` ${esc(x.note)}` : ''}<button data-unclose="${i}" aria-label="Remove">✕</button></span>`).join('') || '<span class="muted" style="background:none;padding:0">None</span>';
    $$('[data-unclose]').forEach(b => b.onclick = () => { closed.splice(+b.dataset.unclose, 1); drawClosed(); });
  };
  drawClosed();
  q('#w-cadd').onclick = () => { const d = q('#w-cdate').value; if (!d) return; closed = [...closed.filter(x => x.date !== d), { date: d, note: q('#w-cnote').value.trim() }].sort((a, b) => a.date.localeCompare(b.date)); q('#w-cdate').value = ''; q('#w-cnote').value = ''; drawClosed(); };
  q('#w-save').onclick = () => {
    let schedule = null;
    if (q('#w-on').checked) { try { schedule = readSchedule(); } catch (e) { q('#w-err').textContent = e.message; return; } }
    saveSection(q('#w-save'), { windows: { enabled: q('#w-on').checked }, ...(schedule ? { schedule } : {}) }, q('#w-err'));
  };

  q('#bt-save').onclick = () => saveSection(q('#bt-save'), { budtender: { enabled: q('#bt-on').checked, perCustomer: Number(q('#bt-per').value), siteDaily: Number(q('#bt-site').value), notes: q('#bt-notes').value } }, q('#bt-err'));
  q('#bt-qs').onclick = () => busy(q('#bt-qs'), async () => {
    const r = await api('GET', '/api/budtender/questions');
    sheet(`<h3>Recent questions</h3><p class="muted">${r.today} today, ${r.week} in the last 7 days.</p>
      ${r.questions.map(x => `<div class="q"><b>${esc(x.question)}</b><div class="small muted">${esc(x.who || 'Someone')}, ${esc(when(x.at))}${x.outcome !== 'answered' ? `. ${esc(x.outcomeLabel)}` : ''}</div>${x.answer && x.outcome === 'answered' ? `<div class="a">${esc(x.answer)}</div>` : ''}</div>`).join('') || '<p class="muted">No questions yet.</p>'}`);
  }, q('#bt-err'));
  q('#ag-save').onclick = () => saveSection(q('#ag-save'), { ageGate: { enabled: q('#ag-on').checked, age: Number(q('#ag-age').value) } }, q('#ag-err'));
  if (q('#tg-hook')) q('#tg-hook').onclick = () => busy(q('#tg-hook'), async () => { await api('POST', '/api/settings/telegram', {}); toast('The bot is connected.'); }, q('#c-err'));
  if (q('#me-tg-go')) q('#me-tg-go').onclick = () => signIn(q('#me-tg'), { fixed: { phone: me.phone, channel: 'telegram' }, askName: false,
    onDone: user => { me = user; toast('Telegram is connected.'); vSettings(); } });
}

start();
