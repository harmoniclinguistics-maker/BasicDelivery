// Shared helpers for the store and the dashboard.
export const $ = s => document.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Page loads (GET) are tried a second time by themselves if the server hiccups; changes never are.
export async function api(method, path, body, retry = method === 'GET') {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: { 'x-bd': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    if (retry) { await new Promise(r => setTimeout(r, 600)); return api(method, path, body, false); }
    throw Object.assign(new Error('No connection. Check your signal and try again.'), { offline: true });
  }
  if (retry && [502, 503, 504].includes(res.status)) { await new Promise(r => setTimeout(r, 400)); return api(method, path, body, false); }
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; e.data = data; throw e; }
  return data;
}

export function toast(msg, ms = 2600) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = msg;
  document.body.appendChild(d); setTimeout(() => d.remove(), ms);
}

// A bottom sheet (a centered box on a computer). bind(box, close) wires it up.
export function sheet(html, bind) {
  const layer = document.createElement('div');
  layer.className = 'layer';
  layer.innerHTML = `<div class="sheetbox" role="dialog" aria-modal="true">${html}</div>`;
  const back = document.activeElement;
  const close = () => { layer.remove(); document.removeEventListener('keydown', key); if (back && back.focus) back.focus(); };
  const key = e => { if (e.key === 'Escape') close(); };
  layer.addEventListener('click', e => { if (e.target === layer) close(); });
  document.addEventListener('keydown', key);
  document.body.appendChild(layer);
  const box = layer.querySelector('.sheetbox');
  bind && bind(box, close);
  const first = box.querySelector('input, textarea, select, button');
  if (first) first.focus();
  return close;
}

// A button that shows it's working while fn runs, and puts any error in errEl (or a toast).
export async function busy(btn, fn, errEl) {
  if (btn.disabled) return;
  const label = btn.innerHTML;
  btn.disabled = true;
  if (errEl) errEl.textContent = '';
  try { return await fn(); }
  catch (e) { if (errEl) errEl.textContent = e.message; else toast(e.message, 4000); }
  finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

export const when = d => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
