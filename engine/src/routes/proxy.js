'use strict';
/**
 * /proxy, /proxy/m3u8, /proxy/remux, /img
 * 自动注入站点 Referer/UA 与夸克网盘 Cookie，支持 Range 与 MKV -> fMP4 无损转封装。
 */

const { spawn } = require('node:child_process');
const http = require('../lib/http');
const m3u8 = require('../lib/m3u8');
const { CORS, wrap } = require('../lib/router');
const quarkEngine = require('../engines/quark');
const ucEngine = require('../engines/uc');
const baiduEngine = require('../engines/baidu');

function getHeader(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const k = String(name).toLowerCase();
  return headers[k] || headers[name] || '';
}

// ── 有界内存分片缓存（用于下一集预缓存命中）──
const SEG_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const SEG_CACHE_MAX_ENTRY = 4 * 1024 * 1024;
const SEG_CACHE_TTL_MS = 180 * 1000;
const segCacheMap = new Map();
let segCacheBytes = 0;

function segCacheGet(key) {
  const rec = segCacheMap.get(key);
  if (!rec) return null;
  if (rec.exp <= Date.now()) {
    segCacheMap.delete(key);
    segCacheBytes = Math.max(0, segCacheBytes - rec.buf.length);
    return null;
  }
  segCacheMap.delete(key);
  segCacheMap.set(key, rec);
  return rec;
}

function segCacheSet(key, buf, contentType, extraHeaders) {
  if (!buf || buf.length === 0 || buf.length > SEG_CACHE_MAX_ENTRY) return;
  if (segCacheMap.has(key)) {
    const old = segCacheMap.get(key);
    segCacheBytes = Math.max(0, segCacheBytes - old.buf.length);
    segCacheMap.delete(key);
  }
  while (segCacheBytes + buf.length > SEG_CACHE_MAX_BYTES && segCacheMap.size > 0) {
    const first = segCacheMap.entries().next();
    if (first.done) break;
    segCacheMap.delete(first.value[0]);
    segCacheBytes = Math.max(0, segCacheBytes - first.value[1].buf.length);
  }
  segCacheMap.set(key, {
    buf: buf,
    type: contentType || 'application/octet-stream',
    headers: extraHeaders || {},
    exp: Date.now() + SEG_CACHE_TTL_MS
  });
  segCacheBytes += buf.length;
}

// ── 影片标题→封面索引（用于空封面或失效封面兜底）──
const POSTER_INDEX_MAX = 4000;
const posterIndex = new Map();

