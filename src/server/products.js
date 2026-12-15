// Products: name, category, description, one photo, stock in the product's unit, and price options.
// Stock moves available → held when an order is placed, held → sold when it's delivered, and back to
// available when an order is cancelled. Every change goes in stock_log.
import { db } from './db.js';
import { fail, str, num, UUID } from './http.js';
import { round3 } from '../../public/assets/rules.js';

export const UNITS = ['each', 'g', 'oz', 'lb', 'ml', 'pack'];
const MAX_PRICES = 8;

export function cleanPrices(input, unit) {
  const list = (Array.isArray(input) ? input : []).filter(o => o && !(String(o.label ?? '').trim() === '' && String(o.price ?? '').trim() === ''));
  if (!list.length) fail(400, 'Add at least one price.');
  if (list.length > MAX_PRICES) fail(400, `Up to ${MAX_PRICES} prices for one product.`);
  const seen = new Set();
  return list.map((o, i) => {
    const label = str(o.label, `Price ${i + 1} name (like 1/8 oz)`, { max: 30, required: list.length > 1 }) || (unit === 'each' ? 'Each' : `1 ${unit}`);
    const key = label.toLowerCase();
    if (seen.has(key)) fail(400, `Two prices are both called "${label}". Give each a different name.`);
    seen.add(key);
    const price = num(o.price, `The price for ${label}`, { min: 0.01, max: 100000 });
    const blankUses = o.uses === '' || o.uses == null;
    const uses = blankUses ? (list.length === 1 || unit === 'each' ? 1 : fail(400, `Say how much stock ${label} uses.`)) : num(o.uses, `How much stock ${label} uses`, { min: 0.001, max: 100000, places: 3 });
    return { label, price, uses };
  });
}

