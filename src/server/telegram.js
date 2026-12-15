// Telegram, through a bot of the business's own (free: make one with @BotFather and put its token in
// TELEGRAM_BOT_TOKEN in Netlify). The bot sends sign-in codes, order updates to customers who signed in
// with Telegram, and new orders to the owner and drivers who did.
//
// Telegram sends the bot's messages to this site (a "webhook" at /api/telegram/webhook). The app sets
// that up by itself the first time someone picks Telegram (and from Settings → Sign-in codes), with a
// secret so only Telegram can call it.
import { createHash } from 'node:crypto';
import { db } from './db.js';

const API = () => (process.env.TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/$/, '');
const token = () => process.env.TELEGRAM_BOT_TOKEN || '';
export const tgReady = () => !!token();
export const webhookSecret = () => createHash('sha256').update('bd-webhook:' + token()).digest('hex').slice(0, 48);

export async function tg(method, body = {}) {
  let res;
  try {
    res = await fetch(`${API()}/bot${token()}/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(6000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch (e) {
    console.error('[telegram] not reached', method, e.message);
    return { ok: false, description: 'Telegram didn\'t answer.' };
  }
  const out = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!out.ok) console.error('[telegram]', method, res.status, out.description);
  return out;
}

// The bot's @username, for the t.me link. Kept for the life of the server instance.
let me = null;
export async function botUsername() {
  if (me && me.token === token()) return me.username;
  const r = await tg('getMe');
  if (!r.ok || !r.result || !r.result.username) return null;
  me = { token: token(), username: r.result.username };
  return me.username;
}

// Points the bot at this site. Skipped when it already points here (remembered in app_secrets).
export async function ensureWebhook(origin, { force = false } = {}) {
  if (!tgReady()) return { ok: false, reason: 'TELEGRAM_BOT_TOKEN isn\'t set.' };
  const url = `${origin.replace(/\/$/, '')}/api/telegram/webhook`;
  const mark = createHash('sha256').update(url + '|' + webhookSecret()).digest('hex');
  const [row] = await db()`select value from app_secrets where key = 'tg_webhook'`;
  if (!force && row && row.value === mark) return { ok: true, url, already: true };
  const r = await tg('setWebhook', { url, secret_token: webhookSecret(), allowed_updates: ['message'] });
  if (!r.ok) return { ok: false, url, reason: r.description || 'Telegram refused the address.' };
  await db()`insert into app_secrets (key, value) values ('tg_webhook', ${mark}) on conflict (key) do update set value = excluded.value`;
  return { ok: true, url };
}

// A message to one chat. blocked: the person blocked the bot (or deleted the chat), so stop using it.
export async function sendTelegram(chatId, text, extra = {}) {
  if (!tgReady() || !chatId) return { ok: false };
  const r = await tg('sendMessage', { chat_id: chatId, text, ...extra });
  return { ok: !!r.ok, blocked: !r.ok && (r.error_code === 403 || /blocked|deactivated|chat not found/i.test(r.description || '')) };
}

export const shareNumberKeyboard = { keyboard: [[{ text: 'Share my phone number', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
export const removeKeyboard = { remove_keyboard: true };
