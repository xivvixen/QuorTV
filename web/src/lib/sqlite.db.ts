/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 内置 SQLite 存储适配器（Node 24 node:sqlite），无需外部 Redis / Kvrocks。
 * 采用完全懒加载打开连接，避免 Next.js build 并行 collect page data 时发生 WAL 锁冲突。
 * 默认落盘在 TVBOX_DATA_DIR/lunatv.db；未设置时回落到仓库根目录的 data/lunatv.db。
 * 保持空壳原则：不预置任何播放源或直播源。
 */

import fs from 'node:fs';
import path from 'node:path';

import { AdminConfig } from './admin.types';
import { hashPassword, isHashed, verifyPassword } from './password';
import { Favorite, IStorage, PlayRecord, SkipConfig } from './types';

const SEARCH_HISTORY_LIMIT = 20;

function getDataDir(): string {
  if (process.env.TVBOX_DATA_DIR) return path.resolve(process.env.TVBOX_DATA_DIR);
  // 本地开发：cwd = web/ → <repo>/data；容器内：cwd = /app → /data
  return path.resolve(process.cwd(), '..', 'data');
}

function getSqliteModule(): any {
  const dynamicReq = eval('require') as NodeRequire;
  return dynamicReq('node:sqlite');
}

const globalSymbol = Symbol.for('__LUNATV_BOX_SQLITE_DB__');

