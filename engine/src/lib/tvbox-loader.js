'use strict';
/**
 * TVBox 通用配置拉取 + 解密/去注释解码器 + 单仓/多仓/仓库解析器。
 *
 * 兼容：
 *  1) 图片隐写格式（如 饭太硬 / 嗷呜）：二进制图末尾 `**` + Base64 JSON
 *  2) TVBox 经典 AES hex 混淆：PKCS7 + ASCII `padEnd(16,'0')` Key + 尾缀 13~16B IV
 *  3) 带 // 单行注释、/* *\/ 块注释、尾逗号的非标准 JSON（JSON5 常见于电视仓配置）
 *  4) 多仓协议：`storeHouse: [{ sourceName, sourceUrl }]` 与 `urls: [{ name, url }]`
 *  5) 单仓协议：`sites[]`, `spider`, `lives[]`, `parses[]`
 *  6) 相对路径 `./...`、`../...`、`clan://localhost/...` 同时兼容线上 HTTP 根地址与本地压缩包目录
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { safeKey } = require('./site');

const DEFAULT_UA = 'okhttp/3.15';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// 常见的 GitHub 代理前缀（经常失效或返回 404/HTML，失败时自动回退到直连 raw.githubusercontent.com）
const GHPROXY_PREFIX_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:ghproxy\.[a-z]+|gh-proxy\.[a-z]+|github\.moeyy\.xyz|gh\.jasonzeng\.dev|ghp\.ci|ghfast\.top|gh\.ddlc\.top|ghproxy\.net)\/(?:https?:\/\/)?((?:raw\.githubusercontent\.com|github\.com)\/.+)$/i;

function buildCandidateUrls(urlStr) {
  const out = [];
  const add = (u) => {
    if (u && !out.includes(u)) out.push(u);
  };
  const raw = String(urlStr || '').trim();
  add(raw);
  const m = raw.match(GHPROXY_PREFIX_RE);
  if (m && m[1]) {
    let target = m[1];
    // github.com/user/repo/blob/branch/... -> raw.githubusercontent.com/user/repo/branch/...
    const blobM = target.match(/^github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/i);
    if (blobM) {
      target = `raw.githubusercontent.com/${blobM[1]}/${blobM[2]}/${blobM[3]}`;
    }
    add('https://' + target);
  }
  return out;
}

function isLikelyHtmlBuffer(buf) {
  const head = buf.toString('utf8', 0, Math.min(buf.length, 512)).replace(/^\uFEFF/, '').trimStart();
  return /^<(?:!doctype|html|head|body|!--)/i.test(head);
}

function fetchRawBuffer(urlStr, opts) {
  opts = opts || {};
  const maxRedirects = opts.maxRedirects === undefined ? 6 : opts.maxRedirects;
  const timeout = opts.timeout || 15000;
  const headers = Object.assign({
    'User-Agent': opts.ua || DEFAULT_UA,
    Accept: '*/*'
  }, opts.headers || {});

  return new Promise(function (resolve, reject) {
    let hops = 0;
    function go(u) {
      let parsed;
      try {
        parsed = new URL(u);
      } catch (e) {
        reject(Object.assign(new Error('非法 URL: ' + u), { code: 'BAD_URL' }));
        return;
      }
      const isHttps = parsed.protocol === 'https:';
      const mod = isHttps ? https : http;
      const req = mod.request({
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: headers,
        timeout: timeout,
        rejectUnauthorized: false
      }, function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          const buf = Buffer.concat(chunks);
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && loc && hops < maxRedirects) {
            hops += 1;
            let next = loc;
            try { next = new URL(loc, u).toString(); } catch (e) {}
            go(next);
            return;
          }
          if (status >= 400) {
            reject(Object.assign(new Error('拉取配置失败 HTTP ' + status + ': ' + u), { code: 'FETCH_ERROR', status: status }));
            return;
          }
          resolve({ status: status, url: u, buffer: buf, headers: res.headers });
        });
      });
      req.on('timeout', function () {
        req.destroy(Object.assign(new Error('拉取配置超时(' + timeout + 'ms): ' + u), { code: 'TIMEOUT' }));
      });
      req.on('error', function (err) {
        reject(Object.assign(new Error('拉取配置异常: ' + err.message), { code: 'FETCH_ERROR' }));
      });
      req.end();
    }
    go(urlStr);
  });
}

