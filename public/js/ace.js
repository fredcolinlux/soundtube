import { t, onLangChange } from './i18n.js';
import { apiFetch } from './csrf.js';
// v1.22.0 : page Créer — choix du moteur « Moteur soundtube » / « ACE Music (IA) », visible seulement par l'admin quand ACE est activé.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let V = null, mode = 'soundtube', poll = null;
async function api(method, url, body) {
  const r = await apiFetch(url, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || t('err.generic', { status: r.status })), { data: d });
  return d;
}
function box() {
  let el = $('#aceChoice'); if (el) return el;
  const anchor = $('#aiBox'); if (!anchor) return null;
  el = document.createElement('div'); el.id = 'aceChoice'; el.className = 'field ace-choice'; el.hidden = true;
  el.innerHTML = `
    <label><span data-ace="engine"></span></label>
    <div class="seg" role="radiogroup" id="aceEngineSeg">
      <button type="button" role="radio" class="on" data-engine="soundtube" aria-checked="true"></button>
      <button type="button" role="radio" data-engine="ace" aria-checked="false"></button>
    </div>
    <div id="aceFields" hidden>
      <div class="field"><label for="aceCaption"></label><textarea id="aceCaption" rows="3" maxlength="2000"></textarea></div>
      <label class="toggle"><input type="checkbox" id="aceInstrumental" checked><span></span></label>
      <div class="field" id="aceLyricsBox" hidden><label for="aceLyrics"></label><textarea id="aceLyrics" rows="5" maxlength="6000"></textarea></div>
      <div class="grid-3">
        <div class="field"><label for="aceDuration"></label><input type="number" id="aceDuration" min="5" max="600" step="1"></div>
        <div class="field"><label for="aceSeed"></label><input type="number" id="aceSeed" min="0" max="2147483647" step="1"></div>
        <div class="field"><label for="aceTitle"></label><input type="text" id="aceTitle" maxlength="120"></div>
      </div>
      <p class="hint"><button class="btn btn-mini" type="button" id="aceFromAi"></button> <span id="aceNodeInfo"></span></p>
      <p class="hint ace-attr"></p>
      <div class="hint" id="aceJob" hidden></div>
    </div>`;
  anchor.parentNode.insertBefore(el, anchor);
  el.querySelectorAll('#aceEngineSeg button').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.engine; paint(); }));
  $('#aceInstrumental').addEventListener('change', () => { $('#aceLyricsBox').hidden = $('#aceInstrumental').checked; });
  $('#aceFromAi').addEventListener('click', () => { const p = $('#aiPrompt')?.value.trim(); if (p) $('#aceCaption').value = p.slice(0, 2000); });
  return el;
}
function labels() {
  const el = $('#aceChoice'); if (!el) return;
  el.querySelector('[data-ace=engine]').textContent = t('ace.engine');
  el.querySelector('[data-engine=soundtube]').textContent = t('ace.engineSoundtube');
  el.querySelector('[data-engine=ace]').textContent = t('ace.engineAce');
  el.querySelector('label[for=aceCaption]').textContent = t('ace.caption');
  $('#aceCaption').placeholder = t('ace.captionPh');
  $('#aceInstrumental').nextElementSibling.textContent = t('ace.instrumental');
  el.querySelector('label[for=aceLyrics]').textContent = t('ace.lyrics');
  $('#aceLyrics').placeholder = t('ace.lyricsPh');
  el.querySelector('label[for=aceDuration]').textContent = t('ace.duration');
  el.querySelector('label[for=aceSeed]').textContent = t('ace.seed');
  el.querySelector('label[for=aceTitle]').textContent = t('ace.title');
  $('#aceFromAi').textContent = t('ace.fromDirector');
  el.querySelector('.ace-attr').innerHTML = `${esc(t('ace.generatedWith'))} <a href="https://acemusic.ai" target="_blank" rel="noopener noreferrer">ACE Music</a>. ${esc(t('ace.license'))}`;
}
function paint() {
  const el = box(); if (!el) return;
  const show = !!(V && V.enabled);
  el.hidden = !show;
  if (!show) mode = 'soundtube';
  el.querySelectorAll('#aceEngineSeg button').forEach((b) => { const on = b.dataset.engine === mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  $('#aceFields').hidden = mode !== 'ace';
  labels();
  if (V) {
    if (!$('#aceDuration').value) $('#aceDuration').value = V.duration;
    if (!$('#aceInstrumental').dataset.init) { $('#aceInstrumental').checked = V.instrumental !== false; $('#aceInstrumental').dataset.init = '1'; $('#aceLyricsBox').hidden = $('#aceInstrumental').checked; }
    $('#aceNodeInfo').textContent = V.available ? t('ace.node', { node: V.node }) : t('ace.noNode') + (V.nodes?.length ? ' — ' + V.nodes.map((n) => `${n.name} : ${n.reason || ''}`).join(' ; ') : '');
    $('#aceNodeInfo').className = V.available ? 'ok' : 'warn';
  }
  const g = $('#genBtn span'); if (g && mode === 'ace') g.textContent = t('ace.generate'); else if (g) g.textContent = t('create.generate');
}
async function load() { try { V = await api('GET', '/api/ace'); } catch { V = null; } paint(); }
async function generateAce() {
  const body = { caption: $('#aceCaption').value.trim(), instrumental: $('#aceInstrumental').checked, lyrics: $('#aceLyrics').value, duration: $('#aceDuration').value, seed: $('#aceSeed').value, title: $('#aceTitle').value.trim() };
  $('#aceJob').hidden = false;
  if (!body.caption) { $('#aceJob').textContent = t('ace.needCaption'); return; }
  const style = document.querySelector('.style-card.active')?.dataset?.style; if (style) body.style = style;
  $('#genBtn').disabled = true;
  try {
    const job = await api('POST', '/api/ace/generate', body);
    $('#aceJob').textContent = t('ace.started', { title: job.title });
    clearInterval(poll);
    poll = setInterval(async () => {
      try {
        const j = await api('GET', '/api/jobs/' + job.id);
        $('#aceJob').textContent = j.status === 'error' ? t('ace.failed', { err: j.error || '' }) : j.status === 'done' ? t('ace.done', { title: j.title }) : `${j.stage || ''} · ${Math.round((j.progress || 0) * 100)} %`;
        if (j.status === 'done' || j.status === 'error') { clearInterval(poll); $('#genBtn').disabled = false; if (j.status === 'done') setTimeout(() => location.reload(), 1500); }
      } catch { clearInterval(poll); $('#genBtn').disabled = false; }
    }, 1500);
  } catch (e) { $('#aceJob').textContent = e.message; $('#genBtn').disabled = false; }
}
document.addEventListener('click', (e) => {
  if (mode !== 'ace' || !V?.enabled) return;
  const b = e.target.closest?.('#genBtn'); if (!b) return;
  e.preventDefault(); e.stopImmediatePropagation(); generateAce();
}, true);
onLangChange(paint);
load();
