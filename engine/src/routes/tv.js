'use strict';
/**
 * /home, /category, /detail, /play, /search, /search/stream, /lives 路由
 */

const { wrap, readBody, CORS } = require('../lib/router');
const quarkEngine = require('../engines/quark');
const ucEngine = require('../engines/uc');
const baiduEngine = require('../engines/baidu');
const aliyunEngine = require('../engines/aliyun');
const PA = require('../lib/panauth');
const { probeLiveSource } = require('../lib/live-prober');
const proxyRoutes = require('./proxy');
const responseCache = require('../lib/response-cache');
const lineStats = require('../lib/line-stats');
const m3u8Lib = require('../lib/m3u8');
const sniffer = require('../lib/sniffer');
const usageStats = require('../lib/usage-stats');
const { resolveDataDir } = require('../lib/db');

const HOME_TTL_MS = 5 * 60 * 1000;
const CATEGORY_TTL_MS = 3 * 60 * 1000;
// 详情（不含播放地址解析）短缓存：同一影片反复点进点出不再打上游；
// 直链本身由 /play 实时解析，所以这里缓存 90s 不会拿到过期地址。
const DETAIL_TTL_MS = 90 * 1000;

function getSiteOrVirtual(ctx, key) {
  if (key === 'builtin_quark' && PA.getCookie('quark')) {
    return {
      key: 'builtin_quark',
      repo_id: '_virtual',
      name: '我的夸克网盘',
      type: 'quark',
      api: 'quark://my-drive',
      ext: '',
      jar: '',
      enabled: 1,
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      headers: {}
    };
  }
  if (key === 'builtin_uc' && PA.getCookie('uc')) {
    return {
      key: 'builtin_uc',
      repo_id: '_virtual',
      name: '我的UC网盘',
      type: 'uc',
      api: 'uc://my-drive',
      ext: '',
      jar: '',
      enabled: 1,
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      headers: {}
    };
  }
  const site = ctx.db.getSite(key);
  if (site) return site;
  if (ctx.query && ctx.query.api) {
    return {
      key,
      repo_id: '__luna__',
      name: String(ctx.query.name || key),
      type: 'cms',
      api: String(ctx.query.api),
      ext: '',
      jar: '',
      enabled: 1,
      searchable: 1,
      quickSearch: 1,
      filterable: 1,
      headers: {},
    };
  }
  throw Object.assign(new Error('未知站点: ' + key), { code: 'NOT_FOUND' });
}


/** 统一给线路记一次健康数据（详情/首页取址耗时即「起播前耗时」） */
async function timedSite(siteKey, fn, kind) {
  const started = Date.now();
  try {
    const value = await fn();
    lineStats.record(siteKey, { ok: true, ms: Date.now() - started });
    if (kind === 'detail') usageStats.bump('detail_ok', siteKey);
    return value;
  } catch (err) {
    lineStats.record(siteKey, { ok: false });
    if (kind === 'detail') usageStats.bump('detail_fail', siteKey);
    throw err;
  }
}

async function linesRank(req, res, ctx) {
  const site = String(ctx.query.site || '');
  if (site) {
    const info = ctx.db ? ctx.db.getSite(site) : null;
    return {
      site: site,
      name: info ? (info.name || site) : site,
      score: Number(lineStats.score(site).toFixed(3)),
      entry: lineStats.get(site),
    };
  }
  const includeAll = ctx.query.all === '1';
  const siteList = ctx.db ? ctx.db.listSites(includeAll ? {} : { enabledOnly: true }) : [];
  const siteByKey = new Map(siteList.map((s) => [s.key, s]));
  const rawLines = lineStats.snapshot();
  const lines = (ctx.db ? rawLines.filter((l) => siteByKey.has(l.site)) : rawLines).map((l) => {
    const s = siteByKey.get(l.site) || null;
    return Object.assign({}, l, {
      name: s ? (s.name || l.site) : l.site,
      repo_name: s ? (s.repo_name || '') : '',
    });
  });
  return { lines: lines };
}

/** 读取并解析 JSON 请求体（引擎的 ctx 不带 body，需要自己收流） */
function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch (_) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

async function linesRecord(req, res, ctx) {
  const body = await readJsonBody(req);
  const site = String(body.site || '');
  if (!site) throw Object.assign(new Error('缺少 site'), { code: 'BAD_REQUEST' });
  lineStats.record(site, {
    ok: body.ok === true ? true : body.ok === false ? false : undefined,
    ms: Number(body.ms) || 0,
    plays: Number(body.plays) || 0,
  });
  if (Number(body.plays) > 0) usageStats.bump('plays', site);
  return { site: site, score: Number(lineStats.score(site).toFixed(3)) };
}

