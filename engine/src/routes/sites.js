'use strict';
/**
 * /sites & /probe 路由
 */

const { wrap, readBody } = require('../lib/router');
const httpLib = require('../lib/http');
const cms = require('../engines/cms');
const proxyRoute = require('./proxy');
const tvRoute = require('./tv');
const crypto = require('node:crypto');
const lineStats = require('../lib/line-stats');

async function listSites(req, res, ctx) {
  const filter = {};
  if (ctx.query.repo_id) filter.repo_id = String(ctx.query.repo_id);
  if (ctx.query.enabled === '1') filter.enabledOnly = true;
  if (ctx.query.type) filter.type = String(ctx.query.type);
  return ctx.db.listSites(filter);
}

async function patchSite(req, res, ctx) {
  const key = ctx.params.key;
  const body = await readBody(req);
  const updated = ctx.db.updateSite(key, body.json || {});
  if (!updated) throw Object.assign(new Error('未找到站点: ' + key), { code: 'NOT_FOUND' });
  return updated;
}

async function deleteSite(req, res, ctx) {
  const key = ctx.params.key;
  const r = ctx.db.deleteSite(key);
  if (!r.deleted) throw Object.assign(new Error('未找到站点: ' + key), { code: 'NOT_FOUND' });
  return r;
}

function withRaceTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(Object.assign(new Error((label || '探测') + ' 超时(' + ms + 'ms)'), { code: 'TIMEOUT' }));
      }, ms);
    })
  ]).finally(function () { clearTimeout(timer); });
}

const UTILITY_SITE_RE = /(配置中心|我的云盘.*配置|手机.*推送|应用商店|本地包|使用说明|注意事项|更新公告)/i;

let activeProbeJob = null;
let runProbeInflight = false;

function pickSampleVod(homeRes, catRes) {
  const cList = (catRes && Array.isArray(catRes.list) && catRes.list) || [];
  const hList = (homeRes && Array.isArray(homeRes.list) && homeRes.list) || [];
  const pool = hList.length ? hList : cList;
  for (const it of pool) {
    if (it && it.vod_id && !String(it.vod_id).startsWith('msearch:')) return it;
  }
  return null;
}

