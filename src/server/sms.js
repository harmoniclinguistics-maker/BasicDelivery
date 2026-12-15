// Text messages, through Twilio's Messages API. Used for sign-in codes only (order updates go by
// Telegram, never by text). Set in Netlify:
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM (the sending number, +1…, or a Messaging
//   Service SID starting with MG).
// Codes are only texted to US and Canada numbers (+1) unless SMS_ANY_COUNTRY=true, which keeps
// "SMS pumping" (bots requesting codes to expensive foreign numbers) off the bill.
const API = () => (process.env.TWILIO_API_URL || 'https://api.twilio.com').replace(/\/$/, '');

export const smsReady = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
export const smsAllowed = phone => process.env.SMS_ANY_COUNTRY === 'true' || /^\+1\d{10}$/.test(phone);

export async function sendSms(to, body) {
  const sid = process.env.TWILIO_ACCOUNT_SID, from = process.env.TWILIO_FROM;
  const form = new URLSearchParams({ To: to, Body: body, ...(from.startsWith('MG') ? { MessagingServiceSid: from } : { From: from }) });
  let res;
  try {
    res = await fetch(`${API()}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST', signal: AbortSignal.timeout(6000),
      headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    });
  } catch (e) {
    console.error('[sms] not reached', e.message);
    return { ok: false, reason: 'The text message service didn\'t answer.' };
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    console.error('[sms] refused', res.status, t.slice(0, 400));
    let msg = ''; try { msg = JSON.parse(t).message || ''; } catch { /* not JSON */ }
    return { ok: false, reason: msg || `The text message service refused it (${res.status}).` };
  }
  return { ok: true };
}
