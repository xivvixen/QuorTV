'use strict';
// engines/js/host.js —— JS 爬虫宿主（主线程侧）：每 site 一个 worker 线程 + 15s 超时 + 编译缓存
//
// 设计要点（均已实测，见 docs/ENGINES.md）：
//   - worker.js 在自己的线程里先 require，然后 delete process/Buffer/require/module/global 自毁全局，
//     因此即使脚本拿到宿主函数也无法通过 .constructor 摸到宿主 process。
//   - 沙箱内 req() 是同步语义（drpy 脚本就是同步写的）：worker 用 postMessage + Atomics.wait 阻塞，
//     宿主线程在这里做真实 HTTP，回包后唤醒。阻塞中的 worker 可被 terminate() 在数毫秒内杀死。
//   - 脚本源码按 ext+api 做编译/加载缓存：同一 ext 只下载一次，worker 复用。
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const zlib = require('node:zlib');
const { Worker, MessageChannel } = require('node:worker_threads');
const httpc = require('./http.js');

const WORKER_FILE = path.join(__dirname, 'worker.js');
const ACTION_TIMEOUT = Number(process.env.WEBTV_JS_TIMEOUT || 15000);
const MAX_WORKERS = Number(process.env.WEBTV_JS_MAX_WORKERS || 24);
const CACHE_DIR = process.env.WEBTV_JS_CACHE || path.join(os.tmpdir(), 'quortv-js-cache');

function log() {
  const args = Array.prototype.slice.call(arguments);
  try { process.stderr.write('[js-host] ' + args.map(function (a) { return typeof a === 'object' ? JSON.stringify(a) : String(a); }).join(' ') + '\n'); } catch (e) {}
}

function ensureDir(d) { try { fs.mkdirSync(d, { recursive: true }); } catch (e) {} }
ensureDir(CACHE_DIR);

function isURL(s) { return /^https?:\/\//i.test(String(s || '')); }

function safeName(s) {
  return String(s || 'site').replace(/[^\w.-]+/g, '_').slice(0, 80);
}

const GHPROXY_JS_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?(?:ghproxy\.[a-z]+|gh-proxy\.[a-z]+|github\.moeyy\.xyz|gh\.jasonzeng\.dev|ghp\.ci|ghfast\.top|gh\.ddlc\.top|ghproxy\.net)\/(?:https?:\/\/)?((?:raw\.githubusercontent\.com|github\.com)\/.+)$/i;

function decodeScriptSource(raw) {
  const s = String(raw == null ? '' : raw);
  const trimmed = s.replace(/^\uFEFF/, '').trim();
  if (trimmed.startsWith('H4sI') && trimmed.length > 24 && /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) {
    try {
      const gunzipped = zlib.gunzipSync(Buffer.from(trimmed.replace(/\s+/g, ''), 'base64')).toString('utf8');
      if (gunzipped && gunzipped.trim()) return gunzipped;
    } catch (e) {}
  }
  // 纯 Base64 编码的 drpy JS 脚本（如本地整合包里的 qmdm.js / jzyy.js 等）
  if (trimmed.length > 24 && /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed) && !/[{};]/.test(trimmed)) {
    try {
      const b64 = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (b64 && /(?:var\s+rule|muban\.|function\s+|export\s+default|http:\/\/|https:\/\/)/.test(b64)) {
        return b64;
      }
    } catch (e) {}
  }
  return s;
}

// ---------- 脚本获取（带磁盘缓存） ----------
const SCRIPT_INDEX = new Map(); // siteKey -> {file, mtime}