function view(r) {
  return {
    id: r.id, name: r.name, category: r.category, description: r.description, unit: r.unit, prices: r.prices || [],
    available: r.available, held: r.held, sold: r.sold, visible: r.visible, sort: r.sort,
    photo: r.photo_version ? { full: `/api/photos/${r.id}?v=${r.photo_version}`, thumb: `/api/photos/${r.id}?v=${r.photo_version}&size=thumb` } : null,
    hasOrders: !!r.has_orders, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
// What customers see: nothing about held or sold stock.
export const publicView = p => ({ id: p.id, name: p.name, category: p.category, description: p.description, unit: p.unit, prices: p.prices, available: p.available, photo: p.photo });

const SELECT = sql => sql`select p.*, exists (select 1 from order_items i where i.product_id = p.id) as has_orders from products p`;
export async function listProducts({ visibleOnly = false } = {}) {
  const rows = await db()`${SELECT(db())} ${visibleOnly ? db()`where p.visible` : db()`where true`} order by p.sort, p.created_at`;
  return rows.map(view);
}
export async function getProduct(id) {
  if (!UUID.test(String(id))) fail(404, 'Product not found.');
  const [r] = await db()`${SELECT(db())} where p.id = ${id}`;
  if (!r) fail(404, 'Product not found.');
  const log = await db()`select change, reason, note, by_name, at from stock_log where product_id = ${id} order by at desc, id desc limit 25`;
  return { ...view(r), log };
}

function cleanFields(b, cur = null) {
  const out = {};
  if (b.name !== undefined || !cur) out.name = str(b.name, 'Name', { max: 80 });
  if (b.category !== undefined) out.category = str(b.category, 'Category', { max: 40, required: false });
  if (b.description !== undefined) out.description = str(b.description, 'Description', { max: 4000, required: false });
  if (b.unit !== undefined || !cur) {
    out.unit = str(b.unit || 'each', 'Stock unit', { max: 12 }).toLowerCase();
    if (!/^[a-z][a-z .]*$/.test(out.unit)) fail(400, 'The stock unit should be a word like g, oz or each.');
  }
  const unit = out.unit || cur.unit;
  if (b.prices !== undefined || !cur) out.prices = cleanPrices(b.prices, unit);
  return out;
}

export async function createProduct(b, by) {
  const f = cleanFields(b);
  const stock = b.stock === '' || b.stock == null ? 0 : num(b.stock, 'Stock', { max: 1e7, places: 3 });
  return db().begin(async sql => {
    const [{ next }] = await sql`select coalesce(max(sort), -1) + 1 as next from products`;
    const [p] = await sql`insert into products ${sql({ name: f.name, category: f.category || '', description: f.description || '', unit: f.unit,
      prices: sql.json(f.prices), available: stock, sort: next })} returning id`;
    if (stock > 0) await sql`insert into stock_log (product_id, change, reason, by_name) values (${p.id}, ${stock}, 'new stock', ${by})`;
    return p.id;
  }).then(getProduct);
}

export async function updateProduct(id, b) {
  const cur = await getProduct(id);
  const f = cleanFields(b, cur);
  if (f.unit && f.unit !== cur.unit && cur.held > 0) fail(409, 'Open orders are holding some of this product. Change the unit after they\'re delivered or cancelled.');
  if (!Object.keys(f).length) return cur;
  await db()`update products set ${db()({ ...f, ...(f.prices ? { prices: db().json(f.prices) } : {}), updated_at: new Date() })} where id = ${id}`;
  return getProduct(id);
}

// { set: n } (a count: the amount on the shelf now) or { add: n } (more came in; negative takes some out).
export async function changeStock(id, b, by) {
  await getProduct(id);
  const note = str(b.note, 'Note', { max: 120, required: false });
  return db().begin(async sql => {
    const [p] = await sql`select available from products where id = ${id} for update`;
    let change, reason;
    if (b.set !== undefined && b.set !== '') { const n = num(b.set, 'Stock', { max: 1e7, places: 3 }); change = round3(n - p.available); reason = 'count'; }
    else { change = num(b.add, 'Amount', { min: -1e7, max: 1e7, places: 3 }); reason = change >= 0 ? 'restock' : 'taken out'; }
    if (!change) return;
    if (p.available + change < -1e-9) fail(400, `There's only ${round3(p.available)} available to take out.`);
    await sql`update products set available = ${round3(p.available + change)}, updated_at = now() where id = ${id}`;
    await sql`insert into stock_log (product_id, change, reason, note, by_name) values (${id}, ${change}, ${reason}, ${note}, ${by})`;
  }).then(() => getProduct(id));
}

export async function setVisible(id, visible) {
  await getProduct(id);
  await db()`update products set visible = ${!!visible}, updated_at = now() where id = ${id}`;
  return getProduct(id);
}

// The menu order: the dashboard sends every product id in the new order.
export async function setOrder(ids) {
  if (!Array.isArray(ids) || ids.length > 2000 || !ids.every(i => UUID.test(String(i)))) fail(400, 'That list of products looks wrong.');
  await db().begin(async sql => { for (let i = 0; i < ids.length; i++) await sql`update products set sort = ${i} where id = ${ids[i]}`; });
  return listProducts();
}

export async function deleteProduct(id) {
  const p = await getProduct(id);
  if (p.hasOrders) fail(409, 'This product has been ordered, so it stays for the records. Hide it instead.');
  await db()`delete from products where id = ${id}`;
}

// ---------- the photo (one per product) ----------
// body: { mime, full, thumb } with the pictures as base64, both already shrunk in the browser.
const MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_MAX = 2.5 * 1024 * 1024, THUMB_MAX = 300 * 1024;
export function decodeImage(b64, max, what) {
  const bytes = Buffer.from(String(b64 || ''), 'base64');
  if (!bytes.length) fail(400, `The ${what} is missing.`);
  if (bytes.length > max) fail(413, `The ${what} is too large (${Math.round(max / 1024)} KB at most).`);
  const sig = bytes.subarray(0, 12).toString('latin1');
  const isImg = bytes[0] === 0xff && bytes[1] === 0xd8 || sig.startsWith('\x89PNG') || (sig.startsWith('RIFF') && sig.slice(8, 12) === 'WEBP');
  if (!isImg) fail(400, `The ${what} isn't a JPEG, PNG or WebP picture.`);
  return bytes;
}
export async function setPhoto(id, b) {
  await getProduct(id);
  if (!MIMES.includes(b.mime)) fail(400, 'Photos must be JPEG, PNG or WebP.');
  const full = decodeImage(b.full, PHOTO_MAX, 'photo'), thumb = decodeImage(b.thumb, THUMB_MAX, 'small photo');
  await db().begin(async sql => {
    await sql`insert into product_photos (product_id, mime, full_data, thumb_data) values (${id}, ${b.mime}, ${full}, ${thumb})
      on conflict (product_id) do update set mime = excluded.mime, full_data = excluded.full_data, thumb_data = excluded.thumb_data, updated_at = now()`;
    await sql`update products set photo_version = photo_version + 1, updated_at = now() where id = ${id}`;
  });
  return getProduct(id);
}
export async function deletePhoto(id) {
  await getProduct(id);
  await db()`delete from product_photos where product_id = ${id}`;
  await db()`update products set photo_version = 0, updated_at = now() where id = ${id}`;
  return getProduct(id);
}
export async function getPhoto(id, size) {
  if (!UUID.test(String(id))) return null;
  const [r] = size === 'thumb'
    ? await db()`select mime, thumb_data as data from product_photos where product_id = ${id}`
    : await db()`select mime, full_data as data from product_photos where product_id = ${id}`;
  return r || null;
}
