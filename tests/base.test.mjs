// Base de lo que la app ya hacía antes de Nuvio (listas, vistas, festivales, sincronización).
// Se corre también sobre una copia anterior: SITIO=/ruta/a/otra/copia node --test base.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve, launch, makeDb, device, film, modelOf, until } from './ayuda.mjs';
let site, br; before(async () => { site = await serve(); br = await launch(); }); after(async () => { await br.close(); site.close(); });
const cards = (p) => p.$$eval('#grid .card[data-k]', (c) => c.map((x) => x.dataset.k));
const open = async (p, id) => { await p.evaluate((i) => { const s = window.__cartelera.state; s.ui.view = 'lists'; s.ui.list = i; window.__cartelera.refresh(); }, id); };
const F = [11, 12, 13, 14].map((i) => film(i));

test('sin cuenta: las listas se ven en orden, y crear, sumar, sacar y borrar funcionan', async () => {
  const d = await device(br, site, { signed: false, model: modelOf([{ id: 'l1', name: 'Una', items: F }]) }), p = d.page;
  await open(p, 'l1');
  assert.deepEqual(await cards(p), F.map((f) => f.k));
  await p.click('#grid .card[data-k="m:12"] [data-act="lists"]'); await p.click('#menuItems [data-mlist="l1"]'); await p.keyboard.press('Escape');
  await until(async () => (await cards(p)).length === 3); assert.deepEqual(await cards(p), ['m:11', 'm:13', 'm:14']);
  await p.click('#listbar [data-tool="new"]'); await p.fill('#newListInp', 'Nueva'); await p.keyboard.press('Enter');
  assert.match(await p.textContent('#listbar'), /Nueva/);
  await p.click('#listtools details.lmore summary'); await p.click('#listtools [data-tool="delete"]'); await p.click('#listtools [data-tool="delete"]');
  await until(async () => !/Nueva 0/.test((await p.textContent('#listbar')).replace(/\s+/g, ' ')));
  await p.reload(); await open(p, 'l1'); assert.deepEqual(await cards(p), ['m:11', 'm:13', 'm:14']);
  assert.deepEqual(d.errors, []); await d.close();
});
test('vistas: el ojo las oculta y las muestra; en un festival las base van siempre', async () => {
  const d = await device(br, site, { signed: false, model: modelOf([{ id: 'l1', name: 'Una', items: F }, { id: 'f1', name: 'Festi', seeds: [film(21)], items: [film(22), film(23)] }], { seen: { 'm:12': 1.7e12, 'm:21': 1.7e12, 'm:22': 1.7e12 } }) }), p = d.page;
  await open(p, 'l1'); assert.deepEqual(await cards(p), ['m:11', 'm:13', 'm:14']);
  await open(p, 'f1'); assert.deepEqual(await cards(p), ['m:21', 'm:23']);
  await p.click('#seenToggle'); assert.deepEqual(await cards(p), ['m:21', 'm:22', 'm:23']);
  await open(p, 'l1'); assert.deepEqual(await cards(p), F.map((f) => f.k));
  assert.deepEqual(d.errors, []); await d.close();
});
test('con cuenta: dos dispositivos mezclan sus listas sin pisarse, y cerrar sesión deja todo acá', async () => {
  const db = makeDb(), a = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F }]) });
  await until(() => db.docs.has('users/u1/private/model'));
  const b = await device(br, site, { db, model: modelOf([{ id: 'l2', name: 'Otra', items: [film(31)] }]) });
  await until(() => a.page.evaluate(() => window.__cartelera.state.user.lists.some((l) => l.id === 'l2')));
  assert.deepEqual(await b.page.evaluate(() => window.__cartelera.state.user.lists.map((l) => l.id)), ['watchlist', 'l1', 'l2']);
  await open(b.page, 'l1'); await b.page.click('#grid .card[data-k="m:11"] [data-act="watch"]');
  await until(() => a.page.evaluate(() => !!window.__cartelera.state.user.lists[0].adds['m:11']));
  await a.page.click('#viewSeg [data-view="profile"]'); await a.page.click('#profile [data-cloud="out"]');
  await until(() => a.page.evaluate(() => window.__cartelera.cloud().status === 'out'));
  assert.equal(await a.page.evaluate(() => window.__cartelera.state.user.lists.length), 3);
  assert.deepEqual([...a.errors, ...b.errors], []); await a.close(); await b.close();
});
test('Perfil se arma entero y los ajustes abren', async () => {
  const db = makeDb(), d = await device(br, site, { db, model: modelOf([{ id: 'l1', name: 'Una', items: F }], { seen: { 'm:11': 1.7e12 }, stars: { 'm:11': { n: 5, at: 1.7e12 } } }) }), p = d.page;
  await p.click('#viewSeg [data-view="profile"]');
  const t = await p.textContent('#profile'); for (const x of ['Tu resumen', 'Tus listas', 'Watch buddies', 'Tus servicios', 'Conectado con Google']) assert.ok(t.includes(x), x);
  await p.click('[data-pf="settings"]'); assert.ok(await p.isVisible('#dlgSettings')); assert.deepEqual(d.errors, []); await d.close();
});
