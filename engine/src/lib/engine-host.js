'use strict';
// 外进程引擎宿主（契约 §5.2 JSON-RPC 行协议）
// - 每行一个 JSON，UTF-8；stdout 只承载协议，日志走 stderr
// - 严格单进程约束：任何时刻同一宿主最多允许 1 个活跃子进程；超时/重启必先 SIGKILL 旧进程，
//   并在 exit/error 回调中校验 this.proc === child，防止旧进程延迟 exit 抹掉新进程引用导致孤儿进程泄漏。
// - 空闲自动回收（默认 60s）+ 主进程退出兜底清理，防止 JVM/Python 长期占满内存。

const { spawn } = require('node:child_process');

class ExternalHost {
  constructor(opts) {
    this.name = opts.name;
    this.command = opts.command; // 例如 'python3' 或 'java'
    this.args = opts.args || [];
    this.cwd = opts.cwd;
    this.defaultTimeout = opts.timeout || 20000;
    this.coldStartGraceMs = opts.coldStartGraceMs === undefined ? 12000 : Number(opts.coldStartGraceMs);
    this.idleMs = opts.idleMs === undefined ? 60000 : Number(opts.idleMs);
    this.onLog = typeof opts.onLog === 'function' ? opts.onLog : null;
    this.proc = null;
    this._children = new Set();
    this._idleTimer = null;
    this.nextId = 1;
    this.pending = new Map();
    this.queue = Promise.resolve();
    this.buffer = '';
    this.lastError = '';
    this.restarts = 0;
    this.logs = [];
    this.startAttempted = false;
    this._onExit = () => { this.close(); };
    process.once('exit', this._onExit);
  }

  _log(line) {
    const entry = new Date().toISOString() + ' ' + line;
    this.logs.push(entry);
    if (this.logs.length > 200) this.logs.shift();
    if (this.onLog) {
      try { this.onLog('[' + this.name + '-host] ' + line); } catch (e) {}
    }
  }

  _clearIdle() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  _bumpIdle() {
    this._clearIdle();
    if (this.idleMs > 0 && this.alive() && this.pending.size === 0) {
      this._idleTimer = setTimeout(() => {
        if (this.pending.size === 0 && this.alive()) {
          this._log('idle ' + this.idleMs + 'ms, shutting down child');
          this._kill();
        }
      }, this.idleMs);
      if (this._idleTimer.unref) this._idleTimer.unref();
    }
  }

  _killChild(child) {
    if (!child) return;
    this._children.delete(child);
    try { if (child.stdin) child.stdin.destroy(); } catch (e) {}
    try { if (child.stdout) child.stdout.destroy(); } catch (e) {}
    try { if (child.stderr) child.stderr.destroy(); } catch (e) {}
    try { child.kill('SIGKILL'); } catch (e) {}
    try { if (child.pid) process.kill(child.pid, 'SIGKILL'); } catch (e) {}
  }

  _spawn() {
    this._clearIdle();
    // 严格兜底：启动新进程前强杀所有历史残留子进程
    if (this._children.size > 0) {
      Array.from(this._children).forEach((old) => this._killChild(old));
      this.proc = null;
    }
    this.startAttempted = true;
    const child = spawn(this.command, this.args, {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' })
    });
    this._children.add(child);
    this.proc = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (this.proc !== child) return;
      this._onData(chunk);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => this._log('stderr: ' + String(chunk).slice(0, 500)));
    child.on('error', (err) => {
      this._children.delete(child);
      if (this.proc !== child) return;
      this.lastError = 'spawn 失败: ' + err.message;
      this._log(this.lastError);
      this.proc = null;
      this._failAll(this.lastError);
    });
    child.on('exit', (code, signal) => {
      this._children.delete(child);
      // 关键修复：只有当退出的是当前活跃 proc 时才清空 this.proc，
      // 避免旧进程延迟 exit 把新进程引用抹掉引发孤儿 JVM 泄漏。
      if (this.proc !== child) return;
      this._log('exit code=' + code + ' signal=' + signal);
      this.lastError = 'engine process exited code=' + code + ' signal=' + signal;
      this.proc = null;
      this._clearIdle();
      this._failAll(this.lastError);
    });
    return child;
  }

  _failAll(msg) {
    this.pending.forEach((p) => {
      clearTimeout(p.timer);
      p.reject(Object.assign(new Error(msg), { code: 'ENGINE_DOWN' }));
    });
    this.pending.clear();
  }

  _onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { this._log('非 JSON 输出已忽略: ' + line.slice(0, 200)); continue; }
      const p = this.pending.get(msg.id);
      if (!p) { this._log('未知 id 响应: ' + line.slice(0, 200)); continue; }
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(Object.assign(new Error((msg.error && msg.error.message) || 'ENGINE_ERROR'),
        { code: (msg.error && msg.error.code) || 'ENGINE_ERROR' }));
      this._bumpIdle();
    }
  }

  alive() {
    return !!(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  _kill() {
    this._clearIdle();
    const p = this.proc;
    this.proc = null;
    if (p) this._killChild(p);
    if (this._children.size > 0) {
      Array.from(this._children).forEach((c) => this._killChild(c));
    }
  }

  request(payload, timeoutMs) {
    const baseTimeout = timeoutMs || this.defaultTimeout;
    const run = () => new Promise((resolve, reject) => {
      this._clearIdle();
      const wasCold = !this.alive();
      if (wasCold) {
        try { this._spawn(); } catch (e) {
          reject(Object.assign(new Error('引擎启动失败: ' + e.message), { code: 'ENGINE_DOWN' }));
          return;
        }
      }
      // 冷启动（Python/JVM）额外给予启动宽限时间，避免刚拉起就被 3.5~6s 探活超时强杀重启
      const timeout = wasCold && this.coldStartGraceMs > 0
        ? baseTimeout + this.coldStartGraceMs
        : baseTimeout;
      const id = this.nextId++;
      const msg = Object.assign({}, payload, { id: id });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.lastError = '请求超时 ' + timeout + 'ms，杀进程重启';
        this._log(this.lastError);
        this._kill();
        this.restarts += 1;
        reject(Object.assign(new Error(this.lastError), { code: 'ENGINE_TIMEOUT' }));
      }, timeout);
      this.pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      try {
        this.proc.stdin.write(JSON.stringify(msg) + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        this._kill();
        reject(Object.assign(new Error('写入引擎失败: ' + e.message), { code: 'ENGINE_DOWN' }));
      }
    });
    // 单进程严格串行
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  status() {
    return {
      available: this.alive(),
      type: this.name,
      process: this.alive() ? 'running' : 'stopped',
      active_children: this._children.size,
      restarts: this.restarts,
      last_error: this.lastError,
      command: [this.command].concat(this.args).join(' '),
      cwd: this.cwd
    };
  }

  close() {
    this._clearIdle();
    this._kill();
    this._failAll('engine host closed');
    try { process.removeListener('exit', this._onExit); } catch (e) {}
  }
}

module.exports = { ExternalHost };
