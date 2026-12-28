// v1.22.0 — ACE Music V1 Flash : moteur optionnel réservé à l'admin, génération sur les nœuds (agent 1.22.0 → service ACE local).
// `node --import ./test/helpers/autologin.mjs test/v1220.js`
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'soundtube-v1220-'));
let fail = 0;
const check = (ok, msg) => { if (!ok) fail++; console.log(`${ok ? 'OK   ' : 'ÉCHEC'} ${msg}`); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// ---------- faux service ACE (API décrite dans docs/API.md d'ACE Music V1 Flash) ----------
function mockAce({ gpu = { vendor: 'nvidia', name: 'NVIDIA GeForce RTX (mock)', total_bytes: 16 * 2 ** 30 }, failGen = false } = {}) {
  const sessions = new Map(); const calls = [];
  const wav = path.join(tmp, 'ace-' + Math.random().toString(16).slice(2) + '.wav');
  spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=6', '-ac', '2', '-ar', '48000', wav]);
  const srv = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    calls.push({ method: req.method, url: req.url, host: req.headers.host, body: body ? JSON.parse(body) : null });
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const p = req.url.split('?')[0];
    if (p === '/api/identity') return send(200, { service: 'acemusic', version: '0.4.3', build: 'mock' });
    if (p === '/api/info') return send(200, { readiness: 'ready', busy: false, audio_backend: 'mock', audio_device: 'gpu' });
    if (p === '/api/launch') return send(200, { hardware: { gpus: [gpu] } });
    if (req.method === 'POST' && p === '/api/sessions') {
      const b = JSON.parse(body || '{}'); if (!b.caption) return send(400, { error: 'caption is required' });
      const id = [...Array(32)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
      sessions.set(id, { polls: 0, opts: { ...b, seed: b.seed ?? 1234 } });
      return send(200, { id, status: 'running', options: sessions.get(id).opts });
    }
    let m = /^\/api\/sessions\/([0-9a-f]{32})\/events$/.exec(p);
    if (m) { const s = sessions.get(m[1]); if (!s) return send(404, { error: 'unknown session or range' }); s.polls++;
      const done = s.polls >= 2;
      return send(200, { events: [{ seq: 1, event: 'status', status: 'running', seed: s.opts.seed }, { seq: 2, event: 'metadata', metadata: { bpm: 118, keyscale: 'A minor', duration: s.opts.duration } }, { seq: 3, event: 'audio', start: 0, end: done ? 288000 : 96000, sample_rate: 48000 }], status: failGen ? 'failed' : done ? 'complete' : 'running' }); }
    m = /^\/api\/sessions\/([0-9a-f]{32})\/wav$/.exec(p);
    if (m) { const b = fs.readFileSync(wav); res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': b.length }); return res.end(b); }
    m = /^\/api\/sessions\/([0-9a-f]{32})\/stop$/.exec(p);
    if (m) return send(200, { id: m[1], status: 'stopped' });
    send(404, { error: 'not found' });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, port: srv.address().port, calls, sessions })));
}

const { startAgent } = await import('../node-agent/agent.mjs');
const acePc = await mockAce();
const aceMac = await mockAce({ gpu: { vendor: 'apple', name: 'Apple M4', total_bytes: 16 * 2 ** 30 } });
const TOKEN = 'node-token-test';
const mkAgent = async (acePort, name) => { const a = startAgent({ port: 0, host: '127.0.0.1', token: TOKEN, name, discovery: false, workDir: fs.mkdtempSync(path.join(tmp, 'agent-')), aceUrl: `http://127.0.0.1:${acePort}`, quiet: true }); const port = await a.ready; return { a, port }; };
const pc = await mkAgent(acePc.port, 'PC-mock');
const dead = await mkAgent(await freePort(), 'Mac-sans-ACE');