async function resolveScript(site, opts) {
  let ext = String(site.ext || site.script || '').trim();
  const apiRef = String(site.api || '').trim();
  if (!ext || (!/\.m?js(\?|$)/i.test(ext) && /\.m?js(\?|$)/i.test(apiRef))) {
    if (/\.m?js(\?|$)/i.test(apiRef)) ext = apiRef;
  }
  const key = safeName(site.key || 'site');
  if (!ext) throw Object.assign(new Error('SITE_EXT_EMPTY: site.ext/api 为空，无法定位 js 脚本'), { code: 'BAD_REQUEST' });

  // 本地路径 / file://
  if (!isURL(ext)) {
    let p = ext;
    if (p.indexOf('file://') === 0) p = p.slice(7);
    if (!path.isAbsolute(p)) p = path.resolve(String(opts && opts.root || process.cwd()), p);
    if (!fs.existsSync(p)) throw Object.assign(new Error('SCRIPT_NOT_FOUND: ' + p), { code: 'ENGINE_ERROR' });
    return { file: p, source: decodeScriptSource(fs.readFileSync(p, 'utf8')), from: 'local' };
  }

  // URL：先看缓存（按 ext 的哈希）
  const hash = require('node:crypto').createHash('sha1').update(ext).digest('hex').slice(0, 12);
  const file = path.join(CACHE_DIR, key + '-' + hash + '.js');
  if (fs.existsSync(file)) {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < 6 * 3600 * 1000) {
      return { file: file, source: decodeScriptSource(fs.readFileSync(file, 'utf8')), from: 'cache' };
    }
  }
  let res = null;
  let fetchErr = null;
  const candidates = [ext];
  const gm = ext.match(GHPROXY_JS_RE);
  if (gm && gm[1]) candidates.push('https://' + gm[1]);
  for (let i = 0; i < candidates.length; i++) {
    try {
      const r = await httpc.fetchText(candidates[i], { timeout: 15000, ua: site.ua || '' });
      if (r && r.status >= 400) {
        fetchErr = Object.assign(new Error('SCRIPT_FETCH_HTTP_' + r.status + ': ' + candidates[i]), { code: 'ENGINE_ERROR' });
        continue;
      }
      if (r && r.text && !/^\s*<(?:!doctype|html)/i.test(r.text.slice(0, 200))) {
        res = r;
        break;
      }
    } catch (e) {
      fetchErr = e;
    }
  }
  if (!res || !res.text) throw fetchErr || Object.assign(new Error('SCRIPT_FETCH_EMPTY: ' + ext), { code: 'ENGINE_ERROR' });
  const decoded = decodeScriptSource(res.text);
  fs.writeFileSync(file, decoded, 'utf8');
  return { file: file, source: decoded, from: 'net' };
}

// ---------- 单个 worker 会话 ----------
class Session {
  constructor(site, script, opts) {
    this.site = site;
    this.script = script;
    this.opts = opts || {};
    this.seq = 0;
    this.pending = new Map();   // rid -> {resolve, reject, timer}
    this.logs = [];
    this.dead = false;
    this.util = require('util');
    this._spawn();
  }

  _spawn() {
    // 双端口（见 worker.js 顶部注释）：ctrl 走事件，rpc 只做同步轮询，绝不能挂 'message' 监听
    const { port1, port2 } = new MessageChannel();
    const rpcCh = new MessageChannel();
    const sab = new SharedArrayBuffer(4);
    this.sab = sab;
    this.sabView = new Int32Array(sab);
    this.port = port1;
    this.rpcPort = rpcCh.port1;
    this.worker = new Worker(WORKER_FILE, {
      workerData: {
        port: port2,
        rpcPort: rpcCh.port2,
        sab: sab,
        scriptSource: this.script.source,
        scriptPath: this.script.file,
        site: this.site,
        ext: this.script.file
      },
      transferList: [port2, rpcCh.port2],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256 }
    });
    this.worker.stdout.on('data', (b) => log('worker-out ' + String(b).trim()));
    this.worker.stderr.on('data', (b) => log('worker-err ' + String(b).trim()));