async function verifyStreamUrl(resolvedPlay, site) {
  if (!resolvedPlay) return { ok: false, error: '未返回播放结果' };
  if (resolvedPlay.pan_state === 'need_login' && !resolvedPlay.url) {
    return { ok: false, error: '需登录未配置网盘 (' + (resolvedPlay.pan_provider || 'pan') + ')' };
  }
  const url = String(resolvedPlay.url || '').trim();
  const proxyUrl = String(resolvedPlay.proxy_url || '').trim();
  if (!url || url.startsWith('msearch:')) {
    return { ok: false, error: '播放地址为空' };
  }
  if (/^data:application\/vnd\.apple\.mpegurl/i.test(url)) {
    return { ok: true };
  }
  if (Number(resolvedPlay.parse) === 1 && !/\.(m3u8?|mp4|mkv|flv)(\?|$)/i.test(url) && !proxyUrl.includes('/proxy')) {
    return { ok: false, error: '返回网页解析地址无法直播' };
  }
  let checkUrl = url;
  const hdrs = Object.assign({}, proxyRoute.pickHeaders(site, (resolvedPlay.headers && (resolvedPlay.headers.Referer || resolvedPlay.headers.referer)) || '', (resolvedPlay.headers && resolvedPlay.headers['User-Agent']) || '', url));
  if (/^\/api\/tvbox\/android-proxy/i.test(url)) {
    const port = process.env.TVBOX_PORT || '3002';
    checkUrl = 'http://127.0.0.1:' + port + url.replace(/^\/api\/tvbox/, '');
  }
  if (!/^https?:\/\//i.test(checkUrl)) {
    return { ok: false, error: '非 HTTP 可播流地址' };
  }
  try {
    const resp = await fetch(checkUrl, {
      method: 'GET',
      headers: Object.assign({}, hdrs, { Range: 'bytes=0-2047' }),
      signal: AbortSignal.timeout(7000)
    });
    if (resp.status >= 400) {
      try { if (resp.body && resp.body.cancel) await resp.body.cancel(); } catch (_) {}
      return { ok: false, error: '播放流返回 HTTP ' + resp.status };
    }
    const ct = String(resp.headers.get('content-type') || '').toLowerCase();
    const isM3u8 = resolvedPlay.type === 'm3u8' || /\.m3u8?(\?|$)/i.test(checkUrl) || ct.includes('mpegurl');
    if (isM3u8) {
      const txt = await resp.text();
      if (/^\s*#EXTM3U/.test(txt)) return { ok: true };
      return { ok: false, error: 'M3U8 内容无效' };
    }
    const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
    if (reader) {
      const first = await reader.read();
      try { await reader.cancel(); } catch (_) {}
      const buf = first && first.value ? Buffer.from(first.value) : Buffer.alloc(0);
      const headStr = buf.slice(0, 120).toString('utf8').trim().toLowerCase();
      if (ct.includes('text/html') || headStr.startsWith('<html') || headStr.startsWith('<!doctype')) {
        return { ok: false, error: '流地址返回网页错误页' };
      }
      if (buf.length > 0) return { ok: true };
    }
    return { ok: resp.ok, error: resp.ok ? '' : ('HTTP ' + resp.status) };
  } catch (e) {
    return { ok: false, error: '播放流验证超时或不可达: ' + ((e && e.message) || 'err').slice(0, 60) };
  }
}

async function probeDeepOne(site, ctx, timeout) {
  const t0 = Date.now();
  const base = await probeOne(site, ctx, timeout);
  if (!base.ok) {
    return Object.assign(base, { stage: 'home' });
  }
  try {
    const homeRes = await fetchSiteHome(site, ctx, Math.min(timeout, 8000)).catch(() => null);
    let sampleVod = pickSampleVod(homeRes, null);
    if (!sampleVod && base.working_tid) {
      const catRes = await fetchSiteCategory(site, base.working_tid, ctx, Math.min(timeout, 8000)).catch(() => null);
      sampleVod = pickSampleVod(null, catRes);
    }
    if (!sampleVod) {
      return Object.assign(base, { ok: false, stage: 'home', error: '未找到可测试影片ID', latency_ms: Date.now() - t0 });
    }
    const det = await withRaceTimeout(tvRoute.resolveDetailInternal(ctx, site, String(sampleVod.vod_id)), timeout + 3000, 'detail');
    const flags = Array.isArray(det.play_from) && det.play_from.length ? det.play_from : Object.keys(det.episodes_by_src || {});
    if (!flags.length) {
      return Object.assign(base, { ok: false, stage: 'detail', error: '详情页无播放线路', latency_ms: Date.now() - t0 });
    }
    // 优先测夸克/UC/百度/阿里云/非parse直连线路，最多测 2 条不同线路
    const orderedFlags = [...flags].sort((a, b) => {
      const score = (f) => (/夸|quark|优汐|优视|uc|m3u8|直连/i.test(f) ? 0 : (/百度|阿里|ali/i.test(f) ? 1 : (/115|迅雷/i.test(f) ? 3 : 2)));
      return score(a) - score(b);
    }).slice(0, 2);

    let lastErr = '';
    for (const flag of orderedFlags) {
      try {
        const resPlay = await withRaceTimeout(tvRoute.resolvePlayInternal(ctx, site, String(sampleVod.vod_id), flag, 0, '/api/tvbox', det), timeout + 4000, 'play');
        const v = await verifyStreamUrl(resPlay, site);
        if (v.ok) {
          return Object.assign(base, { ok: true, stage: 'play', error: '', working_flag: flag, latency_ms: Date.now() - t0 });
        }
        lastErr = v.error || lastErr;
      } catch (pe) {
        lastErr = (pe && pe.message) || '解析播放失败';
      }
    }
    return Object.assign(base, {
      ok: false,
      stage: 'play',
      error: ('测播失败: ' + (lastErr || '线路均不可用')).slice(0, 100),
      latency_ms: Date.now() - t0
    });
  } catch (e) {
    return Object.assign(base, {
      ok: false,
      stage: 'detail',
      error: ('详情/测播失败: ' + ((e && e.message) || 'err')).slice(0, 100),
      latency_ms: Date.now() - t0
    });
  }
}

async function fetchSiteHome(site, ctx, timeout) {
  if (site.type === 'cms' || site.type === 'cms_xml' || site.type === 'cms_html') {
    const mctx = { fetch: (u, o) => httpLib.fetch(u, Object.assign({ timeout: timeout }, o || {})) };
    return withRaceTimeout(cms.home(site, mctx), timeout + 1000, site.type);
  }
  return withRaceTimeout(ctx.spider.probeHome(site, timeout), timeout + 1500, site.type);
}

async function fetchSiteCategory(site, tid, ctx, timeout) {
  if (site.type === 'cms' || site.type === 'cms_xml' || site.type === 'cms_html') {
    const mctx = { fetch: (u, o) => httpLib.fetch(u, Object.assign({ timeout: timeout }, o || {})) };
    return withRaceTimeout(cms.category(site, { tid: tid, page: 1 }, mctx), timeout + 1000, site.type);
  }
  return withRaceTimeout(ctx.spider.probeCategory(site, { tid: tid, page: 1 }, timeout), timeout + 1500, site.type);
}

async function probeOne(site, ctx, timeout) {
  const t0 = Date.now();
  const out = { ok: false, cats: 0, list: 0, working_tid: '', latency_ms: 0, error: '', at: new Date().toISOString() };
  try {
    const home = await fetchSiteHome(site, ctx, timeout);
    const cls = (home && home.class) || [];
    const list = (home && home.list) || [];
    out.cats = cls.length;
    out.list = list.length;

    if (UTILITY_SITE_RE.test(site.name || '') && list.length === 0) {
      out.error = '非片单配置/辅助入口';
    } else if (list.length > 0) {
      out.ok = true;
    } else if (cls.length > 0) {
      // 深度探测前 3 个分类，避免“有分类 tab 但点开全是空页面”的假阳性
      const perCatTimeout = Math.max(4000, Math.min(timeout, 6500));
      let lastErr = '';
      for (let i = 0; i < Math.min(3, cls.length); i++) {
        const tid = cls[i] && (cls[i].type_id !== undefined ? String(cls[i].type_id) : '');
        if (!tid) continue;
        try {
          const catRes = await fetchSiteCategory(site, tid, ctx, perCatTimeout);
          const catList = (catRes && catRes.list) || [];
          if (catList.length > 0) {
            out.ok = true;
            out.list = catList.length;
            out.working_tid = tid;
            break;
          }
        } catch (ce) {
          lastErr = (ce && ce.message) || '';
        }
      }
      if (!out.ok) {
        out.error = lastErr
          ? ('分类 ' + cls.length + ' 项，片单请求失败: ' + lastErr.slice(0, 80))
          : ('有 ' + cls.length + ' 个分类但片单为空');
      }
    } else {
      out.error = '首页分类与列表均为空';
    }
  } catch (e) {
    out.error = (e && e.message) || 'probe failed';
  }
  out.latency_ms = Date.now() - t0;
  return out;
}

async function runProbe(req, res, ctx) {
  if (runProbeInflight) {
    throw Object.assign(new Error('已有探测任务正在运行，请等待完成后再试'), { code: 'CONFLICT', status: 409 });
  }
  runProbeInflight = true;
  try {
  const body = await readBody(req);
  const j = body.json || {};
  const timeout = Math.max(2000, Math.min(20000, Number(j.timeout) || 8500));
  // 8GB 容器防 OOM：探测并发上限收敛为 3
  const concurrency = Math.max(1, Math.min(3, Number(j.concurrency) || 2));
  const autoToggle = !!j.autoDisable;
  const reEnableOk = !!j.reEnableOk;
  // 兼容 keys / sites / site 三种参数写法，防止误传 sites/site 导致落入全库探测引发 OOM
  const rawKeys = Array.isArray(j.keys) && j.keys.length > 0
    ? j.keys
    : (Array.isArray(j.sites) && j.sites.length > 0
      ? j.sites
      : (j.site ? [String(j.site)] : []));
  const hasExplicitKeys = rawKeys.length > 0;
  const autoDisableEmptyRepos = j.autoDisableEmptyRepos !== undefined ? !!j.autoDisableEmptyRepos : (autoToggle && !hasExplicitKeys);
  const repoId = j.repo_id ? String(j.repo_id) : '';

  let targets = hasExplicitKeys
    ? rawKeys.map((k) => ctx.db.getSite(k)).filter(Boolean)
    : ctx.db.listSites(repoId ? { repo_id: repoId } : {});

  const nonJar = targets.filter((s) => s.type !== 'spider_jar');
  const jar = targets.filter((s) => s.type === 'spider_jar');
  const results = [];

  async function runQueue(list, workers) {
    let idx = 0;
    async function worker() {
      while (idx < list.length) {
        const cur = list[idx++];
        const r = await probeOne(cur, ctx, timeout);
        const patch = { probe: r };
        if (autoToggle && !r.ok) patch.enabled = 0;
        else if (reEnableOk && r.ok) patch.enabled = 1;
        ctx.db.updateSite(cur.key, patch);
        results.push(Object.assign({ key: cur.key, repo_id: cur.repo_id, name: cur.name, type: cur.type }, r));
      }
    }
    await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, list.length)) }, worker));
  }

  await runQueue(nonJar, concurrency);
  if (jar.length) {
    const useBridge = ctx.spider && ctx.spider.androidBridge && await ctx.spider.androidBridge.isAvailable();
    try {
      await runQueue(jar, useBridge ? 3 : 1); // Android Bridge 支持并发；JVM 严格单并发
    } finally {
      if (!useBridge) ctx.spider.closeHost('jar'); // 探测完成后回收 JVM 内存
    }
  }

  const disabledRepos = [];
  if (autoDisableEmptyRepos) {
    const probedRepoIds = new Set(results.map((x) => x.repo_id).filter(Boolean));
    for (const rid of probedRepoIds) {
      const repo = ctx.db.getRepo(rid);
      if (repo && repo.kind !== 'live' && repo.site_count > 0) {
        if (repo.enabled_count === 0 && repo.enabled) {
          ctx.db.setRepoEnabled(rid, false);
          disabledRepos.push(rid);
        } else if (reEnableOk && repo.enabled_count > 0 && !repo.enabled) {
          ctx.db.setRepoEnabled(rid, true);
        }
      }
    }
  }

  return {
    total: results.length,
    ok_count: results.filter((x) => x.ok).length,
    disabled_empty_repos: disabledRepos.length,
    results: results
  };
  } finally {
    runProbeInflight = false;
  }
}

