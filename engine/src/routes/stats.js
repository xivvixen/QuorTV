'use strict';
/**
 * /stats 与 /patrol —— 观看数据面板与源巡检控制。
 *
 * GET  /stats/overview?days=7   播放量/成功率按天聚合 + 线路排行 + 熔断状态 + 巡检状态
 * GET  /patrol/status           巡检状态
 * POST /patrol/start            开启巡检（默认本就开启）
 * POST /patrol/stop             关闭巡检
 * POST /patrol/run              立即跑一轮
 * POST /lines/cooldown/reset?site=  手动解除熔断
 */

const { wrap, readBody } = require('../lib/router');
const lineStats = require('../lib/line-stats');

function createStatsRoutes(deps) {
  const db = deps.db;
  const usage = deps.usageStats;
  const patrol = deps.patrol;

  async function overview(req, res, ctx) {
    const days = Number(ctx.query.days) || 7;
    const usageSummary = usage.summary(days);
    const includeAll = ctx.query.all === '1';
    const siteList = db ? db.listSites(includeAll ? {} : { enabledOnly: true }) : [];
    const siteByKey = new Map(siteList.map((s) => [s.key, s]));
    const rawLines = lineStats.snapshot();
    const lines = db ? rawLines.filter((l) => siteByKey.has(l.site)) : rawLines;
    const playsBySite = {};
    usageSummary.sites.forEach((s) => { playsBySite[s.site] = s; });
    const merged = lines.map((l) => {
      const s = siteByKey.get(l.site) || null;
      const u = playsBySite[l.site] || null;
      return Object.assign({}, l, {
        name: s ? (s.name || l.site) : l.site,
        repo_name: s ? (s.repo_name || '') : '',
        enabled: s ? Boolean(s.enabled && s.repo_enabled) : false,
        usage_plays: u ? u.plays : 0,
        usage_detail_ok: u ? u.detail_ok : 0,
        usage_detail_fail: u ? u.detail_fail : 0
      });
    });
    return {
      generated_at: Date.now(),
      days: usageSummary.days,
      total: usageSummary.total,
      lines: merged,
      cooling: merged.filter((l) => l.cooling),
      patrol: patrol ? patrol.status() : null
    };
  }

  async function patrolStatus() {
    return patrol ? patrol.status() : { enabled: false };
  }

  async function patrolStart() {
    return patrol ? patrol.start() : { enabled: false };
  }

  async function patrolStop() {
    return patrol ? patrol.stop() : { enabled: false };
  }

  async function patrolRun() {
    if (!patrol) return { running: false };
    await patrol.runRound();
    return patrol.status();
  }

  async function cooldownReset(req, res, ctx) {
    const site = String(ctx.query.site || '').trim();
    if (!site) throw Object.assign(new Error('缺少 site'), { code: 'BAD_REQUEST' });
    const cleared = lineStats.clearCooldown(site);
    return { site: site, cleared: cleared, score: lineStats.score(site) };
  }

  function mount(router) {
    router.get('/stats/overview', wrap(overview));
    router.get('/patrol/status', wrap(patrolStatus));
    router.post('/patrol/start', wrap(patrolStart));
    router.post('/patrol/stop', wrap(patrolStop));
    router.post('/patrol/run', wrap(patrolRun));
    router.post('/lines/cooldown/reset', wrap(cooldownReset));
    return router;
  }

  return { mount };
}

module.exports = { createStatsRoutes };
