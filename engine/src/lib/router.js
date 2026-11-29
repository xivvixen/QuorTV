'use strict';
// 极简路由表 + 统一信封（契约 §4）

const http = require('node:http');

function makeError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

class Router {
  constructor() {
    this.routes = [];
  }
  add(method, pattern, handler) {
    this.routes.push({ method: method.toUpperCase(), pattern: pattern, handler: handler });
    return this;
  }
  get(p, h) { return this.add('GET', p, h); }
  post(p, h) { return this.add('POST', p, h); }
  patch(p, h) { return this.add('PATCH', p, h); }
  delete(p, h) { return this.add('DELETE', p, h); }
  head(p, h) { return this.add('HEAD', p, h); }
  // 支持三种写法：精确 '/api/x'、参数 '/api/tvbox/:key'、通配 '/web/*'
  match(method, pathname) {
    const m = method.toUpperCase();
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      if (r.method !== m) continue;
      const pat = r.pattern;
      if (pat === pathname) return { route: r, params: {} };
      if (pat.indexOf(':') >= 0) {
        const pp = pat.split('/');
        const sp = pathname.split('/');
        if (pp.length !== sp.length) continue;
        const params = {};
        let okp = true;
        for (let k = 0; k < pp.length; k++) {
          if (pp[k].charAt(0) === ':') params[pp[k].slice(1)] = decodeURIComponent(sp[k]);
          else if (pp[k] !== sp[k]) { okp = false; break; }
        }
        if (okp) return { route: r, params: params };
        continue;
      }
      if (pat.endsWith('/*')) {
        const prefix = pat.slice(0, -1); // 保留结尾 '/'
        if (pathname === pat.slice(0, -2) || pathname.startsWith(prefix)) {
          return { route: r, params: { wildcard: pathname.slice(prefix.length) } };
        }
      }
    }
    return null;
  }
  // HEAD 没有专门注册时复用 GET handler（HTTP 语义要求）
  matchOrHead(method, pathname) {
    const hit = this.match(method, pathname);
    if (hit) return hit;
    if (method.toUpperCase() === 'HEAD') return this.match('GET', pathname);
    return null;
  }
  list() { return this.routes.map((r) => r.method + ' ' + r.pattern); }
}

function envelope(ok, data, error, ms) {
  return {
    ok: !!ok,
    data: ok ? (data === undefined ? {} : data) : null,
    error: { code: (error && error.code) || '', message: (error && error.message) || '' },
    ms: ms === undefined ? 0 : ms
  };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS,HEAD',
  'Access-Control-Allow-Headers': 'Content-Type,Range,Authorization,X-Filename,X-Repo-Name',
  'Access-Control-Expose-Headers': 'Content-Length,Content-Range,Accept-Ranges',
  'Access-Control-Max-Age': '86400'
};

function sendJson(res, status, obj, extra) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  }, CORS, extra || {}));
  res.end(body);
}

function sendText(res, status, text, contentType, extra) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': contentType || 'text/plain; charset=utf-8',
    'Content-Length': body.length
  }, CORS, extra || {}));
  res.end(body);
}

// 包一层：统一计时 + 信封 + 错误码
function wrap(handler) {
  return async function (req, res, ctx) {
    const t0 = Date.now();
    if (req.method === 'HEAD') {
      // HEAD 只回头部
    }
    try {
      const out = await handler(req, res, ctx);
      if (res.headersSent) return; // handler 自己已写（SSE / proxy / 静态）
      const ms = Date.now() - t0;
      const payload = out && out.__raw !== undefined ? out.__raw : out;
      sendJson(res, (out && out.__status) || 200, envelope(true, payload, null, ms));
    } catch (e) {
      const ms = Date.now() - t0;
      if (res.headersSent) {
        try { res.end(); } catch (e2) {}
        return;
      }
      const code = e.code || 'INTERNAL';
      const status = e.status || (code === 'BAD_REQUEST' ? 400 : code === 'NOT_FOUND' ? 404
        : code === 'CONFLICT' ? 409 : code === 'SITE_DISABLED' ? 409
        : code === 'ENGINE_UNAVAILABLE' ? 503 : code === 'UPSTREAM_ERROR' ? 502 : 500);
      if (process.env.WEBTV_VERBOSE) console.error('[ERR]', req.method, req.url, code, e.message);
      sendJson(res, status, envelope(false, null, { code: code, message: e.message }, ms));
    }
  };
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  String(raw).split(';').forEach(function (p) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function readBody(req, limit) {
  limit = limit || 2 * 1024 * 1024;
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大 (>' + limit + ' bytes)'), { code: 'PAYLOAD_TOO_LARGE', status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      const raw = Buffer.concat(chunks);
      if (!raw.length) return resolve({ raw: Buffer.alloc(0), text: '', json: null });
      const text = raw.toString('utf8');
      let json = null;
      const ct = String(req.headers['content-type'] || '');
      if (/json/i.test(ct) || text.trim().startsWith('{') || text.trim().startsWith('[')) {
        try { json = JSON.parse(text); } catch (e) { json = null; }
      }
      resolve({ raw: raw, text: text, json: json });
    });
    req.on('error', reject);
  });
}

module.exports = { Router, wrap, envelope, sendJson, sendText, CORS, readBody, parseCookies, makeError };
