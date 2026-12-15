// The whole API: one function, a small router.
//   /api/auth/*            sign in with a phone number and a 6-digit code (text message or Telegram)
//   /api/telegram/webhook  what the Telegram bot receives (sign-in steps)
//   /api/me, /api/account  who is signed in; their name and address
//   /api/store, /api/photos/:id, /api/banner, /api/manifest   public: the menu, photos, the banner logo
//   /api/checkout, /api/orders, /api/account/orders*           customers: checkout, placing and cancelling orders
//   /api/ask               Ask the budtender (signed-in customers, when it's on)
//   /api/orders*           the owner and drivers: open orders, start, delivered, cancel
//   /api/products*         products, stock, photos (owner; drivers can read)
//   /api/settings*         settings and the banner logo (owner)
//   /api/customers, /api/orders.csv, /api/budtender/questions   the owner's lists
//   /api/health            a plain-language setup check
import { db, resetDb, freshAfterIdle, isConnectionError } from './db.js';
import { HttpError, fail, json, file, str, appUrl } from './http.js';
import * as A from './auth.js';
import { roleOf } from './roles.js';
import { prettyPhone } from './phone.js';
import { getSettings, saveSettings, setBannerInfo } from './settings.js';
import * as P from './products.js';
import * as O from './orders.js';
import { health, dbHint } from './health.js';
import { tgReady, botUsername, ensureWebhook, webhookSecret } from './telegram.js';
import { smsReady } from './sms.js';

const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, opts });
};

// Netlify stops a request at 10 seconds with a bare 504. Stop a little earlier and say "try again".
const DEADLINE = () => Number(process.env.API_DEADLINE_MS) || 9000;
export async function handle(req, context = {}) {
  freshAfterIdle();
  const t0 = Date.now(), label = `${req.method} ${new URL(req.url).pathname}`;
  let timer;
  const work = handleRequest(req, context);
  const late = new Promise(res => { timer = setTimeout(() => res(null), DEADLINE()); });
  const out = await Promise.race([work, late]);
  clearTimeout(timer);
  if (!out) {
    console.error(`[api] too slow: ${label} passed ${DEADLINE()} ms. Starting fresh database connections.`);
    resetDb();
    work.catch(() => {});
    return json({ error: 'That took too long on our side. Please try again.', retry: true }, 503);
  }
  const ms = Date.now() - t0;
  if (ms > 2000) console.warn(`[api] slow: ${label} took ${ms} ms`);
  return out;
}

async function handleRequest(req, context) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/\.netlify\/functions\/api/, '/api').replace(/\/$/, '');
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      // Every write from the site carries this header. Browsers can't add it to cross-site requests
      // without permission, which blocks cross-site request forgery. (Telegram's calls are checked by their secret.)
      if (req.method !== 'GET' && !r.opts.external && req.headers.get('x-bd') !== '1') fail(403, 'Missing request header.');
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let body = {};
      if (req.method !== 'GET' && (req.headers.get('content-type') || '').includes('application/json')) {
        const raw = await req.text();
        if (raw.length > (r.opts.maxBody || 64 * 1024)) fail(413, 'That\'s too large to send.');
        try { body = raw ? JSON.parse(raw) : {}; } catch { fail(400, 'Request body is not valid JSON.'); }
      }
      const ip = context.ip || req.headers.get('x-nf-client-connection-ip') || '';
      // A failed database connection on a page load: start fresh and try again, up to twice (reads only).
      for (let attempt = 0; ; attempt++) {
        try { return await r.handler({ req, url, params, body, ip }); }
        catch (e) {
          if (req.method !== 'GET' || !isConnectionError(e) || attempt >= 2) throw e;
          console.error(`[api] database connection failed (${e.code || e.errno}) on ${path}; retrying with a fresh one`);
          resetDb();
        }
      }
    }
    fail(404, 'Not found.');
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status);
    console.error(e);
    const hint = dbHint(e);
    const code = String(e.code || e.errno || '').replace(/[^\w-]/g, '').slice(0, 40);
    if (isConnectionError(e)) resetDb();
    return json({ error: hint ? `Setup problem: ${hint}` : `Something went wrong on our side. Please try again.${code ? ` (Code: ${code})` : ''}` }, 500);
  }
}