async function home(req, res, ctx) {
  const key = String(ctx.query.site || '');
  if (!key) throw Object.assign(new Error('缺少 site 参数'), { code: 'BAD_REQUEST' });
  const site = getSiteOrVirtual(ctx, key);
  const noCache = ctx.query.nocache === '1' || ctx.query.refresh === '1';
  if (noCache) responseCache.delPrefix(`home:${site.key}`);
  const data = await timedSite(site.key, () => responseCache.wrap(`home:${site.key}`, HOME_TTL_MS, () => ctx.spider.home(site)));
  const list = (data && data.list) || [];
  const cls = (data && data.class) || [];
  if (!list.length && !cls.length) {
    // 绝不把瞬时上游波动返回的空首页写死进缓存
    responseCache.delPrefix(`home:${site.key}`);
  }
  proxyRoutes.recordPosters(list);
  return {
    site: site.key,
    site_name: site.name,
    type: site.type,
    class: cls,
    list: list,
    filters: (data && data.filters) || {}
  };
}

async function category(req, res, ctx) {
  const key = String(ctx.query.site || '');
  if (!key) throw Object.assign(new Error('缺少 site 参数'), { code: 'BAD_REQUEST' });
  const site = getSiteOrVirtual(ctx, key);
  const tid = String(ctx.query.tid || ctx.query.type_id || '');
  const page = Math.max(1, Number(ctx.query.page) || 1);
  const extend = ctx.query.extend || '';
  const noCache = ctx.query.nocache === '1' || ctx.query.refresh === '1';
  const cacheKey = `cat:${site.key}:${tid}:${page}:${extend}`;
  if (noCache) responseCache.delPrefix(`cat:${site.key}:`);
  const data = await timedSite(site.key, () =>
    responseCache.wrap(cacheKey, CATEGORY_TTL_MS, () =>
      ctx.spider.category(site, { tid: tid, page: page, extend: extend })
    )
  );
  const list = (data && data.list) || [];
  if (!list.length) {
    responseCache.delPrefix(cacheKey);
  }
  proxyRoutes.recordPosters(list);
  return {
    site: site.key,
    site_name: site.name,
    tid: tid,
    page: (data && data.page) || page,
    pagecount: (data && data.pagecount) || 1,
    total: (data && data.total) || list.length,
    limit: (data && data.limit) || list.length,
    list: list
  };
}

async function resolveDetailInternal(ctx, site, id) {
  const data = await timedSite(site.key, () => ctx.spider.detail(site, id), 'detail');
  const vod = (data && data.vod) || null;
  if (vod && vod.vod_name && vod.vod_pic) {
    proxyRoutes.recordPoster(vod.vod_name, vod.vod_pic);
  }
  const out = {
    site: site.key,
    site_name: site.name,
    vod: vod,
    play_from: (data && data.play_from) || [],
    episodes: (data && data.episodes) || [],
    episodes_src: (data && data.episodes_src) || '',
    episodes_by_src: (data && data.episodes_by_src) || {},
    flags: (data && data.flags) || {}
  };
  try {
    await quarkEngine.expandDetailQuarkShares(out);
    await ucEngine.expandDetailUcShares(out);
    quarkEngine.setExpandedDetail(site.key, id, out);
  } catch (e) {}
  return out;
}

async function detail(req, res, ctx) {
  const key = String(ctx.query.site || '');
  const id = String(ctx.query.id || ctx.query.ids || ctx.query.vod_id || '');
  if (!key || !id) throw Object.assign(new Error('缺少 site 或 id 参数'), { code: 'BAD_REQUEST' });
  const site = getSiteOrVirtual(ctx, key);
  const noCache = ctx.query.nocache === '1' || ctx.query.refresh === '1';
  if (noCache) return await resolveDetailInternal(ctx, site, id);
  return await responseCache.wrap(
    'detail:' + site.key + ':' + id,
    DETAIL_TTL_MS,
    () => resolveDetailInternal(ctx, site, id)
  );
}

async function tryPanEngines(rawUrl, siteKey, id, chosenFlag, epIdx, avail, epName, preferredRes) {
  if (!rawUrl) return null;
  const s = String(rawUrl).trim();
  if (s.indexOf('quark_share:') === 0) {
    return await quarkEngine.playShareToken(s, siteKey, id, chosenFlag, epIdx, avail, epName, preferredRes);
  }
  if (s.indexOf('uc_share:') === 0) {
    return await ucEngine.playShareToken(s, siteKey, id, chosenFlag, epIdx, avail, epName);
  }
  const qPayload = quarkEngine.extractQuarkFilePayload(s, chosenFlag);
  if (qPayload) {
    return await quarkEngine.playQuarkFilePayload(qPayload, siteKey, id, chosenFlag, epIdx, avail, epName, preferredRes);
  }
  const uPayload = ucEngine.extractUcFilePayload(s, chosenFlag);
  if (uPayload) {
    return await ucEngine.playUcFilePayload(uPayload, siteKey, id, chosenFlag, epIdx, avail, epName);
  }
  const bPayload = baiduEngine.extractBaiduFilePayload(s, chosenFlag);
  if (bPayload) {
    return await baiduEngine.playBaiduFilePayload(bPayload, siteKey, id, chosenFlag, epIdx, avail);
  }
  const aPayload = aliyunEngine.extractAliyunFilePayload(s, chosenFlag);
  if (aPayload) {
    return await aliyunEngine.playAliyunFilePayload(aPayload, siteKey, id, chosenFlag, epIdx, avail);
  }
  if (quarkEngine.extractQuarkShare(s)) {
    return await quarkEngine.playShareUrl(s, siteKey, id, chosenFlag, epIdx, preferredRes);
  }
  if (ucEngine.extractUcShare(s)) {
    return await ucEngine.playShareUrl(s, siteKey, id, chosenFlag, epIdx);
  }
  return null;
}

