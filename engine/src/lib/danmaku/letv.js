'use strict';

const { CookieClient } = require('./net');

const net = new CookieClient();
const SEARCH_HEADERS = { 'User-Agent': 'Mozilla/5.0' };
const DM_HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.le.com/' };

function pickField(s, key) {
  const m = new RegExp(key + ":'([^']*)'").exec(s);
  return m ? m[1] : null;
}

function mapType(t) {
  if (t === 'tv') return 'tv';
  if (t === 'movie' || t === 'film') return 'movie';
  if (t === 'cartoon' || t === 'comic') return 'anime';
  if (t === 'zongyi' || t === 'variety') return 'show';
  return t || 'tv';
}

function mapMode(p) {
  const n = Number(p);
  if (n === 1) return 5;
  if (n === 3) return 4;
  return 1;
}

function mapColor(c) {
  const hex = String(c || 'FFFFFF').replace(/^#/, '').trim() || 'FFFFFF';
  const n = parseInt(hex, 16);
  return Number.isFinite(n) ? n : 16777215;
}

async function search(keyword) {
  const out = [];
  if (!keyword) return out;
  const html = await net.getText(
    'https://so.le.com/s?wd=' + encodeURIComponent(keyword),
    SEARCH_HEADERS
  );
  if (!html) return out;
  const re = /data-info="\{([^"]*?)\}"/g;
  const seen = new Set();
  let m;
  while ((m = re.exec(html)) !== null) {
    const info = m[1];
    const pid = pickField(info, 'pid');
    const type = pickField(info, 'type');
    const ve = pickField(info, 'vidEpisode');
    if (!pid || !ve || seen.has(pid)) continue;
    seen.add(pid);
    const end = m.index + m[0].length;
    const after = html.slice(end, Math.min(end + 500, html.length));
    const tm = /title="([^"]+)"/.exec(after);
    const kw = pickField(info, 'keyWord') || '';
    const ym = /((?:19|20)\d{2})/.exec(kw);
    out.push({
      provider: 'letv',
      mediaId: `${pid}|${ve}`,
      title: String((tm && tm[1]) || kw).trim(),
      type: mapType(type),
      year: ym ? Number(ym[1]) : null,
      episodeCount: null,
    });
  }
  return out;
}

async function episodes(mediaId) {
  const s = String(mediaId || '');
  const bar = s.indexOf('|');
  const ve = bar >= 0 ? s.slice(bar + 1) : s;
  const out = [];
  for (const pair of ve.split(',')) {
    const p = pair.split('-');
    if (p.length < 2) continue;
    const idx = Number(p[0]);
    if (!Number.isFinite(idx)) continue;
    out.push({
      provider: 'letv',
      episodeId: p[1],
      title: `第${idx}集`,
      index: idx,
    });
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}

function mapComment(c) {
  return {
    timeMs: Math.round((Number(c.start) || 0) * 1000),
    mode: mapMode(c.position),
    color: mapColor(c.color),
    content: String(c.txt || ''),
  };
}

async function leWindow(vid, a, b) {
  const j = await net.getJson(
    `https://hd-my.le.com/danmu/list?vid=${encodeURIComponent(vid)}&start=${a}&end=${b}`,
    DM_HEADERS
  );
  if (!j) return null;
  const list = j.data && j.data.list;
  return Array.isArray(list) ? list : [];
}

async function leSplit(out, vid, a, b) {
  if (b - a <= 10) {
    const w = (await leWindow(vid, a, b)) || [];
    for (const c of w) if (c && c.txt) out.push(mapComment(c));
    return;
  }
  const mid = Math.floor((a + b) / 2);
  const left = (await leWindow(vid, a, mid)) || [];
  if (left.length >= 1000) await leSplit(out, vid, a, mid);
  else for (const c of left) if (c && c.txt) out.push(mapComment(c));
  const right = (await leWindow(vid, mid, b)) || [];
  if (right.length >= 1000) await leSplit(out, vid, mid, b);
  else for (const c of right) if (c && c.txt) out.push(mapComment(c));
}

async function comments(episodeId, opts) {
  const out = [];
  const vid = String(episodeId || '').trim();
  if (!vid) return out;
  const seg = 300;
  const maxSeg = Math.min(Math.max(1, Number(opts && opts.maxSeg) || 14), 60);
  let empty = 0;
  for (let i = 0; i < maxSeg; i++) {
    const s = i * seg;
    const raw = await leWindow(vid, s, s + seg);
    if (raw === null) break;
    if (raw.length === 0) {
      empty++;
      if (empty >= 2) break;
      continue;
    }
    empty = 0;
    if (raw.length >= 1000) await leSplit(out, vid, s, s + seg);
    else for (const c of raw) if (c && c.txt) out.push(mapComment(c));
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

module.exports = { key: 'letv', display: '乐视视频', search, episodes, comments };
