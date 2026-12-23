// «Ver en Nuvio» de punta a punta: la app (Firebase y TMDB simulados) publica, y el Worker de verdad lee.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, makeDb, device, film, modelOf, until, addon, imdbOf } from './ayuda.mjs';
let site, br; before(async () => { site = await serve(); br = await launch(); }); after(async () => { await br.close(); site.close(); });
const F = (a, n, type) => Array.from({ length: n }, (_, i) => film(a + i, type));
const perfil = async (p) => { await p.evaluate(() => { window.__cartelera.state.ui.view = 'profile'; window.__cartelera.refresh(); }); };
const activar = async (d, db) => { await perfil(d.page); await until(() => d.page.evaluate(() => window.__cartelera.nuvio().loaded && window.__cartelera.nuvio().sharedReady)); await d.page.click('#pfNuvio [data-pf="nvon"]'); await d.page.waitForSelector('#nvLink'); return db.feeds()[0]; };
const quieto = (d) => until(() => d.page.evaluate(() => { const n = window.__cartelera.nuvio(); return !n.busy && !n.timer && n.remote !== undefined; }));
const chip = (id) => `#pfNuvio [data-pf="nvlist"][data-v="${id}"]`;
const ids = (l) => l.items.map((i) => i.imdb);
/* un cambio hecho como lo hace una persona: desde la grilla de la lista */
const verLista = (p, id) => p.evaluate((i) => { const s = window.__cartelera.state; s.ui.view = 'lists'; s.ui.list = i; s.f.hideSeen = false; window.__cartelera.refresh(); }, id);
const alternar = async (p, lista, enLista) => { await p.click(`#grid .card[data-k="${enLista}"] [data-act="lists"]`); await p.click(`#menuItems [data-mlist="${lista}"]`); await p.keyboard.press('Escape'); };

