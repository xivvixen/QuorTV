'use strict';
/**
 * 轻量网页视频嗅探器（服务于仅返回 HTML 播放页的 TVBox 爬虫，如 异世界动漫 / 央视少儿 / 旺旺 / 海纳 / 巴士动漫等）：
 *  - Stage 1（纯 HTTP，<1s，零浏览器）：
 *      1) CCTV / CNTV 官方页提取 guid -> vdn.apps.cntv.cn 直出 hls_url
 *      2) 通用 HTML 提取 player_aaaa / <video src> / 脚本内直链 .m3u8/.mp4
 *  - Stage 2（无头 Chromium + playwright-core 兜底，可选依赖）：
 *      自动复用单个 Chromium 实例（并发上限 2、单页 9s 超时、60s 空闲自动退出），
 *      拦截首个真实 .m3u8 / .mp4 / .flv / mpegurl 请求即刻返回并关闭页面。
 *  - 若运行环境未安装 playwright-core 或 Chromium，自动优雅降级仅跑 Stage 1，不影响引擎启动与 CI。
 */

const fs = require('node:fs');

const DEFAULT_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
const MAX_CONCURRENT_PAGES = 2;
const PAGE_TIMEOUT_MS = 9000;
const BROWSER_IDLE_MS = 5 * 60 * 1000;

const MEDIA_URL_RE = /\.(m3u8|mp4|flv|mkv|webm)(\?|#|$)/i;
const IGNORE_URL_RE = /(?:google-analytics|googletagmanager|doubleclick|hm\.baidu\.com|cnzz\.com|51\.la|clarity\.ms|sentry\.io|\.(?:png|jpe?g|gif|webp|svg|ico|woff2?|ttf|css|js)(?:\?|#|$))/i;

const cache = new Map();
let playwrightMod = undefined;
let browserPromise = null;
let browserIdleTimer = null;
let activePages = 0;
const waitQueue = [];

function getCached(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.exp) {
    cache.delete(key);
    return undefined;
  }
  return hit.val;
}

function setCached(key, val) {
  if (cache.size >= CACHE_MAX) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, { val: val, exp: Date.now() + CACHE_TTL_MS });
}

function loadPlaywright() {
  if (playwrightMod !== undefined) return playwrightMod;
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    '/usr/local/lib/node_modules/playwright-core',
    '/root/dsh/node_modules/playwright-core'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      playwrightMod = require(p);
      return playwrightMod;
    } catch (_) {}
  }
  playwrightMod = null;
  return null;
}

function findChromiumExecutable() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    process.env.CHROME_PATH,
    '/opt/playwright-browsers/chromium-1223/chrome-linux64/chrome',
    '/opt/chromium/chrome-linux/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) {}
  }
  return undefined;
}

function scheduleBrowserIdleClose() {
  if (browserIdleTimer) clearTimeout(browserIdleTimer);
  browserIdleTimer = setTimeout(async () => {
    if (activePages > 0 || !browserPromise) return;
    const bp = browserPromise;
    browserPromise = null;
    try {
      const b = await bp;
      await b.close();
    } catch (_) {}
  }, BROWSER_IDLE_MS);
  if (browserIdleTimer.unref) browserIdleTimer.unref();
}

async function getBrowser() {
  const pw = loadPlaywright();
  if (!pw || !pw.chromium) return null;
  if (browserPromise) {
    try {
      const b = await browserPromise;
      if (b && b.isConnected()) return b;
    } catch (_) {}
    browserPromise = null;
  }
  const executablePath = findChromiumExecutable();
  browserPromise = pw.chromium
    .launch({
      headless: true,
      executablePath: executablePath,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-blink-features=AutomationControlled'
      ]
    })
    .catch((err) => {
      browserPromise = null;
      throw err;
    });
  return await browserPromise;
}

async function acquireSlot() {
  if (activePages < MAX_CONCURRENT_PAGES) {
    activePages++;
    return;
  }
  await new Promise((resolve) => waitQueue.push(resolve));
  activePages++;
}