async function startProbeJob(req, res, ctx) {
  const body = await readBody(req);
  const j = body.json || {};
  if (activeProbeJob && activeProbeJob.running) {
    return Object.assign({ already_running: true }, activeProbeJob);
  }
  const mode = j.mode === 'fast' ? 'fast' : 'deep';
  const timeout = Math.max(3000, Math.min(20000, Number(j.timeout) || (mode === 'deep' ? 10000 : 8500)));
  const autoDisable = j.autoDisable !== false;
  const reEnableOk = !!j.reEnableOk;
  const repoId = j.repo_id ? String(j.repo_id) : '';
  const enabledOnly = j.enabledOnly !== undefined ? !!j.enabledOnly : true;

  const filter = {};
  if (repoId) filter.repo_id = repoId;
  if (enabledOnly) filter.enabledOnly = true;
  const targets = Array.isArray(j.keys) && j.keys.length
    ? j.keys.map((k) => ctx.db.getSite(String(k))).filter(Boolean)
    : ctx.db.listSites(filter);

  const job = {
    id: crypto.randomUUID(),
    mode: mode,
    running: true,
    cancelled: false,
    total: targets.length,
    done: 0,
    ok_count: 0,
    fail_count: 0,
    disabled_count: 0,
    disabled_repos: 0,
    current_site: '',
    started_at: new Date().toISOString(),
    finished_at: '',
    recent: []
  };
  activeProbeJob = job;

  setImmediate(async function () {
    const nonJar = targets.filter((s) => s.type !== 'spider_jar');
    const jar = targets.filter((s) => s.type === 'spider_jar');
    const touchedRepos = new Set();

    async function processOne(cur) {
      if (job.cancelled) return;
      job.current_site = cur.name || cur.key;
      const r = mode === 'deep'
        ? await probeDeepOne(cur, ctx, timeout)
        : await probeOne(cur, ctx, timeout);
      const patch = { probe: r };
      if (autoDisable && !r.ok) {
        patch.enabled = 0;
        job.disabled_count += 1;
      } else if (reEnableOk && r.ok) {
        patch.enabled = 1;
      }
      ctx.db.updateSite(cur.key, patch);
      if (cur.repo_id) touchedRepos.add(cur.repo_id);
      job.done += 1;
      if (r.ok) job.ok_count += 1;
      else job.fail_count += 1;
      job.recent.unshift({
        key: cur.key,
        name: cur.name,
        type: cur.type,
        ok: r.ok,
        stage: r.stage || 'home',
        latency_ms: r.latency_ms,
        error: r.error || ''
      });
      if (job.recent.length > 30) job.recent.length = 30;
    }

    async function runPool(list, workers) {
      let idx = 0;
      async function worker() {
        while (idx < list.length && !job.cancelled) {
          await processOne(list[idx++]);
        }
      }
      await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, list.length)) }, worker));
    }

    try {
      await runPool(nonJar, 4);
      if (jar.length && !job.cancelled) {
        const useBridge = ctx.spider && ctx.spider.androidBridge && await ctx.spider.androidBridge.isAvailable();
        try {
          await runPool(jar, useBridge ? 2 : 1);
        } finally {
          if (!useBridge) ctx.spider.closeHost('jar');
        }
      }
      if (autoDisable) {
        for (const rid of touchedRepos) {
          const repo = ctx.db.getRepo(rid);
          if (repo && repo.kind !== 'live' && repo.site_count > 0 && repo.enabled_count === 0 && repo.enabled) {
            ctx.db.setRepoEnabled(rid, false);
            job.disabled_repos += 1;
          }
        }
      }
    } finally {
      job.running = false;
      job.current_site = '';
      job.finished_at = new Date().toISOString();
    }
  });

  return Object.assign({}, job);
}