    // 关键：worker 通过 MessagePort（port2）通信，宿主必须监听 port1，而不是 worker.on('message')
    this.port.on('message', (m) => {
      if (!m) return;
      if (m.type === 'log') { const line = String(m.text || ''); this.logs.push(line); if (this.logs.length > 200) this.logs.shift(); log('script ' + line.slice(0, 500)); return; }
      if (m.type === 'ready') { this.ready = true; return; }
      if (m.type === 'fatal') { log('worker fatal: ' + m.error); this._failAll('ENGINE_ERROR', '脚本加载失败: ' + String(m.error || '').split('\n')[0]); return; }
      if (m.type === 'result') {
        const p = this.pending.get(m.rid);
        if (!p) return;
        this.pending.delete(m.rid);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m.data);
        else p.reject(Object.assign(new Error(String((m.error && m.error.message) || 'engine error')), { code: (m.error && m.error.code) || 'ENGINE_ERROR', stack: (m.error && m.error.stack) || '' }));
      }
    });

    // RPC 通道：宿主侧用事件监听（worker 侧绝不监听，只用 receiveMessageOnPort 轮询）
    this.rpcPort.on('message', (m) => { if (m && m.type === 'rpc') this._handleRPC(m); });
    this.rpcPort.start();

    this.port.start();

    this.worker.on('error', (e) => { log('worker error: ' + (e && e.message)); this._failAll('ENGINE_DOWN', 'worker 崩溃: ' + String(e && e.message || e)); this.dead = true; });
    this.worker.on('exit', (code) => { this.dead = true; this._failAll('ENGINE_DOWN', 'worker 已退出 code=' + code); });
  }

  // worker 请求真实 HTTP
  _handleRPC(m) {
    const payload = m.payload || {};
    const reply = (body) => {
      try { this.rpcPort.postMessage(Object.assign({ id: m.id }, body)); } catch (e) { log('rpc reply failed: ' + e.message); return; }
      // 唤醒 worker 里 Atomics.wait 阻塞的 rpcSync
      try { Atomics.add(this.sabView, 0, 1); Atomics.notify(this.sabView, 0); } catch (e) {}
    };
    if (payload.kind !== 'http') { reply({ error: 'unsupported rpc kind: ' + payload.kind }); return; }
    httpc.fetchRaw(payload.url, {
      method: payload.method, headers: payload.headers, body: payload.body,
      timeout: payload.timeout, redirect: payload.redirect, ua: (this.site && this.site.ua) || ''
    }).then((res) => {
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      void enc;
      let text = '';
      try { text = res.buffer.toString('utf8'); } catch (e) { text = ''; }
      // charset 兜底（gbk 页面）
      const ct = String(res.headers['content-type'] || '').toLowerCase();
      const mm = ct.match(/charset=([\w-]+)/);
      if (mm && /gbk|gb2312|gb18030|big5/i.test(mm[1])) {
        try { text = new this.util.TextDecoder(mm[1]).decode(res.buffer); } catch (e) {}
      } else if (/�/.test(text.slice(0, 2000))) {
        try { text = new this.util.TextDecoder('gb18030').decode(res.buffer); } catch (e) {}
      }
      reply({
        result: {
          status: res.status,
          url: res.url,
          headers: res.headers,
          text: text,
          base64: res.buffer.toString('base64')
        }
      });
    }).catch((e) => reply({ error: String((e && e.message) || e) }));
  }

  _failAll(code, message) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(Object.assign(new Error(message), { code: code })); }
    this.pending.clear();
  }

  call(action, args) {
    if (this.dead) return Promise.reject(Object.assign(new Error('worker 已退出'), { code: 'ENGINE_DOWN' }));
    const rid = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        log('timeout action=' + action + ' after ' + ACTION_TIMEOUT + 'ms -> terminate worker');
        this.kill();
        reject(Object.assign(new Error('JS 脚本执行超时（' + ACTION_TIMEOUT + 'ms）: ' + action), { code: 'ENGINE_TIMEOUT' }));
      }, ACTION_TIMEOUT);
      this.pending.set(rid, { resolve: resolve, reject: reject, timer: timer });
      try { this.port.postMessage({ type: 'call', rid: rid, action: action, args: args || {} }); }
      catch (e) { clearTimeout(timer); this.pending.delete(rid); reject(Object.assign(new Error(String(e && e.message || e)), { code: 'ENGINE_DOWN' })); }
    });
  }

  kill() {
    this.dead = true;
    try { this.port.close(); } catch (e) {}
    try { this.rpcPort.close(); } catch (e) {}
    try { this.worker.terminate(); } catch (e) {}
  }
}

// ---------- 池 ----------
const SESSIONS = new Map();   // siteKey -> Session

function siteKeyOf(site) { return safeName((site && site.key) || 'site') + '|' + String((site && site.ext) || '').slice(0, 120); }

async function getSession(site, opts) {
  const ck = siteKeyOf(site);
  const cur = SESSIONS.get(ck);
  if (cur && !cur.dead) return cur;
  if (SESSIONS.size >= MAX_WORKERS) {
    // 仅清理空闲 worker（pending.size === 0）或已死亡 worker，绝不踢掉正在执行中的请求
    for (const [k, s] of SESSIONS) {
      if (SESSIONS.size < MAX_WORKERS) break;
      if (!s || s.dead || s.pending.size === 0) {
        if (s && !s.dead) s.kill();
        SESSIONS.delete(k);
      }
    }
  }
  const script = await resolveScript(site, opts);
  log('session create site=' + safeName(site.key) + ' style-source=' + script.from + ' file=' + script.file);
  const s = new Session(site, script, opts);
  SESSIONS.set(ck, s);
  return s;
}

async function invoke(site, action, args, opts) {
  if (!site || (!site.ext && !site.api)) throw Object.assign(new Error('BAD_REQUEST: site.ext/api 为空'), { code: 'BAD_REQUEST' });
  let s = await getSession(site, opts);
  if (s.dead) { SESSIONS.delete(siteKeyOf(site)); s = await getSession(site, opts); }
  return s.call(action, args);
}

function available() { return true; }
function shutdown() { for (const [, s] of SESSIONS) s.kill(); SESSIONS.clear(); }

module.exports = { invoke, resolveScript, available, shutdown, Session, ACTION_TIMEOUT, log, siteKeyOf };