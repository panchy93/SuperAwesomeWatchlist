/*
 * WatchListo · addon de listas para Nuvio (Cloudflare Worker)
 *
 * Traduce tus listas de WatchListo al formato de addon de Stremio, que es el que usa Nuvio: cada
 * lista es una fila. Entrega solo catálogos (título, año y póster); no da links para reproducir.
 *
 *   GET /{feedId}/manifest.json                             qué filas hay
 *   GET /{feedId}/catalog/{type}/{lista}.json               los primeros 100 títulos
 *   GET /{feedId}/catalog/{type}/{lista}/skip={n}.json      los que siguen
 *
 * La app publica en Firestore (addonFeeds/{feedId}) una copia mínima de las listas elegidas, y este
 * Worker la lee sin sesión: el feedId es la llave. No ve nada más de tu cuenta.
 *
 * - No usa claves ni guarda nada.
 * - Si algo falla responde un error, nunca una lista vacía.
 * - El feedId va en la dirección: por eso el Worker no escribe registros, y hay que apagar los de
 *   Cloudflare (en el Worker: Settings, Observability, Workers Logs).
 * - Un cambio en la app se ve acá en menos de un minuto: 30 segundos de caché en Cloudflare y 30 en
 *   la tele.
 */

/* ---------- lectura del feed ---------- */
const FEEDS = 'https://firestore.googleapis.com/v1/projects/watchlisto-de547/databases/(default)/documents/addonFeeds/';
/* devuelve las listas de un feed, o null si no existe; si no se puede saber, tira un error */
async function readFeed(feedId) {
  const r = await fetch(FEEDS + feedId + '?mask.fieldPaths=v&mask.fieldPaths=json', {
    signal: AbortSignal.timeout(8000),
    cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': CACHE_SECONDS, 404: 0, '400-403': 0, '405-499': 0, '500-599': 0 } }
  });
  if (r.status === 404) { await r.body?.cancel(); return null; }
  if (!r.ok) { await r.body?.cancel(); throw new Error('firestore ' + r.status); }
  const f = (await r.json()).fields || {};
  if (!f.v || Number(f.v.integerValue ?? f.v.doubleValue) !== 1 || !f.json || typeof f.json.stringValue !== 'string') throw new Error('formato');
  const feed = JSON.parse(f.json.stringValue);
  if (!feed) throw new Error('formato');
  return feed;
}

/* ---------- addon ---------- */
const PAGE = 100;
const MAX_LISTS = 40;
const MAX_ITEMS = 300;
const CACHE_SECONDS = 30;
const TYPES = ['movie', 'series'];
const IMG = 'https://image.tmdb.org/t/p/w342';
const FEED_ID = /^[A-Za-z0-9]{32,64}$/;
const LIST_ID = /^[A-Za-z0-9_-]{1,40}$/;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Max-Age': '86400'
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(request, { error: 'method' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
    const route = parseRoute(new URL(request.url).pathname);
    if (!route) return reply(request, { error: 'not found' }, 404);
    let lists;
    try {
      const feed = await readFeed(route.feedId);
      if (!feed) return reply(request, { error: 'not found' }, 404);
      lists = cleanFeed(feed);
    } catch (e) {
      return reply(request, { error: 'unavailable' }, 503);
    }
    if (route.kind === 'manifest') return reply(request, manifest(lists), 200);
    const list = lists.find((l) => l.id === route.listId);
    if (!list) return reply(request, { error: 'not found' }, 404);
    const metas = list.items.filter((it) => it.type === route.type).slice(route.skip, route.skip + PAGE).map(meta);
    return reply(request, { metas }, 200);
  }
};

function parseRoute(pathname) {
  let p;
  try { p = pathname.split('/').slice(1).map(decodeURIComponent); } catch (e) { return null; }
  const feedId = p[0];
  if (!FEED_ID.test(feedId)) return null;
  if (p.length === 2 && p[1] === 'manifest.json') return { kind: 'manifest', feedId };
  if ((p.length !== 4 && p.length !== 5) || p[1] !== 'catalog' || !TYPES.includes(p[2])) return null;
  const last = p[p.length - 1];
  if (!last.endsWith('.json')) return null;
  const listId = p.length === 4 ? last.slice(0, -5) : p[3];
  let skip = 0;
  if (p.length === 5) {
    const m = /^skip=(\d{1,6})\.json$/.exec(last);
    if (!m) return null;
    skip = Number(m[1]);
  }
  return LIST_ID.test(listId) ? { kind: 'catalog', feedId, type: p[2], listId, skip } : null;
}

/* una fila por lista y por tipo: Nuvio no mezcla pelis y series en la misma fila */
function manifest(lists) {
  const catalogs = [];
  for (const l of lists) {
    for (const type of TYPES) {
      if (l.items.some((it) => it.type === type)) catalogs.push({ type, id: l.id, name: l.name, extra: [{ name: 'skip' }] });
    }
  }
  return {
    id: 'io.github.panchy93.watchlisto',
    version: '1.0.0',
    name: 'WatchListo',
    description: 'Tus listas y festivales de WatchListo, una fila por lista.',
    logo: 'https://panchy93.github.io/SuperAwesomeWatchlist/icons/icon-192.png',
    resources: ['catalog'],
    types: TYPES,
    idPrefixes: ['tt'],
    catalogs
  };
}

/* sin póster de TMDB se usa el de Metahub, el mismo que muestra Cinemeta */
function meta(it) {
  const out = { id: it.imdb, type: it.type, name: it.name, poster: it.poster ? IMG + it.poster : 'https://images.metahub.space/poster/medium/' + it.imdb + '/img' };
  if (it.year) out.releaseInfo = String(it.year);
  return out;
}

/* todo lo que llega se valida antes de responderlo; lo que no cumple se descarta */
function cleanFeed(feed) {
  if (!feed || !Array.isArray(feed.lists)) throw new Error('feed');
  const seen = new Set(), out = [];
  for (const l of feed.lists.slice(0, MAX_LISTS)) {
    if (!l || typeof l.id !== 'string' || !LIST_ID.test(l.id) || seen.has(l.id) || !Array.isArray(l.items)) continue;
    seen.add(l.id);
    out.push({ id: l.id, name: text(l.name, 40) || 'Lista', items: cleanItems(l.items) });
  }
  return out;
}
function cleanItems(items) {
  const seen = new Set(), out = [];
  for (const it of items.slice(0, MAX_ITEMS)) {
    if (!it || typeof it.imdb !== 'string' || !/^tt\d{5,10}$/.test(it.imdb) || !TYPES.includes(it.type) || seen.has(it.imdb)) continue;
    const name = text(it.name, 200);
    if (!name) continue;
    seen.add(it.imdb);
    out.push({
      imdb: it.imdb, type: it.type, name,
      year: Number.isInteger(it.year) && it.year > 1870 && it.year < 2200 ? it.year : null,
      poster: typeof it.poster === 'string' && /^\/[A-Za-z0-9._-]{1,120}$/.test(it.poster) ? it.poster : null
    });
  }
  return out;
}
function text(s, max) {
  return typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function reply(request, body, status, extra) {
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': status === 200 ? 'public, max-age=' + CACHE_SECONDS : 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra
    }
  });
}
