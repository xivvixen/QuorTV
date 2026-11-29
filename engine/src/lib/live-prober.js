'use strict';
/**
 * 直播源解析 + 单频道流探测与测速器
 *  - 支持标准 M3U (#EXTINF) 与 TVBox 直播 TXT (分组,#genre# + 频道名,url1#url2)
 *  - 过滤“更新时间 / 公告 / 免责”占位行及不可达内网 127.0.0.1 代理地址
 *  - 对 HLS (含主从嵌套 M3U8) 真实拉取首个媒体分片验证可播性并记录首包耗时 (latency_ms)
 *  - 对同一分组同一频道保留延迟最低的最多 2 条可播线路，彻底清理黑屏/失效重复频道
 */

const fs = require('node:fs');
const { URL } = require('node:url');

const DEFAULT_LIVE_UA = 'AptvPlayer/1.4.10';
const NOTICE_RE = /更新时间|公告|免责|声明|说明|介绍|公众号|扫码/i;
const DATE_NAME_RE = /^\d{4}-\d{2}-\d{2}[\s_T]+\d{2}:\d{2}/;

function isLoopbackUrl(u) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(String(u || '').trim());
}

function isNoticeChannel(group, name) {
  return NOTICE_RE.test(group) || NOTICE_RE.test(name) || DATE_NAME_RE.test(name);
}

function normalizeChannelName(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/[\s\-_]+/g, '')
    .replace(/\(.*?\)|\[.*?\]|（.*?）|【.*?】/g, '')
    .replace(/HD|FHD|UHD|4K|高清|超清|蓝光|标清/g, '');
}

function resolveMaybeUrl(base, rel) {
  try {
    if (!rel) return '';
    if (/^https?:\/\//i.test(rel)) return rel;
    if (rel.startsWith('//')) {
      const b = new URL(base);
      return b.protocol + rel;
    }
    return new URL(rel, base).href;
  } catch (e) {
    return rel;
  }
}

function parseLivePlaylist(content, sourceKey) {
  const lines = String(content || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const channels = [];
  let tvgUrl = '';
  const isGenre = lines.some((l) => /,#genre#/i.test(l)) && !lines.some((l) => l.startsWith('#EXTINF:'));

  if (isGenre) {
    let curGroup = '默认分组';
    let idx = 0;
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      if (/,?\s*#genre#/i.test(line)) {
        curGroup = line.split(',')[0].trim() || '默认分组';
        continue;
      }
      const commaIdx = line.indexOf(',');
      if (commaIdx <= 0) continue;
      const chName = line.slice(0, commaIdx).trim();
      const rawUrls = line.slice(commaIdx + 1).trim();
      const candidates = rawUrls
        .split('#')
        .map((u) => u.split('$')[0].trim())
        .filter((u) => /^https?:\/\//i.test(u) && !isLoopbackUrl(u));
      if (!chName || !candidates.length || isNoticeChannel(curGroup, chName)) continue;
      for (const candUrl of candidates) {
        channels.push({
          id: `${sourceKey}-${idx++}`,
          tvgId: '',
          name: chName,
          logo: '',
          group: curGroup,
          url: candUrl
        });
      }
    }
    return { tvgUrl, channels };
  }

  let idx = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXTM3U')) {
      const m = line.match(/(?:x-tvg-url|url-tvg)="([^"]*)"/);
      if (m) tvgUrl = m[1].split(',')[0].trim();
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const tvgId = (line.match(/tvg-id="([^"]*)"/) || [])[1] || '';
      const tvgName = (line.match(/tvg-name="([^"]*)"/) || [])[1] || '';
      const logo = (line.match(/tvg-logo="([^"]*)"/) || [])[1] || '';
      const group = (line.match(/group-title="([^"]*)"/) || [])[1] || '无分组';
      const title = (line.match(/,([^,]*)$/) || [])[1] || '';
      const name = (title || tvgName).trim();

      let nextIdx = i + 1;
      while (nextIdx < lines.length && lines[nextIdx].startsWith('#EXTGRP:')) nextIdx += 1;
      if (nextIdx < lines.length && !lines[nextIdx].startsWith('#')) {
        const u = lines[nextIdx].split('$')[0].trim();
        if (name && /^https?:\/\//i.test(u) && !isLoopbackUrl(u) && !isNoticeChannel(group, name)) {
          channels.push({
            id: `${sourceKey}-${idx++}`,
            tvgId: tvgId,
            name: name,
            logo: logo,
            group: group,
            url: u
          });
        }
        i = nextIdx;
      }
    }
  }
  return { tvgUrl, channels };
}