// ---------- who's allowed ----------
async function requireUser(req) {
  const u = await A.sessionUser(req);
  if (!u) fail(401, 'Please sign in.');
  u.role = roleOf(u.phone);
  return u;
}
async function requireStaff(req) {
  const u = await requireUser(req);
  if (u.role === 'customer') fail(403, 'This is for the store\'s owner and drivers.');
  return u;
}
async function requireOwner(req) {
  const u = await requireStaff(req);
  if (u.role !== 'owner') fail(403, 'Only the owner can do this.');
  return u;
}
const nameOf = u => u.name || prettyPhone(u.phone);
const me = u => ({ phone: u.phone, phonePretty: prettyPhone(u.phone), name: u.name, street: u.street, city: u.city, zip: u.zip, telegram: !!u.telegram_chat_id, role: u.role || roleOf(u.phone) });

// ---------- signing in ----------
route('GET', '/api/auth/methods', async () => json(A.methods()));
route('POST', '/api/auth/code', async ({ req, body, ip }) => {
  const { business } = await getSettings();
  return json(await A.startCode(req, body, { ip, business: business.name, origin: appUrl(req) }));
});
route('POST', '/api/auth/verify', async ({ req, body, ip }) => {
  const { user, isNew } = await A.verifyCode(body, { ip });
  return json({ user: me(user), isNew }, 200, { 'set-cookie': await A.createSession(user.id, req) });
});
route('POST', '/api/auth/logout', async ({ req }) => {
  await A.endSession(req);
  return json({ ok: true }, 200, { 'set-cookie': A.clearSessionCookie(req) });
});
// Telegram posts every message the bot gets here. Always a quick 200, or Telegram keeps retrying.
route('POST', '/api/telegram/webhook', async ({ req, body }) => {
  if (!tgReady() || req.headers.get('x-telegram-bot-api-secret-token') !== webhookSecret()) fail(403, 'Not Telegram.');
  const { business } = await getSettings();
  try { await A.telegramUpdate(body, { business: business.name }); } catch (e) { console.error('[telegram] update', e); }
  return json({ ok: true });
}, { external: true, maxBody: 256 * 1024 });

route('GET', '/api/me', async ({ req }) => {
  const u = await requireUser(req);
  const renewed = await A.renewSession(req);   // every visit pushes the end date back to 90 days
  return json({ user: me(u) }, 200, renewed ? { 'set-cookie': renewed } : {});
});
route('PUT', '/api/account', async ({ req, body }) => {
  const u = await requireUser(req);
  const zip = str(body.zip ?? u.zip, 'ZIP code', { max: 10, required: false });
  if (zip && !/^\d{5}$/.test(zip)) fail(400, 'Enter a 5-digit ZIP code.');
  const [x] = await db()`update users set name = ${str(body.name ?? u.name, 'Your name', { max: 80 })},
    street = ${str(body.street ?? u.street, 'Street address', { max: 120, required: false })},
    city = ${str(body.city ?? u.city, 'Town or city', { max: 60, required: false })}, zip = ${zip}
    where id = ${u.id} returning *`;
  return json({ user: me(x) });
});

