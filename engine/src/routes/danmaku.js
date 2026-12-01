'use strict';
/**
 * /danmaku/* —— 服务端弹幕聚合（当前实现 B 站）。
 *
 * 客户端只需要一个接口就能拿到弹幕：
 *   GET /danmaku/match?title=片名&episode=1&episodeTitle=第1集&durationSec=1440
 * 返回 { ok, data: { provider, mediaTitle, episodeTitle, count, comments:[{timeMs,mode,color,content}] } }
 *
 * 低层接口（调试/自定义）：
 *   GET /danmaku/search?title=
 *   GET /danmaku/episodes?mediaId=
 *   GET /danmaku/list?episodeId=&maxSeg=
 */

const { wrap } = require('../lib/router');
const bili = require('../lib/bilibili-danmaku');

const TTL_MS = 30 * 60 * 1000;
const cache = new Map(); // key -> { at, value }

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) { cache.delete(key); return null; }
  return hit.value;
}
function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_—·:：,，.。!！?？'"“”‘’()（）\[\]【】]/g, '')
    .replace(/第[0-9一二三四五六七八九十百]+[集话話期]/g, '')
    .replace(/\d+/g, '')
    .trim();
}

function score(title, candidate) {
  const a = normalize(title);
  const b = normalize(candidate);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.indexOf(a) >= 0) return 0.9 * (a.length / b.length > 0.5 ? 1 : 0.7);
  if (a.indexOf(b) >= 0) return 0.8 * (b.length / a.length > 0.5 ? 1 : 0.6);
  // 二元组重合率
  const grams = (s) => {
    const out = new Set();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  if (ga.size === 0 || gb.size === 0) return 0;
  let inter = 0;
  ga.forEach((g) => { if (gb.has(g)) inter++; });
  return (2 * inter) / (ga.size + gb.size) * 0.7;
}

function pickEpisode(list, episodeIndex, episodeTitle) {
  if (!list || list.length === 0) return null;
  if (episodeTitle) {
    let best = null;
    let bestScore = 0;
    for (const ep of list) {
      const s = score(episodeTitle, ep.title || '');
      if (s > bestScore) { bestScore = s; best = ep; }
    }
    if (best && bestScore >= 0.6) return best;
  }
  if (episodeIndex > 0) {
    const byIndex = list.find((ep) => ep.index === episodeIndex);
    if (byIndex) return byIndex;
    if (list[episodeIndex - 1]) return list[episodeIndex - 1];
  }
  return list[0];
}

async function match(title, episodeIndex, episodeTitle, maxSeg) {
  const key = [title, episodeIndex, episodeTitle, maxSeg].join('|');
  const cached = cacheGet(key);
  if (cached) return cached;

  let media = await bili.search(title);
  if (!media.length) return null;
  media = media
    .map((m) => ({ m, s: score(title, m.title) }))
    .filter((x) => x.s >= 0.45)
    .sort((a, b) => b.s - a.s || (a.m.type === 'video' ? 1 : 0) - (b.m.type === 'video' ? 1 : 0))
    .map((x) => x.m);

  for (const m of media.slice(0, 4)) {
    const eps = await bili.episodes(m.mediaId);
    const ep = pickEpisode(eps, episodeIndex, episodeTitle);
    if (!ep) continue;
    const comments = await bili.comments(ep.episodeId, { maxSeg: maxSeg || 12 });
    if (!comments.length) continue;
    const value = {
      provider: m.provider,
      mediaId: m.mediaId,
      mediaTitle: m.title,
      episodeTitle: ep.title,
      count: comments.length,
      comments
    };
    cacheSet(key, value);
    return value;
  }
  return null;
}

function mount(router) {
  router.get('/danmaku/search', wrap(async function (req, res, ctx) {
    const title = String(ctx.query.title || '').trim();
    if (!title) return { media: [] };
    const media = await bili.search(title);
    return {
      media: media
        .map((m) => ({ m, s: score(title, m.title) }))
        .sort((a, b) => b.s - a.s)
        .map((x) => Object.assign({ matchScore: Number(x.s.toFixed(3)) }, x.m))
    };
  }));

  router.get('/danmaku/episodes', wrap(async function (req, res, ctx) {
    const mediaId = String(ctx.query.mediaId || '').trim();
    if (!mediaId) return { episodes: [] };
    return { episodes: await bili.episodes(mediaId) };
  }));

  router.get('/danmaku/list', wrap(async function (req, res, ctx) {
    const episodeId = String(ctx.query.episodeId || '').trim();
    if (!episodeId) return { comments: [] };
    const maxSeg = Math.min(Number(ctx.query.maxSeg) || 12, 40);
    const comments = await bili.comments(episodeId, { maxSeg });
    return { count: comments.length, comments };
  }));

  router.get('/danmaku/match', wrap(async function (req, res, ctx) {
    const title = String(ctx.query.title || '').trim();
    if (!title) return null;
    const episode = Number(ctx.query.episode) || 1;
    const episodeTitle = String(ctx.query.episodeTitle || '').trim();
    const maxSeg = Math.min(Number(ctx.query.maxSeg) || 12, 40);
    const result = await match(title, episode, episodeTitle, maxSeg);
    return result || { provider: 'bilibili', mediaTitle: '', episodeTitle: '', count: 0, comments: [] };
  }));
}

module.exports = { mount, match, score, normalize };