function cleanPosterTitle(raw) {
  return String(raw || '')
    .replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g, ' ')
    .replace(/\b(4K|2K|1080P|720P|HD|BD|WEB-?DL|HEVC|X265|H264)\b/gi, ' ')
    .replace(/(?:第[一二三四五六七八九十\d]+[季部番期]|全\d+集|全集|国语|粤语|日语|中字|双语|未删减|修复版|重制版|完结)$/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normPosterTitle(raw) {
  return cleanPosterTitle(raw)
    .replace(/[\s·\-_:：()（）【】[\]'"《》/]+/g, '')
    .toLowerCase();
}

function recordPoster(title, rawPic) {
  const t = normPosterTitle(title);
  const p = String(rawPic || '').trim();
  if (!t || t.length < 2 || !p || !/^(https?:)?\/\//i.test(p)) return;
  let arr = posterIndex.get(t);
  if (arr) {
    posterIndex.delete(t);
  } else {
    arr = [];
  }
  if (!arr.includes(p)) {
    arr.unshift(p);
    if (arr.length > 4) arr.length = 4;
  }
  posterIndex.set(t, arr);
  while (posterIndex.size > POSTER_INDEX_MAX) {
    const first = posterIndex.keys().next();
    if (first.done) break;
    posterIndex.delete(first.value);
  }
}

function recordPosters(list) {
  if (!Array.isArray(list)) return;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (it && it.vod_name && it.vod_pic) {
      recordPoster(it.vod_name, it.vod_pic);
    }
  }
}

function pickHeaders(site, referer, ua, targetUrl) {
  const h = {};
  const ref = referer || (site && site.referer) || '';
  const agent = ua || (site && site.ua) || http.UA;
  h['User-Agent'] = agent;
  if (ref) h.Referer = ref;
  const target = String(targetUrl || '');
  if (target) {
    if (/^https?:\/\/[^/]*\.quark\.cn(\/|$)/i.test(target)) {
      const qc = quarkEngine.getEffectiveCookie();
      if (qc) h.Cookie = qc;
      if (!h.Referer) h.Referer = 'https://pan.quark.cn/';
      h['User-Agent'] = quarkEngine.UA_PC;
    } else if (/^https?:\/\/[^/]*\.(?:uc\.cn|ucweb\.com)(\/|$)/i.test(target)) {
      const uc = ucEngine.getEffectiveCookie();
      if (uc) h.Cookie = uc;
      if (!h.Referer) h.Referer = 'https://drive.uc.cn/';
      h['User-Agent'] = ucEngine.UA_PC;
    } else if (/^https?:\/\/[^/]*(?:baidu\.com|baidupcs\.com)(\/|$)/i.test(target)) {
      const bc = baiduEngine.getEffectiveCookie();
      if (bc) h.Cookie = bc;
      if (/^https?:\/\/[^/]*(?:pcs\.baidu\.com|baidupcs\.com)\/file\//i.test(target)) {
        delete h.Referer;
        h['User-Agent'] = 'netdisk;P2SP;3.0.0.10';
      } else {
        if (!h.Referer) h.Referer = 'https://pan.baidu.com/';
        h['User-Agent'] = baiduEngine.UA_PC;
      }
    } else if (/^https?:\/\/[^/]*\.(?:alipan\.com|aliyundrive\.com|aliyundrive\.net)(\/|$)/i.test(target)) {
      if (!h.Referer) h.Referer = 'https://www.alipan.com/';
    }
  }
  return h;
}

function sanitizeTarget(url) {
  const u = String(url || '').trim();
  if (!u) throw Object.assign(new Error('缺少 url 参数'), { code: 'BAD_REQUEST', status: 400 });
  if (!/^https?:\/\//i.test(u)) throw Object.assign(new Error('仅支持 http/https: ' + u.slice(0, 100)), { code: 'BAD_REQUEST', status: 400 });
  return u;
}

function upstreamStatusTag(status) {
  if (status === 403) return 'upstream_403';
  if (status === 404) return 'upstream_404';
  if (status === 401) return 'upstream_401';
  if (status >= 500) return 'upstream_5xx';
  if (status >= 400) return 'upstream_' + status;
  return 'ok';
}

function sendUpstreamError(req, res, r, extra) {
  const tag = upstreamStatusTag(r.status);
  const body = Buffer.from(JSON.stringify(Object.assign({
    ok: false,
    error: { code: 'UPSTREAM_' + (r.status || 0), message: '源站返回 HTTP ' + r.status },
    proxy_status: tag,
    sample: String(r.text ? r.text() : '').slice(0, 200)
  }, extra || {})), 'utf8');
  res.writeHead(502, Object.assign({}, CORS, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Proxy-Status': tag
  }));
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(body);
}

async function sendStream(req, res, target, opt) {
  const cacheKey = 'seg:' + target;
  const wantCache = String(opt.cache || '') === '1';
  if (req.method === 'GET' && !req.headers.range) {
    const hit = segCacheGet(cacheKey);
    if (hit) {
      res.writeHead(200, Object.assign({}, CORS, hit.headers, {
        'Content-Type': hit.type,
        'Content-Length': hit.buf.length,
        'Cache-Control': 'no-store',
        'X-Cache': 'HIT',
        'X-Proxy-Status': 'ok'
      }));
      res.end(hit.buf);
      return;
    }
  }

  const headers = pickHeaders(opt.site, opt.referer, opt.ua, target);
  if (req.headers.range) headers.Range = req.headers.range;
  const method = req.method === 'HEAD' ? 'HEAD' : 'GET';
  const upstream = await http.stream(target, { method: method, headers: headers, timeout: opt.timeout || 20000 });
  let respCt = String(getHeader(upstream.headers, 'content-type') || 'application/octet-stream');
  if (/^video\/mkv$/i.test(respCt)) respCt = 'video/x-matroska';

  const outHeaders = Object.assign({}, CORS, {
    'Content-Type': respCt,
    'Accept-Ranges': getHeader(upstream.headers, 'accept-ranges') || 'bytes',
    'Cache-Control': 'no-store',
    'X-Cache': 'MISS',
    'X-Proxy-Status': upstreamStatusTag(upstream.status)
  });
  ['content-length', 'content-range', 'last-modified', 'etag'].forEach(function (k) {
    const val = getHeader(upstream.headers, k);
    if (val !== undefined && val !== '') outHeaders[k] = val;
  });
  res.writeHead(upstream.status, outHeaders);
  if (method === 'HEAD' || !upstream.body) {
    try { if (upstream.body && upstream.body.cancel) await upstream.body.cancel(); } catch (e) {}
    res.end();
    return;
  }
  const reader = upstream.body.getReader();
  const canBufferCache = wantCache && method === 'GET' && !req.headers.range && upstream.status === 200;
  const cachedChunks = canBufferCache ? [] : null;
  let cachedSize = 0;
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      const chunk = Buffer.from(r.value);
      if (cachedChunks) {
        cachedSize += chunk.length;
        if (cachedSize <= SEG_CACHE_MAX_ENTRY) cachedChunks.push(chunk);
        else {
          cachedChunks.length = 0;
        }
      }
      if (!res.write(chunk)) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
    if (cachedChunks && cachedChunks.length > 0 && cachedSize > 0 && cachedSize <= SEG_CACHE_MAX_ENTRY) {
      segCacheSet(cacheKey, Buffer.concat(cachedChunks), respCt, {
        'Accept-Ranges': outHeaders['Accept-Ranges']
      });
    }
    res.end();
  } catch (e) {
    try { res.destroy(); } catch (e2) {}
  }
}

async function handleProxy(req, res, ctx) {
  const url = sanitizeTarget(ctx.query.url);
  const referer = ctx.query.referer || '';
  const ua = ctx.query.ua || '';
  const site = ctx.query.site ? ctx.db.getSite(ctx.query.site) : null;
  const prefix = ctx.query.prefix || '/api/tvbox/proxy';
  const wantCache = String(ctx.query.cache || '') === '1';

  if (/\.m3u8?(\?|$)/i.test(url) && !/^(1|0)$/.test(String(ctx.query.raw || ''))) {
    const mKey = 'm3u8:' + prefix + '|' + url;
    if (req.method === 'GET' && !req.headers.range) {
      const hit = segCacheGet(mKey);
      if (hit) {
        res.writeHead(200, Object.assign({}, CORS, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Content-Length': hit.buf.length,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'X-Cache': 'HIT'
        }));
        res.end(hit.buf);
        return;
      }
    }

    const r = await http.fetch(url, { timeout: 20000, headers: pickHeaders(site, referer, ua, url) });
    const text = r.text();
    if (/^\s*#EXTM3U/.test(text) && r.status < 400) {
      const rewritten = m3u8.rewritePlaylist(text, r.url || url, referer || (site && site.referer) || '', prefix);
      const body = Buffer.from(rewritten, 'utf8');
      if (wantCache && req.method === 'GET') {
        segCacheSet(mKey, body, 'application/vnd.apple.mpegurl', { 'Accept-Ranges': 'bytes' });
      }
      res.writeHead(200, Object.assign({}, CORS, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': body.length,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Cache': 'MISS'
      }));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(body);
      return;
    }
    return sendUpstreamError(req, res, r, { url: url });
  }
  await sendStream(req, res, url, { site: site, referer: referer, ua: ua, cache: ctx.query.cache });
}

