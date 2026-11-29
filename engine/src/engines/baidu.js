'use strict';
// 百度网盘分享解析与直转播引擎（零第三方依赖）
// 1. 复用 data/panauth/baidu.json 已扫码保存的 BDUSS+STOKEN Cookie
// 2. 支持 王二小(Base64 {"a":"baidu","b":...})、摸鱼儿/无名 FishCloud(Base64 {"uk","shareid","fid","randsk","surl",...}) 及 pan.baidu.com/s/... 链接
// 3. 转存至个人网盘 /WebTV_Temp 后获取 M3U8 转码流畅流（或下载直链）播放，并自动清理旧临时文件

const panauth = require('../lib/panauth');

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const BAIDU_REFERER = 'https://pan.baidu.com/';
let lastCookie = '';
let runtimeCookies = {};
let cachedBdstoken = '';
let netdiskSessionReady = false;
let tempDirEnsured = false;
const transferredMap = new Map();

function parseCookiePairs(str) {
  const out = {};
  String(str || '').split(';').forEach(function (part) {
    const i = part.indexOf('=');
    if (i > 0) {
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k) out[k] = v;
    }
  });
  return out;
}

function mergeSetCookies(headers) {
  if (!headers) return;
  let arr = [];
  if (typeof headers.getSetCookie === 'function') arr = headers.getSetCookie();
  else {
    const sc = typeof headers.get === 'function' ? headers.get('set-cookie') : headers['set-cookie'];
    if (Array.isArray(sc)) arr = sc;
    else if (sc) arr = [sc];
  }
  arr.forEach(function (line) {
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) {
      const k = first.slice(0, eq).trim();
      const v = first.slice(eq + 1).trim();
      if (k) runtimeCookies[k] = v;
    }
  });
}

function getEffectiveCookie() {
  try {
    const rec = panauth.getCookie('baidu');
    const c = (rec && rec.cookie) ? String(rec.cookie).trim() : '';
    if (c !== lastCookie) {
      lastCookie = c;
      runtimeCookies = {};
      cachedBdstoken = '';
      netdiskSessionReady = false;
      tempDirEnsured = false;
      transferredMap.clear();
    }
    if (!c) return '';
    const merged = Object.assign(parseCookiePairs(c), runtimeCookies);
    return Object.keys(merged).map(function (k) { return k + '=' + merged[k]; }).join('; ');
  } catch (e) {
    return '';
  }
}

function tryParseJson(s) { try { return JSON.parse(String(s)); } catch (e) { return null; } }
function tryDecodeB64Json(s) {
  try {
    const clean = String(s || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(clean, 'base64').toString('utf8'));
  } catch (e) { return null; }
}

function mergeCookieStr(baseCookie, extraCookie) {
  const map = {};
  [baseCookie, extraCookie].forEach(function (src) {
    String(src || '').split(';').forEach(function (part) {
      const i = part.indexOf('=');
      if (i > 0) {
        const k = part.slice(0, i).trim();
        const v = part.slice(i + 1).trim();
        if (k) map[k] = v;
      }
    });
  });
  return Object.keys(map).map(function (k) { return k + '=' + map[k]; }).join('; ');
}

