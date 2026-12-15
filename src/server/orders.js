// Checkout and orders. Placing an order checks everything again on the server (never trusting the
// phone): the products are still on the menu with their current prices, there's enough stock (rows
// locked, so two people can't buy the last of something), the minimum, the ZIP code and, when delivery
// windows are on, that the window is still open and not full. Then the stock is held.
//
// status: open → out (on the way) → delivered; or cancelled (the stock goes back).
import { db } from './db.js';
import { fail, str, UUID } from './http.js';
import { getSettings } from './settings.js';
import { priceCart, money, round3 } from '../../public/assets/rules.js';
import { bookableWindows, windowLabel, dayLabel, localParts, longDate } from '../../public/assets/schedule.js';
import { notifyCustomer, notifyStaff } from './notify.js';
import { prettyPhone } from './phone.js';

const OPEN = ['open', 'out'];

export async function bookedCounts(sql = db()) {
  const rows = await sql`select window_date, window_start, count(*)::int as n from orders
    where status in ${sql(OPEN)} and window_date is not null and window_date >= (now() at time zone 'America/New_York')::date - 1
    group by window_date, window_start`;
  return Object.fromEntries(rows.map(r => [`${r.window_date} ${r.window_start}`, r.n]));
}

// The checkout page: the customer's saved details and, when windows are on, the windows they can pick.
export async function checkout(user) {
  const s = await getSettings();
  const windows = s.windows.enabled ? bookableWindows(s.schedule, { now: new Date(), booked: await bookedCounts() }) : null;
  return {
    me: { name: user.name, street: user.street, city: user.city, zip: user.zip, telegram: !!user.telegram_chat_id },
    delivery: { minimum: s.delivery.minimum, fee: s.delivery.fee, payment: s.delivery.payment, zipCheck: s.delivery.zips.length > 0 },
    windows,
  };
}

function windowText(o) {
  if (!o.window_date) return '';
  const today = localParts(new Date()).date;
  return `${dayLabel(o.window_date, today)}, ${windowLabel(o.window_start, o.window_end)}`;
}

function view(o, items) {
  return {
    id: o.id, number: o.number, status: o.status, name: o.name, phone: o.phone, phonePretty: prettyPhone(o.phone),
    street: o.street, city: o.city, zip: o.zip,
    window: o.window_date ? { date: o.window_date, start: o.window_start, end: o.window_end, label: windowText(o), long: `${longDate(o.window_date)}, ${windowLabel(o.window_start, o.window_end)}` } : null,
    subtotal: o.subtotal, fee: o.fee, total: o.total, note: o.note,
    items: items.filter(i => i.order_id === o.id).map(i => ({ productId: i.product_id, name: i.name, label: i.label, qty: i.qty, price: i.price, lineTotal: i.line_total, uses: i.uses, unit: i.unit })),
    placedAt: o.placed_at, startedAt: o.started_at, startedBy: o.started_by, deliveredAt: o.delivered_at, deliveredBy: o.delivered_by,
    cancelledAt: o.cancelled_at, cancelledBy: o.cancelled_by, cancelReason: o.cancel_reason, customerId: o.customer_id,
  };
}
async function many(where, { limit = 500, order = db()`order by o.window_date nulls first, o.window_start, o.placed_at` } = {}) {
  const orders = await db()`select o.* from orders o ${where} ${order} limit ${limit}`;
  if (!orders.length) return [];
  const items = await db()`select * from order_items where order_id in ${db()(orders.map(o => o.id))} order by id`;
  return orders.map(o => view(o, items));
}
export async function getOrder(id, { customerId = null } = {}) {
  if (!UUID.test(String(id))) fail(404, 'Order not found.');
  const [o] = await many(customerId ? db()`where o.id = ${id} and o.customer_id = ${customerId}` : db()`where o.id = ${id}`);
  if (!o) fail(404, 'Order not found.');
  return o;
}
export const customerOrders = userId => many(db()`where o.customer_id = ${userId}`, { limit: 50, order: db()`order by o.placed_at desc` });
export const openOrders = () => many(db()`where o.status in ${db()(OPEN)}`);
export const recentOrders = () => many(db()`where o.status not in ${db()(OPEN)} and o.placed_at > now() - interval '14 days'`, { limit: 200, order: db()`order by o.placed_at desc` });

