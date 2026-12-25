'use strict';
// 内置夸克网盘直连 & 夸克分享链接通用解析引擎（零第三方依赖）
// 1. 通过 data/panauth/quark.json 的登录 Cookie 调 drive-pc.quark.cn 浏览/搜索/播放本人网盘视频
// 2. 自动合并 v2/play / download 返回的 __puus / Video-Auth Set-Cookie 供代理绕过 CDN 412
// 3. MKV 等非浏览器原生封装标记 remux:'mp4' 交给 /api/proxy/remux 无损转封装为 fragmented MP4
// 4. 自动接管所有网盘搜索站（kkso/gugeso/zhuiju-us/pansou 等）返回的 pan.quark.cn/s/... 分享链

const panauth = require('../lib/panauth');

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 ' +
  'Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch';

const QUARK_REFERER = 'https://pan.quark.cn/';
const DRIVE_BASE = 'https://drive-pc.quark.cn/1/clouddrive';
const VIDEO_EXT_RE = /\.(mp4|mkv|ts|mov|avi|flv|m4v|webm|rmvb|wmv)$/i;

let lastBaseCookie = '';
let runtimeCookies = {};
let cachedTempFid = '';
const fileMetaCache = new Map();
const shareDetailCache = new Map();
const shareSavedMap = new Map();
const expandedDetailCache = new Map();

function getBaseCookie() {
  try {
    const rec = panauth.getCookie('quark');
    const c = (rec && rec.cookie) ? String(rec.cookie).trim() : '';
    if (c !== lastBaseCookie) {
      lastBaseCookie = c;
      runtimeCookies = {};
      cachedTempFid = '';
      shareDetailCache.clear();
      shareSavedMap.clear();
      expandedDetailCache.clear();
    }
    return c;
  } catch (e) {
    return '';
  }
}

function parseCookiePairs(str) {
  const out = {};
  String(str || '').split(';').forEach(function (part) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (k) out[k] = v;
    }
  });
  return out;
}