function stripJsonCommentsAndTrailingCommas(input) {
  let out = '';
  let i = 0;
  const n = input.length;
  let inStr = false;
  let esc = false;
  while (i < n) {
    const ch = input[i];
    if (inStr) {
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        // skip other raw control chars inside JSON string literals (e.g. 小盒子4K)
        i += 1;
        continue;
      }
      if (esc) {
        // 修复 TVBox 配置中常见的非法反斜杠转义（如正则 \. \d \s），避免严格 JSON.parse 报 Bad escaped character
        if (!'"\\/bfnrtu'.includes(ch)) {
          out += '\\';
        }
        out += ch;
        esc = false;
      } else if (ch === '\\') {
        out += ch;
        esc = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else {
        out += ch;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && input[i + 1] === '/') {
      while (i < n && input[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < n && input[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && input[i + 1] === '*') {
      i += 2;
      while (i < n && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  // 去掉字符串外的尾逗号 `, }` 或 `, ]`
  let cleaned = '';
  inStr = false;
  esc = false;
  for (let j = 0; j < out.length; j++) {
    const c = out[j];
    if (inStr) {
      cleaned += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      cleaned += c;
      continue;
    }
    if (c === ',') {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (out[k] === '}' || out[k] === ']') continue;
    }
    cleaned += c;
  }
  return cleaned;
}

function extractBalancedJson(input) {
  const s = String(input || '').trim();
  const start = s.search(/[\{\[]/);
  if (start < 0) return s;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return s.slice(start);
}

function tryDecryptTvboxAes(text) {
  const s = text.replace(/\s+/g, '');
  // TVBox hex CBC: 对齐 FongMi Decoder.cbc():
  // hex decoded to lowercase UTF-8 -> "$#" + key + "#$" ... 末尾 13 字符作 IV (padEnd 16 '0')
  const hexOnly = /^[0-9a-fA-F]+$/.test(s);
  if (!hexOnly || s.length < 32) return null;

  try {
    const rawHex = s.toLowerCase();
    const rawStr = Buffer.from(rawHex, 'hex').toString('utf8');
    if (rawHex.startsWith('2423')) {
      const endMarker = rawHex.indexOf('2324', 4);
      if (endMarker > 4) {
        const decLower = rawStr.toLowerCase();
        const keyAscii = decLower.slice(decLower.indexOf('$#') + 2, decLower.indexOf('#$'));
        const ivAscii = decLower.slice(decLower.length - 13);
        const cipherHex = rawHex.slice(endMarker + 4, rawHex.length - 26);
        if (cipherHex.length > 0) {
          const keyBuf = Buffer.from(keyAscii.padEnd(16, '0').slice(0, 16), 'utf8');
          const ivBuf = Buffer.from(ivAscii.padEnd(16, '0').slice(0, 16), 'utf8');
          const decipher = crypto.createDecipheriv('aes-128-cbc', keyBuf, ivBuf);
          let dec = decipher.update(cipherHex, 'hex', 'utf8');
          dec += decipher.final('utf8');
          const decClean = dec.replace(/^\uFEFF/, '').trim();
          // 许多加密配置解密后开头带有 // 注释（如南风线路），不能只判断 startsWith('{')
          if (
            decClean.startsWith('{') ||
            decClean.startsWith('[') ||
            (decClean.indexOf('{') >= 0 &&
              (decClean.indexOf('sites') >= 0 ||
                decClean.indexOf('urls') >= 0 ||
                decClean.indexOf('storeHouse') >= 0 ||
                decClean.indexOf('spider') >= 0))
          ) {
            return decClean;
          }
        }
      }
    }
    if (rawStr.indexOf('{') >= 0 && rawStr.indexOf('}') >= 0) return rawStr;
  } catch (e) { /* try other decoders */ }
  return null;
}

function extractBase64Stego(buf) {
  const idx = buf.lastIndexOf(Buffer.from('**'));
  if (idx < 0) return null;
  const tail = buf.slice(idx + 2).toString('ascii').replace(/[^A-Za-z0-9+/=]/g, '');
  if (tail.length < 16) return null;
  try {
    const decoded = Buffer.from(tail, 'base64').toString('utf8');
    if (decoded.indexOf('{') >= 0 && (decoded.indexOf('sites') >= 0 || decoded.indexOf('urls') >= 0 || decoded.indexOf('storeHouse') >= 0)) {
      return decoded;
    }
  } catch (e) {}
  return null;
}

function repairLenientTvboxJson(input) {
  let s = String(input || '');
  // 1) 修复缺少左引号的对象键，如 {副标题": "..." 或 ,副标题": "..."
  s = s.replace(/([\{,]\s*)([^\s"\{\}\[\],:]+)"(\s*:)/g, '$1"$2"$3');
  // 2) 修复数组/值中缺少左引号的字符串项，如 "战争片",日韩剧","欧美剧"
  s = s.replace(/([\[,:]\s*)([^\s"\{\}\[\],:\d\-][^"\r\n,\}\]]*)"(\s*[,\]\}])/g, '$1"$2"$3');
  return s;
}

function decodeTvboxConfig(bufOrText, sourceLabel) {
  const buf = Buffer.isBuffer(bufOrText) ? bufOrText : Buffer.from(String(bufOrText || ''), 'utf8');

  // 1) 检查图片/二进制隐写 `**` + base64
  let text = '';
  const stego = extractBase64Stego(buf);
  if (stego) {
    text = stego;
  } else {
    if (isLikelyHtmlBuffer(buf)) {
      throw Object.assign(
        new Error('仓库返回了网页而非 TVBox 配置（可能已失效或需登录）: ' + (sourceLabel || 'config')),
        { code: 'HTML_RESPONSE' }
      );
    }
    text = buf.toString('utf8');
  }

  // 2) 去 BOM
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  text = text.trim();

  // 3) 尝试直接或 AES 解密
  if (text.charAt(0) !== '{' && text.charAt(0) !== '[') {
    const dec = tryDecryptTvboxAes(text);
    if (dec) text = dec.trim();
    else {
      // 纯 Base64 文本兜底
      try {
        const b64 = Buffer.from(text, 'base64').toString('utf8').trim();
        if (b64.charAt(0) === '{' || b64.charAt(0) === '[') text = b64;
      } catch (e) {}
    }
  }

  // 4) 去 JSON5 注释、字符串控制字符与尾逗号，并裁剪根 JSON 之后的 HTML/广告尾部（如 拾光多仓）
  const cleaned = stripJsonCommentsAndTrailingCommas(text).trim();
  const balanced = extractBalancedJson(cleaned);
  try {
    return JSON.parse(balanced);
  } catch (e) {
    try {
      return JSON.parse(cleaned);
    } catch (e2) {
      try {
        return JSON.parse(repairLenientTvboxJson(balanced));
      } catch (e3) {
        try {
          return JSON.parse(repairLenientTvboxJson(cleaned));
        } catch (e4) {
          throw Object.assign(
            new Error('无法解析 TVBox 配置 (' + (sourceLabel || 'config') + '): ' + e.message),
            { code: 'INVALID_TVBOX_CONFIG' }
          );
        }
      }
    }
  }
}

function stripMd5Suffix(spec) {
  return String(spec || '').split(';md5;')[0].trim();
}

function resolveRef(ref, baseUrl, localBaseDir, packRootDir) {
  if (!ref || typeof ref !== 'string') return '';
  let raw = stripMd5Suffix(ref);
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw) || raw.startsWith('csp_') || raw.startsWith('file://')) return raw;

  const isClan = raw.startsWith('clan://');
  if (raw.startsWith('clan://localhost/')) {
    raw = './' + raw.slice('clan://localhost/'.length).replace(/^\/+/, '');
  } else if (isClan) {
    raw = './' + raw.replace(/^clan:\/\/[^/]+\//, '');
  }

  if (localBaseDir || packRootDir) {
    const cleanRel = raw.replace(/^\.\//, '');
    const candidates = [];
    if (localBaseDir) candidates.push(path.resolve(localBaseDir, cleanRel));
    if (packRootDir) candidates.push(path.resolve(packRootDir, cleanRel));
    // Walk up up to 3 ancestors from localBaseDir (for nested configs using clan://localhost/...)
    if (localBaseDir) {
      let cur = path.dirname(localBaseDir);
      for (let i = 0; i < 3 && cur && cur !== path.dirname(cur); i++) {
        if (packRootDir && !cur.startsWith(packRootDir)) break;
        candidates.push(path.resolve(cur, cleanRel));
        cur = path.dirname(cur);
      }
    }
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i] && fs.existsSync(candidates[i])) return candidates[i];
    }
    const fallback = (isClan && packRootDir)
      ? path.resolve(packRootDir, cleanRel)
      : path.resolve(localBaseDir || packRootDir, cleanRel);
    if (!baseUrl) return fallback;
  }
  if (baseUrl) {
    try {
      return new URL(raw, baseUrl).toString();
    } catch (e) {}
  }
  return raw;
}

function resolveExtValue(ext, baseUrl, localBaseDir, packRootDir) {
  if (ext === undefined || ext === null || ext === '') return '';
  if (typeof ext === 'object') {
    const cloned = Object.assign({}, ext);
    Object.keys(cloned).forEach(function (k) {
      if (typeof cloned[k] === 'string' && (cloned[k].startsWith('./') || cloned[k].startsWith('../') || cloned[k].startsWith('clan://'))) {
        cloned[k] = resolveRef(cloned[k], baseUrl, localBaseDir, packRootDir);
      }
    });
    return JSON.stringify(cloned);
  }
  const s = String(ext).trim();
  if (!s) return '';
  if (s.startsWith('{') && s.endsWith('}')) {
    try {
      return resolveExtValue(JSON.parse(s), baseUrl, localBaseDir, packRootDir);
    } catch (e) { return s; }
  }
  if (s.startsWith('./') || s.startsWith('../') || s.startsWith('clan://')) {
    return resolveRef(s, baseUrl, localBaseDir, packRootDir);
  }
  return s;
}

function inferSiteType(raw) {
  const numType = Number(raw.type);
  const api = String(raw.api || '').trim();
  const extStr = typeof raw.ext === 'string' ? raw.ext.trim() : '';

  if (numType === 0) return 'cms_xml';
  if (numType === 1) return 'cms';
  if (numType === 4) return 'tvbox_t4';

  // type === 3 或未明确指定
  if (api.startsWith('csp_')) return 'spider_jar';
  if (api.endsWith('.py') || /\.py(\?|$)/i.test(extStr)) return 'spider_py';
  if (api === 'drpy' || api.includes('drpy') || api.endsWith('.js') || /\.js(\?|$)/i.test(extStr)) return 'spider_js';
  if (/^https?:\/\//i.test(api) && !api.endsWith('.jar')) return 'cms';
  if (raw.jar) return 'spider_jar';
  return 'cms';
}

function parseTvboxConfig(json, opts) {
  opts = opts || {};
  const baseUrl = opts.baseUrl || '';
  const localBaseDir = opts.localBaseDir || '';
  const packRootDir = opts.packRootDir || '';
  const repoId = opts.repoId || '';

  // 1) storeHouse 仓库集合（顶层多仓）
  if (Array.isArray(json.storeHouse) && json.storeHouse.length) {
    const children = json.storeHouse
      .filter((x) => x && (x.sourceUrl || x.url))
      .map((x, idx) => ({
        name: String(x.sourceName || x.name || ('仓 ' + (idx + 1))).trim(),
        url: resolveRef(String(x.sourceUrl || x.url), baseUrl, localBaseDir, packRootDir)
      }));
    return { kind: 'warehouse', children: children, spider: '', sites: [], lives: [], parses: [] };
  }

  // 2) urls 多线路仓
  if (Array.isArray(json.urls) && json.urls.length && !Array.isArray(json.sites)) {
    const children = json.urls
      .filter((x) => x && x.url)
      .map((x, idx) => ({
        name: String(x.name || ('线路 ' + (idx + 1))).trim(),
        url: resolveRef(String(x.url), baseUrl, localBaseDir, packRootDir)
      }));
    return { kind: 'multi', children: children, spider: '', sites: [], lives: [], parses: [] };
  }

  // 3) 标准单仓
  const defaultSpider = json.spider ? resolveRef(String(json.spider), baseUrl, localBaseDir, packRootDir) : '';
  const rawSites = Array.isArray(json.sites) ? json.sites : [];
  const usedKeys = new Set();

  const sites = rawSites.map((raw, idx) => {
    if (!raw || !raw.api) return null;
    const type = inferSiteType(raw);
    const api = (raw.api.startsWith('./') || raw.api.startsWith('../') || raw.api.startsWith('clan://'))
      ? resolveRef(String(raw.api), baseUrl, localBaseDir, packRootDir)
      : String(raw.api).trim();
    let ext = resolveExtValue(raw.ext, baseUrl, localBaseDir, packRootDir);
    if ((type === 'spider_js' || type === 'spider_py') && !ext && /\.(m?js|py)(\?|$)/i.test(api)) {
      ext = api;
    }
    let jar = '';
    if (type === 'spider_jar') {
      jar = raw.jar ? resolveRef(String(raw.jar), baseUrl, localBaseDir, packRootDir) : defaultSpider;
    }

    // key 加 repoId 前缀防止不同仓相同 key 互相覆盖
    const baseSiteKey = safeKey(raw.key || raw.name || ('site_' + idx)) || ('site_' + idx);
    let fullKey = repoId ? (safeKey(repoId) + '__' + baseSiteKey) : baseSiteKey;
    let suffix = 2;
    while (usedKeys.has(fullKey)) {
      fullKey = (repoId ? (safeKey(repoId) + '__' + baseSiteKey) : baseSiteKey) + '_' + suffix;
      suffix += 1;
    }
    usedKeys.add(fullKey);

    const headers = (raw.header && typeof raw.header === 'object') ? raw.header
      : ((raw.headers && typeof raw.headers === 'object') ? raw.headers : {});

    return {
      key: fullKey,
      repo_id: repoId,
      name: String(raw.name || baseSiteKey).trim(),
      type: type,
      api: api,
      ext: ext,
      jar: jar,
      searchable: raw.searchable !== undefined ? Number(raw.searchable) : 1,
      quickSearch: raw.quickSearch !== undefined ? Number(raw.quickSearch) : 1,
      filterable: raw.filterable !== undefined ? Number(raw.filterable) : 1,
      enabled: 1,
      ua: String(raw.ua || (headers['User-Agent'] || '')),
      referer: String(raw.referer || (headers.Referer || '')),
      headers: headers,
      sort_order: idx
    };
  }).filter(Boolean);

  const lives = [];
  const isReachableLiveUrl = (u) => {
    const s = String(u || '').trim();
    if (!s || /^proxy:\/\//i.test(s) || /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(s)) return false;
    return true;
  };
  if (Array.isArray(json.lives)) {
    json.lives.forEach((l, idx) => {
      if (!l) return;
      if (l.url && isReachableLiveUrl(l.url)) {
        const resolvedLive = resolveRef(String(l.url), baseUrl, localBaseDir, packRootDir);
        if (isReachableLiveUrl(resolvedLive)) {
          lives.push({
            name: String(l.name || ('直播 ' + (idx + 1))),
            url: resolvedLive,
            epg: String(l.epg || ''),
            ua: String(l.ua || '')
          });
        }
      } else if (Array.isArray(l.channels)) {
        l.channels.forEach((ch, cidx) => {
          if (!ch) return;
          const u = ch.url || (Array.isArray(ch.urls) && ch.urls[0]) || '';
          const cleanU = String(u).split('&&&')[0].trim();
          if (!isReachableLiveUrl(cleanU)) return;
          const resolvedLive = resolveRef(cleanU, baseUrl, localBaseDir, packRootDir);
          if (isReachableLiveUrl(resolvedLive)) {
            lives.push({
              name: String(ch.name || l.group || ('直播 ' + (cidx + 1))),
              url: resolvedLive,
              epg: String(ch.epg || l.epg || ''),
              ua: String(ch.ua || l.ua || '')
            });
          }
        });
      }
    });
  }

  return {
    kind: 'single',
    children: [],
    spider: defaultSpider,
    sites: sites,
    lives: lives,
    parses: Array.isArray(json.parses) ? json.parses : []
  };
}

function detectLivePlaylistText(bufOrText) {
  const txt = Buffer.isBuffer(bufOrText) ? bufOrText.toString('utf8', 0, Math.min(bufOrText.length, 65536)) : String(bufOrText || '');
  const trimmed = txt.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('//') || trimmed.startsWith('/*')) {
    return false;
  }
  if (/"sites"\s*:|"urls"\s*:|"storeHouse"\s*:/.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith('#EXTM3U')) return true;
  if (trimmed.includes('#genre#') && /^[^,\n]+,https?:\/\//m.test(trimmed)) return true;
  return false;
}

async function fetchAndParseSingleUrl(urlStr, opts) {
  let res;
  try {
    res = await fetchRawBuffer(urlStr, opts);
  } catch (err) {
    // 部分主机（如 cnb.cool / Cloudflare）拦截 okhttp/3.15，403 时用浏览器 UA 重试一次
    if (err && err.status === 403 && !opts.ua) {
      res = await fetchRawBuffer(urlStr, Object.assign({}, opts, { ua: BROWSER_UA }));
    } else {
      throw err;
    }
  }
  const rawText = res.buffer.toString('utf8');
  if (detectLivePlaylistText(rawText)) {
    const finalUrl = res.url || urlStr;
    return {
      kind: 'live',
      children: [],
      spider: '',
      sites: [],
      lives: [{ name: '', url: finalUrl, epg: '', ua: '' }],
      parses: [],
      finalUrl: finalUrl,
      rawJson: null
    };
  }
  const json = decodeTvboxConfig(res.buffer, urlStr);
  const parsed = parseTvboxConfig(json, {
    baseUrl: res.url || urlStr,
    localBaseDir: opts.localBaseDir || '',
    packRootDir: opts.packRootDir || '',
    repoId: opts.repoId || ''
  });
  return Object.assign(parsed, { finalUrl: res.url || urlStr, rawJson: json });
}

async function fetchAndParseTvbox(urlStr, opts) {
  opts = opts || {};
  const candidates = buildCandidateUrls(urlStr);
  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    try {
      return await fetchAndParseSingleUrl(candidates[i], opts);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

module.exports = {
  buildCandidateUrls,
  fetchRawBuffer,
  decodeTvboxConfig,
  parseTvboxConfig,
  fetchAndParseTvbox,
  detectLivePlaylistText,
  resolveRef,
  resolveExtValue,
  stripJsonCommentsAndTrailingCommas,
  inferSiteType
};
