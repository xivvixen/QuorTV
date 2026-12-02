'use strict';

const { CookieClient, inflateZlib, DEFAULT_UA } = require('./net');

const net = new CookieClient();
const HEADERS = { 'User-Agent': DEFAULT_UA };

function xmlUnescape(s) {
  if (!s || s.indexOf('&') < 0) return String(s || '');
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseIqiyiBullets(xml) {
  const out = [];
  if (!xml) return out;
  const blkRe = /<bulletInfo>([\s\S]*?)<\/bulletInfo>/g;
  let m;
  while ((m = blkRe.exec(xml)) !== null) {
    const blk = m[1];
    const stM = /<showTime>([\s\S]*?)<\/showTime>/.exec(blk);
    const ctM = /<content>([\s\S]*?)<\/content>/.exec(blk);
    if (!stM || !ctM) continue;
    const sec = Number(stM[1].trim());
    const content = xmlUnescape(ctM[1]).trim();
    if (!Number.isFinite(sec) || !content) continue;
    const clM = /<color>([\s\S]*?)<\/color>/.exec(blk);
    const colorHex = clM ? clM[1].trim() : 'ffffff';
    const color = parseInt(colorHex, 16);
    out.push({
      timeMs: Math.round(sec * 1000),
      mode: 1,
      color: Number.isFinite(color) ? color : 16777215,
      content,
    });
  }
  return out;
}

async function search(keyword) {
  const out = [];
  if (!keyword) return out;
  const obj = await net.getJson(
    'https://search.video.iqiyi.com/o?if=html5&key=' + encodeURIComponent(keyword),
    HEADERS
  );
  const docs = obj && obj.data && obj.data.docinfos;
  if (!Array.isArray(docs)) return out;
  const seen = new Set();
  for (const d of docs) {
    const a = d && d.albumDocInfo;
    if (!a || a.siteId !== 'iqiyi') continue;
    const albumId = String(a.albumId || '').trim();
    if (!albumId || seen.has(albumId)) continue;
    seen.add(albumId);
    const channelId = String(a.channel || '').split(',')[1] || '';
    const yearStr = String(a.releaseDate || '').slice(0, 4);
    const year = /^\d{4}$/.test(yearStr) ? Number(yearStr) : null;
    out.push({
      provider: 'iqiyi',
      mediaId: albumId,
      title: String(a.albumTitle || '').trim(),
      type: channelId === '1' ? 'movie' : 'tv',
      year,
      episodeCount: null,
    });
  }
  return out;
}

async function episodes(mediaId) {
  const out = [];
  if (!mediaId) return out;
  const obj = await net.getJson(
    'https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=' +
      encodeURIComponent(mediaId) +
      '&page=1&size=100',
    HEADERS
  );
  const list = obj && obj.data && obj.data.epsodelist;
  if (!Array.isArray(list) || list.length === 0) {
    return [{ provider: 'iqiyi', episodeId: String(mediaId), title: '正片', index: 1 }];
  }
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e || !e.tvId) continue;
    out.push({
      provider: 'iqiyi',
      episodeId: String(e.tvId),
      title: String(e.name || '第' + (i + 1) + '集'),
      index: Number(e.order) || i + 1,
    });
  }
  return out;
}

async function comments(episodeId, opts) {
  const out = [];
  const tvid = String(episodeId || '').trim();
  if (!tvid) return out;
  let durSec = 0;
  const base = await net.getJson('https://pcw-api.iqiyi.com/video/video/baseinfo/' + encodeURIComponent(tvid), HEADERS);
  if (base && base.data && Number(base.data.durationSec) > 0) {
    durSec = Number(base.data.durationSec);
  }
  const maxSeg = Math.min(Math.max(1, Number(opts && opts.maxSeg) || 14), 60);
  const maxMat = durSec > 0 ? Math.min(maxSeg, Math.ceil(durSec / 300)) : Math.min(maxSeg, 20);
  const s1 = tvid.length >= 4 ? tvid.slice(-4, -2) : tvid.padStart(4, '0').slice(0, 2);
  const s2 = tvid.length >= 2 ? tvid.slice(-2) : tvid.padStart(2, '0');

  for (let mat = 1; mat <= maxMat; mat++) {
    const raw = await net.getBytes(`https://cmts.iqiyi.com/bullet/${s1}/${s2}/${tvid}_300_${mat}.z`, HEADERS);
    if (!raw || raw.length === 0) break;
    const xml = inflateZlib(raw);
    if (!xml) continue;
    const part = parseIqiyiBullets(xml);
    if (part.length) out.push.apply(out, part);
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

module.exports = { key: 'iqiyi', display: '爱奇艺', search, episodes, comments };
