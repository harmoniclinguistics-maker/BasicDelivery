import postgres from 'postgres';

let sql, lastUse = 0;
// One small connection pool per server instance. With Supabase, use the "Transaction pooler"
// connection string (port 6543); prepared statements are off because that pooler doesn't support them.
//
// Netlify pauses the server between visits, and a connection left open across a pause can go dead
// (or the driver's 20-second idle timer fires just as the next request picks it up). So after 10
// seconds idle every request starts with fresh connections, opening one gives up after 5 seconds,
// and resetDb() runs after a request fails on its connection or runs too long. (Learned in the
// Pure Nectar Delivery test drive, Nov 30, 2026.)
export function resetDb() {
  if (!sql) return;
  const old = sql; sql = null;
  old.end({ timeout: 5 }).catch(() => {});
}
export function freshAfterIdle(ms = 10_000) {
  const now = Date.now();
  if (sql && lastUse && now - lastUse > ms) resetDb();
  lastUse = now;
}
const CONN_CODES = new Set(['CONNECT_TIMEOUT', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECTION_DESTROYED', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN']);
export const isConnectionError = e => !!e && (CONN_CODES.has(e.code) || CONN_CODES.has(e.errno));

export function db() {
  if (!sql) {
    // Forgive stray spaces or quotes around the value pasted into Netlify.
    const url = (process.env.DATABASE_URL || '').trim().replace(/^["']|["']$/g, '');
    if (!url) throw new Error('DATABASE_URL is not set');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url) || url.includes('host=/') || /^postgres(ql)?:\/\/[^@]*\/\w+$/.test(url);
    sql = postgres(url, {
      prepare: false,
      max: 3,
      idle_timeout: 20,
      connect_timeout: 5,
      ssl: local || process.env.DATABASE_SSL === 'false' ? false : 'require',
      transform: { undefined: null },
      onnotice: () => {},
      types: {
        bigint: { to: 20, from: [20], serialize: x => String(x), parse: x => Number(x) },
        numeric: { to: 1700, from: [1700], serialize: x => String(x), parse: x => Number(x) },
        // Plain dates stay 'YYYY-MM-DD' strings: no time zone surprises.
        date: { to: 1082, from: [1082], serialize: x => String(x), parse: x => x },
      },
    });
  }
  return sql;
}
