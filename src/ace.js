// v1.22.0 — ACE Music V1 Flash, moteur de génération optionnel réservé à l'admin.
// soundtube reste sur le CT (interface, admin, jobs, bibliothèque) ; la génération ACE tourne sur les nœuds de rendu
// existants (PC Windows RTX, Mac mini) grâce à leur agent 1.22.0, qui appelle le service ACE local de la machine
// (http://127.0.0.1:23765). Le CT envoie description / paroles / durée / graine au nœud (jeton du nœud), suit le job,
// récupère le WAV, le convertit (MP3) et range le morceau dans la bibliothèque comme les autres.
// Choix du nœud : PC NVIDIA d'abord, puis Mac, puis les autres. Aucun repli silencieux sur le CT : option explicite
// « allowCt » (désactivée par défaut) pour un service ACE installé sur le CT lui-même.
// Réglages : <données>/ace.json. Aucun poids ni code ACE dans soundtube.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { config } from './config.js';
import { fileNames, syncFiles } from './naming.js';
import { encodeMp3FromWav } from './nodeaudio.js';
import { request } from './nodes.js';
import { STYLES } from './engine/styles.js';

export const ACE_MAX_SEC = 600;
export const ACE_MIN_SEC = 5;
export const ACE_PROTOCOL = 1;
export const DEFAULTS = { enabled: false, instrumental: true, duration: 120, nodeId: '', allowCt: false, ctUrl: 'http://127.0.0.1:23765', timeoutMin: 60 };
const settingsFile = () => path.join(config.dataDir, 'ace.json');
const fail = (msg, status = 400, code = null) => Object.assign(new Error(msg), { status, code });

export function getSettings() {
  let s = {}; try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) || {}; } catch {}
  const d = Number.isFinite(+s.duration) ? Math.round(+s.duration) : DEFAULTS.duration;
  return {
    enabled: s.enabled === true,
    instrumental: s.instrumental !== false,
    duration: Math.min(ACE_MAX_SEC, Math.max(ACE_MIN_SEC, d)),
    nodeId: typeof s.nodeId === 'string' ? s.nodeId : '',
    allowCt: s.allowCt === true,
    ctUrl: normLocalUrl(s.ctUrl) || DEFAULTS.ctUrl,
    timeoutMin: Number.isFinite(+s.timeoutMin) ? Math.min(240, Math.max(5, Math.round(+s.timeoutMin))) : DEFAULTS.timeoutMin,
  };
}
function normLocalUrl(u) {
  let s = String(u || '').trim(); if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  let x; try { x = new URL(s); } catch { return null; }
  if (x.username || x.password || x.search || x.hash || (x.pathname && x.pathname !== '/')) return null;
  return `${x.protocol}//${x.host}`.toLowerCase();
}
export function updateSettings(b = {}) {
  const next = { ...getSettings() };
  for (const k of ['enabled', 'instrumental', 'allowCt']) if (b[k] !== undefined) next[k] = b[k] === true || b[k] === 'true';
  if (b.duration !== undefined && b.duration !== '') { const d = Math.round(+b.duration); if (!Number.isFinite(d) || d < ACE_MIN_SEC || d > ACE_MAX_SEC) throw fail(`Durée ACE par défaut : entre ${ACE_MIN_SEC} et ${ACE_MAX_SEC} secondes.`); next.duration = d; }
  if (b.timeoutMin !== undefined && b.timeoutMin !== '') { const d = Math.round(+b.timeoutMin); if (!Number.isFinite(d) || d < 5 || d > 240) throw fail('Délai ACE : entre 5 et 240 minutes.'); next.timeoutMin = d; }
  if (b.nodeId !== undefined) next.nodeId = String(b.nodeId || '').slice(0, 40);
  if (b.ctUrl !== undefined) { const u = normLocalUrl(b.ctUrl); if (b.ctUrl && !u) throw fail('URL du service ACE sur le CT invalide (ex. http://127.0.0.1:23765)'); next.ctUrl = u || DEFAULTS.ctUrl; }
  fs.mkdirSync(config.dataDir, { recursive: true });
  const f = settingsFile(); fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 1)); fs.renameSync(f + '.tmp', f);
  return next;
}

/** Priorité : PC NVIDIA (NVENC) → Mac (VideoToolbox / darwin) → autres. */
export function nodeRank(h = {}) {
  const best = String(h.best || '');
  if (/nvenc/.test(best) || h.ace?.gpu?.vendor === 'nvidia') return 0;
  if (/videotoolbox/.test(best) || h.platform === 'darwin' || h.ace?.platform === 'darwin') return 1;
  return 2;
}

