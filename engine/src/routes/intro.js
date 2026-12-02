'use strict';

/**
 * 片头/片尾时间段（IntroDB）。
 *
 * 支持两种入参：
 *  1. imdb=tt0903747（直查 IntroDB）
 *  2. doubanId=1292052（服务端先查豆瓣详情提取 tt\d+，缓存 30 天，避免各端 CORS/TMDB Key 依赖）
 * 支持可选 title 自动提取季数（如 "庆余年 第二季" / "Stranger Things S04" → season）。
 * 结果按 imdb+season+episode 缓存 30 天（空结果 3 天），best-effort：任何异常返回空数组。
 */

const { wrap } = require('../lib/router');

const INTRODB_BASE = 'https://api.introdb.app/segments';
const TIMEOUT_MS = 12000;
const TTL_HIT = 30 * 24 * 60 * 60 * 1000;
const TTL_MISS = 3 * 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 800;

const cache = new Map(); // key -> { at, segments }
const imdbCache = new Map(); // doubanId -> { at, imdb }

const CN_NUM = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function parseSeasonFromTitle(title) {
  const s = String(title || '').trim();
  if (!s) return null;
  let m = /S0?(\d{1,2})\b/i.exec(s) || /Season\s*(\d{1,2})\b/i.exec(s);
  if (m) return Math.max(1, Number(m[1]));
  m = /第\s*(\d{1,2})\s*[季部]/.exec(s);
  if (m) return Math.max(1, Number(m[1]));
  m = /第\s*([一二两三四五六七八九十]+)\s*[季部]/.exec(s);
  if (m) {
    const raw = m[1];
    if (CN_NUM[raw]) return CN_NUM[raw];
    if (raw.startsWith('十') && raw.length === 2 && CN_NUM[raw[1]]) return 10 + CN_NUM[raw[1]];
  }
  return null;
}

async function fetchWithTimeout(url, headers) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      headers: Object.assign(
        {
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        },
        headers || {}
      ),
      signal: ctrl.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url) {
  const r = await fetchWithTimeout(url, { accept: 'application/json' });
  if (!r || !r.ok) return null;
  try {
    return await r.json();
  } catch {
    return null;
  }
}

async function resolveImdbFromDouban(doubanId) {
  const id = String(doubanId || '').trim();
  if (!/^\d+$/.test(id)) return '';
  const cached = imdbCache.get(id);
  if (cached) {
    const ttl = cached.imdb ? TTL_HIT : TTL_MISS;
    if (Date.now() - cached.at <= ttl) return cached.imdb;
    imdbCache.delete(id);
  }

  let imdb = '';
  const htmlRes = await fetchWithTimeout(`https://movie.douban.com/subject/${id}/`, {
    accept: 'text/html',
    referer: 'https://movie.douban.com/',
  });
  if (htmlRes && htmlRes.ok) {
    const html = await htmlRes.text().catch(() => '');
    const m = /\b(tt\d{5,10})\b/.exec(html);
    if (m) imdb = m[1];
  }
  if (!imdb) {
    const api = await getJson(`https://m.douban.com/rexxar/api/v2/subject/${id}`);
    if (api) {
      const m = /\b(tt\d{5,10})\b/.exec(JSON.stringify(api));
      if (m) imdb = m[1];
    }
  }

  if (imdbCache.size >= CACHE_LIMIT) {
    const first = imdbCache.keys().next().value;
    if (first !== undefined) imdbCache.delete(first);
  }
  imdbCache.set(id, { at: Date.now(), imdb });
  return imdb;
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
  // 或  /intro/segments?doubanId=1292052&title=xxx&episode=1
  router.get('/intro/segments', wrap(async function (req, res, ctx) {
    const q = (ctx && ctx.query) || {};
    let imdb = String(q.imdb || '').trim();
    const doubanId = String(q.doubanId || q.douban_id || '').trim();
    const title = String(q.title || '').trim();
    const rawSeason = Number(q.season);
    const parsedSeason = Number.isFinite(rawSeason) && rawSeason >= 1
      ? rawSeason
      : (parseSeasonFromTitle(title) || 1);
    const season = Math.max(1, Math.floor(parsedSeason));
    const episode = Math.max(1, Number(q.episode) || 1);

    if (!/^tt\d+$/.test(imdb) && /^\d+$/.test(doubanId)) {
      imdb = await resolveImdbFromDouban(doubanId);
    }

    if (!/^tt\d+$/.test(imdb)) {
      if (/^\d+$/.test(doubanId)) {
        return { imdb: '', doubanId, season, episode, segments: [], cached: false };
      }
      const err = new Error('缺少合法 imdb 或 doubanId 参数');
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

module.exports = { mount, parseSeasonFromTitle };
