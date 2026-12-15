// The cart's rules, shared by the cart page and the server (which checks everything again when an
// order is placed). Pure functions, no database.
//
// A product has a stock unit (g, oz, each…) and price options. Each option uses some stock:
//   { label: '1/8 oz', price: 35, uses: 3.5 }   (stock counted in grams)
// A cart line is { id: productId, label, qty }.

export const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
export const round3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
export const money = n => { const v = round2(n); return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 }); };

// 3.5 → "3.5", 2 → "2", 0.125 → "0.125"
export const amount = n => String(round3(n));
// "3.5 oz available", "12 available" (unit each), "Sold out"
export function availableText(n, unit) {
  if (!(Number(n) > 0)) return 'Sold out';
  return !unit || unit === 'each' ? `${amount(n)} available` : `${amount(n)} ${unit} available`;
}
// "$35" for one price, "From $35" for more than one.
export function priceFrom(prices) {
  const p = (prices || []).map(x => Number(x.price)).filter(Number.isFinite);
  if (!p.length) return '';
  const lo = Math.min(...p);
  return p.length > 1 && Math.max(...p) !== lo ? `From ${money(lo)}` : money(lo);
}

// Checks and totals a cart against the current products. products: [{ id, name, unit, available, prices, visible }]
// delivery: { minimum, fee }. Never trusts the cart's prices: they come from the products.
// Returns { lines, subtotal, fee, total, short, problems, count }. short: how much more to reach the minimum.
export function priceCart(cart, products, delivery = {}) {
  const byId = new Map((products || []).map(p => [p.id, p]));
  const used = new Map(), lines = [], problems = [];
  for (const c of cart || []) {
    const qty = Number(c.qty);
    if (!Number.isInteger(qty) || qty < 1) continue;
    const p = byId.get(c.id);
    const opt = p && (p.prices || []).find(o => o.label === c.label);
    if (!p || p.visible === false || !opt) { problems.push({ id: c.id, label: c.label, kind: 'gone', text: `${p ? p.name + ' (' + c.label + ')' : 'Something in your cart'} is no longer on the menu.` }); continue; }
    used.set(p.id, round3((used.get(p.id) || 0) + Number(opt.uses) * qty));
    lines.push({ id: p.id, name: p.name, label: opt.label, qty, price: round2(opt.price), uses: Number(opt.uses), unit: p.unit, lineTotal: round2(opt.price * qty) });
  }
  for (const [id, need] of used) {
    const p = byId.get(id);
    if (need > Number(p.available) + 1e-9) {
      problems.push({ id, kind: 'stock', text: Number(p.available) > 0
        ? `Only ${amount(p.available)}${p.unit && p.unit !== 'each' ? ' ' + p.unit : ''} of ${p.name} left, and your cart needs ${amount(need)}${p.unit && p.unit !== 'each' ? ' ' + p.unit : ''}. Please change your cart.`
        : `${p.name} just sold out. Please take it out of your cart.` });
    }
  }
  const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
  const fee = lines.length ? round2(delivery.fee || 0) : 0;
  const minimum = round2(delivery.minimum || 0);
  return { lines, subtotal, fee, total: round2(subtotal + fee), short: lines.length && subtotal < minimum ? round2(minimum - subtotal) : 0,
    problems, count: lines.reduce((s, l) => s + l.qty, 0) };
}

// How much of a product the cart already uses (for "can I add one more?").
export function usedInCart(cart, product) {
  return round3((cart || []).filter(c => c.id === product.id).reduce((s, c) => {
    const o = (product.prices || []).find(x => x.label === c.label);
    return s + (o ? Number(o.uses) * c.qty : 0);
  }, 0));
}