function mergeSetCookies(headers) {
  if (!headers) return;
  let arr = [];
  if (typeof headers.getSetCookie === 'function') {
    arr = headers.getSetCookie();
  } else {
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
  const base = getBaseCookie();
  if (!base) return '';
  const merged = Object.assign(parseCookiePairs(base), runtimeCookies);
  return Object.keys(merged).map(function (k) { return k + '=' + merged[k]; }).join('; ');
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + 'GB';
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(0) + 'MB';
  return Math.max(1, Math.round(n / 1024)) + 'KB';
}

function cacheItem(f) {
  if (!f || !f.fid) return;
  if (fileMetaCache.size > 3000) {
    const firstKey = fileMetaCache.keys().next().value;
    if (firstKey) fileMetaCache.delete(firstKey);
  }
  fileMetaCache.set(String(f.fid), {
    fid: String(f.fid),
    file_name: String(f.file_name || f.fid),
    dir: !!f.dir,
    category: Number(f.category) || 0,
    size: Number(f.size) || 0,
    pdir_fid: String(f.pdir_fid || '0'),
    pic: String(f.preview_url || f.big_thumbnail || '')
  });
}

function isVideoItem(f) {
  if (!f || f.dir) return false;
  if (Number(f.category) === 1) return true;
  return VIDEO_EXT_RE.test(String(f.file_name || ''));
}

function toVod(f) {
  cacheItem(f);
  const isDir = !!f.dir;
  const pic = f.preview_url || f.big_thumbnail || '';
  return {
    vod_id: (isDir ? 'dir:' : 'file:') + String(f.fid),
    vod_name: String(f.file_name || f.fid),
    vod_pic: pic,
    vod_remarks: isDir ? '文件夹' : (fmtSize(f.size) || '视频'),
    is_dir: isDir
  };
}

async function qFetch(urlPath, opt) {
  opt = opt || {};
  const cookie = getEffectiveCookie();
  if (!cookie) {
    throw Object.assign(new Error('夸克网盘未登录，请先到设置页扫码登录'), { code: 'PAN_LOGIN_REQUIRED', status: 401 });
  }
  const timeout = opt.timeout || 15000;
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, timeout);
  try {
    const headers = Object.assign({
      Cookie: cookie,
      Referer: QUARK_REFERER,
      Origin: 'https://pan.quark.cn',
      'User-Agent': UA_PC,
      Accept: 'application/json, text/plain, */*'
    }, opt.headers || {});
    const fetchOpt = {
      method: opt.method || 'GET',
      headers: headers,
      signal: ctrl.signal
    };
    if (opt.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchOpt.body = typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body);
    }
    const resp = await fetch(DRIVE_BASE + urlPath, fetchOpt);
    mergeSetCookies(resp.headers);
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    if (!json) {
      throw Object.assign(new Error('夸克接口返回非 JSON: HTTP ' + resp.status), { code: 'UPSTREAM_ERROR', status: resp.status });
    }
    if (resp.status === 401 || json.code === 31001 || json.code === 31002) {
      throw Object.assign(new Error('夸克登录已失效，请到设置页重新扫码'), { code: 'PAN_LOGIN_REQUIRED', status: 401 });
    }
    if (resp.status >= 400 || (json.code !== undefined && json.code !== 0 && json.status !== 200)) {
      throw Object.assign(new Error(json.message || ('夸克接口异常 HTTP ' + resp.status + ' code=' + json.code)), {
        code: 'UPSTREAM_ERROR',
        status: resp.status,
        qcode: json.code
      });
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/* ============================================================ 基础网盘目录/播放 === */

async function home() {
  if (!getEffectiveCookie()) {
    return {
      class: [{ type_id: 'video', type_name: '请先到设置页扫码登录夸克' }],
      list: [],
      filters: {}
    };
  }
  const [sortRes, videoRes] = await Promise.all([
    qFetch('/file/sort?pr=ucpro&fr=pc&pdir_fid=0&_page=1&_size=40&_fetch_total=1&_sort=file_type:asc,file_name:asc'),
    qFetch('/file/category?pr=ucpro&fr=pc&cat=video&_page=1&_size=30&_fetch_total=1&_sort=updated_at:desc')
  ]);
  const rootItems = (sortRes.data && sortRes.data.list) || [];
  const videos = (videoRes.data && videoRes.data.list) || [];
  const classes = [
    { type_id: 'video', type_name: '全部视频' },
    { type_id: 'dir:0', type_name: '网盘根目录' }
  ];
  rootItems.forEach(function (f) {
    cacheItem(f);
    if (f.dir && f.file_name !== 'WebTV_Temp') {
      classes.push({ type_id: 'dir:' + String(f.fid), type_name: String(f.file_name || '文件夹') });
    }
  });
  return {
    class: classes,
    list: videos.map(toVod),
    filters: {}
  };
}

async function category(site, args) {
  if (!getEffectiveCookie()) {
    return { page: 1, pagecount: 1, total: 0, limit: 30, list: [] };
  }
  const tid = String((args && args.tid) || 'video');
  const page = Math.max(1, Number(args && args.page) || 1);
  const size = 30;
  let j;
  if (tid.indexOf('dir:') === 0) {
    const pdir = tid.slice(4) || '0';
    j = await qFetch('/file/sort?pr=ucpro&fr=pc&pdir_fid=' + encodeURIComponent(pdir) +
      '&_page=' + page + '&_size=' + size + '&_fetch_total=1&_sort=file_type:asc,file_name:asc');
    const raw = (j.data && j.data.list) || [];
    const list = raw.filter(function (f) { return f.dir || isVideoItem(f); }).map(toVod);
    const total = (j.metadata && Number(j.metadata._total)) || list.length;
    return { page: page, pagecount: Math.max(1, Math.ceil(total / size)), total: total, limit: size, list: list };
  }
  j = await qFetch('/file/category?pr=ucpro&fr=pc&cat=video&_page=' + page +
    '&_size=' + size + '&_fetch_total=1&_sort=updated_at:desc');
  const list = ((j.data && j.data.list) || []).map(toVod);
  const total = (j.metadata && Number(j.metadata._total)) || list.length;
  return { page: page, pagecount: Math.max(1, Math.ceil(total / size)), total: total, limit: size, list: list };
}

async function search(site, wd) {
  if (!getEffectiveCookie() || !wd) return { list: [] };
  const j = await qFetch('/file/search?pr=ucpro&fr=pc&q=' + encodeURIComponent(String(wd)) +
    '&_page=1&_size=40&_fetch_total=1&_sort=file_type:asc,updated_at:desc');
  const raw = (j.data && j.data.list) || [];
  return {
    list: raw.filter(function (f) { return f.dir || isVideoItem(f); }).map(toVod)
  };
}

function buildQualityEpisodes(files) {
  const flags = {
    '夸克超清': [],
    '夸克高清': [],
    '夸克原画': []
  };
  files.forEach(function (f) {
    const name = String(f.file_name || f.fid);
    const fid = String(f.fid);
    flags['夸克超清'].push({ name: name, url: 'quark_play:' + fid + ':super', flag: '夸克超清' });
    flags['夸克高清'].push({ name: name, url: 'quark_play:' + fid + ':high', flag: '夸克高清' });
    flags['夸克原画'].push({ name: name, url: 'quark_dl:' + fid, flag: '夸克原画' });
  });
  return flags;
}

async function fetchSingleFileMeta(fid) {
  const cached = fileMetaCache.get(fid);
  if (cached) return cached;
  try {
    const j = await qFetch('/file/info?pr=ucpro&fr=pc&fids=' + encodeURIComponent(fid));
    const arr = Array.isArray(j.data) ? j.data : (j.data ? [j.data] : []);
    if (arr[0]) {
      cacheItem(arr[0]);
      return fileMetaCache.get(fid);
    }
  } catch (e) {}
  return { fid: fid, file_name: fid, dir: false, category: 1, size: 0, pic: '' };
}

async function detail(site, ids) {
  const rawId = String(ids || '').trim();
  const isDir = rawId.indexOf('dir:') === 0;
  const fid = rawId.replace(/^(dir|file):/, '');

  let files = [];
  let vodName = rawId;
  let vodPic = '';
  let vodRemarks = '';

  if (isDir) {
    const j = await qFetch('/file/sort?pr=ucpro&fr=pc&pdir_fid=' + encodeURIComponent(fid) +
      '&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc');
    const list = (j.data && j.data.list) || [];
    list.forEach(cacheItem);
    files = list.filter(isVideoItem);
    const dirMeta = fileMetaCache.get(fid);
    vodName = (dirMeta && dirMeta.file_name) || '网盘目录';
    vodPic = (files[0] && (files[0].preview_url || files[0].big_thumbnail)) || '';
    vodRemarks = files.length + ' 个视频';
  } else {
    const meta = await fetchSingleFileMeta(fid);
    files = [meta];
    vodName = meta.file_name || fid;
    vodPic = meta.pic || '';
    vodRemarks = fmtSize(meta.size) || '夸克网盘';
  }

  const bySrc = buildQualityEpisodes(files);
  const playFrom = ['夸克超清', '夸克高清', '夸克原画'];
  return {
    vod: {
      vod_id: rawId,
      vod_name: vodName,
      vod_pic: vodPic,
      vod_remarks: vodRemarks,
      vod_content: '夸克网盘直连播放（已自动注入扫码 Cookie；MKV 自动转封装为 MP4）'
    },
    play_from: playFrom,
    episodes: bySrc['夸克超清'],
    episodes_src: '夸克超清',
    episodes_by_src: bySrc,
    flags: bySrc
  };
}

function needRemuxFormat(fmt, urlStr, fileName) {
  const f = String(fmt || '').toLowerCase();
  if (f === 'm3u8') return false;
  if (f === 'mkv' || f === 'matroska' || f === 'avi' || f === 'flv' || f === 'ts' || f === 'rmvb' || f === 'wmv') return true;
  if (/\.mkv([?#]|$)/i.test(String(urlStr || '')) || /\.mkv$/i.test(String(fileName || ''))) return true;
  return false;
}

async function playFid(fid, targetRes, mode, siteKey, vodId, chosenFlag, epIdx, available, fileName) {
  const hdrs = { Referer: QUARK_REFERER, 'User-Agent': UA_PC };
  const meta = fileMetaCache.get(String(fid));
  const fName = fileName || (meta && meta.file_name) || '';

  if (mode === 'quark_dl') {
    const jd = await qFetch('/file/download?pr=ucpro&fr=pc', {
      method: 'POST',
      body: { fids: [fid] }
    });
    const url = (jd.data && jd.data[0] && jd.data[0].download_url) || '';
    if (!url) {
      throw Object.assign(new Error('夸克原画下载链接获取失败'), { code: 'UPSTREAM_ERROR' });
    }
    const isMkv = needRemuxFormat('', url, fName);
    return {
      site: siteKey || 'builtin_quark',
      vod_id: vodId,
      flag: chosenFlag,
      ep: String(epIdx),
      url: url,
      type: 'mp4',
      remux: isMkv ? 'mp4' : '',
      acodec: isMkv ? 'aac' : 'copy',
      headers: hdrs,
      play_url: '',
      parse: 0,
      engine: 'quark',
      selected_src: chosenFlag,
      selected_reason: 'requested',
      available_srcs: available
    };
  }

  const jp = await qFetch('/file/v2/play?pr=ucpro&fr=pc', {
    method: 'POST',
    body: { fid: fid, resolutions: 'normal,low,high,super,2k,4k', supports: 'fmp4,m3u8' }
  });
  const vlist = (jp.data && jp.data.video_list) || [];
  const valid = vlist.filter(function (v) { return v && v.video_info && v.video_info.url; });
  const order = [targetRes || 'super', 'super', 'high', 'low', 'normal', '2k', '4k'];

  // 先找 m3u8，再找 mp4，再接受 mkv/其他（自动走 /api/proxy/remux 转封装为 MP4）
  let pick = valid.find(function (v) { return v.resolution === targetRes && v.video_info.format === 'm3u8'; });
  for (let i = 0; i < order.length && !pick; i++) {
    pick = valid.find(function (v) { return v.resolution === order[i] && v.video_info.format === 'm3u8'; });
  }
  for (let i = 0; i < order.length && !pick; i++) {
    pick = valid.find(function (v) { return v.resolution === order[i] && v.video_info.format === 'mp4'; });
  }
  for (let i = 0; i < order.length && !pick; i++) {
    pick = valid.find(function (v) { return v.resolution === order[i]; });
  }
  if (!pick) pick = valid[0];
  if (!pick || !pick.video_info || !pick.video_info.url) {
    throw Object.assign(new Error('夸克播放地址不可用，请切换清晰度或重试'), { code: 'UPSTREAM_ERROR' });
  }

  const isMkvUrl = /\.mkv([?#]|$)/i.test(String(pick.video_info.url || ''));
  const fmt = String(pick.video_info.format || '').toLowerCase();
  const isM3u8 = fmt === 'm3u8';
  // v2/play 返回 format:'mp4' 时本身已由夸克云端转码为 MP4 流（即使原文件名是 .mkv），无需重复走 ffmpeg remux
  const needRemux = !isM3u8 && (fmt === 'mkv' || fmt === 'matroska' || isMkvUrl || (fmt !== 'mp4' && needRemuxFormat(fmt, pick.video_info.url, fName)));
  const audioCodec = String((pick.video_info.audio && pick.video_info.audio.codec) || '').toLowerCase();
  const acodec = (!audioCodec || /^(aac|mp3|mp4a)/i.test(audioCodec)) ? 'copy' : 'aac';

  const RES_LABELS = { '4k': '4K', '2k': '2K', super: '超清', high: '高清', low: '标清', normal: '流畅' };
  const RES_RANK = { '4k': 6, '2k': 5, super: 4, high: 3, low: 2, normal: 1 };
  const qualityMap = new Map();
  for (const v of valid) {
    const resId = String(v.resolution || '').toLowerCase();
    if (!resId) continue;
    const vi = v.video_info || {};
    const fmtItem = String(vi.format || '').toLowerCase();
    const score = fmtItem === 'm3u8' ? 3 : (fmtItem === 'mp4' ? 2 : 1);
    const prev = qualityMap.get(resId);
    if (!prev || score > prev._score) {
      qualityMap.set(resId, {
        id: resId,
        label: RES_LABELS[resId] || resId.toUpperCase(),
        width: Number(vi.width || v.width || 0) || 0,
        height: Number(vi.height || v.height || 0) || 0,
        url: vi.url,
        format: fmtItem,
        acodec: (!String((vi.audio && vi.audio.codec) || '').toLowerCase() || /^(aac|mp3|mp4a)/i.test(String((vi.audio && vi.audio.codec) || '').toLowerCase())) ? 'copy' : 'aac',
        _score: score,
        _rank: RES_RANK[resId] || 0
      });
    }
  }
  const qualities = Array.from(qualityMap.values())
    .sort(function (a, b) { return b._rank - a._rank; })
    .map(function (q) {
      const isMkvQ = /\.mkv([?#]|$)/i.test(String(q.url || ''));
      const isM3u8Q = q.format === 'm3u8';
      const needRemuxQ = !isM3u8Q && (q.format === 'mkv' || q.format === 'matroska' || isMkvQ || (q.format !== 'mp4' && needRemuxFormat(q.format, q.url, fName)));
      return {
        id: q.id,
        label: q.label,
        width: q.width,
        height: q.height,
        url: q.url,
        type: isM3u8Q ? 'm3u8' : 'mp4',
        remux: needRemuxQ ? 'mp4' : '',
        acodec: q.acodec,
        current: q.id === String(pick.resolution || '').toLowerCase()
      };
    });

  return {
    site: siteKey || 'builtin_quark',
    vod_id: vodId,
    flag: chosenFlag,
    ep: String(epIdx),
    url: pick.video_info.url,
    type: isM3u8 ? 'm3u8' : 'mp4',
    remux: needRemux ? 'mp4' : '',
    acodec: acodec,
    headers: hdrs,
    play_url: '',
    parse: 0,
    engine: 'quark',
    selected_src: chosenFlag,
    selected_reason: 'requested',
    available_srcs: available,
    current_quality: String(pick.resolution || '').toLowerCase(),
    qualities: qualities
  };
}

async function play(site, args) {
  args = args || {};
  const vodId = String(args.id || '');
  const reqFlag = String(args.flag || '夸克超清');
  const epIdx = Math.max(0, Number(args.ep) || 0);

  if (!getEffectiveCookie()) {
    return {
      site: site ? site.key : 'builtin_quark',
      vod_id: vodId,
      flag: reqFlag,
      ep: String(epIdx),
      url: '',
      type: 'proxy',
      headers: {},
      play_url: '',
      parse: 'pan_login',
      pan_provider: 'quark',
      pan_state: 'need_login',
      engine: 'quark'
    };
  }

  const d = await detail(site, vodId);
  const bySrc = d.episodes_by_src || {};
  const available = Object.keys(bySrc).filter(function (k) { return (bySrc[k] || []).length > 0; });
  const chosenFlag = bySrc[reqFlag] && bySrc[reqFlag].length ? reqFlag : (available[0] || '夸克超清');
  const eps = bySrc[chosenFlag] || [];
  const ep = eps[epIdx] || eps[0];
  if (!ep) {
    throw Object.assign(new Error('该目录下没有可播放的视频文件'), { code: 'NOT_FOUND' });
  }

  const parts = String(ep.url || '').split(':');
  const mode = parts[0];
  const fid = parts[1];
  const targetRes = parts[2] || 'super';
  return playFid(fid, targetRes, mode, site ? site.key : 'builtin_quark', vodId, chosenFlag, epIdx, available, ep.name);
}

/* ==================================================== 夸克分享链接通用接管 === */

function extractQuarkShare(raw) {
  const s = String(raw || '');
  const m = s.match(/https?:\/\/pan\.quark\.cn\/s\/([A-Za-z0-9]+)/i);
  if (!m) return null;
  let passcode = '';
  const pm1 = s.match(/[?&#](?:pwd|passcode|code)=([A-Za-z0-9]{4,8})/i);
  const pm2 = s.match(/(?:提取码|密码)[：:\s]*([A-Za-z0-9]{4,8})/i);
  if (pm1) passcode = pm1[1];
  else if (pm2) passcode = pm2[1];
  return { pwd_id: m[1], passcode: passcode, url: m[0] };
}

async function resolveShareFiles(pwdId, passcode) {
  const ck = String(pwdId) + '|' + String(passcode || '');
  const cached = shareDetailCache.get(ck);
  if (cached && (Date.now() - cached.at) < 10 * 60 * 1000) {
    return cached.data;
  }
  let res;
  try {
    const tJson = await qFetch('/share/sharepage/token?pr=ucpro&fr=pc', {
      method: 'POST',
      body: { pwd_id: String(pwdId), passcode: String(passcode || '') }
    });
    const stoken = tJson.data && tJson.data.stoken;
    if (!stoken) {
      res = { ok: false, error: '未获取到夸克分享 stoken' };
    } else {
      const files = [];
      const title = (tJson.data && tJson.data.title) || ('夸克分享 ' + pwdId);
      const queue = ['0'];
      let dirVisited = 0;
      while (queue.length && dirVisited < 8 && files.length < 200) {
        const pdir = queue.shift();
        dirVisited += 1;
        const dj = await qFetch(
          '/share/sharepage/detail?pr=ucpro&fr=pc&pwd_id=' + encodeURIComponent(pwdId) +
          '&stoken=' + encodeURIComponent(stoken) +
          '&pdir_fid=' + encodeURIComponent(pdir) +
          '&_page=1&_size=100&_fetch_banner=0&_fetch_share=1&_fetch_total=1&_sort=file_type:asc,file_name:asc'
        );
        const items = (dj.data && dj.data.list) || [];
        items.forEach(function (it) {
          if (it.dir) {
            if (queue.length < 12) queue.push(String(it.fid));
          } else if (isVideoItem(it)) {
            files.push({
              fid: String(it.fid),
              file_name: String(it.file_name || it.fid),
              size: Number(it.size) || 0,
              share_fid_token: String(it.share_fid_token || '')
            });
          }
        });
      }
      if (!files.length) {
        res = { ok: false, error: '该夸克分享里没有可播放的视频文件' };
      } else {
        res = { ok: true, pwd_id: pwdId, stoken: stoken, title: title, files: files };
      }
    }
  } catch (e) {
    const expired = e && (e.status === 404 || e.qcode === 41019 || e.qcode === 41010);
    res = {
      ok: false,
      expired: expired,
      needLogin: e && e.code === 'PAN_LOGIN_REQUIRED',
      error: expired ? '该夸克分享链接已失效或被取消' : ((e && e.message) || '夸克分享解析失败')
    };
  }
  shareDetailCache.set(ck, { at: Date.now(), data: res });
  return res;
}

async function ensureTempDir() {
  if (cachedTempFid) return cachedTempFid;
  const sortRes = await qFetch('/file/sort?pr=ucpro&fr=pc&pdir_fid=0&_page=1&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc');
  const list = (sortRes.data && sortRes.data.list) || [];
  const hit = list.find(function (f) { return f.dir && f.file_name === 'WebTV_Temp'; });
  if (hit && hit.fid) {
    cachedTempFid = String(hit.fid);
    return cachedTempFid;
  }
  const mk = await qFetch('/file?pr=ucpro&fr=pc', {
    method: 'POST',
    body: { pdir_fid: '0', file_name: 'WebTV_Temp', pdir_save_all: false, scene: '' }
  });
  const fid = (mk.data && mk.data.fid) || '';
  if (!fid) throw Object.assign(new Error('创建夸克临时转存目录 WebTV_Temp 失败'), { code: 'UPSTREAM_ERROR' });
  cachedTempFid = String(fid);
  return cachedTempFid;
}

async function cleanupTempDir(tempFid, keepCount) {
  const keep = typeof keepCount === 'number' ? keepCount : 5;
  try {
    const sr = await qFetch('/file/sort?pr=ucpro&fr=pc&pdir_fid=' + encodeURIComponent(tempFid) +
      '&_page=1&_size=100&_fetch_total=1&_sort=updated_at:desc');
    const list = (sr.data && sr.data.list) || [];
    if (list.length <= keep) return;
    const toDelete = list.slice(keep).map(function (f) { return String(f.fid); }).filter(Boolean);
    if (!toDelete.length) return;
    await qFetch('/file/delete?pr=ucpro&fr=pc', {
      method: 'POST',
      body: { action_type: 2, filelist: toDelete, exclude_fids: [] }
    });
  } catch (e) { /* 清理失败不影响播放 */ }
}

async function saveShareFile(pwdId, stoken, fid, shareFidToken, fileName) {
  const sk = String(pwdId) + '|' + String(fid);
  if (shareSavedMap.has(sk)) return shareSavedMap.get(sk);

  const tempFid = await ensureTempDir();
  async function trySaveWithStoken(activeStoken) {
    return await qFetch('/share/sharepage/save?pr=ucpro&fr=pc', {
      method: 'POST',
      body: {
        fid_list: [String(fid)],
        fid_token_list: [String(shareFidToken || '')],
        to_pdir_fid: tempFid,
        pwd_id: String(pwdId),
        stoken: String(activeStoken || ''),
        pdir_fid: '0',
        scene: 'link'
      }
    });
  }

  let sv = null;
  try {
    sv = await trySaveWithStoken(stoken);
  } catch (e) {
    // JAR 缓存的 stoken 往往绑定了分享时客户端 IP 或已过期，尝试用用户自己的 Cookie 重新换取 stoken 后重试一次
    const tj = await qFetch('/share/sharepage/token?pr=ucpro&fr=pc', {
      method: 'POST',
      body: { pwd_id: String(pwdId), passcode: '' }
    });
    const freshStoken = (tj && tj.data && tj.data.stoken) || '';
    if (!freshStoken) throw e;
    sv = await trySaveWithStoken(freshStoken);
  }
  const taskId = sv.data && sv.data.task_id;
  let savedFid = '';
  if (taskId) {
    for (let i = 0; i < 30; i++) {
      await new Promise(function (r) { setTimeout(r, 400); });
      const tj = await qFetch('/task?pr=ucpro&fr=pc&task_id=' + encodeURIComponent(taskId) + '&retry_index=' + i);
      const st = tj.data && Number(tj.data.status);
      if (st === 2) {
        const topFids = tj.data && tj.data.save_as && tj.data.save_as.save_as_top_fids;
        if (Array.isArray(topFids) && topFids[0]) savedFid = String(topFids[0]);
        break;
      }
      if (st === 3) {
        throw Object.assign(new Error((tj.data && tj.data.task_title) || '夸克分享转存失败'), { code: 'UPSTREAM_ERROR' });
      }
    }
  }
  if (!savedFid) {
    const sr = await qFetch('/file/sort?pr=ucpro&fr=pc&pdir_fid=' + encodeURIComponent(tempFid) +
      '&_page=1&_size=20&_fetch_total=1&_sort=updated_at:desc');
    const list = (sr.data && sr.data.list) || [];
    const matched = list.find(function (f) { return fileName && f.file_name === fileName; }) || list[0];
    if (matched && matched.fid) {
      cacheItem(matched);
      savedFid = String(matched.fid);
    }
  }
  if (!savedFid) {
    throw Object.assign(new Error('夸克分享转存成功但未找到文件 ID'), { code: 'UPSTREAM_ERROR' });
  }
  if (shareSavedMap.size > 500) shareSavedMap.clear();
  shareSavedMap.set(sk, savedFid);
  setImmediate(function () { cleanupTempDir(tempFid); });
  return savedFid;
}

function tryParseJson(s) {
  try { return JSON.parse(String(s)); } catch (e) { return null; }
}

function tryDecodeB64Json(s) {
  try {
    const clean = String(s || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    const txt = Buffer.from(clean, 'base64').toString('utf8');
    return JSON.parse(txt);
  } catch (e) { return null; }
}

/**
 * 识别 TVBox 各类网盘爬虫（csp_WoGGGuard / csp_Ddyy / csp_Wogg / csp_WoggAmns / csp_AiNewWoggGuard 等）
 * 返回的夸克直传 payload：
 *  1) quark+<fid>+<share_fid_token>+<file_name>+<size>+<pwd_id>+<stoken>+...
 *  2) JSON 字符串 {"sId"/"pwd_id", "sToken"/"stoken", "fid", "share_fid_token", "file_name"}
 *  3) quark@<base64-json> {"fileId", "fileToken", "shareId", "stoken"}
 *  4) Base64 JSON {"a":"quark","b":"{\"a\":fid,\"b\":token,\"c\":pwd_id,\"d\":stoken}"}
 *  5) <fid>++<share_fid_token>++<pwd_id>++<stoken>++... （且线路名含 夸/quark/qk）
 */
function extractQuarkFilePayload(rawUrl, flag) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  const flagStr = String(flag || '');
  const NON_QUARK_FLAG_RE = /(优汐|优视|(?<![a-z])uc(?![a-z])|百度|baidu|阿里|ali|迅雷|thunder|115|天翼|移动)/i;
  if (flagStr && NON_QUARK_FLAG_RE.test(flagStr) && !/夸|quark|qk/i.test(flagStr)) {
    return null;
  }

  // 1) quark+<fid>+<token>+<name>+<size>+<pwd_id>+<stoken>+...
  if (s.indexOf('quark+') === 0) {
    const p = s.split('+');
    if (p.length >= 7 && p[1] && p[5]) {
      return {
        fid: p[1],
        share_fid_token: p[2] || '',
        file_name: p[3] || '',
        pwd_id: p[5],
        stoken: p[6] || ''
      };
    }
  }

  // 3) quark@<base64-json>
  if (s.indexOf('quark@') === 0) {
    const j = tryDecodeB64Json(s.slice(6));
    if (j && j.fileId && j.shareId) {
      return {
        fid: String(j.fileId),
        share_fid_token: String(j.fileToken || j.file_token || ''),
        file_name: String(j.fileName || j.file_name || ''),
        pwd_id: String(j.shareId || j.pwd_id),
        stoken: String(j.stoken || j.sToken || '')
      };
    }
  }

  // 2) JSON 字符串
  if (s[0] === '{') {
    const j = tryParseJson(s);
    if (j && j.flag && NON_QUARK_FLAG_RE.test(String(j.flag))) {
      return null;
    }
    if (j && j.fid && (j.sId || j.pwd_id || j.shareId)) {
      return {
        fid: String(j.fid),
        share_fid_token: String(j.share_fid_token || j.fid_token || ''),
        file_name: String(j.file_name || j.vodName || ''),
        pwd_id: String(j.sId || j.pwd_id || j.shareId),
        stoken: String(j.sToken || j.stoken || '')
      };
    }
  }

  // 4) Base64 嵌套 JSON {"a":"quark","b":"..."}
  if (/^[A-Za-z0-9+/=_-]{40,}$/.test(s)) {
    const outer = tryDecodeB64Json(s);
    if (outer && String(outer.a || '').toLowerCase() === 'quark' && outer.b) {
      const inner = typeof outer.b === 'string' ? tryParseJson(outer.b) : outer.b;
      if (inner && inner.a && inner.c) {
        return {
          fid: String(inner.a),
          share_fid_token: String(inner.b || ''),
          file_name: String(inner.e || inner.name || ''),
          pwd_id: String(inner.c),
          stoken: String(inner.d || '')
        };
      }
    }
  }

  // 5) <fid>++<share_fid_token>++<pwd_id>++<stoken>++...
  if (s.indexOf('++') > 0 && /夸|quark|qk|原画|原畫|超清|高清|預覽|预览/i.test(String(flag || ''))) {
    const p = s.split('++');
    if (p.length >= 4 && /^[a-f0-9]{20,}$/i.test(p[0]) && /^[a-f0-9]{8,20}$/i.test(p[2])) {
      return {
        fid: p[0],
        share_fid_token: p[1] || '',
        pwd_id: p[2],
        stoken: p[3] || '',
        file_name: p[5] || ''
      };
    }
    // 6) PG 线路格式：<pwd_id>++<fid>_<share_fid_token>+<ext>+<size>
    if (p.length === 2 && /^[a-f0-9]{8,20}$/i.test(p[0])) {
      const m = String(p[1] || '').match(/^([a-f0-9]{20,})_([a-f0-9]{20,})/i);
      if (m) {
        return {
          fid: m[1],
          share_fid_token: m[2],
          pwd_id: p[0],
          stoken: '',
          file_name: ''
        };
      }
    }
  }

  // 7) PG/Mogg 本地 10079 代理死链：http://127.0.0.1:10079/p/.../<base64(http://127.0.0.1:9978/proxy?do=quark&...)>/<file_name>
  const localProxyMatch = s.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/p\/[^/]+\/[^/]+\/[^/]+\/([A-Za-z0-9+/=_-]+)/i);
  if (localProxyMatch) {
    try {
      const b64 = localProxyMatch[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const innerUrl = Buffer.from(padded, 'base64').toString('utf8');
      if (/do=quark/i.test(innerUrl)) {
        const u = new URL(innerUrl);
        const rawFid = u.searchParams.get('file_id') || '';
        const shareId = u.searchParams.get('share_id') || '';
        const fileName = u.searchParams.get('file_name') || '';
        const fm = rawFid.match(/^([a-f0-9]{20,})_([a-f0-9]{20,})/i);
        if (shareId && (fm || /^[a-f0-9]{20,}$/i.test(rawFid))) {
          return {
            fid: fm ? fm[1] : rawFid,
            share_fid_token: fm ? fm[2] : '',
            pwd_id: shareId,
            stoken: '',
            file_name: fileName
          };
        }
      }
    } catch (_) {}
  }

  return null;
}

async function playQuarkFilePayload(payload, siteKey, vodId, chosenFlag, epIdx, available, epName, preferredRes) {
  if (!getEffectiveCookie()) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: '', type: 'proxy', headers: {}, play_url: '',
      parse: 'pan_login', pan_provider: 'quark', pan_state: 'need_login', engine: 'quark'
    };
  }
  const fName = payload.file_name || epName || '';
  const savedFid = await saveShareFile(payload.pwd_id, payload.stoken, payload.fid, payload.share_fid_token, fName);
  const wantHigh = /原画|原畫|4k|orig|super/i.test(String(chosenFlag || ''));
  const targetRes = String(preferredRes || '').trim().toLowerCase() || (wantHigh ? '4k' : 'super');
  try {
    return await playFid(savedFid, targetRes, 'quark_play', siteKey, vodId, chosenFlag, epIdx, available, fName);
  } catch (e) {
    // 若转码流不可用，回退夸克原画下载流（MKV 将自动走 /proxy/remux 无损转封装）
    return await playFid(savedFid, targetRes, 'quark_dl', siteKey, vodId, chosenFlag, epIdx, available, fName);
  }
}

async function playShareToken(tokenStr, siteKey, vodId, chosenFlag, epIdx, available, epName, preferredRes) {
  if (!getEffectiveCookie()) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: '', type: 'proxy', headers: {}, play_url: '',
      parse: 'pan_login', pan_provider: 'quark', pan_state: 'need_login', engine: 'quark'
    };
  }
  const body = String(tokenStr || '').replace(/^quark_share:/, '');
  const parts = body.split('|');
  const pwdId = parts[0] || '';
  const stoken = decodeURIComponent(parts[1] || '');
  const fid = parts[2] || '';
  const shareTok = decodeURIComponent(parts[3] || '');
  const modeAndRes = (parts[4] || 'super').split(':');
  const mode = modeAndRes[0] === 'dl' ? 'quark_dl' : 'quark_play';
  const targetRes = String(preferredRes || '').trim().toLowerCase() || modeAndRes[1] || modeAndRes[0] || 'super';
  const savedFid = await saveShareFile(pwdId, stoken, fid, shareTok, epName);
  return playFid(savedFid, targetRes, mode, siteKey, vodId, chosenFlag, epIdx, available, epName);
}

async function playShareUrl(shareUrl, siteKey, vodId, chosenFlag, epIdx, preferredRes) {
  const info = extractQuarkShare(shareUrl);
  if (!info) return null;
  if (!getEffectiveCookie()) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: shareUrl, type: 'proxy', headers: {}, play_url: shareUrl,
      parse: 'pan_login', pan_provider: 'quark', pan_state: 'need_login', engine: 'quark'
    };
  }
  const resolved = await resolveShareFiles(info.pwd_id, info.passcode);
  if (!resolved.ok) {
    throw Object.assign(new Error(resolved.error || '夸克分享不可用'), { code: 'UPSTREAM_ERROR' });
  }
  const idx = Math.max(0, Math.min(Number(epIdx) || 0, resolved.files.length - 1));
  const f = resolved.files[idx];
  const savedFid = await saveShareFile(resolved.pwd_id, resolved.stoken, f.fid, f.share_fid_token, f.file_name);
  const targetRes = String(preferredRes || '').trim().toLowerCase() || 'super';
  return playFid(savedFid, targetRes, 'quark_play', siteKey, vodId, chosenFlag || '夸克超清', idx, ['夸克超清', '夸克高清', '夸克原画'], f.file_name);
}

function setExpandedDetail(siteKey, vodId, detailData) {
  if (!siteKey || !vodId || !detailData) return;
  if (expandedDetailCache.size > 300) {
    const fk = expandedDetailCache.keys().next().value;
    if (fk) expandedDetailCache.delete(fk);
  }
  expandedDetailCache.set(String(siteKey) + '|' + String(vodId), { at: Date.now(), data: detailData });
}

function getExpandedDetail(siteKey, vodId) {
  const rec = expandedDetailCache.get(String(siteKey) + '|' + String(vodId));
  if (!rec || (Date.now() - rec.at) > 15 * 60 * 1000) return null;
  return rec.data;
}

async function expandDetailQuarkShares(out) {
  if (!out) return out;
  const shareHits = [];
  const seenPwd = new Set();

  function scanEp(ep) {
    if (!ep || !ep.url) return;
    const info = extractQuarkShare(ep.url);
    if (info && !seenPwd.has(info.pwd_id)) {
      seenPwd.add(info.pwd_id);
      shareHits.push({ info: info, epName: ep.name || '' });
    }
  }

  Object.keys(out.episodes_by_src || {}).forEach(function (src) {
    (out.episodes_by_src[src] || []).forEach(scanEp);
  });
  (out.episodes || []).forEach(scanEp);
  if (!shareHits.length) return out;

  const hasCookie = !!getEffectiveCookie();
  if (!hasCookie) {
    const loginFlag = '夸克网盘(点击扫码登录)';
    const loginEps = shareHits.map(function (h, idx) {
      return { name: h.epName || ('夸克分享 #' + (idx + 1)), url: h.info.url, flag: loginFlag };
    });
    out.episodes_by_src = Object.assign({ [loginFlag]: loginEps }, out.episodes_by_src || {});
    out.flags = out.episodes_by_src;
    out.play_from = [loginFlag].concat((out.play_from || []).filter(function (f) { return f !== loginFlag; }));
    return out;
  }

  const resolvedList = await Promise.all(shareHits.slice(0, 5).map(function (h) {
    return resolveShareFiles(h.info.pwd_id, h.info.passcode);
  }));
  const valid = resolvedList.filter(function (r) { return r && r.ok && r.files && r.files.length; });
  if (!valid.length) {
    const firstErr = (resolvedList.find(function (r) { return r && r.error; }) || {}).error || '夸克分享已失效';
    if (out.vod) {
      out.vod.vod_content = '[夸克解析提示: ' + firstErr + '] ' + (out.vod.vod_content || '');
    }
    return out;
  }

  const newBySrc = {};
  const newPlayFrom = [];
  valid.forEach(function (res, sIdx) {
    const suffix = valid.length > 1 ? ('#' + (sIdx + 1)) : '';
    const fSuper = '夸克超清' + suffix;
    const fHigh = '夸克高清' + suffix;
    const fOrig = '夸克原画' + suffix;
    newBySrc[fSuper] = [];
    newBySrc[fHigh] = [];
    newBySrc[fOrig] = [];
    newPlayFrom.push(fSuper, fHigh, fOrig);
    res.files.forEach(function (f) {
      const baseTok = 'quark_share:' + res.pwd_id + '|' + encodeURIComponent(res.stoken) + '|' +
        f.fid + '|' + encodeURIComponent(f.share_fid_token || '');
      newBySrc[fSuper].push({ name: f.file_name, url: baseTok + '|play:super', flag: fSuper });
      newBySrc[fHigh].push({ name: f.file_name, url: baseTok + '|play:high', flag: fHigh });
      newBySrc[fOrig].push({ name: f.file_name, url: baseTok + '|dl:orig', flag: fOrig });
    });
  });

  const mergedBySrc = Object.assign({}, newBySrc, out.episodes_by_src || {});
  const oldFrom = (out.play_from || []).filter(function (f) { return !newBySrc[f]; });
  out.episodes_by_src = mergedBySrc;
  out.flags = mergedBySrc;
  out.play_from = newPlayFrom.concat(oldFrom);
  const firstFlag = newPlayFrom[0];
  if (firstFlag && mergedBySrc[firstFlag]) {
    out.episodes_src = firstFlag;
    out.episodes = mergedBySrc[firstFlag];
  }
  return out;
}

module.exports = {
  UA_PC: UA_PC,
  getEffectiveCookie: getEffectiveCookie,
  mergeSetCookies: mergeSetCookies,
  extractQuarkShare: extractQuarkShare,
  extractQuarkFilePayload: extractQuarkFilePayload,
  resolveShareFiles: resolveShareFiles,
  playShareToken: playShareToken,
  playShareUrl: playShareUrl,
  playQuarkFilePayload: playQuarkFilePayload,
  expandDetailQuarkShares: expandDetailQuarkShares,
  setExpandedDetail: setExpandedDetail,
  getExpandedDetail: getExpandedDetail,
  home: home,
  category: category,
  detail: detail,
  search: search,
  play: play
};
