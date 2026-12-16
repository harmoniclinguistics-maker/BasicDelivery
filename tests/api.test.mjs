// API tests against a throwaway local database, with stand-ins for Telegram, Twilio and Claude.
//   createdb bd_test && psql bd_test -f db/schema.sql
//   DATABASE_URL=postgres://…/bd_test node --test tests/api.test.mjs
// It wipes every table first, starts the stand-ins (port 8897) and the dev server (port 8891).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import postgres from 'postgres';

const DB = process.env.DATABASE_URL;
if (!DB) throw new Error('Set DATABASE_URL to a throwaway database.');
const BASE = 'http://localhost:8891', FAKE = 'http://localhost:8897';
const TOKEN = '123:test-token';
const OWNER = '+12075550100', DRIVER = '+12075550101';
const sql = postgres(DB, { onnotice: () => {} });

// ---------- the stand-ins ----------
const sent = { sms: [], tg: [], webhook: null, claude: [] };
let tgUserId = 900;
const fakes = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  let m;
  if ((m = req.url.match(/^\/bot([^/]+)\/(\w+)$/))) {
    if (m[1] !== TOKEN) return send(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    const body = raw ? JSON.parse(raw) : {};
    if (m[2] === 'getMe') return send(200, { ok: true, result: { id: 1, is_bot: true, username: 'test_store_bot' } });
    if (m[2] === 'setWebhook') { sent.webhook = body; return send(200, { ok: true, result: true }); }
    if (m[2] === 'sendMessage') {
      if (body.chat_id === 666) return send(403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' });
      sent.tg.push(body); return send(200, { ok: true, result: { message_id: sent.tg.length } });
    }
    return send(404, { ok: false, description: 'no such method' });
  }
  if ((m = req.url.match(/^\/2010-04-01\/Accounts\/(\w+)\/Messages\.json$/))) {
    const f = new URLSearchParams(raw);
    if (req.headers.authorization !== 'Basic ' + Buffer.from('AC1:tw-secret').toString('base64')) return send(401, { message: 'Authenticate' });
    sent.sms.push({ to: f.get('To'), body: f.get('Body'), from: f.get('From') });
    return send(201, { sid: 'SM' + sent.sms.length });
  }
  if (req.url === '/v1/messages') {
    const body = JSON.parse(raw); sent.claude.push(body);
    return send(200, { content: [{ type: 'text', text: `Fake answer: ${body.messages[body.messages.length - 1].content}` }], usage: { input_tokens: 500, output_tokens: 20 } });
  }
  send(404, {});
});

