'use strict';

const { CookieClient, md5 } = require('./net');

const net = new CookieClient();
const APP_KEY = '24679788';
const YK_HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://v.youku.com' };
const POST_HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  Referer: 'https://v.youku.com',
  'Content-Type': 'application/x-www-form-urlencoded',
};

async function search(keyword) {
  const out = [];
  if (!keyword) return out;
  const j = await net.getJson(
    'https://search.youku.com/api/search?keyword=' + encodeURIComponent(keyword),
    YK_HEADERS
  );
  const comps = j && j.pageComponentList;
  if (!Array.isArray(comps)) return out;
  const seen = new Set();
  for (const c of comps) {
    const cd = c && c.commonData;
    if (!cd || Number(cd.isYouku) !== 1) continue;
    const showId = String(cd.realShowId || cd.showId || '').trim();
    if (!showId || seen.has(showId)) continue;
    seen.add(showId);
    const feat = String(cd.feature || '');
    const ym = /(\d{4})/.exec(feat);
    const title = (cd.titleDTO && cd.titleDTO.displayName) || '';
    if (!title) continue;
    out.push({
      provider: 'youku',
      mediaId: showId,
      title: String(title).trim(),
      type: feat.includes('电影') ? 'movie' : 'tv',
      year: ym ? Number(ym[1]) : null,
      episodeCount: null,
    });
  }
  return out;
}

async function episodes(mediaId) {
  const out = [];
  if (!mediaId) return out;
  const j = await net.getJson(
    'https://openapi.youku.com/v2/shows/videos.json?client_id=53e6cc67237fc59a&package=com.huawei.hwvplayer.youku&ext=show&show_id=' +
      encodeURIComponent(mediaId),
    YK_HEADERS
  );
  const vids = j && j.videos;
  if (!Array.isArray(vids)) return out;
  for (let i = 0; i < vids.length; i++) {
    const v = vids[i];
    if (!v || !v.id) continue;
    const durSec = Math.ceil(Number(v.duration) || 0);
    const idx = Number(v.seq || v.stage) || i + 1;
    out.push({
      provider: 'youku',
      episodeId: String(v.id) + '|' + durSec,
      title: String(v.title || '第' + (v.stage || idx) + '集'),
      index: idx,
    });
  }
  return out;
}

async function fetchToken() {
  await net.getText(
    `https://acs.youku.com/h5/mtop.com.youku.aplatform.weakget/1.0/?jsv=2.5.1&appKey=${APP_KEY}`,
    YK_HEADERS
  );
  const tk = net.getCookie('https://acs.youku.com', '_m_h5_tk');
  return tk ? tk.split('_')[0] : '';
}

async function fetchSeg(vid, mat, token, retried) {
  const t = String(Date.now());
  const dataStr = JSON.stringify({ vid, mat });
  const sign = md5(`${token}&${t}&${APP_KEY}&${dataStr}`);
  const url =
    `https://acs.youku.com/h5/mopen.youku.danmu.list/1.0/?jsv=2.7.0&appKey=${APP_KEY}&t=${t}&sign=${sign}` +
    '&api=mopen.youku.danmu.list&v=1.0&type=originaljson&dataType=jsonp&timeout=20000';
  const o = await net.postJson(url, 'data=' + encodeURIComponent(dataStr), POST_HEADERS);
  if (!o) return [];
  const ret = Array.isArray(o.ret) ? String(o.ret[0] || '') : '';
  if (!ret.includes('SUCCESS')) {
    if (!retried && ret.includes('TOKEN')) {
      const nextTk = await fetchToken();
      if (nextTk) return fetchSeg(vid, mat, nextTk, true);
    }
    return [];
  }
  try {
    const inner = JSON.parse((o.data && o.data.result) || '{}');
    const arr = inner && inner.data && inner.data.result;
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function comments(episodeId, opts) {
  const out = [];
  if (!episodeId) return out;
  const parts = String(episodeId).split('|');
  const vid = parts[0];
  const durSec = Number(parts[1]) || 0;
  const maxSeg = Math.min(Math.max(1, Number(opts && opts.maxSeg) || 40), 180);
  const matCount = durSec > 0 ? Math.min(maxSeg, Math.max(1, Math.ceil(durSec / 60))) : Math.min(maxSeg, 45);
  const tk = await fetchToken();
  if (!tk) return out;

  for (let mat = 1; mat <= matCount; mat++) {
    const list = await fetchSeg(vid, mat, tk, false);
    if (!list.length && mat > 3 && durSec === 0) break;
    for (const d of list) {
      if (!d || !d.content) continue;
      let color = 16777215;
      let pos = 3;
      if (d.propertis) {
        try {
          const p = JSON.parse(d.propertis);
          if (p.color !== undefined) color = Number(p.color) || 16777215;
          if (p.pos !== undefined) pos = Number(p.pos);
        } catch {}
      }
      const mode = pos === 1 ? 5 : pos === 4 ? 4 : 1;
      out.push({
        timeMs: Number(d.playat) || 0,
        mode,
        color,
        content: String(d.content),
      });
    }
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

module.exports = { key: 'youku', display: '优酷', search, episodes, comments };
