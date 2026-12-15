// Signing in (and signing up: the same steps) with a mobile number and a 6-digit code, sent by text
// message or Telegram. Used by the account, cart, Ask and dashboard pages.
//   signIn(el, { title, intro, askName, onDone(user) })
//   signIn(el, { fixed: { phone, channel: 'telegram' }, onDone }) skips the number step (connecting Telegram
//   to an account that's already signed in).
import { api, esc, busy } from './ui.js';

const LAST = 'bd-phone';
const remember = p => { try { localStorage.setItem(LAST, p); } catch { /* private mode */ } };
const lastPhone = () => { try { return localStorage.getItem(LAST) || ''; } catch { return ''; } };

export async function signIn(el, { title = 'Sign in', intro = 'New here? The same steps make your account.', askName = true, fixed = null, onDone } = {}) {
  let methods = { sms: true, telegram: false, setup: false };
  try { methods = await api('GET', '/api/auth/methods'); } catch { /* show the default */ }
  let phone = lastPhone(), pending = null, channel = null;

  const phoneStep = () => {
    const ways = methods.setup
      ? `<button class="btn wide" data-ch="log">Get a code</button>`
      : [methods.sms && `<button class="btn wide" data-ch="sms">Text me a code</button>`,
         methods.telegram && `<button class="btn wide ${methods.sms ? 'quiet' : ''}" data-ch="telegram">Get the code on Telegram</button>`].filter(Boolean).join('');
    el.innerHTML = `<div class="signin">
      <h2>${esc(title)}</h2>${intro ? `<p class="muted">${esc(intro)}</p>` : ''}
      <label class="field"><span>Mobile number</span><input type="tel" id="si-phone" autocomplete="tel" inputmode="tel" placeholder="(207) 555-0123" value="${esc(phone)}"></label>
      <div class="ways">${ways}</div>
      ${methods.setup ? '<p class="small muted" style="margin-top:12px">Setup mode: codes aren\'t sent yet. The owner finds them in Netlify → Logs → Functions → api.</p>' : ''}
      <p class="error" id="si-err"></p></div>`;
    const input = el.querySelector('#si-phone'), err = el.querySelector('#si-err');
    el.querySelectorAll('[data-ch]').forEach(b => b.onclick = () => busy(b, async () => {
      phone = input.value.trim();
      if (!phone) { err.textContent = 'Enter your mobile number.'; input.focus(); return; }
      b.textContent = 'Sending…';
      channel = b.dataset.ch;
      pending = await api('POST', '/api/auth/code', { phone, channel });
      remember(phone);
      codeStep();
    }, err));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); el.querySelector('[data-ch]').click(); } });
    if (!phone) input.focus();
  };

  const codeStep = () => {
    const tgLink = pending.link;
    const how = pending.channel === 'log'
      ? `<p>Setup mode: the code for the number ending in ${esc(pending.to)} is in Netlify → Logs → Functions → api.</p>`
      : pending.channel === 'sms' ? `<p>We texted a code to the number ending in ${esc(pending.to)}.</p>`
      : tgLink ? `<ol class="steps"><li>Open Telegram with the button below.</li><li>Tap <b>Start</b>, then <b>Share my phone number</b>.</li><li>The bot sends a 6-digit code. Type it here.</li></ol>
          <p><a class="btn quiet wide" href="${esc(tgLink)}" target="_blank" rel="noopener">Open Telegram</a></p>`
      : `<p>We sent a code to your Telegram.</p>`;
    el.innerHTML = `<div class="signin">
      <h2>Enter your code</h2>${how}
      <label class="field"><span>6-digit code</span><input id="si-code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]*"></label>
      <button class="btn wide" id="si-go">Sign in</button>
      <p class="error" id="si-err"></p>
      <div class="again">${fixed ? '' : '<button class="link" id="si-back">Use a different number</button>'}<button class="link" id="si-new">Send a new code</button></div></div>`;
    const input = el.querySelector('#si-code'), go = el.querySelector('#si-go'), err = el.querySelector('#si-err');
    const submit = () => busy(go, async () => {
      go.textContent = 'Checking…';
      const r = await api('POST', '/api/auth/verify', { id: pending.id, code: input.value });
      if (askName && !r.user.name) nameStep(r.user); else onDone && onDone(r.user, r.isNew);
    }, err);
    go.onclick = submit;
    input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 6); if (input.value.length === 6) submit(); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    if (!fixed) el.querySelector('#si-back').onclick = phoneStep;
    el.querySelector('#si-new').onclick = () => busy(el.querySelector('#si-new'), async () => { pending = await api('POST', '/api/auth/code', { phone, channel }); codeStep(); }, err);
    if (!tgLink) input.focus();
  };

  const nameStep = user => {
    el.innerHTML = `<div class="signin">
      <h2>What's your name?</h2><p class="muted">It goes on your deliveries.</p>
      <label class="field"><span>Your name</span><input id="si-name" autocomplete="name"></label>
      <button class="btn wide" id="si-save">Continue</button><p class="error" id="si-err"></p></div>`;
    const input = el.querySelector('#si-name'), go = el.querySelector('#si-save'), err = el.querySelector('#si-err');
    const save = () => busy(go, async () => {
      if (!input.value.trim()) { err.textContent = 'Enter your name.'; return; }
      const r = await api('PUT', '/api/account', { name: input.value });
      onDone && onDone(r.user, true);
    }, err);
    go.onclick = save;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    input.focus();
  };

  if (fixed) {
    phone = fixed.phone; channel = fixed.channel;
    el.innerHTML = '<p class="muted">One moment…</p>';
    try { pending = await api('POST', '/api/auth/code', { phone, channel }); codeStep(); }
    catch (e) { el.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
    return;
  }
  phoneStep();
}