/** État ACE d'un nœud, d'après le dernier /health. */
export function nodeAceState(nodes, n) {
  const st = nodes.st(n.id), h = st.health || {}, a = h.ace;
  const name = nodes.nameOf(n);
  const base = { id: n.id, name, url: n.url, enabled: n.enabled, online: !!st.up, agentVersion: h.version || null, rank: nodeRank(h),
    platform: h.platform || a?.platform || null, encoder: h.best || null, gpu: a?.gpu || null, aceVersion: a?.version || null, device: a?.device || null,
    backend: a?.backend || null, readiness: a?.readiness || null, reachable: !!a?.reachable, ready: !!a?.ready, checkedAt: a?.checkedAt || null };
  const no = (reason, code) => ({ ...base, available: false, reason, code });
  if (!n.enabled) return no('nœud désactivé dans Admin', 'disabled');
  if (!st.health || !st.up) return no(st.error ? 'nœud injoignable : ' + st.error : 'nœud hors ligne', 'offline');
  if (!a) return no(`agent ${h.version || 'ancien'} sans ACE : réinstaller l'agent 1.22.0`, 'agent');
  if (a.protocol !== ACE_PROTOCOL) return no('protocole ACE différent : réinstaller l’agent 1.22.0', 'agent');
  if (a.enabled === false) return no('ACE désactivé dans la configuration de l’agent', 'off');
  if (!a.reachable) return no(a.error || 'service ACE injoignable sur ce nœud', 'unreachable');
  if (!a.ready) return no(a.error || 'modèles ACE pas prêts', 'notready');
  return { ...base, available: true, reason: null, code: null };
}

/** Service ACE local au CT (option explicite). */
export async function probeCt(url, timeout = 4000) {
  const out = { url, reachable: false, ready: false, readiness: null, version: null, gpu: null, error: null };
  try {
    const id = await request(url, 'GET', '/api/identity', { timeout });
    if (id.status !== 200 || id.data?.service !== 'acemusic') throw new Error(`réponse inattendue (HTTP ${id.status})`);
    out.reachable = true; out.version = id.data.version || null;
    const info = await request(url, 'GET', '/api/info', { timeout });
    if (info.status === 200) { out.readiness = info.data?.readiness || null; out.ready = out.readiness === 'ready'; }
    if (!out.ready) out.error = `état ACE : ${out.readiness || 'inconnu'}`;
  } catch (e) { out.error = 'service ACE injoignable : ' + String(e.message).slice(0, 160); }
  return out;
}

/** Liste ordonnée des cibles ACE utilisables. */
export async function targets(nodes, S = getSettings(), { fresh = false } = {}) {
  if (fresh) await nodes.checkAll();
  const list = nodes.s.nodes.map((n) => ({ n, s: nodeAceState(nodes, n) }));
  const ok = list.filter((x) => x.s.available).sort((a, b) => (S.nodeId && a.n.id === S.nodeId ? -1 : S.nodeId && b.n.id === S.nodeId ? 1 : 0) || a.s.rank - b.s.rank || (nodes.st(a.n.id).latency ?? 999) - (nodes.st(b.n.id).latency ?? 999));
  return { all: list, ok };
}

export async function adminView(nodes, { fresh = false } = {}) {
  const S = getSettings();
  const T = await targets(nodes, S, { fresh });
  const ct = S.allowCt ? await probeCt(S.ctUrl) : null;
  const chosen = T.ok[0] ? { kind: 'node', id: T.ok[0].n.id, name: T.ok[0].s.name } : ct?.ready ? { kind: 'ct', name: 'CT (service ACE local)' } : null;
  return { settings: S, defaults: DEFAULTS, limits: { minDuration: ACE_MIN_SEC, maxDuration: ACE_MAX_SEC }, nodes: T.all.map((x) => x.s), ct, chosen,
    attribution: { text: 'ACE Music', url: 'https://acemusic.ai' } };
}

/** Ce que la page Créer montre à l'admin. */
export async function userView(nodes, user) {
  const S = getSettings();
  if (!S.enabled || user?.role !== 'admin') return { enabled: false };
  const T = await targets(nodes, S);
  const ct = S.allowCt ? await probeCt(S.ctUrl) : null;
  const chosen = T.ok[0] ? T.ok[0].s.name : ct?.ready ? 'CT (service ACE local)' : null;
  return { enabled: true, instrumental: S.instrumental, duration: S.duration, minDuration: ACE_MIN_SEC, maxDuration: ACE_MAX_SEC, available: !!chosen, node: chosen,
    nodes: T.all.map((x) => ({ name: x.s.name, available: x.s.available, reason: x.s.reason })) };
}

