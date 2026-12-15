// /api/health: a plain-language check of the setup, for when something says "Something went wrong".
// Shows no secrets: only what's set up and what isn't.
import { db } from './db.js';
import { ownerPhones } from './roles.js';
import { smsReady } from './sms.js';
import { tgReady, botUsername } from './telegram.js';

export function dbHost(url = process.env.DATABASE_URL || '') {
  const after = String(url).trim().replace(/^["']|["']$/g, '').split('@').pop() || '';
  return after.split(/[:/?]/)[0].toLowerCase();
}

// What a database error most likely means, in words the owner can act on (from Pure Nectar Delivery).
export function dbHint(e, url = process.env.DATABASE_URL || '') {
  const m = String(e && (e.message || e)), c = e && e.code;
  if (/DATABASE_URL is not set/.test(m)) return 'DATABASE_URL isn\'t set in Netlify (Site configuration → Environment variables). Add it, then redeploy.';
  if (c === 'ERR_INVALID_URL' || /Invalid URL|URI malformed/.test(m)) return 'DATABASE_URL isn\'t a valid address. Usually the database password has a symbol like # / ? or % in it. In Supabase, reset the database password to one with only letters and numbers, put it in DATABASE_URL, and redeploy.';
  if (c === '28P01' || /password authentication failed/i.test(m)) return 'The database password in DATABASE_URL is wrong. Copy the connection string from Supabase again and put your database password where it says [YOUR-PASSWORD] (no square brackets).';
  if (/Tenant or user not found/i.test(m)) return 'The user name in DATABASE_URL doesn\'t match the project. Copy the Transaction pooler string from Supabase again (the user looks like postgres.abcdefgh).';
  if (c === 'ENOTFOUND' || c === 'ENETUNREACH' || c === 'EHOSTUNREACH' || c === 'EAI_AGAIN' || /getaddrinfo|ENETUNREACH/.test(m)) {
    const host = dbHost(url);
    if (/^db\..+\.supabase\.co$/.test(host)) return 'DATABASE_URL points to db.….supabase.co, which only works over IPv6 (Netlify can\'t use it). In Supabase → Connect → Transaction pooler, pick the Shared pooler: its address ends in pooler.supabase.com. Put that in DATABASE_URL and redeploy.';
    return `Netlify can't reach the database address in DATABASE_URL${host ? ` (${host.split('.')[0]}…)` : ''}. In Supabase → Connect, copy the Transaction pooler string (Shared pooler, port 6543).`;
  }
  if (c === 'ECONNREFUSED' || c === 'ETIMEDOUT' || /timeout/i.test(m)) return 'The database didn\'t answer. Check that the Supabase project isn\'t paused, and that DATABASE_URL is the Transaction pooler string (port 6543).';
  if (c === '42703' || /column .* does not exist/.test(m)) return 'The database is missing a newer column. Run all of db/schema.sql again in Supabase → SQL Editor (it only adds what\'s missing).';
  if (c === '42P01' || /relation .* does not exist/.test(m)) return 'The database tables aren\'t there yet. Run all of db/schema.sql in Supabase → SQL Editor.';
  return null;
}

const NEED = ['users', 'sessions', 'codes', 'attempts', 'settings', 'files', 'products', 'product_photos', 'stock_log', 'orders', 'order_items', 'budtender_log', 'app_secrets'];

export async function health() {
  const out = {
    database: 'ok', tables: 'ok',
    ownerPhones: ownerPhones().length ? 'set' : 'missing: add OWNER_PHONES in Netlify (your mobile number), then redeploy',
    appUrl: process.env.APP_URL || 'not set: links use the address the site was opened at (add APP_URL once the domain is final)',
    textMessages: smsReady() ? 'Twilio is set up' : 'not set up (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM)',
    telegram: tgReady() ? 'checking…' : 'not set up (TELEGRAM_BOT_TOKEN)',
    budtender: process.env.ANTHROPIC_API_KEY ? 'the AI key is set' : 'not set up (ANTHROPIC_API_KEY)',
  };
  if (!smsReady() && !tgReady()) out.signIn = 'setup mode: sign-in codes are printed in Netlify → Logs → Functions → api, not sent. Set up Telegram or text messages before opening the store.';
  if (tgReady()) { const u = await botUsername().catch(() => null); out.telegram = u ? `the bot is @${u}` : 'TELEGRAM_BOT_TOKEN was refused by Telegram: copy it from @BotFather again'; }
  try { await db()`select 1`; }
  catch (e) { out.database = 'error'; out.tables = 'unknown'; console.error('[health]', e); out.hint = dbHint(e) || `The database connection failed (${String(e.code || 'unknown error')}). The full message is in Netlify → Logs → Functions → api.`; return out; }
  const have = (await db()`select table_name from information_schema.tables where table_schema = 'public'`).map(r => r.table_name);
  const missing = NEED.filter(t => !have.includes(t));
  if (missing.length) { out.tables = 'missing: ' + missing.join(', '); out.hint = 'Run all of db/schema.sql in Supabase → SQL Editor.'; }
  out.ok = out.database === 'ok' && out.tables === 'ok' && out.ownerPhones === 'set';
  return out;
}