// ---------- agent : santé + jeton ----------
{
  const h = await (await fetch(`http://127.0.0.1:${pc.port}/health`, { headers: { authorization: 'Bearer ' + TOKEN } })).json();
  for (let i = 0; i < 20 && !h.ace?.reachable; i++) { await sleep(200); Object.assign(h, await (await fetch(`http://127.0.0.1:${pc.port}/health`, { headers: { authorization: 'Bearer ' + TOKEN } })).json()); }
  check(h.ace && h.ace.protocol === 1 && h.ace.reachable && h.ace.ready && h.ace.version === '0.4.3', `agent : /health.ace joignable et prêt (${JSON.stringify(h.ace)})`);
  check(h.ace?.gpu?.vendor === 'nvidia', 'agent : GPU ACE remonté (nvidia)');
  const r = await fetch(`http://127.0.0.1:${pc.port}/ace`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check(r.status === 401, `agent : POST /ace sans jeton → 401 (${r.status})`);
  const d = await (await fetch(`http://127.0.0.1:${dead.port}/ace`, { headers: { authorization: 'Bearer ' + TOKEN } })).json();
  check(d.reachable === false && /injoignable/.test(d.error || ''), `agent sans service ACE : ${d.error}`);
}

// ---------- serveur soundtube ----------
const data = path.join(tmp, 'data'); fs.mkdirSync(data);
const port = await freePort();
const srv = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env: { ...process.env, SOUNDTUBE_DATA_DIR: data, SOUNDTUBE_PORT: String(port), SOUNDTUBE_YT_TRANSPORT: 'mock' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
const B = `http://127.0.0.1:${port}`;
for (let i = 0; i < 80; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch {} await sleep(250); }
const j = async (method, u, body, headers = {}) => { const r = await fetch(B + u, { method, redirect: 'manual', headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); const ct = r.headers.get('content-type') || ''; return { status: r.status, d: ct.includes('json') ? await r.json().catch(() => ({})) : null }; };
const ANON = { cookie: 'visitor=1' };
const waitDone = async (id, H = {}) => { for (let i = 0; i < 400; i++) { const r = await j('GET', '/api/jobs/' + id, undefined, H); if (r.d?.status === 'done' || r.d?.status === 'error') return r.d; await sleep(250); } return null; };
try {
  let r = await j('GET', '/api/admin/ace');
  check(r.status === 200 && r.d.settings.enabled === false && r.d.settings.instrumental === true && r.d.settings.allowCt === false && r.d.settings.ctUrl === 'http://127.0.0.1:23765', `GET /api/admin/ace : désactivé par défaut, instrumental, CT local désactivé (${JSON.stringify(r.d.settings)})`);
  r = await j('GET', '/api/ace');
  check(r.status === 200 && r.d.enabled === false, 'GET /api/ace : moteur ACE non proposé tant que désactivé');
  r = await j('POST', '/api/ace/generate', { caption: 'deep house' });
  check(r.status === 409, `génération ACE désactivée → 409 (${r.status})`);

  // nœuds : Mac sans ACE d'abord dans la liste, PC avec ACE
  r = await j('POST', '/api/admin/nodes', { url: `http://127.0.0.1:${dead.port}`, name: 'Mac-sans-ACE', token: TOKEN });
  check(r.status === 200 || r.status === 201, `nœud Mac ajouté (${r.status})`);
  r = await j('POST', '/api/admin/nodes', { url: `http://127.0.0.1:${pc.port}`, name: 'PC-mock', token: TOKEN });
  check(r.status === 200 || r.status === 201, `nœud PC ajouté (${r.status})`);
  r = await j('PUT', '/api/admin/ace', { enabled: true, duration: 30 });
  check(r.status === 200 && r.d.settings.enabled === true && r.d.settings.duration === 30, 'PUT /api/admin/ace : activé, durée 30 s');
  check(fs.existsSync(path.join(data, 'ace.json')), 'réglages dans le dossier de données (ace.json)');
  r = await j('PUT', '/api/admin/ace', { duration: 900 });
  check(r.status === 400, `durée par défaut > 600 → 400 (${r.status})`);
  r = await j('POST', '/api/admin/ace/test');
  const npc = r.d.nodes.find((n) => n.name === 'PC-mock'), nmac = r.d.nodes.find((n) => n.name === 'Mac-sans-ACE');
  check(npc?.available === true && npc.gpu?.vendor === 'nvidia' && nmac?.available === false && /injoignable/.test(nmac.reason || ''), `test : PC disponible (GPU ${npc?.gpu?.name}), Mac sans ACE : ${nmac?.reason}`);
  check(r.d.chosen?.name === 'PC-mock', `nœud choisi : ${r.d.chosen?.name}`);

  // droits
  r = await j('POST', '/api/admin/auth/users', { username: 'createur', password: 'createur-pass-12345', role: 'creator' });
  const lr = await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'x=1' }, body: JSON.stringify({ username: 'createur', password: 'createur-pass-12345' }) });
  const lj = await lr.json().catch(() => ({}));
  const CR = { cookie: lr.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': lj.csrf || lr.headers.get('x-csrf-token') || '' };
  r = await j('GET', '/api/ace', undefined, CR);
  check(r.status === 200 && r.d.enabled === false, 'creator : ACE non proposé');
  r = await j('POST', '/api/ace/generate', { caption: 'x' }, CR);
  check(r.status === 403, `creator : POST /api/ace/generate → 403 (${r.status})`);
  r = await j('POST', '/api/ace/generate', { caption: 'x' }, ANON);
  check(r.status === 401, `visiteur : POST /api/ace/generate → 401 (${r.status})`);
  r = await j('GET', '/api/admin/ace', undefined, CR);
  check(r.status === 403, `creator : GET /api/admin/ace → 403 (${r.status})`);
  r = await j('GET', '/api/admin/ace', undefined, ANON);
  check([302, 401, 403].includes(r.status), `visiteur : GET /api/admin/ace refusé (${r.status})`);
  r = await j('GET', '/api/admin/ace', undefined, { cookie: 'x=1', 'x-forwarded-for': '203.0.113.9' });
  check(r.status === 404, `depuis Internet : /api/admin/ace → 404 (${r.status})`);

  // génération
  r = await j('POST', '/api/ace/generate', { caption: 'deep house française, basse ronde', duration: 6, seed: 42, instrumental: true, title: 'Essai ACE' });
  check(r.status === 202 && r.d.meta?.engine === 'ace', `admin : génération ACE acceptée (${r.status})`);
  const d = await waitDone(r.d.id);
  check(d?.status === 'done', `morceau ACE terminé (${d?.status}${d?.error ? ' : ' + d.error : ''})`);
  check(d?.meta?.engine === 'ace' && d.meta.ace?.seed === 42 && d.meta.render?.node === 'PC-mock' && d.bpm === 118, `métadonnées : engine ace, graine 42, nœud PC-mock, BPM du plan (${JSON.stringify({ e: d?.meta?.engine, s: d?.meta?.ace?.seed, n: d?.meta?.render?.node, bpm: d?.bpm })})`);
  check(d?.files?.wav && d.files.mp3 && Math.abs(d.duration - 6) < 0.3 && Array.isArray(d.waveform) && d.waveform.length > 10, `fichiers WAV + MP3, durée ${d?.duration}s, forme d'onde`);
  const sent = acePc.calls.find((c) => c.method === 'POST' && c.url === '/api/sessions');
  check(sent && sent.body.caption === 'deep house française, basse ronde' && sent.body.lyrics === '' && sent.body.duration === 6 && sent.body.seed === 42, `ACE a reçu caption, lyrics vide (instrumental), durée, graine (${JSON.stringify(sent?.body)})`);
  check(d?.meta?.ownerId, 'propriétaire = admin');
  const mp3 = await fetch(`${B}/api/tracks/${d.id}/audio.mp3`);
  check(mp3.status === 200, `lecture MP3 du morceau ACE (${mp3.status})`);
  r = await j('POST', '/api/ace/generate', { caption: '' });
  check(r.status === 400, `description vide → 400 (${r.status})`);
  r = await j('POST', '/api/ace/generate', { caption: 'x', duration: 601 });
  check(r.status === 400, `durée 601 s → 400 (${r.status})`);

  // paroles
  r = await j('POST', '/api/ace/generate', { caption: 'chanson pop', instrumental: false, lyrics: '[Verse]\nBonjour', duration: 6 });
  await waitDone(r.d.id);
  const last = acePc.calls.filter((c) => c.method === 'POST' && c.url === '/api/sessions').pop();
  check(last?.body.lyrics === '[Verse]\nBonjour', 'paroles transmises quand instrumental est décoché');

  // préférence Mac puis priorité NVIDIA
  // aucun nœud ACE → message clair
  await j('PATCH', '/api/admin/nodes/' + npc.id, { enabled: false });
  r = await j('POST', '/api/ace/generate', { caption: 'test' });
  check(r.status === 503 && /Aucun nœud/.test(r.d.error || '') && /Mac-sans-ACE/.test(r.d.error || ''), `aucun nœud ACE → 503 clair (${r.status} : ${r.d?.error})`);
  const h = await j('GET', '/api/health');
  check(h.status === 200 && h.d.ok, 'le reste de l’application fonctionne sans ACE');
  const g = await j('POST', '/api/generate', { style: 'house', seed: 3, duration: 20 });
  console.log('generate', g.status, JSON.stringify(g.d).slice(0,300)); const dg = await waitDone(g.d.id);
  check(dg?.status === 'done' && dg.meta?.engine !== 'ace', `moteur soundtube inchangé (${dg?.status} ${dg?.error || ''})`);
} catch (e) { fail++; console.log('ÉCHEC exception', e); }
finally {
  srv.kill(); await pc.a.close(); await dead.a.close(); acePc.srv.close(); aceMac.srv.close();
}
if (fail) { console.log('\n--- journal serveur ---\n' + log.slice(-3000)); }
console.log(fail ? `\nv1.22.0 : ${fail} échec(s)` : '\nv1.22.0 : tout est OK');
process.exit(fail ? 1 : 0);
