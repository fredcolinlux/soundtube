import { t, onLangChange } from './i18n.js';
import { apiFetch } from './csrf.js';
// v1.22.0 : Admin › 06d — ACE Music (IA), moteur optionnel réservé à l'admin, généré sur les nœuds PC / Mac.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (m) => { const el = $('#toast'); if (!el) return; el.textContent = m; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 4000); };
async function api(method, url, body) {
  const r = await apiFetch(url, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || t('err.generic', { status: r.status })), { data: d });
  return d;
}
let V = null;
function gpuText(g) { if (!g) return '—'; return [g.name, g.memGB ? g.memGB + ' GB' : ''].filter(Boolean).join(' · ') || '—'; }
function render() {
  if (!V || !$('#aceCard')) return;
  const S = V.settings;
  $('#aceEnabled').checked = !!S.enabled;
  $('#aceInstr').checked = !!S.instrumental;
  if (document.activeElement !== $('#aceDur')) $('#aceDur').value = S.duration;
  if (document.activeElement !== $('#aceTimeout')) $('#aceTimeout').value = S.timeoutMin;
  $('#aceAllowCt').checked = !!S.allowCt;
  if (document.activeElement !== $('#aceCtUrl')) $('#aceCtUrl').value = S.ctUrl;
  const sel = $('#aceNode');
  sel.innerHTML = `<option value="">${esc(t('admin.aceNodeAuto'))}</option>` + V.nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.name)}</option>`).join('');
  sel.value = S.nodeId || '';
  $('#aceState').textContent = !S.enabled ? t('admin.aceOff') : V.chosen ? t('admin.aceReady', { node: V.chosen.name }) : t('admin.aceNoNode');
  const rows = V.nodes.map((n) => `<tr><td>${esc(n.name)}</td><td>${esc(n.agentVersion || '—')}</td><td>${esc(gpuText(n.gpu))}</td><td>${esc(n.aceVersion || '—')}</td><td class="${n.available ? 'ok' : 'warn'}">${esc(n.available ? t('admin.aceAvail') : (n.reason || '—'))}</td></tr>`).join('');
  let html = V.nodes.length ? `<table class="hist"><thead><tr><th>${esc(t('admin.aceColNode'))}</th><th>${esc(t('admin.aceColAgent'))}</th><th>GPU</th><th>ACE</th><th>${esc(t('admin.aceColState'))}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="hint">${esc(t('admin.aceNoNodes'))}</p>`;
  if (V.chosen) html += `<p class="hint ok">${esc(t('admin.aceChosen', { node: V.chosen.name }))}</p>`;
  else if (S.enabled) html += `<p class="hint warn">${esc(t('admin.aceNoNode'))}</p>`;
  if (S.allowCt && V.ct) html += `<p class="hint ${V.ct.ready ? 'ok' : 'warn'}">${esc(t('admin.aceCtState', { url: V.ct.url, state: V.ct.ready ? t('admin.aceAvail') : (V.ct.error || V.ct.readiness || '—') }))}</p>`;
  $('#aceInfo').innerHTML = html;
}
async function refresh(fresh = false) { try { V = await api('GET', '/api/admin/ace' + (fresh ? '?fresh=1' : '')); render(); } catch (e) { if ($('#aceMsg')) $('#aceMsg').textContent = e.message; } }
$('#aceSave')?.addEventListener('click', async () => {
  try {
    V = await api('PUT', '/api/admin/ace', { enabled: $('#aceEnabled').checked, instrumental: $('#aceInstr').checked, duration: +$('#aceDur').value, timeoutMin: +$('#aceTimeout').value, nodeId: $('#aceNode').value, allowCt: $('#aceAllowCt').checked, ctUrl: $('#aceCtUrl').value.trim() });
    render(); $('#aceMsg').textContent = t('admin.aceSaved'); toast(t('admin.aceSaved'));
  } catch (e) { $('#aceMsg').textContent = e.message; toast(e.message); }
});
$('#aceTest')?.addEventListener('click', async () => {
  $('#aceMsg').textContent = t('admin.aceTesting');
  try { V = await api('POST', '/api/admin/ace/test'); render(); $('#aceMsg').textContent = V.chosen ? t('admin.aceReady', { node: V.chosen.name }) : t('admin.aceNoNode'); } catch (e) { $('#aceMsg').textContent = e.message; }
});
onLangChange(render);
if ($('#aceCard')) refresh();
