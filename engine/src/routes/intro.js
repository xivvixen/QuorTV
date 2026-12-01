'use strict';

/**
 * 片头/片尾时间段（IntroDB）。
 *
 * 只用 imdb_id（IntroDB 的合法入参），由客户端先从豆瓣详情拿到 imdb_id 再进来。
 * 结果按 imdb+season+episode 缓存 30 天（空结果 3 天），best-effort：任何异常返回空数组。
 */

const { wrap } = require('../lib/router');

const INTRODB_BASE = 'https://api.introdb.app/segments';
const TIMEOUT_MS = 12000;
const TTL_HIT = 30 * 24 * 60 * 60 * 1000;
const TTL_MISS = 3 * 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 800;

const cache = new Map(); // key -> { at, segments }

function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  return fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'QuorTV/1.0' },
    signal: ctrl.signal,
  })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .finally(() => clearTimeout(timer));
}

function parseSegments(body) {
  if (!body || typeof body !== 'object') return [];
  const out = [];
  const push = (key, type) => {
    const o = body[key];
    if (!o || typeof o !== 'object') return;
    let start = Number(o.start_ms);
    let end = Number(o.end_ms);
    if (!Number.isFinite(start)) start = Number(o.start_sec) * 1000;
    if (!Number.isFinite(end)) end = Number(o.end_sec) * 1000;
    if (!Number.isFinite(start) || start < 0) return;
    if (!Number.isFinite(end) || end <= start) end = null;
    out.push({ type, startMs: Math.round(start), endMs: end == null ? null : Math.round(end) });
  };
  push('intro', 'intro');
  push('recap', 'recap');
  push('outro', 'outro');
  push('credits', 'outro');
  return out;
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  const ttl = hit.segments.length > 0 ? TTL_HIT : TTL_MISS;
  if (Date.now() - hit.at > ttl) {
    cache.delete(key);
    return undefined;
  }
  return hit.segments;
}

function cacheSet(key, segments) {
  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, { at: Date.now(), segments });
}

function mount(router) {
  // GET /intro/segments?imdb=tt0903747&season=1&episode=1
  router.get('/intro/segments', wrap(async function (req, res, ctx) {
    const q = (ctx && ctx.query) || {};
    const imdb = String(q.imdb || '').trim();
    const season = Math.max(1, Number(q.season) || 1);
    const episode = Math.max(1, Number(q.episode) || 1);
    if (!/^tt\d+$/.test(imdb)) {
      const err = new Error('缺少合法 imdb 参数');
      err.code = 'BAD_REQUEST';
      throw err;
    }
    const key = imdb + ':' + season + ':' + episode;
    const cached = cacheGet(key);
    if (cached) return { imdb, season, episode, segments: cached, cached: true };

    const url = INTRODB_BASE + '?imdb_id=' + encodeURIComponent(imdb) + '&season=' + season + '&episode=' + episode;
    const body = await getJson(url);
    const segments = parseSegments(body);
    cacheSet(key, segments);
    return { imdb, season, episode, segments, cached: false };
  }));
}

module.exports = { mount };
