'use strict';
// engines/js/util.js —— 沙箱注入用的纯函数工具（零依赖）
const crypto = require('node:crypto');

const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const UA_TV = 'okhttp/3.15';

function uaOf(v) {
  if (!v) return UA_PC;
  var s = String(v).trim();
  if (!s) return UA_PC;
  if (/^mobile_ua$/i.test(s)) return UA_MOBILE;
  if (/^pc_ua$/i.test(s)) return UA_PC;
  if (/^tv_ua$/i.test(s)) return UA_TV;
  return s;
}

function joinUrl(base, url) {
  if (!url) return '';
  url = String(url).trim();
  if (/^(https?:|data:|blob:|rtmp:|magnet:|ed2k:)/i.test(url)) return url;
  if (url.indexOf('//') === 0) return 'https:' + url;
  if (!base) return url;
  base = String(base).trim();
  var m = /^(https?:\/\/[^\/]+)(.*)$/i.exec(base);
  if (!m) return url;
  var origin = m[1], path = m[2] || '/';
  if (url.charAt(0) === '/') return origin + url;
  if (url.charAt(0) === '?') return origin + path.split('?')[0] + url;
  if (url.charAt(0) === '#') return base + url;
  var dir = path.replace(/[^\/]*$/, '');
  if (dir.charAt(0) !== '/') dir = '/' + dir;
  var parts = (dir + url).split('/');
  var stack = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (p === '..') stack.pop();
    else if (p !== '.' && p !== '') stack.push(p);
  }
  return origin + '/' + stack.join('/');
}

function b64encode(s) { return Buffer.from(String(s), 'utf8').toString('base64'); }
function b64decode(s) { return Buffer.from(String(s), 'base64').toString('utf8'); }
function md5(s) { return crypto.createHash('md5').update(String(s), 'utf8').digest('hex'); }
function sha1(s) { return crypto.createHash('sha1').update(String(s), 'utf8').digest('hex'); }
function sha256(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'); }
function hmacSha1(key, s) { return crypto.createHmac('sha1', String(key)).update(String(s)).digest('hex'); }

// AES/ECB 或 CBC（PKCS7），用于常见站点的加密接口
function aesEncrypt(text, key, iv, mode) {
  var algo = (String(mode || 'cbc').toLowerCase() === 'ecb') ? 'aes-128-ecb' : 'aes-128-cbc';
  var k = Buffer.from(String(key), 'utf8');
  if (k.length !== 16 && k.length !== 24 && k.length !== 32) k = Buffer.from(md5(key).slice(0, 16), 'utf8');
  if (algo === 'aes-128-ecb') algo = 'aes-' + (k.length * 8) + '-ecb';
  else algo = 'aes-' + (k.length * 8) + '-cbc';
  var c = crypto.createCipheriv(algo, k, algo.indexOf('ecb') > 0 ? null : Buffer.from(String(iv || key).padEnd(16, '0').slice(0, 16), 'utf8'));
  return Buffer.concat([c.update(String(text), 'utf8'), c.final()]).toString('base64');
}

function aesDecrypt(text, key, iv, mode) {
  var k = Buffer.from(String(key), 'utf8');
  if (k.length !== 16 && k.length !== 24 && k.length !== 32) k = Buffer.from(md5(key).slice(0, 16), 'utf8');
  var algo = (String(mode || 'cbc').toLowerCase() === 'ecb') ? ('aes-' + (k.length * 8) + '-ecb') : ('aes-' + (k.length * 8) + '-cbc');
  var d = crypto.createDecipheriv(algo, k, algo.indexOf('ecb') > 0 ? null : Buffer.from(String(iv || key).padEnd(16, '0').slice(0, 16), 'utf8'));
  return Buffer.concat([d.update(Buffer.from(String(text), 'base64')), d.final()]).toString('utf8');
}

function urlencode(s) { return encodeURIComponent(String(s)); }
function urldecode(s) { try { return decodeURIComponent(String(s)); } catch (e) { return String(s); } }

function parseQuery(url) {
  var out = {};
  var i = String(url || '').indexOf('?');
  if (i < 0) return out;
  String(url).slice(i + 1).split('#')[0].split('&').forEach(function (kv) {
    if (!kv) return;
    var p = kv.split('=');
    out[urldecode(p[0])] = urldecode(p.slice(1).join('=') || '');
  });
  return out;
}

function absoluteUrl(url, base) { return joinUrl(base, url); }

// HTML 内嵌 JSON / unicode 转义还原
function unescapeUnicode(s) {
  return String(s == null ? '' : s).replace(/\\u([0-9a-fA-F]{4})/g, function (m, h) {
    return String.fromCharCode(parseInt(h, 16));
  });
}

function imgSafe(url) {
  url = String(url || '').trim();
  if (!url) return '';
  if (url.indexOf('//') === 0) return 'https:' + url;
  return url;
}

module.exports = { UA_PC, UA_MOBILE, UA_TV, uaOf, joinUrl, b64encode, b64decode, md5, sha1, sha256, hmacSha1,
  aesEncrypt, aesDecrypt, urlencode, urldecode, parseQuery, absoluteUrl, unescapeUnicode, imgSafe };
