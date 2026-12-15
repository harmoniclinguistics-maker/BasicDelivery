// Fills a local database with a sample store, for trying the pages (not for Netlify).
//   DATABASE_URL=postgres://… BASE=http://localhost:8888 OWNER_PHONE=+12075550100 node tests/seed.mjs [photo folder]
// Signs in as the owner by writing a session straight into the database, then uses the API.
import postgres from 'postgres';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const BASE = process.env.BASE || 'http://localhost:8888';
const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} });
const dir = process.argv[2] || '';
const phone = process.env.OWNER_PHONE || '+12075550100';

const [u] = await sql`insert into users (phone, name) values (${phone}, 'Sam (owner)') on conflict (phone) do update set name = excluded.name returning id`;
const token = randomBytes(24).toString('base64url');
await sql`insert into sessions (token_hash, user_id, expires_at) values (${createHash('sha256').update(token).digest('hex')}, ${u.id}, now() + interval '1 day')`;
const call = async (method, path, body) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: `bd_session=${token}`, 'x-bd': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(`${method} ${path}: ${j.error}`); return j;
};
const pic = async name => dir ? (await readFile(`${dir}/${name}`)).toString('base64') : null;

await sql`delete from order_items`; await sql`delete from orders`; await sql`delete from products`; await sql`delete from users where phone <> ${phone}`;
await call('PUT', '/api/settings', { business: { name: 'Northside Delivery', phone: '2075550199' }, delivery: { zips: '', minimum: 30, fee: 5, payment: 'Cash on delivery' }, budtender: { enabled: true } });
if (dir) { const b = await pic('banner.png'); await call('POST', '/api/settings/banner', { mime: 'image/png', data: b, width: 1200, height: 360 }); }

const products = [
  ['Blue Dream', 'Flower', 'g', 84, 'bluedream', 'A sativa-leaning hybrid with a sweet berry nose and a bright, clear finish. Dense, frosty buds.\n\nA daytime favorite.',
    [['1/8 oz', 35, 3.5], ['1/4 oz', 60, 7], ['1/2 oz', 110, 14], ['1 oz', 200, 28]]],
  ['Lemon Haze', 'Flower', 'g', 21, 'lemon', 'Sharp lemon peel and a little pepper. Light, fluffy buds.', [['1/8 oz', 30, 3.5], ['1/4 oz', 55, 7]]],
  ['Gelato 41', 'Flower', 'g', 0, 'gelato', 'Sweet, creamy and calm. Back soon.', [['1/8 oz', 40, 3.5]]],
  ['House pre-roll', 'Pre-rolls', 'each', 40, 'preroll', 'One gram, hand-rolled from whatever is fresh this week.', [['Single', 10, 1], ['5-pack', 40, 5]]],
  ['Fruit gummies', 'Edibles', 'each', 12, 'gummies', 'Mixed fruit, ten pieces in a resealable pouch.', [['Pouch', 22, 1]]],
  ['Calm tincture', 'Edibles', 'each', 6, 'tincture', '', [['30 ml bottle', 45, 1]]],
];
for (const [name, category, unit, stock, img, description, prices] of products) {
  const p = await call('POST', '/api/products', { name, category, unit, stock, description, prices: prices.map(([label, price, uses]) => ({ label, price, uses })) });
  if (dir) await call('POST', `/api/products/${p.id}/photo`, { mime: 'image/jpeg', full: await pic(img + '.jpg'), thumb: await pic(img + '-t.jpg') });
  await call('POST', `/api/products/${p.id}/visible`, { visible: true });
}
console.log('seeded; owner cookie:', `bd_session=${token}`);
await sql.end();