function releaseSlot() {
  activePages = Math.max(0, activePages - 1);
  const next = waitQueue.shift();
  if (next) next();
  else scheduleBrowserIdleClose();
}

async function tryFastHttpSniff(pageUrl, headers) {
  const ua = (headers && (headers['User-Agent'] || headers['user-agent'])) || DEFAULT_UA;
  const referer = (headers && (headers.Referer || headers.referer)) || '';
  const reqHeaders = { 'User-Agent': ua, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };
  if (referer) reqHeaders.Referer = referer;

  let html = '';
  let finalUrl = pageUrl;
  try {
    const resp = await fetch(pageUrl, {
      headers: reqHeaders,
      redirect: 'follow',
      signal: AbortSignal.timeout(6000)
    });
    if (!resp.ok) return null;
    finalUrl = resp.url || pageUrl;
    const ct = String(resp.headers.get('content-type') || '').toLowerCase();
    if (/mpegurl|video\/|dash\+xml/i.test(ct)) {
      return { url: finalUrl, headers: { 'User-Agent': ua } };
    }
    html = await resp.text();
  } catch (_) {
    return null;
  }
  if (!html) return null;

  // 1) CCTV / CNTV 官方页面直解
  if (/(?:cctv|cntv)\.(?:com|cn)/i.test(finalUrl)) {
    const gm = html.match(/(?:var\s+guid|itemguid|videoCenterId)\s*[=:]\s*["']([0-9a-f]{24,40})["']/i);
    if (gm && gm[1]) {
      try {
        const apiResp = await fetch(
          'https://vdn.apps.cntv.cn/api/getHttpVideoInfo.do?pid=' + encodeURIComponent(gm[1]),
          { headers: { 'User-Agent': ua, Referer: 'https://tv.cctv.com/' }, signal: AbortSignal.timeout(6000) }
        );
        const info = await apiResp.json();
        const hls =
          (info && info.hls_url) ||
          (info && info.manifest && (info.manifest.hls_h5e_url || info.manifest.hls_enc2_url)) ||
          '';
        if (hls && /^https?:\/\//i.test(hls)) {
          return {
            url: hls.trim(),
            headers: { 'User-Agent': ua, Referer: 'https://tv.cctv.com/' }
          };
        }
      } catch (_) {}
    }
  }

  // 2) MacCMS player_aaaa 内直接带 http(s)://...m3u8|mp4
  const pa = html.match(/player_aaaa\s*=\s*(\{[\s\S]{10,2000}?\})/);
  if (pa && pa[1]) {
    try {
      const obj = JSON.parse(pa[1]);
      let u = String(obj.url || '').trim();
      if (obj.encrypt === 1) u = decodeURIComponent(u);
      else if (obj.encrypt === 2) u = decodeURIComponent(Buffer.from(u, 'base64').toString('utf8'));
      if (/^https?:\/\//i.test(u) && MEDIA_URL_RE.test(u) && !IGNORE_URL_RE.test(u)) {
        return { url: u, headers: { 'User-Agent': ua, Referer: finalUrl } };
      }
    } catch (_) {}
  }

  // 3) 页面内直链 .m3u8 / <video src>
  const directRe = /(?:https?:\/\/[^"'\s<>\\]+\.m3u8(?:\?[^"'\s<>\\]*)?)/gi;
  let m;
  while ((m = directRe.exec(html))) {
    const cand = m[0].replace(/\\\//g, '/').trim();
    if (!IGNORE_URL_RE.test(cand)) {
      return { url: cand, headers: { 'User-Agent': ua, Referer: finalUrl } };
    }
  }

  const videoSrc = html.match(/<(?:video|source)[^>]+src=["'](https?:\/\/[^"']+\.(?:mp4|m3u8)[^"']*)["']/i);
  if (videoSrc && videoSrc[1] && !IGNORE_URL_RE.test(videoSrc[1])) {
    return { url: videoSrc[1], headers: { 'User-Agent': ua, Referer: finalUrl } };
  }

  return null;
}

async function tryPlaywrightSniff(pageUrl, headers) {
  let browser;
  try {
    browser = await getBrowser();
  } catch (_) {
    return null;
  }
  if (!browser) return null;

  await acquireSlot();
  let context = null;
  let page = null;
  try {
    const ua = (headers && (headers['User-Agent'] || headers['user-agent'])) || DEFAULT_UA;
    context = await browser.newContext({
      userAgent: ua,
      ignoreHTTPSErrors: true,
      viewport: { width: 1280, height: 720 }
    });
    page = await context.newPage();

    let found = null;
    let resolveFound;
    const foundPromise = new Promise((res) => { resolveFound = res; });

    const acceptCandidate = (candUrl, reqHeaders) => {
      if (found || !candUrl || !/^https?:\/\//i.test(candUrl)) return;
      if (IGNORE_URL_RE.test(candUrl)) return;
      const ref = (reqHeaders && (reqHeaders.referer || reqHeaders.Referer)) || pageUrl;
      found = {
        url: candUrl,
        headers: { 'User-Agent': ua, Referer: ref }
      };
      resolveFound(found);
    };

    await page.route('**/*', (route) => {
      const req = route.request();
      const rt = req.resourceType();
      const u = req.url();
      if (MEDIA_URL_RE.test(u) && !IGNORE_URL_RE.test(u)) {
        acceptCandidate(u, req.headers());
        return route.abort().catch(() => {});
      }
      if (rt === 'image' || rt === 'font' || rt === 'stylesheet') {
        return route.abort().catch(() => {});
      }
      return route.continue().catch(() => {});
    });

    page.on('response', (resp) => {
      if (found) return;
      const u = resp.url();
      const ct = String(resp.headers()['content-type'] || '').toLowerCase();
      if (
        (MEDIA_URL_RE.test(u) || /mpegurl|video\/mp4|video\/x-flv|dash\+xml/i.test(ct)) &&
        !IGNORE_URL_RE.test(u) &&
        resp.status() >= 200 &&
        resp.status() < 400
      ) {
        acceptCandidate(u, resp.request().headers());
      }
    });

    const extraHeaders = {};
    if (headers && (headers.Referer || headers.referer)) {
      extraHeaders.Referer = headers.Referer || headers.referer;
    }
    if (Object.keys(extraHeaders).length) {
      await page.setExtraHTTPHeaders(extraHeaders);
    }

    page
      .goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS })
      .catch(() => null);

    const timerPromise = new Promise((res) => setTimeout(() => res(null), PAGE_TIMEOUT_MS));
    await Promise.race([foundPromise, timerPromise]);
    return found;
  } catch (_) {
    return null;
  } finally {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    releaseSlot();
  }
}

async function sniff(pageUrl, headers) {
  const cleanUrl = String(pageUrl || '').trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return null;
  const cached = getCached(cleanUrl);
  if (cached !== undefined) return cached;

  let res = await tryFastHttpSniff(cleanUrl, headers);
  if (!res) {
    res = await tryPlaywrightSniff(cleanUrl, headers);
  }
  setCached(cleanUrl, res || null);
  return res || null;
}

function shouldSniffPlayUrl(url, parseFlag) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (/^\/api\/tvbox\//i.test(url)) return false;
  if (/\.(m3u8?|mp4|mkv|flv|ts|mov|webm|mpd)(\?|#|$)/i.test(url)) return false;
  if (Number(parseFlag) === 1) return true;
  return (
    /\.(?:s?html?|php|aspx?)(\?|#|$)/i.test(url) ||
    /\/(?:vod\/play|play|v_show|x\/cover|lvdetail)\//i.test(url) ||
    /(?:cctv\.com|cntv\.cn|iqiyi\.com|v\.qq\.com|youku\.com|mgtv\.com|douyin\.com)/i.test(url)
  );
}

async function close() {
  if (browserIdleTimer) {
    clearTimeout(browserIdleTimer);
    browserIdleTimer = null;
  }
  if (browserPromise) {
    const bp = browserPromise;
    browserPromise = null;
    try {
      const b = await bp;
      await b.close();
    } catch (_) {}
  }
}

module.exports = { sniff, shouldSniffPlayUrl, close };