async function ensureNetdiskSession() {
  if (netdiskSessionReady && cachedBdstoken) return cachedBdstoken;
  const baseCk = getEffectiveCookie();
  if (!baseCk) throw Object.assign(new Error('百度网盘未登录'), { code: 'PAN_LOGIN_REQUIRED', status: 401 });

  // 通过 /disk/main 302 链路自动用 BDUSS+PTOKEN 换取 pan.baidu.com 专属 STOKEN / PANPSC（否则 /api/create 和 /share/transfer 会返回 errno=-6）
  let url = 'https://pan.baidu.com/disk/main';
  for (let hop = 0; hop < 8; hop++) {
    const r = await fetch(url, {
      headers: { Cookie: getEffectiveCookie(), Referer: BAIDU_REFERER, 'User-Agent': UA_PC },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000)
    });
    mergeSetCookies(r.headers);
    const loc = r.headers.get('location');
    if (!loc || r.status < 300 || r.status >= 400) {
      if (r.status === 200) {
        const html = await r.text().catch(() => '');
        const m = html.match(/"bdstoken"\s*:\s*"([a-zA-Z0-9]{16,64})"/);
        if (m && m[1]) cachedBdstoken = m[1];
      }
      break;
    }
    url = new URL(loc, url).toString();
  }

  if (!cachedBdstoken) {
    const ls = await fetch('https://pan.baidu.com/api/loginStatus?clienttype=0&app_id=250528&web=1', {
      headers: { Cookie: getEffectiveCookie(), Referer: BAIDU_REFERER, 'User-Agent': UA_PC },
      signal: AbortSignal.timeout(10000)
    });
    mergeSetCookies(ls.headers);
    const lj = await ls.json().catch(() => ({}));
    if (lj && lj.errno === -6) {
      throw Object.assign(new Error('百度网盘登录已过期，请重新扫码'), { code: 'PAN_LOGIN_REQUIRED', status: 401 });
    }
    const apiTok = lj && lj.login_info && lj.login_info.bdstoken;
    if (apiTok) cachedBdstoken = String(apiTok);
  }
  if (!cachedBdstoken) {
    throw Object.assign(new Error('未获取到百度 bdstoken'), { code: 'UPSTREAM_ERROR' });
  }
  netdiskSessionReady = true;
  return cachedBdstoken;
}

async function getBdstoken() {
  return await ensureNetdiskSession();
}

