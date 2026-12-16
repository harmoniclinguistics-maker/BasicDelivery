// Settings (one row in the database, edited in the dashboard; no deploy needed):
//   business   the name and phone shown on the store and in messages
//   delivery   ZIP codes delivered to (blank: no check), the order minimum, the delivery fee, how people pay
//   windows    delivery windows on or off; when on, customers pick one at checkout (schedule has the hours)
//   schedule   hours, same-day cutoff, prep time, window length, orders per window, closed dates
//   budtender  Ask the budtender on or off, daily limits, and the owner's notes for it
//   ageGate    the "are you 21 or older?" question on the store: on or off, 18 or 21
//   banner     the banner logo's version and size (the picture itself is in the files table)
import { db } from './db.js';
import { str, num, fail } from './http.js';
import { normalizePhone, prettyPhone } from './phone.js';
import { DEFAULT_SCHEDULE, cleanSchedule } from '../../public/assets/schedule.js';

const DEFAULTS = {
  business: { name: 'Our Store', phone: '' },
  delivery: { zips: [], minimum: 0, fee: 0, payment: 'Cash on delivery' },
  windows: { enabled: false },
  budtender: { enabled: false, perCustomer: 20, siteDaily: 300, notes: '' },
  ageGate: { enabled: true, age: 21 },
  banner: { version: 0, width: null, height: null },
};

// Read by almost every request, so each server instance keeps them for a few seconds.
let cached = null;
const CACHE_MS = 5000;
export async function getSettings() {
  if (cached && Date.now() - cached.at < CACHE_MS) return structuredClone(cached.value);
  let [row] = await db()`select data, updated_at from settings where id = 1`;
  if (!row) {
    await db()`insert into settings (id) values (1) on conflict (id) do nothing`;
    [row] = await db()`select data, updated_at from settings where id = 1`;
  }
  const d = row.data || {};
  const value = {
    ...Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, { ...v, ...(d[k] || {}) }])),
    schedule: cleanSchedule({ ...DEFAULT_SCHEDULE, ...(d.schedule || {}) }),
    updatedAt: row.updated_at,
  };
  cached = { at: Date.now(), value };
  return structuredClone(value);
}
export const forgetSettings = () => { cached = null; };

async function write(next) {
  const data = { ...next }; delete data.updatedAt;
  await db()`update settings set data = ${db().json(data)}, updated_at = now() where id = 1`;
  forgetSettings();
  return getSettings();
}

// Saves any of the sections above (the banner has its own route). A 400 with a plain message when something's wrong.
export async function saveSettings(input) {
  const next = await getSettings();
  if (input.business) {
    const b = input.business;
    const phone = str(b.phone, 'Phone', { max: 30, required: false });
    if (phone && !normalizePhone(phone)) fail(400, 'That phone number doesn\'t look right. Use a 10-digit number, like (207) 555-0123.');
    next.business = { name: str(b.name, 'Business name', { max: 80 }), phone: phone ? prettyPhone(normalizePhone(phone)) : '' };
  }
  if (input.delivery) {
    const d = input.delivery;
    const raw = Array.isArray(d.zips) ? d.zips : String(d.zips || '').split(/[\s,;]+/);
    const zips = [...new Set(raw.map(z => String(z).trim()).filter(Boolean))];
    const bad = zips.find(z => !/^\d{5}$/.test(z));
    if (bad) fail(400, `"${bad.slice(0, 12)}" isn't a 5-digit ZIP code.`);
    if (zips.length > 500) fail(400, 'Up to 500 ZIP codes.');
    next.delivery = {
      zips: zips.sort(),
      minimum: num(d.minimum === '' ? 0 : d.minimum ?? 0, 'Order minimum', { max: 10000 }),
      fee: num(d.fee === '' ? 0 : d.fee ?? 0, 'Delivery fee', { max: 1000 }),
      payment: str(d.payment, 'How customers pay', { max: 80, required: false }) || DEFAULTS.delivery.payment,
    };
  }
  if (input.windows) next.windows = { enabled: input.windows.enabled === true };
  if (input.schedule) {
    try { next.schedule = cleanSchedule(input.schedule); } catch (e) { fail(400, e.message); }
  }
  if (input.budtender) {
    const b = input.budtender, cur = next.budtender;
    const per = Number(b.perCustomer ?? cur.perCustomer), site = Number(b.siteDaily ?? cur.siteDaily);
    if (!Number.isInteger(per) || per < 1 || per > 100) fail(400, 'Questions a day per customer: 1 to 100.');
    if (!Number.isInteger(site) || site < 1 || site > 5000) fail(400, 'Questions a day for the whole store: 1 to 5,000.');
    next.budtender = {
      enabled: b.enabled === undefined ? cur.enabled : b.enabled === true, perCustomer: per, siteDaily: site,
      notes: b.notes === undefined ? cur.notes : str(b.notes, 'Notes for the budtender', { max: 4000, required: false }),
    };
  }
  if (input.ageGate) {
    const age = Number(input.ageGate.age ?? next.ageGate.age);
    if (![18, 21].includes(age)) fail(400, 'The age must be 18 or 21.');
    next.ageGate = { enabled: input.ageGate.enabled === true, age };
  }
  return write(next);
}

export async function setBannerInfo(banner) {
  const next = await getSettings();
  next.banner = banner;
  return write(next);
}
