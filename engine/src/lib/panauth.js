'use strict';
// 网盘扫码登录桥（契约 V2 §3）：provider 注册表 / QR 会话 / Cookie 落盘 / 注入查询
// 零第三方依赖：仅 node:http / node:https / node:fs / node:path / node:crypto
// 实测结论（2026-11-23 本机出口，详见 docs/PANLOGIN.md）：
//   baidu  真 QR 可用（getqrcode 200 + qrcode png 200 + unicast 长轮询）
//   quark  轮询族 getServiceTicketByQrcodeToken 活着（未注册 token → 50004002），但 getQrcodeToken 出票 200 空体，匿名出口无法注册
//   uc     uop.uc.cn 对本出口 DNS fake-IP(198.18.x) 劫持 + ECONNRESET
//   115    passport.115.com mecas/genQrCode 族 404（已下线）、cdpass.115.com ECONNRESET
//   aliyun openapi.alipan.com 活着（POST 无 client_id → 400），需官方应用 client_id（env 扩展位）
//   189    e.189.cn 302→e.dlife.cn；cloud.189.cn gateway getQRCode 400（需签名/登录态）
//   alist/wogg/pansou  manual-only（自托管/无官方匿名 QR；wogg.xxooo.cf 实测 ECONNRESET）
// 原则：WAF/不通就如实记 status=error + manual_hint，绝不伪造 success。

const nodeHttps = require('node:https');
const nodeHttp = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const qrcode = require('./qrcode');

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

const ENGINE_ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.TVBOX_DATA_DIR ? path.resolve(process.env.TVBOX_DATA_DIR) : path.resolve(ENGINE_ROOT, '..', 'data');
const PAN_DIR = path.join(DATA_DIR, 'panauth');
const SESSIONS_FILE = path.join(PAN_DIR, 'sessions.json');

const QR_TTL = 5 * 60 * 1000;        // 二维码 5 分钟
const POLL_MIN_INTERVAL = 1500;      // 惰性轮询最小间隔（status 调用触发）
const BAIDU_POLL_TIMEOUT = 7000;     // 百度长轮询单次挂起上限

const MANUAL_HINT = '请用手机 App 扫码后（或直接网页登录网盘）从浏览器复制完整 Cookie，' +
  'POST /api/panauth/manual {"provider":"<id>","cookie":"..."} 手动录入。';

// ---- provider 注册表 ----
const META = [
  { id: 'quark', name: '夸克网盘', qr: true },
  { id: 'uc', name: 'UC网盘', qr: true },
  { id: 'aliyun', name: '阿里云盘', qr: true, qrEnv: 'WEBTV_ALIPAN_CLIENT_ID' },
  { id: '115', name: '115网盘', qr: true },
  { id: 'baidu', name: '百度网盘', qr: true },
  { id: '189', name: '天翼云盘', qr: true },
  { id: 'alist', name: 'AList（自建）', qr: false },
  { id: 'wogg', name: '玩偶哥哥（wogg）', qr: false },
  { id: 'pansou', name: '盘搜聚合（pansou）', qr: false }
];
const PROVIDER_IDS = META.map(function (m) { return m.id; });

function err(code, message, status) {
  return Object.assign(new Error(message), { code: code, status: status || 0 });
}

// ---- 极简 node:http/https 客户端（follow redirect + 收集 Set-Cookie jar）----
function cookieHeaderOf(jar) {
  return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ');
}

function httpReq(url, opt) {
  opt = opt || {};
  return new Promise(function (resolve, reject) {
    const timeout = opt.timeout || 15000;
    const baseHeaders = Object.assign({
      'User-Agent': UA,
      Accept: '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9'
    }, opt.headers || {});
    if (opt.body !== undefined && opt.body !== null) {
      baseHeaders['Content-Length'] = Buffer.byteLength(opt.body);
      if (!baseHeaders['Content-Type']) baseHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    const jar = Object.assign({}, opt.seedJar || {});
    let hops = 0;
    const maxRedirects = opt.maxRedirects === undefined ? 5 : opt.maxRedirects;

    function go(u) {
      let parsed;
      try { parsed = new URL(u); } catch (e) { reject(err('BAD_URL', '非法 URL: ' + String(u).slice(0, 100))); return; }
      const isHttps = parsed.protocol === 'https:';
      const mod = isHttps ? nodeHttps : nodeHttp;
      const headers = Object.assign({}, baseHeaders);
      if (Object.keys(jar).length && !headers.Cookie) headers.Cookie = cookieHeaderOf(jar);
      const req = mod.request({
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: opt.method || 'GET',
        headers: headers,
        timeout: timeout
      }, function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          const body = Buffer.concat(chunks);
          (res.headers['set-cookie'] || []).forEach(function (sc) {
            const kv = String(sc).split(';')[0];
            const i = kv.indexOf('=');
            if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
          });
          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (opt.redirect !== 'manual' && status >= 300 && status < 400 && loc && hops < maxRedirects) {
            hops += 1;
            let next = loc;
            try { next = new URL(loc, u).toString(); } catch (e) {}
            go(next);
            return;
          }
          resolve({
            status: status,
            headers: res.headers,
            body: body,
            jar: jar,
            url: u,
            text: function () { return body.toString('utf8'); },
            cookieHeader: function () { return cookieHeaderOf(jar); }
          });
        });
      });
      req.on('error', function (e) { reject(e); });
      req.on('timeout', function () { req.destroy(err('ETIMEOUT', 'timeout ' + timeout + 'ms ' + String(u).slice(0, 80))); });
      if (opt.body !== undefined && opt.body !== null) req.write(opt.body);
      req.end();
    }
    go(url);
  });
}

