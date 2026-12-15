// Small helpers for the API: errors, JSON responses, cookies, input checks.

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
export const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function file(bytes, filename, type) {
  return new Response(bytes, {
    headers: {
      'content-type': type,
      'content-disposition': `attachment; filename="${filename.replace(/[^\w.\- ]/g, '_')}"`,
      'cache-control': 'no-store',
    },
  });
}

export function parseCookies(req) {
  const out = {};
  (req.headers.get('cookie') || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

export function cookie(name, value, { maxAge, secure }) {
  return [
    `${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax',
    maxAge !== undefined ? `Max-Age=${maxAge}` : '', secure ? 'Secure' : '',
  ].filter(Boolean).join('; ');
}

// ---- input checks ----
export function str(v, field, { max = 200, min = 0, required = true } = {}) {
  const s = typeof v === 'string' ? v.trim() : (v === undefined || v === null ? '' : String(v).trim());
  if (required && !s) fail(400, `${field} is required.`);
  if (s.length > max) fail(400, `${field} is too long (${max} characters at most).`);
  if (s && s.length < min) fail(400, `${field} must be at least ${min} characters.`);
  return s;
}
export function num(v, field, { min = 0, max = 1e7, places = 2 } = {}) {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < min || n > max) fail(400, `${field} must be a number from ${min} to ${max.toLocaleString('en-US')}.`);
  const k = 10 ** places;
  return Math.round(n * k) / k;
}
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isHttps = req => new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
// The site's address, for links (APP_URL, or where the request came from).
export const appUrl = req => (process.env.APP_URL || new URL(req.url).origin).replace(/\/$/, '');
