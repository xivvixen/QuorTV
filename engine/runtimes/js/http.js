'use strict';
// engines/js/http.js —— 主线程 HTTP 抓取（零依赖，node:http/https）
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { UA_PC } = require('./util');

const agentOpts = { keepAlive: false, maxSockets: 32, timeout: 20000 };
const httpAgent = new http.Agent(agentOpts);
const httpsAgent = new https.Agent(Object.assign({}, agentOpts, {
  rejectUnauthorized: false,
  minVersion: 'TLSv1',
  ciphers: 'DEFAULT:@SECLEVEL=0',
  secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT
}));

function fetchRaw(url, opt) {
  opt = opt || {};
  const method = String(opt.method || 'GET').toUpperCase();
  const timeout = Math.max(1000, Number(opt.timeout) || 15000);
  const maxRedirect = opt.redirect === false ? 0 : (Number(opt.maxRedirect) || 5);
  const headers = Object.assign({
    'User-Agent': opt.ua || UA_PC,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip, deflate'
  }, opt.headers || {});

  let body = opt.body != null ? opt.body : (opt.data || null);
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
    body = Object.keys(body).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(body[k])).join('&');
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  if (body != null && !Buffer.isBuffer(body)) body = Buffer.from(String(body), 'utf8');
  if (body) headers['Content-Length'] = String(body.length);

  return new Promise((resolve, reject) => {
    let attempt = 0;
    const go = (u, redirects) => {
      let parsed;
      try { parsed = new URL(u); } catch (e) { return reject(new Error('bad url: ' + u)); }
      const mod = parsed.protocol === 'https:' ? https : http;
      const req = mod.request({
        protocol: parsed.protocol, hostname: parsed.hostname, port: parsed.port || undefined,
        path: parsed.pathname + parsed.search, method, headers,
        agent: parsed.protocol === 'https:' ? httpsAgent : httpAgent,
        rejectUnauthorized: false
      }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          return go(new URL(res.headers.location, u).toString(), redirects - 1);
        }
        const chunks = [];
        let enc = String(res.headers['content-encoding'] || '').toLowerCase();
        let stream = res;
        if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        stream.on('data', c => chunks.push(c));
        stream.on('error', (e) => tryRetry(e));
        stream.on('end', () => {
          resolve({ status, headers: res.headers, url: u, buffer: Buffer.concat(chunks) });
        });
      });
      req.setTimeout(timeout, () => { req.destroy(new Error('timeout after ' + timeout + 'ms')); });
      req.on('error', (e) => tryRetry(e));
      if (body) req.write(body);
      req.end();
    };
    const tryRetry = (err) => {
      attempt++;
      if (attempt <= (opt.retry == null ? 1 : Number(opt.retry))) {
        return setTimeout(() => go(url, maxRedirect), 200 * attempt);
      }
      reject(err);
    };
    go(url, maxRedirect);
  });
}

async function fetchText(url, opt) {
  const r = await fetchRaw(url, opt);
  let text = r.buffer.toString('utf8');
  const ct = String(r.headers['content-type'] || '');
  let charset = (ct.match(/charset=([-\w]+)/i) || [])[1];
  if (!charset) {
    const m = text.slice(0, 2048).match(/<meta[^>]+charset=["']?([-\w]+)/i);
    if (m) charset = m[1];
  }
  if (charset && /gb/i.test(charset) && typeof TextDecoder !== 'undefined') {
    try { text = new TextDecoder('gbk').decode(r.buffer); } catch (e) { /* keep utf8 */ }
  }
  return { status: r.status, headers: r.headers, url: r.url, text, buffer: r.buffer };
}

module.exports = { fetchRaw, fetchText };
