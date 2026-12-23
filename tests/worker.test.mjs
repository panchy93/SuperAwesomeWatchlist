// Pruebas del Worker de Nuvio en el runtime local de Cloudflare, con Firestore simulado.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SITE, addon } from './ayuda.mjs';

const SRC = readFileSync(path.join(SITE, 'tools/nuvio-worker.js'), 'utf8');
const FEED = 'Prueba'.repeat(5) + 'x1';
const film = (i, type = 'movie') => ({ imdb: 'tt' + (1000000 + i), type, name: 'Título ' + i, year: 2000, poster: '/p' + i + '.jpg' });
const db = { docs: new Map(), down: false };
const put = (feed, v = 1) => db.docs.set('addonFeeds/' + FEED, { v, json: typeof feed === 'string' ? feed : JSON.stringify(feed) });
const A = await addon(db), get = A.get;
after(() => A.dispose());
const UNA = { lists: [{ id: 'l1', name: 'Folk horror', items: [1, 2, 3, 4, 5].map((i) => film(i)) }] };

test('manifest: una fila por lista y tipo; la mixta da dos con el mismo nombre', async () => {
  put({ lists: [...UNA.lists, { id: 'l2', name: 'Mixta', items: [film(1), film(9, 'series')] }, { id: 'l3', name: 'Series', items: [film(8, 'series')] }] });
  const r = await get(`/${FEED}/manifest.json`), j = r.json, extra = [{ name: 'skip' }];
  assert.equal(r.status, 200);
  assert.deepEqual([j.resources, j.types, j.idPrefixes], [['catalog'], ['movie', 'series'], ['tt']]);
  assert.match(j.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(j.catalogs, [{ type: 'movie', id: 'l1', name: 'Folk horror', extra }, { type: 'movie', id: 'l2', name: 'Mixta', extra }, { type: 'series', id: 'l2', name: 'Mixta', extra }, { type: 'series', id: 'l3', name: 'Series', extra }]);
  assert.deepEqual((await get(`/${FEED}/catalog/series/l2.json`)).json.metas.map((m) => m.id), ['tt1000009']);
});
test('catálogo: en orden y con el formato justo', async () => {
  put(UNA);
  const { metas } = (await get(`/${FEED}/catalog/movie/l1.json`)).json;
  assert.deepEqual(metas.map((m) => m.id), [1, 2, 3, 4, 5].map((i) => 'tt' + (1000000 + i)));
  assert.deepEqual(metas[0], { id: 'tt1000001', type: 'movie', name: 'Título 1', poster: 'https://image.tmdb.org/t/p/w342/p1.jpg', releaseInfo: '2000' });
});
test('feed que no existe o se anuló: 404', async () => {
  put(UNA); assert.equal((await get(`/${FEED}/manifest.json`)).status, 200);
  db.docs.clear(); assert.equal((await get(`/${FEED}/manifest.json`)).status, 404);
});
test('Firestore caído, sin permiso, sin red o con datos rotos: 503 sin caché, nunca una lista vacía', async () => {
  const bad = async (what) => { for (const p of ['/manifest.json', '/catalog/movie/l1.json']) { const r = await get('/' + FEED + p); assert.equal(r.status, 503, what); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('access-control-allow-origin'), '*'); assert.ok(!r.text.includes(FEED) && !r.text.includes('metas')); } };
  put(UNA);
  for (const d of [500, 503, 429, 403, 'red']) { db.down = d; await bad('caída ' + d); }
  db.down = false;
  for (const f of ['{', 'null', '{}', '{"lists":"x"}', '[]']) { put(f); await bad('datos ' + f); }
  put(UNA, 2); await bad('versión desconocida');
});
test('un código con mal formato no llega a Firestore', async () => {
  let n = 0; const has = db.docs.get; db.docs.get = function (k) { n++; return has.call(this, k); };
  for (const id of ['corto', 'x'.repeat(65), 'a'.repeat(31) + '-', '..%2F'.repeat(8)]) assert.equal((await get('/' + id + '/manifest.json')).status, 404);
  assert.equal(n, 0); db.docs.get = has;
});
test('rutas que no existen: 404 en JSON, con CORS y sin caché', async () => {
  put(UNA);
  for (const p of ['/', '/manifest.json', '/corto/manifest.json', `/${'x'.repeat(32)}/manifest.json`, `/${FEED}`, `/${FEED}/`, `/${FEED}/manifest.json/x`,
    `/${FEED}/catalog/movie/noexiste.json`, `/${FEED}/catalog/channel/l1.json`, `/${FEED}/catalog/movie/l1`, `/${FEED}/catalog/movie/l1/genre=x.json`,
    `/${FEED}/catalog/movie/l1/skip=-1.json`, `/${FEED}/catalog/movie/l1/skip=abc.json`, `/${FEED}/stream/movie/tt0070917.json`, `/${FEED}/meta/movie/tt0070917.json`,
    `/${FEED}/catalog/movie/%E0%A4%A.json`, `/${FEED}/catalog/movie/..%2F..%2Fx.json`]) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get('access-control-allow-origin'), '*', p);
    assert.equal(r.headers.get('cache-control'), 'no-store', p);
    assert.deepEqual(r.json, { error: 'not found' });
  }
});
test('métodos: OPTIONS, HEAD y el resto', async () => {
  const o = await get(`/${FEED}/manifest.json`, { method: 'OPTIONS' });
  assert.equal(o.status, 204); assert.equal(o.headers.get('access-control-allow-origin'), '*');
  const h = await get(`/${FEED}/manifest.json`, { method: 'HEAD' });
  assert.equal(h.status, 200); assert.equal(h.text, '');
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await get(`/${FEED}/manifest.json`, { method });
    assert.equal(r.status, 405); assert.equal(r.headers.get('access-control-allow-origin'), '*');
  }
});
test('caché de 30 segundos en las respuestas buenas', async () => {
  const r = await get(`/${FEED}/catalog/movie/l1.json`);
  assert.equal(r.headers.get('cache-control'), 'public, max-age=30');
});
test('paginado de a 100, en orden, y vacío al final', async () => {
  put({ lists: [{ id: 'l1', name: 'Larga', items: Array.from({ length: 230 }, (_, i) => film(i)) }] }); const g = get;
  const ids = [];
  for (const [p, n] of [['', 100], ['/skip=100', 100], ['/skip=200', 30], ['/skip=230', 0], ['/skip=9999', 0]]) {
    const r = await g(`/${FEED}/catalog/movie/l1${p}.json`), j = r.json;
    assert.equal(r.status, 200); assert.equal(j.metas.length, n, p); ids.push(...j.metas.map((m) => m.id));
  }
  assert.deepEqual(ids, Array.from({ length: 230 }, (_, i) => 'tt' + (1000000 + i)));
});
test('lista vacía: no arma fila, y pedirla da una lista vacía', async () => {
  put({ lists: [{ id: 'vacia', name: 'Vacía', items: [] }] }); const g = get;
  assert.deepEqual((await g(`/${FEED}/manifest.json`)).json.catalogs, []);
  const r = await g(`/${FEED}/catalog/movie/vacia.json`);
  assert.equal(r.status, 200); assert.deepEqual(r.json, { metas: [] });
});
test('datos maliciosos o rotos: se limpian o se descartan', async () => {
  const bad = { lists: [
    null, { id: '../x', name: 'x', items: [film(1)] }, { id: 'a b', name: 'x', items: [film(1)] }, { id: 'sinitems', name: 'x' },
    { id: 'l1', name: '<script>alert(1)</script>\u0000 Lista ' + 'z'.repeat(100), items: [
      null, 5, { imdb: 'tt1', type: 'movie', name: 'corto' }, { imdb: 'tt1234567/../x', type: 'movie', name: 'ruta' }, { imdb: 'tt1234567', type: 'channel', name: 'tipo' },
      { imdb: 'tt1234567', type: 'movie', name: {} }, { imdb: 'tt1234567', type: 'movie', name: '   ' },
      { imdb: 'tt7654321', type: 'movie', name: '<img src=x onerror=1>Peli', year: '1999; x', poster: 'https://malo.test/x.jpg', streams: ['x'], url: 'javascript:1' },
      { imdb: 'tt7654321', type: 'movie', name: 'repetida' } ] },
    { id: 'l1', name: 'id repetido', items: [film(2)] } ] };
  put(bad); const g = get;
  const man = (await g(`/${FEED}/manifest.json`)).json;
  assert.equal(man.catalogs.length, 1);
  assert.ok(man.catalogs[0].name.length <= 40 && !/[<>\u0000]/.test(man.catalogs[0].name));
  const { metas } = (await g(`/${FEED}/catalog/movie/l1.json`)).json;
  assert.deepEqual(metas, [{ id: 'tt7654321', type: 'movie', name: 'img src=x onerror=1 Peli', poster: 'https://images.metahub.space/poster/medium/tt7654321/img' }]);
});
test('topes: 40 listas y 300 títulos por lista', async () => {
  const items = Array.from({ length: 350 }, (_, i) => ({ imdb: 'tt' + (1000000 + i), type: 'movie', name: 'T' + i }));
  put({ lists: Array.from({ length: 45 }, (_, i) => ({ id: 'l' + i, name: 'L' + i, items })) }); const g = get;
  assert.equal((await g(`/${FEED}/manifest.json`)).json.catalogs.length, 40);
  assert.equal((await g(`/${FEED}/catalog/movie/l0/skip=200.json`)).json.metas.length, 100);
  assert.equal((await g(`/${FEED}/catalog/movie/l0/skip=300.json`)).json.metas.length, 0);
});
test('no escribe nada en los registros', () => { assert.ok(!/console\./.test(SRC)); });
