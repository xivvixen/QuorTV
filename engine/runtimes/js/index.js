'use strict';
// engines/js/index.js —— JS 引擎统一入口（契约 §5.1 进程内引擎接口）
//
// 由 server/src/lib/spider.js 通过 require('<root>/engines/js/index.js') 载入，
// 只要导出 {available, init, home, category, detail, search, play} 即可用。
//
// 实现策略：本文件是「薄适配层」，真正的沙箱在一次性的 worker 线程里（host.js + worker.js + worker-lib.js）。
//   - 每个 site 一个 worker，第一次 init 时懒创建
//   - HTTP 由宿主线程做（worker 内 req() 走同步 RPC），所以契约里的 ctx.fetch 不会被脚本直接看到，
//     但 JS 引擎仍接受 ctx 以便把 ctx.log / 超时配置接进来
//   - 15s 单次调用超时，超时直接 terminate worker（下一次调用自动重启）
const host = require('./host.js');

const ENGINE = 'js';

function optsFromCtx(ctx) {
  return { root: (ctx && ctx.root) || process.cwd() };
}

function wrap(action, fn) {
  return async function () {
    try {
      return await fn.apply(null, arguments);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (!err.code) err.code = 'ENGINE_ERROR';
      throw err;
    }
  };
}

const api = {
  name: ENGINE,
  type: 'spider_js',
  engine: ENGINE,

  available() { return true; },

  async init(site, ctx) {
    const r = await host.invoke(site, 'init', {}, optsFromCtx(ctx));
    if (ctx && typeof ctx.log === 'function') {
      ctx.log('[js] init site=' + site.key + ' style=' + r.style + ' native=' + (r.native || []).join(','));
    }
    return r;
  },

  async home(site, ctx) {
    const r = await host.invoke(site, 'home', {}, optsFromCtx(ctx));
    return { 'class': Array.isArray(r && r['class']) ? r['class'] : [], list: Array.isArray(r && r.list) ? r.list : [] };
  },

  async category(site, args, ctx) {
    const a = args || {};
    const r = await host.invoke(site, 'category', { tid: a.tid, page: a.page || 1, extend: a.extend, filter: a.filter }, optsFromCtx(ctx));
    return {
      list: Array.isArray(r && r.list) ? r.list : [],
      page: Number((r && r.page) || a.page || 1),
      pagecount: Number((r && r.pagecount) || 1),
      total: Number((r && r.total) || 0),
      limit: Number((r && r.limit) || (r && r.list ? r.list.length : 0))
    };
  },

  async detail(site, ids, ctx) {
    const r = await host.invoke(site, 'detail', { ids: ids }, optsFromCtx(ctx));
    return {
      vod: (r && r.vod) || {},
      play_from: (r && r.play_from) || [],
      episodes: (r && r.episodes) || [],
      episodes_src: (r && r.episodes_src) || '',
      episodes_by_src: (r && r.episodes_by_src) || {}
    };
  },

  async search(site, wd, quick, ctx) {
    const r = await host.invoke(site, 'search', { wd: wd, quick: quick ? 1 : 0 }, optsFromCtx(ctx));
    return { list: Array.isArray(r && r.list) ? r.list : [] };
  },

  async play(site, args, ctx) {
    const a = args || {};
    const r = await host.invoke(site, 'play', { flag: a.flag, id: a.id, ep: a.ep || 1, url: a.url, name: a.name }, optsFromCtx(ctx));
    return Object.assign({ site: site.key, vod_id: a.id, flag: a.flag, ep: String(a.ep || 1), engine: ENGINE }, r || {});
  },

  async proxy(site, params, ctx) {
    return host.invoke(site, 'proxy', { params: params }, optsFromCtx(ctx));
  },

  shutdown() { host.shutdown(); }
};

Object.keys(api).forEach(function (k) { if (typeof api[k] === 'function') api[k] = wrap(k, api[k]); });
api.available = function () { return true; };
api.name = ENGINE;

module.exports = api;
module.exports.default = api;
