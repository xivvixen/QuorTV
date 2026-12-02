'use strict';
/**
 * /danmaku/* —— 服务端多平台弹幕聚合（B站 / 腾讯 / 爱奇艺 / 优酷 / 芒果 / 乐视）。
 *
 * 路由：
 *   GET /danmaku/sources
 *   GET /danmaku/search?title=&sources=bilibili,tencent,...
 *   GET /danmaku/episodes?provider=bilibili&mediaId=
 *   GET /danmaku/list?provider=bilibili&episodeId=&maxSeg=12
 *   GET /danmaku/match?title=&episode=1&episodeTitle=&sources=&provider=&mediaId=&maxSeg=12
 */

const { wrap } = require('../lib/router');
const { SOURCES, getSource, listSources } = require('../lib/danmaku');

const TTL_MS = 30 * 60 * 1000;
const SOURCE_TIMEOUT_MS = 8000;
const cache = new Map(); // key -> { at, value }

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

function withTimeout(promise, ms, fallback) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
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
  const grams = (s) => {
    const out = new Set();
    for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  if (ga.size === 0 || gb.size === 0) return 0;
  let inter = 0;
  ga.forEach((g) => {
    if (gb.has(g)) inter++;
  });
  return ((2 * inter) / (ga.size + gb.size)) * 0.7;
}

function parseEnabledSources(sourcesQuery) {
  if (!sourcesQuery) return SOURCES;
  const keys = String(sourcesQuery)
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (!keys.length) return SOURCES;
  const picked = keys.map((k) => getSource(k)).filter(Boolean);
  return picked.length ? picked : SOURCES;
}

function pickEpisode(list, episodeIndex, episodeTitle) {
  if (!list || list.length === 0) return null;
  if (episodeTitle) {
    let best = null;
    let bestScore = 0;
    for (const ep of list) {
      const s = score(episodeTitle, ep.title || '');
      if (s > bestScore) {
        bestScore = s;
        best = ep;
      }
    }
    if (best && bestScore >= 0.6) return best;
  }
  if (episodeIndex > 0) {
    const byIndex = list.find((ep) => Number(ep.index) === episodeIndex);
    if (byIndex) return byIndex;
    if (list[episodeIndex - 1]) return list[episodeIndex - 1];
  }
  return list[0];
}

async function searchAll(title, sourcesList) {
  const perSource = await Promise.all(
    sourcesList.map(async (src) => {
      const raw = await withTimeout(
        Promise.resolve().then(() => src.search(title)),
        SOURCE_TIMEOUT_MS,
        []
      ).catch(() => []);
      const media = (Array.isArray(raw) ? raw : [])
        .map((m) => ({
          ...m,
          provider: m.provider || src.key,
          display: src.display,
          matchScore: Number(score(title, m.title).toFixed(3)),
        }))
        .sort((a, b) => b.matchScore - a.matchScore);
      return { key: src.key, display: src.display, media };
    })
  );
  const flat = [];
  for (const s of perSource) {
    for (const m of s.media) flat.push(m);
  }
  flat.sort(
    (a, b) =>
      b.matchScore - a.matchScore ||
      ((a.type === 'video' ? 1 : 0) - (b.type === 'video' ? 1 : 0))
  );
  return { perSource, flat };
}

function buildCandidates(perSource) {
  const candidates = [];
  for (const s of perSource) {
    for (const m of s.media.slice(0, 3)) {
      candidates.push({
        provider: m.provider,
        display: s.display,
        mediaId: m.mediaId,
        title: m.title,
        year: m.year || null,
        matchScore: m.matchScore,
      });
    }
  }
  candidates.sort((a, b) => b.matchScore - a.matchScore);
  return candidates;
}

async function fetchForCandidate(src, cand, episodeIndex, episodeTitle, maxSeg) {
  const eps = await withTimeout(
    Promise.resolve().then(() => src.episodes(cand.mediaId)),
    SOURCE_TIMEOUT_MS,
    []
  ).catch(() => []);
  const ep = pickEpisode(eps, episodeIndex, episodeTitle);
  if (!ep) return null;
  const comments = await withTimeout(
    Promise.resolve().then(() => src.comments(ep.episodeId, { maxSeg: maxSeg || 12 })),
    SOURCE_TIMEOUT_MS * 2,
    []
  ).catch(() => []);
  if (!Array.isArray(comments) || !comments.length) return null;
  return {
    provider: src.key,
    display: src.display,
    mediaId: cand.mediaId,
    mediaTitle: cand.title || '',
    episodeTitle: ep.title || '',
    count: comments.length,
    comments,
  };
}

