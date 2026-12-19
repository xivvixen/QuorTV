'use strict';
/**
 * 统一爬虫引擎调度中心：
 *   cms / cms_xml / cms_html -> src/engines/cms.js
 *   m3u8                     -> src/engines/m3u8.js
 *   quark                    -> src/engines/quark.js
 *   tvbox_t4                 -> src/engines/t4.js
 *   spider_js                -> runtimes/js/index.js (Worker 沙箱)
 *   spider_py                -> python3 runtimes/py/host.py (单进程宿主 + 60s 空闲回收)
 *   spider_jar               -> java -Xms32m -Xmx256m ... -jar runtimes/jvm/dist/spider-host.jar (+ JarManager dex2jar)
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LruCache } = require('./cache');
const http = require('./http');
const { ExternalHost } = require('./engine-host');
const { engineKindForType } = require('./site');

const ENGINE_ROOT = path.resolve(__dirname, '..', '..');

class SpiderRegistry {
  constructor(opts) {
    opts = opts || {};
    this.root = opts.root || ENGINE_ROOT;
    this.cache = opts.cache || new LruCache({ max: 3000, ttl: 300 });
    this.jarManager = opts.jarManager || null;
    this.androidBridge = opts.androidBridge || null;
    this.log = typeof opts.log === 'function' ? opts.log : null;
    this.engineStatus = {
      cms: { available: false, reason: '未初始化', inproc: true },
      m3u8: { available: false, reason: '未初始化', inproc: true },
      quark: { available: false, reason: '未初始化', inproc: true },
      uc: { available: false, reason: '未初始化', inproc: true },
      t4: { available: false, reason: '未初始化', inproc: true },
      js: { available: false, reason: '未初始化', inproc: true },
      py: { available: false, reason: '未初始化', inproc: false },
      jar: { available: false, reason: '未初始化', inproc: false }
    };
    this.loaded = {};
    this.hosts = {};
    this._load();
  }

  _tryLoad(file, label) {
    try {
      if (!fs.existsSync(file)) return { ok: false, reason: label + ' 不存在: ' + file };
      try { delete require.cache[require.resolve(file)]; } catch (e) {}
      const mod = require(file);
      const engine = mod && mod.default ? mod.default : mod;
      const need = ['home', 'category', 'detail', 'search', 'play'];
      const missing = need.filter(function (k) { return typeof engine[k] !== 'function'; });
      if (missing.length) return { ok: false, reason: label + ' 缺少方法: ' + missing.join(',') + ' (' + file + ')' };
      return { ok: true, engine: engine, file: file };
    } catch (e) {
      return { ok: false, reason: label + ' 加载失败: ' + e.message };
    }
  }

  _load() {
    const inprocSpecs = [
      ['cms', path.join(__dirname, '..', 'engines', 'cms.js'), 'CMS 引擎'],
      ['m3u8', path.join(__dirname, '..', 'engines', 'm3u8.js'), 'm3u8 引擎'],
      ['quark', path.join(__dirname, '..', 'engines', 'quark.js'), '夸克网盘引擎'],
      ['uc', path.join(__dirname, '..', 'engines', 'uc.js'), 'UC网盘引擎'],
      ['t4', path.join(__dirname, '..', 'engines', 't4.js'), 'TVBox T4 引擎'],
      ['js', path.join(this.root, 'runtimes', 'js', 'index.js'), 'JS 引擎']
    ];
    inprocSpecs.forEach(([k, file, label]) => {
      const res = this._tryLoad(file, label);
      if (res.ok) this.engineStatus[k] = { available: true, reason: '', inproc: true, file: res.file };
      else this.engineStatus[k] = { available: false, reason: res.reason, inproc: true };
      if (res.ok) this.loaded[k] = res.engine;
    });

    const pyHost = path.join(this.root, 'runtimes', 'py', 'host.py');
    if (fs.existsSync(pyHost)) {
      this.hosts.py = new ExternalHost({
        name: 'py',
        command: process.env.TVBOX_PY || 'python3',
        args: [pyHost],
        cwd: this.root,
        idleMs: 60000,
        coldStartGraceMs: 12000,
        onLog: this.log
      });
      this.engineStatus.py = { available: true, reason: '', inproc: false, command: 'python3 ' + pyHost, lazy: true };
    } else {
      this.engineStatus.py = { available: false, reason: 'runtimes/py/host.py 不存在', inproc: false };
    }

    const jarHost = path.join(this.root, 'runtimes', 'jvm', 'dist', 'spider-host.jar');
    const javaBin = process.env.TVBOX_JAVA || 'java';
    const hasJava = spawnSync(javaBin, ['-version'], { stdio: 'ignore' }).status === 0;
    if (fs.existsSync(jarHost) && hasJava) {
      this.hosts.jar = new ExternalHost({
        name: 'jar',
        command: javaBin,
        args: ['-Dwebtv.root=' + this.root, '-Xms32m', '-Xmx256m', '-XX:+UseSerialGC', '-XX:MaxMetaspaceSize=128m', '-jar', jarHost],
        cwd: this.root,
        timeout: 30000,
        idleMs: 60000,
        coldStartGraceMs: 15000,
        onLog: this.log
      });
      this.engineStatus.jar = {
        available: true,
        reason: '',
        inproc: false,
        command: 'java -Xmx256m -jar ' + jarHost,
        lazy: true
      };
    } else {
      this.engineStatus.jar = {
        available: false,
        inproc: false,
        reason: [(!fs.existsSync(jarHost) ? 'spider-host.jar 不存在' : ''), (!hasJava ? '未找到 java' : '')].filter(Boolean).join('；')
      };
    }
  }

  engines() {
    const out = {};
    Object.keys(this.engineStatus).forEach((k) => { out[k] = !!this.engineStatus[k].available; });
    return out;
  }

  async detailStatusAsync() {
    const out = this.detailStatus();
    if (this.androidBridge) {
      out.android_bridge = await this.androidBridge.status(false);
    }
    return out;
  }

  detailStatus() {
    const out = {};
    Object.keys(this.engineStatus).forEach((k) => {
      const s = this.engineStatus[k];
      out[k] = Object.assign({}, s, this.hosts[k] ? { process: this.hosts[k].status() } : {});
    });
    return out;
  }

  makeCtx(site) {
    const cache = this.cache;
    return {
      root: this.root,
      fetch: async function (url, opt) {
        opt = opt || {};
        const headers = Object.assign({}, site.headers || {}, opt.headers || {});
        if (site.referer && !headers.Referer) headers.Referer = site.referer;
        return http.fetch(url, Object.assign({}, opt, {
          headers: headers,
          ua: opt.ua || site.ua || http.UA,
          timeout: opt.timeout || site.timeout || 15000
        }));
      },
      log: function () {
        if (!process.env.TVBOX_VERBOSE) return;
        const args = Array.prototype.slice.call(arguments);
        console.error('[engine:' + (site ? site.key : '?') + ']', args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      },
      cache: {
        get: (k) => cache.get((site ? site.key + ':' : '') + k),
        set: (k, v, ttl) => cache.set((site ? site.key + ':' : '') + k, v, ttl)
      },
      ua: (site && site.ua) || http.UA,
      site: site
    };
  }

  engineFor(site) {
    const kind = engineKindForType(site.type);
    if (this.loaded[kind]) return { kind: kind, engine: this.loaded[kind], mode: 'inproc' };
    if (this.hosts[kind]) return { kind: kind, engine: null, mode: 'host', host: this.hosts[kind] };
    return { kind: kind, engine: null, mode: 'unavailable', reason: (this.engineStatus[kind] && this.engineStatus[kind].reason) || '引擎不可用' };
  }

  async _call(site, action, args, timeout, opt) {
    if (!site) throw Object.assign(new Error('未知站点'), { code: 'NOT_FOUND' });
    const allowDisabled = opt && opt.allowDisabled;
    if (!allowDisabled && !site.enabled) {
      throw Object.assign(new Error('站点已禁用: ' + site.key), { code: 'SITE_DISABLED' });
    }
    const e = this.engineFor(site);
    if (e.mode === 'unavailable') {
      throw Object.assign(new Error('引擎不可用(' + e.kind + '): ' + e.reason), { code: 'ENGINE_UNAVAILABLE' });
    }
    const ctx = this.makeCtx(site);
    const start = Date.now();
    let data;

    if (e.mode === 'inproc') {
      const eng = e.engine;
      if (typeof eng.init === 'function' && !site._inited) {
        site._inited = true;
        try { await eng.init(site, ctx); } catch (err) { ctx.log('init 失败: ' + err.message); }
      }
      if (action === 'home') data = await eng.home(site, ctx);
      else if (action === 'category') data = await eng.category(site, args, ctx);
      else if (action === 'detail') data = await eng.detail(site, args.ids, ctx);
      else if (action === 'search') data = await eng.search(site, args.wd, args.quick, ctx);
      else if (action === 'play') data = await eng.play(site, args, ctx);
      else throw Object.assign(new Error('未知 action: ' + action), { code: 'BAD_REQUEST' });
    } else {
      if (e.kind === 'jar' && this.androidBridge && await this.androidBridge.isAvailable()) {
        data = await this.androidBridge.invoke(site, action, args || {}, timeout || 20000);
        return { data: data, ms: Date.now() - start, kind: 'android_bridge' };
      }
      let resolvedJar = site.jar;
      if (e.kind === 'jar' && this.jarManager && resolvedJar) {
        resolvedJar = await this.jarManager.ensureJvmJar(resolvedJar);
      }
      const payload = {
        action: action,
        site: {
          key: site.key,
          api: site.api,
          ext: site.ext,
          jar: resolvedJar,
          headers: site.headers || {},
          referer: site.referer,
          ua: site.ua
        },
        args: args || {}
      };
      data = await e.host.request(payload, timeout || 20000);
    }
    return { data: data, ms: Date.now() - start, kind: e.kind };
  }

  async home(site) { return (await this._call(site, 'home', {})).data; }
  async probeHome(site, timeout) { return (await this._call(site, 'home', {}, timeout || 8000, { allowDisabled: true })).data; }
  async category(site, args, timeout) { return (await this._call(site, 'category', args || {}, timeout)).data; }
  async probeCategory(site, args, timeout) { return (await this._call(site, 'category', args || {}, timeout || 8000, { allowDisabled: true })).data; }
  async detail(site, ids) { return (await this._call(site, 'detail', { ids: ids })).data; }
  async search(site, wd, quick) { return (await this._call(site, 'search', { wd: wd, quick: quick ? 1 : 0 })).data; }
  async play(site, args) { return (await this._call(site, 'play', args || {})).data; }

  closeHost(kind) {
    if (this.hosts[kind]) {
      try { this.hosts[kind].close(); } catch (e) {}
    }
  }

  close() {
    Object.keys(this.hosts).forEach((k) => this.closeHost(k));
  }

  status() {
    return { engines: this.engines(), detail: this.detailStatus(), cache: this.cache.stats() };
  }
}

module.exports = { SpiderRegistry };
