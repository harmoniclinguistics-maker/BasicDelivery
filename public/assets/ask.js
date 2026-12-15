// Ask the budtender (/ask/), when the owner has it on. Any signed-in customer can ask; the limits are
// kept on the server.
import { api, esc, busy } from './ui.js';
import { startPage } from './shop.js';
import { signIn } from './signin.js';

const page = document.getElementById('page');
let status = null;
const history = [];   // the last few questions and answers, sent with the next question

function render() {
  page.innerHTML = `<h1 class="page-title">Ask the budtender</h1>
    <div class="chat" id="chat">${history.length ? '' : '<div class="bubble a">Ask about anything on the menu: what something is like, how two products differ, or which size to get.</div>'}
      ${history.map(h => `<div class="bubble q">${esc(h.q)}</div><div class="bubble a">${esc(h.a)}</div>`).join('')}</div>
    <div class="askbox"><textarea id="q" maxlength="${status.maxQuestion}" placeholder="Type a question" aria-label="Your question"></textarea>
      <button class="btn" id="send">Ask</button></div>
    <p class="error" id="err"></p>
    <p class="muted small" id="left">${status.left} ${status.left === 1 ? 'question' : 'questions'} left today. For anything about your health, ask your doctor.</p>`;
  const q = page.querySelector('#q'), send = page.querySelector('#send'), err = page.querySelector('#err');
  const go = () => busy(send, async () => {
    const text = q.value.trim();
    if (!text) return;
    send.textContent = '…';
    const r = await api('POST', '/api/ask', { question: text, history: history.slice(-3) });
    history.push({ q: text, a: r.answer });
    status.left = r.left;
    render();
    window.scrollTo(0, document.body.scrollHeight);
  }, err);
  send.onclick = go;
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
}

(async () => {
  try {
    const store = await startPage('ask');
    if (!store.budtender) { page.innerHTML = '<p class="state"><b>The budtender is off for now.</b><a href="/">Back to the menu</a></p>'; return; }
    try { status = await api('GET', '/api/ask'); }
    catch (e) {
      if (e.status !== 401) throw e;
      page.innerHTML = '<h1 class="page-title">Ask the budtender</h1><section class="panel" id="si"></section>';
      signIn(page.querySelector('#si'), { title: 'Sign in to ask', onDone: async () => { status = await api('GET', '/api/ask'); render(); } });
      return;
    }
    render();
  } catch (e) { page.innerHTML = `<p class="state"><b>This page couldn't load.</b>${esc(e.message)}</p>`; }
})();
