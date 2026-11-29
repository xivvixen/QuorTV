'use strict';
// m3u8 playlist 改写（契约 §4 /api/proxy/m3u8）
// 覆盖真实源站的这些形态：
//   行内绝对地址                https://xxx/20241127/yiLl9T4H/1000.m3u8
//   相对地址                    1000.m3u8 / ../a/b.ts
//   带 query 的分片             xxx.ts?auth=...
//   #EXT-X-KEY:...URI="..."     ← 必须改写，否则解密失败
//   #EXT-X-MAP:URI="init.mp4"   ← 必须改写，否则 fMP4 首段取不到
//   #EXT-X-MEDIA:...URI="..."   ← 多码率音轨
// 改写目标：/api/proxy?url=<encodeURIComponent(绝对地址)>&referer=<encode>

const { joinUrl } = require('../lib/http');

const TAG_URI_RE = /^(#EXT-X-(?:KEY|MAP|MEDIA|SESSION-KEY|SESSION-DATA|I-FRAME-STREAM-INF|PART|PRELOAD-HINT|RENDITION-REPORT)):(.*)$/i;
const ATTR_URI_RE = /(URI\s*=\s*)"([^"]*)"/gi;
const ATTR_URI_SINGLE_RE = /(URI\s*=\s*)'([^']*)'/gi;

function proxyUrl(absUrl, referer, prefix) {
  let u = (prefix || '/proxy') + '?url=' + encodeURIComponent(absUrl);
  if (referer) u += '&referer=' + encodeURIComponent(referer);
  return u;
}

function resolveUrl(baseUrl, ref) {
  const r = String(ref || '').trim();
  if (!r) return '';
  if (/^data:/i.test(r) || /^blob:/i.test(r)) return r;
  return joinUrl(baseUrl, r);
}

function rewriteLine(baseUrl, line, referer, prefix) {
  const t = line;
  if (!t) return t;

  // 1) URI 属性（KEY / MAP / MEDIA / I-FRAME-STREAM-INF ...）
  const tag = TAG_URI_RE.exec(t);
  if (tag) {
    const out = tag[2]
      .replace(ATTR_URI_RE, function (m, pfx, uri) {
        const abs = resolveUrl(baseUrl, uri);
        if (!abs || /^(data|blob|skd|local):/i.test(abs)) return m;
        return pfx + '"' + proxyUrl(abs, referer, prefix) + '"';
      })
      .replace(ATTR_URI_SINGLE_RE, function (m, pfx, uri) {
        const abs = resolveUrl(baseUrl, uri);
        if (!abs || /^(data|blob|skd|local):/i.test(abs)) return m;
        return pfx + "'" + proxyUrl(abs, referer, prefix) + "'";
      });
    return tag[1] + ':' + out;
  }

  // 2) 其他 # 开头的标签原样
  if (t.charAt(0) === '#') return t;

  // 3) 分片 / 子清单地址行
  const abs = resolveUrl(baseUrl, t);
  if (!abs) return t;
  if (/^(data|blob):/i.test(abs)) return t;
  return proxyUrl(abs, referer, prefix);
}

// 返回改写后的 playlist 文本
function rewritePlaylist(text, baseUrl, referer, prefix) {
  const src = String(text || '');
  const lines = src.split(/\r?\n/);
  const out = lines.map(function (line) {
    const trimmed = line.trim();
    if (!trimmed) return line;
    return rewriteLine(baseUrl, trimmed, referer, prefix);
  });
  return out.join('\n');
}

function isPlaylist(text, contentType, url) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.indexOf('mpegurl') >= 0) return true;
  const u = String(url || '').toLowerCase();
  if (/\.m3u8?(\?|$)/.test(u)) return true;
  return /^\s*#EXTM3U/.test(String(text || '').slice(0, 200));
}

module.exports = { rewritePlaylist, rewriteLine, proxyUrl, resolveUrl, isPlaylist };
