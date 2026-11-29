'use strict';
// 阿里云盘（Alipan）分享解析与转码播放引擎（零第三方依赖）
// 复用 data/panauth/aliyun.json 保存的 refresh_token / access_token

const panauth = require('../lib/panauth');

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const ALI_REFERER = 'https://www.alipan.com/';

let lastRefresh = '';
let cachedAuth = null; // { access_token, drive_id, exp }
let cachedTempFolderId = '';
const shareTokenCache = new Map();
const savedFileCache = new Map();

function getCredRecord() {
  try {
    return panauth.getCookie('aliyun');
  } catch (e) {
    return null;
  }
}

function getEffectiveCookie() {
  const rec = getCredRecord();
  return (rec && (rec.refresh_token || rec.access_token || rec.cookie)) || '';
}

async function getAccessAuth() {
  const rec = getCredRecord();
  if (!rec || (!rec.refresh_token && !rec.access_token)) {
    throw Object.assign(new Error('阿里云盘未登录，请先到设置页扫码登录'), { code: 'PAN_LOGIN_REQUIRED', status: 401 });
  }
  const rt = String(rec.refresh_token || '').trim();
  if (rt !== lastRefresh) {
    lastRefresh = rt;
    cachedAuth = null;
    cachedTempFolderId = '';
    savedFileCache.clear();
  }
  if (cachedAuth && Date.now() < cachedAuth.exp) return cachedAuth;

  if (rt) {
    const r = await fetch('https://auth.aliyundrive.com/v2/account/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA_PC },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: rt }),
      signal: AbortSignal.timeout(10000)
    });
    const j = await r.json().catch(() => ({}));
    if (j && j.access_token) {
      cachedAuth = {
        access_token: j.access_token,
        drive_id: j.resource_drive_id || j.default_drive_id || '',
        exp: Date.now() + Math.max(600, (Number(j.expires_in) || 7200) - 300) * 1000
      };
      return cachedAuth;
    }
  }
  if (rec.access_token) {
    const r = await fetch('https://user.aliyundrive.com/v2/user/get', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + rec.access_token, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(8000)
    });
    const j = await r.json().catch(() => ({}));
    if (j && (j.resource_drive_id || j.default_drive_id)) {
      cachedAuth = {
        access_token: rec.access_token,
        drive_id: j.resource_drive_id || j.default_drive_id,
        exp: Date.now() + 1800 * 1000
      };
      return cachedAuth;
    }
  }
  throw Object.assign(new Error('阿里云盘 token 已失效，请重新扫码'), { code: 'PAN_LOGIN_REQUIRED', status: 401 });
}

async function aliApi(urlPath, body, extraHeaders) {
  const auth = await getAccessAuth();
  const r = await fetch('https://api.aliyundrive.com' + urlPath, {
    method: 'POST',
    headers: Object.assign({
      Authorization: 'Bearer ' + auth.access_token,
      'Content-Type': 'application/json',
      Referer: ALI_REFERER,
      Origin: 'https://www.alipan.com',
      'User-Agent': UA_PC
    }, extraHeaders || {}),
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(12000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || ('阿里云盘 HTTP ' + r.status)), { code: 'UPSTREAM_ERROR' });
  return j;
}

async function ensureTempFolder(driveId) {
  if (cachedTempFolderId) return cachedTempFolderId;
  const lst = await aliApi('/adrive/v3/file/list', { drive_id: driveId, parent_file_id: 'root', limit: 100 });
  const hit = (lst.items || []).find(function (f) { return f.type === 'folder' && f.name === 'WebTV_Temp'; });
  if (hit && hit.file_id) {
    cachedTempFolderId = hit.file_id;
    return cachedTempFolderId;
  }
  const mk = await aliApi('/adrive/v2/file/createWithFolders', {
    drive_id: driveId, parent_file_id: 'root', name: 'WebTV_Temp', check_name_mode: 'refuse', type: 'folder'
  });
  cachedTempFolderId = mk.file_id || 'root';
  return cachedTempFolderId;
}

async function getShareToken(shareId, sharePwd) {
  const k = shareId + '|' + (sharePwd || '');
  const c = shareTokenCache.get(k);
  if (c && Date.now() < c.exp) return c.token;
  const r = await fetch('https://api.aliyundrive.com/v2/share_link/get_share_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA_PC },
    body: JSON.stringify({ share_id: shareId, share_pwd: sharePwd || '' }),
    signal: AbortSignal.timeout(10000)
  });
  const j = await r.json().catch(() => ({}));
  if (!j || !j.share_token) throw Object.assign(new Error(j.message || '阿里云盘分享已失效'), { code: 'UPSTREAM_ERROR' });
  shareTokenCache.set(k, { token: j.share_token, exp: Date.now() + 1800 * 1000 });
  return j.share_token;
}