test('criterios 1, 2 y 5: 12 pelis en el orden de la app; sumar una llega al Worker; una mixta da dos filas', async () => {
  const db = makeDb(), A = await addon(db), doce = F(100, 12), d = await device(br, site, { db, model: modelOf([{ id: 'watchlist', name: 'Mi lista', items: [film(300)] }, { id: 'l1', name: 'Folk horror', items: doce }]) }), p = d.page;
  const feed = await activar(d, db);
  assert.match(feed.id, /^[A-Za-z0-9]{32,64}$/);
  assert.equal(await p.inputValue('#nvLink'), `https://watchlisto-addon.pfiguerero.workers.dev/${feed.id}/manifest.json`);
  assert.deepEqual(Object.keys(db.docs.get('addonFeeds/' + feed.id)).sort(), ['json', 'owner', 'updatedAt', 'v']);
  assert.equal(db.docs.get('users/u1/private/nuvio').feedId, feed.id);
  let man = (await A.get(`/${feed.id}/manifest.json`)).json;
  assert.deepEqual(man.catalogs.map((c) => [c.type, c.id, c.name]), [['movie', 'watchlist', 'Mi lista'], ['movie', 'l1', 'Folk horror']]);
  await verLista(p, 'l1');
  const enApp = await p.$$eval('#grid .card[data-k]', (c) => c.map((x) => +x.dataset.k.slice(2)));
  let metas = (await A.get(`/${feed.id}/catalog/movie/l1.json`)).json.metas;
  assert.equal(metas.length, 12); assert.deepEqual(metas.map((m) => m.id), enApp.map(imdbOf));
  assert.deepEqual(metas[0], { id: imdbOf(100), type: 'movie', name: 'Título 100', poster: 'https://image.tmdb.org/t/p/w342/p100.jpg', releaseInfo: String(1980 + 100 % 40) });
  /* sumar: desde Mi lista, la 300 a Folk horror */
  await verLista(p, 'watchlist'); const t0 = Date.now(); await alternar(p, 'l1', 'm:300');
  await until(async () => (await A.get(`/${feed.id}/catalog/movie/l1.json`)).json.metas.length === 13);
  const seg = (Date.now() - t0) / 1000; assert.ok(seg < 15, 'tardó ' + seg); console.log('  sumar una peli → Worker: ' + seg.toFixed(1) + ' s (sin contar la caché de 30 s de Cloudflare)');
  metas = (await A.get(`/${feed.id}/catalog/movie/l1.json`)).json.metas; assert.equal(metas[0].id, imdbOf(300), 'la última que sumaste va primero');
  /* mixta */
  await p.evaluate((s) => { window.__cartelera.state.user.lists[0].adds[s.k] = Date.now(); window.__cartelera.state.user.items[s.k] = s; }, film(500, 'tv')); await verLista(p, 'watchlist'); await alternar(p, 'l1', 'm:300');
  await until(() => db.feeds()[0].lists[0].items.length === 2);
  man = (await A.get(`/${feed.id}/manifest.json`)).json;
  assert.deepEqual(man.catalogs.filter((c) => c.id === 'watchlist').map((c) => [c.type, c.name]), [['movie', 'Mi lista'], ['series', 'Mi lista']]);
  assert.deepEqual((await A.get(`/${feed.id}/catalog/series/watchlist.json`)).json.metas.map((m) => m.id), [imdbOf(500)]);
  assert.deepEqual(d.errors, []); await d.close(); await A.dispose();
});
test('criterio 6: apagar una lista la saca del feed, y otro dispositivo usa el mismo link', async () => {
  const db = makeDb(), A = await addon(db), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 3) }, { id: 'l2', name: 'Dos', items: F(20, 3) }]) }), p = d.page;
  const feed = await activar(d, db);
  await p.click(chip('l2')); await until(() => db.feeds()[0].lists.every((l) => l.id !== 'l2'));
  assert.equal((await A.get(`/${feed.id}/catalog/movie/l2.json`)).status, 404);
  assert.ok(!JSON.stringify((await A.get(`/${feed.id}/manifest.json`)).json).includes('Dos'));
  const e = await device(br, site, { db }); await perfil(e.page); await e.page.waitForSelector('#nvLink');
  assert.ok((await e.page.inputValue('#nvLink')).includes(feed.id)); assert.equal(await e.page.getAttribute(chip('l2'), 'aria-pressed'), 'false');
  await e.page.click(chip('l2')); await until(() => db.feeds()[0].lists.some((l) => l.id === 'l2'));
  await until(async () => (await p.getAttribute(chip('l2'), 'aria-pressed')) === 'true');
  assert.equal(db.feeds().length, 1); assert.deepEqual([...d.errors, ...e.errors], []); await d.close(); await e.close(); await A.dispose();
});
test('no publica si nada cambió, y el feed no lleva nada privado', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 3) }], { seen: { 'm:11': 1.7e12 }, stars: { 'm:11': { n: 5, at: 1.7e12 } } }) }), p = d.page;
  const feed = await activar(d, db); await quieto(d);
  assert.deepEqual(ids(feed.lists[1]), [10, 11, 12].map(imdbOf), 'las vistas también van');
  const n = db.writes('addonFeeds/'); await verLista(p, 'l1'); await p.click('#grid .card[data-k="m:12"] [data-act="seen"]');
  await until(() => p.evaluate(() => window.__cartelera.nuvio().timer)); await quieto(d); assert.equal(db.writes('addonFeeds/'), n);
  const raw = db.docs.get('addonFeeds/' + feed.id).json; for (const x of ['prueba.test', 'Yo', 'seen', 'stars', 'u1']) assert.ok(!raw.includes(x), x);
  assert.deepEqual([...new Set(feed.lists.flatMap((l) => l.items.flatMap(Object.keys)))].sort(), ['imdb', 'name', 'poster', 'type', 'year']);
  const exp = await p.evaluate(() => JSON.stringify(window.__cartelera.state.user) + JSON.stringify(localStorage)); assert.ok(!exp.includes(feed.id), 'el link no queda en lo que se exporta');
  await d.close();
});
test('festival: base primero, sin lo oculto ni lo que saca el rumbo, igual que en la app', async () => {
  const guerra = film(43, 'movie', { g: [10752] }), base = film(40, 'movie', { g: [27, 10752] });
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'f1', name: 'Festi', seeds: [base], items: [film(41), film(42), guerra], tags: { 's:belico': { v: -1, at: 1.7e12 } } }], { hidden: { 'm:42': 1.7e12 }, seen: { 'm:41': 1.7e12, 'm:40': 1.7e12 } }) });
  const feed = await activar(d, db); await verLista(d.page, 'f1');
  const enApp = await d.page.$$eval('#grid .card[data-k]', (c) => c.map((x) => +x.dataset.k.slice(2)));
  assert.deepEqual(enApp, [40, 41]); assert.deepEqual(ids(feed.lists[1]), enApp.map(imdbOf)); assert.deepEqual(d.errors, []); await d.close();
});
test('sin ID de IMDb se omite y se avisa; si TMDB falla no se publica a medias', async () => {
  const db = makeDb(), tmdb = {}, d = await device(br, site, { db, tmdb, model: modelOf([{ id: 'l1', name: 'Una', items: [film(10), film(99), film(12)] }]) }), p = d.page;
  const feed = await activar(d, db); assert.deepEqual(ids(feed.lists[1]), [10, 12].map(imdbOf));
  await until(async () => /1 título sin ID de IMDb no se muestra/.test(await p.textContent('#pfNuvio')));
  await quieto(d); const n = db.writes('addonFeeds/'); tmdb.down = true;
  await p.evaluate((f) => { window.__cartelera.state.user.items[f.k] = f; window.__cartelera.state.user.lists[1].adds[f.k] = Date.now(); }, film(77)); await p.click(chip('watchlist'));
  await until(async () => /TMDB no me dio todos los datos/.test(await p.textContent('#pfNuvio')));
  assert.equal(db.writes('addonFeeds/'), n); assert.deepEqual(ids(db.feeds()[0].lists[1]), [10, 12].map(imdbOf));
  tmdb.down = false; await p.click(chip('watchlist')); await until(() => ids(db.feeds()[0].lists[1]).includes(imdbOf(77))); await d.close();
});
test('compartidas: las que creaste van, las ajenas no; compartir una lista no la saca de la tele', async () => {
  const db = makeDb(), T = 1.7e12, sh = (id, owner, f) => db.docs.set('lists/' + id, { name: id, nameAt: T, createdAt: T, deletedAt: 0, owner, members: ['u1', 'u2'], memberNames: {}, adds: { [f.k]: T }, rms: {}, seeds: {}, nos: {}, tags: {}, items: { [f.k]: f } });
  sh('mia', 'u1', film(61)); sh('ajena', 'u2', film(62));
  const d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 2) }, { id: 'l2', name: 'Apagada', items: F(20, 2) }]) }), p = d.page;
  const feed = await activar(d, db); assert.deepEqual(feed.lists.map((l) => l.id), ['watchlist', 'l1', 'l2', 'mia']);
  await p.click(chip('ajena')); await until(() => db.feeds()[0].lists.some((l) => l.id === 'ajena')); assert.deepEqual(ids(db.feeds()[0].lists.at(-1)), [imdbOf(62)]);
  await p.click(chip('l2')); await until(() => db.feeds()[0].lists.every((l) => l.id !== 'l2'));
  for (const id of ['l1', 'l2']) await p.evaluate((i) => window.__cartelera.shareList(window.__cartelera.state.user.lists.find((l) => l.id === i), ['u2']), id);
  await until(() => { const n = db.feeds()[0].lists.map((l) => l.name); return n.includes('Una') && db.feeds()[0].lists.every((l) => l.id !== 'l1'); });
  await quieto(d); assert.ok(db.feeds()[0].lists.every((l) => l.name !== 'Apagada')); assert.deepEqual(d.errors, []); await d.close();
});
test('si el link se anuló desde otro lado, no lo revive', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 2) }]) }), p = d.page;
  await activar(d, db); await quieto(d);
  db.docs.delete('addonFeeds/' + db.feeds()[0].id); await p.click(chip('l1'));
  await until(async () => /ya no existe/.test(await p.textContent('#pfNuvio'))); assert.equal(db.feeds().length, 0); await d.close();
});
test('topes: más de 300 títulos avisa y no publica a medias', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Chica', items: F(100, 2) }, { id: 'l2', name: 'Enorme', items: F(1000, 301) }]) }), p = d.page;
  await perfil(p); await until(() => p.evaluate(() => window.__cartelera.nuvio().sharedReady)); await p.click('#pfNuvio [data-pf="nvon"]');
  await until(async () => /«Enorme» tiene 301 títulos/.test(await p.textContent('#pfNuvio'))); assert.equal(db.feeds().length, 0); assert.ok(!db.docs.has('users/u1/private/nuvio')); await d.close();
});
test('al dejar la app sale enseguida, y sin conexión espera a que vuelva', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'watchlist', items: [film(300)] , name: 'Mi lista' }, { id: 'l1', name: 'Una', items: F(10, 2) }]) }), p = d.page;
  await activar(d, db); await quieto(d); await verLista(p, 'watchlist'); await alternar(p, 'l1', 'm:300');
  const t = Date.now(); await p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await until(() => db.feeds()[0].lists[1].items.length === 3); assert.ok(Date.now() - t < 2500, 'tardó ' + (Date.now() - t));
  await p.evaluate(() => Object.defineProperty(document, 'hidden', { value: false, configurable: true })); await quieto(d);
  await p.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })); await alternar(p, 'l1', 'm:300');
  await until(() => p.evaluate(() => /Sin conexión/.test(window.__cartelera.nuvio().err))); assert.equal(db.feeds()[0].lists[1].items.length, 3);
  await p.evaluate(() => { Object.defineProperty(navigator, 'onLine', { value: true, configurable: true }); window.dispatchEvent(new Event('online')); });
  await until(() => db.feeds()[0].lists[1].items.length === 2); await d.close();
});
test('quien no lo activa no nota nada; sin cuenta no aparece; sin las reglas nuevas, lo dice', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 2) }]) });
  await verLista(d.page, 'l1'); await d.page.click('#grid .card [data-act="seen"]'); await new Promise((r) => setTimeout(r, 6000));
  assert.equal(db.writes('addonFeeds/') + db.writes('users/u1/private/nuvio'), 0); assert.deepEqual(d.errors, []); await d.close();
  const s = await device(br, site, { signed: false, model: modelOf([]) }); await perfil(s.page); assert.equal(await s.page.$('#pfNuvio'), null); assert.deepEqual(s.errors, []); await s.close();
  db.deny.add('users/u1/private/nuvio'); const r = await device(br, site, { db }); await perfil(r.page);
  await until(async () => /todavía no está habilitada/.test(await r.page.textContent('#pfNuvio'))); assert.deepEqual(r.errors, []); await r.close();
});
test('criterio 7: cambiar el link pide confirmar, el viejo da 404 y el nuevo trae lo mismo', async () => {
  const db = makeDb(), A = await addon(db), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 3) }, { id: 'l2', name: 'Dos', items: F(20, 3) }]) }), p = d.page;
  const viejo = (await activar(d, db)).id; await p.click(chip('l2')); await until(() => db.feeds()[0].lists.length === 2); await quieto(d);
  const e = await device(br, site, { db }); await perfil(e.page); await e.page.waitForSelector('#nvLink');
  await p.click('#pfNuvio [data-pf="nvnew"]'); assert.match(await p.textContent('#pfNuvio'), /Tocá de nuevo para cambiarlo/); assert.equal(db.feeds()[0].id, viejo);
  await p.click('#pfNuvio [data-pf="nvnew"]'); await until(async () => !(await p.inputValue('#nvLink')).includes(viejo)); await until(() => db.feeds().length === 1);
  const nuevo = db.feeds()[0]; assert.notEqual(nuevo.id, viejo);
  assert.equal((await A.get(`/${viejo}/manifest.json`)).status, 404); assert.equal((await A.get(`/${viejo}/catalog/movie/l1.json`)).status, 404);
  assert.deepEqual((await A.get(`/${nuevo.id}/manifest.json`)).json.catalogs.map((c) => c.id), ['l1']);
  await until(async () => (await e.page.inputValue('#nvLink')).includes(nuevo.id)); assert.equal(await e.page.getAttribute(chip('l2'), 'aria-pressed'), 'false');
  await e.page.click(chip('l2')); await until(() => db.feeds()[0].lists.some((l) => l.id === 'l2')); assert.equal(db.feeds().length, 1);
  await until(() => db.docs.get('users/u1/private/nuvio').old === ''); assert.deepEqual([...d.errors, ...e.errors], []); await d.close(); await e.close(); await A.dispose();
});
test('desactivar borra el feed, y al volver a activar recuerda qué listas iban', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 2) }, { id: 'l2', name: 'Dos', items: F(20, 2) }]) }), p = d.page;
  const viejo = (await activar(d, db)).id; await p.click(chip('l2')); await until(() => db.feeds()[0].lists.length === 2); await quieto(d);
  await p.click('#pfNuvio [data-pf="nvoff"]'); await p.click('#pfNuvio [data-pf="nvoff"]'); await p.waitForSelector('#pfNuvio [data-pf="nvon"]'); await until(() => db.feeds().length === 0);
  const n = db.writes('addonFeeds/'); await verLista(p, 'l1'); await p.click('#grid .card[data-k="m:10"] [data-act="watch"]'); await new Promise((r) => setTimeout(r, 5500)); assert.equal(db.writes('addonFeeds/'), n);
  const f = await activar(d, db); assert.notEqual(f.id, viejo); assert.deepEqual(f.lists.map((l) => l.id), ['watchlist', 'l1']); assert.deepEqual(d.errors, []); await d.close();
});
test('si no se puede borrar el link viejo, lo avisa y lo reintenta al volver a abrir', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F(10, 2) }]) }), p = d.page;
  const viejo = (await activar(d, db)).id; await quieto(d); db.stuck = 'addonFeeds/' + viejo;
  await p.click('#pfNuvio [data-pf="nvoff"]'); await p.click('#pfNuvio [data-pf="nvoff"]');
  await until(async () => /El link anterior todavía funciona/.test(await p.textContent('#pfNuvio'))); assert.equal(db.docs.get('users/u1/private/nuvio').old, viejo);
  db.stuck = null; await p.reload(); await until(() => db.feeds().length === 0); await until(() => db.docs.get('users/u1/private/nuvio').old === ''); assert.deepEqual(d.errors, []); await d.close();
});