async function match(opts) {
  const title = opts.title || '';
  const episodeIndex = opts.episode || 1;
  const episodeTitle = opts.episodeTitle || '';
  const maxSeg = opts.maxSeg || 12;
  const sourcesParam = opts.sources || '';
  const explicitProvider = opts.provider || '';
  const explicitMediaId = opts.mediaId || '';

  const key = [
    title,
    episodeIndex,
    episodeTitle,
    maxSeg,
    sourcesParam,
    explicitProvider,
    explicitMediaId,
  ].join('|');
  const cached = cacheGet(key);
  if (cached) return cached;

  if (explicitProvider && explicitMediaId) {
    const src = getSource(explicitProvider);
    if (!src) return null;
    const hit = await fetchForCandidate(
      src,
      { mediaId: explicitMediaId, title: title || explicitMediaId },
      episodeIndex,
      episodeTitle,
      maxSeg
    );
    let candidates = [];
    if (title) {
      const sRes = await searchAll(title, parseEnabledSources(sourcesParam));
      candidates = buildCandidates(sRes.perSource);
    }
    const out = hit
      ? { ...hit, candidates }
      : {
          provider: src.key,
          display: src.display,
          mediaId: explicitMediaId,
          mediaTitle: title || '',
          episodeTitle: '',
          count: 0,
          comments: [],
          candidates,
        };
    if (hit && hit.count > 0) cacheSet(key, out);
    return out;
  }

  const enabled = parseEnabledSources(sourcesParam);
  const { perSource, flat } = await searchAll(title, enabled);
  const candidates = buildCandidates(perSource);
  if (!flat.length) {
    return {
      provider: enabled[0] ? enabled[0].key : 'bilibili',
      display: enabled[0] ? enabled[0].display : '哔哩哔哩',
      mediaTitle: '',
      episodeTitle: '',
      count: 0,
      comments: [],
      candidates,
    };
  }

  // 每个源取最匹配的前 2 个候选并发尝试，优先选标题匹配分高且有弹幕的源（同档选弹幕更多者）
  const topPerSource = [];
  for (const s of perSource) {
    const good = s.media.filter((m) => m.matchScore >= 0.45);
    const pick = (good.length ? good : s.media).slice(0, 2);
    for (const m of pick) topPerSource.push({ src: getSource(s.key), cand: m });
  }

  const settled = await Promise.all(
    topPerSource.slice(0, 8).map(async ({ src, cand }) => {
      if (!src) return null;
      const hit = await fetchForCandidate(src, cand, episodeIndex, episodeTitle, maxSeg);
      if (!hit) return null;
      return { hit, matchScore: cand.matchScore || 0 };
    })
  );
  const valid = settled.filter(Boolean);
  if (valid.length) {
    valid.sort((a, b) => {
      const tierDiff = Math.round(b.matchScore * 5) - Math.round(a.matchScore * 5);
      if (tierDiff !== 0) return tierDiff;
      return b.hit.count - a.hit.count;
    });
    const best = { ...valid[0].hit, candidates };
    cacheSet(key, best);
    return best;
  }

  return {
    provider: enabled[0] ? enabled[0].key : 'bilibili',
    display: enabled[0] ? enabled[0].display : '哔哩哔哩',
    mediaTitle: '',
    episodeTitle: '',
    count: 0,
    comments: [],
    candidates,
  };
}

function mount(router) {
  router.get('/danmaku/sources', wrap(async function () {
    return { sources: listSources() };
  }));

  router.get('/danmaku/search', wrap(async function (req, res, ctx) {
    const title = String(ctx.query.title || '').trim();
    if (!title) return { sources: [], media: [] };
    const sourcesList = parseEnabledSources(ctx.query.sources);
    const { perSource, flat } = await searchAll(title, sourcesList);
    return { sources: perSource, media: flat };
  }));

  router.get('/danmaku/episodes', wrap(async function (req, res, ctx) {
    const mediaId = String(ctx.query.mediaId || '').trim();
    const provider = String(ctx.query.provider || 'bilibili').trim();
    if (!mediaId) return { episodes: [] };
    const src = getSource(provider);
    if (!src) return { episodes: [] };
    return { provider: src.key, episodes: await src.episodes(mediaId) };
  }));

  router.get('/danmaku/list', wrap(async function (req, res, ctx) {
    const episodeId = String(ctx.query.episodeId || '').trim();
    const provider = String(ctx.query.provider || 'bilibili').trim();
    if (!episodeId) return { comments: [] };
    const src = getSource(provider);
    if (!src) return { comments: [] };
    const maxSeg = Math.min(Number(ctx.query.maxSeg) || 12, 40);
    const comments = await src.comments(episodeId, { maxSeg });
    return { provider: src.key, count: comments.length, comments };
  }));

  router.get('/danmaku/match', wrap(async function (req, res, ctx) {
    const title = String(ctx.query.title || '').trim();
    const provider = String(ctx.query.provider || '').trim();
    const mediaId = String(ctx.query.mediaId || '').trim();
    if (!title && !(provider && mediaId)) return null;
    const episode = Number(ctx.query.episode) || 1;
    const episodeTitle = String(ctx.query.episodeTitle || '').trim();
    const maxSeg = Math.min(Number(ctx.query.maxSeg) || 12, 40);
    const result = await match({
      title,
      episode,
      episodeTitle,
      maxSeg,
      sources: ctx.query.sources || '',
      provider,
      mediaId,
    });
    return (
      result || {
        provider: provider || 'bilibili',
        mediaTitle: '',
        episodeTitle: '',
        count: 0,
        comments: [],
        candidates: [],
      }
    );
  }));
}

module.exports = { mount, match, score, normalize };
