// Delivery scheduling (public/assets/schedule.js, from Pure Nectar Delivery): business hours, the same-day cutoff, closed dates, delivery windows and
// how many orders fit in each window. Pure functions (no database), shared by the server and the
// checkout and the dashboard's preview, so both always agree.
//
// Times of day are minutes after midnight in local time (America/New_York) (600 = 10:00 AM). Dates are 'YYYY-MM-DD'
// in local time. Weekdays: 0 = Sunday … 6 = Saturday.

export const TZ = 'America/New_York';
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// The starting Settings (placeholders until the owner sets real ones).
export const DEFAULT_SCHEDULE = {
  hours: { 0: null, 1: { open: 600, close: 1080 }, 2: { open: 600, close: 1080 }, 3: { open: 600, close: 1080 },
    4: { open: 600, close: 1080 }, 5: { open: 600, close: 1080 }, 6: { open: 600, close: 1080 } },
  cutoff: { mode: 'beforeClose', minutes: 60, time: 1020 },  // same-day orders stop 1 hour before closing
  prepMinutes: 60,          // a window can be booked today until this long before it ends
  windowMinutes: 120,       // 2-hour windows
  capacity: 4,              // the most orders in one window
  bookAheadDays: 7,         // how far ahead customers can pick a window
  closedDates: [],          // [{ date: '2026-12-25', note: 'Christmas' }]
};

// ---------- local-time helpers ----------
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' });
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export function localParts(d) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(d)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: (+p.hour % 24) * 60 + +p.minute, dow: WD[p.weekday] };
}
// The real moment for a local date + minutes after midnight (handles daylight saving).
export function zonedDate(date, minutes) {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  let t = guess;
  for (let i = 0; i < 2; i++) {
    const lp = localParts(t);
    const [ly, lm, ld] = lp.date.split('-').map(Number);
    const shown = Date.UTC(ly, lm - 1, ld, 0, lp.minutes);
    t += guess - shown;
  }
  return new Date(t);
}
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const dowOf = date => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export function clock(min) {
  const h = Math.floor(min / 60) % 24, m = min % 60, ap = h < 12 ? 'AM' : 'PM', h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, '0')} ${ap}` : `${h12} ${ap}`;
}
// "10–12", "4–6 PM": a short window label. Full form: "10 AM – 12 PM".
export const windowLabel = (s, e) => `${clock(s)} – ${clock(e)}`;
export function dayLabel(date, today) {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
}
export function longDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
}

// ---------- the rules ----------
// Is the business open for deliveries on this date (and does this zone get deliveries that day)?
export function dayStatus(s, date, zone) {
  const closed = (s.closedDates || []).find(c => c.date === date);
  if (closed) return { open: false, reason: closed.note ? `closed (${closed.note})` : 'closed' };
  const dow = dowOf(date), h = s.hours[dow];
  if (!h) return { open: false, reason: `closed on ${DAY_NAMES[dow]}s` };
  if (zone && zone.days && zone.days.length && !zone.days.includes(dow)) return { open: false, reason: `no ${zone.name} deliveries on ${DAY_NAMES[dow]}s` };
  return { open: true, hours: h };
}
// The windows a day is split into: full-length windows from opening time, the last one ending by closing.
export function dayWindows(s, date, zone) {
  const st = dayStatus(s, date, zone);
  if (!st.open) return [];
  const out = [], len = s.windowMinutes;
  for (let t = st.hours.open; t + len <= st.hours.close; t += len) out.push({ start: t, end: t + len });
  return out;
}
// When same-day orders stop on this date (minutes after midnight), or null if the business is closed.
export function cutoffFor(s, date) {
  const h = s.hours[dowOf(date)];
  if (!h) return null;
  const c = s.cutoff || {};
  const t = c.mode === 'time' ? c.time : h.close - (c.minutes || 0);
  return Math.max(h.open, Math.min(t, h.close));
}
export const windowKey = (date, start) => `${date} ${start}`;

// The windows a customer can pick right now, for their zone.
//   booked: { 'YYYY-MM-DD 600': 3, … } orders already in each window
// Returns { today, days: [{ date, label, windows: [{ start, end, label, startsAt, remaining, full }] }],
//           sameDay: true|false, next: first date with an open window, message }
export function bookableWindows(s, { now = new Date(), zone = null, booked = {} } = {}) {
  const here = localParts(now), today = here.date;
  const days = [];
  let todayReason = '';   // why there's no same-day delivery (shown to the customer)
  for (let i = 0; i < (s.bookAheadDays || 7); i++) {
    const date = addDays(today, i);
    let wins = dayWindows(s, date, zone);
    if (i === 0) {
      const st = dayStatus(s, date, zone);
      if (!st.open) todayReason = st.reason.startsWith('no ') ? `We don't deliver to ${zone.name} on ${DAY_NAMES[here.dow]}s.` : "We're closed today.";
      else if (here.minutes >= cutoffFor(s, date)) { todayReason = 'Same-day ordering has closed for today.'; wins = []; }
      else {
        // A window stays bookable while there's still prep time left before it ENDS (Nov 30, 2026: at
        // 4 PM, the 4–6 window is still open until the cutoff; before, it closed once it had started).
        wins = wins.filter(w => w.end >= here.minutes + (s.prepMinutes || 0));
        if (!wins.length) todayReason = 'There are no more delivery windows today.';
      }
    }
    if (!wins.length) continue;
    days.push({ date, label: dayLabel(date, today), windows: wins.map(w => {
      const n = booked[windowKey(date, w.start)] || 0;
      return { start: w.start, end: w.end, label: windowLabel(w.start, w.end), startsAt: zonedDate(date, w.start).toISOString(),
        remaining: Math.max(0, s.capacity - n), full: n >= s.capacity };
    }) });
  }
  const firstOpen = days.find(d => d.windows.some(w => !w.full));
  const sameDay = !!firstOpen && firstOpen.date === today;
  if (!todayReason && !sameDay) todayReason = "Today's delivery windows are full.";
  let message = '';
  if (!firstOpen) message = `There are no delivery windows open in the next ${s.bookAheadDays || 7} days. Please check back soon.`;
  else if (!sameDay) message = `${todayReason} Your order will be delivered on the next delivery day: ${firstOpen.date === addDays(today, 1) ? 'tomorrow, ' : ''}${longDate(firstOpen.date)}. Pick a window below.`;
  return { today, days, sameDay, next: firstOpen ? firstOpen.date : null, message };
}

