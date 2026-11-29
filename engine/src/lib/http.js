'use strict';
// 统一 HTTP 客户端（零第三方依赖，基于 Node 22 内置 fetch/undici）
// 契约 §7：所有对外请求带 15s 超时 + 2 次重试 + 浏览器 UA

const zlib = require('node:zlib');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT = 15000;
const RETRIES = 2;
const RETRY_BASE_DELAY = 500;

function headersToObject(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === 'function') {
    h.forEach(function (v, k) { out[String(k).toLowerCase()] = v; });
    return out;
  }
  Object.keys(h).forEach(function (k) { out[String(k).toLowerCase()] = h[k]; });
  return out;
}

function headerGet(headers, name) {
  if (!headers) return '';
  const k = String(name).toLowerCase();
  if (typeof headers.get === 'function') return headers.get(name) || '';
  return headers[k] || '';
}

function decodeWithCharset(buf, contentType) {
  let cs = 'utf-8';
  const m = /charset\s*=\s*"?([\w:.-]+)"?/i.exec(contentType || '');
  if (m) cs = String(m[1]).toLowerCase();
  if (cs === 'gb2312' || cs === 'gb18030') cs = 'gbk';
  let text;
  try {
    text = new TextDecoder(cs).decode(buf);
  } catch (e) {
    text = new TextDecoder('utf-8').decode(buf);
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// undici 已自动解压 gzip/br，这里只兜底「未被解压」的情况（按魔数判断）
function maybeInflate(buf, encoding) {
  if (!buf || buf.length < 2) return buf;
  const enc = String(encoding || '').toLowerCase();
  try {
    if ((enc === 'gzip' || buf[0] === 0x1f && buf[1] === 0x8b) && buf[0] === 0x1f && buf[1] === 0x8b) {
      return zlib.gunzipSync(buf);
    }
    if (enc === 'deflate') return zlib.inflateSync(buf);
  } catch (e) {
    return buf;
  }
  return buf;
}

function makeResponse(res, buf) {
  const headers = headersToObject(res.headers);
  const body = maybeInflate(buf, headers['content-encoding']);
  const text = function () {
    return decodeWithCharset(body, headers['content-type']);
  };
  return {
    status: res.status,
    ok: res.status >= 200 && res.status < 300,
    url: res.url,
    headers: headers,
    header: function (n) { return headerGet(headers, n); },
    buffer: function () { return body; },
    text: function () { return text(); },
    json: function () {
      const t = text();
      try {
        return JSON.parse(t);
      } catch (e) {
        const err = new Error('JSON_PARSE_ERROR: ' + t.slice(0, 120));
        err.code = 'JSON_PARSE_ERROR';
        throw err;
      }
    }
  };
}

function buildInit(url, opt) {
  const method = String(opt.method || 'GET').toUpperCase();
  const headers = Object.assign(
    {
      'User-Agent': opt.ua || UA,
      Accept: '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    },
    opt.headers || {}
  );
  const init = {
    method: method,
    headers: headers,
    redirect: opt.redirect === undefined ? 'follow' : opt.redirect
  };
  if (opt.signal) init.signal = opt.signal;
  if (opt.body !== undefined && opt.body !== null && method !== 'GET' && method !== 'HEAD') {
    init.body = opt.body;
  }
  return init;
}

async function once(url, opt) {
  const timeout = opt.timeout || DEFAULT_TIMEOUT;
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(new Error('ETIMEDOUT_' + timeout + 'ms')); }, timeout);
  const init = buildInit(url, opt);
  init.signal = controller.signal;
  try {
    const res = await fetch(url, init);
    const buf = Buffer.from(await res.arrayBuffer());
    return makeResponse(res, buf);
  } finally {
    clearTimeout(timer);
  }
}

function shouldRetry(err, res, method) {
  if (res) {
    if (res.status >= 500 && (method === 'GET' || method === 'HEAD')) return true;
    return false;
  }
  return true; // 网络层异常（超时/DNS/RST）都重试
}

// fetch(url, opt) -> {status, ok, url, headers, header(), text(), json(), buffer()}
async function fetchx(url, opt) {
  opt = opt || {};
  const method = String(opt.method || 'GET').toUpperCase();
  const retries = opt.retries === undefined ? RETRIES : opt.retries;
  let attempt = 0;
  let lastErr = null;
  let lastRes = null;
  while (attempt <= retries) {
    try {
      const res = await once(url, opt);
      lastRes = res;
      if (!shouldRetry(null, res, method) || attempt === retries) return res;
      lastErr = new Error('HTTP_' + res.status + ' ' + url);
    } catch (e) {
      lastErr = e;
      if (attempt === retries) throw e;
    }
    attempt += 1;
    await new Promise(function (r) { setTimeout(r, RETRY_BASE_DELAY * attempt); });
  }
  if (lastRes) return lastRes;
  throw lastErr || new Error('FETCH_FAILED ' + url);
}

// 流式请求：给 /api/proxy 用，返回 undici Response（含 body ReadableStream）
async function stream(url, opt) {
  opt = opt || {};
  const timeout = opt.timeout || DEFAULT_TIMEOUT;
  const init = buildInit(url, opt);
  if (!opt.signal) {
    const controller = new AbortController();
    init.signal = controller.signal;
    setTimeout(function () { try { controller.abort(); } catch (e) {} }, timeout * 4);
  }
  return fetch(url, init);
}

function buildUrl(base, params) {
  const u = new URL(base);
  Object.keys(params || {}).forEach(function (k) {
    const v = params[k];
    if (v === undefined || v === null || v === '') return;
    u.searchParams.set(k, String(v));
  });
  return u.toString();
}

function joinUrl(base, rel) {
  try {
    return new URL(rel, base).toString();
  } catch (e) {
    return rel;
  }
}

module.exports = {
  UA,
  DEFAULT_TIMEOUT,
  RETRIES,
  fetch: fetchx,
  request: fetchx,
  stream,
  buildUrl,
  joinUrl,
  headersToObject,
  decodeWithCharset
};