// body: { items: [{ id, label, qty }], name, street, city, zip, note, window: { date, start }, clientId }
export async function placeOrder(user, body) {
  const clientId = typeof body.clientId === 'string' && /^[\w-]{8,64}$/.test(body.clientId) ? body.clientId : null;
  if (clientId) {
    const [dup] = await db()`select id from orders where client_id = ${clientId} and customer_id = ${user.id}`;
    if (dup) return getOrder(dup.id, { customerId: user.id });   // sent twice (a lost reply): the first one stands
  }
  const cart = [];
  for (const it of Array.isArray(body.items) ? body.items : []) {
    const qty = Number(it && it.qty);
    if (!UUID.test(String(it && it.id)) || typeof it.label !== 'string' || !Number.isInteger(qty) || qty < 1 || qty > 99) fail(400, 'Something in your cart looks wrong. Please check it and try again.');
    cart.push({ id: it.id, label: it.label, qty });
  }
  if (!cart.length) fail(400, 'Your cart is empty.');
  if (cart.length > 60) fail(400, 'That\'s more items than one delivery can hold.');
  const name = str(body.name, 'Your name', { max: 80 });
  const street = str(body.street, 'Street address', { max: 120 });
  const city = str(body.city, 'Town or city', { max: 60 });
  const zip = str(body.zip, 'ZIP code', { max: 10 });
  if (!/^\d{5}$/.test(zip)) fail(400, 'Enter a 5-digit ZIP code.');
  const note = str(body.note, 'Note', { max: 300, required: false });
  const s = await getSettings();
  if (s.delivery.zips.length && !s.delivery.zips.includes(zip)) fail(400, `We don't deliver to ${zip} yet.${s.business.phone ? ` Questions? Call ${s.business.phone}.` : ''}`);
  let date = null, start = null;
  if (s.windows.enabled) {
    date = String(body.window && body.window.date || ''); start = Number(body.window && body.window.start);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(start)) fail(400, 'Pick a delivery window.');
  }

  const id = await db().begin(async sql => {
    // One order at a time per window, so two people can't both take its last spot.
    if (date) await sql`select pg_advisory_xact_lock(hashtext(${'window:' + date + ':' + start}))`;
    const rows = await sql`select * from products where id in ${sql([...new Set(cart.map(c => c.id))])} for update`;
    const priced = priceCart(cart, rows, s.delivery);
    if (priced.problems.length) fail(409, priced.problems[0].text, { refresh: true });
    if (!priced.lines.length) fail(400, 'Your cart is empty.');
    if (priced.short) fail(400, `The order minimum is ${money(s.delivery.minimum)}. Add ${money(priced.short)} more.`);
    let win = null;
    if (date) {
      const w = bookableWindows(s.schedule, { now: new Date(), booked: await bookedCounts(sql) });
      const day = w.days.find(d => d.date === date);
      win = day && day.windows.find(x => x.start === start);
      if (!win) fail(409, 'That delivery window isn\'t open anymore. Please pick another.', { refresh: true });
      if (win.full) fail(409, 'That window just filled up. Please pick another.', { refresh: true });
    }
    await sql`update users set name = ${name}, street = ${street}, city = ${city}, zip = ${zip} where id = ${user.id}`;
    const [o] = await sql`insert into orders ${sql({
      customer_id: user.id, name, phone: user.phone, street, city, zip,
      window_date: date, window_start: win ? win.start : null, window_end: win ? win.end : null,
      subtotal: priced.subtotal, fee: priced.fee, total: priced.total, note, client_id: clientId,
    })} returning id, number`;
    const need = new Map();
    for (const l of priced.lines) {
      await sql`insert into order_items ${sql({ order_id: o.id, product_id: l.id, name: l.name, label: l.label, uses: l.uses, unit: l.unit || 'each', qty: l.qty, price: l.price, line_total: l.lineTotal })}`;
      need.set(l.id, round3((need.get(l.id) || 0) + l.uses * l.qty));
    }
    for (const [pid, n] of need) {
      await sql`update products set available = available - ${n}, held = held + ${n}, updated_at = now() where id = ${pid}`;
      await sql`insert into stock_log (product_id, change, reason, note, by_name) values (${pid}, ${-n}, 'ordered', ${'Order #' + o.number}, ${name})`;
    }
    return o.id;
  });

  const o = await getOrder(id, { customerId: user.id });
  const when = o.window ? `Delivery: ${o.window.long}.` : 'We\'ll be in touch about your delivery.';
  await notifyCustomer(user.id, `Thanks, ${o.name.split(' ')[0]}. Your ${s.business.name} order #${o.number} is in. ${when} Total ${money(o.total)} (${s.delivery.payment.toLowerCase()}).`);
  await notifyStaff(`New order #${o.number}: ${money(o.total)}, ${o.city}. ${o.window ? o.window.label : 'No window'}.\n${o.items.map(i => `${i.qty} × ${i.name} (${i.label})`).join('\n')}${o.note ? `\nNote: ${o.note}` : ''}`);
  return o;
}