// Checks a schedule from Settings; returns a clean copy or throws Error with a message for the owner.
export function cleanSchedule(input) {
  const s = { ...DEFAULT_SCHEDULE, ...(input || {}) };
  const minOf = (v, what) => {
    if (typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v)) { const [h, m] = v.split(':').map(Number); v = h * 60 + m; }
    v = Number(v);
    if (!Number.isInteger(v) || v < 0 || v > 1440) throw new Error(`${what} isn't a valid time.`);
    return v;
  };
  const hours = {};
  for (let d = 0; d < 7; d++) {
    const h = (s.hours || {})[d];
    if (!h) { hours[d] = null; continue; }
    const open = minOf(h.open, `${DAY_NAMES[d]} opening`), close = minOf(h.close, `${DAY_NAMES[d]} closing`);
    if (close <= open) throw new Error(`${DAY_NAMES[d]}: closing time must be after opening time.`);
    hours[d] = { open, close };
  }
  const int = (v, what, lo, hi) => { v = Number(v); if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${what} must be a whole number from ${lo} to ${hi}.`); return v; };
  const c = s.cutoff || {};
  const cutoff = c.mode === 'time' ? { mode: 'time', minutes: int(c.minutes ?? 60, 'Cutoff minutes', 0, 720), time: minOf(c.time, 'Cutoff time') }
    : { mode: 'beforeClose', minutes: int(c.minutes ?? 60, 'Minutes before closing', 0, 720), time: c.time != null ? minOf(c.time, 'Cutoff time') : 1020 };
  const closedDates = (Array.isArray(s.closedDates) ? s.closedDates : []).map(x => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.date || ''))) throw new Error('A closed date is missing or not a date.');
    return { date: x.date, note: String(x.note || '').trim().slice(0, 60) };
  }).filter((x, i, a) => a.findIndex(y => y.date === x.date) === i).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 200);
  return {
    hours, cutoff,
    prepMinutes: int(s.prepMinutes, 'Prep time', 0, 600),
    windowMinutes: int(s.windowMinutes, 'Window length', 30, 720),
    capacity: int(s.capacity, 'Orders per window', 1, 50),
    bookAheadDays: int(s.bookAheadDays, 'Days customers can book ahead', 1, 30),
    closedDates,
  };
}
