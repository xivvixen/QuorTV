'use strict';
/**
 * 极简 TTL + LRU 内存缓存。
 * 目的：同一个线路/分类反复点进点出时不再每次打上游，冷启动也能先用上一次的数据。
 * 只缓存「列表类」只读响应（home / category），详情与播放地址一律不缓存，避免拿到过期直链。
 */
const MAX_ENTRIES = 400;
const store = new Map();

function now() { return Date.now(); }

function get(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (hit.expireAt <= now()) {
    store.delete(key);
    return null;
  }
  // LRU：命中后移到队尾
  store.delete(key);
  store.set(key, hit);
  return hit.value;
}

function set(key, value, ttlMs) {
  if (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.set(key, { value: value, expireAt: now() + Math.max(1000, ttlMs) });
}

function del(key) {
  store.delete(key);
}

/** 删除某个前缀下的所有条目（如线路被禁用、仓库重新展开时） */
function delPrefix(prefix) {
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

function stats() {
  let live = 0;
  for (const [k, v] of store) if (v.expireAt > now()) live += 1;
  return { entries: store.size, live: live, max: MAX_ENTRIES };
}

/** 读缓存；未命中则执行 producer 并写回。producer 抛错不写缓存。 */
async function wrap(key, ttlMs, producer) {
  const cached = get(key);
  if (cached !== null && cached !== undefined) return cached;
  const value = await producer();
  if (value !== null && value !== undefined) set(key, value, ttlMs);
  return value;
}

module.exports = { get, set, del, delPrefix, stats, wrap };
