'use strict';
/**
 * QuorTV 空壳 TVBox 引擎侧车入口（默认 127.0.0.1:3002）
 *
 * 环境变量：
 *   TVBOX_PORT=3002
 *   TVBOX_HOST=127.0.0.1
 *   TVBOX_DATA_DIR=<仓库根>/data
 *   TVBOX_VERBOSE=1
 */

const http = require('node:http');
const { EngineDb, ENGINE_ROOT } = require('./lib/db');
const { LruCache } = require('./lib/cache');
const { SpiderRegistry } = require('./lib/spider');
const { JarManager } = require('./lib/jar-manager');
const { AndroidBridge } = require('./lib/android-bridge');
const { PackImporter } = require('./lib/pack-importer');
const lineStats = require('./lib/line-stats');
const usageStats = require('./lib/usage-stats');
const { createPatrol } = require('./lib/patrol');
const { createStatsRoutes } = require('./routes/stats');
const { Router, sendJson, CORS, envelope, wrap } = require('./lib/router');

const VERSION = (() => {
  try { return require('../package.json').version || '1.0.0'; } catch (e) { return '1.0.0'; }
})();
// 只读 TVBOX_PORT：容器里 PORT 属于 Web 进程，引擎不能复用，否则两者会抢同一个端口
const PORT = Number(process.env.TVBOX_PORT) || 3002;
const HOST = process.env.TVBOX_HOST || '127.0.0.1';
const START_AT = Date.now();

function log() {
  const args = Array.prototype.slice.call(arguments);
  console.log.apply(console, [new Date().toISOString().replace('T', ' ').slice(0, 19)].concat(args));
}

const db = new EngineDb();
const cache = new LruCache({ max: 3000, ttl: 300 });
const jarManager = new JarManager({ dataDir: db.dataDir });
const androidBridge = new AndroidBridge({ jarManager: jarManager });
const packImporter = new PackImporter({ dataDir: db.dataDir });
const spider = new SpiderRegistry({ root: ENGINE_ROOT, cache: cache, jarManager: jarManager, androidBridge: androidBridge, log: log });

const router = new Router();

const patrol = createPatrol({ db: db, spider: spider, lineStats: lineStats, log: log });
patrol.bindDataDir(db.dataDir);
usageStats.configure(db.dataDir);
lineStats.configure(db.dataDir);
const allSiteKeys = new Set((db.listSites() || []).map((s) => s.key));
const enabledSiteKeys = new Set((db.listSites({ enabledOnly: true }) || []).map((s) => s.key));
const prunedLines = lineStats.prune((key, entry) => {
  if (enabledSiteKeys.has(key)) return true;
  return allSiteKeys.has(key) && Number(entry && entry.plays) > 0;
});
if (prunedLines > 0) {
  log('[line-stats] pruned stale/disabled entries=' + prunedLines + ' enabled_sites=' + enabledSiteKeys.size);
}
patrol.start();

router.get('/health', wrap(async function () {
  const st = spider.status();
  const detail = await spider.detailStatusAsync();
  const counts = db.stats();
  return {
    version: VERSION,
    uptime: Math.floor((Date.now() - START_AT) / 1000),
    node: process.version,
    data_dir: db.dataDir,
    repos_total: counts.repos_total,
    sites_total: counts.sites_total,
    sites_enabled: counts.sites_enabled,
    engines: st.engines,
    engines_detail: detail,
    cache: st.cache,
    port: PORT
  };
}));

const routeModules = [
  createStatsRoutes({ db: db, usageStats: usageStats, patrol: patrol }),
  require('./routes/repos'),
  require('./routes/sites'),
  require('./routes/tv'),
  require('./routes/danmaku'),
  require('./routes/intro'),
  require('./routes/proxy'),
  require('./routes/pan')
];
routeModules.forEach((m) => m.mount(router));

const server = http.createServer(async function (req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  const u = new URL(req.url, 'http://127.0.0.1:' + PORT);
  const query = {};
  u.searchParams.forEach((v, k) => { query[k] = v; });

  const hit = router.matchOrHead(req.method, u.pathname);
  if (!hit) {
    sendJson(res, 404, envelope(false, null, { code: 'NOT_FOUND', message: 'Not Found: ' + req.method + ' ' + u.pathname }, 0));
    return;
  }
  const ctx = {
    req: req,
    res: res,
    url: u,
    pathname: u.pathname,
    query: query,
    params: hit.params || {},
    db: db,
    cache: cache,
    spider: spider,
    jarManager: jarManager,
    packImporter: packImporter,
    port: PORT
  };
  try {
    await hit.route.handler(req, res, ctx);
  } catch (e) {
    if (!res.headersSent) {
      sendJson(res, 500, envelope(false, null, { code: 'INTERNAL', message: e.message }, 0));
    }
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;

server.listen(PORT, HOST, function () {
  const counts = db.stats();
  log('QuorTV engine sidecar v' + VERSION + ' listening on http://' + HOST + ':' + PORT);
  log('data_dir=' + db.dataDir + '  repos=' + counts.repos_total + '  sites=' + counts.sites_total);
  log('engines=' + JSON.stringify(spider.engines()));
});

function shutdown() {
  try { spider.close(); } catch (e) {}
  try { db.close(); } catch (e) {}
  try { server.close(); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);