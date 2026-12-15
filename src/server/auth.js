// Signing in: a mobile number and a 6-digit code, sent by text message or Telegram. There are no
// passwords. The same steps sign up a new customer and sign in an existing one (and the owner and
// drivers). Sessions last 90 days and are renewed on every visit, so a code is rarely needed twice.
//
// Text message: the code is texted to the number (src/server/sms.js).
// Telegram: if the number has used Telegram here before, the code goes straight to that chat.
//   Otherwise the site shows a link to the bot; the person taps Start, then "Share my phone number".
//   Telegram vouches for the number, and only if it's the number they typed does the bot send the code.
// Setup mode: with neither set up, the code is printed in the function log (Netlify → Logs → Functions
//   → api), so the owner can sign in before anything else is ready.
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { fail, parseCookies, cookie, isHttps, UUID } from './http.js';
import { normalizePhone, lastFour } from './phone.js';
import { smsReady, smsAllowed, sendSms } from './sms.js';
import { tgReady, botUsername, ensureWebhook, sendTelegram, shareNumberKeyboard, removeKeyboard } from './telegram.js';

export const SESSION_COOKIE = 'bd_session';
const SESSION_DAYS = 90, RENEW_BELOW_DAYS = 80;
const CODE_MINUTES = 10, LINK_MINUTES = 15, MAX_WRONG = 5;

const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
const sha256 = s => createHash('sha256').update(s).digest('hex');
const codeHash = (id, code) => sha256(`${id}:${code}`);
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

// ---------- sessions ----------
export async function createSession(userId, req) {
  const token = randomToken();
  await db()`insert into sessions (token_hash, user_id, expires_at) values (${sha256(token)}, ${userId}, now() + ${SESSION_DAYS + ' days'}::interval)`;
  return cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure: isHttps(req) });
}
// Pushes the session's end back to 90 days from now. Returns a set-cookie value or null.
export async function renewSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const [s] = await db()`update sessions set expires_at = now() + ${SESSION_DAYS + ' days'}::interval
    where token_hash = ${sha256(token)} and expires_at > now() and expires_at < now() + ${RENEW_BELOW_DAYS + ' days'}::interval returning 1`;
  return s ? cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure: isHttps(req) }) : null;
}
export const clearSessionCookie = req => cookie(SESSION_COOKIE, '', { maxAge: 0, secure: isHttps(req) });
export async function endSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) await db()`delete from sessions where token_hash = ${sha256(token)}`;
}
export async function sessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const [u] = await db()`select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = ${sha256(token)} and s.expires_at > now()`;
  return u || null;
}

// ---------- rate limits ----------
async function count(kind, key, interval) {
  const [{ n }] = await db()`select count(*)::int as n from attempts where kind = ${kind} and key = ${key} and at > now() - ${interval}::interval`;
  return n;
}
const record = (kind, keys) => db()`insert into attempts ${db()(keys.map(key => ({ kind, key })))}`;
async function checkCodeLimits(phone, ip) {
  if (await count('code', 'phone:' + phone, '1 hour') >= 5 || await count('code', 'phone:' + phone, '1 day') >= 10)
    fail(429, 'That number has had several codes already. Wait an hour and try again.');
  if (ip && await count('code', 'ip:' + ip, '1 hour') >= 20) fail(429, 'Too many codes were asked for from this network. Wait an hour and try again.');
  const perHour = Number(process.env.CODES_PER_HOUR) || 300;
  if (await count('code', 'site', '1 hour') >= perHour) fail(429, 'Sign-in is very busy right now. Please try again in a few minutes.');
}

// ---------- which ways a code can be sent ----------
export function methods() {
  const sms = smsReady(), telegram = tgReady();
  return { sms, telegram, setup: !sms && !telegram };
}

