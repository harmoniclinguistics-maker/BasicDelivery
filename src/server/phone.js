// Phone numbers. Everything is stored in E.164 form (+12075550123). A 10-digit number (or 11 digits
// starting with 1) is a US or Canada number; anything else needs its country code with a +.
export function normalizePhone(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const plus = raw.startsWith('+') || raw.startsWith('00');
  let d = raw.replace(/\D/g, '');
  if (raw.startsWith('00')) d = d.slice(2);
  if (!plus) {
    if (d.length === 10) d = '1' + d;
    else if (!(d.length === 11 && d[0] === '1')) return null;
  }
  if (d.length < 8 || d.length > 15 || d[0] === '0') return null;
  if (d[0] === '1') {
    // North American numbers: 1 + area code (2–9) + exchange (2–9) + 4 digits.
    if (d.length !== 11 || !/^1[2-9]\d{2}[2-9]\d{6}$/.test(d)) return null;
  }
  return '+' + d;
}

// "(207) 555-0123" for US and Canada numbers, the E.164 form for the rest.
export function prettyPhone(e164) {
  const m = String(e164 || '').match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(e164 || '');
}
// "(•••) •••-0123", for messages that shouldn't show the whole number.
export const lastFour = e164 => String(e164 || '').slice(-4);