async function lockOrder(sql, id) {
  if (!UUID.test(String(id))) fail(404, 'Order not found.');
  const [o] = await sql`select * from orders where id = ${id} for update`;
  if (!o) fail(404, 'Order not found.');
  return o;
}
async function moveStock(sql, o, { from, to, reason, by }) {
  const items = await sql`select product_id, uses, qty from order_items where order_id = ${o.id}`;
  const need = new Map();
  for (const i of items) need.set(i.product_id, round3((need.get(i.product_id) || 0) + i.uses * i.qty));
  for (const [pid, n] of need) {
    if (to === 'available') await sql`update products set held = greatest(held - ${n}, 0), available = available + ${n}, updated_at = now() where id = ${pid}`;
    else await sql`update products set held = greatest(held - ${n}, 0), sold = sold + ${n}, updated_at = now() where id = ${pid}`;
    await sql`insert into stock_log (product_id, change, reason, note, by_name) values (${pid}, ${to === 'available' ? n : 0}, ${reason}, ${'Order #' + o.number}, ${by})`;
  }
}

// Customers can cancel until the order is on the way; the owner and drivers any time before it's delivered.
export async function cancelOrder(id, { customerId = null, reason = '', by = '' } = {}) {
  const why = str(reason, 'Reason', { max: 200, required: !customerId });
  const s = await getSettings();
  const o = await db().begin(async sql => {
    const o = await lockOrder(sql, id);
    if (customerId && o.customer_id !== customerId) fail(404, 'Order not found.');
    if (o.status === 'cancelled') return o;
    if (!OPEN.includes(o.status)) fail(409, 'This order was already delivered.');
    if (customerId && o.status === 'out') fail(409, `Your order is already on the way.${s.business.phone ? ` Call ${s.business.phone} to change it.` : ''}`);
    await moveStock(sql, o, { to: 'available', reason: 'released', by: by || o.name });
    await sql`update orders set status = 'cancelled', cancelled_at = now(), cancelled_by = ${customerId ? 'customer' : by}, cancel_reason = ${why} where id = ${id}`;
    return o;
  });
  if (o.status !== 'cancelled') {
    if (customerId) await notifyStaff(`Order #${o.number} (${o.name}, ${money(o.total)}) was cancelled by the customer.${why ? ` Reason: ${why}` : ''}`);
    else await notifyCustomer(o.customer_id, `Your ${s.business.name} order #${o.number} was cancelled: ${why}${s.business.phone ? ` Questions? Call ${s.business.phone}.` : ''}`);
  }
  return getOrder(id, { customerId });
}

