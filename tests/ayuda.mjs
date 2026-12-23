// Lo común a las pruebas: el sitio servido en localhost, Firebase y TMDB simulados, y el Worker de Nuvio
// corriendo en el runtime local de Cloudflare contra la misma base simulada.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const SITE = process.env.SITIO || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
export async function serve() {
  const srv = http.createServer(async (q, r) => {
    const p = decodeURIComponent(new URL(q.url, 'http://x').pathname), f = path.join(SITE, p === '/' ? 'index.html' : p);
    if (!f.startsWith(SITE) || !existsSync(f)) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); r.end(await readFile(f));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: 'http://localhost:' + srv.address().port + '/', close: () => srv.close() };
}
export const launch = () => chromium.launch({ executablePath: process.env.CHROME || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined) });

/* base de datos simulada. No aplica las reglas de Firestore (eso lo prueba reglas.test.mjs): solo falla un
   update sobre algo que no existe, y lo que se pida con «deny». */
export function makeDb() {
  const db = { docs: new Map(), log: [], deny: new Set(), down: false };
  const copy = (x) => (x === undefined ? null : JSON.parse(JSON.stringify(x)));
  const val = (old, v) => (v && v.__op === 'union' ? [...new Set([...(old || []), v.v])] : v && v.__op === 'remove' ? (old || []).filter((x) => x !== v.v) : v);
  const merge = (a, b) => { for (const k of Object.keys(b)) { const v = b[k]; if (v && typeof v === 'object' && !Array.isArray(v) && !v.__op) { a[k] = a[k] && typeof a[k] === 'object' ? a[k] : {}; merge(a[k], v); } else a[k] = val(a[k], v); } return a; };
  db.call = (op, p, a, b) => {
    if ([...db.deny].some((d) => p.startsWith(d))) return { error: 'permission-denied' };
    if (op !== 'get' && op !== 'where' && op !== 'list') db.log.push([op, p]);
    if (op === 'get') return { ok: copy(db.docs.get(p) ?? null) };
    if (op === 'set') { db.docs.set(p, merge(b && db.docs.has(p) ? db.docs.get(p) : {}, copy(a))); return { ok: null }; }
    /* como las reglas de verdad: borrar un feed que ya no está da permiso denegado */
    if (op === 'del') { if (p.startsWith('addonFeeds/') && !db.docs.has(p)) return { error: 'permission-denied' }; if (db.stuck === p) return { error: 'unavailable' }; db.docs.delete(p); return { ok: null }; }
    if (op === 'update') {
      if (!db.docs.has(p)) return { error: 'not-found' };
      const d = db.docs.get(p);
      for (const [parts, v] of a) { let n = d; for (const s of parts.slice(0, -1)) n = n[s] = n[s] || {}; n[parts.at(-1)] = val(n[parts.at(-1)], copy(v)); }
      return { ok: null };
    }
    const docs = [...db.docs].filter(([k]) => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map(([k, d]) => ({ id: k.slice(p.length + 1), data: copy(d) }));
    return { ok: op === 'list' ? docs : docs.filter((d) => (a[1] === 'array-contains' ? (d.data[a[0]] || []).includes(a[2]) : a[1] === '==' ? d.data[a[0]] === a[2] : d.data[a[0]] > a[2])) };
  };
  db.writes = (pre) => db.log.filter(([, p]) => p.startsWith(pre)).length;
  db.feeds = () => [...db.docs].filter(([k]) => k.startsWith('addonFeeds/')).map(([k, d]) => ({ id: k.slice(11), ...d, lists: JSON.parse(d.json).lists }));
  return db;
}
const MOCK = (user) => {
  const call = async (...a) => { const r = await window.__fbCall(...a); if (r.error) { const e = new Error(r.error); e.code = r.error; throw e; } return r.ok; };
  const poll = (fn, cb, err) => { let last, stop = false; (async () => { while (!stop) { try { const v = await fn(), s = JSON.stringify(v); if (s !== last && !stop) { last = s; cb(v, false); } } catch (e) { if (err) err(e); } await new Promise((r) => setTimeout(r, 60)); } })(); return () => { stop = true; }; };
  let cb0 = null;
  window.__fbMock = {
    signIn: async () => cb0(user), signOut: async () => cb0(null),
    onAuth: (cb) => { cb0 = cb; setTimeout(() => cb(localStorage.getItem('cartelera.cloudOn') ? user : null), 0); return () => {}; },
    get: (p) => call('get', p), list: (c) => call('list', c), set: (p, d, m) => call('set', p, d, !!m), update: (p, x) => call('update', p, x), del: (p) => call('del', p),
    watch: (p, cb, err) => poll(() => call('get', p), cb, err), watchWhere: (c, f, o, v, cb, err) => poll(() => call('where', c, [f, o, v]), cb, err),
    tx: async (p, fn) => { const n = fn(await call('get', p)); if (n) await call('set', p, n); return n; },
    union: (v) => ({ __op: 'union', v }), remove: (v) => ({ __op: 'remove', v })
  };
};
/* TMDB simulado: el ID de IMDb sale del de TMDB; los terminados en 99 no tienen */
export const imdbOf = (id) => (id % 100 === 99 ? null : 'tt' + (1000000 + id));
export async function device(browser, site, { db, user = { uid: 'u1', email: 'yo@prueba.test', name: 'Yo' }, model, signed = true, tmdb = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await ctx.route((u) => !u.href.startsWith(site.url), (r) => {
    const u = new URL(r.request().url());
    if (u.hostname !== 'api.themoviedb.org') return r.abort();
    tmdb.calls = (tmdb.calls || 0) + 1;
    if (tmdb.down) return r.fulfill({ status: 500, body: '{}' });
    const m = /^\/3\/(movie|tv)\/(\d+)$/.exec(u.pathname);
    if (m) return r.fulfill({ json: { id: +m[2], title: 'T' + m[2], name: 'T' + m[2], imdb_id: m[1] === 'movie' ? imdbOf(+m[2]) : undefined, external_ids: { imdb_id: imdbOf(+m[2]) }, runtime: 100 } });
    return r.fulfill({ json: /genre/.test(u.pathname) ? { genres: [{ id: 27, name: 'Terror' }, { id: 10752, name: 'Bélica' }] } : { results: [], total_pages: 1, page: 1 } });
  });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  if (db) await page.exposeFunction('__fbCall', (...a) => db.call(...a));
  await page.addInitScript(MOCK, user);
  await page.addInitScript(([m, s]) => {
    if (localStorage.getItem('listo')) return;
    localStorage.setItem('listo', '1');
    localStorage.setItem('cartelera.settings', JSON.stringify({ tmdbKey: 'x'.repeat(32) }));
    if (m) localStorage.setItem('cartelera.user', JSON.stringify(m));
    if (s) localStorage.setItem('cartelera.cloudOn', 'true');
  }, [model || null, signed]);
  await page.goto(site.url);
  if (signed && db) await page.waitForFunction(() => window.__cartelera.cloud().status === 'in');
  return { ctx, page, errors, tmdb, close: () => ctx.close() };
}
export const film = (id, type = 'movie', extra = {}) => { const k = (type === 'tv' ? 't:' : 'm:') + id; return { k, id, type, t: 'Título ' + id, ot: '', l: 'en', y: 1980 + (id % 40), g: [27], v: 7, vc: 100, pop: 1, p: '/p' + id + '.jpg', ...extra }; };
/* arma los datos de una cuenta: lists = [{ id, name, items: [film…], seeds, tags }] con lo primero como lo más reciente */
export function modelOf(lists, extra = {}) {
  const T = 1.7e12, items = {}, out = [];
  lists.forEach((l, i) => {
    const adds = {}, seeds = {};
    (l.items || []).forEach((f, j) => { adds[f.k] = T + 1e6 - j; items[f.k] = f; });
    (l.seeds || []).forEach((f, j) => { seeds[f.k] = T + j; items[f.k] = f; });
    out.push({ id: l.id, name: l.name, nameAt: T, createdAt: l.id === 'watchlist' ? 0 : T + i, deletedAt: 0, adds, rms: {}, seeds, nos: {}, tags: l.tags || {} });
  });
  if (!out.some((l) => l.id === 'watchlist')) out.unshift({ id: 'watchlist', name: 'Mi lista', nameAt: 0, createdAt: 0, deletedAt: 0, adds: {}, rms: {}, seeds: {}, nos: {}, tags: {} });
  return { v: 2, lists: out, seen: {}, unseen: {}, hidden: {}, unhidden: {}, stars: {}, items, prefs: {}, updatedAt: T, ...extra };
}
export const until = async (fn, ms = 15000, what = 'la condición') => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('No se cumplió a tiempo: ' + what); await new Promise((r) => setTimeout(r, 60)); } };
/* el Worker de Nuvio, leyendo la base simulada como si fuera Firestore */
export async function addon(db) {
  const { Miniflare, Response } = await import('miniflare');
  const mf = new Miniflare({
    modules: true, script: readFileSync(path.join(SITE, 'tools/nuvio-worker.js'), 'utf8'), compatibilityDate: '2026-07-01',
    outboundService: (req) => {
      if (db.down === 'red') throw new Error('sin red');
      if (db.down) return new Response('{"error":{}}', { status: db.down });
      const id = /\/documents\/addonFeeds\/([^/?]+)/.exec(req.url)?.[1], d = db.docs.get('addonFeeds/' + id);
      return d ? Response.json({ name: 'x', fields: { v: { integerValue: String(d.v) }, json: { stringValue: d.json } } }) : Response.json({ error: { code: 404 } }, { status: 404 });
    }
  });
  const get = async (p, init) => { const r = await mf.dispatchFetch('https://addon.test' + p, init), t = await r.text(); return { status: r.status, headers: r.headers, text: t, json: t ? JSON.parse(t) : null }; };
  return { get, dispose: () => mf.dispose() };
}
