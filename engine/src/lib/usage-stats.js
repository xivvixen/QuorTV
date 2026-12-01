'use strict';
/**
 * 播放/取址用量统计（供 Web 后台「观看数据面板」用）。
 *
 * 只做聚合计数，不记录任何用户标识、片名或 IP：
 *   days: { 'YYYY-MM-DD': { plays, detail_ok, detail_fail, search } }
 *   sites: { siteKey: { plays, detail_ok, detail_fail } }
 *
 * 落盘到 <dataDir>/usage_stats.json（1.5s 防抖），最多保留 30 天。
 */

const fs = require('fs');
const path = require('path');

const KEEP_DAYS = 30;

let filePath = null;
let state = null;
let saveTimer = null;
let dirty = false;

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function emptyState() {
  return { days: {}, sites: {}, started_at: Date.now() };
}

function ensureLoaded() {
  if (state) return state;
  state = emptyState();
  if (filePath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = {
          days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {},
          sites: parsed.sites && typeof parsed.sites === 'object' ? parsed.sites : {},
          started_at: Number(parsed.started_at) || Date.now()
        };
      }
    } catch (_) {
      /* 首次运行 */
    }
  }
  return state;
}

function configure(dataDir) {
  if (!dataDir) return;
  filePath = path.join(dataDir, 'usage_stats.json');
  state = null;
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
      prune();
      fs.writeFileSync(filePath, JSON.stringify(state, null, 2));
    } catch (_) {
      /* 忽略磁盘异常 */
    }
  }, 1500);
  if (saveTimer.unref) saveTimer.unref();
}

function prune() {
  const keys = Object.keys(state.days).sort();
  while (keys.length > KEEP_DAYS) {
    delete state.days[keys.shift()];
  }
}

/** kind: plays | detail_ok | detail_fail | search */
function bump(kind, siteKey) {
  const st = ensureLoaded();
  const day = today();
  const d = st.days[day] || (st.days[day] = { plays: 0, detail_ok: 0, detail_fail: 0, search: 0 });
  d[kind] = (d[kind] || 0) + 1;
  if (siteKey) {
    const s = st.sites[siteKey] || (st.sites[siteKey] = { plays: 0, detail_ok: 0, detail_fail: 0 });
    s[kind] = (s[kind] || 0) + 1;
  }
  scheduleSave();
}

function summary(days) {
  const st = ensureLoaded();
  const n = Math.max(1, Math.min(Number(days) || 7, KEEP_DAYS));
  const keys = Object.keys(st.days).sort().slice(-n);
  const rows = keys.map((k) => Object.assign({ date: k }, st.days[k]));
  const total = rows.reduce((acc, r) => {
    acc.plays += r.plays || 0;
    acc.detail_ok += r.detail_ok || 0;
    acc.detail_fail += r.detail_fail || 0;
    acc.search += r.search || 0;
    return acc;
  }, { plays: 0, detail_ok: 0, detail_fail: 0, search: 0 });
  const sites = Object.keys(st.sites).map((k) => {
    const s = st.sites[k];
    const attempts = (s.detail_ok || 0) + (s.detail_fail || 0);
    return {
      site: k,
      plays: s.plays || 0,
      detail_ok: s.detail_ok || 0,
      detail_fail: s.detail_fail || 0,
      success_rate: attempts ? Number(((s.detail_ok || 0) / attempts).toFixed(3)) : 0
    };
  }).sort((a, b) => b.plays - a.plays || b.detail_ok - a.detail_ok);
  return { days: rows, total, sites, started_at: st.started_at };
}

module.exports = { configure, bump, summary };