let server;
before(async () => {
  for (const t of ['order_items', 'orders', 'stock_log', 'product_photos', 'products', 'budtender_log', 'sessions', 'codes', 'attempts', 'users', 'settings', 'files', 'app_secrets']) await sql.unsafe(`delete from ${t}`);
  await sql`alter sequence order_number_seq restart with 1001`;
  await new Promise(r => fakes.listen(8897, r));
  server = spawn(process.execPath, ['scripts/dev-server.mjs'], {
    env: { ...process.env, PORT: '8891', DATABASE_URL: DB, OWNER_PHONES: '(207) 555-0100', DRIVER_PHONES: '207 555 0101', APP_URL: BASE,
      TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_URL: FAKE, TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tw-secret', TWILIO_FROM: '+12075559999', TWILIO_API_URL: FAKE,
      ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: FAKE },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((res, rej) => { server.stdout.on('data', d => { if (/dev server/.test(d)) res(); }); server.on('exit', rej); });
});
after(async () => { server.kill(); fakes.close(); await sql.end(); });

// ---------- helpers ----------
function client() {
  let cookie = '';
  const call = async (method, path, body, { header = true } = {}) => {
    const r = await fetch(BASE + path, { method, headers: { ...(header ? { 'x-bd': '1' } : {}), ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, body: type.includes('json') ? await r.json() : await r.arrayBuffer() };
  };
  return { call };
}
const lastSms = to => [...sent.sms].reverse().find(s => s.to === to);
const codeIn = text => (String(text).match(/\b(\d{6})\b/) || [])[1];
async function smsSignIn(c, phone) {
  const r = await c.call('POST', '/api/auth/code', { phone, channel: 'sms' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = await c.call('POST', '/api/auth/verify', { id: r.body.id, code: codeIn(lastSms(phone.startsWith('+') ? phone : '+1' + phone.replace(/\D/g, '').slice(-10)).body) });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  return v.body.user;
}
const hook = (update, secret = sent.webhook && sent.webhook.secret_token) => fetch(BASE + '/api/telegram/webhook', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { 'x-telegram-bot-api-secret-token': secret } : {}) }, body: JSON.stringify(update) });
const msg = (chatId, fields) => ({ update_id: Date.now(), message: { message_id: 1, chat: { id: chatId, type: 'private' }, from: { id: chatId, is_bot: false, first_name: 'T' }, date: 0, ...fields } });

const owner = client(), driver = client(), cust = client(), other = client();
let product, preroll;

// ---------- signing in ----------
test('every write needs the request header', async () => {
  const r = await owner.call('POST', '/api/auth/code', { phone: '2075550100', channel: 'sms' }, { header: false });
  assert.equal(r.status, 403);
});

test('sign in by text message: wrong codes count down, the right one signs in the owner', async () => {
  const methods = await owner.call('GET', '/api/auth/methods');
  assert.deepEqual(methods.body, { sms: true, telegram: true, setup: false });
  const r = await owner.call('POST', '/api/auth/code', { phone: '(207) 555-0100', channel: 'sms' });
  assert.equal(r.status, 200);
  assert.equal(r.body.to, '0100');
  const s = lastSms(OWNER);
  assert.match(s.body, /^\d{6} is your Our Store sign-in code/);
  const code = codeIn(s.body), wrong = code === '000000' ? '111111' : '000000';
  const bad = await owner.call('POST', '/api/auth/verify', { id: r.body.id, code: wrong });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /4 tries left/);
  const ok = await owner.call('POST', '/api/auth/verify', { id: r.body.id, code });
  assert.equal(ok.status, 200); assert.equal(ok.body.user.role, 'owner'); assert.equal(ok.body.isNew, true);
  const again = await other.call('POST', '/api/auth/verify', { id: r.body.id, code });
  assert.equal(again.status, 400);   // a code works once
  assert.equal((await owner.call('GET', '/api/me')).body.user.phonePretty, '(207) 555-0100');
});

test('texts only go to US and Canada numbers; too many codes for one number are refused', async () => {
  const intl = await other.call('POST', '/api/auth/code', { phone: '+44 7700 900123', channel: 'sms' });
  assert.equal(intl.status, 400); assert.match(intl.body.error, /Telegram instead/);
  const bad = await other.call('POST', '/api/auth/code', { phone: '555-1234', channel: 'sms' });
  assert.equal(bad.status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await other.call('POST', '/api/auth/code', { phone: '2075550177', channel: 'sms' })).status, 200);
  const sixth = await other.call('POST', '/api/auth/code', { phone: '2075550177', channel: 'sms' });
  assert.equal(sixth.status, 429);
});

test('the owner sets the business, delivery and windows; drivers and customers can\'t', async () => {
  const r = await owner.call('PUT', '/api/settings', { business: { name: 'Northside Delivery', phone: '2075550199' }, delivery: { zips: '04530, 04579', minimum: 30, fee: 5, payment: 'Cash on delivery' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.settings.business.phone, '(207) 555-0199');
  assert.deepEqual(r.body.settings.delivery.zips, ['04530', '04579']);
  assert.equal((await owner.call('PUT', '/api/settings', { delivery: { zips: '0453' } })).status, 400);
  await smsSignIn(driver, '2075550101');
  assert.equal((await driver.call('GET', '/api/settings')).status, 200);
  assert.equal((await driver.call('PUT', '/api/settings', { business: { name: 'x' } })).status, 403);
});

test('Telegram: a first sign-in goes through the bot, which checks the shared number', async () => {
  const c = cust;
  const r = await c.call('POST', '/api/auth/code', { phone: '207-555-0142', channel: 'telegram' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.link, /^https:\/\/t\.me\/test_store_bot\?start=[\w-]{20,}$/);
  assert.equal(sent.webhook.url, `${BASE}/api/telegram/webhook`);
  assert.ok(sent.webhook.secret_token.length >= 32);
  const start = r.body.link.split('start=')[1];
  // Only Telegram (with the secret) can call the webhook.
  assert.equal((await hook(msg(5001, { text: `/start ${start}` }), 'wrong')).status, 403);
  // The code can't be used before the number is shared.
  assert.match((await c.call('POST', '/api/auth/verify', { id: r.body.id, code: '123456' })).body.error, /share your number/);
  await hook(msg(5001, { text: `/start ${start}` }));
  let last = sent.tg.at(-1);
  assert.equal(last.chat_id, 5001); assert.ok(last.reply_markup.keyboard[0][0].request_contact);
  // someone else's contact card: refused
  await hook(msg(5001, { contact: { phone_number: '12075550142', first_name: 'X', user_id: 4242 } }));
  assert.match(sent.tg.at(-1).text, /your own number/);
  // their own number, but not the one typed: refused
  await hook(msg(5001, { contact: { phone_number: '+12075550143', first_name: 'T', user_id: 5001 } }));
  assert.match(sent.tg.at(-1).text, /ends in 0143.*ends in 0142/);
  assert.equal((await sql`select code_hash from codes where id = ${r.body.id}`)[0].code_hash, null);
  // the right number: the bot sends the code
  await hook(msg(5001, { contact: { phone_number: '12075550142', first_name: 'T', user_id: 5001 } }));
  const code = codeIn(sent.tg.at(-1).text);
  assert.ok(code); assert.ok(sent.tg.at(-1).reply_markup.remove_keyboard);
  const v = await c.call('POST', '/api/auth/verify', { id: r.body.id, code });
  assert.equal(v.status, 200); assert.equal(v.body.user.telegram, true); assert.equal(v.body.user.role, 'customer');
  // Next time the code goes straight to the chat.
  const n = await other.call('POST', '/api/auth/code', { phone: '2075550142', channel: 'telegram' });
  assert.equal(n.body.direct, true); assert.equal(n.body.link, undefined);
  assert.equal(sent.tg.at(-1).chat_id, 5001);
  // An old link no longer works.
  await hook(msg(5002, { text: '/start nonsense-token-that-is-not-there' }));
  assert.match(sent.tg.at(-1).text, /expired/);
  await c.call('PUT', '/api/account', { name: 'Jamie Rivera' });
});

test('Telegram: a blocked chat falls back to the link', async () => {
  await sql`insert into users (phone, telegram_chat_id) values ('+12075550166', 666)`;
  const r = await other.call('POST', '/api/auth/code', { phone: '2075550166', channel: 'telegram' });
  assert.ok(r.body.link);
  assert.equal((await sql`select telegram_chat_id from users where phone = '+12075550166'`)[0].telegram_chat_id, null);
});

// ---------- products ----------
test('products: prices, stock units, checks and who can change them', async () => {
  const bad = await owner.call('POST', '/api/products', { name: 'X', unit: 'g', prices: [{ label: 'a', price: 5, uses: 1 }, { label: 'A', price: 6, uses: 2 }] });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /both called/);
  const noUses = await owner.call('POST', '/api/products', { name: 'X', unit: 'g', prices: [{ label: '1/8', price: 5 }, { label: '1/4', price: 9 }] });
  assert.match(noUses.body.error, /how much stock/);
  const r = await owner.call('POST', '/api/products', { name: 'Blue Dream', category: 'Flower', unit: 'g', stock: 28, description: 'Berry.',
    prices: [{ label: '1/8 oz', price: 35, uses: 3.5 }, { label: '1/4 oz', price: '$60', uses: 7 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  product = r.body;
  assert.equal(product.visible, false); assert.equal(product.available, 28); assert.equal(product.prices[1].price, 60);
  const one = await owner.call('POST', '/api/products', { name: 'Pre-roll', category: 'Pre-rolls', prices: [{ label: '', price: 10 }], stock: 5 });
  preroll = one.body;
  assert.deepEqual(preroll.prices, [{ label: 'Each', price: 10, uses: 1 }]);
  assert.equal((await driver.call('POST', '/api/products', { name: 'Y', prices: [{ price: 1 }] })).status, 403);
  assert.equal((await cust.call('GET', '/api/products')).status, 403);
  assert.equal((await driver.call('GET', '/api/products')).status, 200);
  // hidden products aren't on the store
  assert.equal((await other.call('GET', '/api/store')).body.products.length, 0);
  await owner.call('POST', `/api/products/${product.id}/visible`, { visible: true });
  await owner.call('POST', `/api/products/${preroll.id}/visible`, { visible: true });
  const store = (await other.call('GET', '/api/store')).body;
  assert.equal(store.products.length, 2);
  assert.equal(store.products[0].held, undefined);   // customers don't see held or sold
  assert.equal(store.business.name, 'Northside Delivery');
  // stock: add, set, and never below zero
  assert.equal((await owner.call('POST', `/api/products/${product.id}/stock`, { add: 7, note: 'restock' })).body.available, 35);
  assert.equal((await owner.call('POST', `/api/products/${product.id}/stock`, { set: 28 })).body.available, 28);
  assert.equal((await owner.call('POST', `/api/products/${product.id}/stock`, { add: -40 })).status, 400);
  const order = await owner.call('PUT', '/api/products/order', { ids: [preroll.id, product.id] });
  assert.equal(order.body.products[0].id, preroll.id);
});

test('photos and the banner logo', async () => {
  // a 1×1 PNG
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal((await owner.call('POST', `/api/products/${product.id}/photo`, { mime: 'image/png', full: Buffer.from('not a picture').toString('base64'), thumb: png })).status, 400);
  const r = await owner.call('POST', `/api/products/${product.id}/photo`, { mime: 'image/png', full: png, thumb: png });
  assert.equal(r.status, 200); assert.match(r.body.photo.thumb, /size=thumb/);
  const img = await fetch(BASE + r.body.photo.thumb);
  assert.equal(img.headers.get('content-type'), 'image/png'); assert.match(img.headers.get('cache-control'), /immutable/);
  const b = await owner.call('POST', '/api/settings/banner', { mime: 'image/png', data: png, width: 1200, height: 400 });
  assert.equal(b.status, 200); assert.equal(b.body.settings.banner.version, 1);
  const store = (await other.call('GET', '/api/store')).body;
  assert.deepEqual(store.banner, { url: '/api/banner?v=1', width: 1200, height: 400 });
  assert.equal((await fetch(BASE + '/api/banner?v=1')).status, 200);
  assert.equal((await driver.call('DELETE', '/api/settings/banner')).status, 403);
});

// ---------- orders ----------
const items = (n = 2) => [{ id: product.id, label: '1/8 oz', qty: n }, { id: preroll.id, label: 'Each', qty: 1 }];
const addr = { name: 'Jamie Rivera', street: '12 Front St', city: 'Bath', zip: '04530' };
let order1;

test('placing an order: server prices, the ZIP check, the minimum and stock', async () => {
  assert.equal((await other.call('POST', '/api/orders', { items: items(), ...addr })).status, 401);
  const zip = await cust.call('POST', '/api/orders', { items: items(), ...addr, zip: '04011' });
  assert.equal(zip.status, 400); assert.match(zip.body.error, /don't deliver to 04011/);
  const small = await cust.call('POST', '/api/orders', { items: [{ id: preroll.id, label: 'Each', qty: 1 }], ...addr });
  assert.equal(small.status, 400); assert.match(small.body.error, /minimum is \$30\. Add \$20 more/);
  const much = await cust.call('POST', '/api/orders', { items: [{ id: product.id, label: '1/4 oz', qty: 5 }], ...addr });
  assert.equal(much.status, 409); assert.match(much.body.error, /Only 28 g of Blue Dream left/); assert.equal(much.body.refresh, true);
  const gone = await cust.call('POST', '/api/orders', { items: [{ id: product.id, label: '1 oz', qty: 1 }], ...addr });
  assert.equal(gone.status, 409);
  const tgBefore = sent.tg.length;
  const r = await cust.call('POST', '/api/orders', { items: items(), ...addr, note: 'Side door', clientId: 'test-client-0001' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  order1 = r.body;
  assert.equal(order1.subtotal, 80); assert.equal(order1.fee, 5); assert.equal(order1.total, 85); assert.equal(order1.window, null); assert.equal(order1.number, 1001);
  // a double tap: the same order
  const twice = await cust.call('POST', '/api/orders', { items: items(), ...addr, clientId: 'test-client-0001' });
  assert.equal(twice.body.id, order1.id);
  const p = (await owner.call('GET', `/api/products/${product.id}`)).body;
  assert.equal(p.available, 21); assert.equal(p.held, 7);
  // Telegram: the customer (linked) is told; the owner isn't linked yet.
  const msgs = sent.tg.slice(tgBefore);
  assert.equal(msgs.length, 1); assert.equal(msgs[0].chat_id, 5001); assert.match(msgs[0].text, /order #1001 is in/);
  // saved for next time
  assert.equal((await cust.call('GET', '/api/checkout')).body.me.street, '12 Front St');
});

test('the owner and drivers: start, deliver; stock moves held → sold', async () => {
  const list = await driver.call('GET', '/api/orders');
  assert.equal(list.body.open.length, 1);
  assert.equal((await cust.call('GET', '/api/orders')).status, 403);
  const s = await driver.call('POST', `/api/orders/${order1.id}/start`, {});
  assert.equal(s.body.status, 'out'); assert.match(sent.tg.at(-1).text, /on the way/);
  const cancel = await cust.call('POST', `/api/account/orders/${order1.id}/cancel`, {});
  assert.equal(cancel.status, 409); assert.match(cancel.body.error, /already on the way/);
  const d = await driver.call('POST', `/api/orders/${order1.id}/deliver`, {});
  assert.equal(d.body.status, 'delivered');
  const p = (await owner.call('GET', `/api/products/${product.id}`)).body;
  assert.equal(p.available, 21); assert.equal(p.held, 0); assert.equal(p.sold, 7);
  assert.equal((await owner.call('DELETE', `/api/products/${product.id}`)).status, 409);   // it's been ordered
});

test('customers cancel their own open orders; the stock goes back', async () => {
  const r = await cust.call('POST', '/api/orders', { items: items(1), ...addr, clientId: 'test-client-0002' });
  assert.equal(r.status, 201);
  assert.equal((await other.call('POST', `/api/account/orders/${r.body.id}/cancel`, {})).status, 401);
  const c = await cust.call('POST', `/api/account/orders/${r.body.id}/cancel`, {});
  assert.equal(c.body.status, 'cancelled');
  const p = (await owner.call('GET', `/api/products/${product.id}`)).body;
  assert.equal(p.available, 21); assert.equal(p.held, 0);
  const mine = await cust.call('GET', '/api/account/orders');
  assert.deepEqual(mine.body.orders.map(o => o.status), ['cancelled', 'delivered']);
  assert.equal((await owner.call('POST', `/api/orders/${r.body.id}/cancel`, { reason: 'x' })).body.status, 'cancelled');   // already cancelled: no change
});

test('staff cancelling needs a reason; the owner gets new orders on Telegram once linked', async () => {
  await sql`update users set telegram_chat_id = 7001 where phone = ${OWNER}`;
  const before = sent.tg.length;
  const r = await cust.call('POST', '/api/orders', { items: items(1), ...addr, clientId: 'test-client-0003' });
  const to = sent.tg.slice(before).map(m => m.chat_id).sort();
  assert.deepEqual(to, [5001, 7001]);
  assert.match(sent.tg.slice(before).find(m => m.chat_id === 7001).text, /New order #\d+: \$50, Bath[\s\S]*1 × Blue Dream \(1\/8 oz\)/);
  assert.equal((await owner.call('POST', `/api/orders/${r.body.id}/cancel`, {})).status, 400);
  const c = await owner.call('POST', `/api/orders/${r.body.id}/cancel`, { reason: 'Out of the area' });
  assert.equal(c.body.status, 'cancelled'); assert.match(sent.tg.at(-1).text, /cancelled: Out of the area/);
});

test('delivery windows: a window is required, and a full one is refused', async () => {
  await owner.call('PUT', '/api/settings', { windows: { enabled: true }, schedule: { hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, { open: 0, close: 1440 }])),
    windowMinutes: 720, capacity: 1, bookAheadDays: 3, prepMinutes: 0, cutoff: { mode: 'beforeClose', minutes: 0 }, closedDates: [] } });
  const co = (await cust.call('GET', '/api/checkout')).body;
  assert.ok(co.windows.days.length >= 1);
  const w = co.windows.days.at(-1).windows[0];
  assert.match((await cust.call('POST', '/api/orders', { items: items(1), ...addr })).body.error, /Pick a delivery window/);
  const ok = await cust.call('POST', '/api/orders', { items: items(1), ...addr, window: { date: co.windows.days.at(-1).date, start: w.start } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.ok(ok.body.window.label);
  const full = await cust.call('POST', '/api/orders', { items: items(1), ...addr, window: { date: co.windows.days.at(-1).date, start: w.start } });
  assert.equal(full.status, 409); assert.match(full.body.error, /filled up/);
  await owner.call('PUT', '/api/settings', { windows: { enabled: false } });
});

test('delivery windows are set by start time, number of windows and hours per window', async () => {
  // 3 windows of 3 hours from 9 AM, every day: 9–12, 12–3, 3–6
  const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, { open: 540, close: 540 + 3 * 180 }]));
  const r = await owner.call('PUT', '/api/settings', { windows: { enabled: true }, schedule: { hours, windowMinutes: 180, capacity: 4, bookAheadDays: 3, prepMinutes: 0, cutoff: { mode: 'beforeClose', minutes: 0 }, closedDates: [] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const co = (await cust.call('GET', '/api/checkout')).body;
  const day = co.windows.days.at(-1);
  assert.deepEqual(day.windows.map(w => [w.start, w.end]), [[540, 720], [720, 900], [900, 1080]]);
  assert.equal(day.windows[1].label, '12 PM – 3 PM');
  await owner.call('PUT', '/api/settings', { windows: { enabled: false } });
});

test('the age check: on or off, 18 or 21', async () => {
  assert.equal((await owner.call('PUT', '/api/settings', { ageGate: { enabled: true, age: 19 } })).status, 400);
  assert.equal((await owner.call('PUT', '/api/settings', { ageGate: { enabled: true, age: 18 } })).body.settings.ageGate.age, 18);
  assert.equal((await other.call('GET', '/api/store')).body.ageGate, 18);
  await owner.call('PUT', '/api/settings', { ageGate: { enabled: false, age: 21 } });
  assert.equal((await other.call('GET', '/api/store')).body.ageGate, null);
});

// ---------- Ask the budtender ----------
test('Ask the budtender: off until the owner turns it on, then limited per customer', async () => {
  assert.equal((await cust.call('POST', '/api/ask', { question: 'Hi?' })).status, 403);
  await owner.call('PUT', '/api/settings', { budtender: { enabled: true, perCustomer: 2, notes: 'Mention the pre-rolls.' } });
  assert.equal((await other.call('GET', '/api/store')).body.budtender, true);
  assert.equal((await other.call('POST', '/api/ask', { question: 'Hi?' })).status, 401);
  const a = await cust.call('POST', '/api/ask', { question: 'Which is fruity?' });
  assert.equal(a.status, 200); assert.equal(a.body.answer, 'Fake answer: Which is fruity?'); assert.equal(a.body.left, 1);
  const sys = sent.claude.at(-1).system.map(s => s.text).join('\n');
  assert.match(sys, /budtender for Northside Delivery/); assert.match(sys, /Mention the pre-rolls/); assert.match(sys, /Blue Dream \| Flower \| 1\/8 oz \$35, 1\/4 oz \$60/);
  assert.equal(sent.claude.at(-1).max_tokens, 300);
  assert.equal((await cust.call('POST', '/api/ask', { question: 'x'.repeat(301) })).status, 400);
  assert.equal((await cust.call('POST', '/api/ask', { question: 'Two?' })).status, 200);
  assert.equal((await cust.call('POST', '/api/ask', { question: 'Three?' })).status, 429);
  const qs = await owner.call('GET', '/api/budtender/questions');
  assert.equal(qs.body.questions.length, 5);
});

test('the owner\'s lists: customers and the orders file', async () => {
  const c = await owner.call('GET', '/api/customers');
  const jamie = c.body.customers.find(x => x.phone === '+12075550142');
  assert.equal(jamie.delivered, 1); assert.equal(jamie.spent, 85); assert.equal(jamie.telegram, true);
  assert.equal((await driver.call('GET', '/api/customers')).status, 403);
  const csv = Buffer.from((await owner.call('GET', '/api/orders.csv')).body).toString();
  assert.match(csv, /^Order #,Placed/); assert.match(csv, /1001,.*,delivered,Jamie Rivera,\(207\) 555-0142/);
  const health = (await other.call('GET', '/api/health')).body;
  assert.equal(health.ok, true); assert.equal(health.telegram, 'the bot is @test_store_bot');
});

test('signing out ends the session', async () => {
  await driver.call('POST', '/api/auth/logout', {});
  assert.equal((await driver.call('GET', '/api/me')).status, 401);
});