async function handleProxyM3u8(req, res, ctx) {
  const url = sanitizeTarget(ctx.query.url);
  const referer = ctx.query.referer || '';
  const ua = ctx.query.ua || '';
  const site = ctx.query.site ? ctx.db.getSite(ctx.query.site) : null;
  const prefix = ctx.query.prefix || '/api/tvbox/proxy';
  const mKey = 'm3u8:' + prefix + '|' + url;
  if (req.method === 'GET') {
    const hit = segCacheGet(mKey);
    if (hit) {
      res.writeHead(200, Object.assign({}, CORS, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': hit.buf.length,
        'Cache-Control': 'no-store',
        'X-Cache': 'HIT'
      }));
      res.end(hit.buf);
      return;
    }
  }
  const r = await http.fetch(url, { timeout: 20000, headers: pickHeaders(site, referer, ua, url) });
  let text = r.text();
  if (!/^\s*#EXTM3U/.test(text)) {
    return sendUpstreamError(req, res, r, { url: url });
  }
  text = m3u8.rewritePlaylist(text, r.url || url, referer || (site && site.referer) || '', prefix);
  const body = Buffer.from(text, 'utf8');
  if (String(ctx.query.cache || '') === '1' && req.method === 'GET') {
    segCacheSet(mKey, body, 'application/vnd.apple.mpegurl', {});
  }
  res.writeHead(200, Object.assign({}, CORS, {
    'Content-Type': 'application/vnd.apple.mpegurl',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Cache': 'MISS'
  }));
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(body);
}

async function handleRemux(req, res, ctx) {
  const url = sanitizeTarget(ctx.query.url);
  const referer = ctx.query.referer || '';
  const ua = ctx.query.ua || '';
  const site = ctx.query.site ? ctx.db.getSite(ctx.query.site) : null;
  const acodec = ctx.query.acodec === 'aac' ? 'aac' : 'copy';
  const start = Number(ctx.query.start) || 0;

  if (req.method === 'HEAD') {
    res.writeHead(200, Object.assign({}, CORS, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' }));
    res.end();
    return;
  }

  const hdrs = pickHeaders(site, referer, ua, url);
  const headerLines = Object.keys(hdrs).map((k) => k + ': ' + String(hdrs[k]).replace(/[\r\n]+/g, ' ')).join('\r\n') + '\r\n';
  const args = [
    '-hide_banner', '-loglevel', 'error',
    '-probesize', '1500000', '-analyzeduration', '2000000',
    '-fflags', '+genpts+discardcorrupt',
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '3',
    '-headers', headerLines
  ];
  if (start > 0) args.push('-ss', String(start));
  args.push('-i', url, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', acodec, '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');

  const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let started = false;
  let closed = false;
  const errChunks = [];
  function killFf() {
    if (closed) return;
    closed = true;
    try { ff.kill('SIGKILL'); } catch (e) {}
  }
  req.on('close', killFf);
  res.on('close', killFf);
  ff.stderr.on('data', (d) => { if (errChunks.length < 20) errChunks.push(d); });
  ff.stdout.on('data', (chunk) => {
    if (closed) return;
    if (!started) {
      started = true;
      res.writeHead(200, Object.assign({}, CORS, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'X-Remux': 'ffmpeg-fmp4' }));
    }
    if (!res.write(chunk)) {
      ff.stdout.pause();
      res.once('drain', () => { if (!closed) try { ff.stdout.resume(); } catch (e) {} });
    }
  });
  ff.on('error', (err) => {
    if (closed) return;
    if (!started) {
      const body = Buffer.from(JSON.stringify({ ok: false, error: { code: 'FFMPEG_ERROR', message: err.message } }), 'utf8');
      res.writeHead(502, Object.assign({}, CORS, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }));
      res.end(body);
    } else try { res.end(); } catch (e) {}
  });
  ff.on('close', (code) => {
    if (closed) return;
    if (!started) {
      const msg = Buffer.concat(errChunks).toString('utf8').trim() || ('ffmpeg exited ' + code);
      const body = Buffer.from(JSON.stringify({ ok: false, error: { code: 'REMUX_FAILED', message: msg.slice(0, 300) } }), 'utf8');
      res.writeHead(502, Object.assign({}, CORS, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }));
      res.end(body);
      return;
    }
    try { res.end(); } catch (e) {}
  });
}

const IMG_PLACEHOLDER = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function parseTvboxUrlWithHeaders(rawUrl) {
  let u = String(rawUrl || '').trim();
  if (u.startsWith('//')) u = 'https:' + u;
  const extractedHeaders = {};
  const atIdx = u.search(/@(?:Referer|Referrer|User-Agent|Cookie|Origin|Accept)=|@@/i);
  if (atIdx !== -1) {
    const suffix = u.slice(atIdx);
    u = u.slice(0, atIdx);
    const matches = suffix.matchAll(/@([^=@]+)=([^@]*)/g);
    for (const m of matches) {
      const k = String(m[1] || '').trim().toLowerCase();
      const v = String(m[2] || '').trim();
      if (!v) continue;
      if (k === 'referer' || k === 'referrer') extractedHeaders.Referer = v;
      else if (k === 'user-agent' || k === 'ua') extractedHeaders['User-Agent'] = v;
      else if (k === 'cookie') extractedHeaders.Cookie = v;
      else if (k === 'origin') extractedHeaders.Origin = v;
    }
  }
  return { url: u, headers: extractedHeaders };
}

function inferImageReferer(targetUrl) {
  const u = String(targetUrl || '').toLowerCase();
  if (u.includes('doubanio.com')) return 'https://movie.douban.com/';
  if (u.includes('hdslb.com') || u.includes('bilivideo.com')) return 'https://www.bilibili.com/';
  if (u.includes('sinaimg.cn')) return 'https://weibo.com/';
  if (u.includes('qpic.cn') || u.includes('gtimg.cn')) return 'https://v.qq.com/';
  if (u.includes('iqiyipic.com')) return 'https://www.iqiyi.com/';
  if (u.includes('ykimg.com')) return 'https://www.youku.com/';
  return '';
}