async function resolvePlayInternal(ctx, site, id, flag, ep, proxyPrefix, prefetchedDetail) {
  const epIdx = Number(ep) || 0;
  const preferredRes = String((ctx.query && ctx.query.res) || '').trim().toLowerCase();
  let r = null;
  const vodIdParam = String((ctx.query && ctx.query.vod_id) || '');
  let exp = prefetchedDetail || quarkEngine.getExpandedDetail(site.key, vodIdParam || id);
  let availFromExp = (exp && ((exp.play_from && exp.play_from.length) ? exp.play_from : Object.keys(exp.episodes_by_src || {}))) || [];

  async function tryFromExp(detailObj) {
    if (!detailObj || !detailObj.episodes_by_src) return null;
    const bySrc = detailObj.episodes_by_src;
    const avail = (detailObj.play_from && detailObj.play_from.length) ? detailObj.play_from : Object.keys(bySrc);
    const chosenFlag = (flag && bySrc[flag] && bySrc[flag].length) ? flag : (avail[0] || '');
    const eps = bySrc[chosenFlag] || [];
    const epObj = eps[epIdx] || eps[0];
    if (epObj && epObj.url) {
      return await tryPanEngines(String(epObj.url), site.key, vodIdParam || id, chosenFlag, epIdx, avail, epObj.name, preferredRes);
    }
    return null;
  }

  r = await tryFromExp(exp);

  // 若传入的 id 本身已经是网盘载荷 / 分享链接，优先由内置网盘引擎（带用户 Cookie）直连解析，避免 JAR 爬虫报错
  if (!r) {
    r = await tryPanEngines(id, site.key, vodIdParam || id, flag, epIdx, availFromExp, '', preferredRes);
  }

  // 若 detail 缓存尚未建立且属于 JAR 网盘线路，先懒加载一次 detail 获取真实 episode payload 再交由内置网盘引擎处理
  if (!r && !exp && site.type === 'spider_jar' && /夸|quark|qk|优汐|优视|(?<![a-z])uc(?![a-z])|百度|baidu|阿里|ali/i.test(String(flag || ''))) {
    exp = await resolveDetailInternal(ctx, site, vodIdParam || id).catch(() => null);
    availFromExp = (exp && ((exp.play_from && exp.play_from.length) ? exp.play_from : Object.keys(exp.episodes_by_src || {}))) || [];
    r = await tryFromExp(exp);
  }

  if (!r) {
    r = await ctx.spider.play(site, { id: id, flag: flag, ep: ep });
    const rawPlay = String((r && (r.url || r.play_url)) || '');
    const usedFlag = (r && r.flag) || flag;
    const panRes = await tryPanEngines(rawPlay, site.key, vodIdParam || id, usedFlag, epIdx, (r && r.available_srcs) || availFromExp, r && r.name);
    if (panRes) r = panRes;
  }

  let url = String(r.url || '').trim();
  if (/^(?:null|undefined)$/i.test(url)) url = '';
  if (!/^https?:\/\//i.test(url) && !/^\/api\/tvbox\/android-proxy/i.test(url) && !/^data:/i.test(url)) {
    const qParts = url.split('#').map((x) => x.trim()).filter(Boolean);
    for (const part of qParts) {
      const m = part.match(/^[^,]{1,24},\s*(https?:\/\/.+)$/i);
      if (m && m[1]) {
        url = m[1].trim();
        break;
      }
    }
  }
  const headers = Object.assign({}, r.headers || {});
  let parsedType = r.type || '';
  const looksLikeJsonParserApi =
    /^https?:\/\//i.test(url) &&
    !/\.(m3u8?|mp4|mkv|flv|ts|mov|webm)(\?|$)/i.test(url) &&
    (/[?&](?:key|url)=|\/api\/?(?:\?|$)|\/json/i.test(url));
  if (looksLikeJsonParserApi && (Number(r.parse) || 0) === 0) {
    try {
      const uResp = await fetch(url, {
        headers: Object.assign({ Accept: 'application/json, text/plain, */*' }, headers),
        signal: AbortSignal.timeout(5000)
      });
      if (!uResp.ok) {
        throw Object.assign(new Error('解析接口返回 HTTP ' + uResp.status), { code: 'PLAY_RESOLVE_FAILED' });
      }
      const ctype = String(uResp.headers.get('content-type') || '').toLowerCase();
      const rawTxt = await uResp.text();
      const trimmed = rawTxt.trim();
      if (ctype.includes('json') || trimmed.startsWith('{')) {
        let uj = null;
        try { uj = JSON.parse(trimmed); } catch (_) { uj = null; }
        const extracted = uj && (uj.url || (uj.data && uj.data.url) || uj.play_url || (uj.data && uj.data.play_url));
        if (extracted && /^https?:\/\//i.test(String(extracted).trim())) {
          url = String(extracted).trim();
          if (uj.header && typeof uj.header === 'object') Object.assign(headers, uj.header);
          if (uj.headers && typeof uj.headers === 'object') Object.assign(headers, uj.headers);
          if (/\.m3u8?(\?|$)/i.test(url)) parsedType = 'hls';
          else if (/\.mp4(\?|$)/i.test(url)) parsedType = 'mp4';
        } else {
          const msg = (uj && (uj.msg || uj.message || uj.error)) || '解析接口未返回可播放流地址';
          throw Object.assign(new Error(String(msg)), { code: 'PLAY_RESOLVE_FAILED' });
        }
      } else if (trimmed.startsWith('<html') || trimmed.startsWith('<!DOCTYPE') || /<html/i.test(trimmed.slice(0, 120))) {
        throw Object.assign(new Error('解析接口返回网页而非视频流'), { code: 'PLAY_RESOLVE_FAILED' });
      }
    } catch (e) {
      if (e && e.code === 'PLAY_RESOLVE_FAILED') throw e;
      throw Object.assign(new Error('解析接口请求失败: ' + (e && e.message ? e.message : 'timeout')), { code: 'PLAY_RESOLVE_FAILED' });
    }
  }
  // 网页播放页嗅探（如 异世界动漫 / 央视少儿 / 旺旺 / 海纳 / 巴士动漫等）：
  // 当爬虫返回 HTML 播放页或 parse=1 时，尝试 Stage1 HTTP/CCTV 直解 + Stage2 无头 Chromium 嗅探真实流地址
  if (sniffer.shouldSniffPlayUrl(url, r.parse)) {
    try {
      const sniffed = await sniffer.sniff(url, headers);
      if (sniffed && sniffed.url && /^https?:\/\//i.test(sniffed.url)) {
        url = sniffed.url;
        if (sniffed.headers && typeof sniffed.headers === 'object') {
          Object.assign(headers, sniffed.headers);
        }
        if (/\.m3u8?(\?|#|$)/i.test(url)) parsedType = 'm3u8';
        else if (/\.mp4(\?|#|$)/i.test(url)) parsedType = 'mp4';
        else if (/\.flv(\?|#|$)/i.test(url)) parsedType = 'flv';
        r = Object.assign({}, r, { parse: 0 });
      }
    } catch (_) {}
  }
  const referer = headers.Referer || headers.referer || '';
  let proxyUrl = '';
  let resolvedType = parsedType || r.type || 'proxy';
  if (/^data:application\/vnd\.apple\.mpegurl/i.test(url)) {
    resolvedType = 'm3u8';
    proxyUrl = url;
  } else if (/^\/api\/tvbox\/android-proxy/i.test(url)) {
    proxyUrl = url;
  } else if (/^https?:\/\//i.test(url)) {
    const isRemux = r.remux === 'mp4' || resolvedType === 'mkv' || /\.mkv([?#]|$)/i.test(url);
    if (isRemux) resolvedType = 'mp4';
    proxyUrl = isRemux
      ? (proxyPrefix + '/proxy/remux?url=' + encodeURIComponent(url) + '&acodec=' + encodeURIComponent(r.acodec || 'copy'))
      : (proxyPrefix + '/proxy?url=' + encodeURIComponent(url));
    if (referer) proxyUrl += '&referer=' + encodeURIComponent(referer);
  }

  if (!url && !proxyUrl && r.pan_state !== 'need_login') {
    throw Object.assign(new Error('未获取到有效播放地址'), { code: 'PLAY_RESOLVE_FAILED' });
  }

  const qualitiesOut = Array.isArray(r.qualities)
    ? r.qualities.map((q) => {
        const qUrl = String(q.url || '').trim();
        let qProxy = '';
        if (/^https?:\/\//i.test(qUrl)) {
          const qRemux = q.remux === 'mp4' || q.type === 'mkv' || /\.mkv([?#]|$)/i.test(qUrl);
          qProxy = qRemux
            ? (proxyPrefix + '/proxy/remux?url=' + encodeURIComponent(qUrl) + '&acodec=' + encodeURIComponent(q.acodec || 'copy'))
            : (proxyPrefix + '/proxy?url=' + encodeURIComponent(qUrl));
          if (referer) qProxy += '&referer=' + encodeURIComponent(referer);
        }
        return {
          id: q.id,
          label: q.label,
          width: Number(q.width) || 0,
          height: Number(q.height) || 0,
          url: qUrl,
          proxy_url: qProxy,
          type: q.remux === 'mp4' ? 'mp4' : (q.type || resolvedType),
          current: !!q.current
        };
      })
    : [];

  return {
    site: r.site || site.key,
    vod_id: String(r.vod_id || id),
    flag: r.flag || flag,
    ep: String(r.ep === undefined ? ep : r.ep),
    url: url,
    proxy_url: proxyUrl,
    type: resolvedType,
    headers: headers,
    play_url: r.play_url || '',
    parse: r.parse === 'pan_login' ? 'pan_login' : (Number(r.parse) || 0),
    engine: r.engine || site.type,
    available_srcs: r.available_srcs || [],
    name: r.name || '',
    pan_provider: r.pan_provider || '',
    pan_state: r.pan_state || '',
    current_quality: r.current_quality || '',
    qualities: qualitiesOut
  };
}

async function play(req, res, ctx) {
  const key = String(ctx.query.site || '');
  const id = String(ctx.query.id || ctx.query.ids || ctx.query.vod_id || '');
  if (!key || !id) throw Object.assign(new Error('缺少 site 或 id 参数'), { code: 'BAD_REQUEST' });
  const site = getSiteOrVirtual(ctx, key);
  const flag = String(ctx.query.flag || ctx.query.src || '');
  const ep = ctx.query.ep === undefined || ctx.query.ep === '' ? 0 : ctx.query.ep;
  const proxyPrefix = ctx.query.prefix || ctx.query.proxyPrefix || '/api/tvbox';
  return await resolvePlayInternal(ctx, site, id, flag, ep, proxyPrefix, null);
}

function getSearchTargets(ctx) {
  const repoId = ctx.query.repo_id ? String(ctx.query.repo_id) : '';
  const explicitKeys = ctx.query.sites ? String(ctx.query.sites).split(',').map((s) => s.trim()).filter(Boolean) : [];
  let targets;
  if (explicitKeys.length) {
    targets = explicitKeys.map((k) => {
      try { return getSiteOrVirtual(ctx, k); } catch (e) { return null; }
    }).filter((s) => s && s.enabled && s.searchable);
  } else {
    targets = ctx.db.listSites({ enabledOnly: true, searchableOnly: true, repo_id: repoId || undefined });
    if (!repoId && PA.getCookie('quark')) {
      targets.unshift(getSiteOrVirtual(ctx, 'builtin_quark'));
    }
    if (!repoId && PA.getCookie('uc')) {
      targets.unshift(getSiteOrVirtual(ctx, 'builtin_uc'));
    }
  }
  return targets;
}

function withTimeoutPromise(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(new Error((label || 'task') + ' timeout(' + ms + 'ms)'));
      }, ms);
    })
  ]).finally(function () { clearTimeout(timer); });
}

function isValidSearchItem(it) {
  if (!it) return false;
  const vid = String(it.vod_id || '').trim();
  const vname = String(it.vod_name || '').trim();
  if (!vid || !vname || vid.startsWith('msearch:')) return false;
  if (/[{}]|font-size\s*:|请检查您输入的关键词|换另一个相似的词/i.test(vname)) {
    return false;
  }
  if ((vid.length > 120 || vname.length > 120) && /主演[：:]|查看详情|导演[：:]|简介[：:]/.test(vid + vname)) {
    return false;
  }
  return true;
}

function filterJunkDump(items, wd) {
  if (!Array.isArray(items) || items.length < 10) return items;
  const core = String(wd || '')
    .replace(/[\s\u3000·\-_:：()（）【】[\]《》'"!！?？,，.。/]+/g, '')
    .toLowerCase();
  if (core.length < 2) return items;
  const grams = [];
  for (let i = 0; i <= core.length - 2 && grams.length < 12; i++) {
    grams.push(core.slice(i, i + 2));
  }
  const hasAnyRelevant = items.some((it) => {
    const n = String(it.vod_name || '').toLowerCase();
    return grams.some((g) => n.includes(g));
  });
  return hasAnyRelevant ? items : [];
}

function isNonPlayableCatalogSite(s) {
  const n = String((s && s.name) || '');
  const a = String((s && s.api) || '');
  if (/^(?:csp_Douban|FishConfig|MDrive|YGP|alllive|MTV1|csp_LocalFile|csp_Push)$/i.test(a)) return true;
  return /豆瓣|片单|配置|push|直播|预告|音乐|听歌|听书|戏曲|短视频|短视|相声|小品|商店|设置|急救|教学|编程|武术|地理|DJ|MTV|看球|我的云盘/i.test(n);
}

function isPanOnlySite(s) {
  const n = String((s && s.name) || '');
  const a = String((s && s.api) || '');
  return /(quark|uc|ali|115|夸克|云盘|网盘|pan)/i.test(n + ' ' + a);
}

function getProbeHealthTier(s) {
  const p = s && s.probe;
  if (p && p.ok === true) return 0; // 已探活可用
  if (!p || !p.at) return 1;        // 尚未探活
  return 2;                         // 显式探活失败
}

async function searchAll(req, res, ctx) {
  const wd = String(ctx.query.wd || '').trim();
  if (!wd) throw Object.assign(new Error('缺少搜索词 wd'), { code: 'BAD_REQUEST' });
  const explicitSites = !!(ctx.query.sites && String(ctx.query.sites).trim());
  let targets = getSearchTargets(ctx);
  if (ctx.query.exclude_sites) {
    const excluded = new Set(String(ctx.query.exclude_sites).split(',').map((k) => k.trim()).filter(Boolean));
    if (excluded.size > 0) {
      targets = targets.filter((s) => !excluded.has(s.key));
    }
  }

  if (!explicitSites) {
    const seenEndpoint = new Set();
    const filtered = [];
    for (const s of targets) {
      if (isNonPlayableCatalogSite(s)) continue;
      const sig = `${s.type}|${s.api}|${s.ext || ''}`;
      if (seenEndpoint.has(sig)) continue;
      seenEndpoint.add(sig);
      filtered.push(s);
    }
    // 熔断中的线路不参与聚合搜索（冷却结束后自动回归）
    const healthy = filtered.filter((s) => !lineStats.isCooling(s.key));
    const base = healthy.length > 0 ? healthy : filtered;
    const tier0Count = base.filter((s) => getProbeHealthTier(s) === 0).length;
    const activeTargets = tier0Count >= 30
      ? base.filter((s) => getProbeHealthTier(s) < 2)
      : base;

    const quarkLoggedIn = !!PA.getCookie('quark');
    activeTargets.sort((a, b) => {
      const aTier = getProbeHealthTier(a);
      const bTier = getProbeHealthTier(b);
      if (aTier !== bTier) return aTier - bTier;

      const aPan = isPanOnlySite(a) ? (quarkLoggedIn ? 1 : 2) : 0;
      const bPan = isPanOnlySite(b) ? (quarkLoggedIn ? 1 : 2) : 0;
      if (aPan !== bPan) return aPan - bPan;

      const aScore = lineStats.score(a.key);
      const bScore = lineStats.score(b.key);
      if (Math.abs(aScore - bScore) > 0.02) return bScore - aScore;

      const aLat = (a.probe && typeof a.probe.latency_ms === 'number' && a.probe.latency_ms > 0) ? a.probe.latency_ms : 9999;
      const bLat = (b.probe && typeof b.probe.latency_ms === 'number' && b.probe.latency_ms > 0) ? b.probe.latency_ms : 9999;
      return aLat - bLat;
    });
    targets = activeTargets;
  }

  const nonJar = explicitSites
    ? targets.filter((s) => s.type !== 'spider_jar')
    : targets.filter((s) => s.type !== 'spider_jar').slice(0, 80);
  const jar = (() => {
    const allJar = targets.filter((s) => s.type === 'spider_jar');
    if (explicitSites) return allJar;
    // 为健康网盘 JAR 预留最多 8 个保底名额，避免普通 JAR 占满 24 个后网盘线路归零
    const panJar = allJar.filter((s) => isPanOnlySite(s)).slice(0, 8);
    const panSet = new Set(panJar.map((s) => s.key));
    const restJar = allJar.filter((s) => !panSet.has(s.key)).slice(0, Math.max(0, 24 - panJar.length));
    return panJar.concat(restJar);
  })();
  const results = [];
  const errors = [];
  const hitSites = new Set();
  const startedAt = Date.now();
  let finished = false;
  let resolveEarly = null;

  function maybeResolveEarly() {
    if (!explicitSites && !finished && hitSites.size >= 22 && (Date.now() - startedAt) >= 3200 && resolveEarly) {
      resolveEarly();
    }
  }

  async function runQueue(list, limit, perSiteMs) {
    let idx = 0;
    const workers = Math.min(limit, list.length);
    if (workers <= 0) return;
    await Promise.all(
      Array.from({ length: workers }, async function () {
        while (idx < list.length && !finished) {
          const s = list[idx++];
          try {
            const r = await withTimeoutPromise(ctx.spider.search(s, wd, 1), perSiteMs, s.name);
            const rawItems = (r && r.list) || [];
            proxyRoutes.recordPosters(rawItems);
            const listItems = filterJunkDump(rawItems.filter(isValidSearchItem), wd)
              .map((it) => Object.assign({ site: s.key, site_name: s.name, site_type: s.type }, it));
            if (listItems.length) {
              results.push.apply(results, listItems);
              hitSites.add(s.key);
              maybeResolveEarly();
            }
          } catch (e) {
            errors.push({ site: s.key, name: s.name, error: e.message });
          }
        }
      })
    );
  }

  const earlyTimer = setInterval(maybeResolveEarly, 250);
  try {
    await Promise.race([
      Promise.allSettled([
        runQueue(nonJar, explicitSites ? 6 : 16, explicitSites ? 6000 : 3500),
        runQueue(jar, explicitSites ? 2 : 6, explicitSites ? 6500 : 4500)
      ]),
      new Promise((resolve) => {
        resolveEarly = resolve;
        setTimeout(resolve, explicitSites ? 8500 : 6500);
      })
    ]);
  } finally {
    clearInterval(earlyTimer);
    finished = true;
  }
  return { wd: wd, total_sites: nonJar.length + jar.length, list: results, errors: errors };
}

async function searchStream(req, res, ctx) {
  const wd = String(ctx.query.wd || '').trim();
  if (!wd) throw Object.assign(new Error('缺少搜索词 wd'), { code: 'BAD_REQUEST' });
  const targets = getSearchTargets(ctx);

  res.writeHead(200, Object.assign({}, CORS, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store',
    Connection: 'keep-alive'
  }));
  function sendEvent(ev, data) {
    if (res.writableEnded) return;
    res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }

  let idx = 0;
  let totalItems = 0;
  async function worker() {
    while (idx < targets.length && !res.writableEnded) {
      const s = targets[idx++];
      sendEvent('site_begin', { site: s.key, name: s.name, type: s.type });
      try {
        const r = await ctx.spider.search(s, wd, 1);
        const list = ((r && r.list) || [])
          .filter(isValidSearchItem)
          .map((it) => Object.assign({ site: s.key, site_name: s.name, site_type: s.type }, it));
        totalItems += list.length;
        sendEvent('site_result', { site: s.key, name: s.name, list: list });
      } catch (e) {
        sendEvent('site_error', { site: s.key, name: s.name, error: e.message });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, Math.max(1, targets.length)) }, worker));
  sendEvent('done', { wd: wd, total_sites: targets.length, total_items: totalItems });
  res.end();
}

async function lives(req, res, ctx) {
  return ctx.db.listLives({
    repoId: ctx.query.repo_id ? String(ctx.query.repo_id) : '',
    id: ctx.query.id ? String(ctx.query.id) : '',
    all: ctx.query.all === '1',
    includeChannels: ctx.query.includeChannels === '1' || !!ctx.query.id
  });
}

async function patchLive(req, res, ctx) {
  const id = String(ctx.params.id || '');
  const body = await readBody(req);
  const j = body.json || {};
  const patch = {};
  if (j.enabled !== undefined) patch.enabled = j.enabled ? 1 : 0;
  if (j.name !== undefined) patch.name = String(j.name);
  const updated = ctx.db.updateLive(id, patch);
  if (!updated) throw Object.assign(new Error('未找到直播源: ' + id), { code: 'NOT_FOUND' });
  return updated;
}

async function probeLives(req, res, ctx) {
  const body = await readBody(req);
  const j = body.json || {};
  const autoDisable = j.autoDisable !== false;
  const reEnableAlive = j.reEnableAlive !== false;
  const maxChannels = Math.max(10, Math.min(300, Number(j.maxChannels) || 120));
  const timeout = Math.max(2000, Math.min(8000, Number(j.timeout) || 4500));

  let targets = Array.isArray(j.ids) && j.ids.length
    ? j.ids.map((id) => ctx.db.getLive(String(id), false)).filter(Boolean)
    : ctx.db.listLives({ all: true });

  // 对 URL 去重避免多个仓库引用同一条外部源时重复测速（仍分别写入每条记录）
  const resultCache = new Map();
  const results = [];

  for (const live of targets) {
    const cacheKey = (live.url || '') + '|' + (live.ua || '');
    let r;
    if (resultCache.has(cacheKey)) {
      const cached = resultCache.get(cacheKey);
      const sourceKey = `tvbox_live:${live.id}`;
      r = {
        probe: Object.assign({}, cached.probe),
        checked_channels: (cached.checked_channels || []).map((ch, idx) =>
          Object.assign({}, ch, { id: `${sourceKey}-ok-${idx}` })
        )
      };
    } else {
      r = await probeLiveSource(live, { maxChannels, timeout });
      resultCache.set(cacheKey, r);
    }

    const patch = {
      probe: r.probe,
      checked_channels: r.checked_channels
    };
    if (autoDisable && !r.probe.ok) patch.enabled = 0;
    else if (reEnableAlive && r.probe.ok) patch.enabled = 1;

    ctx.db.updateLive(live.id, patch);
    results.push({
      id: live.id,
      name: live.name,
      repo_id: live.repo_id,
      enabled: patch.enabled !== undefined ? patch.enabled : live.enabled,
      probe: r.probe
    });
  }

  return {
    total: results.length,
    ok_count: results.filter((x) => x.probe && x.probe.ok).length,
    total_alive_channels: results.reduce((sum, x) => sum + ((x.probe && x.probe.alive_count) || 0), 0),
    results: results
  };
}

function decodeTvboxProxyHeaders(raw) {
  const out = {};
  if (!raw) return out;
  let text = String(raw).trim();
  if (!text) return out;
  // TVBox 常用 base64 编码 headers（如 "VXNlci1BZ2VudDpMYXZmJTJGNTcuODMuMTAw" -> "User-Agent:Lavf%2F57.83.100"）
  if (!text.includes(':') && !text.startsWith('{')) {
    try {
      const decoded = Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      if (decoded.includes(':') || decoded.startsWith('{')) text = decoded;
    } catch (_) {}
  }
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
          if (k && v != null) out[k] = String(v);
        }
        return out;
      }
    } catch (_) {}
  }
  for (const line of text.split(/\r?\n|&/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    let v = line.slice(idx + 1).trim();
    try {
      if (/%[0-9a-f]{2}/i.test(v)) v = decodeURIComponent(v);
    } catch (_) {}
    if (k && v) out[k] = v;
  }
  return out;
}

async function handleBuiltinAndroidProxy(doType, ctx, req, res) {
  const targetUrl = String((ctx.query && ctx.query.url) || '').trim();
  if (!/^https?:\/\//i.test(targetUrl)) return false;

  const extraHeaders = decodeTvboxProxyHeaders(ctx.query.headers || ctx.query.header || '');
  if (ctx.query.referer && !extraHeaders.Referer && !extraHeaders.referer) {
    extraHeaders.Referer = String(ctx.query.referer);
  }
  if (req.headers.range) extraHeaders.Range = req.headers.range;
  if (!extraHeaders['User-Agent'] && !extraHeaders['user-agent']) {
    extraHeaders['User-Agent'] = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
  }

  const up = await fetch(targetUrl, {
    headers: extraHeaders,
    redirect: 'follow',
    signal: AbortSignal.timeout(15000)
  });
  const respHeaders = Object.assign({}, CORS);
  const ct = up.headers.get('content-type') || '';
  const cr = up.headers.get('content-range');
  if (cr) respHeaders['Content-Range'] = cr;

  let buf = Buffer.from(await up.arrayBuffer());
  if (doType === 'm3u8' && up.ok) {
    const head = buf.slice(0, 128).toString('utf8');
    if (head.includes('#EXTM3U') || /mpegurl/i.test(ct)) {
      const ref = extraHeaders.Referer || extraHeaders.referer || '';
      const rewritten = m3u8Lib.rewritePlaylist(buf.toString('utf8'), up.url || targetUrl, ref, '/api/tvbox/proxy');
      buf = Buffer.from(rewritten, 'utf8');
      respHeaders['Content-Type'] = 'application/vnd.apple.mpegurl; charset=utf-8';
      respHeaders['Content-Length'] = String(buf.length);
      res.writeHead(200, respHeaders);
      res.end(buf);
      return true;
    }
  }
  if (ct) respHeaders['Content-Type'] = ct;
  respHeaders['Content-Length'] = String(buf.length);
  res.writeHead(up.status, respHeaders);
  res.end(buf);
  return true;
}

async function androidProxy(req, res, ctx) {
  const bridge = ctx.spider && ctx.spider.androidBridge;
  const base = (bridge && bridge.proxyBaseUrl) || 'http://127.0.0.1:9978';
  const qs = ctx.url.search || '';
  const doType = String((ctx.query && ctx.query.do) || '').toLowerCase();
  const target = base + '/proxy' + qs;
  const fwdHeaders = {};
  if (req.headers.range) fwdHeaders.Range = req.headers.range;

  let up = null;
  try {
    up = await fetch(target, { headers: fwdHeaders, signal: AbortSignal.timeout(20000) });
  } catch (_) {
    up = null;
  }

  // 若 ReDroid 桥接未实现 TVBox 客户端内置代理（do=m3u8 / do=dnsPic 返回 404），在引擎侧直接完成拉取与清单改写
  if ((!up || up.status === 404) && (doType === 'm3u8' || doType === 'dnspic')) {
    const handled = await handleBuiltinAndroidProxy(doType, ctx, req, res);
    if (handled) return;
  }
  if (!up) {
    res.writeHead(502, Object.assign({ 'Content-Type': 'application/json' }, CORS));
    res.end(JSON.stringify({ ok: false, error: 'android-proxy upstream unreachable' }));
    return;
  }

  const respHeaders = Object.assign({}, CORS);
  const ct = up.headers.get('content-type') || '';
  const cr = up.headers.get('content-range');
  const cl = up.headers.get('content-length');
  if (ct) respHeaders['Content-Type'] = ct;
  if (cr) respHeaders['Content-Range'] = cr;
  let buf = Buffer.from(await up.arrayBuffer());
  // 若返回 DASH MPD 或 HLS m3u8 清单，改写内部 127.0.0.1:9978/proxy 指向本机 /api/tvbox/android-proxy
  if (/dash\+xml|mpegurl|text\/xml|application\/xml/i.test(ct) || buf.slice(0, 64).toString('utf8').match(/#EXTM3U|<MPD\b/i)) {
    const rewritten = buf
      .toString('utf8')
      .replace(/http:\/\/(?:127\.0\.0\.1|localhost):99(?:78|66)\/proxy/gi, '/api/tvbox/android-proxy');
    buf = Buffer.from(rewritten, 'utf8');
    respHeaders['Content-Length'] = String(buf.length);
  } else if (cl) {
    respHeaders['Content-Length'] = cl;
  }
  res.writeHead(up.status, respHeaders);
  res.end(buf);
}

module.exports = {
  getSiteOrVirtual: getSiteOrVirtual,
  resolveDetailInternal: resolveDetailInternal,
  resolvePlayInternal: resolvePlayInternal,
  mount: function (router) {
    lineStats.configure(resolveDataDir());
    router.get('/lines/rank', wrap(linesRank));
    router.post('/lines/record', wrap(linesRecord));
    router.get('/home', wrap(home));
    router.get('/category', wrap(category));
    router.get('/detail', wrap(detail));
    router.get('/play', wrap(play));
    router.get('/search', wrap(searchAll));
    router.get('/search/stream', wrap(searchStream));
    router.get('/lives', wrap(lives));
    router.patch('/lives/:id', wrap(patchLive));
    router.post('/lives/probe', wrap(probeLives));
    router.get('/android-proxy', androidProxy);
    return router;
  }
};