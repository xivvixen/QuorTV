'use strict';
// engines/js/worker.js —— JS 爬虫沙箱 worker（每个 site 一个 worker 线程）
//
// 安全模型（均已实测，见 docs/ENGINES.md）：
//   1) 在 worker 线程里先 require 需要的模块，然后 delete globalThis.process/Buffer/require/module/global
//   2) vm.createContext 白名单注入，codeGeneration.strings=false 关掉沙箱内 Function/eval 逃逸
//   3) 沙箱内 req() 必须同步（drpy/hipy 脚本就是同步写法）：走"控制端口 + RPC 端口"双通道
//        - 控制端口(ctrl)：事件驱动，宿主 -> worker 下发 {type:'call'}，worker -> 宿主回 {type:'result'}
//        - RPC 端口(rpc)：**绝不注册 'message' 监听**，worker 只用 receiveMessageOnPort 同步轮询
//          曾经的 bug：单端口同时用于事件和同步轮询时，宿主回的 RPC 答复会被 'message' 监听器
//          抢走并丢弃，receiveMessageOnPort 永远读不到 -> 调用随机卡到超时（实测 home 正常、
//          第二个 call 必卡）。拆成两个端口后稳定。
const fs = require('node:fs');
const vm = require('node:vm');
const { workerData, receiveMessageOnPort } = require('node:worker_threads');

const workerModule = require('./worker-lib.js');

// —— 先构图，再自毁：把危险全局从这个 realm 里删掉 ——
const KEEP = {
  ctrl: workerData.port,
  rpcPort: workerData.rpcPort,
  sab: workerData.sab,
  scriptSource: workerData.scriptSource,
  scriptPath: workerData.scriptPath,
  site: workerData.site,
  ext: workerData.ext
};
const __log = (o) => { try { fs.writeSync(2, String(o) + '\n'); } catch (e) {} };

['process', 'Buffer', 'require', 'module', 'global', 'setImmediate', 'clearImmediate'].forEach(function (k) {
  try { delete globalThis[k]; } catch (e) {}
});

const i32 = new Int32Array(KEEP.sab);
const ctrl = KEEP.ctrl;
const rpcPort = KEEP.rpcPort;
let seq = 0;

// 同步 RPC：发给宿主线程执行 HTTP，宿主回包（走 rpcPort）后唤醒
function rpcSync(payload, timeoutMs) {
  const id = ++seq;
  rpcPort.postMessage({ id: id, type: 'rpc', payload: payload });
  const t0 = Date.now();
  const deadline = t0 + (timeoutMs || 20000);
  for (;;) {
    // 先读当前序号再等：若宿主在我们 wait 之前已完成并 notify（丢唤醒），序号已变，wait 立即返回
    const seen = Atomics.load(i32, 0);
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('rpc timeout: ' + (payload && payload.kind) + ' ' + String(payload && payload.url).slice(0, 80));
    Atomics.wait(i32, 0, seen, Math.min(left, 30000));
    for (;;) {
      const m = receiveMessageOnPort(rpcPort);
      if (!m) break;
      if (m.message && m.message.id === id) {
        if (m.message.error) throw new Error(m.message.error);
        return m.message.result;
      }
    }
  }
}

let main;
try {
  main = workerModule.createRuntime({
    site: KEEP.site,
    ext: KEEP.ext,
    scriptSource: KEEP.scriptSource,
    scriptPath: KEEP.scriptPath,
    port: ctrl,
    rpcSync: rpcSync,
    log: function () {
      const args = Array.prototype.slice.call(arguments);
      try { ctrl.postMessage({ type: 'log', level: 'info', text: args.map(function (a) { return typeof a === 'object' ? JSON.stringify(a) : String(a); }).join(' ') }); } catch (e) {}
    }
  });
} catch (e) {
  try { ctrl.postMessage({ type: 'fatal', error: String(e && e.stack || e) }); } catch (e2) {}
  throw e;
}

ctrl.on('message', function (m) {
  if (!m || m.type !== 'call') return;
  let out;
  try {
    const data = main.dispatch(m.action, m.args || {});
    out = { type: 'result', rid: m.rid, ok: true, data: data };
  } catch (e) {
    out = { type: 'result', rid: m.rid, ok: false, error: { code: (e && e.code) || 'ENGINE_ERROR', message: String(e && e.message || e), stack: String(e && e.stack || '') } };
  }
  try { ctrl.postMessage(out); } catch (e) {}
});

ctrl.postMessage({ type: 'ready' });
