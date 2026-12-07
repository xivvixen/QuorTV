'use strict';
/**
 * JAR / Dex2Jar 管理器：
 *  - 支持线上 jar URL 自动下载缓存到 ${DATA_DIR}/jars/<hash>.jar
 *  - 支持本地路径（含伪装成 .png/.php/.webp 的 zip-jar）
 *  - 自动识别只含 classes.dex 的 Android jar 并调用 dex-tools-v2.4/d2j-dex2jar.sh 转成标准 JVM .jar
 *  - 内存 LRU 缓存避免探测期间重复 exec unzip / dex2jar
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { fetchRawBuffer, buildCandidateUrls } = require('./tvbox-loader');

const execFileP = promisify(execFile);
const ENGINE_ROOT = path.resolve(__dirname, '..', '..');
const D2J_SH = path.join(ENGINE_ROOT, 'tools', 'dex2jar', 'dex-tools-v2.4', 'dex-tools-v2.4', 'd2j-dex2jar.sh');

function sha1(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
}

class JarManager {
  constructor(opts) {
    opts = opts || {};
    this.dataDir = opts.dataDir || path.resolve(ENGINE_ROOT, '..', 'data');
    this.jarsDir = path.join(this.dataDir, 'jars');
    this.tmpDir = path.join(this.dataDir, 'jars', '_tmp');
    fs.mkdirSync(this.jarsDir, { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    this._resolvedCache = new Map();
    this._failedSpecs = new Map();
    this._inflight = new Map();
    this._rawInflight = new Map();
    // 串行化 dex2jar 转换（并发=1），防止并发起多个 JVM 撑爆容器内存
    this._d2jChain = Promise.resolve();
  }

  async _downloadJarToFile(cleanSpec, srcFile) {
    const candidates = buildCandidateUrls(cleanSpec);
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      const targetUrl = candidates[i];
      try {
        const res = await fetchRawBuffer(targetUrl, { timeout: 25000 });
        if (!res.buffer || res.buffer.length < 64) {
          throw Object.assign(new Error('下载 jar 响应过小: ' + targetUrl), { code: 'ENGINE_ERROR' });
        }
        const pkOff = res.buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
        if (pkOff < 0) {
          throw Object.assign(new Error('下载文件不是有效的 zip/jar: ' + targetUrl), { code: 'ENGINE_ERROR' });
        }
        const tmpFile = srcFile + '.' + process.pid + '.' + Date.now() + '.tmp';
        fs.writeFileSync(tmpFile, pkOff > 0 ? res.buffer.slice(pkOff) : res.buffer);
        fs.renameSync(tmpFile, srcFile);
        return;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || Object.assign(new Error('下载 jar 失败: ' + cleanSpec), { code: 'ENGINE_ERROR' });
  }

  _isZip(filePath) {
    try {
      const fd = fs.openSync(filePath, 'r');
      const b = Buffer.alloc(4);
      fs.readSync(fd, b, 0, 4, 0);
      fs.closeSync(fd);
      return b[0] === 0x50 && b[1] === 0x4b;
    } catch (e) {
      return false;
    }
  }

  async _inspectZipEntries(filePath) {
    try {
      const { stdout } = await execFileP('unzip', ['-l', filePath], { timeout: 10000 });
      const hasClass = /\.class\s*$/m.test(stdout);
      const hasDex = /\bclasses[^\s]*\.dex\b/.test(stdout);
      let dexSize = 0;
      const dexM = stdout.match(/^\s*(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+classes\.dex\s*$/m);
      if (dexM) dexSize = Number(dexM[1]) || 0;
      const guardSos = [];
      const guardPayloads = [];
      stdout.split('\n').forEach((line) => {
        const lm = line.match(/^\s*\d+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+?)\s*$/);
        if (!lm) return;
        const name = lm[1].trim();
        if (/^(assets|lib\/arm[^/]*)\/.*guard.*\.so$/i.test(name) || /^assets\/[^/]+\.so$/i.test(name)) {
          guardSos.push(name);
        }
        if (/^assets\/[^/]+\.guard$/i.test(name)) {
          guardPayloads.push(name);
        }
      });
      return { ok: true, hasClass: hasClass, hasDex: hasDex, dexSize: dexSize, guardSos: guardSos, guardPayloads: guardPayloads };
    } catch (e) {
      return { ok: false, hasClass: false, hasDex: false, dexSize: 0, guardSos: [], guardPayloads: [] };
    }
  }

  async resolveRawJar(jarSpec) {
    const cleanSpec = String(jarSpec || '').split(';md5;')[0].trim();
    if (!cleanSpec) throw Object.assign(new Error('spider_jar 缺少 jar 地址'), { code: 'BAD_REQUEST' });
    const key = sha1(cleanSpec);
    let srcFile = '';
    if (/^https?:\/\//i.test(cleanSpec)) {
      srcFile = path.join(this.jarsDir, key + '.raw.jar');
      if (!fs.existsSync(srcFile) || fs.statSync(srcFile).size === 0) {
        if (this._rawInflight.has(key)) {
          await this._rawInflight.get(key);
        } else {
          const dl = this._downloadJarToFile(cleanSpec, srcFile).finally(() => {
            this._rawInflight.delete(key);
          });
          this._rawInflight.set(key, dl);
          await dl;
        }
      }
    } else {
      srcFile = cleanSpec.startsWith('file://') ? decodeURIComponent(cleanSpec.slice(7)) : cleanSpec;
      if (!fs.existsSync(srcFile)) {
        throw Object.assign(new Error('本地 jar 文件不存在: ' + srcFile), { code: 'NOT_FOUND' });
      }
      if (!this._isZip(srcFile)) {
        const raw = fs.readFileSync(srcFile);
        const pkOff = raw.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
        if (pkOff > 0) {
          const unwrapped = path.join(this.jarsDir, key + '.raw.jar');
          fs.writeFileSync(unwrapped, raw.slice(pkOff));
          srcFile = unwrapped;
        }
      }
    }
    return { key: key, file: srcFile, spec: cleanSpec };
  }

  async ensureJvmJar(jarSpec) {
    const cleanSpec = String(jarSpec || '').split(';md5;')[0].trim();
    if (!cleanSpec) throw Object.assign(new Error('spider_jar 缺少 jar 地址'), { code: 'BAD_REQUEST' });

    if (this._failedSpecs.has(cleanSpec)) {
      throw Object.assign(new Error(this._failedSpecs.get(cleanSpec)), { code: 'ARM_NATIVE_GUARD' });
    }

    if (this._resolvedCache.has(cleanSpec)) {
      const cached = this._resolvedCache.get(cleanSpec);
      if (fs.existsSync(cached) && fs.statSync(cached).size > 0) return cached;
      this._resolvedCache.delete(cleanSpec);
    }

    if (this._inflight.has(cleanSpec)) return this._inflight.get(cleanSpec);

    const work = this._prepare(cleanSpec).catch((err) => {
      if (err && err.code === 'ARM_NATIVE_GUARD') {
        this._failedSpecs.set(cleanSpec, err.message);
      }
      throw err;
    }).finally(() => {
      this._inflight.delete(cleanSpec);
    });
    this._inflight.set(cleanSpec, work);
    return work;
  }

  async _prepare(cleanSpec) {
    const key = sha1(cleanSpec);
    let srcFile = '';

    if (/^https?:\/\//i.test(cleanSpec)) {
      srcFile = path.join(this.jarsDir, key + '.raw.jar');
      if (!fs.existsSync(srcFile) || fs.statSync(srcFile).size === 0) {
        await this._downloadJarToFile(cleanSpec, srcFile);
      }
    } else {
      srcFile = cleanSpec.startsWith('file://') ? decodeURIComponent(cleanSpec.slice(7)) : cleanSpec;
      if (!fs.existsSync(srcFile)) {
        throw Object.assign(new Error('本地 jar 文件不存在: ' + srcFile), { code: 'NOT_FOUND' });
      }
      if (!this._isZip(srcFile)) {
        const raw = fs.readFileSync(srcFile);
        const pkOff = raw.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
        if (pkOff > 0) {
          const unwrapped = path.join(this.jarsDir, key + '.raw.jar');
          fs.writeFileSync(unwrapped, raw.slice(pkOff));
          srcFile = unwrapped;
        }
      }
    }

    const info = await this._inspectZipEntries(srcFile);
    if (!info.ok) {
      throw Object.assign(new Error('jar 文件结构损坏或无法解压: ' + path.basename(srcFile)), { code: 'ENGINE_ERROR' });
    }
    if (info.hasClass) {
      this._resolvedCache.set(cleanSpec, srcFile);
      return srcFile;
    }
    if (!info.hasDex) {
      throw Object.assign(new Error('jar 既无 .class 也无 classes.dex: ' + path.basename(srcFile)), { code: 'ENGINE_ERROR' });
    }
    // 识别 Android ARM .so 原生壳加固 JAR（如 饭太硬 ftyguard / OK okdexguard / 王二小 wexguard）
    const jvmJar = path.join(this.jarsDir, key + '.jvm.jar');
    if (info.guardSos.length > 0 && info.guardPayloads.length > 0 && info.dexSize > 0 && info.dexSize < 150000) {
      try { if (fs.existsSync(jvmJar)) fs.rmSync(jvmJar, { force: true }); } catch (e) {}
      throw Object.assign(
        new Error('安卓 ARM 原生 .so 加固 JAR（' + info.guardSos[0] + '），Linux 服务端无法运行，请切换纯 DEX/JS/PY/CMS 线路'),
        { code: 'ARM_NATIVE_GUARD' }
      );
    }

    // Android dex-only jar -> dex2jar 转标准 JVM jar
    if (fs.existsSync(jvmJar) && fs.statSync(jvmJar).size > 0) {
      this._resolvedCache.set(cleanSpec, jvmJar);
      return jvmJar;
    }
    if (!fs.existsSync(D2J_SH)) {
      throw Object.assign(new Error('缺少 dex2jar 工具: ' + D2J_SH), { code: 'ENGINE_UNAVAILABLE' });
    }

    const runDex2Jar = async () => {
      if (fs.existsSync(jvmJar) && fs.statSync(jvmJar).size > 0) return;
      const tmpApk = path.join(this.tmpDir, key + '.apk');
      fs.copyFileSync(srcFile, tmpApk);
      try {
        await execFileP(D2J_SH, ['-f', tmpApk, '-o', jvmJar], {
          cwd: this.tmpDir,
          timeout: 120000,
          maxBuffer: 16 * 1024 * 1024,
          env: Object.assign({}, process.env, {
            _JAVA_OPTIONS: process.env.D2J_JAVA_OPTS || '-Xmx512m'
          })
        });
      } finally {
        try { fs.rmSync(tmpApk, { force: true }); } catch (e) {}
      }
    };
    const queued = this._d2jChain.then(runDex2Jar, runDex2Jar);
    this._d2jChain = queued.catch(() => {});
    await queued;

    if (!fs.existsSync(jvmJar) || fs.statSync(jvmJar).size === 0) {
      throw Object.assign(new Error('dex2jar 转换失败: ' + path.basename(srcFile)), { code: 'ENGINE_ERROR' });
    }
    this._resolvedCache.set(cleanSpec, jvmJar);
    return jvmJar;
  }
}

module.exports = { JarManager };
