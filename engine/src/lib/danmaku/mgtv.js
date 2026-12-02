'use strict';

const { CookieClient, DEFAULT_UA } = require('./net');

const net = new CookieClient();
const HEADERS = {
  'User-Agent': DEFAULT_UA,
  Referer: 'https://www.mgtv.com/',
};

function stripB(s) {
  return String(s || '').replace(/<\/?B>/gi, '').trim();
}

function parseDurSec(t) {
  if (!t) return 0;
  const p = String(t).split(':').map((x) => Number(x) || 0);
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
  if (p.length === 2) return p[0] * 60 + p[1];
  return 0;
}

async function search(keyword) {
  const out = [];
  if (!keyword) return out;
  const resp = await net.getJson(
    'https://mobileso.bz.mgtv.com/msite/search/v2?q=' + encodeURIComponent(keyword),
    HEADERS
  );
  const contents = resp && resp.data && resp.data.contents;
  if (!Array.isArray(contents)) return out;
  const seen = new Set();
  for (const c of contents) {
    if (!c || c.type !== 'media' || !Array.isArray(c.data)) continue;
    for (const it of c.data) {
      const m = /^\/b\/(\d+)\/(\d+)\.html$/.exec(String((it && it.url) || ''));
      if (!m) continue;
      const cid = m[1];
      if (seen.has(cid)) continue;
      seen.add(cid);
      let type = '';
      let year = null;
      const d0 = (Array.isArray(it.desc) && it.desc[0]) || '';
      const dm = String(d0).replace(/^类型:\s*/, '').split('/');
      if (dm.length > 0) {
        type = dm[0].replace(/\s+/g, '');
        const ym = /(\d{4})/.exec(dm[dm.length - 1] || '');
        if (ym) year = Number(ym[1]);
      }
      out.push({
        provider: 'mgtv',
        mediaId: cid,
        title: stripB(it.title),
        type,
        year,
        episodeCount: null,
      });
    }
  }
  return out;
}

async function episodes(mediaId) {
  const cid = String(mediaId || '').trim();
  const out = [];
  if (!cid) return out;
  let idx = 1;

  // 综艺：按月拉取
  const probe = await net.getJson(
    `https://pcweb.api.mgtv.com/variety/showlist?collection_id=${encodeURIComponent(cid)}&page=1&_support=10000000`,
    HEADERS
  );
  const months = probe && probe.data && probe.data.tab_m;
  if (Array.isArray(months) && months.length > 0) {
    for (const mmObj of months.slice(0, 12)) {
      const mm = mmObj && mmObj.m;
      if (!mm) continue;
      const r = await net.getJson(
        `https://pcweb.api.mgtv.com/variety/showlist?collection_id=${encodeURIComponent(cid)}&month=${encodeURIComponent(mm)}&page=1&_support=10000000`,
        HEADERS
      );
      const lst = (r && r.data && r.data.list) || [];
      for (const e of lst) {
        if (!e || !e.video_id) continue;
        out.push({
          provider: 'mgtv',
          episodeId: `${e.video_id}|${cid}`,
          title: String(e.t3 || e.t1 || '第' + idx + '期'),
          index: idx++,
        });
      }
    }
    return out;
  }

  // 剧集 / 动漫
  let page = 0;
  let totalPage = 1;
  while (page < totalPage && page < 10) {
    const rr = await net.getJson(
      `https://pcweb.api.mgtv.com/episode/list?video_id=${encodeURIComponent(cid)}&cid=${encodeURIComponent(cid)}&page=${page}&size=30&allowedRC=1`,
      HEADERS
    );
    const data = rr && rr.data;
    const list = (data && data.list) || [];
    totalPage = (data && Number(data.total_page)) || 1;
    for (const ee of list) {
      if (!ee || !ee.video_id) continue;
      const n = Number(ee.t1);
      const epIdx = Number.isFinite(n) && n > 0 ? n : idx;
      out.push({
        provider: 'mgtv',
        episodeId: `${ee.video_id}|${cid}`,
        title: String(ee.t4 || '第' + epIdx + '集'),
        index: epIdx,
      });
      idx++;
    }
    page++;
  }
  return out;
}

function pushItems(items, out) {
  if (!Array.isArray(items)) return;
  for (const it of items) {
    if (!it || Number(it.type) !== 0) continue;
    const c = String(it.content || '').trim();
    if (!c) continue;
    out.push({
      timeMs: Number(it.time) || 0,
      mode: 1,
      color: 16777215,
      content: c,
    });
  }
}

async function comments(episodeId, opts) {
  const out = [];
  if (!episodeId) return out;
  const parts = String(episodeId).split('|');
  const vid = parts[0];
  const cid = parts[1] || '';
  const maxSeg = Math.min(Math.max(1, Number(opts && opts.maxSeg) || 60), 200);

  let cdnVer = '';
  let cdnHost = '';
  const ctl = await net.getJson(
    `https://galaxy.bz.mgtv.com/getctlbarrage?version=8.1.39&abroad=0&platform=0&vid=${encodeURIComponent(vid)}&cid=${encodeURIComponent(cid)}`,
    HEADERS
  );
  if (ctl && ctl.data) {
    cdnVer = String(ctl.data.cdn_version || '');
    const listStr = String(ctl.data.cdn_list || '');
    cdnHost = listStr.split(',')[0] || 'bullet-ali.hitv.com';
  }

  if (cdnVer && cdnHost) {
    for (let n = 0; n < maxSeg; n++) {
      const raw = await net.getText(`https://${cdnHost}/${cdnVer}/${n}.json`, HEADERS);
      if (!raw || raw[0] === '<' || raw.includes('NoSuchKey')) break;
      try {
        const seg = JSON.parse(raw);
        pushItems(seg && seg.data && seg.data.items, out);
      } catch {
        break;
      }
    }
    if (out.length) {
      out.sort((a, b) => a.timeMs - b.timeMs);
      return out;
    }
  }

  // 兜底 rdbarrage
  let dur = 0;
  const info = await net.getJson(
    `https://pcweb.api.mgtv.com/video/info?cid=${encodeURIComponent(cid)}&vid=${encodeURIComponent(vid)}&allowedRC=1`,
    HEADERS
  );
  if (info && info.data && info.data.info) {
    dur = parseDurSec(info.data.info.time);
  }
  const segCount = Math.min(maxSeg, dur > 0 ? Math.ceil(dur / 60) : 60);
  for (let s = 0; s <= segCount; s++) {
    const r = await net.getJson(
      `https://galaxy.bz.mgtv.com/rdbarrage?vid=${encodeURIComponent(vid)}&cid=${encodeURIComponent(cid)}&time=${s * 60000}`,
      HEADERS
    );
    if (!r) continue;
    if (Number(r.status) === 202) break;
    pushItems(r.data && r.data.items, out);
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

module.exports = { key: 'mgtv', display: '芒果TV', search, episodes, comments };
