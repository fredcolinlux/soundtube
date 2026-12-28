// v1.22.0 — ACE Music V1 Flash sur le nœud de rendu (PC Windows RTX / Mac mini). Le CT envoie un job ACE (description,
// paroles, durée, graine) avec le jeton du nœud ; l'agent appelle le service ACE LOCAL (http://127.0.0.1:23765 par défaut,
// ACE n'écoute que sur la boucle locale), suit la génération, récupère le WAV et le tient prêt pour le CT.
// Réglages (config.json ou environnement) : ace (true/false), aceUrl (service ACE local).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ACE_PROTOCOL = 1;
export const ACE_MAX_SEC = 600;
const ID_RE = /^[0-9a-f]{32}$/;

export function createAce(cfg, log = () => {}) {
  const base = String(cfg.aceUrl || 'http://127.0.0.1:23765').replace(/\/+$/, '');
  const jobs = new Map();
  let probe = { checkedAt: 0, reachable: false, ready: false, readiness: null, version: null, gpu: null, device: null, backend: null, error: null };
  let probing = null, busy = false;
  const queue = [];

  async function j(method, p, body, timeout = 8000) {
    const r = await fetch(base + p, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    const txt = await r.text(); let data = null; try { data = JSON.parse(txt); } catch { data = { raw: txt.slice(0, 200) }; }
    return { status: r.status, data };
  }

  async function doProbe() {
    const out = { checkedAt: Date.now(), reachable: false, ready: false, readiness: null, version: null, gpu: null, device: null, backend: null, error: null };
    try {
      const id = await j('GET', '/api/identity', undefined, 3000);
      if (id.status === 403) throw new Error('ACE refuse la requête (403, en-tête Host) : l’URL ACE du nœud doit être locale (127.0.0.1)');
      if (id.status !== 200 || id.data?.service !== 'acemusic') throw new Error(`réponse inattendue du port ACE (HTTP ${id.status})`);
      out.reachable = true; out.version = id.data.version || null;
      const info = await j('GET', '/api/info', undefined, 4000);
      if (info.status === 200) { out.readiness = info.data?.readiness || null; out.ready = out.readiness === 'ready'; out.device = info.data?.audio_device || null; out.backend = info.data?.audio_backend || null; out.busy = !!info.data?.busy; }
      try {
        const l = await j('GET', '/api/launch', undefined, 4000);
        const g = l.data?.hardware?.gpus?.[0];
        if (g) out.gpu = { vendor: g.vendor || null, name: g.name || null, memGB: g.total_bytes ? +(g.total_bytes / 2 ** 30).toFixed(1) : null };
        else if (l.data?.hardware) out.gpu = { vendor: null, name: l.data.hardware.device || 'processeur', memGB: null };
      } catch {}
      if (!out.ready) out.error = out.readiness === 'warming' ? 'modèles ACE en cours de chargement' : out.readiness === 'cold' ? 'modèles ACE pas encore chargés' : out.readiness === 'failed' ? 'chargement des modèles ACE en échec' : `état ACE : ${out.readiness || 'inconnu'}`;
    } catch (e) {
      out.error = /fetch failed|ECONNREFUSED|abort|timeout/i.test(String(e.cause?.code || e.name || e.message)) ? `service ACE injoignable sur ${base} (installé et démarré ? « acemusic service start »)` : String(e.message).slice(0, 200);
    }
    probe = out; return out;
  }
  function refresh(maxAge = 10000) {
    if (Date.now() - probe.checkedAt < maxAge) return Promise.resolve(probe);
    if (!probing) probing = doProbe().finally(() => { probing = null; });
    return probing;
  }
  if (cfg.ace !== false) refresh(0);

  const health = () => ({
    protocol: ACE_PROTOCOL, enabled: cfg.ace !== false, url: base, platform: process.platform, arch: process.arch,
    ...(cfg.ace === false ? { reachable: false, ready: false, error: 'ACE désactivé dans la configuration de l’agent (ace: false)' } : probe),
    checkedAt: probe.checkedAt ? new Date(probe.checkedAt).toISOString() : null,
    running: [...jobs.values()].filter((x) => x.status === 'running').length, queued: queue.length,
  });

  const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
  function create(b = {}) {
    if (cfg.ace === false) throw bad('ACE désactivé sur ce nœud', 503);
    const caption = String(b.caption || '').trim();
    if (!caption) throw bad('description (caption) requise');
    if (caption.length > 2000) throw bad('description trop longue (2000 caractères max.)');
    const lyrics = b.instrumental === false ? String(b.lyrics || '').slice(0, 6000) : '';
    let duration = b.duration == null || b.duration === '' ? null : Math.round(+b.duration);
    if (duration != null && (!Number.isFinite(duration) || duration < 5 || duration > ACE_MAX_SEC)) throw bad(`durée ACE : entre 5 et ${ACE_MAX_SEC} secondes`);
    let seed = b.seed == null || b.seed === '' ? null : Math.floor(+b.seed);
    if (seed != null && (!Number.isFinite(seed) || seed < 0 || seed > 2 ** 31 - 1)) throw bad('graine invalide');
    const id = crypto.randomBytes(8).toString('hex'), dir = path.join(cfg.workDir, 'ace-' + id); fs.mkdirSync(dir, { recursive: true });
    const job = { id, dir, caption, lyrics, duration, seed, status: 'queued', progress: 0, stage: 'En attente sur le nœud', error: null, session: null, createdAt: Date.now(), endedAt: null, size: null, cancelled: false };
    jobs.set(id, job); queue.push(job); pump();
    log(`[ace ${id}] créé (${duration ?? 'auto'} s${seed != null ? ', graine ' + seed : ''})`);
    return job;
  }

  function pump() {
    if (busy) return; const job = queue.shift(); if (!job) return;
    if (job.cancelled) { pump(); return; }
    busy = true; job.status = 'running'; job.startedAt = Date.now();
    run(job).catch((e) => { if (!job.cancelled) { job.status = 'error'; job.error = String(e.message).slice(0, 800); log(`[ace ${job.id}] erreur : ${job.error}`); } })
      .finally(() => { busy = false; job.endedAt = Date.now(); pump(); });
  }

  async function run(job) {
    const p = await refresh(3000);
    if (!p.reachable) throw new Error(p.error || 'service ACE injoignable');
    if (!p.ready && p.readiness === 'cold') { try { await j('POST', '/api/model/wake', {}); } catch {} }
    for (let i = 0; i < 120 && !probe.ready; i++) { job.stage = 'ACE : chargement des modèles'; await new Promise((r) => setTimeout(r, 2000)); await refresh(0); if (probe.readiness === 'failed') break; if (job.cancelled) return; }
    if (!probe.ready) throw new Error(probe.error || 'modèles ACE non prêts');
    const body = { caption: job.caption, lyrics: job.lyrics };
    if (job.duration != null) body.duration = job.duration;
    if (job.seed != null) body.seed = job.seed;
    let r = await j('POST', '/api/sessions', body, 30000);
    if (r.status === 503) { await new Promise((x) => setTimeout(x, 5000)); r = await j('POST', '/api/sessions', body, 30000); }
    if (r.status !== 200 && r.status !== 201 && r.status !== 202) throw new Error(`ACE a refusé la demande (HTTP ${r.status}) : ${r.data?.error || ''}`.trim());
    const sid = String(r.data?.id || ''); if (!ID_RE.test(sid)) throw new Error('ACE : identifiant de morceau inattendu');
    job.session = sid; if (r.data?.options?.seed != null) job.aceSeed = r.data.options.seed;
    job.stage = r.data?.status === 'queued' ? 'ACE : en file' : 'ACE : génération';
    let since = 0, audioEnd = 0, lastErr = null;
    const t0 = Date.now(), limit = Math.max(20 * 60e3, (job.duration || 300) * 20 * 1000);
    for (;;) {
      if (job.cancelled) { try { await j('POST', `/api/sessions/${sid}/stop`, {}); } catch {} return; }
      if (Date.now() - t0 > limit) { try { await j('POST', `/api/sessions/${sid}/stop`, {}); } catch {} throw new Error('ACE : délai de génération dépassé'); }
      await new Promise((x) => setTimeout(x, 1500));
      let ev;
      try { ev = await j('GET', `/api/sessions/${sid}/events?since=${since}&progress=1`, undefined, 15000); } catch (e) { lastErr = e; continue; }
      if (ev.status !== 200) { if (ev.status >= 500) continue; throw new Error(`ACE : suivi impossible (HTTP ${ev.status}) ${ev.data?.error || ''}`); }
      for (const e of ev.data?.events || []) {
        since = Math.max(since, e.seq || 0);
        if (e.event === 'audio' && e.end) audioEnd = Math.max(audioEnd, e.end);
        if (e.event === 'metadata' && e.metadata) job.plan = { bpm: e.metadata.bpm ?? null, keyscale: e.metadata.keyscale ?? null, timesignature: e.metadata.timesignature ?? null, duration: e.metadata.duration ?? null, language: e.metadata.language ?? null };
        if (e.event === 'status' && e.seed != null) job.aceSeed = e.seed;
        if (e.event === 'error') job.aceError = String(e.message || '').slice(0, 300);
      }
      const st = ev.data?.status;
      const pr = ev.data?.progress;
      const target = job.duration || job.plan?.duration || null;
      if (target && audioEnd) job.progress = Math.min(0.95, audioEnd / 48000 / target);
      else if (pr && pr.total) job.progress = Math.min(0.95, 0.1 + 0.85 * (pr.current / pr.total));
      job.stage = st === 'queued' ? 'ACE : en file' : `ACE : génération${audioEnd ? ' · ' + Math.round(audioEnd / 48000) + ' s' : ''}`;
      if (st === 'complete' || st === 'stopped') break;
      if (st === 'failed') throw new Error('ACE : génération en échec' + (job.aceError ? ' — ' + job.aceError : ''));
      if (st === 'paused') throw new Error('ACE : génération mise en pause sur le nœud');
    }
    void lastErr;
    job.stage = 'ACE : récupération de l’audio'; job.progress = 0.96;
    const res = await fetch(`${base}/api/sessions/${sid}/wav`, { signal: AbortSignal.timeout(10 * 60e3) });
    if (res.status !== 200) throw new Error(`ACE : téléchargement du WAV impossible (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000 || buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('ACE : fichier audio invalide');
    fs.writeFileSync(path.join(job.dir, 'out.wav'), buf);
    job.size = buf.length; job.status = 'done'; job.progress = 1; job.stage = 'Terminé';
    log(`[ace ${job.id}] terminé en ${((Date.now() - job.startedAt) / 1000).toFixed(1)} s (${(buf.length / 1e6).toFixed(1)} Mo)`);
  }

  const view = (job) => ({ id: job.id, status: job.status, progress: +(+job.progress || 0).toFixed(3), stage: job.stage, error: job.error, size: job.size, seed: job.aceSeed ?? job.seed ?? null, plan: job.plan || null, position: queue.indexOf(job) });
  function drop(job) {
    job.cancelled = true;
    const i = queue.indexOf(job); if (i >= 0) queue.splice(i, 1);
    if (job.session && job.status === 'running') j('POST', `/api/sessions/${job.session}/stop`, {}).catch(() => {});
    jobs.delete(job.id); setTimeout(() => fs.rmSync(job.dir, { recursive: true, force: true }), 500);
  }
  const gc = () => { for (const x of jobs.values()) if (Date.now() - (x.endedAt || x.createdAt) > 3 * 3600e3 && x.status !== 'running' && x.status !== 'queued') drop(x); };
  return { jobs, health, refresh, create, view, drop, gc, base };
}
