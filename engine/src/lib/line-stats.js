'use strict';
/**
 * 线路健康统计 + 熔断（对标 OpenClash Smart 的思路，只在本机统计，不上传任何数据）。
 *
 * 记什么：
 *   ok/fail  详情取址成功与失败次数
 *   sumMs    成功取址的累计耗时（用于算平均「起播前耗时」）
 *   plays    用户真正点播次数（使用偏好）
 *   lastAt   最近一次成功使用时间
 *   consecFail  连续失败次数（成功即清零）
 *   coolUntil   熔断截止时间戳（连续失败 3 次进入冷却，指数退避，上限 30 分钟）
 *
 * 打分（0..1）：成功率 45% + 速度 25% + 使用偏好 20% + 最近活跃 10%
 * 没有任何记录给 0.5，避免新线路被永久压在底部；熔断中的线路固定 0.05。
 */
const fs = require('fs');
const path = require('path');

let filePath = null;
let data = null;
let saveTimer = null;
let dirty = false;

const FAIL_THRESHOLD = 3;
const COOL_BASE_MS = 5 * 60 * 1000;
const COOL_MAX_MS = 30 * 60 * 1000;

function defaultEntry() {
  return { ok: 0, fail: 0, sumMs: 0, plays: 0, lastAt: 0, consecFail: 0, coolUntil: 0 };
}

function ensureLoaded() {
  if (data) return data;
  data = {};
  if (filePath) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const key of Object.keys(parsed)) {
          const v = parsed[key] || {};
          data[key] = {
            ok: Number(v.ok) || 0,
            fail: Number(v.fail) || 0,
            sumMs: Number(v.sumMs) || 0,
            plays: Number(v.plays) || 0,
            lastAt: Number(v.lastAt) || 0,
            consecFail: Number(v.consecFail) || 0,
            coolUntil: Number(v.coolUntil) || 0
          };
        }
      }
    } catch (_) {
      /* 首次运行没有文件，忽略 */
    }
  }
  return data;
}

function configure(dataDir) {
  if (!dataDir) return;
  filePath = path.join(dataDir, 'line_stats.json');
  data = null;
  ensureLoaded();
}

function scheduleSave() {
  if (!filePath || saveTimer) return;
  dirty = true;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (!dirty || !filePath) return;
    dirty = false;
    try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (_) {
      /* 磁盘异常不影响业务 */
    }
  }, 1500);
  if (saveTimer.unref) saveTimer.unref();
}

function get(siteKey) {
  const all = ensureLoaded();
  return all[siteKey] || null;
}

/**
 * 记录一次结果。opts: { ok, ms, plays, fail }
 * 连续失败 FAIL_THRESHOLD 次进入冷却；冷却期间的失败继续指数退避。
 */
function record(siteKey, opts) {
  if (!siteKey) return;
  const o = opts || {};
  const all = ensureLoaded();
  const entry = all[siteKey] || defaultEntry();
  if (o.ok === false) {
    entry.fail += 1;
    entry.consecFail += 1;
    if (entry.consecFail >= FAIL_THRESHOLD) {
      const steps = entry.consecFail - FAIL_THRESHOLD;
      const ms = Math.min(COOL_MAX_MS, COOL_BASE_MS * Math.pow(2, steps));
      entry.coolUntil = Date.now() + ms;
    }
  } else if (o.ok === true) {
    entry.ok += 1;
    entry.lastAt = Date.now();
    entry.consecFail = 0;
    entry.coolUntil = 0;
    if (typeof o.ms === 'number' && o.ms > 0) entry.sumMs += Math.min(o.ms, 120000);
  }
  if (typeof o.plays === 'number' && o.plays > 0) {
    entry.plays += o.plays;
    entry.lastAt = Date.now();
  }
  all[siteKey] = entry;
  scheduleSave();
}

function isCooling(siteKey) {
  const e = get(siteKey);
  return !!(e && e.coolUntil && e.coolUntil > Date.now());
}

function coolingUntil(siteKey) {
  const e = get(siteKey);
  return e && e.coolUntil > Date.now() ? e.coolUntil : 0;
}

function clearCooldown(siteKey) {
  const e = get(siteKey);
  if (!e) return false;
  e.consecFail = 0;
  e.coolUntil = 0;
  scheduleSave();
  return true;
}

function prune(keepFn) {
  const all = ensureLoaded();
  let removed = 0;
  for (const key of Object.keys(all)) {
    if (!keepFn(key, all[key])) {
      delete all[key];
      removed++;
    }
  }
  if (removed > 0) scheduleSave();
  return removed;
}

function score(siteKey) {
  const e = get(siteKey);
  if (!e) return 0.5;
  if (e.coolUntil && e.coolUntil > Date.now()) return 0.05;
  const attempts = e.ok + e.fail;
  if (attempts === 0 && e.plays === 0) return 0.5;
  const successRate = attempts === 0 ? 0.5 : e.ok / attempts;
  const avgMs = e.ok === 0 ? 0 : e.sumMs / e.ok;
  const speed = avgMs <= 0 ? 0.5 : 1 - Math.min(1, avgMs / 8000);
  const preference = Math.min(1, e.plays / 10);
  const age = e.lastAt > 0 ? Date.now() - e.lastAt : Infinity;
  const recency = Number.isFinite(age) ? Math.max(0, 1 - age / (7 * 24 * 3600 * 1000)) : 0;
  return successRate * 0.45 + speed * 0.25 + preference * 0.2 + recency * 0.1;
}

function snapshot() {
  const all = ensureLoaded();
  const now = Date.now();
  return Object.keys(all).map((key) => {
    const e = all[key];
    const attempts = e.ok + e.fail;
    return {
      site: key,
      ok: e.ok,
      fail: e.fail,
      plays: e.plays,
      avg_ms: e.ok ? Math.round(e.sumMs / e.ok) : 0,
      last_at: e.lastAt || 0,
      success_rate: attempts ? Number((e.ok / attempts).toFixed(3)) : 0,
      consec_fail: e.consecFail || 0,
      cooling: !!(e.coolUntil && e.coolUntil > now),
      cool_until: e.coolUntil && e.coolUntil > now ? e.coolUntil : 0,
      score: Number(score(key).toFixed(3))
    };
  }).sort((a, b) => b.score - a.score);
}

module.exports = {
  configure, record, score, get, snapshot, isCooling, coolingUntil, clearCooldown, prune,
  FAIL_THRESHOLD
};
