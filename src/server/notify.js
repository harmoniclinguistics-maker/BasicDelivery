// Messages about orders, by Telegram only (never by text message). They reach:
//   - customers who signed in with Telegram (order confirmed, on the way, delivered, cancelled);
//   - the owner and drivers who signed in with Telegram (new orders, customer cancellations).
// Nothing is sent to anyone else, and nothing here ever fails an order.
import { db } from './db.js';
import { sendTelegram } from './telegram.js';
import { staffPhones } from './roles.js';

async function send(chatId, text, userId) {
  const r = await sendTelegram(chatId, text);
  if (r.blocked && userId) await db()`update users set telegram_chat_id = null where id = ${userId}`.catch(() => {});
  return r.ok;
}

export async function notifyCustomer(customerId, text) {
  try {
    const [u] = await db()`select id, telegram_chat_id from users where id = ${customerId} and telegram_chat_id is not null`;
    return u ? await send(u.telegram_chat_id, text, u.id) : false;
  } catch (e) { console.error('[notify] customer', e.message); return false; }
}

export async function notifyStaff(text, { except = null } = {}) {
  try {
    const phones = staffPhones();
    if (!phones.length) return 0;
    const rows = await db()`select id, telegram_chat_id from users where phone in ${db()(phones)} and telegram_chat_id is not null`;
    let n = 0;
    for (const u of rows) if (u.id !== except && await send(u.telegram_chat_id, text, u.id)) n++;
    return n;
  } catch (e) { console.error('[notify] staff', e.message); return 0; }
}
