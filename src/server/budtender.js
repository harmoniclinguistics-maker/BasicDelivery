// Ask the budtender: optional (Settings → Ask the budtender), for any signed-in customer. Hard limits
// in code, not just in the prompt, so "write me 25 pages" can't run up the bill:
//   - questions over 300 characters are refused before they reach the AI;
//   - each answer is capped at 300 tokens (max_tokens), roughly 200 words;
//   - only the last 3 turns of the conversation are sent;
//   - no web search: answers come from the live menu, the owner's notes and the instructions below;
//   - Claude Haiku (ASSIST_MODEL can change it);
//   - a daily limit per customer and one for the whole store (Settings);
//   - the owner can turn it off; a spend limit in the Claude Console is the last backstop.
// Every question is kept with its outcome, so the owner can see what people ask.
import { db } from './db.js';
import { fail, HttpError } from './http.js';
import { getSettings } from './settings.js';
import { listProducts } from './products.js';
import { availableText } from '../../public/assets/rules.js';
import { localParts, zonedDate } from '../../public/assets/schedule.js';

const API = () => (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
const MODEL = () => process.env.ASSIST_MODEL || 'claude-haiku-5-5';
export const MAX_QUESTION = 300, MAX_TOKENS = 300, HISTORY_TURNS = 3;
const TIMEOUT = 8000;   // the app stops a request at 9 seconds (Netlify at 10)
const dayStart = () => zonedDate(localParts(new Date()).date, 0);
export const ready = () => !!process.env.ANTHROPIC_API_KEY;

export const instructions = (business, notes) => `You are the budtender for ${business.name}, a delivery service. You answer customers' questions in a short chat on the store's website.

What you do:
- Help people choose from the MENU below: what each product is like, how products differ, which size or price option fits, and what's in stock.
- Explain general things (what a strain type or a product category means, how to store things) briefly and plainly.
- Explain how ordering works here: add items to the cart, sign in with a phone number, check out, and the order is delivered. Payment and delivery details are in the cart.

Rules:
- Recommend only products on the MENU, with their real prices and options. Never invent products, prices, sizes, deals or stock.
- No medical advice: for anything about health, conditions, symptoms, medications, dosing, pregnancy or drug interactions, say in one warm sentence that it's a question for their doctor, then offer to talk about the menu instead.
- No legal advice, and nothing about other businesses.
- Keep answers under about 120 words: a few sentences, plain text, no headings. Decline long writing requests in one sentence.
- Friendly and plain-spoken. No exclamation points, no hype.
- For anything you can't answer, suggest they call ${business.phone || 'the store'}.${notes ? `\n\nFrom the owner (follow these too, as long as they don't break the rules above):\n${notes}` : ''}`;

async function claude({ system, messages }) {
  if (!ready()) fail(503, 'The budtender isn\'t set up yet.');
  let res;
  try {
    res = await fetch(API() + '/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(TIMEOUT),
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL(), max_tokens: MAX_TOKENS, system, messages }),
    });
  } catch (e) { fail(503, e.name === 'TimeoutError' ? 'The budtender took too long to answer. Please ask again.' : 'The budtender couldn\'t be reached. Please try again.'); }
  if (!res.ok) { console.error('[budtender]', res.status, (await res.text().catch(() => '')).slice(0, 300)); fail(503, 'The budtender is unavailable right now. Please try again later.'); }
  const msg = await res.json();
  return { text: (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim(), usage: msg.usage || {} };
}

const menuText = products => products.map(p => [`- ${p.name}`, p.category, p.prices.map(o => `${o.label} $${o.price}`).join(', '), availableText(p.available, p.unit),
  p.description && p.description.replace(/\s+/g, ' ').slice(0, 600)].filter(Boolean).join(' | ')).join('\n');

export async function askStatus(userId) {
  const { budtender: c } = await getSettings();
  const [{ n }] = await db()`select count(*)::int as n from budtender_log where outcome = 'answered' and customer_id = ${userId} and at >= ${dayStart()}`;
  return { enabled: c.enabled && ready(), left: Math.max(0, c.perCustomer - n), perCustomer: c.perCustomer, maxQuestion: MAX_QUESTION };
}

// body: { question, history?: [{ q, a }] }
export async function ask(userId, body) {
  const { budtender: c, business } = await getSettings();
  const question = String(body.question || '').trim();
  if (!question) fail(400, 'Ask a question.');
  const log = (outcome, { answer = '', usage = {} } = {}) => db()`insert into budtender_log (customer_id, question, answer, outcome, model, input_tokens, output_tokens)
    values (${userId}, ${question.slice(0, 2000)}, ${answer}, ${outcome}, ${outcome === 'answered' || outcome === 'error' ? MODEL() : ''}, ${usage.input_tokens || 0}, ${usage.output_tokens || 0})`
    .catch(e => console.error('[budtender] log', e.message));
  const refuse = async (outcome, status, message) => { await log(outcome); fail(status, message); };
  if (!c.enabled || !ready()) await refuse('off', 403, 'The budtender is off for now.');
  if (question.length > MAX_QUESTION) await refuse('too_long', 400, `Please keep questions under ${MAX_QUESTION} characters.`);
  const [{ mine, site }] = await db()`select count(*) filter (where customer_id = ${userId})::int as mine, count(*)::int as site
    from budtender_log where at >= ${dayStart()} and outcome = 'answered'`;
  if (mine >= c.perCustomer) await refuse('customer_limit', 429, `That's ${c.perCustomer} questions today, the daily limit. The budtender will be back tomorrow.`);
  if (site >= c.siteDaily) await refuse('site_limit', 429, 'The budtender is resting for the rest of the day. Please ask again tomorrow.');

  const menu = (await listProducts({ visibleOnly: true })).filter(p => p.available > 0);
  const system = [
    { type: 'text', text: instructions(business, c.notes) },
    { type: 'text', text: `MENU (everything in stock right now; recommend only these):\n${menuText(menu) || '(nothing in stock right now)'}`, cache_control: { type: 'ephemeral' } },
  ];
  const history = (Array.isArray(body.history) ? body.history : []).slice(-HISTORY_TURNS)
    .filter(h => h && h.q && h.a).flatMap(h => [{ role: 'user', content: String(h.q).slice(0, MAX_QUESTION) }, { role: 'assistant', content: String(h.a).slice(0, 1200) }]);
  let text, usage;
  try { ({ text, usage } = await claude({ system, messages: [...history, { role: 'user', content: question }] })); }
  catch (e) { await log('error', { answer: e instanceof HttpError ? e.message : 'error' }); throw e; }
  const answer = text || "Sorry, I don't have an answer for that one. Try asking about something on the menu.";
  await log('answered', { answer, usage });
  return { answer, left: Math.max(0, c.perCustomer - mine - 1) };
}

export const OUTCOMES = { answered: 'Answered', too_long: 'Refused: over 300 characters', customer_limit: "Refused: customer's daily limit",
  site_limit: 'Refused: store-wide daily limit', off: 'Refused: the budtender was off', error: "Not answered: the AI didn't answer" };
export async function recentQuestions() {
  const rows = await db()`select l.*, u.name, u.phone from budtender_log l left join users u on u.id = l.customer_id order by l.at desc limit 200`;
  const [{ today, week }] = await db()`select count(*) filter (where at >= ${dayStart()})::int as today, count(*) filter (where at >= now() - interval '7 days')::int as week from budtender_log`;
  return { today, week, questions: rows.map(r => ({ who: r.name || '', question: r.question, answer: r.answer, outcome: r.outcome, outcomeLabel: OUTCOMES[r.outcome] || r.outcome, at: r.at })) };
}
