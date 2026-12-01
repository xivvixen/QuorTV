'use strict';
/**
 * B 站弹幕抓取 + protobuf 解析（供 /api/danmaku 系列接口用）。
 *
 * 只实现 B 站（PGC 番剧/影视 + UGC 视频）：
 *  - 搜索 /x/web-interface/search/all/v2
 *  - 分集 /pgc/view/web/ep/list（ss 号）或 /x/player/pagelist（bv 号）
 *  - 弹幕 /x/v2/dm/web/seg.so（protobuf，每段 360s）
 * 其他站点（腾讯/优酷/爱奇艺/芒果）需要各自签名算法，这里不做；TV 客户端仍直连各源。
 *
 * 所有网络失败一律降级为空数组，不抛异常。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
  Accept: '*/*'
};
const TIMEOUT_MS = 12000;

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    const text = await res.text();
    try { return JSON.parse(text); } catch (e) { return null; }
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getBytes(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) return Buffer.alloc(0);
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    return Buffer.alloc(0);
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- protobuf（只读 varint / length-delimited） ---------------- */

function readVarint(buf, pos) {
  let result = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    result += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return { value: result, pos };
    shift += 7;
    if (shift > 63) break;
  }
  return { value: result, pos };
}

/** 遍历一条消息的字段：cb(fieldNo, wireType, payload) —— payload 对 varint 是数字，对 length-delimited 是子 Buffer。 */
function walk(buf, cb) {
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.pos;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;
    if (field === 0) break;
    if (wire === 0) {
      const v = readVarint(buf, pos);
      pos = v.pos;
      cb(field, wire, v.value);
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.pos;
      const end = pos + len.value;
      if (end > buf.length) break;
      cb(field, wire, buf.subarray(pos, end));
      pos = end;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 1) {
      pos += 8;
    } else {
      break;
    }
  }
}

/**
 * DanmakuSeg → [{ timeMs, mode, color, content }]
 * DanmakuElem: 1 id, 2 progress(ms), 3 mode, 4 fontsize, 5 color, 6 midHash, 7 content, 8 ctime, 9 weight
 */
function parseSegment(buf) {
  const out = [];
  if (!buf || buf.length === 0) return out;
  walk(buf, (field, wire, payload) => {
    if (field !== 1 || wire !== 2) return;
    let timeMs = 0;
    let mode = 1;
    let color = 16777215;
    let content = '';
    walk(payload, (f, w, v) => {
      if (f === 2 && w === 0) timeMs = v;
      else if (f === 3 && w === 0) mode = v;
      else if (f === 5 && w === 0) color = v;
      else if (f === 7 && w === 2) content = v.toString('utf8');
    });
    if (content) out.push({ timeMs, mode, color, content });
  });
  return out;
}

/* ---------------- 业务 ---------------- */

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
}

/** 标题 → 候选媒体列表（PGC 优先，UGC 兜底）。 */
async function search(title) {
  if (!title) return [];
  const url = 'https://api.bilibili.com/x/web-interface/search/all/v2?keyword=' +
    encodeURIComponent(title) + '&platform=pc&duration=0&order=totalrank';
  const root = await getJson(url);
  const groups = (root && root.data && root.data.result) || [];
  const pgc = [];
  const ugc = [];
  for (const g of groups) {
    if (!g || !Array.isArray(g.data)) continue;
    if (g.result_type === 'media_bangumi' || g.result_type === 'media_ft') {
      for (const o of g.data) {
        const seasonId = Number(o.season_id) || 0;
        if (!seasonId) continue;
        pgc.push({
          provider: 'bilibili',
          mediaId: 'ss' + seasonId,
          title: stripTags(o.title),
          type: g.result_type === 'media_ft' ? 'movie' : 'tvseries',
          episodeCount: Number(o.ep_size) || null
        });
      }
    } else if (g.result_type === 'video') {
      for (const o of g.data) {
        if (!o.bvid) continue;
        ugc.push({
          provider: 'bilibili',
          mediaId: 'bv:' + o.bvid,
          title: stripTags(o.title),
          type: 'video',
          episodeCount: null
        });
      }
    }
  }
  return pgc.concat(ugc);
}

/** mediaId → 分集列表 */
async function episodes(mediaId) {
  if (!mediaId) return [];
  const out = [];
  if (mediaId.startsWith('ss')) {
    const seasonId = mediaId.slice(2);
    const root = await getJson('https://api.bilibili.com/pgc/view/web/ep/list?season_id=' + encodeURIComponent(seasonId));
    const eps = (root && root.result && root.result.episodes) || [];
    eps.forEach((o, i) => {
      const cid = Number(o.cid) || 0;
      if (!cid) return;
      out.push({
        provider: 'bilibili',
        episodeId: String(cid),
        title: o.long_title || o.title || ('第' + (i + 1) + '集'),
        index: i + 1
      });
    });
  } else if (mediaId.startsWith('bv:')) {
    const bvid = mediaId.slice(3);
    const root = await getJson('https://api.bilibili.com/x/player/pagelist?bvid=' + encodeURIComponent(bvid));
    const pages = (root && root.data) || [];
    pages.forEach((o, i) => {
      const cid = Number(o.cid) || 0;
      if (!cid) return;
      out.push({
        provider: 'bilibili',
        episodeId: String(cid),
        title: o.part || ('P' + (i + 1)),
        index: i + 1
      });
    });
  }
  return out;
}

const SEGMENT_SECONDS = 360;

/** episodeId(cid) → 弹幕（默认前 maxSeg 段，够 1 小时）。 */
async function comments(cid, opts) {
  const maxSeg = (opts && opts.maxSeg) || 12;
  const from = (opts && opts.fromSeg) || 1;
  const out = [];
  for (let seg = from; seg < from + maxSeg; seg++) {
    const buf = await getBytes('https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=' +
      encodeURIComponent(cid) + '&segment_index=' + seg);
    if (!buf || buf.length === 0) break;
    const part = parseSegment(buf);
    if (part.length === 0) break;
    out.push.apply(out, part);
    if (part.length < 50) break; // 尾部稀疏段，后续基本为空
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

module.exports = { search, episodes, comments, parseSegment, SEGMENT_SECONDS };