// Step 1: send a code. Returns { id, channel, to, direct } or, for a first Telegram sign-in, { id, link }.
export async function startCode(req, body, { ip = '', business = 'us', origin }) {
  const phone = normalizePhone(body.phone);
  if (!phone) fail(400, 'Enter a mobile number, like (207) 555-0123. Numbers outside the US and Canada start with + and the country code.');
  const m = methods();
  const channel = m.setup ? 'log' : String(body.channel || '');
  if (channel === 'sms' && !m.sms) fail(400, 'Codes by text message aren\'t set up. Use Telegram.');
  if (channel === 'telegram' && !m.telegram) fail(400, 'Codes by Telegram aren\'t set up. Use a text message.');
  if (!['sms', 'telegram', 'log'].includes(channel)) fail(400, 'Choose how to get your code.');
  if (channel === 'sms' && !smsAllowed(phone)) fail(400, 'Text messages only go to US and Canada numbers. Use Telegram instead.');
  await checkCodeLimits(phone, ip);
  const keys = ['phone:' + phone, ...(ip ? ['ip:' + ip] : []), 'site'];
  const id = (await db()`select gen_random_uuid() as id`)[0].id;

  if (channel === 'telegram') {
    const hook = await ensureWebhook(origin);
    if (!hook.ok) console.error('[telegram] webhook', hook.reason);
    // Used Telegram here before: straight to that chat.
    const [u] = await db()`select telegram_chat_id from users where phone = ${phone} and telegram_chat_id is not null`;
    if (u) {
      const code = newCode();
      const sent = await sendTelegram(u.telegram_chat_id, `${code} is your ${business} sign-in code. It works for ${CODE_MINUTES} minutes.`);
      if (sent.ok) {
        await db()`insert into codes (id, phone, channel, code_hash, tg_chat_id, ip, expires_at, sent_at)
          values (${id}, ${phone}, 'telegram', ${codeHash(id, code)}, ${u.telegram_chat_id}, ${ip}, now() + ${CODE_MINUTES + ' minutes'}::interval, now())`;
        await record('code', keys);
        return { id, channel, to: lastFour(phone), direct: true };
      }
      if (sent.blocked) await db()`update users set telegram_chat_id = null where phone = ${phone}`;
    }
    const username = await botUsername();
    if (!username) fail(502, 'Telegram isn\'t answering right now. Try again in a minute, or use a text message.');
    const start = randomToken(18);
    await db()`insert into codes (id, phone, channel, tg_token, ip, expires_at)
      values (${id}, ${phone}, 'telegram', ${start}, ${ip}, now() + ${LINK_MINUTES + ' minutes'}::interval)`;
    await record('code', keys);
    return { id, channel, to: lastFour(phone), link: `https://t.me/${username}?start=${start}` };
  }

  const code = newCode();
  if (channel === 'sms') {
    const sent = await sendSms(phone, `${code} is your ${business} sign-in code. It works for ${CODE_MINUTES} minutes.`);
    if (!sent.ok) fail(502, `The code couldn't be texted: ${sent.reason} Try again, or use Telegram.`);
  } else {
    console.log(`[code] setup mode, no text or Telegram yet: the code for ${phone} is ${code}`);
  }
  await db()`insert into codes (id, phone, channel, code_hash, ip, expires_at, sent_at)
    values (${id}, ${phone}, ${channel}, ${codeHash(id, code)}, ${ip}, now() + ${CODE_MINUTES + ' minutes'}::interval, now())`;
  await record('code', keys);
  return { id, channel, to: lastFour(phone) };
}