function detectImageMime(buf, headerCt) {
  const ct = String(headerCt || '').trim().toLowerCase().split(';')[0];
  if (ct.startsWith('image/') && !ct.includes('svg')) return ct;
  if (ct === 'image/svg+xml') return ct;
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return 'image/webp';
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = buf.slice(8, 12).toString('ascii').toLowerCase();
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'heic' || brand === 'heix') {
      return 'image/avif';
    }
  }
  return '';
}

async function fetchImageCandidate(url, baseHeaders, refOverride) {
  const headers = Object.assign({}, baseHeaders);
  if (refOverride === null) delete headers.Referer;
  else if (refOverride) headers.Referer = refOverride;
  const r = await http.fetch(url, { timeout: 6500, retries: 0, headers: headers });
  const buf = r.buffer();
  const type = detectImageMime(buf, r.headers['content-type']);
  return { status: r.status, buf: buf, type: type };
}

function isAttemptOk(attempt) {
  return attempt && attempt.status < 400 && attempt.type && attempt.buf && attempt.buf.length >= 64;
}

async function tryFetchDirectImage(rawCandidate, explicitRef) {
  const parsed = parseTvboxUrlWithHeaders(rawCandidate);
  const url = String(parsed.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const effectiveReferer = explicitRef || parsed.headers.Referer || inferImageReferer(url);
  const headers = pickHeaders(null, effectiveReferer, parsed.headers['User-Agent'] || '', url);
  if (parsed.headers.Cookie) headers.Cookie = parsed.headers.Cookie;
  if (parsed.headers.Origin) headers.Origin = parsed.headers.Origin;
  headers.Accept = 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8';

  const urlsToTry = [url];
  if (/^https?:\/\/img\d+\.doubanio\.com\//i.test(url)) {
    const mirrors = ['img3.doubanio.com', 'img1.doubanio.com', 'img9.doubanio.com', 'img.doubanio.cmliussss.net', 'img.doubanio.cmliussss.com'];
    for (const m of mirrors) {
      const mu = url.replace(/img\d+\.doubanio\.com/i, m);
      if (!urlsToTry.includes(mu)) urlsToTry.push(mu);
    }
  }
  if (/^http:\/\//i.test(url)) {
    urlsToTry.push(url.replace(/^http:\/\//i, 'https://'));
  }

  for (let i = 0; i < urlsToTry.length; i++) {
    const candidateUrl = urlsToTry[i];
    const reqHeaders = Object.assign({}, headers);
    if (candidateUrl.includes('doubanio')) {
      reqHeaders.Referer = 'https://movie.douban.com/';
    }
    try {
      let attempt = await fetchImageCandidate(candidateUrl, reqHeaders, undefined);
      if (isAttemptOk(attempt)) return { buf: attempt.buf, type: attempt.type, matchedUrl: candidateUrl };

      if (i === 0) {
        let originRef = '';
        try { originRef = new URL(candidateUrl).origin + '/'; } catch (e) {}
        if (originRef && originRef !== effectiveReferer) {
          attempt = await fetchImageCandidate(candidateUrl, reqHeaders, originRef);
          if (isAttemptOk(attempt)) return { buf: attempt.buf, type: attempt.type, matchedUrl: candidateUrl };
        }
        if ((attempt.status === 403 || attempt.status === 418 || !attempt.type) && (effectiveReferer || originRef)) {
          attempt = await fetchImageCandidate(candidateUrl, reqHeaders, null);
          if (isAttemptOk(attempt)) return { buf: attempt.buf, type: attempt.type, matchedUrl: candidateUrl };
        }
      }
    } catch (e) {}
  }
  return null;
}

async function resolveFallbackPosterByTitle(ctx, title) {
  const cleanTitle = cleanPosterTitle(title);
  const targetNorm = normPosterTitle(cleanTitle);
  if (!targetNorm || targetNorm.length < 2) return null;

  // 1) 先查内存索引
  const indexed = posterIndex.get(targetNorm);
  if (indexed && indexed.length > 0) {
    for (const candidateUrl of indexed) {
      const hit = await tryFetchDirectImage(candidateUrl, '');
      if (hit) return hit;
    }
  }

  // 2) 负缓存防雪崩
  const negKey = 'img:neg:' + targetNorm;
  if (ctx.cache.get(negKey)) return null;

  // 3) 并行快查前 4 个已探活 CMS 站点恢复封面
  const sites = (ctx.db.listSites({ enabledOnly: true, searchableOnly: true }) || [])
    .filter((s) => s.probe && s.probe.ok === true && (s.type === 'cms' || s.type === 'cms_xml'))
    .sort((a, b) => (a.probe.latency_ms || 9999) - (b.probe.latency_ms || 9999))
    .slice(0, 4);

  if (sites.length > 0 && cleanTitle) {
    const candidates = [];
    await Promise.race([
      Promise.allSettled(sites.map(async (s) => {
        try {
          const r = await ctx.spider.search(s, cleanTitle, 1);
          const list = (r && r.list) || [];
          recordPosters(list);
          for (const it of list) {
            const n = normPosterTitle(it.vod_name);
            if (!it.vod_pic || !n) continue;
            if (n === targetNorm || n.includes(targetNorm) || targetNorm.includes(n)) {
              candidates.push({ exact: n === targetNorm ? 0 : 1, pic: String(it.vod_pic).trim() });
              break;
            }
          }
        } catch (e) {}
      })),
      new Promise((resolve) => setTimeout(resolve, 2600))
    ]);

    candidates.sort((a, b) => a.exact - b.exact);
    for (const c of candidates) {
      const hit = await tryFetchDirectImage(c.pic, '');
      if (hit) {
        recordPoster(cleanTitle, c.pic);
        return hit;
      }
    }
  }

  ctx.cache.set(negKey, true, 600);
  return null;
}

async function handleImg(req, res, ctx) {
  try {
    const rawUrl = String(ctx.query.url || '').trim();
    const title = String(ctx.query.title || '').trim();
    const explicitRef = ctx.query.referer || '';
    const cleanTarget = rawUrl ? parseTvboxUrlWithHeaders(rawUrl).url : '';
    const cacheKey = 'img:' + (cleanTarget || ('title:' + normPosterTitle(title))) + '|' + explicitRef;
    const cached = ctx.cache.get(cacheKey);
    if (cached) {
      res.writeHead(200, Object.assign({}, CORS, { 'Content-Type': cached.type, 'Content-Length': cached.buf.length, 'Cache-Control': 'public, max-age=86400' }));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(cached.buf);
      return;
    }

    let okImg = null;
    if (rawUrl && /^https?:\/\//i.test(cleanTarget)) {
      okImg = await tryFetchDirectImage(rawUrl, explicitRef);
      if (okImg && title) {
        recordPoster(title, rawUrl);
      }
    }
    if (!okImg && title) {
      okImg = await resolveFallbackPosterByTitle(ctx, title);
    }

    if (!okImg) {
      throw new Error('no valid image');
    }
    ctx.cache.set(cacheKey, { buf: okImg.buf, type: okImg.type }, 86400);
    res.writeHead(200, Object.assign({}, CORS, { 'Content-Type': okImg.type, 'Content-Length': okImg.buf.length, 'Cache-Control': 'public, max-age=86400' }));
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(okImg.buf);
  } catch (e) {
    if (ctx.query.placeholder === '1') {
      res.writeHead(200, Object.assign({}, CORS, { 'Content-Type': 'image/gif', 'Content-Length': IMG_PLACEHOLDER.length, 'Cache-Control': 'public, max-age=60' }));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(IMG_PLACEHOLDER);
      return;
    }
    const errBody = Buffer.from('image not found', 'utf8');
    res.writeHead(404, Object.assign({}, CORS, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': errBody.length, 'Cache-Control': 'public, max-age=60' }));
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(errBody);
  }
}

function qualityFromDimensions(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 && h <= 0) return '未知';
  const longSide = Math.max(w, h);
  const shortSide = Math.min(w || longSide, h || longSide);
  if (longSide >= 3840 || shortSide >= 2160) return '4K';
  if (longSide >= 2560 || shortSide >= 1440) return '2K';
  if (longSide >= 1920 || shortSide >= 1080) return '1080p';
  if (longSide >= 1280 || shortSide >= 720) return '720p';
  if (longSide >= 854 || shortSide >= 480) return '480p';
  return 'SD';
}

function formatProbeSpeed(speedKBps) {
  if (!speedKBps || speedKBps <= 0) return '未知';
  if (speedKBps >= 1024) return (speedKBps / 1024).toFixed(1) + ' MB/s';
  return speedKBps.toFixed(1) + ' KB/s';
}

function ffprobeBufferDimensions(buf, timeoutMs) {
  return new Promise((resolve) => {
    if (!buf || buf.length < 512) { resolve({ width: 0, height: 0 }); return; }
    const args = ['-v', 'error', '-probesize', '500000', '-analyzeduration', '1000000', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', '-i', 'pipe:0'];
    const p = spawn('ffprobe', args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const out = [];
    let settled = false;
    const finish = (resObj) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { p.kill('SIGKILL'); } catch (e) {}
      resolve(resObj);
    };
    const timer = setTimeout(() => finish({ width: 0, height: 0 }), timeoutMs || 2200);
    p.stdout.on('data', (d) => out.push(d));
    p.on('error', () => finish({ width: 0, height: 0 }));
    p.on('close', () => {
      try {
        const j = JSON.parse(Buffer.concat(out).toString('utf8'));
        const st = j && j.streams && j.streams[0];
        if (st && (st.width || st.height)) {
          finish({ width: Number(st.width) || 0, height: Number(st.height) || 0 });
          return;
        }
      } catch (e) {}
      finish({ width: 0, height: 0 });
    });
    try {
      p.stdin.on('error', () => {});
      p.stdin.end(buf);
    } catch (e) {
      finish({ width: 0, height: 0 });
    }
  });
}

function ffprobeUrlDimensions(url, hdrs, timeoutMs) {
  return new Promise((resolve) => {
    const headerLines = Object.keys(hdrs || {}).map((k) => k + ': ' + String(hdrs[k]).replace(/[\r\n]+/g, ' ')).join('\r\n') + '\r\n';
    const args = ['-v', 'error'];
    if (headerLines.trim()) args.push('-headers', headerLines);
    args.push('-allowed_extensions', 'ALL', '-protocol_whitelist', 'file,http,https,tcp,tls,crypto');
    args.push('-probesize', '500000', '-analyzeduration', '1000000', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', url);
    const p = spawn('ffprobe', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const out = [];
    let settled = false;
    const finish = (resObj) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { p.kill('SIGKILL'); } catch (e) {}
      resolve(resObj);
    };
    const timer = setTimeout(() => finish({ width: 0, height: 0 }), timeoutMs || 3000);
    p.stdout.on('data', (d) => out.push(d));
    p.on('error', () => finish({ width: 0, height: 0 }));
    p.on('close', () => {
      try {
        const j = JSON.parse(Buffer.concat(out).toString('utf8'));
        const st = j && j.streams && j.streams[0];
        if (st && (st.width || st.height)) {
          finish({ width: Number(st.width) || 0, height: Number(st.height) || 0 });
          return;
        }
      } catch (e) {}
      finish({ width: 0, height: 0 });
    });
  });
}

function parseM3u8VariantsAndSegments(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const variants = [];
  const segments = [];
  let pendingStreamInf = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const info = line.slice('#EXT-X-STREAM-INF:'.length);
      const bwMatch = info.match(/BANDWIDTH\s*=\s*(\d+)/i);
      const resMatch = info.match(/RESOLUTION\s*=\s*(\d+)\s*x\s*(\d+)/i);
      pendingStreamInf = {
        bandwidth: bwMatch ? Number(bwMatch[1]) : 0,
        width: resMatch ? Number(resMatch[1]) : 0,
        height: resMatch ? Number(resMatch[2]) : 0
      };
      continue;
    }
    if (line.startsWith('#')) continue;
    const abs = m3u8.resolveUrl(baseUrl, line);
    if (pendingStreamInf) {
      variants.push(Object.assign({ url: abs }, pendingStreamInf));
      pendingStreamInf = null;
    } else if (/^https?:\/\//i.test(abs)) {
      segments.push(abs);
    }
  }
  variants.sort((a, b) => b.bandwidth - a.bandwidth);
  return { variants, segments };
}

async function readUpToBytes(url, headers, maxBytes, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs || 3500);
  const t0 = Date.now();
  let pingTime = 0;
  try {
    const resp = await fetch(url, { method: 'GET', headers: headers, redirect: 'follow', signal: ctrl.signal });
    pingTime = Math.max(1, Date.now() - t0);
    if (resp.status >= 400 || !resp.body) {
      return { status: resp.status, pingTime: pingTime, buf: Buffer.alloc(0), elapsedMs: 1 };
    }
    const readStart = Date.now();
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        const c = Buffer.from(r.value);
        chunks.push(c);
        total += c.length;
        if (total >= maxBytes) {
          try { await reader.cancel(); } catch (e) {}
          break;
        }
      }
    } catch (e) {}
    const elapsedMs = Math.max(10, Date.now() - readStart);
    return { status: resp.status, pingTime: pingTime, buf: Buffer.concat(chunks), elapsedMs: elapsedMs };
  } catch (e) {
    return { status: 0, pingTime: pingTime, buf: Buffer.alloc(0), elapsedMs: 1, error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

async function handleProbeStream(req, res, ctx) {
  const siteKey = String(ctx.query.site || '').replace(/^tvbox:/, '').trim();
  const id = String(ctx.query.id || '').trim();
  const flag = String(ctx.query.flag || '').trim();
  const epParam = ctx.query.ep;
  const rawUrlParam = String(ctx.query.url || '').trim();
  const refererParam = String(ctx.query.referer || '').trim();
  const uaParam = String(ctx.query.ua || '').trim();

  if (!((siteKey && id) || rawUrlParam)) {
    throw Object.assign(new Error('缺少 site+id 或 url 参数'), { code: 'BAD_REQUEST', status: 400 });
  }

  const cacheKey = siteKey && id
    ? `probe:${siteKey}|${id}|${flag}|${epParam === undefined ? '' : epParam}`
    : `probe:url:${rawUrlParam}`;
  const cached = ctx.cache.get(cacheKey);
  if (cached) return cached;

  const tvRoutes = require('./tv');
  let siteObj = null;
  let realUrl = rawUrlParam;
  let extraHeaders = {};
  let episodesCount = 0;
  let linesCount = 0;
  let playType = '';

  if (siteKey && id) {
    siteObj = tvRoutes.getSiteOrVirtual(ctx, siteKey);
    const detail = await Promise.race([
      tvRoutes.resolveDetailInternal(ctx, siteObj, id),
      new Promise((_, rej) => setTimeout(() => rej(new Error('详情获取超时')), 5000))
    ]);
    const playFrom = Array.isArray(detail.play_from) && detail.play_from.length
      ? detail.play_from
      : Object.keys(detail.episodes_by_src || {});
    linesCount = playFrom.length;
    const chosenFlag = (flag && detail.episodes_by_src && detail.episodes_by_src[flag] && detail.episodes_by_src[flag].length)
      ? flag
      : (detail.episodes_src || playFrom[0] || '');
    const eps = (chosenFlag && detail.episodes_by_src && detail.episodes_by_src[chosenFlag]) || detail.episodes || [];
    episodesCount = eps.length;
    if (episodesCount === 0) {
      const failOut = { playable: false, quality: '未知', width: 0, height: 0, loadSpeed: '未知', speedKBps: 0, pingTime: 0, episodesCount: 0, linesCount: linesCount, error: '暂无剧集' };
      ctx.cache.set(cacheKey, failOut, 120);
      return failOut;
    }
    const epIdx = epParam !== undefined && epParam !== ''
      ? Math.max(0, Math.min(episodesCount - 1, Number(epParam) || 0))
      : (episodesCount > 1 ? 1 : 0);

    const resolved = await Promise.race([
      tvRoutes.resolvePlayInternal(ctx, siteObj, id, chosenFlag, epIdx, '/api/tvbox', detail),
      new Promise((_, rej) => setTimeout(() => rej(new Error('解析播放地址超时')), 5500))
    ]);

    if (!resolved || !resolved.url || resolved.pan_state === 'need_login' || resolved.parse === 'pan_login') {
      const outNeedLogin = {
        playable: false,
        quality: resolved && resolved.pan_state === 'need_login' ? '需登录' : '未知',
        width: 0,
        height: 0,
        loadSpeed: '未知',
        speedKBps: 0,
        pingTime: 0,
        episodesCount: episodesCount,
        linesCount: linesCount,
        error: resolved && resolved.pan_state === 'need_login' ? '需登录网盘' : '未获取到可播放地址'
      };
      ctx.cache.set(cacheKey, outNeedLogin, 120);
      return outNeedLogin;
    }
    realUrl = String(resolved.url || '');
    extraHeaders = Object.assign({}, resolved.headers || {});
    playType = String(resolved.type || '');
  }

  if (!/^https?:\/\//i.test(realUrl)) {
    const outNonHttp = {
      playable: false,
      quality: '未知',
      width: 0,
      height: 0,
      loadSpeed: '未知',
      speedKBps: 0,
      pingTime: 0,
      episodesCount: episodesCount,
      linesCount: linesCount,
      error: '非直连流地址'
    };
    ctx.cache.set(cacheKey, outNonHttp, 120);
    return outNonHttp;
  }

  const hdrs = Object.assign(
    pickHeaders(siteObj, refererParam || extraHeaders.Referer || extraHeaders.referer || '', uaParam || extraHeaders['User-Agent'] || '', realUrl),
    extraHeaders
  );

  let pingTime = 0;
  let speedKBps = 0;
  let width = 0;
  let height = 0;
  let playable = false;

  const looksHls = playType === 'hls' || playType === 'm3u8' || /\.m3u8?(\?|$)/i.test(realUrl);

  if (looksHls) {
    const t0 = Date.now();
    const r = await http.fetch(realUrl, { timeout: 4500, retries: 0, headers: hdrs });
    pingTime = Math.max(1, Date.now() - t0);
    const text = r.text();
    if (r.status < 400 && /^\s*#EXTM3U/.test(text)) {
      playable = true;
      let mediaPlaylistUrl = r.url || realUrl;
      let parsed = parseM3u8VariantsAndSegments(text, mediaPlaylistUrl);
      if (parsed.variants.length > 0) {
        const best = parsed.variants[0];
        width = best.width || 0;
        height = best.height || 0;
        if (best.url && /^https?:\/\//i.test(best.url)) {
          const r2 = await http.fetch(best.url, { timeout: 4500, retries: 0, headers: hdrs }).catch(() => null);
          if (r2 && r2.status < 400 && /^\s*#EXTM3U/.test(r2.text())) {
            mediaPlaylistUrl = r2.url || best.url;
            parsed = parseM3u8VariantsAndSegments(r2.text(), mediaPlaylistUrl);
          }
        }
      }
      if (parsed.segments.length > 0) {
        const segRead = await readUpToBytes(parsed.segments[0], hdrs, 384 * 1024, 3200);
        if (segRead.buf.length > 0) {
          speedKBps = (segRead.buf.length / 1024) / (segRead.elapsedMs / 1000);
          if (!width && !height) {
            const dim = await ffprobeBufferDimensions(segRead.buf, 2200);
            width = dim.width;
            height = dim.height;
          }
        }
        if (!width || !height) {
          const dimUrl = await ffprobeUrlDimensions(mediaPlaylistUrl, hdrs, 3000);
          if (dimUrl.width || dimUrl.height) {
            width = dimUrl.width;
            height = dimUrl.height;
          }
        }
      }
    }
  } else {
    const mp4Headers = Object.assign({}, hdrs, { Range: 'bytes=0-524287' });
    const mp4Read = await readUpToBytes(realUrl, mp4Headers, 512 * 1024, 4500);
    pingTime = mp4Read.pingTime || 0;
    if (mp4Read.status >= 200 && mp4Read.status < 400 && mp4Read.buf.length > 0) {
      playable = true;
      speedKBps = (mp4Read.buf.length / 1024) / (mp4Read.elapsedMs / 1000);
      const dimBuf = await ffprobeBufferDimensions(mp4Read.buf, 2200);
      width = dimBuf.width;
      height = dimBuf.height;
      if (!width && !height) {
        const dimUrl = await ffprobeUrlDimensions(realUrl, hdrs, 3000);
        width = dimUrl.width;
        height = dimUrl.height;
      }
    }
  }

  const out = {
    playable: playable,
    quality: qualityFromDimensions(width, height),
    width: width,
    height: height,
    loadSpeed: formatProbeSpeed(speedKBps),
    speedKBps: Math.round(speedKBps * 10) / 10,
    pingTime: pingTime,
    episodesCount: episodesCount,
    linesCount: linesCount
  };
  ctx.cache.set(cacheKey, out, playable ? 300 : 60);
  return out;
}

function buildContentDisposition(rawFilename) {
  const base = String(rawFilename || 'video.mp4')
    .replace(/[\r\n"/\\:*?<>|]+/g, '_')
    .trim() || 'video.mp4';
  const nameWithExt = /\.[a-z0-9]{2,5}$/i.test(base) ? base : (base + '.mp4');
  const asciiFallback = nameWithExt.replace(/[^\x20-\x7e]/g, '_').replace(/_+/g, '_') || 'video.mp4';
  const encoded = encodeURIComponent(nameWithExt);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

async function handleDownload(req, res, ctx) {
  try {
    const siteKey = String(ctx.query.site || '').replace(/^tvbox:/, '').trim();
    const id = String(ctx.query.id || '').trim();
    const flag = String(ctx.query.flag || '').trim();
    const epParam = Number(ctx.query.ep) || 0;
    const rawUrlParam = String(ctx.query.url || '').trim();
    const refererParam = String(ctx.query.referer || '').trim();
    const uaParam = String(ctx.query.ua || '').trim();
    const filenameParam = String(ctx.query.filename || '').trim();

    if (!((siteKey && id) || rawUrlParam)) {
      throw Object.assign(new Error('缺少 site+id 或 url 参数'), { code: 'BAD_REQUEST', status: 400 });
    }

    const tvRoutes = require('./tv');
    let siteObj = null;
    let realUrl = rawUrlParam;
    let extraHeaders = {};
    let playType = '';
    let defaultName = filenameParam || 'video.mp4';

    if (siteKey && id) {
      siteObj = tvRoutes.getSiteOrVirtual(ctx, siteKey);
      const detail = await tvRoutes.resolveDetailInternal(ctx, siteObj, id).catch(() => null);
      const chosenFlag = flag || (detail && detail.episodes_src) || '';
      const resolved = await tvRoutes.resolvePlayInternal(ctx, siteObj, id, chosenFlag, epParam, '/api/tvbox', detail);
      if (!resolved || !resolved.url) {
        throw Object.assign(new Error('无法解析下载流地址'), { code: 'PLAY_RESOLVE_FAILED', status: 502 });
      }
      realUrl = String(resolved.url);
      extraHeaders = Object.assign({}, resolved.headers || {});
      playType = String(resolved.type || '');
      if (!filenameParam && detail && detail.vod && detail.vod.vod_name) {
        const epName = resolved.name || ('第' + (epParam + 1) + '集');
        defaultName = detail.vod.vod_name + '-' + epName + '.mp4';
      }
    }

    const cleanUrl = sanitizeTarget(realUrl);
    const hdrs = Object.assign(
      pickHeaders(siteObj, refererParam || extraHeaders.Referer || extraHeaders.referer || '', uaParam || extraHeaders['User-Agent'] || '', cleanUrl),
      extraHeaders
    );
    const disposition = buildContentDisposition(defaultName);

    if (req.method === 'HEAD') {
      res.writeHead(200, Object.assign({}, CORS, {
        'Content-Type': 'video/mp4',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store'
      }));
      res.end();
      return;
    }

    const isHls = playType === 'hls' || playType === 'm3u8' || /\.m3u8?(\?|$)/i.test(cleanUrl);
    const needsRemux = isHls || playType === 'mkv' || /\.(mkv|flv|ts)(\?|$)/i.test(cleanUrl);

    if (!needsRemux) {
      const upstream = await http.stream(cleanUrl, { method: 'GET', headers: hdrs, timeout: 30000 });
      if (upstream.status >= 400 || !upstream.body) {
        throw Object.assign(new Error('源站下载失败 HTTP ' + upstream.status), { code: 'UPSTREAM_' + upstream.status, status: 502 });
      }
      const outHdrs = Object.assign({}, CORS, {
        'Content-Type': getHeader(upstream.headers, 'content-type') || 'video/mp4',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store'
      });
      const cl = getHeader(upstream.headers, 'content-length');
      if (cl) outHdrs['Content-Length'] = cl;
      res.writeHead(200, outHdrs);
      const reader = upstream.body.getReader();
      try {
        for (;;) {
          const r = await reader.read();
          if (r.done) break;
          if (!res.write(Buffer.from(r.value))) {
            await new Promise((resolve) => res.once('drain', resolve));
          }
        }
        res.end();
      } catch (e) {
        try { res.destroy(); } catch (e2) {}
      }
      return;
    }

    const headerLines = Object.keys(hdrs).map((k) => k + ': ' + String(hdrs[k]).replace(/[\r\n]+/g, ' ')).join('\r\n') + '\r\n';
    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '3',
      '-allowed_extensions', 'ALL',
      '-protocol_whitelist', 'file,http,https,tcp,tls,crypto',
      '-headers', headerLines,
      '-i', cleanUrl,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-c', 'copy'
    ];
    if (isHls) args.push('-bsf:a', 'aac_adtstoasc');
    args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');

    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let started = false;
    let closed = false;
    const errChunks = [];
    function killFf() {
      if (closed) return;
      closed = true;
      try { ff.kill('SIGKILL'); } catch (e) {}
    }
    req.on('close', killFf);
    res.on('close', killFf);
    ff.stderr.on('data', (d) => { if (errChunks.length < 20) errChunks.push(d); });
    ff.stdout.on('data', (chunk) => {
      if (closed) return;
      if (!started) {
        started = true;
        res.writeHead(200, Object.assign({}, CORS, {
          'Content-Type': 'video/mp4',
          'Content-Disposition': disposition,
          'Cache-Control': 'no-store'
        }));
      }
      if (!res.write(chunk)) {
        ff.stdout.pause();
        res.once('drain', () => { if (!closed) try { ff.stdout.resume(); } catch (e) {} });
      }
    });
    ff.on('error', (err) => {
      if (closed) return;
      if (!started) {
        const body = Buffer.from(JSON.stringify({ ok: false, error: { code: 'FFMPEG_ERROR', message: err.message } }), 'utf8');
        res.writeHead(502, Object.assign({}, CORS, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }));
        res.end(body);
      } else try { res.end(); } catch (e) {}
    });
    ff.on('close', (code) => {
      if (closed) return;
      if (!started) {
        const msg = Buffer.concat(errChunks).toString('utf8').trim() || ('ffmpeg exited ' + code);
        const body = Buffer.from(JSON.stringify({ ok: false, error: { code: 'DOWNLOAD_FAILED', message: msg.slice(0, 300) } }), 'utf8');
        res.writeHead(502, Object.assign({}, CORS, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }));
        res.end(body);
        return;
      }
      try { res.end(); } catch (e) {}
    });
  } catch (e) {
    if (!res.headersSent) {
      const status = (e && e.status) || 500;
      const body = Buffer.from(JSON.stringify({ ok: false, error: { code: (e && e.code) || 'DOWNLOAD_ERROR', message: (e && e.message) || '下载失败' } }), 'utf8');
      res.writeHead(status, Object.assign({}, CORS, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }));
      res.end(body);
    } else {
      try { res.end(); } catch (_) {}
    }
  }
}

module.exports = {
  pickHeaders: pickHeaders,
  recordPoster: recordPoster,
  recordPosters: recordPosters,
  mount: function (router) {
    router.get('/proxy', handleProxy);
    router.head('/proxy', handleProxy);
    router.get('/proxy/m3u8', handleProxyM3u8);
    router.head('/proxy/m3u8', handleProxyM3u8);
    router.get('/proxy/remux', handleRemux);
    router.head('/proxy/remux', handleRemux);
    router.get('/img', handleImg);
    router.head('/img', handleImg);
    router.get('/probe-stream', wrap(handleProbeStream));
    router.get('/download', handleDownload);
    router.head('/download', handleDownload);
    return router;
  }
};
