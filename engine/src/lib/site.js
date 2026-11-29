'use strict';
/**
 * 站点数据规范化（兼容 CMS / XML / HTML / spider_jar / spider_py / spider_js / TVBox T4 / m3u8 / quark）
 */

const { UA } = require('./http');

const TYPES = ['cms', 'cms_xml', 'cms_html', 'spider_jar', 'spider_py', 'spider_js', 'tvbox_t4', 'm3u8', 'quark', 'uc'];

const PROBE_DEFAULT = { ok: false, gate: 0, at: '', cats: 0, total_cats: 0, latency_ms: 0, error: '' };

function safeKey(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  return k.replace(/[^A-Za-z0-9._~-]/g, '_');
}

function str(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }
  return String(v);
}

function int01(v, def) {
  if (v === undefined || v === null || v === '') return def;
  if (v === true || v === 'true' || v === 1 || v === '1') return 1;
  if (v === false || v === 'false' || v === 0 || v === '0') return 0;
  return Number(v) ? 1 : def;
}

function normalizeSite(raw) {
  const s = raw || {};
  const type = TYPES.indexOf(String(s.type || '')) >= 0 ? String(s.type) : 'cms';
  const api = str(s.api || s.url || '');
  let key = safeKey(s.key || '');
  if (!key) {
    try { key = safeKey(new URL(api).host.replace(/^www\./, '')); } catch (e) { key = safeKey(api); }
  }
  return {
    key: key,
    repo_id: str(s.repo_id || ''),
    name: str(s.name) || key,
    type: type,
    api: api,
    ext: str(s.ext),
    jar: str(s.jar),
    group: str(s.group) || '影视',
    searchable: int01(s.searchable, 1),
    filterable: int01(s.filterable, 1),
    quickSearch: int01(s.quickSearch !== undefined ? s.quickSearch : s.quick_search, 1),
    enabled: int01(s.enabled, 1),
    ua: str(s.ua),
    referer: str(s.referer),
    playUrl: str(s.playUrl),
    headers: s.headers && typeof s.headers === 'object' ? s.headers : {},
    timeout: Number(s.timeout) > 0 ? Number(s.timeout) : 15000,
    sort_order: Number(s.sort_order) || 0,
    probe: Object.assign({}, PROBE_DEFAULT, s.probe || {})
  };
}

function normalizeSites(list, repoId) {
  const seen = {};
  const out = [];
  (Array.isArray(list) ? list : []).forEach(function (raw, idx) {
    const s = normalizeSite(Object.assign({}, raw, {
      repo_id: raw.repo_id || repoId || '',
      sort_order: raw.sort_order !== undefined ? raw.sort_order : idx
    }));
    if (!s.key || !s.api) return;
    if (seen[s.key]) {
      let n = 2;
      let k = s.key + '-' + n;
      while (seen[k]) { n += 1; k = s.key + '-' + n; }
      s.key = k;
    }
    seen[s.key] = true;
    out.push(s);
  });
  return out;
}

function engineKindForType(type) {
  switch (type) {
    case 'cms':
    case 'cms_xml':
    case 'cms_html':
      return 'cms';
    case 'tvbox_t4':
      return 't4';
    case 'spider_js':
      return 'js';
    case 'spider_py':
      return 'py';
    case 'spider_jar':
      return 'jar';
    case 'm3u8':
      return 'm3u8';
    case 'quark':
      return 'quark';
    case 'uc':
      return 'uc';
    default:
      return 'cms';
  }
}

module.exports = { normalizeSite, normalizeSites, engineKindForType, safeKey, TYPES, UA, PROBE_DEFAULT };