function groupPriority(groupName) {
  const g = String(groupName || '');
  if (/央视|CCTV/i.test(g)) return 0;
  if (/卫视/.test(g)) return 1;
  if (/4K|8K|高清|超清/i.test(g)) return 2;
  if (/电影|剧|影院|体育|少儿|综艺|纪录/.test(g)) return 3;
  if (/综合|港澳|台|地方/.test(g)) return 4;
  return 5;
}

function isHtmlError(headText) {
  const low = headText.trimStart().slice(0, 256).toLowerCase();
  return low.startsWith('<!doctype') || low.startsWith('<html') || low.includes('<head>') || low.includes('404 not found') || low.includes('403 forbidden');
}

async function readHeadBytes(resp, maxBytes) {
  const reader = resp.body && typeof resp.body.getReader === 'function' ? resp.body.getReader() : null;
  if (!reader) {
    const ab = await resp.arrayBuffer();
    return Buffer.from(ab.slice(0, maxBytes));
  }
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const step = await reader.read();
      if (step.done) break;
      const b = Buffer.from(step.value);
      chunks.push(b);
      total += b.length;
      if (total >= maxBytes) break;
    }
  } finally {
    try { await reader.cancel(); } catch (e) {}
  }
  return Buffer.concat(chunks, Math.min(total, maxBytes));
}

function extractM3u8ChildUrl(m3u8Text, baseUrl) {
  const lines = m3u8Text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let sawStreamInf = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      sawStreamInf = true;
      continue;
    }
    if (!l.startsWith('#')) {
      return { isVariant: sawStreamInf, url: resolveMaybeUrl(baseUrl, l) };
    }
  }
  return null;
}