export function validateInput(b = {}, S = getSettings()) {
  const caption = String(b.caption ?? b.description ?? '').trim();
  if (!caption) throw fail('Décris le morceau à générer avec ACE Music (description).', 400, 'aceCaption');
  if (caption.length > 2000) throw fail('Description ACE : 2000 caractères au maximum.', 400, 'aceCaptionLong');
  const instrumental = b.instrumental === undefined ? S.instrumental : !(b.instrumental === false || b.instrumental === 'false');
  const lyrics = instrumental ? '' : String(b.lyrics || '').trim().slice(0, 6000);
  let duration = b.duration === undefined || b.duration === null || b.duration === '' ? S.duration : Math.round(+b.duration);
  if (!Number.isFinite(duration) || duration < ACE_MIN_SEC || duration > ACE_MAX_SEC) throw fail(`Durée ACE : entre ${ACE_MIN_SEC} et ${ACE_MAX_SEC} secondes.`, 400, 'aceDuration');
  let seed = b.seed === undefined || b.seed === null || b.seed === '' ? null : Math.floor(+b.seed);
  if (seed !== null && (!Number.isFinite(seed) || seed < 0 || seed > 2 ** 31 - 1)) throw fail('Graine invalide (entier entre 0 et 2147483647).', 400, 'aceSeed');
  const style = b.style && STYLES[b.style] ? b.style : 'house';
  const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, 120) : null;
  return { caption, instrumental, lyrics, duration, seed, style, title };
}

// ---------- client direct du service ACE (option « allowCt ») ----------
async function ctGenerate(url, job, { onProgress, timeoutMs, cancelled }) {
  const body = { caption: job.caption, lyrics: job.lyrics, duration: job.duration };
  if (job.seed != null) body.seed = job.seed;
  const r = await request(url, 'POST', '/api/sessions', { json: body, timeout: 30000 });
  if (r.status < 200 || r.status >= 300 || !/^[0-9a-f]{32}$/.test(String(r.data?.id || ''))) throw new Error(`ACE a refusé la demande (HTTP ${r.status}) ${r.data?.error || ''}`);
  const sid = r.data.id; let seed = r.data?.options?.seed ?? null, plan = null, since = 0;
  const t0 = Date.now();
  for (;;) {
    if (cancelled()) { await request(url, 'POST', `/api/sessions/${sid}/stop`, { json: {} }).catch(() => {}); throw new Error('annulé'); }
    if (Date.now() - t0 > timeoutMs) throw new Error('délai de génération ACE dépassé');
    await new Promise((x) => setTimeout(x, 1500));
    const ev = await request(url, 'GET', `/api/sessions/${sid}/events?since=${since}`, { timeout: 15000 }).catch(() => null);
    if (!ev || ev.status !== 200) continue;
    let audioEnd = 0;
    for (const e of ev.data?.events || []) { since = Math.max(since, e.seq || 0); if (e.event === 'status' && e.seed != null) seed = e.seed; if (e.event === 'metadata') plan = e.metadata || plan; if (e.event === 'audio') audioEnd = e.end || audioEnd; }
    if (audioEnd) onProgress(Math.min(0.95, audioEnd / 48000 / job.duration), `ACE : génération · ${Math.round(audioEnd / 48000)} s`);
    const st = ev.data?.status;
    if (st === 'complete' || st === 'stopped') break;
    if (st === 'failed') throw new Error('ACE : génération en échec');
  }
  return { sid, seed, plan, download: (out) => request(url, 'GET', `/api/sessions/${sid}/wav`, { out, timeout: 600000 }) };
}