// Step 2: check the code. Finds or makes the account. Returns { user, isNew }.
export async function verifyCode(body, { ip = '' } = {}) {
  const id = String(body.id || ''), code = String(body.code || '').replace(/\D/g, '');
  if (!UUID.test(id)) fail(400, 'Ask for a code first.');
  if (code.length !== 6) fail(400, 'Enter the 6-digit code.');
  if (ip && await count('wrong', 'ip:' + ip, '1 hour') >= 30) fail(429, 'Too many wrong codes from this network. Wait an hour and try again.');
  const [row] = await db()`select * from codes where id = ${id}`;
  if (!row || row.used_at || new Date(row.expires_at) < new Date()) fail(400, 'That code has expired. Ask for a new one.');
  if (!row.code_hash) fail(400, 'Open Telegram and share your number with the bot first. It sends the code right after.');
  if (row.attempts >= MAX_WRONG) fail(400, 'Too many wrong tries. Ask for a new code.');
  if (await count('wrong', 'phone:' + row.phone, '1 hour') >= 15) fail(429, 'Too many wrong codes for this number. Wait an hour and try again.');
  const a = Buffer.from(codeHash(id, code)), b = Buffer.from(row.code_hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    await db()`update codes set attempts = attempts + 1 where id = ${id}`;
    await record('wrong', ['phone:' + row.phone, ...(ip ? ['ip:' + ip] : [])]);
    const left = MAX_WRONG - row.attempts - 1;
    fail(400, left > 0 ? `That code isn't right. Check it and try again (${left} ${left === 1 ? 'try' : 'tries'} left).` : 'That code isn\'t right. Ask for a new one.');
  }
  const [used] = await db()`update codes set used_at = now() where id = ${id} and used_at is null returning id`;
  if (!used) fail(400, 'That code was already used. Ask for a new one.');
  const user = await db().begin(async sql => {
    const [u] = await sql`insert into users (phone, last_login_at) values (${row.phone}, now())
      on conflict (phone) do update set last_login_at = now() returning *, (xmax = 0) as is_new`;
    if (row.channel === 'telegram' && row.tg_chat_id) {
      // One Telegram chat belongs to one number here.
      await sql`update users set telegram_chat_id = null where telegram_chat_id = ${row.tg_chat_id} and id <> ${u.id}`;
      await sql`update users set telegram_chat_id = ${row.tg_chat_id} where id = ${u.id}`;
      u.telegram_chat_id = row.tg_chat_id;
    }
    return u;
  });
  const isNew = user.is_new; delete user.is_new;
  return { user, isNew };
}

// ---------- the Telegram bot's side of signing in ----------
// update: what Telegram posts to /api/telegram/webhook. Always answered quickly with 200.
export async function telegramUpdate(update, { business = 'us' } = {}) {
  const msg = update && update.message;
  if (!msg || !msg.chat || msg.chat.type !== 'private') return;
  const chatId = msg.chat.id, reply = (text, markup = removeKeyboard) => sendTelegram(chatId, text, { reply_markup: markup });
  const text = String(msg.text || '');
  const help = `This bot sends sign-in codes and order updates for ${business}. To sign in, start from the sign-in screen on the website and choose Telegram.`;

  if (/^\/start\b/.test(text)) {
    const start = text.split(/\s+/)[1] || '';
    if (!start) return reply(help);
    const [row] = await db()`select id from codes where tg_token = ${start.slice(0, 64)} and used_at is null and expires_at > now()`;
    if (!row) return reply(`That sign-in link has expired. Go back to ${business} and ask for a new code.`);
    await db()`update codes set tg_chat_id = ${chatId} where id = ${row.id}`;
    return reply(`To sign in to ${business}, tap "Share my phone number" below.`, shareNumberKeyboard);
  }

  if (msg.contact) {
    const [row] = await db()`select * from codes where tg_chat_id = ${chatId} and channel = 'telegram' and tg_token is not null
      and used_at is null and expires_at > now() order by created_at desc limit 1`;
    if (!row) return reply(`Start from the sign-in screen on the ${business} website, then tap the Telegram link it shows.`);
    if (!msg.from || msg.contact.user_id !== msg.from.id) return reply('Please share your own number, with the button below.', shareNumberKeyboard);
    const shared = normalizePhone('+' + String(msg.contact.phone_number || '').replace(/\D/g, ''));
    if (shared !== row.phone) {
      return reply(`This Telegram account's number ends in ${lastFour(shared)}, but the number typed on the website ends in ${lastFour(row.phone)}. Go back, check the number, and ask for a new code.`);
    }
    const code = newCode();
    await db()`update codes set code_hash = ${codeHash(row.id, code)}, sent_at = now(), expires_at = now() + ${CODE_MINUTES + ' minutes'}::interval where id = ${row.id}`;
    return reply(`${code} is your ${business} sign-in code. It works for ${CODE_MINUTES} minutes. Go back to the website and type it in.`);
  }

  return reply(help);
}

// ---------- daily tidy-up ----------
export async function tidyAuthTables() {
  const a = await db()`delete from attempts where at < now() - interval '2 days'`;
  const s = await db()`delete from sessions where expires_at < now()`;
  const c = await db()`delete from codes where expires_at < now() - interval '1 day'`;
  return { attempts: a.count, sessions: s.count, codes: c.count };
}
