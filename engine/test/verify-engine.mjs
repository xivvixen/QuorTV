#!/usr/bin/env node
/**
 * 引擎离线自检：不依赖任何线上片源，只验证「空壳 → 导入本地包 → 首页/搜索/播放 → 探测」链路。
 *
 * 用法：
 *   node test/verify-engine.mjs
 *
 * 可选环境变量（默认全部跳过，保证离线可跑）：
 *   LUNATV_TEST_JAR=<path>        额外测一个 TVBox JAR 爬虫
 *   LUNATV_TEST_REPO_MULTI=<url>  额外测线上多仓导入
 *   LUNATV_PROD_DATA=<path>       跑完后断言该目录仍为空（用于确认测试没写脏生产数据）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_MAIN = path.resolve(HERE, '..', 'src', 'main.js');
const TEST_PORT = Number(process.env.LUNATV_TEST_PORT || 3099);
const BASE = 'http://127.0.0.1:' + TEST_PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lunatv-engine-test-'));
const DATA_DIR = path.join(TMP, 'data');
const PACK_TMP = path.join(TMP, 'pack');
const PACK_ZIP = path.join(TMP, 'pack.zip');

function hasZip() {
  try {
    execFileSync('zip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function api(method, p, body) {
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const r = await fetch(BASE + p, opt);
  const j = await r.json();
  return { status: r.status, json: j };
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await api('GET', '/health');
      if (r.status === 200 && r.json.ok) return r.json.data;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('engine sidecar did not become healthy');
}

function buildTestPackZip() {
  fs.mkdirSync(path.join(PACK_TMP, 'py'), { recursive: true });
  fs.mkdirSync(path.join(PACK_TMP, 'js'), { recursive: true });

  fs.writeFileSync(path.join(PACK_TMP, 'py', 'local_demo.py'), `
class Spider:
    def init(self, extend=""): pass
    def getName(self): return "PyLocalDemo"
    def homeContent(self, filter):
        return {"class": [{"type_id": "1", "type_name": "本地Py分类"}], "list": [{"vod_id": "py_1", "vod_name": "Py测试影片", "vod_pic": "", "vod_remarks": "HD"}]}
    def homeVideoContent(self): return {"list": []}
    def categoryContent(self, tid, pg, filter, extend):
        return {"page": int(pg), "pagecount": 1, "limit": 20, "total": 1, "list": [{"vod_id": "py_1", "vod_name": "Py分类片", "vod_pic": "", "vod_remarks": "1080p"}]}
    def detailContent(self, array):
        return {"list": [{"vod_id": array[0], "vod_name": "Py测试影片", "vod_play_from": "本地Py", "vod_play_url": "第1集$https://example.com/py.m3u8"}]}
    def searchContent(self, key, quick, pg="1"):
        return {"list": [{"vod_id": "py_1", "vod_name": "Py搜:" + key, "vod_pic": "", "vod_remarks": "HD"}]}
    def playerContent(self, flag, id, vipFlags):
        return {"parse": 0, "url": id}
`);

  fs.writeFileSync(path.join(PACK_TMP, 'js', 'local_demo.js'), `
function init(ext) {}
function home(filter) {
  return JSON.stringify({
    class: [{ type_id: '1', type_name: '本地JS分类' }],
    list: [{ vod_id: 'js_1', vod_name: 'JS测试影片', vod_pic: '', vod_remarks: '4K' }]
  });
}
function category(tid, pg, filter, extend) {
  return JSON.stringify({ page: Number(pg), pagecount: 1, list: [{ vod_id: 'js_1', vod_name: 'JS测试影片', vod_remarks: '4K' }] });
}
function detail(ids) {
  return JSON.stringify({ list: [{ vod_id: ids[0], vod_name: 'JS测试影片', vod_play_from: '本地JS', vod_play_url: '第1集$https://example.com/js.m3u8' }] });
}
function search(wd, quick) {
  return JSON.stringify({ list: [{ vod_id: 'js_1', vod_name: 'JS搜:' + wd, vod_remarks: '4K' }] });
}
function play(flag, id, flags) {
  return JSON.stringify({ parse: 0, url: id });
}
`);

  const sites = [
    { key: 'local_py', name: '本地Py测试', type: 3, api: './py/local_demo.py', searchable: 1, quickSearch: 1 },
    { key: 'local_js', name: '本地JS测试', type: 3, api: './js/local_demo.js', searchable: 1, quickSearch: 1 },
  ];

  const jar = process.env.LUNATV_TEST_JAR;
  if (jar && fs.existsSync(jar)) {
    fs.copyFileSync(jar, path.join(PACK_TMP, 'spider.jar'));
    sites.push({ key: 'local_jar', name: '本地Jar测试', type: 3, api: 'csp_DemoSpider', jar: './spider.jar', searchable: 1, quickSearch: 1 });
  }

  fs.writeFileSync(
    path.join(PACK_TMP, 'config.json'),
    JSON.stringify({ spider: './spider.jar', sites }, null, 2)
  );
  execFileSync('zip', ['-r', '-q', PACK_ZIP, '.'], { cwd: PACK_TMP });
}

const proc = spawn(process.execPath, ['--no-warnings', ENGINE_MAIN], {
  env: { ...process.env, TVBOX_PORT: String(TEST_PORT), TVBOX_HOST: '127.0.0.1', TVBOX_DATA_DIR: DATA_DIR },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let engineLog = '';
proc.stdout.on('data', (d) => (engineLog += d.toString()));
proc.stderr.on('data', (d) => (engineLog += d.toString()));

let failed = false;
try {
  const health = await waitHealth();
  console.log('1) health & empty shell:', {
    repos: health.repos_total,
    sites: health.sites_total,
    engines: health.engines,
  });
  assert.equal(health.repos_total, 0);
  assert.equal(health.sites_total, 0);
  assert.equal(health.engines.cms, true);
  assert.equal(health.engines.js, true);
  assert.equal(health.engines.py, true);

  if (process.env.LUNATV_TEST_REPO_MULTI) {
    const multi = await api('POST', '/repos/import', {
      url: process.env.LUNATV_TEST_REPO_MULTI,
      name: 'online-multi',
      expandFirst: true,
    });
    assert.equal(multi.status, 200);
    console.log('2) online multi-repo import ok:', multi.json.data?.repo?.name);
  } else {
    console.log('2) online repo import skipped (set LUNATV_TEST_REPO_MULTI to enable)');
  }

  if (!hasZip()) {
    console.log('local pack test skipped: "zip" not found');
  } else {
    buildTestPackZip();
    const up = await api('POST', '/repos/upload', {
      filename: 'local-pack.zip',
      name: '本地测试包',
      base64: fs.readFileSync(PACK_ZIP).toString('base64'),
    });
    assert.equal(up.status, 200, 'upload failed: ' + JSON.stringify(up.json));
    console.log('3) local zip pack imported:', up.json.data.repo.id, 'sites=', up.json.data.sites_count);

    const packSites = (await api('GET', '/sites?repo_id=' + encodeURIComponent(up.json.data.repo.id))).json.data;
    const pySite = packSites.find((s) => s.type === 'spider_py');
    const jsSite = packSites.find((s) => s.type === 'spider_js');
    assert.ok(pySite && jsSite, 'py/js sites missing');

    const pyHome = (await api('GET', '/home?site=' + encodeURIComponent(pySite.key))).json.data;
    assert.equal(pyHome.list[0].vod_name, 'Py测试影片');
    const jsSearch = (await api('GET', '/search?sites=' + encodeURIComponent(jsSite.key) + '&wd=Test')).json.data;
    assert.equal(jsSearch.list[0].vod_name, 'JS搜:Test');
    const jsPlay = (await api('GET', '/play?site=' + encodeURIComponent(jsSite.key) + '&id=js_1&ep=0')).json.data;
    assert.equal(jsPlay.url, 'https://example.com/js.m3u8');
    console.log('4) py/js spiders executed ok');

    const probe = await api('POST', '/probe', { repo_id: up.json.data.repo.id });
    assert.equal(probe.status, 200);
    assert.equal(probe.json.data.ok_count, packSites.length);
    console.log('5) probe passed:', probe.json.data.ok_count, '/', probe.json.data.total);
  }

  if (process.env.LUNATV_PROD_DATA) {
    const leaked = fs.readdirSync(process.env.LUNATV_PROD_DATA);
    assert.equal(leaked.length, 0, 'production data dir must stay empty: ' + leaked.join(','));
    console.log('6) production data dir still empty');
  }
} catch (err) {
  failed = true;
  console.error('VERIFY FAILED:', err);
  if (engineLog) console.error('--- engine log ---\n' + engineLog);
  process.exitCode = 1;
} finally {
  proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 400));
  fs.rmSync(TMP, { recursive: true, force: true });
}
if (!failed) console.log('\nALL ENGINE VERIFICATION CHECKS PASSED');