// ---------- client d'un nœud (agent 1.22.0) ----------
async function nodeGenerate(nodes, n, job, { onProgress, timeoutMs, cancelled }) {
  const tk = nodes.tokenOf(n);
  const call = (m, p, o = {}) => request(n.url, m, p, { token: tk, ...o });
  const body = { caption: job.caption, lyrics: job.lyrics, instrumental: job.instrumental, duration: job.duration, seed: job.seed };
  const r = await call('POST', '/ace', { json: body, timeout: 15000 });
  if (r.status === 404) throw new Error(`agent ${nodes.st(n.id).health?.version || ''} sans ACE : réinstaller l'agent 1.22.0`);
  if (r.status === 401) throw new Error('jeton du nœud refusé (401)');
  if (r.status !== 201) throw new Error(r.data?.error || `le nœud a refusé le job ACE (HTTP ${r.status})`);
  const jid = r.data.id, t0 = Date.now();
  for (;;) {
    if (cancelled()) { await call('DELETE', `/ace/${jid}`).catch(() => {}); throw new Error('annulé'); }
    if (Date.now() - t0 > timeoutMs) { await call('DELETE', `/ace/${jid}`).catch(() => {}); throw new Error('délai de génération ACE dépassé'); }
    await new Promise((x) => setTimeout(x, 1500));
    let v; try { v = await call('GET', `/ace/${jid}`, { timeout: 15000 }); } catch { continue; }
    if (v.status === 404) throw new Error('job ACE perdu sur le nœud (agent redémarré ?)');
    if (v.status !== 200) continue;
    const d = v.data || {};
    if (d.status === 'error') { await call('DELETE', `/ace/${jid}`).catch(() => {}); throw new Error(d.error || 'erreur ACE sur le nœud'); }
    onProgress(Math.min(0.95, +d.progress || 0), d.status === 'queued' ? `En attente sur « ${nodes.nameOf(n)} »` : d.stage || 'ACE : génération');
    if (d.status === 'done') return { seed: d.seed ?? null, plan: d.plan || null, jid, download: async (out) => { const x = await call('GET', `/ace/${jid}/audio`, { out, timeout: 600000 }); await call('DELETE', `/ace/${jid}`).catch(() => {}); return x; } };
  }
}

function ffprobeDuration(file) {
  return new Promise((resolve) => {
    const p = spawn(config.ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    let s = ''; p.stdout.on('data', (d) => (s += d)); p.on('error', () => resolve(null)); p.on('close', () => { const d = parseFloat(s); resolve(Number.isFinite(d) ? d : null); });
  });
}
/** Forme d'onde (crêtes 0..1, ~400 points) depuis le WAV, via ffmpeg en mono 8 kHz. */
function waveformOf(file, points = 400) {
  return new Promise((resolve) => {
    const p = spawn(config.ffmpegPath, ['-v', 'error', '-i', file, '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1']);
    const chunks = []; p.stdout.on('data', (d) => chunks.push(d)); p.on('error', () => resolve(null));
    p.on('close', () => {
      const b = Buffer.concat(chunks), n = Math.floor(b.length / 2); if (!n) return resolve(null);
      const per = Math.max(1, Math.floor(n / points)), out = [];
      for (let i = 0; i < n; i += per) { let m = 0; for (let k = i; k < Math.min(n, i + per); k++) m = Math.max(m, Math.abs(b.readInt16LE(k * 2))); out.push(+(m / 32768).toFixed(3)); }
      resolve(out);
    });
  });
}
function toWav16(src, dst) {
  return new Promise((resolve, reject) => {
    const p = spawn(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-ac', '2', '-c:a', 'pcm_s16le', dst]);
    let e = ''; p.stderr.on('data', (d) => (e += d)); p.on('error', reject); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('ffmpeg WAV : ' + (e.trim() || c)))));
  });
}

/**
 * Lance une génération ACE. Crée le morceau dans la bibliothèque (status queued) et le traite en arrière-plan.
 * Renvoie le morceau créé. Erreurs de validation / d'accès : exceptions avec status.
 */
export async function startGeneration(nodes, store, tracksDir, input, { ownerId, onDone } = {}) {
  const S = getSettings();
  if (!S.enabled) throw fail('ACE Music est désactivé (Admin › 06d).', 409, 'aceDisabled');
  const J = validateInput(input, S);
  const T = await targets(nodes, S, { fresh: true });
  let target = T.ok[0] ? { kind: 'node', n: T.ok[0].n } : null;
  if (!target && S.allowCt) { const c = await probeCt(S.ctUrl); if (c.reachable) target = { kind: 'ct' }; }
  if (!target) {
    const why = T.all.length ? T.all.map((x) => `${x.s.name} : ${x.s.reason}`).join(' ; ') : 'aucun nœud de rendu enregistré (Admin › 01)';
    throw fail(`Aucun nœud ne peut générer avec ACE Music — ${why}.${S.allowCt ? ' Service ACE du CT également indisponible.' : ''}`, 503, 'aceNoNode');
  }
  const id = crypto.randomBytes(6).toString('hex');
  const title = J.title || J.caption.split(/[\n.]/)[0].trim().slice(0, 80) || 'ACE Music';
  const t = {
    id, title, style: J.style, status: 'queued', progress: 0, stage: 'En attente (ACE Music)', error: null,
    params: { style: J.style, seed: J.seed, duration: J.duration, wav: true, engine: 21 },
    meta: { engine: 'ace', ace: { caption: J.caption, lyrics: J.lyrics || null, instrumental: J.instrumental, duration: J.duration, seed: J.seed, attribution: 'ACE Music — https://acemusic.ai' }, ...(ownerId ? { ownerId } : {}) },
    waveform: null, files: {}, seed: J.seed, variation: 0, bpm: null, key: null, scale: null, mood: null, duration: null,
    parent_id: null, render_ms: null, created_at: new Date().toISOString(), finished_at: null,
  };
  store.insert(t);
  run(nodes, store, tracksDir, id, J, target, S, onDone).catch((e) => console.error('[ace]', id, e.message));
  return store.get(id);
}