async function getProbeStatus() {
  if (!activeProbeJob) {
    return { running: false, total: 0, done: 0, ok_count: 0, fail_count: 0, disabled_count: 0, recent: [] };
  }
  return Object.assign({}, activeProbeJob);
}

async function stopProbeJob() {
  if (activeProbeJob && activeProbeJob.running) {
    activeProbeJob.cancelled = true;
    return { stopped: true, id: activeProbeJob.id };
  }
  return { stopped: false };
}

/**
 * 一键禁用长期失效 / 熔断死源（只设 enabled=0，不删除，随时可手动恢复）
 * 判定条件：probe.ok === false 或 lineStats 处于熔断冷却/连续失败 >= 3
 */
async function pruneDeadSites(req, res, ctx) {
  const dryRun = String(ctx.query.dry_run || '') === '1';
  const minConsecFail = Math.max(1, Number(ctx.query.min_fail) || 3);
  const enabledSites = ctx.db.listSites({ enabledOnly: true }) || [];
  const rankMap = new Map();
  try {
    const rows = lineStats.rank ? lineStats.rank() : [];
    for (const r of rows) {
      if (r && r.site) rankMap.set(r.site, r);
    }
  } catch (_) {}

  const candidates = [];
  for (const s of enabledSites) {
    const probeFailed = s.probe && s.probe.ok === false;
    const st = rankMap.get(s.key);
    const cooling = !!(st && st.cooling);
    const consecFail = Number((st && st.consec_fail) || 0);
    if (probeFailed || cooling || consecFail >= minConsecFail) {
      candidates.push({
        key: s.key,
        name: s.name,
        reason: probeFailed
          ? 'probe_fail'
          : (cooling ? 'cooling' : 'consec_fail_' + consecFail)
      });
    }
  }

  let disabled = 0;
  if (!dryRun) {
    for (const c of candidates) {
      try {
        ctx.db.updateSite(c.key, { enabled: 0 });
        disabled++;
      } catch (_) {}
    }
  }
  return {
    dry_run: dryRun,
    checked: enabledSites.length,
    matched: candidates.length,
    disabled: disabled,
    samples: candidates.slice(0, 20)
  };
}

module.exports = {
  mount: function (router) {
    router.get('/sites', wrap(listSites));
    router.post('/sites/prune-dead', wrap(pruneDeadSites));
    router.patch('/sites/:key', wrap(patchSite));
    router.delete('/sites/:key', wrap(deleteSite));
    router.post('/probe', wrap(runProbe));
    router.post('/probe/start', wrap(startProbeJob));
    router.get('/probe/status', wrap(getProbeStatus));
    router.post('/probe/stop', wrap(stopProbeJob));
    return router;
  }
};
