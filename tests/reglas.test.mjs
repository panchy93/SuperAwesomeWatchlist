// Reglas de Firestore, con el emulador oficial: npm run reglas
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds as si, assertFails as no } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, setLogLevel } from 'firebase/firestore';
setLogLevel('silent');
let env; const FEED = 'Ab3'.repeat(11), OTRO = 'Zz9'.repeat(11), P = 'addonFeeds/' + FEED;
const ok = (o = {}) => ({ owner: 'ana', v: 1, updatedAt: 1700000000000, json: '{"lists":[]}', ...o });
const as = (uid, verified = true) => env.authenticatedContext(uid, { email: uid + '@prueba.test', email_verified: verified }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const seed = (docs) => env.withSecurityRulesDisabled(async (c) => { for (const [p, d] of Object.entries(docs)) await setDoc(doc(c.firestore(), p), d); });
before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-watchlisto', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } }); });
after(() => env.cleanup());
beforeEach(async () => { await env.clearFirestore(); await seed({ 'invites/ana@prueba.test': { name: 'Ana' }, 'invites/beto@prueba.test': { name: 'Beto' }, 'users/ana/private/model': { json: '{}', at: 1 }, 'users/ana/private/nuvio': { feedId: FEED, lists: {} } }); });

test('leer: cualquiera con el código; listar o buscar, nadie', async () => {
  await seed({ [P]: ok() });
  assert.equal((await si(getDoc(doc(anon(), P)))).data().v, 1);
  await si(getDoc(doc(anon(), 'addonFeeds/' + OTRO)));
  for (const db of [anon(), as('ana'), as('beto')]) { await no(getDocs(collection(db, 'addonFeeds'))); await no(getDocs(query(collection(db, 'addonFeeds'), where('owner', '==', 'ana')))); }
});
test('sin sesión no se escribe, ni se leen los datos privados', async () => {
  await seed({ [P]: ok() });
  await no(setDoc(doc(anon(), 'addonFeeds/' + OTRO), ok())); await no(updateDoc(doc(anon(), P), { json: 'x' })); await no(deleteDoc(doc(anon(), P)));
  for (const p of ['users/ana/private/model', 'users/ana/private/nuvio', 'users/ana/private/taste', 'users/ana', 'config/keys']) await no(getDoc(doc(anon(), p)));
});
test('crear: solo un invitado, a su nombre y con un código largo', async () => {
  await si(setDoc(doc(as('ana'), P), ok()));
  await no(setDoc(doc(as('ana'), 'addonFeeds/' + OTRO), ok({ owner: 'beto' })));
  await no(setDoc(doc(as('caro'), 'addonFeeds/' + OTRO), ok({ owner: 'caro' })));
  await no(setDoc(doc(as('ana', false), 'addonFeeds/' + OTRO), ok()));
  for (const id of ['corto', 'a'.repeat(31), 'a'.repeat(65), 'a'.repeat(31) + '-', 'a'.repeat(31) + '.']) await no(setDoc(doc(as('ana'), 'addonFeeds/' + id), ok()));
});
test('formato: campos justos, tipos correctos y tamaño acotado', async () => {
  const bad = [ok({ extra: 1 }), ok({ v: 2 }), ok({ v: '1' }), ok({ updatedAt: 'x' }), ok({ json: { a: 1 } }), ok({ json: 'x'.repeat(921601) })];
  for (const k of ['owner', 'v', 'updatedAt', 'json']) { const d = ok(); delete d[k]; bad.push(d); }
  for (const d of bad) await no(setDoc(doc(as('ana'), 'addonFeeds/' + OTRO), d));
  await si(setDoc(doc(as('ana'), 'addonFeeds/' + OTRO), ok({ json: 'x'.repeat(921600) })));
});
test('cambiar y borrar: solo el dueño, y el dueño no se cambia', async () => {
  await seed({ [P]: ok() });
  await si(updateDoc(doc(as('ana'), P), { json: '{"lists":[1]}', updatedAt: 2 }));
  await no(updateDoc(doc(as('ana'), P), { owner: 'beto' })); await no(updateDoc(doc(as('ana'), P), { extra: 1 }));
  await no(updateDoc(doc(as('beto'), P), { json: 'x' })); await no(setDoc(doc(as('beto'), P), ok({ owner: 'beto' }))); await no(deleteDoc(doc(as('beto'), P)));
  await si(deleteDoc(doc(as('ana'), P))); await no(updateDoc(doc(as('ana'), P), { json: 'x' }));
});
test('quien pierde la invitación deja de escribir', async () => {
  await seed({ [P]: ok() }); await env.withSecurityRulesDisabled((c) => deleteDoc(doc(c.firestore(), 'invites/ana@prueba.test')));
  await no(updateDoc(doc(as('ana'), P), { json: 'x' })); await no(getDoc(doc(as('ana'), 'users/ana/private/nuvio')));
});
test('private/nuvio: solo uno mismo', async () => {
  await si(getDoc(doc(as('ana'), 'users/ana/private/nuvio'))); await si(setDoc(doc(as('ana'), 'users/ana/private/nuvio'), { lists: { l1: false } }, { merge: true })); await si(getDoc(doc(as('beto'), 'users/beto/private/nuvio')));
  await no(getDoc(doc(as('beto'), 'users/ana/private/nuvio'))); await no(setDoc(doc(as('beto'), 'users/ana/private/nuvio'), { feedId: OTRO }));
});
test('lo de antes sigue igual: modelo privado, gusto para buddies, listas compartidas y puntajes', async () => {
  await seed({ 'users/ana': { name: 'Ana', buddies: ['beto'] }, 'users/ana/private/taste': { json: '{}' }, 'lists/s1': { owner: 'ana', members: ['ana', 'beto'], name: 'x' } });
  await si(getDoc(doc(as('ana'), 'users/ana/private/model'))); await no(getDoc(doc(as('beto'), 'users/ana/private/model')));
  await si(getDoc(doc(as('beto'), 'users/ana/private/taste'))); await si(updateDoc(doc(as('beto'), 'lists/s1'), { name: 'y' })); await no(updateDoc(doc(as('beto'), 'lists/s1'), { owner: 'beto' })); await no(deleteDoc(doc(as('beto'), 'lists/s1')));
  await si(setDoc(doc(as('ana'), 'omdb/tt1234567'), { r: { imdb: 7 }, at: 1 })); await no(setDoc(doc(as('ana'), 'config/keys'), { tmdb: 'x' })); await no(getDoc(doc(as('beto'), 'invites/ana@prueba.test')));
});
