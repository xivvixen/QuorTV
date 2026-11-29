'use strict';
/**
 * 空壳 SQLite 数据库（repos / sites / lives / kv）。
 * 默认启动为空（0 仓库、0 站点），仅通过导入线上仓库或本地压缩包写入。
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { normalizeSite, PROBE_DEFAULT } = require('./site');

const ENGINE_ROOT = path.resolve(__dirname, '..', '..');

function resolveDataDir(custom) {
  if (custom) return path.resolve(custom);
  if (process.env.TVBOX_DATA_DIR) return path.resolve(process.env.TVBOX_DATA_DIR);
  return path.resolve(ENGINE_ROOT, '..', 'data');
}

class EngineDb {
  constructor(opts) {
    opts = opts || {};
    this.dataDir = resolveDataDir(opts.dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.dbFile = path.join(this.dataDir, 'tvbox.db');
    this.db = new DatabaseSync(this.dbFile);
    this._initSchema();
  }

  _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = OFF;
      CREATE TABLE IF NOT EXISTS repos (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        source_url TEXT DEFAULT '',
        parent_id TEXT DEFAULT '',
        spider TEXT DEFAULT '',
        meta_json TEXT DEFAULT '{}',
        enabled INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0,
        updated_at INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sites (
        key TEXT PRIMARY KEY,
        repo_id TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        api TEXT NOT NULL,
        ext TEXT DEFAULT '',
        jar TEXT DEFAULT '',
        searchable INTEGER DEFAULT 1,
        quick_search INTEGER DEFAULT 1,
        filterable INTEGER DEFAULT 1,
        enabled INTEGER DEFAULT 1,
        ua TEXT DEFAULT '',
        referer TEXT DEFAULT '',
        headers_json TEXT DEFAULT '{}',
        probe_json TEXT DEFAULT '{}',
        sort_order INTEGER DEFAULT 0,
        updated_at INTEGER DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_sites_repo ON sites(repo_id);
      CREATE TABLE IF NOT EXISTS lives (
        id TEXT PRIMARY KEY,
        repo_id TEXT NOT NULL,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        epg TEXT DEFAULT '',
        ua TEXT DEFAULT '',
        enabled INTEGER DEFAULT 1,
        probe_json TEXT DEFAULT '{}',
        checked_channels_json TEXT DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS kv (
        k TEXT PRIMARY KEY,
        v TEXT DEFAULT '',
        updated_at INTEGER DEFAULT 0
      );
    `);
    try { this.db.exec("ALTER TABLE lives ADD COLUMN probe_json TEXT DEFAULT '{}'"); } catch (e) {}
    try { this.db.exec("ALTER TABLE lives ADD COLUMN checked_channels_json TEXT DEFAULT '[]'"); } catch (e) {}
  }

  // ---- Repos ----
  _rowToRepo(r) {
    if (!r) return null;
    let meta = {};
    try { meta = JSON.parse(r.meta_json || '{}'); } catch (e) {}
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      source_url: r.source_url || '',
      parent_id: r.parent_id || '',
      spider: r.spider || '',
      meta: meta,
      enabled: !!r.enabled,
      sort_order: Number(r.sort_order) || 0,
      updated_at: Number(r.updated_at) || 0
    };
  }

  listRepos(opts) {
    opts = opts || {};
    const rows = this.db.prepare('SELECT * FROM repos ORDER BY sort_order ASC, updated_at DESC').all();
    const counts = new Map();
    const cRows = this.db.prepare('SELECT repo_id, COUNT(*) as total, SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) as enabled_cnt FROM sites GROUP BY repo_id').all();
    cRows.forEach(function (c) {
      counts.set(c.repo_id, { total: Number(c.total) || 0, enabled: Number(c.enabled_cnt) || 0 });
    });
    const out = rows.map((r) => {
      const repo = this._rowToRepo(r);
      const cnt = counts.get(repo.id) || { total: 0, enabled: 0 };
      repo.site_count = cnt.total;
      repo.enabled_count = cnt.enabled;
      return repo;
    });
    if (opts.onlyRoot) return out.filter((r) => !r.parent_id);
    if (opts.parentId !== undefined) return out.filter((r) => r.parent_id === opts.parentId);
    return out;
  }

  getRepo(id) {
    const r = this.db.prepare('SELECT * FROM repos WHERE id=?').get(String(id || ''));
    if (!r) return null;
    const repo = this._rowToRepo(r);
    const cnt = this.db.prepare('SELECT COUNT(*) as total, SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) as enabled_cnt FROM sites WHERE repo_id=?').get(repo.id);
    repo.site_count = Number(cnt && cnt.total) || 0;
    repo.enabled_count = Number(cnt && cnt.enabled_cnt) || 0;
    return repo;
  }

  upsertRepo(repo) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO repos (id, name, kind, source_url, parent_id, spider, meta_json, enabled, sort_order, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, kind=excluded.kind, source_url=excluded.source_url,
        parent_id=excluded.parent_id, spider=excluded.spider, meta_json=excluded.meta_json,
        enabled=excluded.enabled, sort_order=excluded.sort_order, updated_at=excluded.updated_at
    `).run(
      String(repo.id),
      String(repo.name || repo.id),
      String(repo.kind || 'single'),
      String(repo.source_url || ''),
      String(repo.parent_id || ''),
      String(repo.spider || ''),
      JSON.stringify(repo.meta || {}),
      repo.enabled === false || repo.enabled === 0 ? 0 : 1,
      Number(repo.sort_order) || 0,
      now
    );
    return this.getRepo(repo.id);
  }

  setRepoEnabled(id, enabled) {
    const en = enabled ? 1 : 0;
    const tx = () => {
      this.db.prepare('UPDATE repos SET enabled=?, updated_at=? WHERE id=?').run(en, Date.now(), String(id));
      // 禁用仓库时保留站点状态还是联动过滤？读站点时按 repo.enabled 联动，不破坏单站自定义启用状态
    };
    tx();
    return this.getRepo(id);
  }

  deleteRepo(id) {
    const target = this.getRepo(id);
    if (!target) return { deleted: false };
    const children = this.db.prepare('SELECT id FROM repos WHERE parent_id=?').all(String(id));
    const ids = [String(id)].concat(children.map((c) => c.id));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      ids.forEach((rid) => {
        this.db.prepare('DELETE FROM sites WHERE repo_id=?').run(rid);
        this.db.prepare('DELETE FROM lives WHERE repo_id=?').run(rid);
        this.db.prepare('DELETE FROM repos WHERE id=?').run(rid);
      });
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { deleted: true, removed_repos: ids };
  }

  // ---- Sites ----
  _rowToSite(r) {
    if (!r) return null;
    let headers = {};
    let probe = Object.assign({}, PROBE_DEFAULT);
    try { headers = JSON.parse(r.headers_json || '{}'); } catch (e) {}
    try { probe = Object.assign(probe, JSON.parse(r.probe_json || '{}')); } catch (e) {}
    return normalizeSite({
      key: r.key,
      repo_id: r.repo_id,
      name: r.name,
      type: r.type,
      api: r.api,
      ext: r.ext,
      jar: r.jar,
      searchable: r.searchable,
      quickSearch: r.quick_search,
      filterable: r.filterable,
      enabled: r.enabled,
      ua: r.ua,
      referer: r.referer,
      headers: headers,
      probe: probe,
      sort_order: r.sort_order
    });
  }

  listSites(filter) {
    filter = filter || {};
    const rows = this.db.prepare(`
      SELECT s.*, r.enabled as repo_enabled, r.name as repo_name
      FROM sites s
      LEFT JOIN repos r ON s.repo_id = r.id
      ORDER BY s.sort_order ASC, s.key ASC
    `).all();
    return rows.map((r) => {
      const s = this._rowToSite(r);
      s.repo_name = r.repo_name || '';
      s.repo_enabled = r.repo_enabled === null ? 1 : Number(r.repo_enabled);
      return s;
    }).filter((s) => {
      if (filter.repo_id && s.repo_id !== filter.repo_id) return false;
      if (filter.enabledOnly && (!s.enabled || !s.repo_enabled)) return false;
      if (filter.searchableOnly && !s.searchable) return false;
      if (filter.type && s.type !== filter.type) return false;
      return true;
    });
  }

  getSite(key) {
    const r = this.db.prepare(`
      SELECT s.*, r.enabled as repo_enabled, r.name as repo_name
      FROM sites s
      LEFT JOIN repos r ON s.repo_id = r.id
      WHERE s.key=?
    `).get(String(key || ''));
    if (!r) return null;
    const s = this._rowToSite(r);
    s.repo_name = r.repo_name || '';
    s.repo_enabled = r.repo_enabled === null ? 1 : Number(r.repo_enabled);
    return s;
  }

  replaceRepoSites(repoId, sitesList) {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM sites WHERE repo_id=?').run(String(repoId));
      const stmt = this.db.prepare(`
        INSERT INTO sites (
          key, repo_id, name, type, api, ext, jar, searchable, quick_search, filterable,
          enabled, ua, referer, headers_json, probe_json, sort_order, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          repo_id=excluded.repo_id, name=excluded.name, type=excluded.type,
          api=excluded.api, ext=excluded.ext, jar=excluded.jar,
          searchable=excluded.searchable, quick_search=excluded.quick_search,
          filterable=excluded.filterable, enabled=excluded.enabled,
          ua=excluded.ua, referer=excluded.referer, headers_json=excluded.headers_json,
          sort_order=excluded.sort_order, updated_at=excluded.updated_at
      `);
      (sitesList || []).forEach((raw, idx) => {
        const s = normalizeSite(raw);
        stmt.run(
          s.key,
          String(repoId),
          s.name,
          s.type,
          s.api,
          s.ext,
          s.jar,
          s.searchable ? 1 : 0,
          s.quickSearch ? 1 : 0,
          s.filterable ? 1 : 0,
          s.enabled ? 1 : 0,
          s.ua,
          s.referer,
          JSON.stringify(s.headers || {}),
          JSON.stringify(s.probe || PROBE_DEFAULT),
          s.sort_order !== undefined ? s.sort_order : idx,
          now
        );
      });
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.listSites({ repo_id: repoId });
  }

  updateSite(key, patch) {
    const cur = this.getSite(key);
    if (!cur) return null;
    const sets = [];
    const args = [];
    if (patch.name !== undefined) { sets.push('name=?'); args.push(String(patch.name)); }
    if (patch.enabled !== undefined) { sets.push('enabled=?'); args.push(patch.enabled ? 1 : 0); }
    if (patch.searchable !== undefined) { sets.push('searchable=?'); args.push(patch.searchable ? 1 : 0); }
    if (patch.quickSearch !== undefined) { sets.push('quick_search=?'); args.push(patch.quickSearch ? 1 : 0); }
    if (patch.probe !== undefined) { sets.push('probe_json=?'); args.push(JSON.stringify(patch.probe)); }
    if (!sets.length) return cur;
    sets.push('updated_at=?');
    args.push(Date.now());
    args.push(String(key));
    this.db.prepare('UPDATE sites SET ' + sets.join(', ') + ' WHERE key=?').run.apply(this.db.prepare('UPDATE sites SET ' + sets.join(', ') + ' WHERE key=?'), args);
    return this.getSite(key);
  }

  deleteSite(key) {
    const r = this.db.prepare('DELETE FROM sites WHERE key=?').run(String(key || ''));
    return { deleted: r.changes > 0 };
  }

  // ---- Lives ----
  _rowToLive(l, includeChannels) {
    if (!l) return null;
    let probe = {};
    let checked = [];
    try { probe = JSON.parse(l.probe_json || '{}'); } catch (e) {}
    if (includeChannels) {
      try { checked = JSON.parse(l.checked_channels_json || '[]'); } catch (e) {}
    }
    const out = {
      id: l.id,
      repo_id: l.repo_id,
      repo_name: l.repo_name || '',
      name: l.name,
      url: l.url,
      epg: l.epg || '',
      ua: l.ua || '',
      enabled: Number(l.enabled) ? 1 : 0,
      probe: probe
    };
    if (includeChannels) out.checked_channels = Array.isArray(checked) ? checked : [];
    return out;
  }

  replaceRepoLives(repoId, livesList) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM lives WHERE repo_id=?').run(String(repoId));
      const stmt = this.db.prepare('INSERT INTO lives (id, repo_id, name, url, epg, ua, enabled, probe_json, checked_channels_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      (livesList || []).forEach((l, idx) => {
        if (!l || !l.url) return;
        const id = repoId + '_live_' + idx;
        stmt.run(id, String(repoId), String(l.name || ('直播源 ' + (idx + 1))), String(l.url), String(l.epg || ''), String(l.ua || ''), 1, '{}', '[]');
      });
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  getLive(id, includeChannels) {
    const r = this.db.prepare(`
      SELECT l.*, r.name as repo_name, r.enabled as repo_enabled
      FROM lives l
      LEFT JOIN repos r ON l.repo_id = r.id
      WHERE l.id=?
    `).get(String(id || ''));
    return this._rowToLive(r, includeChannels !== false);
  }

  updateLive(id, patch) {
    const cur = this.getLive(id, false);
    if (!cur) return null;
    const sets = [];
    const args = [];
    if (patch.name !== undefined) { sets.push('name=?'); args.push(String(patch.name)); }
    if (patch.enabled !== undefined) { sets.push('enabled=?'); args.push(patch.enabled ? 1 : 0); }
    if (patch.probe !== undefined) { sets.push('probe_json=?'); args.push(JSON.stringify(patch.probe || {})); }
    if (patch.checked_channels !== undefined) {
      sets.push('checked_channels_json=?');
      args.push(JSON.stringify(Array.isArray(patch.checked_channels) ? patch.checked_channels : []));
    }
    if (!sets.length) return this.getLive(id, true);
    args.push(String(id));
    this.db.prepare('UPDATE lives SET ' + sets.join(', ') + ' WHERE id=?').run(...args);
    return this.getLive(id, false);
  }

  listLives(opts) {
    if (typeof opts === 'string') opts = opts ? { repoId: opts, all: true } : {};
    opts = opts || {};
    const includeChannels = !!opts.includeChannels;
    if (opts.id) {
      const one = this.getLive(opts.id, includeChannels);
      return one ? [one] : [];
    }
    if (opts.repoId) {
      const rows = this.db.prepare(`
        SELECT l.*, r.name as repo_name
        FROM lives l
        LEFT JOIN repos r ON l.repo_id = r.id
        WHERE l.repo_id=?
      `).all(String(opts.repoId));
      return rows.map((r) => this._rowToLive(r, includeChannels));
    }
    if (opts.all) {
      const rows = this.db.prepare(`
        SELECT l.*, r.name as repo_name, COALESCE(r.enabled, 1) as repo_enabled
        FROM lives l
        LEFT JOIN repos r ON l.repo_id = r.id
        ORDER BY l.repo_id, l.id
      `).all();
      return rows.map((r) => this._rowToLive(r, includeChannels));
    }
    const rows = this.db.prepare(`
      SELECT l.*, r.name as repo_name FROM lives l
      LEFT JOIN repos r ON l.repo_id = r.id
      WHERE COALESCE(r.enabled, 1) = 1 AND l.enabled = 1
    `).all();
    return rows.map((r) => this._rowToLive(r, includeChannels));
  }

  // ---- KV ----
  kvGet(k) {
    const r = this.db.prepare('SELECT v FROM kv WHERE k=?').get(String(k));
    if (!r) return null;
    try { return JSON.parse(r.v); } catch (e) { return r.v; }
  }

  kvSet(k, v) {
    this.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at')
      .run(String(k), JSON.stringify(v), Date.now());
  }

  stats() {
    const repos = this.listRepos();
    const sites = this.listSites();
    return {
      repos_total: repos.length,
      sites_total: sites.length,
      sites_enabled: sites.filter((s) => s.enabled && s.repo_enabled).length
    };
  }

  close() {
    try { this.db.close(); } catch (e) {}
  }
}

module.exports = { EngineDb, resolveDataDir, ENGINE_ROOT };