function tryParseJson(s) { try { return JSON.parse(String(s)); } catch (e) { return null; } }
function tryDecodeB64Json(s) {
  try {
    const clean = String(s || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(clean, 'base64').toString('utf8'));
  } catch (e) { return null; }
}

function extractAliyunFilePayload(rawUrl, flag) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  const isAliFlag = /阿里|ali/i.test(String(flag || ''));

  if (s.indexOf('ali@') === 0) {
    const j = tryDecodeB64Json(s.slice(4));
    if (j && (j.shareId || j.share_id) && (j.fileId || j.file_id)) {
      return { share_id: String(j.shareId || j.share_id), file_id: String(j.fileId || j.file_id), share_pwd: String(j.sharePwd || '') };
    }
  }
  if (/^[A-Za-z0-9+/=_-]{40,}$/.test(s)) {
    const j = tryDecodeB64Json(s);
    if (j && /^ali(yun|pan)?$/i.test(String(j.a || ''))) {
      const inner = typeof j.b === 'string' ? tryParseJson(j.b) : (j.b || j);
      if (inner && (inner.share_id || inner.shareId || inner.c) && (inner.file_id || inner.fileId || inner.a)) {
        return {
          share_id: String(inner.share_id || inner.shareId || inner.c),
          file_id: String(inner.file_id || inner.fileId || inner.a),
          share_pwd: String(inner.share_pwd || '')
        };
      }
    }
    if (isAliFlag && j && (j.share_id || j.shareId) && (j.file_id || j.fileId)) {
      return { share_id: String(j.share_id || j.shareId), file_id: String(j.file_id || j.fileId), share_pwd: String(j.share_pwd || '') };
    }
  }
  if (s.indexOf('++') > 0 && isAliFlag) {
    const p = s.split('++');
    if (p.length >= 2 && p[0] && p[1]) {
      return { file_id: p[0], share_id: p[1], share_pwd: p[2] || '' };
    }
  }
  return null;
}

async function playAliyunFilePayload(payload, siteKey, vodId, chosenFlag, epIdx, available) {
  if (!getEffectiveCookie()) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: '', type: 'proxy', headers: {}, play_url: '',
      parse: 'pan_login', pan_provider: 'aliyun', pan_state: 'need_login', engine: 'aliyun'
    };
  }
  const auth = await getAccessAuth();
  const st = await getShareToken(payload.share_id, payload.share_pwd);
  const sk = payload.share_id + '|' + payload.file_id;
  let savedFid = savedFileCache.get(sk);
  if (!savedFid) {
    const parentId = await ensureTempFolder(auth.drive_id);
    const cp = await aliApi('/v2/file/copy', {
      drive_id: auth.drive_id,
      share_id: payload.share_id,
      file_id: payload.file_id,
      to_parent_file_id: parentId,
      to_drive_id: auth.drive_id,
      auto_rename: true
    }, { 'x-share-token': st });
    savedFid = cp.file_id || '';
    if (!savedFid) throw Object.assign(new Error('阿里云盘分享转存失败'), { code: 'UPSTREAM_ERROR' });
    savedFileCache.set(sk, savedFid);
  }

  const pv = await aliApi('/v2/file/get_video_preview_play_info', {
    drive_id: auth.drive_id,
    file_id: savedFid,
    category: 'live_transcoding',
    template_id: ''
  });
  const tasks = (pv.video_preview_play_info && pv.video_preview_play_info.live_transcoding_task_list) || [];
  const pref = ['FHD', 'HD', 'SD', 'LD'];
  let best = null;
  for (const tid of pref) {
    best = tasks.find(function (t) { return t.template_id === tid && t.status === 'finished' && t.url; });
    if (best) break;
  }
  if (!best) best = tasks.find(function (t) { return t.url; });
  if (best && best.url) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: best.url, type: 'm3u8', headers: { Referer: ALI_REFERER, 'User-Agent': UA_PC },
      play_url: '', parse: 0, engine: 'aliyun',
      selected_src: chosenFlag, available_srcs: available || []
    };
  }

  const dl = await aliApi('/v2/file/get_download_url', { drive_id: auth.drive_id, file_id: savedFid });
  if (dl && dl.url) {
    return {
      site: siteKey || '', vod_id: vodId, flag: chosenFlag, ep: String(epIdx || 0),
      url: dl.url, type: 'mp4', headers: { Referer: ALI_REFERER, 'User-Agent': UA_PC },
      play_url: '', parse: 0, engine: 'aliyun',
      selected_src: chosenFlag, available_srcs: available || []
    };
  }
  throw Object.assign(new Error('阿里云盘未返回可播地址'), { code: 'UPSTREAM_ERROR' });
}

module.exports = {
  UA_PC,
  getEffectiveCookie,
  extractAliyunFilePayload,
  playAliyunFilePayload
};