function errText(e) {
  if (!e) return 'unknown';
  return String(e.code || e.name || '') + ':' + String(e.message || e).slice(0, 120);
}

function safeJson(text) {
  try { return JSON.parse(String(text)); } catch (e) { return null; }
}

// ---- 会话存储：内存 Map + 落盘 data/panauth/sessions.json ----
const sessions = new Map();
let loaded = false;
let persistTimer = null;

function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true, mode: 0o700 }); }

function writePrivate(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (e) {}
}

function persistFields(s) {
  return {
    id: s.id, provider: s.provider, status: s.status, message: s.message || '',
    qr_url: s.qr_url || '', qr_content: s.qr_content || '', manual_hint: s.manual_hint || '',
    created_at: s.created_at, expire_at: s.expire_at, extra: s.extra || {}, cookie: s.cookie || ''
  };
}

function persistNow() {
  try {
    const arr = [];
    sessions.forEach(function (s) { arr.push(persistFields(s)); });
    writePrivate(SESSIONS_FILE, { updated_at: Date.now(), sessions: arr.slice(-200) });
  } catch (e) { /* 落盘失败不影响内存态 */ }
}

function persistSoon() {
  if (persistTimer) return;
  persistTimer = setTimeout(function () { persistTimer = null; persistNow(); }, 300);
  persistTimer.unref();
}

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;
    const j = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    (j.sessions || []).forEach(function (s) {
      if (!s || !s.id || !s.provider) return;
      sessions.set(s.id, Object.assign({ polling: false, last_poll_at: 0 }, s));
    });
    const now = Date.now();
    sessions.forEach(function (s, id) {
      if ((s.status === 'pending' || s.status === 'scanned') && s.expire_at < now) {
        s.status = 'expired';
        s.message = '二维码已过期（重启前创建）';
      }
    });
  } catch (e) { /* 损坏文件忽略 */ }
}

// ---- Cookie 文件：data/panauth/<provider>.json (0600) ----
function cookieFile(provider) { return path.join(PAN_DIR, provider + '.json'); }

function saveCookie(provider, cookie, source, extra) {
  const obj = Object.assign({
    provider: provider,
    cookie: String(cookie || ''),
    updated_at: Date.now(),
    source: source || 'manual'
  }, extra || {});
  writePrivate(cookieFile(provider), obj);
  return obj;
}

function readCookieObj(provider) {
  try {
    const j = JSON.parse(fs.readFileSync(cookieFile(provider), 'utf8'));
    if (j && typeof j.cookie === 'string') return j;
    return null;
  } catch (e) { return null; }
}

// ================= provider 实现 =================

// ---- baidu：真 QR（getqrcode → qrcode png → channel/unicast 长轮询 channel_v → qrbdusslogin 换 Cookie）----
function makeBaiduGid() {
  return crypto.randomUUID().toUpperCase();
}

async function startBaidu(sess) {
  const gid = makeBaiduGid();
  const r = await httpReq(
    'https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=' + encodeURIComponent(gid) +
    '&tpl=netdisk&apiver=v3&tt=' + Date.now(),
    { headers: { Referer: 'https://pan.baidu.com/' } }
  );
  const j = safeJson(r.text());
  if (!j || j.errno !== 0 || !j.sign) {
    sess.status = 'error';
    sess.message = 'passport.baidu.com getqrcode HTTP ' + r.status + ' 响应: ' + r.text().replace(/\s+/g, ' ').slice(0, 140);
    return;
  }
  sess.extra.sign = j.sign;
  sess.extra.gid = gid;
  const imgUrl = j.imgurl
    ? (String(j.imgurl).startsWith('http') ? String(j.imgurl) : 'https://' + String(j.imgurl))
    : ('https://passport.baidu.com/v2/api/qrcode?sign=' + j.sign + '&lp=pc&qrloginfrom=pc');
  sess.qr_url = imgUrl;
  sess.qr_content = imgUrl;
  sess.qr_image = true;
  sess.status = 'pending';
  sess.message = '百度网盘二维码已生成，请使用手机百度或百度网盘 App 扫码并点击确认';
}