// ---------- the public store ----------
route('GET', '/api/store', async () => {
  const s = await getSettings();
  const products = (await P.listProducts({ visibleOnly: true })).map(P.publicView);
  return json({
    business: s.business,
    banner: s.banner.version ? { url: `/api/banner?v=${s.banner.version}`, width: s.banner.width, height: s.banner.height } : null,
    delivery: { minimum: s.delivery.minimum, fee: s.delivery.fee, payment: s.delivery.payment, zipCheck: s.delivery.zips.length > 0 },
    windows: s.windows.enabled,
    budtender: s.budtender.enabled && !!process.env.ANTHROPIC_API_KEY,
    telegram: tgReady(),
    ageGate: s.ageGate.enabled ? s.ageGate.age : null,
    products,
  });
});
// Photos and the banner never change at one address (a new one gets a new ?v=), so browsers can keep them.
const image = (data, mime) => new Response(data, { headers: { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable' } });
route('GET', '/api/photos/:id', async ({ params, url }) => {
  const ph = await P.getPhoto(params.id, url.searchParams.get('size'));
  if (!ph) fail(404, 'Photo not found.');
  return image(ph.data, ph.mime);
});
route('GET', '/api/banner', async () => {
  const [f] = await db()`select mime, data from files where key = 'banner'`;
  if (!f) fail(404, 'No banner.');
  return image(f.data, f.mime);
});
// The home-screen app: named after the business. ?app=1 is the dashboard's.
route('GET', '/api/manifest', async ({ url }) => {
  const { business } = await getSettings();
  const app = url.searchParams.get('app') === '1';
  return new Response(JSON.stringify({
    name: app ? `${business.name} dashboard` : business.name, short_name: (app ? 'Dashboard' : business.name).slice(0, 12),
    start_url: app ? '/app/' : '/', scope: app ? '/app/' : '/', display: 'standalone', background_color: '#F3F5F7', theme_color: '#F3F5F7',
    icons: [{ src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/assets/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/assets/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
  }), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=300' } });
});

// ---------- customers: checkout and their orders ----------
route('GET', '/api/checkout', async ({ req }) => json(await O.checkout(await requireUser(req))));
route('POST', '/api/orders', async ({ req, body }) => json(await O.placeOrder(await requireUser(req), body), 201));
route('GET', '/api/account/orders', async ({ req }) => { const u = await requireUser(req); return json({ orders: await O.customerOrders(u.id) }); });
route('POST', '/api/account/orders/:id/cancel', async ({ req, params, body }) => {
  const u = await requireUser(req);
  return json(await O.cancelOrder(params.id, { customerId: u.id, reason: body.reason || '' }));
});

// ---------- Ask the budtender ----------
const BT = () => import('./budtender.js');
route('GET', '/api/ask', async ({ req }) => { const u = await requireUser(req); return json(await (await BT()).askStatus(u.id)); });
route('POST', '/api/ask', async ({ req, body }) => { const u = await requireUser(req); return json(await (await BT()).ask(u.id, body)); }, { maxBody: 16 * 1024 });

// ---------- the owner and drivers: orders ----------
route('GET', '/api/orders', async ({ req }) => { await requireStaff(req); return json({ open: await O.openOrders(), recent: await O.recentOrders() }); });
route('GET', '/api/orders.csv', async ({ req }) => { await requireOwner(req); const f = await O.ordersCsv(); return file(f.bytes, f.filename, f.type); });
route('GET', '/api/orders/:id', async ({ req, params }) => { await requireStaff(req); return json(await O.getOrder(params.id)); });
route('POST', '/api/orders/:id/start', async ({ req, params }) => json(await O.startDelivery(params.id, nameOf(await requireStaff(req)))));
route('POST', '/api/orders/:id/deliver', async ({ req, params }) => json(await O.deliverOrder(params.id, nameOf(await requireStaff(req)))));
route('POST', '/api/orders/:id/cancel', async ({ req, params, body }) => json(await O.cancelOrder(params.id, { reason: body.reason, by: nameOf(await requireStaff(req)) })));
route('GET', '/api/customers', async ({ req }) => { await requireOwner(req); return json({ customers: (await O.customers()).map(c => ({ ...c, phonePretty: prettyPhone(c.phone) })) }); });

// ---------- products ----------
route('GET', '/api/products', async ({ req }) => { await requireStaff(req); return json({ products: await P.listProducts(), units: P.UNITS }); });
route('POST', '/api/products', async ({ req, body }) => { const u = await requireOwner(req); return json(await P.createProduct(body, nameOf(u)), 201); });
route('PUT', '/api/products/order', async ({ req, body }) => { await requireOwner(req); return json({ products: await P.setOrder(body.ids) }); });
route('GET', '/api/products/:id', async ({ req, params }) => { await requireStaff(req); return json(await P.getProduct(params.id)); });
route('PUT', '/api/products/:id', async ({ req, params, body }) => { await requireOwner(req); return json(await P.updateProduct(params.id, body)); });
route('DELETE', '/api/products/:id', async ({ req, params }) => { await requireOwner(req); await P.deleteProduct(params.id); return json({ ok: true }); });
route('POST', '/api/products/:id/visible', async ({ req, params, body }) => { await requireOwner(req); return json(await P.setVisible(params.id, body.visible)); });
route('POST', '/api/products/:id/stock', async ({ req, params, body }) => { const u = await requireOwner(req); return json(await P.changeStock(params.id, body, nameOf(u))); });
route('POST', '/api/products/:id/photo', async ({ req, params, body }) => { await requireOwner(req); return json(await P.setPhoto(params.id, body)); }, { maxBody: 4.5 * 1024 * 1024 });
route('DELETE', '/api/products/:id/photo', async ({ req, params }) => { await requireOwner(req); return json(await P.deletePhoto(params.id)); });

// ---------- settings ----------
async function settingsReply(req) {
  const settings = await getSettings();
  const bot = tgReady() ? await botUsername().catch(() => null) : null;
  return { settings, codes: { sms: smsReady(), telegram: tgReady(), bot, setup: !smsReady() && !tgReady() }, ai: !!process.env.ANTHROPIC_API_KEY, site: appUrl(req) };
}
route('GET', '/api/settings', async ({ req }) => { await requireStaff(req); return json(await settingsReply(req)); });
route('PUT', '/api/settings', async ({ req, body }) => { await requireOwner(req); await saveSettings(body); return json(await settingsReply(req)); });
// The banner logo: a wide picture across the top of the store, shrunk in the browser first (its shape is kept).
route('POST', '/api/settings/banner', async ({ req, body }) => {
  await requireOwner(req);
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(body.mime)) fail(400, 'The banner must be a PNG, JPG or WebP picture.');
  const bytes = P.decodeImage(body.data, 1.5 * 1024 * 1024, 'banner');
  const w = Math.round(Number(body.width)) || null, h = Math.round(Number(body.height)) || null;
  await db()`insert into files (key, mime, data, width, height) values ('banner', ${body.mime}, ${bytes}, ${w}, ${h})
    on conflict (key) do update set mime = excluded.mime, data = excluded.data, width = excluded.width, height = excluded.height, updated_at = now()`;
  const { banner } = await getSettings();
  await setBannerInfo({ version: (banner.version || 0) + 1, width: w, height: h });
  return json(await settingsReply(req));
}, { maxBody: 2.5 * 1024 * 1024 });
route('DELETE', '/api/settings/banner', async ({ req }) => {
  await requireOwner(req);
  await db()`delete from files where key = 'banner'`;
  await setBannerInfo({ version: 0, width: null, height: null });
  return json(await settingsReply(req));
});
route('POST', '/api/settings/telegram', async ({ req }) => {
  await requireOwner(req);
  const r = await ensureWebhook(appUrl(req), { force: true });
  if (!r.ok) fail(502, `Telegram didn't accept the connection: ${r.reason}`);
  return json({ ok: true, url: r.url });
});
route('GET', '/api/budtender/questions', async ({ req }) => { await requireOwner(req); return json(await (await BT()).recentQuestions()); });

// Setup check: open /api/health in a browser.
route('GET', '/api/health', async () => json(await health()));
