'use strict';
// 内存 LRU + TTL（契约 §5.1 ctx.cache）

class LruCache {
  constructor(opts) {
    opts = opts || {};
    this.max = opts.max || 2000;
    this.ttl = opts.ttl === undefined ? 600 : opts.ttl; // 秒，0 = 不过期
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  _now() { return Date.now(); }

  get(key) {
    const rec = this.map.get(key);
    if (!rec) { this.misses += 1; return undefined; }
    if (rec.exp && rec.exp <= this._now()) {
      this.map.delete(key);
      this.misses += 1;
      return undefined;
    }
    // LRU：读时提到队尾
    this.map.delete(key);
    this.map.set(key, rec);
    this.hits += 1;
    return rec.val;
  }

  set(key, val, ttlSec) {
    const ttl = ttlSec === undefined ? this.ttl : ttlSec;
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { val: val, exp: ttl > 0 ? this._now() + ttl * 1000 : 0 });
    while (this.map.size > this.max) {
      const first = this.map.keys().next();
      if (first.done) break;
      this.map.delete(first.value);
    }
    return val;
  }

  del(key) { this.map.delete(key); }

  clear() { this.map.clear(); }

  stats() {
    const total = this.hits + this.misses;
    return {
      size: this.map.size,
      max: this.max,
      hits: this.hits,
      misses: this.misses,
      hitRate: total ? Math.round((this.hits / total) * 1000) / 1000 : 0
    };
  }

  // 便捷封装：命中直接返回，未命中执行 fn 并写入
  async wrap(key, ttlSec, fn) {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const val = await fn();
    if (val !== undefined && val !== null) this.set(key, val, ttlSec);
    return val;
  }
}

module.exports = { LruCache };
