// Unit tests (no database): npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, prettyPhone } from '../src/server/phone.js';
import { priceCart, availableText, priceFrom, usedInCart, money } from '../public/assets/rules.js';
import { DEFAULT_SCHEDULE, bookableWindows, zonedDate, localParts, cleanSchedule, dayWindows } from '../public/assets/schedule.js';

test('phone numbers are stored one way, whatever is typed', () => {
  for (const t of ['(207) 555-0123', '207-555-0123', '2075550123', '1 207 555 0123', '+1 (207) 555-0123', ' 207.555.0123 '])
    assert.equal(normalizePhone(t), '+12075550123', t);
  assert.equal(normalizePhone('+44 7700 900123'), '+447700900123');
  assert.equal(normalizePhone('0044 7700 900123'), '+447700900123');
  for (const bad of ['', '555-0123', '123', '(107) 555-0123', '(207) 155-0123', '+1 207 555 01234', 'abc', '+0 123 456 789'])
    assert.equal(normalizePhone(bad), null, bad);
  assert.equal(prettyPhone('+12075550123'), '(207) 555-0123');
  assert.equal(prettyPhone('+447700900123'), '+447700900123');
});

const P = [
  { id: 'a', name: 'Blue Dream', unit: 'g', available: 14, visible: true, prices: [{ label: '1/8 oz', price: 35, uses: 3.5 }, { label: '1/4 oz', price: 60, uses: 7 }] },
  { id: 'b', name: 'Pre-roll', unit: 'each', available: 3, visible: true, prices: [{ label: 'Single', price: 10, uses: 1 }] },
];

test('the cart totals from the products, not from the cart', () => {
  const r = priceCart([{ id: 'a', label: '1/8 oz', qty: 2, price: 1 }, { id: 'b', label: 'Single', qty: 1 }], P, { fee: 5, minimum: 30 });
  assert.equal(r.subtotal, 80); assert.equal(r.fee, 5); assert.equal(r.total, 85); assert.equal(r.short, 0); assert.equal(r.count, 3);
  assert.deepEqual(r.problems, []);
});

test('stock is counted across every option of a product', () => {
  // 2 × 3.5 g + 1 × 7 g = 14 g: exactly what's there
  assert.deepEqual(priceCart([{ id: 'a', label: '1/8 oz', qty: 2 }, { id: 'a', label: '1/4 oz', qty: 1 }], P).problems, []);
  const over = priceCart([{ id: 'a', label: '1/8 oz', qty: 3 }, { id: 'a', label: '1/4 oz', qty: 1 }], P);
  assert.equal(over.problems[0].kind, 'stock');
  assert.match(over.problems[0].text, /Only 14 g of Blue Dream left/);
  assert.equal(usedInCart([{ id: 'a', label: '1/8 oz', qty: 2 }, { id: 'a', label: '1/4 oz', qty: 1 }], P[0]), 14);
});

test('the minimum, gone products and options', () => {
  const r = priceCart([{ id: 'b', label: 'Single', qty: 1 }], P, { minimum: 30, fee: 5 });
  assert.equal(r.short, 20);
  assert.equal(priceCart([{ id: 'zz', label: 'x', qty: 1 }], P).problems[0].kind, 'gone');
  assert.equal(priceCart([{ id: 'a', label: '1 oz', qty: 1 }], P).problems[0].kind, 'gone');
  assert.equal(priceCart([], P, { fee: 5 }).fee, 0);   // no fee on an empty cart
});

test('how amounts and prices read', () => {
  assert.equal(availableText(84, 'g'), '84 g available');
  assert.equal(availableText(3, 'each'), '3 available');
  assert.equal(availableText(0, 'g'), 'Sold out');
  assert.equal(priceFrom(P[0].prices), 'From $35');
  assert.equal(priceFrom(P[1].prices), '$10');
  assert.equal(money(12.5), '$12.50');
  assert.equal(money(120), '$120');
});

test('delivery windows (the shared rules from Pure Nectar Delivery)', () => {
  const S = cleanSchedule(DEFAULT_SCHEDULE);
  const at = (date, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return zonedDate(date, h * 60 + m); };
  const lp = localParts(zonedDate('2026-07-04', 600));
  assert.equal(lp.date, '2026-07-04'); assert.equal(lp.minutes, 600);
  assert.deepEqual(dayWindows(S, '2026-11-30').map(w => [w.start, w.end]), [[600, 720], [720, 840], [840, 960], [960, 1080]]);
  const r = bookableWindows(S, { now: at('2026-11-30', '10:30') });
  assert.equal(r.sameDay, true);
  const full = bookableWindows(S, { now: at('2026-11-30', '10:30'), booked: { '2026-11-30 600': 4 } });
  assert.equal(full.days[0].windows[0].full, true);
  const late = bookableWindows(S, { now: at('2026-11-30', '17:30') });
  assert.equal(late.sameDay, false);
  assert.match(late.message, /Same-day ordering has closed/);
});
