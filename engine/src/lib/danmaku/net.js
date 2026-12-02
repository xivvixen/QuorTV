'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 10000;

class CookieClient {
  constructor() {
    this.jar = new Map(); // host -> Map(name -> value)
  }

  _hostKey(urlStr) {
    try {
      return new URL(urlStr).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  _saveSetCookies(urlStr, headers) {
    const host = this._hostKey(urlStr);
    if (!host || !headers) return;
    let rawList = [];
    if (typeof headers.getSetCookie === 'function') {
      rawList = headers.getSetCookie();
    } else if (headers.get && headers.get('set-cookie')) {
      rawList = [headers.get('set-cookie')];
    }
    if (!rawList.length) return;
    if (!this.jar.has(host)) this.jar.set(host, new Map());
    const map = this.jar.get(host);
    for (const raw of rawList) {
      const first = String(raw || '').split(';')[0];
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (name) map.set(name, value);
    }
  }

  _cookieHeader(urlStr) {
    const host = this._hostKey(urlStr);
    if (!host) return '';
    const pairs = [];
    for (const [h, map] of this.jar.entries()) {
      if (host === h || host.endsWith('.' + h) || h.endsWith('.' + host)) {
        for (const [k, v] of map.entries()) {
          pairs.push(k + '=' + v);
        }
      }
    }
    return pairs.join('; ');
  }

  getCookie(urlStr, name) {
    const host = this._hostKey(urlStr);
    if (!host) return '';
    for (const [h, map] of this.jar.entries()) {
      if (host === h || host.endsWith('.' + h) || h.endsWith('.' + host)) {
        if (map.has(name)) return map.get(name) || '';
      }
    }
    return '';
  }

  async requestBuffer(method, urlStr, body, headers, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || DEFAULT_TIMEOUT_MS);
    try {
      const h = Object.assign({ 'User-Agent': DEFAULT_UA }, headers || {});
      const cookieStr = this._cookieHeader(urlStr);
      if (cookieStr && !h.Cookie && !h.cookie) h.Cookie = cookieStr;
      const init = { method, headers: h, signal: ctrl.signal };
      if (method === 'POST') init.body = body == null ? '' : body;
      const res = await fetch(urlStr, init);
      this._saveSetCookies(urlStr, res.headers);
      const ab = await res.arrayBuffer();
      return Buffer.from(ab);
    } catch {
      return Buffer.alloc(0);
    } finally {
      clearTimeout(timer);
    }
  }

  async getText(urlStr, headers, timeoutMs) {
    const buf = await this.requestBuffer('GET', urlStr, null, headers, timeoutMs);
    return buf.length ? buf.toString('utf8') : '';
  }

  async getBytes(urlStr, headers, timeoutMs) {
    return this.requestBuffer('GET', urlStr, null, headers, timeoutMs);
  }

  async postText(urlStr, body, headers, timeoutMs) {
    const buf = await this.requestBuffer('POST', urlStr, body, headers, timeoutMs);
    return buf.length ? buf.toString('utf8') : '';
  }

  async getJson(urlStr, headers, timeoutMs) {
    const text = await this.getText(urlStr, headers, timeoutMs);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async postJson(urlStr, body, headers, timeoutMs) {
    const text = await this.postText(urlStr, body, headers, timeoutMs);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
}

function md5(s) {
  return crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
}

function inflateZlib(buf) {
  try {
    return zlib.inflateSync(buf).toString('utf8');
  } catch {
    try {
      return zlib.inflateRawSync(buf).toString('utf8');
    } catch {
      return '';
    }
  }
}

module.exports = { CookieClient, md5, inflateZlib, DEFAULT_UA };