async function run(nodes, store, tracksDir, id, J, target, S, onDone) {
  const dir = path.join(tracksDir, id); fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now(), timeoutMs = S.timeoutMin * 60e3;
  const where = target.kind === 'node' ? `nœud « ${nodes.nameOf(target.n)} »` : 'CT (service ACE local)';
  const upd = (p) => { if (store.get(id)) store.update(id, p); };
  upd({ status: 'running', progress: 0.02, stage: `ACE Music sur ${where} — démarrage`, meta: { ...(store.get(id)?.meta || {}), render: { where: target.kind === 'node' ? 'node' : 'ct', node: target.kind === 'node' ? nodes.nameOf(target.n) : 'CT', nodeId: target.n?.id || null, engine: 'ace' } } });
  const raw = path.join(dir, '.ace.wav');
  try {
    const hooks = { timeoutMs, cancelled: () => !store.get(id), onProgress: (p, stage) => upd({ progress: Math.max(0.02, p), stage: `ACE Music sur ${where} — ${stage}` }) };
    const R = target.kind === 'node' ? await nodeGenerate(nodes, target.n, J, hooks) : await ctGenerate(S.ctUrl, J, hooks);
    upd({ progress: 0.96, stage: `ACE Music sur ${where} — récupération de l’audio` });
    const dl = await R.download(raw);
    if (dl.status !== 200 || !fs.existsSync(raw) || fs.statSync(raw).size < 1000) throw new Error(`téléchargement de l’audio ACE impossible (HTTP ${dl.status})`);
    const t = store.get(id); if (!t) return;
    const N = fileNames(t);
    const wav = path.join(dir, N.wav);
    await toWav16(raw, wav);
    fs.rmSync(raw, { force: true });
    const files = { wav: N.wav };
    if (fs.existsSync(path.join(dir, N.wav))) {
      const mp3 = path.join(dir, N.mp3);
      try {
        // encodeMp3FromWav lit du PCM 16 bits : conversion via ffmpeg directe si l'en-tête ne convient pas
        await new Promise((resolve, reject) => { const p = spawn(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', config.mp3Bitrate, mp3]); p.on('error', reject); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('mp3 ' + c)))); });
        files.mp3 = N.mp3;
      } catch (e) { console.error('[ace mp3]', e.message); }
    }
    const seconds = await ffprobeDuration(wav);
    const waveform = await waveformOf(wav);
    const plan = R.plan || {};
    const bpm = Number.isFinite(+plan.bpm) && +plan.bpm > 0 ? Math.round(+plan.bpm) : null;
    const now = store.get(id); if (!now) return;
    store.update(id, { status: 'done', progress: 1, stage: 'Terminé', files, waveform, duration: seconds ? +seconds.toFixed(2) : J.duration, bpm, seed: R.seed ?? J.seed,
      params: { ...now.params, seed: R.seed ?? J.seed }, render_ms: Date.now() - t0, finished_at: new Date().toISOString(),
      meta: { ...(now.meta || {}), ace: { ...(now.meta?.ace || {}), seed: R.seed ?? J.seed, plan: R.plan || null, session: R.sid || null } } });
    const after = store.get(id); const synced = syncFiles(tracksDir, after); if (synced) store.update(id, { files: synced });
    if (target.kind === 'node') nodes.record?.({ kind: 'ace', node: target.n.id, nodeName: nodes.nameOf(target.n), title: after.title, trackId: id, status: 'done', ms: Date.now() - t0 });
    if (onDone) await onDone(store.get(id));
  } catch (e) {
    fs.rmSync(raw, { force: true });
    console.error('[ace error]', id, e.message);
    upd({ status: 'error', error: 'ACE Music : ' + String(e.message).slice(0, 1500), stage: 'Erreur', finished_at: new Date().toISOString() });
    if (target.kind === 'node') nodes.record?.({ kind: 'ace', node: target.n.id, nodeName: nodes.nameOf(target.n), trackId: id, status: 'error', note: String(e.message).slice(0, 160) });
  }
}
void encodeMp3FromWav;