async function probeMediaSegment(segUrl, ua, timeoutMs) {
  const headers = { 'User-Agent': ua || DEFAULT_LIVE_UA, Range: 'bytes=0-16383' };
  let resp = await fetch(segUrl, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (resp.status === 416 || resp.status === 400 || resp.status === 405) {
    try { resp.body && resp.body.cancel(); } catch (e) {}
    resp = await fetch(segUrl, {
      headers: { 'User-Agent': ua || DEFAULT_LIVE_UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });
  }
  if (!resp.ok) {
    try { resp.body && resp.body.cancel(); } catch (e) {}
    return { ok: false, error: 'seg HTTP ' + resp.status };
  }
  const ct = String(resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    try { resp.body && resp.body.cancel(); } catch (e) {}
    return { ok: false, error: 'seg text/html' };
  }
  const buf = await readHeadBytes(resp, 4096);
  if (buf.length < 128) return { ok: false, error: 'seg empty (' + buf.length + 'B)' };
  const headText = buf.toString('utf8', 0, Math.min(buf.length, 256));
  if (isHtmlError(headText)) return { ok: false, error: 'seg html body' };
  return { ok: true };
}

async function probeChannelUrl(rawUrl, ua, timeoutMs) {
  const t0 = Date.now();
  const url = String(rawUrl || '').trim();
  const deadline = Math.max(1500, timeoutMs || 4500);
  if (!/^https?:\/\//i.test(url) || isLoopbackUrl(url)) {
    return { ok: false, latency_ms: 0, error: 'unsupported url' };
  }
  const reqHeaders = { 'User-Agent': ua || DEFAULT_LIVE_UA };
  try {
    const resp = await fetch(url, { headers: reqHeaders, redirect: 'follow', signal: AbortSignal.timeout(deadline) });
    if (!resp.ok) {
      try { resp.body && resp.body.cancel(); } catch (e) {}
      return { ok: false, latency_ms: Date.now() - t0, error: 'HTTP ' + resp.status };
    }
    const ct = String(resp.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('video/mp2t') || ct.includes('video/mp4') || ct.includes('video/x-flv')) {
      const buf = await readHeadBytes(resp, 2048);
      if (buf.length >= 188) return { ok: true, latency_ms: Date.now() - t0 };
      return { ok: false, latency_ms: Date.now() - t0, error: 'stream too short' };
    }
    const buf = await readHeadBytes(resp, 65536);
    if (buf.length < 32) return { ok: false, latency_ms: Date.now() - t0, error: 'empty body' };
    const head = buf.toString('utf8', 0, Math.min(buf.length, 2048));
    if (isHtmlError(head)) return { ok: false, latency_ms: Date.now() - t0, error: 'html error page' };

    const finalUrl = resp.url || url;
    if (head.includes('#EXTM3U')) {
      let curText = buf.toString('utf8');
      let curBase = finalUrl;
      let child = extractM3u8ChildUrl(curText, curBase);
      if (child && child.isVariant && child.url) {
        const subResp = await fetch(child.url, {
          headers: reqHeaders,
          redirect: 'follow',
          signal: AbortSignal.timeout(Math.max(1500, deadline - (Date.now() - t0)))
        });
        if (!subResp.ok) {
          try { subResp.body && subResp.body.cancel(); } catch (e) {}
          return { ok: false, latency_ms: Date.now() - t0, error: 'variant HTTP ' + subResp.status };
        }
        curBase = subResp.url || child.url;
        const subBuf = await readHeadBytes(subResp, 65536);
        curText = subBuf.toString('utf8');
        if (!curText.includes('#EXTM3U')) {
          return { ok: false, latency_ms: Date.now() - t0, error: 'invalid variant m3u8' };
        }
        child = extractM3u8ChildUrl(curText, curBase);
      }
      if (!child || !child.url) {
        return { ok: false, latency_ms: Date.now() - t0, error: 'm3u8 no segments' };
      }
      const rem = Math.max(1500, Math.min(3500, deadline - (Date.now() - t0)));
      const segCheck = await probeMediaSegment(child.url, ua, rem);
      if (!segCheck.ok) {
        return { ok: false, latency_ms: Date.now() - t0, error: segCheck.error };
      }
      return { ok: true, latency_ms: Date.now() - t0 };
    }

    // 非 M3U8 直连视频流需满足一定字节且不是短文本报错
    if (ct.includes('text/') || ct.includes('json') || ct.includes('xml')) {
      return { ok: false, latency_ms: Date.now() - t0, error: 'unexpected text ct: ' + ct };
    }
    if (buf.length < 188) return { ok: false, latency_ms: Date.now() - t0, error: 'short direct stream' };
    return { ok: true, latency_ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, latency_ms: Date.now() - t0, error: (e && e.message) || 'fetch error' };
  }
}

async function probeLiveSource(liveRow, opts) {
  opts = opts || {};
  const t0 = Date.now();
  const maxChannels = Math.max(10, Math.min(300, Number(opts.maxChannels) || 120));
  const concurrency = Math.max(4, Math.min(24, Number(opts.concurrency) || 16));
  const timeoutMs = Math.max(2000, Math.min(8000, Number(opts.timeout) || 4500));
  const ua = liveRow.ua || DEFAULT_LIVE_UA;
  const sourceKey = `tvbox_live:${liveRow.id}`;

  const fail = (errMsg, totalRaw) => ({
    probe: {
      ok: false,
      total_raw: totalRaw || 0,
      tested: 0,
      alive_count: 0,
      avg_latency_ms: 0,
      min_latency_ms: 0,
      error: errMsg,
      duration_ms: Date.now() - t0,
      at: new Date().toISOString()
    },
    checked_channels: []
  });

  if (!liveRow.url || isLoopbackUrl(liveRow.url)) {
    return fail('本地 Android 代理地址，服务端不可用', 0);
  }

  let content = '';
  try {
    if (!/^https?:\/\//i.test(liveRow.url) && fs.existsSync(liveRow.url)) {
      content = fs.readFileSync(liveRow.url, 'utf8');
    } else {
      const resp = await fetch(liveRow.url, {
        headers: { 'User-Agent': ua },
        redirect: 'follow',
        signal: AbortSignal.timeout(10000)
      });
      if (!resp.ok) return fail('拉取直播列表失败 HTTP ' + resp.status, 0);
      content = await resp.text();
    }
  } catch (e) {
    return fail('拉取直播列表异常: ' + ((e && e.message) || 'error'), 0);
  }

  const parsed = parseLivePlaylist(content, sourceKey);
  if (!parsed.channels.length) {
    return fail('播放列表为空或无有效频道地址', 0);
  }

  // URL 去重并按分组优先级排队，优先覆盖央视/卫视等高频分组，同时从各组均匀抽样避免单一冷门组占满配额
  const seenUrl = new Set();
  const dedupRaw = [];
  for (const ch of parsed.channels) {
    if (seenUrl.has(ch.url)) continue;
    seenUrl.add(ch.url);
    dedupRaw.push(ch);
  }

  dedupRaw.sort((a, b) => groupPriority(a.group) - groupPriority(b.group));

  // 如果频道总数超过上限，按分组轮询采样保证央视/卫视/电影/地方都能测到
  let testList = dedupRaw;
  if (dedupRaw.length > maxChannels) {
    const byGrp = new Map();
    for (const ch of dedupRaw) {
      const g = ch.group || '其他';
      if (!byGrp.has(g)) byGrp.set(g, []);
      byGrp.get(g).push(ch);
    }
    const picked = [];
    const queues = Array.from(byGrp.values());
    let round = 0;
    while (picked.length < maxChannels) {
      let progressed = false;
      for (const q of queues) {
        if (round < q.length) {
          picked.push(q[round]);
          progressed = true;
          if (picked.length >= maxChannels) break;
        }
      }
      if (!progressed) break;
      round += 1;
    }
    testList = picked;
  }

  const alive = [];
  let idx = 0;
  async function worker() {
    while (idx < testList.length) {
      const ch = testList[idx++];
      const res = await probeChannelUrl(ch.url, ua, timeoutMs);
      if (res.ok) {
        alive.push(Object.assign({}, ch, { latencyMs: res.latency_ms }));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, testList.length) }, worker));

  if (!alive.length) {
    return {
      probe: {
        ok: false,
        total_raw: parsed.channels.length,
        tested: testList.length,
        alive_count: 0,
        avg_latency_ms: 0,
        min_latency_ms: 0,
        error: `已测 ${testList.length} 条频道均无法播放`,
        duration_ms: Date.now() - t0,
        at: new Date().toISOString()
      },
      checked_channels: []
    };
  }

  // 按延迟排序，每个 (group + 归一化频道名) 最多保留最快的 2 条可用备用线路
  alive.sort((a, b) => a.latencyMs - b.latencyMs);
  const perNameCount = new Map();
  const kept = [];
  for (const ch of alive) {
    const nk = (ch.group || '') + '::' + (normalizeChannelName(ch.name) || ch.name);
    const cnt = perNameCount.get(nk) || 0;
    if (cnt >= 2) continue;
    perNameCount.set(nk, cnt + 1);
    kept.push(ch);
  }

  // 分组排序（央视 -> 卫视 -> 4K -> 其他），组内按延迟从低到高
  kept.sort((a, b) => {
    const gp = groupPriority(a.group) - groupPriority(b.group);
    if (gp !== 0) return gp;
    if (a.group !== b.group) return a.group.localeCompare(b.group);
    return a.latencyMs - b.latencyMs;
  });

  // 重新赋予唯一稳定 id
  const finalChannels = kept.map((ch, i) => Object.assign({}, ch, { id: `${sourceKey}-ok-${i}` }));
  const sumLat = finalChannels.reduce((acc, c) => acc + (c.latencyMs || 0), 0);
  const avgLat = Math.round(sumLat / finalChannels.length);
  const minLat = Math.min.apply(null, finalChannels.map((c) => c.latencyMs || 0));

  return {
    probe: {
      ok: true,
      total_raw: parsed.channels.length,
      tested: testList.length,
      alive_count: finalChannels.length,
      avg_latency_ms: avgLat,
      min_latency_ms: minLat,
      tvg_url: parsed.tvgUrl || liveRow.epg || '',
      error: '',
      duration_ms: Date.now() - t0,
      at: new Date().toISOString()
    },
    checked_channels: finalChannels
  };
}

module.exports = {
  parseLivePlaylist,
  probeChannelUrl,
  probeLiveSource,
  isLoopbackUrl
};