async function ensureTempDir(bdstoken) {
  if (tempDirEnsured) return;
  const ck = getEffectiveCookie();
  const listResp = await fetch('https://pan.baidu.com/api/list?dir=%2FWebTV_Temp&num=50&page=1&web=1&app_id=250528&clienttype=0', {
    headers: { Cookie: ck, Referer: BAIDU_REFERER, 'User-Agent': UA_PC },
    signal: AbortSignal.timeout(10000)
  });
  const lj = await listResp.json().catch(() => ({}));
  if (lj && lj.errno === 0) {
    tempDirEnsured = true;
    return;
  }
  const body = 'path=' + encodeURIComponent('/WebTV_Temp') + '&isdir=1&block_list=%5B%5D';
  await fetch('https://pan.baidu.com/api/create?a=commit&channel=chunlei&web=1&app_id=250528&bdstoken=' + encodeURIComponent(bdstoken) + '&clienttype=0', {
    method: 'POST',
    headers: { Cookie: ck, Referer: BAIDU_REFERER, 'User-Agent': UA_PC, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body,
    signal: AbortSignal.timeout(10000)
  });
  tempDirEnsured = true;
}

async function cleanupTempDir(bdstoken) {
  try {
    const ck = getEffectiveCookie();
    const lr = await fetch('https://pan.baidu.com/api/list?dir=%2FWebTV_Temp&order=time&desc=1&num=100&page=1&web=1&app_id=250528&clienttype=0', {
      headers: { Cookie: ck, Referer: BAIDU_REFERER, 'User-Agent': UA_PC },
      signal: AbortSignal.timeout(8000)
    });
    const lj = await lr.json().catch(() => ({}));
    const list = (lj && lj.list) || [];
    if (list.length <= 20) return;
    const paths = list.slice(20).map(function (f) { return f.path; }).filter(Boolean);
    if (!paths.length) return;
    const body = 'filelist=' + encodeURIComponent(JSON.stringify(paths));
    await fetch('https://pan.baidu.com/api/filemanager?opera=delete&async=0&onnest=fail&channel=chunlei&web=1&app_id=250528&bdstoken=' + encodeURIComponent(bdstoken) + '&clienttype=0', {
      method: 'POST',
      headers: { Cookie: ck, Referer: BAIDU_REFERER, 'User-Agent': UA_PC, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body,
      signal: AbortSignal.timeout(8000)
    });
  } catch (e) {}
}

async function resolveShareSurlCookie(surl, pwd) {
  if (!surl) return '';
  const cleanSurl = String(surl).replace(/^1/, '');
  const u = 'https://pan.baidu.com/share/verify?surl=' + encodeURIComponent(cleanSurl) + '&channel=chunlei&web=1&app_id=250528&clienttype=0';
  const r = await fetch(u, {
    method: 'POST',
    headers: { Cookie: getEffectiveCookie(), Referer: 'https://pan.baidu.com/share/init?surl=' + cleanSurl, 'User-Agent': UA_PC, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'pwd=' + encodeURIComponent(pwd || ''),
    signal: AbortSignal.timeout(10000)
  });
  const j = await r.json().catch(() => ({}));
  if (j && j.randsk) return 'BDCLND=' + encodeURIComponent(j.randsk);
  return '';
}

async function transferToTemp(payload) {
  const cacheKey = String(payload.shareid || payload.surl || '') + '|' + String(payload.fid || '');
  if (transferredMap.has(cacheKey)) return transferredMap.get(cacheKey);

  const bdstoken = await getBdstoken();
  await ensureTempDir(bdstoken);

  let extraCk = payload.share_cookie || (payload.randsk ? ('BDCLND=' + payload.randsk) : '');
  if (!extraCk && payload.surl && payload.pwd) {
    extraCk = await resolveShareSurlCookie(payload.surl, payload.pwd);
  }
  const transferCookie = mergeCookieStr(getEffectiveCookie(), extraCk);
  const transferUrl =
    'https://pan.baidu.com/share/transfer?shareid=' + encodeURIComponent(payload.shareid) +
    '&from=' + encodeURIComponent(payload.uk) +
    '&ondup=overwrite&async=0&channel=chunlei&web=1&app_id=250528&bdstoken=' + encodeURIComponent(bdstoken) +
    '&clienttype=0';
  const formBody = 'fsidlist=' + encodeURIComponent('[' + payload.fid + ']') + '&path=' + encodeURIComponent('/WebTV_Temp');

  const tr = await fetch(transferUrl, {
    method: 'POST',
    headers: {
      Cookie: transferCookie,
      Referer: payload.surl ? ('https://pan.baidu.com/s/1' + String(payload.surl).replace(/^1/, '')) : BAIDU_REFERER,
      'User-Agent': UA_PC,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: formBody,
    signal: AbortSignal.timeout(12000)
  });
  const tj = await tr.json().catch(() => ({}));
  let savedPath = '';
  if (tj && tj.extra && Array.isArray(tj.extra.list) && tj.extra.list[0] && tj.extra.list[0].to) {
    savedPath = String(tj.extra.list[0].to);
  } else if (tj && Array.isArray(tj.info) && tj.info[0] && tj.info[0].path) {
    savedPath = String(tj.info[0].path);
  }
  if (!savedPath && (tj.errno === 0 || tj.errno === 12 || /已转存|已存在|exist/i.test(String(tj.show_msg || tj.errmsg || '')))) {
    const lr = await fetch('https://pan.baidu.com/api/list?dir=%2FWebTV_Temp&order=time&desc=1&num=100&page=1&web=1&app_id=250528&clienttype=0', {
      headers: { Cookie: getEffectiveCookie(), Referer: BAIDU_REFERER, 'User-Agent': UA_PC },
      signal: AbortSignal.timeout(10000)
    });
    const lj = await lr.json().catch(() => ({}));
    const list = (lj && lj.list) || [];
    const fn = String(payload.file_name || '');
    const hit = (fn && (list.find(function (x) { return x.server_filename === fn; }) || list.find(function (x) { return String(x.server_filename || '').includes(fn) || fn.includes(String(x.server_filename || '')); }))) || list[0];
    if (hit && hit.path) savedPath = String(hit.path);
  }
  if (!savedPath && /已转存|已存在|exist/i.test(String(tj.show_msg || tj.errmsg || ''))) {
    const retryUrl = transferUrl.replace('ondup=overwrite', 'ondup=newcopy');
    const tr2 = await fetch(retryUrl, {
      method: 'POST',
      headers: {
        Cookie: transferCookie,
        Referer: payload.surl ? ('https://pan.baidu.com/s/1' + String(payload.surl).replace(/^1/, '')) : BAIDU_REFERER,
        'User-Agent': UA_PC,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: formBody,
      signal: AbortSignal.timeout(12000)
    });
    const tj2 = await tr2.json().catch(() => ({}));
    if (tj2 && tj2.extra && Array.isArray(tj2.extra.list) && tj2.extra.list[0] && tj2.extra.list[0].to) {
      savedPath = String(tj2.extra.list[0].to);
    } else if (tj2 && Array.isArray(tj2.info) && tj2.info[0] && tj2.info[0].path) {
      savedPath = String(tj2.info[0].path);
    }
  }
  if (!savedPath) {
    throw Object.assign(new Error(tj.show_msg || tj.errmsg || ('百度分享转存失败 errno=' + (tj.errno ?? '?'))), { code: 'UPSTREAM_ERROR' });
  }
  if (transferredMap.size > 300) transferredMap.clear();
  transferredMap.set(cacheKey, savedPath);
  setImmediate(function () { cleanupTempDir(bdstoken); });
  return savedPath;
}

function extractBaiduFilePayload(rawUrl, flag) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  const flagStr = String(flag || '');
  const isBaiduFlag = /百度|baidu/i.test(flagStr);

  if (/^[A-Za-z0-9+/=_-]{40,}$/.test(s)) {
    const j = tryDecodeB64Json(s);
    if (!j) return null;
    // 格式 A: {"a":"baidu","b":"{\"a\":fid,\"b\":name,\"c\":uk,\"d\":shareid,\"e\":surl,\"f\":pwd,\"g\":cookie}"}
    if (String(j.a || '').toLowerCase() === 'baidu' && j.b) {
      const inner = typeof j.b === 'string' ? tryParseJson(j.b) : j.b;
      if (inner && inner.a && inner.c && inner.d) {
        return {
          fid: String(inner.a),
          file_name: String(inner.b || ''),
          uk: String(inner.c),
          shareid: String(inner.d),
          surl: String(inner.e || ''),
          pwd: String(inner.f || ''),
          share_cookie: String(inner.g || '')
        };
      }
    }
    // 格式 B: FishCloud {"uk","shareid","fid","randsk","surl","share_cookie","pname"}
    if (j.uk && j.shareid && j.fid && (isBaiduFlag || /pan\.baidu\.com/i.test(String(j.share_url || '')) || j.randsk)) {
      return {
        fid: String(j.fid),
        file_name: String(j.pname || ''),
        uk: String(j.uk),
        shareid: String(j.shareid),
        surl: String(j.surl || ''),
        randsk: String(j.randsk || ''),
        share_cookie: String(j.share_cookie || '')
      };
    }
  }
  // 格式 C: 多多/玩偶 +++ 分隔: <shareid>+++<fid>+++<randsk>+++<uk>+++<idx>+++<name>
  if (s.indexOf('+++') > 0) {
    const p = s.split('+++');
    if (p.length >= 4 && /^\d{6,}$/.test(p[0]) && /^\d{6,}$/.test(p[1]) && /^\d{6,}$/.test(p[3])) {
      return {
        fid: String(p[1]),
        file_name: String(p[5] || ''),
        uk: String(p[3]),
        shareid: String(p[0]),
        surl: '',
        randsk: String(p[2] || ''),
        share_cookie: p[2] ? ('BDCLND=' + p[2]) : ''
      };
    }
  }
  // 格式 D: 明文 JSON FishCloud {"uk","shareid","fid"}
  if (s[0] === '{') {
    const j = tryParseJson(s);
    if (j && j.uk && j.shareid && j.fid && (isBaiduFlag || /pan\.baidu\.com/i.test(String(j.share_url || '')) || j.randsk)) {
      return {
        fid: String(j.fid),
        file_name: String(j.pname || ''),
        uk: String(j.uk),
        shareid: String(j.shareid),
        surl: String(j.surl || ''),
        randsk: String(j.randsk || ''),
        share_cookie: String(j.share_cookie || '')
      };
    }
  }
  return null;
}

async function playBaiduFilePayload(payload, siteKey, vodId, chosenFlag, epIdx, available) {
  const ck = getEffectiveCookie();
  if (!ck) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: '', type: 'proxy', headers: {}, play_url: '',
      parse: 'pan_login', pan_provider: 'baidu', pan_state: 'need_login', engine: 'baidu'
    };
  }
  const savedPath = await transferToTemp(payload);
  const activeCk = getEffectiveCookie();
  const profiles = ['M3U8_AUTO_1080', 'M3U8_AUTO_720', 'M3U8_AUTO_480', 'M3U8_AUTO_360'];
  const hdrs = { Cookie: activeCk, Referer: BAIDU_REFERER, 'User-Agent': UA_PC };
  for (const prof of profiles) {
    const u = 'https://pan.baidu.com/api/streaming?path=' + encodeURIComponent(savedPath) +
      '&app_id=250528&clienttype=0&type=' + prof + '&vip=2';
    try {
      const r = await fetch(u, { headers: hdrs, signal: AbortSignal.timeout(8000) });
      const txt = await r.text();
      if (r.ok && /^\s*#EXTM3U/.test(txt)) {
        return {
          site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
          url: u, type: 'm3u8', headers: { Referer: BAIDU_REFERER, 'User-Agent': UA_PC },
          play_url: '', parse: 0, engine: 'baidu',
          selected_src: chosenFlag, available_srcs: available || []
        };
      }
    } catch (e) {}
  }

  // 回退获取文件 dlink 下载流
  try {
    const bdstoken = await getBdstoken();
    const listResp = await fetch('https://pan.baidu.com/api/list?dir=' + encodeURIComponent('/WebTV_Temp') + '&num=30&page=1&web=1&app_id=250528&clienttype=0', {
      headers: hdrs, signal: AbortSignal.timeout(8000)
    });
    const lj = await listResp.json().catch(() => ({}));
    const item = (lj.list || []).find(function (f) { return f.path === savedPath; });
    if (item && item.fs_id) {
      const mr = await fetch('https://pan.baidu.com/api/filemetas?dlink=1&target=' + encodeURIComponent(JSON.stringify([savedPath])) + '&bdstoken=' + encodeURIComponent(bdstoken) + '&app_id=250528&clienttype=0&web=1', {
        headers: hdrs, signal: AbortSignal.timeout(8000)
      });
      const mj = await mr.json().catch(() => ({}));
      const dlink = mj && mj.info && mj.info[0] && mj.info[0].dlink;
      if (dlink) {
        return {
          site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
          url: dlink, type: 'mp4', headers: { 'User-Agent': 'netdisk;P2SP;3.0.0.10' },
          play_url: '', parse: 0, engine: 'baidu',
          selected_src: chosenFlag, available_srcs: available || []
        };
      }
    }
  } catch (e) {}

  throw Object.assign(new Error('百度网盘无法获取可播流地址（可能受限于分享失效或非会员流控）'), { code: 'UPSTREAM_ERROR' });
}

module.exports = {
  UA_PC,
  getEffectiveCookie,
  extractBaiduFilePayload,
  playBaiduFilePayload
};