export async function startDelivery(id, by) {
  const s = await getSettings();
  const o = await db().begin(async sql => {
    const o = await lockOrder(sql, id);
    if (o.status !== 'open') fail(409, o.status === 'out' ? 'This order is already on the way.' : `This order is ${o.status}.`);
    await sql`update orders set status = 'out', started_at = now(), started_by = ${by} where id = ${id}`;
    return o;
  });
  await notifyCustomer(o.customer_id, `Your ${s.business.name} order #${o.number} is on the way.${s.business.phone ? ` Questions? Call ${s.business.phone}.` : ''}`);
  return getOrder(id);
}

export async function deliverOrder(id, by) {
  const s = await getSettings();
  const o = await db().begin(async sql => {
    const o = await lockOrder(sql, id);
    if (!OPEN.includes(o.status)) fail(409, `This order is ${o.status}.`);
    await moveStock(sql, o, { to: 'sold', reason: 'sold', by });
    await sql`update orders set status = 'delivered', delivered_at = now(), delivered_by = ${by},
      started_at = coalesce(started_at, now()), started_by = case when started_by = '' then ${by} else started_by end where id = ${id}`;
    return o;
  });
  await notifyCustomer(o.customer_id, `Order #${o.number} delivered. Thanks for ordering from ${s.business.name}.`);
  return getOrder(id);
}

// ---------- the owner's lists ----------
export async function customers() {
  return db()`select u.id, u.name, u.phone, u.city, u.zip, u.created_at, u.last_login_at, u.telegram_chat_id is not null as telegram,
      count(o.id) filter (where o.status = 'delivered')::int as delivered,
      coalesce(sum(o.total) filter (where o.status = 'delivered'), 0)::numeric as spent,
      max(o.placed_at) as last_order
    from users u left join orders o on o.customer_id = u.id
    group by u.id order by max(o.placed_at) desc nulls last, u.created_at desc limit 1000`;
}

const cell = v => { v = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
// Every order, one row per item (the order's totals on its first row only, so adding a column up never counts an order twice).
export async function ordersCsv() {
  const tz = 'America/New_York';
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: tz }), t = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const orders = await many(db()`where true`, { limit: 100000, order: db()`order by o.placed_at` });
  const head = ['Order #', 'Placed', 'Time', 'Status', 'Customer', 'Phone', 'Street', 'Town', 'ZIP', 'Window', 'Item', 'Option', 'Qty', 'Price', 'Line total', 'Subtotal', 'Delivery fee', 'Total', 'Delivered', 'Delivered by', 'Cancelled', 'Cancel reason', 'Note'];
  const lines = [head.map(cell).join(',')];
  for (const o of orders) {
    o.items.forEach((i, k) => {
      const first = k === 0;
      lines.push([o.number, d.format(o.placedAt), t.format(o.placedAt), o.status, o.name, o.phonePretty, o.street, o.city, o.zip, o.window ? o.window.long : '',
        i.name, i.label, i.qty, i.price, i.lineTotal, first ? o.subtotal : '', first ? o.fee : '', first ? o.total : '',
        o.deliveredAt && first ? `${d.format(o.deliveredAt)} ${t.format(o.deliveredAt)}` : '', first ? o.deliveredBy : '',
        o.cancelledAt && first ? d.format(o.cancelledAt) : '', first ? o.cancelReason : '', first ? o.note : ''].map(cell).join(','));
    });
  }
  return { bytes: lines.join('\r\n') + '\r\n', filename: `Orders ${d.format(new Date())}.csv`, type: 'text/csv; charset=utf-8' };
}