function openDatabase(): any {
  const existing = (global as any)[globalSymbol];
  if (existing) return existing;

  const dataDir = getDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const dbFile = path.join(dataDir, 'lunatv.db');
  const { DatabaseSync } = getSqliteModule();
  const db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      created_at INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS play_records (
      username TEXT NOT NULL,
      key TEXT NOT NULL,
      json TEXT NOT NULL,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (username, key)
    );
    CREATE TABLE IF NOT EXISTS favorites (
      username TEXT NOT NULL,
      key TEXT NOT NULL,
      json TEXT NOT NULL,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (username, key)
    );
    CREATE TABLE IF NOT EXISTS search_history (
      username TEXT NOT NULL,
      keyword TEXT NOT NULL,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (username, keyword)
    );
    CREATE TABLE IF NOT EXISTS skip_configs (
      username TEXT NOT NULL,
      key TEXT NOT NULL,
      json TEXT NOT NULL,
      updated_at INTEGER DEFAULT 0,
      PRIMARY KEY (username, key)
    );
    CREATE TABLE IF NOT EXISTS kv (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
  `);
  (global as any)[globalSymbol] = db;
  return db;
}

export class SqliteStorage implements IStorage {
  private getDb(): any {
    return openDatabase();
  }

  async getPlayRecord(userName: string, key: string): Promise<PlayRecord | null> {
    const r = this.getDb()
      .prepare('SELECT json FROM play_records WHERE username = ? AND key = ?')
      .get(userName, key);
    return r ? (JSON.parse(r.json) as PlayRecord) : null;
  }

  async setPlayRecord(userName: string, key: string, record: PlayRecord): Promise<void> {
    this.getDb()
      .prepare(
        'INSERT INTO play_records (username, key, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(username, key) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at'
      )
      .run(userName, key, JSON.stringify(record), Date.now());
  }

  async getAllPlayRecords(userName: string): Promise<{ [key: string]: PlayRecord }> {
    const rows = this.getDb()
      .prepare('SELECT key, json FROM play_records WHERE username = ? ORDER BY updated_at DESC')
      .all(userName);
    const out: { [key: string]: PlayRecord } = {};
    for (const r of rows) {
      try {
        out[r.key] = JSON.parse(r.json) as PlayRecord;
      } catch { /* ignore */ }
    }
    return out;
  }

  async deletePlayRecord(userName: string, key: string): Promise<void> {
    this.getDb().prepare('DELETE FROM play_records WHERE username = ? AND key = ?').run(userName, key);
  }

  async deleteAllPlayRecords(userName: string): Promise<void> {
    this.getDb().prepare('DELETE FROM play_records WHERE username = ?').run(userName);
  }

  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    const r = this.getDb()
      .prepare('SELECT json FROM favorites WHERE username = ? AND key = ?')
      .get(userName, key);
    return r ? (JSON.parse(r.json) as Favorite) : null;
  }

  async setFavorite(userName: string, key: string, favorite: Favorite): Promise<void> {
    this.getDb()
      .prepare(
        'INSERT INTO favorites (username, key, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(username, key) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at'
      )
      .run(userName, key, JSON.stringify(favorite), Date.now());
  }

  async getAllFavorites(userName: string): Promise<{ [key: string]: Favorite }> {
    const rows = this.getDb()
      .prepare('SELECT key, json FROM favorites WHERE username = ? ORDER BY updated_at DESC')
      .all(userName);
    const out: { [key: string]: Favorite } = {};
    for (const r of rows) {
      try {
        out[r.key] = JSON.parse(r.json) as Favorite;
      } catch { /* ignore */ }
    }
    return out;
  }

  async deleteFavorite(userName: string, key: string): Promise<void> {
    this.getDb().prepare('DELETE FROM favorites WHERE username = ? AND key = ?').run(userName, key);
  }

  async deleteAllFavorites(userName: string): Promise<void> {
    this.getDb().prepare('DELETE FROM favorites WHERE username = ?').run(userName);
  }

  async registerUser(userName: string, password: string): Promise<void> {
    const hashed = hashPassword(password);
    this.getDb()
      .prepare(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash'
      )
      .run(userName, hashed, Date.now());
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    const db = this.getDb();
    const r = db.prepare('SELECT password_hash FROM users WHERE username = ?').get(userName);
    if (!r || !r.password_hash) return false;
    const stored = String(r.password_hash);
    const ok = verifyPassword(password, stored);
    if (ok && !isHashed(stored)) {
      const hashed = hashPassword(password);
      db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(hashed, userName);
    }
    return ok;
  }

  async checkUserExist(userName: string): Promise<boolean> {
    const r = this.getDb().prepare('SELECT 1 FROM users WHERE username = ?').get(userName);
    return !!r;
  }

  async changePassword(userName: string, newPassword: string): Promise<void> {
    const hashed = hashPassword(newPassword);
    this.getDb()
      .prepare(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?) ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash'
      )
      .run(userName, hashed, Date.now());
  }

  async deleteUser(userName: string): Promise<void> {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM users WHERE username = ?').run(userName);
      db.prepare('DELETE FROM play_records WHERE username = ?').run(userName);
      db.prepare('DELETE FROM favorites WHERE username = ?').run(userName);
      db.prepare('DELETE FROM search_history WHERE username = ?').run(userName);
      db.prepare('DELETE FROM skip_configs WHERE username = ?').run(userName);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  async getSearchHistory(userName: string): Promise<string[]> {
    const rows = this.getDb()
      .prepare('SELECT keyword FROM search_history WHERE username = ? ORDER BY updated_at DESC LIMIT ?')
      .all(userName, SEARCH_HISTORY_LIMIT);
    return rows.map((r: any) => String(r.keyword));
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    this.getDb()
      .prepare(
        'INSERT INTO search_history (username, keyword, updated_at) VALUES (?, ?, ?) ON CONFLICT(username, keyword) DO UPDATE SET updated_at=excluded.updated_at'
      )
      .run(userName, String(keyword), Date.now());
  }

  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    if (keyword) {
      this.getDb().prepare('DELETE FROM search_history WHERE username = ? AND keyword = ?').run(userName, keyword);
    } else {
      this.getDb().prepare('DELETE FROM search_history WHERE username = ?').run(userName);
    }
  }

  async getAllUsers(): Promise<string[]> {
    const rows = this.getDb().prepare('SELECT username FROM users ORDER BY created_at ASC').all();
    return rows.map((r: any) => String(r.username));
  }

  async getAdminConfig(): Promise<AdminConfig | null> {
    const r = this.getDb().prepare('SELECT v FROM kv WHERE k = ?').get('admin:config');
    return r ? (JSON.parse(r.v) as AdminConfig) : null;
  }

  async setAdminConfig(config: AdminConfig): Promise<void> {
    this.getDb()
      .prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v')
      .run('admin:config', JSON.stringify(config));
  }

  private skipKey(source: string, id: string): string {
    return `${source}+${id}`;
  }

  async getSkipConfig(userName: string, source: string, id: string): Promise<SkipConfig | null> {
    const r = this.getDb()
      .prepare('SELECT json FROM skip_configs WHERE username = ? AND key = ?')
      .get(userName, this.skipKey(source, id));
    return r ? (JSON.parse(r.json) as SkipConfig) : null;
  }

  async setSkipConfig(userName: string, source: string, id: string, config: SkipConfig): Promise<void> {
    this.getDb()
      .prepare(
        'INSERT INTO skip_configs (username, key, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(username, key) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at'
      )
      .run(userName, this.skipKey(source, id), JSON.stringify(config), Date.now());
  }

  async deleteSkipConfig(userName: string, source: string, id: string): Promise<void> {
    this.getDb()
      .prepare('DELETE FROM skip_configs WHERE username = ? AND key = ?')
      .run(userName, this.skipKey(source, id));
  }

  async getAllSkipConfigs(userName: string): Promise<{ [key: string]: SkipConfig }> {
    const rows = this.getDb().prepare('SELECT key, json FROM skip_configs WHERE username = ?').all(userName);
    const out: { [key: string]: SkipConfig } = {};
    for (const r of rows) {
      try {
        out[r.key] = JSON.parse(r.json) as SkipConfig;
      } catch { /* ignore */ }
    }
    return out;
  }

  async clearAllData(): Promise<void> {
    this.getDb().exec(
      'DELETE FROM users; DELETE FROM play_records; DELETE FROM favorites; DELETE FROM search_history; DELETE FROM skip_configs; DELETE FROM kv;'
    );
  }
}
