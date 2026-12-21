'use strict';
/**
 * 源健康巡检：后台定时轮询启用线路（轻量 home 探活），把结果写进 line-stats，
 * 让「熔断 / 排行 / 搜索排序」有持续数据，而不是只在用户点开时才更新。
 *
 * 设计要点：
 *  - 每轮只探 batch 条（默认 12），并发 concurrency（默认 3），按游标轮转，避免一次性打爆网络。
 *  - 只用 probeHome（拉首页列表），超时 6s；失败不会禁用线路，只累计失败次数（连续 3 次触发熔断冷却）。
 *  - 状态落盘 <dataDir>/patrol.json，重启后游标与最近结果不丢。
 */

const fs = require('fs');
const path = require('path');

function createPatrol(options) {
  const db = options.db;
  const spider = options.spider;
  const lineStats = options.lineStats;
  const log = options.log || function () {};
  const intervalMs = Math.max(60 * 1000, Number(options.intervalMs) || 10 * 60 * 1000);
  const batch = Math.max(1, Math.min(Number(options.batch) || 12, 100));
  const concurrency = Math.max(1, Math.min(Number(options.concurrency) || 3, 8));
  const timeout = Math.max(3000, Number(options.timeout) || 10000);
  const autoDisableAfter = Math.max(3, Number(options.autoDisableAfter) || 6);
  const NON_PLAYABLE_RE = /豆瓣|片单|配置|push|直播|预告|音乐|听歌|听书|戏曲|短视频|短视|相声|小品|商店|设置|急救|教学|编程|武术|地理|DJ|MTV|看球|我的云盘/i;
  const NON_PLAYABLE_API_RE = /^(?:csp_Douban|FishConfig|MDrive|YGP|alllive|MTV1|csp_LocalFile|csp_Push)$/i;
  const PAN_SITE_RE = /网盘|云盘|夸克|阿里|百度|优汐|优视|115|迅雷|玩偶|二小|闪电|至臻|蜡笔|木偶|欧歌|小米|盘搜|盘社|米盘|七夜|Zhaozy|小雅|虎斑|多多|天逸|影巢|wogg|duopan|mogg|kkso|gugeso|zhuiju-us|pansearch|pansou|mipanso|dovx|yiso|upyun/i;
  const PAN_API_RE = /csp_(?:WoGG|Wogg|WoGGGuard|Mogg|Duopan|PanSearch|PanSou|MIPanSo|Dovx|Zhaozy|YiSo|UpYun|Quark|UC|Ali|BaiDu|Xunlei|Kwps|Muou|Erxiao|Shandian|Zhizhen|Labi|Ouge|XiaoMi|Huban|Wex.*(?:Pan|Wogg|Mogg|Quark))/i;
  function isPanSite(s) {
    return PAN_SITE_RE.test(String((s && s.name) || '')) || PAN_API_RE.test(String((s && s.api) || ''));
  }

  const state = {
    enabled: options.enabled !== false,
    running: false,
    cursor: 0,
    rounds: 0,
    lastAt: 0,
    lastOk: 0,
    lastFail: 0,
    autoDisabled: 0,
    recent: [],
    interval_ms: intervalMs,
    batch: batch
  };

  let timer = null;
  let statePath = null;

  function bindDataDir(dataDir) {
    if (!dataDir) return;
    statePath = path.join(dataDir, 'patrol.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state.cursor = Number(parsed.cursor) || 0;
        state.rounds = Number(parsed.rounds) || 0;
        state.lastAt = Number(parsed.lastAt) || 0;
        state.lastOk = Number(parsed.lastOk) || 0;
        state.lastFail = Number(parsed.lastFail) || 0;
        state.recent = Array.isArray(parsed.recent) ? parsed.recent.slice(0, 30) : [];
        if (parsed.enabled === false) state.enabled = false;
      }
    } catch (_) {
      /* 首次运行 */
    }
  }

  function persist() {
    if (!statePath) return;
    try {
      fs.writeFileSync(statePath, JSON.stringify({
        cursor: state.cursor,
        rounds: state.rounds,
        lastAt: state.lastAt,
        lastOk: state.lastOk,
        lastFail: state.lastFail,
        recent: state.recent.slice(0, 30),
        enabled: state.enabled
      }, null, 2));
    } catch (_) {
      /* 忽略 */
    }
  }

  function enabledSites() {
    try {
      const list = db.listSites({ enabledOnly: true }) || [];
      return list.filter((s) => !NON_PLAYABLE_RE.test(String(s.name || '')) && !NON_PLAYABLE_API_RE.test(String(s.api || '')));
    } catch (_) {
      return [];
    }
  }

  async function probeOne(site) {
    const t0 = Date.now();
    try {
      const home = await Promise.race([
        spider.probeHome(site, timeout),
        new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), timeout + 1500))
      ]);
      const list = (home && home.list) || [];
      const cls = (home && home.class) || [];
      const ok = list.length > 0 || cls.length > 0;
      return { ok: ok, ms: Date.now() - t0, error: ok ? '' : '首页无内容' };
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, error: (e && e.message) || 'probe error' };
    }
  }

  async function runRound() {
    if (!state.enabled || state.running) return;
    state.running = true;
    try {
      const sites = enabledSites();
      if (!sites.length) return;
      state.cursor = state.cursor % sites.length;
      const picked = [];
      for (let i = 0; i < Math.min(batch, sites.length); i++) {
        picked.push(sites[(state.cursor + i) % sites.length]);
      }
      state.cursor = (state.cursor + picked.length) % sites.length;

      let idx = 0;
      let ok = 0;
      let fail = 0;
      const recent = [];
      await Promise.all(Array.from({ length: Math.min(concurrency, picked.length) }, async function () {
        while (idx < picked.length) {
          const site = picked[idx++];
          const r = await probeOne(site);
          lineStats.record(site.key, { ok: r.ok, ms: r.ms });
          if (r.ok) {
            ok++;
          } else {
            fail++;
            const st = lineStats.get(site.key);
            // 网盘搜索站首页常无列表或受网络/Cookie波动影响，巡检 probeHome 失败仅记入 lineStats 冷却，不自动永久禁用
            if (st && st.consecFail >= autoDisableAfter && !isPanSite(site) && typeof db.updateSite === 'function') {
              try {
                db.updateSite(site.key, {
                  enabled: 0,
                  probe: {
                    ok: false,
                    at: new Date().toISOString(),
                    latency_ms: r.ms,
                    error: '巡检连续失败自动屏蔽: ' + (r.error || '不可用')
                  }
                });
                state.autoDisabled += 1;
                log('[patrol] auto-disabled site=' + site.key + ' (' + site.name + ') consecFail=' + st.consecFail);
              } catch (_) {}
            }
          }
          recent.push({ key: site.key, name: site.name, ok: r.ok, ms: r.ms, error: r.error, at: Date.now() });
        }
      }));

      state.rounds += 1;
      state.lastAt = Date.now();
      state.lastOk = ok;
      state.lastFail = fail;
      state.recent = recent.sort((a, b) => a.ms - b.ms).slice(0, 30);
      persist();
      log('[patrol] round=' + state.rounds + ' probed=' + picked.length + ' ok=' + ok + ' fail=' + fail);
    } finally {
      state.running = false;
    }
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    if (!state.enabled) return;
    timer = setTimeout(async function () {
      await runRound();
      schedule();
    }, intervalMs);
    if (timer.unref) timer.unref();
  }

  function start() {
    state.enabled = true;
    persist();
    schedule();
    // 启动 30 秒后先跑一轮，避免与引擎启动抢资源
    const kick = setTimeout(() => { runRound(); }, 30 * 1000);
    if (kick.unref) kick.unref();
    return status();
  }

  function stop() {
    state.enabled = false;
    if (timer) { clearTimeout(timer); timer = null; }
    persist();
    return status();
  }

  function status() {
    return {
      enabled: state.enabled,
      running: state.running,
      rounds: state.rounds,
      cursor: state.cursor,
      last_at: state.lastAt,
      last_ok: state.lastOk,
      last_fail: state.lastFail,
      auto_disabled: state.autoDisabled,
      auto_disable_after: autoDisableAfter,
      interval_ms: intervalMs,
      batch: batch,
      recent: state.recent
    };
  }

  return { bindDataDir, start, stop, status, runRound, schedule };
}

module.exports = { createPatrol };