async function confirmBaidu(sess, bdussToken) {
  const url = 'https://passport.baidu.com/v3/login/main/qrbdusslogin?v=' + Date.now() +
    '&bduss=' + encodeURIComponent(bdussToken) +
    '&u=' + encodeURIComponent('https://pan.baidu.com/disk/main') +
    '&loginVersion=v4&qrcode=1&tpl=netdisk&apiver=v3&tt=' + Date.now() + '&alg=v3';
  const r = await httpReq(url, {
    headers: { Referer: 'https://passport.baidu.com/' },
    maxRedirects: 5
  });
  const got = Object.assign({}, r.jar);
  const bdM = r.text().match(/["']bduss["']\s*:\s*["']([^"']+)["']/i);
  if (bdM && bdM[1] && !got.BDUSS) got.BDUSS = bdM[1];
  const stM = r.text().match(/["']stoken["']\s*:\s*["']([^"']+)["']/i);
  if (stM && stM[1] && !got.STOKEN) got.STOKEN = stM[1];

  if (got.BDUSS) {
    // 再访问一次网盘首页让 pan.baidu.com 下发 STOKEN / PANPSC
    try {
      const diskRes = await httpReq('https://pan.baidu.com/disk/main', {
        seedJar: got,
        headers: { Referer: 'https://passport.baidu.com/' },
        timeout: 12000
      });
      Object.assign(got, diskRes.jar);
    } catch (e) {}
  }

  const cookie = Object.keys(got).map(function (k) { return k + '=' + got[k]; }).join('; ');
  if (got.BDUSS) {
    saveCookie('baidu', cookie, 'qr', { sign: sess.extra.sign });
    sess.status = 'success';
    sess.cookie = cookie;
    sess.message = '百度网盘登录成功，BDUSS 已保存';
  } else {
    sess.status = 'error';
    sess.message = 'qrbdusslogin HTTP ' + r.status + ' 未取得 BDUSS：' + r.text().replace(/\s+/g, ' ').slice(0, 140);
  }
}

async function pollBaidu(sess) {
  const sign = sess.extra && sess.extra.sign;
  const gid = (sess.extra && sess.extra.gid) || makeBaiduGid();
  if (!sign) { sess.status = 'error'; sess.message = '会话缺少 sign'; return; }
  let r = null;
  try {
    r = await httpReq(
      'https://passport.baidu.com/channel/unicast?channel_id=' + encodeURIComponent(sign) +
      '&tpl=netdisk&gid=' + encodeURIComponent(gid) + '&apiver=v3&tt=' + Date.now() + '&_=' + Date.now(),
      { timeout: BAIDU_POLL_TIMEOUT, headers: { Referer: 'https://pan.baidu.com/' } }
    );
  } catch (e) {
    // unicast 是长轮询：无状态变化时服务端挂起不响应 → 客户端超时 = 仍然 pending
    if (/timeout|ETIMEOUT|abort/i.test(errText(e))) return;
    sess.status = 'error';
    sess.message = 'unicast 网络异常 ' + errText(e);
    return;
  }
  let bodyTxt = r.text().trim();
  const cbM = bodyTxt.match(/^[^(]+\(([\s\S]*)\)\s*;?$/);
  if (cbM) bodyTxt = cbM[1];
  const j = safeJson(bodyTxt);
  if (!j) return;
  if (j.errno !== 0) return;

  // 新版 unicast 返回 channel_v (JSON 字符串): status=1 已扫码等待确认, status=0 确认成功(v=bdussToken), status=2 已取消
  if (j.channel_v) {
    const cv = typeof j.channel_v === 'string' ? safeJson(j.channel_v) : j.channel_v;
    if (cv) {
      if (Number(cv.status) === 0 && cv.v) {
        await confirmBaidu(sess, cv.v);
        return;
      }
      if (Number(cv.status) === 1) {
        sess.status = 'scanned';
        sess.message = '已扫码，请在手机百度/百度网盘 App 点击确认登录';
        return;
      }
      if (Number(cv.status) === 2) {
        sess.status = 'expired';
        sess.message = '二维码已取消或过期，请刷新重试';
        return;
      }
    }
  }

  // 兼容旧版 data.msg 格式
  let msg = j.data && typeof j.data.msg === 'string' ? safeJson(j.data.msg) : (j.data && j.data.msg) || null;
  if (!msg) return;
  const tok = msg.v || msg.token;
  if (tok && (msg.auth === true || msg.auth === 'true' || Number(msg.status) === 0)) {
    await confirmBaidu(sess, tok);
    return;
  }
  sess.status = 'scanned';
  sess.message = '已扫码，请在手机上确认登录';
}

// ---- quark / uc：UOP getTokenForQrcodeLogin + getServiceTicketByQrcodeToken ----
function uopHost(p) { return p === 'uc' ? 'https://api.open.uc.cn' : 'https://uop.quark.cn'; }
function uopClientId(p) {
  if (p === 'uc') return process.env.WEBTV_UOP_UC_CLIENT_ID || '381';
  return process.env.WEBTV_UOP_QUARK_CLIENT_ID || '532';
}

async function uopRegister(provider, sess) {
  const host = uopHost(provider);
  const cid = uopClientId(provider);
  let r = null;
  try {
    r = await httpReq(host + '/cas/ajax/getTokenForQrcodeLogin?client_id=' + encodeURIComponent(cid) +
      '&v=1.2&request_id=' + Date.now(), { timeout: 12000 });
  } catch (e) {
    sess.status = 'error';
    sess.message = provider + ' 扫码出票接口不可达：' + errText(e);
    return;
  }
  const j = safeJson(r.text());
  const token = j && j.data && j.data.members && j.data.members.token;
  if (!j || j.status !== 2000000 || !token) {
    sess.status = 'error';
    sess.message = provider + ' 出票失败（HTTP ' + r.status + '）：' + r.text().replace(/\s+/g, ' ').slice(0, 140);
    return;
  }
  sess.extra.token = token;
  sess.extra.client_id = cid;
  sess.extra.host = host;
  if (provider === 'uc') {
    sess.qr_content = 'https://su.uc.cn/1_n0ZCv?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt&token=' +
      encodeURIComponent(token) + '&client_id=' + encodeURIComponent(cid) + '&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix';
    sess.message = 'UC 网盘二维码已生成，请使用手机 UC 浏览器扫码登录';
  } else {
    sess.qr_content = 'https://su.quark.cn/4_eMHBJ?token=' + encodeURIComponent(token) +
      '&client_id=' + encodeURIComponent(cid) +
      '&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400';
    sess.message = '夸克网盘二维码已生成，请使用手机夸克 App 扫码登录';
  }
  sess.qr_url = sess.qr_content;
  sess.qr_image = false;
  sess.status = 'pending';
}

async function uopPoll(provider, sess) {
  const x = sess.extra;
  if (!x || !x.token) return;
  let p;
  try {
    p = await httpReq(x.host + '/cas/ajax/getServiceTicketByQrcodeToken?client_id=' + encodeURIComponent(x.client_id) +
      '&v=1.2&token=' + encodeURIComponent(x.token) + '&request_id=' + Date.now(), { timeout: 10000 });
  } catch (e) { return; }
  const j = safeJson(p.text());
  if (!j) return;
  x.last_raw = p.text().replace(/\s+/g, ' ').slice(0, 160);
  const st = (j.data && j.data.members && (j.data.members.service_ticket || j.data.members.st)) ||
    (j.data && (j.data.serviceTicket || j.data.st)) || '';
  if (j.status === 2000000 && st) {
    await uopExchange(provider, sess, st);
    return;
  }
  if (j.status === 50004002) {
    sess.status = 'expired';
    sess.message = '二维码已过期，请重新获取';
    return;
  }
  if (j.status === 50004001) {
    return; // 未扫码
  }
  if (j.status && j.status !== 2000000) {
    sess.status = 'scanned';
    sess.message = '已扫码（status=' + j.status + '），请在手机上确认';
  }
}

async function uopExchange(provider, sess, serviceTicket) {
  const infoUrl = provider === 'uc'
    ? ('https://drive.uc.cn/account/info?st=' + encodeURIComponent(serviceTicket) + '&lw=scan')
    : ('https://pan.quark.cn/account/info?st=' + encodeURIComponent(serviceTicket) + '&lw=scan');
  let r = null;
  try {
    r = await httpReq(infoUrl, { timeout: 15000 });
  } catch (e) {
    sess.status = 'scanned';
    sess.message = '已取得 serviceTicket 但换 Cookie 失败：' + errText(e);
    return;
  }
  const cookie = r.cookieHeader();
  if (cookie) {
    saveCookie(provider, cookie, 'qr', { serviceTicket: serviceTicket });
    sess.status = 'success';
    sess.cookie = cookie;
    sess.message = '登录成功，Cookie 已落盘';
  } else {
    sess.status = 'scanned';
    sess.message = '已扫码取得 ST，但未下发 Cookie（HTTP ' + r.status + '），请手动补充';
  }
}

// ---- 115：qrcodeapi.115.com 扫码族 ----
async function start115(sess) {
  let r = null, einfo = '';
  try {
    r = await httpReq('https://qrcodeapi.115.com/api/1.0/web/1.0/token/', {
      headers: { Referer: 'https://115.com/' }, timeout: 12000
    });
  } catch (e) { einfo = errText(e); }
  const j = r ? safeJson(r.text()) : null;
  const d = j && j.data;
  if (j && j.state === 1 && d && d.uid && d.qrcode) {
    sess.extra.uid = d.uid;
    sess.extra.time = d.time;
    sess.extra.sign = d.sign;
    sess.qr_url = d.qrcode;
    sess.qr_content = d.qrcode;
    sess.qr_image = false;
    sess.status = 'pending';
    sess.message = '115 二维码已生成，请使用手机 115 网盘 App 扫码登录';
    return;
  }
  sess.status = 'error';
  sess.message = '115 QR 接口获取失败：HTTP ' + (r ? r.status : 'ERR ' + einfo);
}

async function poll115(sess) {
  const x = sess.extra;
  if (!x || !x.uid) return;
  let r;
  try {
    r = await httpReq(
      'https://qrcodeapi.115.com/get/status/?uid=' + encodeURIComponent(x.uid) +
      '&time=' + encodeURIComponent(x.time || '') +
      '&sign=' + encodeURIComponent(x.sign || '') +
      '&_=' + Date.now(),
      { headers: { Referer: 'https://115.com/' }, timeout: 6000 }
    );
  } catch (e) { return; }
  const j = safeJson(r.text());
  if (!j || !j.data) return;
  const st = Number(j.data.status || 0);
  if (st === 1) { sess.status = 'scanned'; sess.message = '已扫码，等待手机确认'; return; }
  if (st === 2) {
    try {
      const c = await httpReq('https://passportapi.115.com/app/1.0/web/1.0/login/qrcode/', {
        method: 'POST',
        body: 'account=' + encodeURIComponent(x.uid) + '&app=web',
        headers: { Referer: 'https://115.com/' },
        timeout: 12000
      });
      const cookie = c.cookieHeader();
      if (cookie) {
        saveCookie('115', cookie, 'qr', { uid: x.uid });
        sess.status = 'success'; sess.cookie = cookie; sess.message = '115 登录成功，Cookie 已落盘';
      } else {
        sess.status = 'error'; sess.message = '115 确认成功但未下发 Cookie，请手动粘贴 Cookie';
      }
    } catch (e) {
      sess.status = 'error'; sess.message = '115 确认换取 Cookie 失败：' + errText(e);
    }
  } else if (st < 0) {
    sess.status = 'expired';
    sess.message = '115 二维码已过期，请重新获取';
  }
}

// ---- aliyun：Web 扫码登录（passport.aliyundrive.com/newlogin/qrcode/generate.do + query.do）----
async function startAliyun(sess) {
  const cid = process.env.WEBTV_ALIPAN_CLIENT_ID || '';
  if (cid) {
    let r = null;
    try {
      r = await httpReq('https://openapi.alipan.com/oauth/authorize/qrcode', {
        method: 'POST', body: JSON.stringify({ client_id: cid, scope: 'user:base' }),
        headers: { 'Content-Type': 'application/json' }
      });
    } catch (e) {
      sess.status = 'error'; sess.message = 'alipan oauth 不可达：' + errText(e); return;
    }
    const j = safeJson(r.text());
    const d = j && j.data;
    if (r.status === 200 && d && d.qrCodeUrl) {
      sess.extra.mode = 'oauth';
      sess.extra.qrInfoId = d.qrCodeInfoId || d.id || '';
      sess.extra.client_id = cid;
      sess.qr_url = d.qrCodeUrl;
      sess.qr_content = d.qrCodeUrl;
      sess.status = 'pending';
      sess.message = '官方 OAuth 二维码已生成，请用手机阿里云盘 App 扫码';
      return;
    }
  }

  let r = null, einfo = '';
  try {
    r = await httpReq(
      'https://passport.aliyundrive.com/newlogin/qrcode/generate.do?appName=aliyun_drive&fromSite=52&_bx-v=2.0.31',
      { headers: { Referer: 'https://www.alipan.com/' }, timeout: 12000 }
    );
  } catch (e) { einfo = errText(e); }
  const j = r ? safeJson(r.text()) : null;
  const cd = j && j.content && j.content.data;
  if (cd && cd.codeContent && cd.ck && cd.t !== undefined) {
    sess.extra.mode = 'web';
    sess.extra.ck = String(cd.ck);
    sess.extra.t = String(cd.t);
    sess.qr_url = String(cd.codeContent);
    sess.qr_content = String(cd.codeContent);
    sess.qr_image = false;
    sess.status = 'pending';
    sess.message = '阿里云盘二维码已生成，请使用手机阿里云盘 App 扫码确认';
    return;
  }
  sess.status = 'error';
  sess.message = '阿里云盘 QR 获取失败：HTTP ' + (r ? r.status : 'ERR ' + einfo);
}

async function pollAliyun(sess) {
  const x = sess.extra || {};
  if (x.mode === 'web' && x.ck && x.t) {
    let r;
    try {
      r = await httpReq(
        'https://passport.aliyundrive.com/newlogin/qrcode/query.do?appName=aliyun_drive&fromSite=52',
        {
          method: 'POST',
          body: 't=' + encodeURIComponent(x.t) + '&ck=' + encodeURIComponent(x.ck) + '&appName=aliyun_drive&appEntrance=web&isMobile=false&lang=zh_CN&returnUrl=&fromSite=52&bizParams=&navlanguage=zh-CN',
          headers: {
            Referer: 'https://passport.aliyundrive.com/',
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          timeout: 10000
        }
      );
    } catch (e) { return; }
    const j = safeJson(r.text());
    const d = j && j.content && j.content.data;
    if (!d) return;
    const st = d.qrCodeStatus;
    if (st === 'SCANED') {
      sess.status = 'scanned';
      sess.message = '已扫码，请在手机阿里云盘 App 点击确认登录';
      return;
    }
    if (st === 'CONFIRMED' && d.bizExt) {
      try {
        const rawExt = Buffer.from(String(d.bizExt), 'base64').toString('utf8');
        const extJson = safeJson(rawExt) || {};
        const pds = extJson.pds_login_result || {};
        const refreshTok = pds.refreshToken || '';
        const accessTok = pds.accessToken || '';
        const cookieStr = r.cookieHeader() || (refreshTok ? ('refresh_token=' + refreshTok) : '');
        saveCookie('aliyun', cookieStr, 'qr', {
          refresh_token: refreshTok,
          access_token: accessTok,
          nick_name: pds.nickName || ''
        });
        sess.status = 'success';
        sess.cookie = cookieStr;
        sess.message = '阿里云盘登录成功，token 已保存';
      } catch (e) {
        sess.status = 'error';
        sess.message = '阿里云盘 bizExt 解析失败：' + errText(e);
      }
      return;
    }
    if (st === 'EXPIRED' || st === 'CANCELED') {
      sess.status = 'expired';
      sess.message = '阿里云盘二维码已过期或被取消，请重新获取';
    }
    return;
  }

  if (!x.qrInfoId) return;
  let r;
  try {
    r = await httpReq('https://openapi.alipan.com/oauth/qrcode/' + encodeURIComponent(x.qrInfoId) + '/status', { timeout: 10000 });
  } catch (e) { return; }
  const j = safeJson(r.text());
  if (!j || !j.data) return;
  const st = j.data.status;
  if (st === 'Scanned') { sess.status = 'scanned'; sess.message = '已扫码，请在手机上确认授权'; return; }
  if (st === 'Confirmed') {
    try {
      const t = await httpReq('https://openapi.alipan.com/oauth/access_token', {
        method: 'POST',
        body: JSON.stringify({
          client_id: x.client_id,
          grant_type: 'urn:ietf:params:oauth:grant-type:qrcode_code',
          code: (j.data.authUser && j.data.authUser.code) || '',
          device_id: (j.data.deviceInfo && j.data.deviceInfo.deviceId) || '',
          scope: 'user:base'
        }),
        headers: { 'Content-Type': 'application/json' }
      });
      const tj = safeJson(t.text());
      if (tj && tj.data && tj.data.access_token) {
        saveCookie('aliyun', '', 'oauth', {
          access_token: tj.data.access_token,
          refresh_token: tj.data.refresh_token || '',
          expires_in: tj.data.expires_in || 7200
        });
        sess.status = 'success';
        sess.cookie = '';
        sess.message = 'OAuth 授权成功（token 已保存）';
      } else {
        sess.status = 'scanned';
        sess.message = '已确认但 access_token 换取失败：' + t.text().slice(0, 120);
      }
    } catch (e) {
      sess.status = 'scanned';
      sess.message = '已确认但换取 token 异常：' + errText(e);
    }
    return;
  }
  if (st === 'Expired') { sess.status = 'expired'; sess.message = '二维码已过期'; }
}

// ---- 189（天翼）：e.189.cn 网关族（实测需签名/登录态 → 如实 error）----
async function start189(sess) {
  let r = null, einfo = '';
  try {
    r = await httpReq('https://e.189.cn/api/gateway?sfstype=getQRCode&sceneCode=410&clientVersion=3.8.9', {
      method: 'POST',
      body: 'appId=yyjf&sceneCode=410&operatorId=99&channelId=WEB',
      headers: { Referer: 'https://e.189.cn/', 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 12000
    });
  } catch (e) { einfo = errText(e); }
  const j = r ? safeJson(r.text()) : null;
  if (j && j.qrCode && j.qrCode.qrUrl) {
    sess.extra.qrId = j.qrCode.qrId || '';
    sess.qr_url = j.qrCode.qrUrl;
    sess.qr_content = j.qrCode.qrUrl;
    sess.status = 'pending';
    sess.message = '天翼二维码已生成，请用手机天翼云盘 App 扫码';
    return;
  }
  sess.status = 'error';
  sess.message = '天翼 QR 匿名获取失败：e.189.cn gateway 实测 HTTP ' + (r ? r.status : 'ERR ' + einfo) +
    '（需登录态/签名；e.189.cn 302→e.dlife.cn）';
}

async function poll189(sess) {
  const x = sess.extra;
  if (!x.qrId) return;
  let r;
  try {
    r = await httpReq('https://e.189.cn/api/gateway?sfstype=queryQRCode&sceneCode=410', {
      method: 'POST', body: 'qrId=' + encodeURIComponent(x.qrId),
      headers: { Referer: 'https://e.189.cn/' }, timeout: 10000
    });
  } catch (e) { return; }
  const j = safeJson(r.text());
  if (!j) return;
  if (j.status === 10 && j.sessionId) {
    sess.status = 'error';
    sess.message = '天翼已扫码，但后续 scanLogin 需 RSA 加密凭据，匿名桥无法完成 → 请 manual 填 Cookie';
  } else if (j.status === 5) { sess.status = 'scanned'; sess.message = '已扫码，等待确认'; }
}

// ---- manual-only providers ----
function startManualOnly(sess, why) {
  sess.status = 'error';
  sess.message = why;
}

const STARTS = {
  baidu: startBaidu,
  quark: function (s) { return uopRegister('quark', s); },
  uc: function (s) { return uopRegister('uc', s); },
  '115': start115,
  aliyun: startAliyun,
  '189': start189,
  alist: function (s) { return startManualOnly(s, 'AList 为自建网盘聚合，无官方扫码接口；登录态即你自建实例的 Cookie/token（manual-only）。'); },
  wogg: function (s) { return startManualOnly(s, 'wogg（玩偶）是第三方站点，登录=其网站账号 Cookie；wogg.xxooo.cf 对本出口实测 ECONNRESET（manual-only）。'); },
  pansou: function (s) { return startManualOnly(s, 'pansou（盘搜聚合）通常只需百度系 Cookie，复用 baidu 录入即可；本身无 QR（manual-only）。'); }
};

const POLLS = {
  baidu: pollBaidu,
  quark: function (s) { return uopPoll('quark', s); },
  uc: function (s) { return uopPoll('uc', s); },
  '115': poll115,
  aliyun: pollAliyun,
  '189': poll189
};

// ================= 对外 API =================

function listProviders() {
  return META.map(function (p) {
    const qr = !!p.qr;
    return { id: p.id, name: p.name, qr_supported: qr, qr: qr, manual_supported: true };
  });
}

function hasProvider(id) { return PROVIDER_IDS.indexOf(id) >= 0; }

const LOGIN_URLS = {
  quark: 'https://pan.quark.cn/',
  uc: 'https://drive.uc.cn/',
  aliyun: 'https://www.alipan.com/',
  '115': 'https://115.com/',
  baidu: 'https://pan.baidu.com/',
  '189': 'https://cloud.189.cn/',
  pansou: 'https://pan.baidu.com/'
};

function view(s) {
  let qrDataUrl = '';
  if (s.qr_image && s.qr_url) {
    qrDataUrl = '/api/tvbox/img?url=' + encodeURIComponent(s.qr_url);
  } else if (s.qr_content) {
    try {
      qrDataUrl = qrcode.toSvgDataUrl(s.qr_content);
    } catch (e) {}
  }
  return {
    id: s.id,
    provider: s.provider,
    status: s.status,
    message: s.message || '',
    qr_url: s.qr_url || '',
    qr_content: s.qr_content || '',
    qr_data_url: qrDataUrl,
    qr_image: !!s.qr_image,
    login_url: s.login_url || LOGIN_URLS[s.provider] || '',
    manual_hint: s.manual_hint || (s.status === 'error' ? MANUAL_HINT : ''),
    expire_at: s.expire_at
  };
}

async function start(provider) {
  ensureLoaded();
  const raw = String(provider || '').trim().toLowerCase();
  if (!raw) throw err('BAD_REQUEST', '缺少 provider 参数', 400);
  const p = raw;
  if (!hasProvider(p)) throw err('NOT_FOUND', '未知 provider: ' + p, 404);
  const id = crypto.randomUUID();
  const sess = {
    id: id, provider: p, status: 'pending', message: '',
    qr_url: '', qr_content: '', manual_hint: '',
    created_at: Date.now(), expire_at: Date.now() + QR_TTL,
    last_poll_at: 0, polling: false, extra: {}, cookie: ''
  };
  try {
    await STARTS[p](sess);
  } catch (e) {
    sess.status = 'error';
    sess.message = 'QR 接口异常：' + errText(e);
  }
  if (sess.status === 'error' && !sess.manual_hint) sess.manual_hint = MANUAL_HINT;
  sessions.set(id, sess);
  persistSoon();
  return view(sess);
}

async function status(id) {
  ensureLoaded();
  const s = sessions.get(String(id || ''));
  if (!s) throw err('NOT_FOUND', '未知会话: ' + id, 404);
  const now = Date.now();
  if ((s.status === 'pending' || s.status === 'scanned') && s.expire_at < now) {
    s.status = 'expired';
    s.message = '二维码已过期（TTL ' + Math.round(QR_TTL / 60000) + ' 分钟），请重新 start';
  }
  // 惰性轮询：status 调用驱动 pending→scanned→success（契约二选一，本实现选惰性）
  if ((s.status === 'pending' || s.status === 'scanned') &&
      typeof POLLS[s.provider] === 'function' && !s.polling &&
      now - (s.last_poll_at || 0) >= POLL_MIN_INTERVAL) {
    s.polling = true;
    s.last_poll_at = now;
    try { await POLLS[s.provider](s); }
    catch (e) { s.status = 'error'; s.message = '轮询异常：' + errText(e); }
    s.polling = false;
    if (s.status === 'error' && !s.manual_hint) s.manual_hint = MANUAL_HINT;
    persistSoon();
  }
  const out = view(s);
  if (s.status === 'success') out.cookie = s.cookie || (readCookieObj(s.provider) || {}).cookie || '';
  return out;
}

function manual(provider, cookie, id) {
  ensureLoaded();
  const raw = String(provider || '').trim().toLowerCase();
  if (!raw) throw err('BAD_REQUEST', '缺少 provider 参数', 400);
  const p = raw;
  if (!hasProvider(p)) throw err('NOT_FOUND', '未知 provider: ' + p, 404);
  const ck = String(cookie || '').trim();
  if (!ck) throw err('BAD_REQUEST', '缺少 cookie', 400);
  const saved = saveCookie(p, ck, 'manual');
  let matched = null;
  if (id) {
    const s = sessions.get(String(id));
    if (!s || s.provider !== p) throw err('NOT_FOUND', '会话不存在或 provider 不符: ' + id, 404);
    s.status = 'success';
    s.cookie = ck;
    s.message = '手动 Cookie 已保存并激活本会话';
    matched = s.id;
    persistSoon();
  } else {
    sessions.forEach(function (s) {
      if (s.provider === p && (s.status === 'pending' || s.status === 'scanned' || s.status === 'error')) {
        s.status = 'success'; s.cookie = ck; s.message = '手动 Cookie 已保存（自动激活）';
      }
    });
    persistSoon();
  }
  return { ok: true, provider: p, updated_at: saved.updated_at, session_activated: matched || 'all-pending' };
}

function logout(provider) {
  ensureLoaded();
  const p = String(provider || '').trim().toLowerCase();
  if (!hasProvider(p)) throw err('NOT_FOUND', '未知 provider: ' + p, 404);
  let removedFile = false;
  try { if (fs.existsSync(cookieFile(p))) { fs.rmSync(cookieFile(p)); removedFile = true; } } catch (e) {}
  let removedSessions = 0;
  sessions.forEach(function (s, id) {
    if (s.provider === p) { sessions.delete(id); removedSessions += 1; }
  });
  persistSoon();
  return { ok: true, provider: p, cookie_file_removed: removedFile, sessions_removed: removedSessions };
}

function cookieOf(provider) {
  ensureLoaded();
  const p = String(provider || '').trim().toLowerCase();
  if (!hasProvider(p)) throw err('NOT_FOUND', '未知 provider: ' + p, 404);
  const j = readCookieObj(p);
  if (!j) throw err('NOT_FOUND', '该 provider 尚无已保存 Cookie: ' + p, 404);
  return { provider: p, cookie: j.cookie, updated_at: j.updated_at, source: j.source || '' };
}

// routes 层用：无记录返回 null 而不是抛错（兼容 lead 的 routes/panauth.js 调用 PA.getCookie）
function getCookie(provider) {
  ensureLoaded();
  const p = String(provider || '').trim().toLowerCase();
  if (!hasProvider(p)) return null;
  return readCookieObj(p);
}

// ---- 注入点：URL/站点 → provider 与 Cookie ----
const URL_MATCH = [
  ['quark', ['pan.quark.cn', 'drive.quark.cn']],
  ['uc', ['drive.uc.cn', 'buc.cn']],
  ['115', ['115.com', '115cdn.com', 'cdnpro.115', '115pc']],
  ['aliyun', ['alipan.com', 'aliyundrive.com', 'aliyundrive.net']],
  ['baidu', ['pan.baidu.com', 'pcs.baidu.com']],
  ['189', ['cloud.189.cn', 'e.189.cn', '189.cn', 'dlife']],
  ['wogg', ['wogg.', '2xiaopan', 'xhww.net']],
  ['pansou', ['pansou.', '60766.xyz']]
];

function alistHosts() {
  return String(process.env.WEBTV_ALIST_HOSTS || '').split(',').map(function (h) { return h.trim(); }).filter(Boolean);
}

function providerForUrl(input) {
  let s = '';
  if (typeof input === 'string') s = input;
  else if (input && typeof input === 'object') {
    s = [input.url, input.api, input.play_url, input.ext, input.referer]
      .map(function (v) { return typeof v === 'string' ? v : ''; }).join(' ');
  }
  if (!s) return '';
  for (let n = 0; n < URL_MATCH.length; n++) {
    const subs = URL_MATCH[n][1];
    for (let i = 0; i < subs.length; i++) {
      if (s.indexOf(subs[i]) >= 0) return URL_MATCH[n][0];
    }
  }
  const ah = alistHosts();
  for (let i = 0; i < ah.length; i++) { if (ah[i] && s.indexOf(ah[i]) >= 0) return 'alist'; }
  if (s.indexOf('/@d/') >= 0 || s.indexOf('/@p/') >= 0) return 'alist'; // AList 公开目录前缀
  return '';
}

function getCookieFor(urlOrSite) {
  const p = providerForUrl(urlOrSite);
  if (!p) return '';
  const j = readCookieObj(p);
  if (!j) return '';
  return j.cookie || '';
}

// 便利导出（lead 要求）：只按 URL 取 Cookie（与 getCookieFor 同实现，名字更直白）
function cookieForUrl(url) {
  return getCookieFor(url);
}

module.exports = {
  UA,
  PROVIDER_IDS,
  listProviders,
  hasProvider,
  start,
  status,
  manual,
  logout,
  cookieOf,
  getCookie,
  providerForUrl,
  getCookieFor,
  cookieForUrl,
  readCookieObj,
  _internals: { sessions: sessions, httpReq: httpReq, PAN_DIR: PAN_DIR }
};
