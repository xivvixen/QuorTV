#!/usr/bin/env node
/**
 * e2e-web.mjs —— LunaTV-Box Web 全链路端到端验证（默认离线、可重复）
 *
 * 覆盖：登录 → 空壳状态 → 导入本地演示包 → 多仓/站点浏览 → 详情多线路 → 聚合搜索 → 清理回空壳。
 *
 * 前置：
 *   - Web(3001) 与引擎(3002) 已启动
 *   - 至少能拿到 playwright-core 提供的 Chromium（见 CHROME_PATH）
 *
 * 环境变量：
 *   LUNATV_BASE=http://127.0.0.1:3001
 *   LUNATV_USER=admin
 *   LUNATV_PASSWORD=admin123            # 与部署时的 PASSWORD 一致
 *   LUNATV_DEMO_REPO=<url>              # 可选：额外导入一个线上多仓做冒烟
 *   CHROME_PATH=/path/to/chrome         # 可选：不填则用 playwright 自带浏览器
 *   SHOT_DIR=./.artifacts/e2e           # 截图目录
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require_('playwright-core'));
} catch {
  console.error('缺少 playwright-core：请在 web/ 或仓库根执行 npm i -D playwright-core');
  process.exit(1);
}

const BASE = process.env.LUNATV_BASE || 'http://127.0.0.1:3001';
const USER = process.env.LUNATV_USER || 'admin';
const PASSWORD = process.env.LUNATV_PASSWORD || 'admin123';
const DEMO_REPO = process.env.LUNATV_DEMO_REPO || '';
const CHROME = process.env.CHROME_PATH || undefined;
const SHOT_DIR = path.resolve(process.env.SHOT_DIR || '.artifacts/e2e');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const shot = (n) => path.join(SHOT_DIR, n);

const PACK_SRC = path.join(SHOT_DIR, 'pack-src');
const PACK_ZIP = path.join(SHOT_DIR, 'pack.zip');

function buildLocalZipPack() {
  fs.rmSync(PACK_SRC, { recursive: true, force: true });
  fs.rmSync(PACK_ZIP, { force: true });
  fs.mkdirSync(path.join(PACK_SRC, 'js'), { recursive: true });
  fs.writeFileSync(
    path.join(PACK_SRC, 'js', 'demo.js'),
    `
function init(ext) {}
function home(filter) {
  return JSON.stringify({
    class: [{ type_id: 'movie', type_name: '本地JS电影' }],
    list: [{ vod_id: 'v1', vod_name: '本地包测试片', vod_pic: '', vod_remarks: 'HD高清' }]
  });
}
function category(tid, pg, filter, extend) {
  return JSON.stringify({ page: 1, pagecount: 1, list: [{ vod_id: 'v1', vod_name: '本地包测试片', vod_remarks: 'HD' }] });
}
function detail(ids) {
  return JSON.stringify({
    list: [{
      vod_id: ids[0],
      vod_name: '本地包测试片',
      vod_remarks: 'HD高清',
      vod_content: 'E2E本地包测试简介',
      vod_play_from: '本地线路A$$$本地线路B',
      vod_play_url: '第1集$https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8$$$第1集$https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
    }]
  });
}
function search(wd, quick) {
  return JSON.stringify({ list: [{ vod_id: 'v1', vod_name: '本地包搜:' + wd, vod_remarks: 'HD' }] });
}
function play(flag, id, flags) {
  return JSON.stringify({ parse: 0, url: id });
}
`
  );
  fs.writeFileSync(
    path.join(PACK_SRC, 'config.json'),
    JSON.stringify({
      sites: [{ key: 'e2e_local_js', name: '本地JS演示', type: 3, api: './js/demo.js', searchable: 1, quickSearch: 1 }],
    })
  );
  execFileSync('zip', ['-r', '-q', PACK_ZIP, '.'], { cwd: PACK_SRC });
}

const checks = {};
const pageErrors = [];
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
});

const importedRepoIds = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));

  // 1) 登录
  await page.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await page.fill('input[placeholder*="用户名"], input[name="username"], input[type="text"]', USER);
  await page.fill('input[type="password"]', PASSWORD);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }),
    page.click('button[type="submit"]'),
  ]);
  checks.login_ok = true;

  // 2) 空壳校验
  await page.goto(BASE + '/sources', { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  const emptyText = await page.textContent('body');
  assert.ok(emptyText.includes('当前为空壳状态'), 'expected empty shell message on /sources');
  checks.empty_shell_sources = true;

  // 3) 后台导入（可选线上多仓 + 本地演示包）
  await page.goto(BASE + '/admin', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  if (DEMO_REPO) {
    const urlInput = page.locator('input[placeholder*="仓库 URL"]');
    await urlInput.waitFor({ state: 'visible', timeout: 10000 });
    await urlInput.fill(DEMO_REPO);
    await page.click('button:has-text("导入网址")');
    await page.waitForSelector('text=已导入多仓', { timeout: 30000 });
  }

  buildLocalZipPack();
  await page.setInputFiles('input[type="file"]', PACK_ZIP);
  await page.waitForSelector('text=已导入本地包', { timeout: 15000 });
  await page.screenshot({ path: shot('01-admin-tvbox.png'), fullPage: false });
  checks.admin_import_local_pack = true;

  const reposList = await page.evaluate(async () => (await fetch('/api/tvbox/repos')).json());
  for (const r of reposList.data || []) importedRepoIds.push(r.id);
  assert.ok(importedRepoIds.length >= 1, 'at least 1 repo imported');

  // 4) 站点浏览
  await page.goto(BASE + '/sources', { waitUntil: 'networkidle' });
  await page.waitForSelector('button:has-text("本地JS演示")', { timeout: 15000 });
  await page.click('button:has-text("本地JS演示")');
  await page.waitForSelector('text=本地包测试片', { timeout: 15000 });
  await page.screenshot({ path: shot('02-sources-grid.png'), fullPage: false });
  checks.sources_repo_and_posters = true;

  // 5) 详情多线路
  await Promise.all([
    page.waitForURL((u) => u.pathname.startsWith('/play'), { timeout: 15000 }),
    page.click('button:has-text("本地包测试片")'),
  ]);
  await page.waitForSelector('text=本地线路A', { timeout: 15000 });
  await page.waitForSelector('text=本地线路B', { timeout: 15000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: shot('03-play-lines.png'), fullPage: false });
  checks.play_page_multiline = true;

  // 6) 聚合搜索
  await page.goto(BASE + '/search?q=' + encodeURIComponent('本地'), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=本地包搜:本地', { timeout: 20000 });
  checks.unified_search_includes_tvbox = true;

  // 7) 清理回空壳
  await page.evaluate(async (ids) => {
    for (const id of ids) {
      await fetch('/api/tvbox/repos/' + encodeURIComponent(id), { method: 'DELETE' });
    }
  }, importedRepoIds);
  const afterRepos = await page.evaluate(async () => (await fetch('/api/tvbox/repos')).json());
  assert.equal((afterRepos.data || []).length, 0, 'repos must be cleaned back to 0');
  checks.cleaned_back_to_empty_shell = true;
} finally {
  await browser.close();
  fs.rmSync(PACK_SRC, { recursive: true, force: true });
  fs.rmSync(PACK_ZIP, { force: true });
}

checks.page_errors = pageErrors;
console.log(JSON.stringify(checks, null, 2));
assert.equal(pageErrors.length, 0, 'unexpected page errors: ' + pageErrors.join('; '));
console.log('E2E WEB VERIFICATION: PASS');
