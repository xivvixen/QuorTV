'use strict';
/**
 * TVBox Type 4 远程 HTTP 爬虫引擎。
 * 契约对齐标准 T4 JSON API：
 *   - 首页:   GET api[?extend=...] -> { class, list, filters }
 *   - 分类:   GET api?t=<tid>&pg=<page>&ext=<base64>
 *   - 详情:   GET api?ids=<id>
 *   - 搜索:   GET api?wd=<wd>&quick=<true|false>
 *   - 播放:   GET api?play=<url>&flag=<flag>
 */

const { buildUrl } = require('../lib/http');
const { normalizeVod, normalizeCategory, splitPlayData } = require('./cms');

function parseJsonSafe(r) {
  const txt = (r && typeof r.text === 'function' ? r.text() : String(r || '')).trim();
  if (!txt) return null;
  try { return JSON.parse(txt); } catch (e) { return null; }
}

function encodeExt(extend) {
  if (!extend) return '';
  if (typeof extend === 'object') {
    const keys = Object.keys(extend);
    if (!keys.length) return '';
    return Buffer.from(JSON.stringify(extend), 'utf8').toString('base64');
  }
  const s = String(extend).trim();
  if (!s) return '';
  if (s.charAt(0) === '{') return Buffer.from(s, 'utf8').toString('base64');
  return s;
}

async function home(site, ctx) {
  const q = {};
  if (site.ext && typeof site.ext === 'string' && site.ext.length < 512) q.extend = site.ext;
  const r = await ctx.fetch(buildUrl(site.api, q), { ua: site.ua, headers: site.headers });
  const j = parseJsonSafe(r);
  if (!j) throw Object.assign(new Error('T4 home 非 JSON 响应 (HTTP ' + r.status + ')'), { code: 'UPSTREAM_ERROR' });
  const cls = Array.isArray(j.class) ? j.class.map(normalizeCategory) : [];
  const list = Array.isArray(j.list) ? j.list.map((v) => normalizeVod(site, v)) : [];
  return { class: cls, list: list, filters: j.filters || {} };
}

async function category(site, args, ctx) {
  const q = { t: args.tid || '', pg: Math.max(1, Number(args.page) || 1) };
  const extB64 = encodeExt(args.extend);
  if (extB64) q.ext = extB64;
  const r = await ctx.fetch(buildUrl(site.api, q), { ua: site.ua, headers: site.headers });
  const j = parseJsonSafe(r);
  if (!j) throw Object.assign(new Error('T4 category 非 JSON 响应'), { code: 'UPSTREAM_ERROR' });
  const list = Array.isArray(j.list) ? j.list.map((v) => normalizeVod(site, v)) : [];
  return {
    page: Number(j.page) || q.pg,
    pagecount: Number(j.pagecount) || 1,
    total: Number(j.total) || list.length,
    limit: Number(j.limit) || list.length || 20,
    list: list
  };
}

async function detail(site, ids, ctx) {
  const r = await ctx.fetch(buildUrl(site.api, { ids: String(ids) }), { ua: site.ua, headers: site.headers });
  const j = parseJsonSafe(r);
  const raw = j && Array.isArray(j.list) ? j.list[0] : (j && j.vod ? j.vod : null);
  if (!raw) throw Object.assign(new Error('T4 详情为空'), { code: 'NOT_FOUND' });
  const vod = normalizeVod(site, raw);
  const split = splitPlayData(vod.vod_play_from, vod.vod_play_url);
  return {
    vod: vod,
    play_from: split.play_from,
    episodes: split.episodes,
    episodes_src: split.episodes_src,
    episodes_by_src: split.episodes_by_src,
    selected_reason: split.selected_reason
  };
}

async function search(site, wd, quick, ctx) {
  const q = { wd: String(wd || '') };
  if (quick) q.quick = 'true';
  const r = await ctx.fetch(buildUrl(site.api, q), { ua: site.ua, headers: site.headers });
  const j = parseJsonSafe(r);
  const list = j && Array.isArray(j.list) ? j.list.map((v) => normalizeVod(site, v)) : [];
  return { list: list };
}

async function play(site, args, ctx) {
  const flag = String(args.flag || '');
  let targetUrl = String(args.url || '');
  if (!targetUrl && args.id) {
    const d = await detail(site, args.id, ctx);
    const bySrc = d.episodes_by_src || {};
    const eps = (flag && bySrc[flag]) || d.episodes || [];
    const idx = Math.max(0, Number(args.ep) || 0);
    const ep = eps[idx] || eps[0];
    if (ep) targetUrl = ep.url;
  }
  if (!targetUrl) throw Object.assign(new Error('T4 缺少播放参数'), { code: 'BAD_REQUEST' });

  const r = await ctx.fetch(buildUrl(site.api, { play: targetUrl, flag: flag }), { ua: site.ua, headers: site.headers });
  const j = parseJsonSafe(r);
  if (!j) throw Object.assign(new Error('T4 play 非 JSON 响应'), { code: 'UPSTREAM_ERROR' });
  return {
    site: site.key,
    vod_id: String(args.id || ''),
    flag: flag,
    ep: String(args.ep || 0),
    url: String(j.url || ''),
    parse: Number(j.parse) || 0,
    headers: (j.header && typeof j.header === 'object' ? j.header : (j.headers || {})),
    play_url: String(j.jx || ''),
    engine: 'tvbox_t4'
  };
}

module.exports = { home, category, detail, search, play };
