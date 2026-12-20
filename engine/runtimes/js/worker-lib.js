'use strict';
// engines/js/worker-lib.js —— JS 爬虫运行环境（在 worker 线程的已自毁 realm 里构建沙箱）
//
// 职责：
//   1) vm.createContext 白名单沙箱（禁 require/process/fs；默认禁沙箱内 eval/Function）
//   2) 注入 req/fetch/joinUrl/pdfa/pdfh/pd/jsp/base64/md5/console 等 TVBox 常用 API
//      —— 其中 HTTP 是通过同步 RPC 由主线程真实抓取的（保证 drpy 的同步语义）
//   3) 两代脚本适配：
//        FongMi/TV 风格：脚本自带 home/homeVod/category/detail/play/search 函数
//        drpy/hipy 风格：只有 var rule={title,host,url,searchUrl,detailUrl,class_parse,一级,二级,搜索}，由本文件通用渲染
//   4) 输出统一规整成契约 §3 的 Vod / Category / detail / play 结构
const vm = require('node:vm');
const wh = require('./html.js');
const wu = require('./util.js');

const MEDIA_RE = /\.(m3u8|mp4|flv)(\?|#|$)/i;
const SPLIT_FLAGS = /\$\$\$|\$\$|\|\|\|/;

function str(v) { return v == null ? '' : String(v); }
function trimStr(v) { return str(v).trim(); }

function pick(d, names) {
  if (!d || typeof d !== 'object') return '';
  for (var i = 0; i < names.length; i++) {
    var v = d[names[i]];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return '';
}

function asObj(v) {
  if (v == null) return {};
  if (typeof v === 'string') {
    var s = v.trim();
    if (!s) return {};
    if (s.charAt(0) === '{' || s.charAt(0) === '[') {
      try { return JSON.parse(s); } catch (e) { return {}; }
    }
    return {};
  }
  if (Array.isArray(v)) {
    for (var i = 0; i < v.length; i++) { var o = asObj(v[i]); if (o && Object.keys(o).length) return o; }
    return {};
  }
  if (typeof v === 'object') return v;
  return {};
}

function safeJson(v) {
  try { return JSON.parse(JSON.stringify(v)); } catch (e) {
    try { return String(v); } catch (e2) { return null; }
  }
}

// ---------------- 规整（契约 §3） ----------------

function normVod(site, raw) {
  var o = asObj(raw);
  return {
    site: str(site && site.key),
    site_name: str((site && (site.name || site.key)) || ''),
    vod_id: str(pick(o, ['vod_id', 'id', 'ids', 'vodId', 'vid'])),
    vod_name: str(pick(o, ['vod_name', 'name', 'title', 'vodName'])),
    vod_pic: str(pick(o, ['vod_pic', 'pic', 'img', 'cover', 'vodPic'])),
    vod_remarks: str(pick(o, ['vod_remarks', 'remarks', 'note', 'vodRemarks', 'desc'])),
    vod_year: str(pick(o, ['vod_year', 'year', 'vodYear'])),
    vod_area: str(pick(o, ['vod_area', 'area', 'vodArea'])),
    vod_lang: str(pick(o, ['vod_lang', 'lang', 'language', 'vodLang'])),
    type_id: str(pick(o, ['type_id', 'tid', 'typeId', 'class'])),
    type_name: str(pick(o, ['type_name', 'typeName', 'tname'])),
    vod_actor: str(pick(o, ['vod_actor', 'actor', 'actors', 'vodActor'])),
    vod_director: str(pick(o, ['vod_director', 'director', 'vodDirector'])),
    vod_content: str(pick(o, ['vod_content', 'content', 'intro', 'desc', 'vodContent'])),
    vod_score: str(pick(o, ['vod_score', 'score', 'vodScore'])),
    vod_play_from: str(pick(o, ['vod_play_from', 'play_from', 'playFrom', 'from'])),
    vod_play_url: str(pick(o, ['vod_play_url', 'play_url', 'playUrl', 'urls']))
  };
}

function normClass(raw) {
  var o = asObj(raw);
  return {
    type_id: str(pick(o, ['type_id', 'id', 'tid', 'typeId'])),
    type_name: str(pick(o, ['type_name', 'name', 'title', 'typeName'])),
    type_pid: str(pick(o, ['type_pid', 'pid', 'typePid']) || '0')
  };
}

function splitPlay(playFrom, playUrl) {
  var pf = trimStr(playFrom);
  var pu = trimStr(playUrl);
  var flags = pf ? pf.split(SPLIT_FLAGS).map(function (s) { return s.trim(); }).filter(Boolean) : [];
  var groups = {};
  if (pu) {
    var urlGroups = pu.split(SPLIT_FLAGS);
    for (var i = 0; i < urlGroups.length; i++) {
      var flag = flags[i] || ('线路' + (i + 1));
      var eps = String(urlGroups[i]).split('#').map(function (seg) {
        seg = seg.trim();
        if (!seg) return null;
        var sp = seg.indexOf('$');
        if (sp >= 0) return { name: seg.slice(0, sp).trim() || ('第' + (1) + '集'), url: seg.slice(sp + 1).trim() };
        return { name: seg, url: seg };
      }).filter(Boolean);
      groups[flag] = eps;
      if (flags.indexOf(flag) < 0) flags.push(flag);
    }
  }
  if (!flags.length) flags = Object.keys(groups);
  return { flags: flags, groups: groups, order: flags.slice() };
}

function pickEpisodes(flags, groups) {
  for (var i = 0; i < flags.length; i++) {
    var eps = groups[flags[i]] || [];
    for (var j = 0; j < eps.length; j++) if (MEDIA_RE.test(eps[j].url)) return flags[i];
  }
  return flags[0] || '';
}

// ---------------- 从链接里提 vod_id ----------------

function vidFromLink(link) {
  var s = trimStr(link);
  if (!s) return '';
  var q = s.indexOf('?');
  if (q >= 0) {
    var qs = s.slice(q + 1).split('&');
    var cand = '';
    for (var i = 0; i < qs.length; i++) {
      var kv = qs[i].split('=');
      var k = decodeURIComponent(kv[0] || '');
      if (/^(id|ids|vid|vodid|aid|bookid|vid_?id)$/i.test(k)) { cand = decodeURIComponent((kv[1] || '').split('#')[0]); break; }
    }
    if (cand) return cand;
    s = s.slice(0, q);
  }
  s = s.replace(/\/+$/, '');
  var seg = s.split('/').filter(Boolean).pop() || s;
  seg = seg.replace(/\.(html?|shtml|php|aspx?)$/i, '');
  return seg || trimStr(link);
}

// ---------------- 选择器规则解析（drpy 的 ';' 分栏写法） ----------------

function splitSemis(s) {
  return String(s == null ? '' : s).split(';').map(function (x) { return x.trim(); }).filter(function (x) { return x !== ''; });
}

function listRules(def) {
  var out = { scope: '', title: '', img: '', desc: '', link: '', text: '' };
  if (def && typeof def === 'object' && !Array.isArray(def)) {
    out.scope = trimStr(pick(def, ['selector', 'sel', 'scope', 'list', 'body']));
    out.title = trimStr(pick(def, ['title', 'name']));
    out.img = trimStr(pick(def, ['img', 'pic', 'image']));
    out.desc = trimStr(pick(def, ['desc', 'remarks', 'subtitle', 'note']));
    out.link = trimStr(pick(def, ['url', 'link', 'href']));
    out.text = trimStr(pick(def, ['text']));
    return out;
  }
  var p = splitSemis(def);
  // drpy double=true 的推荐规则为 6 段：outer;inner;title;img;desc;link
  if (p.length >= 6 && !/href|url/i.test(p[4] || '') && /href|url/i.test(p[5] || '')) {
    out.scope = p[0] + '&&' + p[1];
    out.title = p[2] || '';
    out.img = p[3] || '';
    out.desc = p[4] || '';
    out.link = p[5] || '';
    return out;
  }
  out.scope = p[0] || '';
  out.title = p[1] || '';
  out.img = p[2] || '';
  out.desc = p[3] || '';
  out.link = p[4] || '';
  return out;
}

// 支持 '&&' 链的节点选择（drpy 的 class_parse/一级 scope 常写成 '.nav&&ul&&li'）
function selNodes(root, rule) {
  var r = trimStr(rule);
  if (!r) return [root];
  if (r.indexOf('&&') >= 0) {
    var steps = r.split('&&').map(function (s) { return s.trim(); }).filter(Boolean);
    var cur = [root];
    for (var i = 0; i < steps.length; i++) {
      var next = [];
      for (var c = 0; c < cur.length; c++) {
        var found = wh.selectAll(cur[c], steps[i]);
        for (var j = 0; j < found.length; j++) next.push(found[j]);
      }
      cur = next;
      if (!cur.length) return [];
    }
    return cur;
  }
  return wh.selectAll(root, r);
}

function createRuntime(opts) {
  opts = opts || {};
  var site = opts.site || {};
  var logTo = opts.log || function () {};
  var rpcSync = opts.rpcSync || function () { throw new Error('runtime: no rpc channel'); };
  var sleepMs = opts.sleep || function (ms) {
    var end = Date.now() + Math.min(Number(ms) || 0, 3000);
    while (Date.now() < end) { /* busy wait */ }
  };
  var source = String(opts.scriptSource == null ? '' : opts.scriptSource);
  var scriptPath = String(opts.scriptPath || 'spider.js');
  var allowEval = !!opts.allowEval;
  var ua = str(site.ua) || wu.UA_MOBILE;
  var baseHost = str(site.api || '');

  // ---- HTTP：同步 RPC 到宿主线程真实抓取 ----
  var HTTP_CACHE = new Map();
  function httpCall(url, o) {
    o = o || {};
    if (typeof o === 'string') o = { method: o };
    var target = trimStr(url);
    if (!target) throw new Error('req: empty url');
    var method = String(o.method || 'GET').toUpperCase();
    var body = o.body != null ? o.body : (o.data != null ? o.data : null);
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      var pairs = [];
      for (var k in body) if (Object.prototype.hasOwnProperty.call(body, k)) pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(body[k]));
      body = pairs.join('&');
    }
    if (typeof body === 'string' && method === 'GET') { target += (target.indexOf('?') >= 0 ? '&' : '?') + body; body = null; }
    var ck = method + ' ' + target + ' ' + (body == null ? '' : String(body)).slice(0, 200);
    var now = Date.now();
    var hit = HTTP_CACHE.get(ck);
    if (hit && hit.exp > now) return hit.val;
    var headers = Object.assign({ 'User-Agent': ua }, o.headers || {});
    var payload = {
      kind: 'http', url: target, method: method, headers: headers,
      body: body == null ? null : String(body),
      timeout: Math.max(1000, Number(o.timeout) || 15000),
      redirect: o.redirect === false ? 0 : 5,
      binary: !!o.binary
    };
    var res = rpcSync(payload, payload.timeout + 8000);
    var val = {
      status: Number(res && res.status) || 0,
      headers: (res && res.headers) || {},
      url: (res && res.url) || target,
      text: res && res.text != null ? String(res.text) : '',
      base64: (res && res.base64) || ''
    };
    if (HTTP_CACHE.size > 240) HTTP_CACHE.clear();
    HTTP_CACHE.set(ck, { val: val, exp: now + 30000 });
    return val;
  }

  function req(url, o) {
    var r = httpCall(url, o);
    if (o && o.binary) return r.base64;
    return r.text;
  }

  function fetchRes(url, o) {
    var r = httpCall(url, o);
    return {
      status: r.status,
      ok: r.status >= 200 && r.status < 300,
      headers: r.headers,
      url: r.url,
      body: r.text,
      text: function () { return r.text; },
      json: function () { try { return JSON.parse(r.text); } catch (e) { return null; } },
      base64: function () { return r.base64; },
      toString: function () { return r.text; }
    };
  }

  function joinUrl(base, rel) {
    if (rel == null || rel === '') return str(base);
    // util.joinUrl(base, url)：base 在前。曾有 absoluteUrl(url, base) 参数顺序写反，
    // 导致所有相对链接都被解析成站点根（vod_id 变成 "127.0.0.1:8896"、detail 全空）。
    return wu.joinUrl(str(base || baseHost), String(rel));
  }

  function createMubanMap() {
    var defs = {
      mxpro: {
        title: '',
        class_parse: '.navbar-items li:gt(1):lt(8);a&&Text;a&&href;/(\\d+).html',
        play_parse: true,
        lazy: '',
        limit: 6,
        '推荐': '.tab-list.active;a.module-poster-item.module-item;.module-poster-item-title&&Text;.lazyload&&data-original;.module-item-note&&Text;a&&href',
        '一级': 'body a.module-poster-item.module-item;a&&title;.lazyload&&data-original;.module-item-note&&Text;a&&href',
        '二级': {
          title: 'h1&&Text;.module-info-tag&&Text',
          img: '.lazyload&&data-original',
          desc: '.module-info-item:eq(1)&&Text;.module-info-item:eq(2)&&Text;.module-info-item:eq(3)&&Text',
          content: '.module-info-introduction&&Text',
          tabs: '.module-tab-item',
          lists: '.module-play-list:eq(#id) a'
        },
        '搜索': 'body .module-item;.module-card-item-title&&Text;.lazyload&&data-original;.module-item-note&&Text;a&&href;.module-info-item-content&&Text'
      },
      mxone5: {
        title: '',
        class_parse: '.nav-menu-items&&li;a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        lazy: '',
        limit: 6,
        '推荐': '.module-list;.module-items&&.module-item;a&&title;img&&data-src;.module-item-text&&Text;a&&href',
        '一级': '.module-items .module-item;a&&title;img&&data-src;.module-item-text&&Text;a&&href',
        '二级': {
          title: 'h1&&Text;.tag-link&&Text',
          img: '.module-item-pic&&img&&data-src',
          desc: '.video-info-items:eq(0)&&Text;.video-info-items:eq(1)&&Text;.video-info-items:eq(2)&&Text;.video-info-items:eq(3)&&Text',
          content: '.vod_content&&Text',
          tabs: '.module-tab-item',
          lists: '.module-player-list:eq(#id) a'
        },
        '搜索': '.module-items .module-search-item;a&&title;img&&data-src;.video-serial&&Text;a&&href'
      },
      '首图': {
        title: '',
        class_parse: '.myui-header__menu li.hidden-sm:gt(0):lt(5);a&&Text;a&&href;/(\\d+).html',
        play_parse: true,
        lazy: '',
        limit: 6,
        '推荐': 'ul.myui-vodlist.clearfix;li;a&&title;a&&data-original;.pic-text&&Text;a&&href',
        '一级': '.myui-vodlist li;a&&title;a&&data-original;.pic-text&&Text;a&&href',
        '二级': {
          title: '.myui-content__detail .title&&Text;.myui-content__detail p:eq(-2)&&Text',
          img: '.myui-content__thumb .lazyload&&data-original',
          desc: '.myui-content__detail p:eq(0)&&Text;.myui-content__detail p:eq(1)&&Text;.myui-content__detail p:eq(2)&&Text',
          content: '.content&&Text',
          tabs: '.nav-tabs:eq(0) li',
          lists: '.myui-content__list:eq(#id) li'
        },
        '搜索': '#searchList li;a&&title;.lazyload&&data-original;.pic-text&&Text;a&&href;.detail&&Text'
      },
      '首图2': {
        title: '',
        class_parse: '.stui-header__menu li:gt(0):lt(7);a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        lazy: '',
        limit: 6,
        '推荐': 'ul.stui-vodlist.clearfix;li;a&&title;.lazyload&&data-original;.pic-text&&Text;a&&href',
        '一级': '.stui-vodlist li;a&&title;.lazyload&&data-original;.pic-text&&Text;a&&href',
        '二级': {
          title: '.stui-content__detail .title&&Text;.stui-content__detail p:eq(-2)&&Text',
          img: '.stui-content__thumb .lazyload&&data-original',
          desc: '.stui-content__detail p:eq(0)&&Text;.stui-content__detail p:eq(1)&&Text;.stui-content__detail p:eq(2)&&Text',
          content: '.detail&&Text',
          tabs: '.stui-pannel__head h3',
          lists: '.stui-content__playlist:eq(#id) li'
        },
        '搜索': 'ul.stui-vodlist__media:eq(0) li,ul.stui-vodlist:eq(0) li,#searchList li;a&&title;.lazyload&&data-original;.pic-text&&Text;a&&href;.detail&&Text'
      },
      vfed: {
        title: '',
        class_parse: '.fed-pops-navbar&&ul.fed-part-rows&&a;a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        lazy: '',
        limit: 6,
        '推荐': 'ul.fed-list-info.fed-part-rows;li;a.fed-list-title&&Text;a&&data-original;.fed-list-remarks&&Text;a&&href',
        '一级': '.fed-list-info&&li;a.fed-list-title&&Text;a&&data-original;.fed-list-remarks&&Text;a&&href',
        '二级': {
          title: 'h1.fed-part-eone&&Text;.fed-deta-content&&ul&&li--span&&Text',
          img: '.fed-list-info&&a&&data-original',
          desc: '.fed-deta-content&&ul&&li:eq(1)&&Text;.fed-deta-content&&ul&&li:eq(2)&&Text;.fed-deta-content&&ul&&li:eq(3)&&Text',
          content: '.fed-part-esan&&Text',
          tabs: '.fed-drop-boxs&&ul.fed-part-rows&&li',
          lists: '.fed-play-item:eq(#id)&&ul:eq(1)&&li'
        },
        '搜索': '.fed-deta-info;h1&&Text;.lazyload&&data-original;.fed-list-remarks&&Text;a&&href;.fed-deta-content&&Text'
      },
      '短视': {
        title: '',
        class_parse: '.nav-menu-items&&li;a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        '一级': '.public-list-box;a&&title;img&&data-src;.public-list-prb&&Text;a&&href',
        '二级': {
          title: 'h3&&Text',
          img: '.detail-pic img&&data-src',
          desc: '.slide-info-remarks&&Text',
          content: '#height_limit&&Text',
          tabs: '.anthology-tab a',
          lists: '.anthology-list-play:eq(#id) li'
        },
        '搜索': '.public-list-box;a&&title;img&&data-src;.public-list-prb&&Text;a&&href'
      },
      '短视2': {
        title: '',
        class_parse: '.flex.around .nav-link;a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        '一级': '.public-list-exp;a&&title;img&&data-src;.ft2&&Text;a&&href',
        '二级': {
          title: '.slide-info-title&&Text',
          img: '.detail-pic img&&data-src',
          desc: '.slide-info-remarks&&Text',
          content: '#height_limit&&Text',
          tabs: '.anthology-tab a',
          lists: '.anthology-list-play:eq(#id) li'
        },
        '搜索': '.public-list-box;a&&title;img&&data-src;.public-list-prb&&Text;a&&href'
      },
      '海螺2': {
        title: '',
        class_parse: '.nav_list li;a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        '一级': '.vodlist_wi li;a&&title;a&&data-original;.pic_text&&Text;a&&href',
        '二级': {
          title: 'h2&&Text',
          img: '.lazyload&&data-original',
          desc: '.content_detail li:eq(1)&&Text',
          content: '.content_desc&&Text',
          tabs: '.play_source_tab a',
          lists: '.content_playlist:eq(#id) li'
        },
        '搜索': '.vodlist li;a&&title;a&&data-original;.pic_text&&Text;a&&href'
      },
      '海螺3': {
        title: '',
        class_parse: '.hl-menus li;a&&Text;a&&href;.*/(.*?).html',
        play_parse: true,
        '一级': '.hl-vod-list li;a&&title;a&&data-original;.hl-pic-text&&Text;a&&href',
        '二级': {
          title: '.hl-dc-title&&Text',
          img: '.hl-item-thumb&&data-original',
          desc: '.hl-dc-content li:eq(1)&&Text',
          content: '.hl-content-text&&Text',
          tabs: '.hl-plays-from a',
          lists: '.hl-plays-list:eq(#id) li'
        },
        '搜索': '.hl-one-list li;a&&title;a&&data-original;.hl-pic-text&&Text;a&&href'
      }
    };
    defs.mx = defs.mxpro;
    return new Proxy(defs, {
      get: function (target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop !== 'then' && prop !== 'toJSON') {
          target[prop] = { '二级': {} };
          return target[prop];
        }
        return undefined;
      }
    });
  }
  var mubanMap = createMubanMap();

  // ---- 沙箱 API ----
  var api = {
    site: safeJson(site),
    HOST: baseHost,
    muban: mubanMap,
    MOBILE_UA: wu.UA_MOBILE,
    PC_UA: wu.UA_PC || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    UC_UA: wu.UA_MOBILE,
    IOS_UA: wu.UA_MOBILE,
    req: req,
    request: req,
    fetch: fetchRes,
    joinUrl: joinUrl,
    urljoin: joinUrl,
    urlJoin: joinUrl,
    absoluteUrl: function (u) { return wu.joinUrl(baseHost, String(u || '')); },
    pdfa: function (html, rule) { return wh.pdfa(html, rule); },
    pdfh: function (html, rule, base) { return wh.pdfh(html, rule, base); },
    pd: function (html, rule, base) { return wh.pdfh(html, rule, base); },
    pdfl: function (html, rule) { return wh.pdfa(html, rule); },
    parseHtml: function (html) { return wh.parse(html); },
    jsp: {
      pdfh: function (html, rule) { return wh.pdfh(html, rule); },
      pdfa: function (html, rule) { return wh.pdfa(html, rule); },
      pd: function (html, rule) { return wh.pdfh(html, rule); },
      parse: function (html) { return wh.parse(html); },
      json: function (o, path) { return wh.pdJson(o, path); }
    },
    base64: {
      encode: function (s) { return wu.b64encode(s); },
      decode: function (s) { return wu.b64decode(s); }
    },
    btoa: function (s) { return wu.b64encode(s); },
    atob: function (s) { return wu.b64decode(s); },
    md5: function (s) { return wu.md5(s); },
    sha1: function (s) { return wu.sha1(s); },
    sha256: function (s) { return wu.sha256(s); },
    hmacSha1: function (k, s) { return wu.hmacSha1(k, s); },
    aesEncrypt: function (t, k, iv) { return wu.aesEncrypt(t, k, iv); },
    aesDecrypt: function (t, k, iv) { return wu.aesDecrypt(t, k, iv); },
    urlencode: function (s) { return wu.urlencode(s); },
    urldecode: function (s) { return wu.urldecode(s); },
    ua: ua,
    sleep: function (ms) { sleepMs(ms); },
    console: {
      log: function () { logTo('[' + scriptPath + '] ' + Array.prototype.map.call(arguments, function (a) { return typeof a === 'object' ? JSON.stringify(safeJson(a)) : String(a); }).join(' ')); },
      info: function () { api.console.log.apply(null, arguments); },
      warn: function () { api.console.log.apply(null, arguments); },
      error: function () { api.console.log.apply(null, arguments); },
      debug: function () { api.console.log.apply(null, arguments); }
    },
    local: {
      get: function (k) { return LOCAL.has(String(k)) ? LOCAL.get(String(k)) : null; },
      set: function (k, v) { LOCAL.set(String(k), v); return v; }
    },
    $js: {
      toString: function (fn) { return typeof fn === 'function' ? fn.toString() : String(fn == null ? '' : fn); }
    },
    JSON: JSON, Math: Math, Date: Date, String: String, Number: Number, Boolean: Boolean,
    Array: Array, Object: Object, RegExp: RegExp, Error: Error, parseInt: parseInt,
    parseFloat: parseFloat, isNaN: isNaN, encodeURIComponent: encodeURIComponent,
    decodeURIComponent: decodeURIComponent, encodeURI: encodeURI, decodeURI: decodeURI,
    escape: typeof escape === 'function' ? escape : undefined,
    unescape: typeof unescape === 'function' ? unescape : undefined,
    TextDecoder: undefined,
    module: { exports: {} },
    __JS_SPIDER__: null
  };
  api.exports = api.module.exports;
  var LOCAL = new Map();

  var sandbox = Object.create(null);
  for (var k in api) if (Object.prototype.hasOwnProperty.call(api, k)) { if (api[k] !== undefined) sandbox[k] = api[k]; }

  // 检测 FongMi / 影视TV QuickJS 无参工厂模块（如 tvbox 14 号追剧线路：export default function(site) + _qjsHostReq）
  var rawSrc = String(source || '');
  var isQjsFactory = /export\s+default\s+(?:async\s+)?function\b/.test(rawSrc) || /_qjsHostReq/.test(rawSrc);
  if (isQjsFactory) {
    sandbox.req = function qjsHostReq(url, obj) {
      var o = obj && typeof obj === 'object' ? Object.assign({}, obj) : {};
      var wantBase64 = o.buffer === 2 || o.toBase64 === true;
      var r = httpCall(url, Object.assign({}, o, { binary: wantBase64 }));
      var content = wantBase64 ? r.base64 : r.text;
      return {
        code: r.status,
        status: r.status,
        headers: r.headers || {},
        content: content,
        body: content,
        url: r.url
      };
    };
    sandbox.globalThis = sandbox;
    sandbox.global = sandbox;
    sandbox.self = sandbox;
  }

  var context = vm.createContext(sandbox, { codeGeneration: { strings: allowEval, wasm: false }, name: 'lunatv-js:' + str(site.key) });

  // 兼容 ESM `import ... from '...'` 与 `export default ...` 写法
  var execSource = rawSrc
    .replace(/(^|[\r\n])\s*import\s+[^;\r\n]+?from\s+['"][^'"]+['"]\s*;?/g, '$1/* import shimmed */')
    .replace(/(^|[\r\n])\s*import\s+['"][^'"]+['"]\s*;?/g, '$1/* side-effect import shimmed */')
    .replace(/(^|[\r\n])\s*export\s+default\s+/g, '$1module.exports = ')
    .replace(/(^|[\r\n])\s*export\s+(?=(async\s+)?function\b|const\b|let\b|var\b)/g, '$1');
  if (isQjsFactory) {
    // 放入局部模块作用域，避免脚本内部定义的 function req() 变量提升覆盖 globalThis.req
    execSource = '(function(module, exports) {\n' + execSource + '\n})(module, exports);';
  }

  var compiled = null;
  var loadError = null;
  try {
    compiled = new vm.Script(execSource, { filename: scriptPath, displayErrors: true });
    compiled.runInContext(context, { timeout: 15000, displayErrors: true });
  } catch (e) {
    loadError = e;
    logTo('[runtime] script load failed: ' + String(e && e.message || e));
  }

  var rawExported = (sandbox.__JS_SPIDER__ && (typeof sandbox.__JS_SPIDER__ === 'object' || typeof sandbox.__JS_SPIDER__ === 'function'))
    ? sandbox.__JS_SPIDER__
    : (sandbox.module ? sandbox.module.exports : null);
  if (typeof rawExported === 'function') {
    try {
      rawExported = rawExported({ key: str(site.key), ext: str(site.ext || '') });
    } catch (e) {
      if (!loadError) loadError = e;
      logTo('[runtime] factory export() failed: ' + String(e && e.message || e));
      rawExported = null;
    }
  }
  var exported = (rawExported && typeof rawExported === 'object') ? rawExported : null;
  if (exported && typeof exported.init === 'function') {
    try {
      exported.init(str(site.ext || ''));
    } catch (e) {
      logTo('[runtime] exported.init() warning: ' + String(e && e.message || e));
    }
  }
  function pickFn(name) {
    if (exported && typeof exported[name] === 'function') return exported[name].bind(exported);
    if (typeof sandbox[name] === 'function') return sandbox[name];
    return null;
  }

  var rule = (sandbox.rule && typeof sandbox.rule === 'object') ? sandbox.rule
    : ((exported && exported.rule && typeof exported.rule === 'object') ? exported.rule : {});
  var ruleHost = trimStr(rule.host || rule.homeUrl || '');
  if (/^https?:\/\//i.test(ruleHost)) {
    baseHost = ruleHost.replace(/\/+$/, '');
    sandbox.HOST = baseHost;
  }
  var tplName = trimStr(rule['模板'] || rule.template || '');
  if (tplName && mubanMap[tplName] && typeof mubanMap[tplName] === 'object') {
    var tplObj = mubanMap[tplName];
    Object.keys(tplObj).forEach(function (tk) {
      if (rule[tk] === undefined || rule[tk] === '') {
        rule[tk] = tplObj[tk];
      } else if (tk === '二级' && typeof rule[tk] === 'object' && typeof tplObj[tk] === 'object') {
        rule[tk] = Object.assign({}, tplObj[tk], rule[tk]);
      }
    });
  }
  var native = {
    home: pickFn('home'),
    homeVod: pickFn('homeVod'),
    homeContent: pickFn('homeContent'),
    category: pickFn('category'),
    categoryContent: pickFn('categoryContent'),
    detail: pickFn('detail'),
    detailContent: pickFn('detailContent'),
    play: pickFn('play'),
    playerContent: pickFn('playerContent'),
    search: pickFn('search'),
    searchContent: pickFn('searchContent'),
    proxy: pickFn('proxy'),
    init: pickFn('init')
  };
  var style = (native.home || native.homeContent || native.homeVod || native.category || native.categoryContent || native.search || native.searchContent) ? 'fongmi' : 'drpy';

  // ---- drpy 运行时状态 ----
  var LINK_MAP = new Map();   // vod_id -> 绝对链接
  var TID_MAP = new Map();    // type_id -> 分类链接

  function callNative(fn, args) {
    if (!fn) return null;
    var r = fn.apply(sandbox, args);
    if (typeof r === 'string') {
      var trimmed = r.trim();
      if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
        try { return JSON.parse(trimmed); } catch (e) {}
      }
      return safeJson(r);
    }
    return safeJson(r);
  }

  function pageUrl(tpl, vars) {
    var t = trimStr(tpl);
    if (!t) return '';
    if (t.indexOf('JS:') === 0) {
      var expr = t.slice(3);
      try {
        var val = vm.runInContext('(function(){ return ' + expr + '; })()', context, { timeout: 5000 });
        return str(val);
      } catch (e) { throw new Error('drpy JS: url failed: ' + String(e && e.message || e)); }
    }
    var out = t;
    if (vars) {
      for (var k in vars) if (Object.prototype.hasOwnProperty.call(vars, k)) {
        var v = encodeURIComponent(String(vars[k]));
        out = out.split('{' + k + '}').join(v).split('[' + k + ']').join(v).split('f' + k).join(v);
      }
    }
    if (vars && vars.wd != null) out = out.split('**').join(encodeURIComponent(String(vars.wd)));
    if (vars && vars.tid != null) out = out.split('fyclass').join(encodeURIComponent(String(vars.tid)));
    if (out.indexOf('fyfilter') >= 0) {
      var fltTpl = trimStr(rule.filter_url || '');
      var fltExpanded = fltTpl
        .replace(/\{\{[^}]*\}\}/g, '')
        .replace(/&{2,}/g, '&')
        .replace(/\/{2,}/g, '/');
      out = out.split('fyfilter').join(fltExpanded);
    }
    if (vars && vars.page != null) out = out.split('fypage').join(String(vars.page));
    if (/^https?:\/\//i.test(out)) return out;
    return joinUrl(baseHost, out);
  }

  function drpyClasses(body) {
    var out = [];
    var excludeRaw = trimStr(rule.class_exclude || '');
    var excludeSet = {};
    if (excludeRaw) {
      excludeRaw.split('&').forEach(function (x) {
        var t = trimStr(x);
        if (t) excludeSet[t] = true;
      });
    }
    var cn = trimStr(rule.class_name || '');
    var cu = trimStr(rule.class_url || '');
    if (cn && cu) {
      var cns = cn.split('&');
      var cus = cu.split('&');
      for (var ci = 0; ci < Math.min(cns.length, cus.length); ci++) {
        var nm0 = trimStr(cns[ci]);
        var tid0 = trimStr(cus[ci]);
        if (!nm0 || !tid0 || excludeSet[nm0]) continue;
        out.push({ type_id: tid0, type_name: nm0, type_pid: '0' });
      }
      if (out.length) return out;
    }

    var cp = rule.class_parse || rule.classParse;
    if (!cp) return [];
    var doc = wh.parse(body);
    var names = [], hrefs = [], matchRegex = null;
    if (typeof cp === 'object') {
      var scope0 = trimStr(pick(cp, ['selector', 'sel', 'scope'])) || 'a';
      var nameR = trimStr(pick(cp, ['name', 'title', 'text'])) || 'a&&Text';
      var hrefR = trimStr(pick(cp, ['url', 'link', 'href'])) || 'a&&href';
      var rx0 = trimStr(pick(cp, ['regex', 'match']));
      if (rx0) { try { matchRegex = new RegExp(rx0); } catch (e) {} }
      selNodes(doc, scope0).forEach(function (nd) {
        names.push(wh.pdfh(nd, nameR));
        hrefs.push(wh.pdfh(nd, hrefR));
      });
    } else {
      var p = splitSemis(cp);
      var scope = p[0] || 'a';
      var nr = p[1] || 'a&&Text';
      var hr = p[2] || 'a&&href';
      if (p[3]) { try { matchRegex = new RegExp(p[3]); } catch (e) {} }
      selNodes(doc, scope).forEach(function (nd) {
        names.push(wh.pdfh(nd, nr));
        hrefs.push(wh.pdfh(nd, hr));
      });
    }
    for (var i = 0; i < names.length; i++) {
      var nm = trimStr(names[i]);
      if (!nm || excludeSet[nm]) continue;
      var href = trimStr(hrefs[i]);
      var abs = href ? joinUrl(baseHost, href) : '';
      var tid = '';
      if (matchRegex && href) {
        var m = href.match(matchRegex) || (abs ? abs.match(matchRegex) : null);
        if (m) tid = trimStr(m[1] != null ? m[1] : m[0]);
      }
      if (!tid) tid = abs ? (vidFromLink(abs) || String(i + 1)) : String(i + 1);
      if (TID_MAP.has(tid) && abs) tid = tid + '_' + (i + 1);
      if (abs) TID_MAP.set(tid, abs);
      out.push({ type_id: tid, type_name: nm, type_pid: '0' });
    }
    return out;
  }

  function jsonFieldVal(obj, expr) {
    if (!obj || !expr) return '';
    var alts = String(expr).split('||');
    for (var a = 0; a < alts.length; a++) {
      var part = trimStr(alts[a]);
      if (!part) continue;
      if (part.indexOf('+') >= 0) {
        var pieces = part.split('+').map(function (p) {
          var v = wh.pdJson(obj, trimStr(p));
          return v == null ? '' : String(v);
        }).filter(Boolean);
        if (pieces.length) return pieces.join('$');
      } else {
        var val = wh.pdJson(obj, part);
        if (val != null && String(val).trim() !== '') return String(val).trim();
      }
    }
    return '';
  }

  function drpyList(body, def, baseForLinks) {
    if (typeof def === 'string' && /^json:/i.test(trimStr(def))) {
      var jSpec = trimStr(def).slice(5);
      var jp = splitSemis(jSpec);
      var parsed = null;
      try {
        var trimmedBody = String(body || '').trim();
        var jStart = trimmedBody.indexOf('{');
        var aStart = trimmedBody.indexOf('[');
        if (aStart >= 0 && (jStart < 0 || aStart < jStart)) parsed = JSON.parse(trimmedBody.slice(aStart));
        else if (jStart >= 0) parsed = JSON.parse(trimmedBody.slice(jStart));
      } catch (e) { parsed = null; }
      if (!parsed) return [];
      var arr = jp[0] ? wh.pdJson(parsed, jp[0]) : parsed;
      if (!Array.isArray(arr)) return [];
      var jOut = [];
      for (var ji = 0; ji < arr.length; ji++) {
        var it = arr[ji];
        if (!it || typeof it !== 'object') continue;
        var jName = jsonFieldVal(it, jp[1] || 'title||name');
        var jPic = jsonFieldVal(it, jp[2] || 'cover||pic||img');
        var jDesc = jsonFieldVal(it, jp[3] || 'remarks||comment||desc');
        var jId = jsonFieldVal(it, jp[4] || 'id||vod_id');
        if (!jName && !jId) continue;
        if (jPic && jPic.indexOf('//') === 0) jPic = 'https:' + jPic;
        else if (jPic && !/^https?:\/\//i.test(jPic)) jPic = joinUrl(baseForLinks || baseHost, jPic);
        var jVid = jId || ('json_' + (ji + 1));
        jOut.push(normVod(site, {
          vod_id: jVid,
          vod_name: jName || jVid,
          vod_pic: jPic,
          vod_remarks: jDesc
        }));
      }
      return jOut;
    }
    var r = listRules(def);
    var doc = wh.parse(body);
    var nodes = r.scope ? selNodes(doc, r.scope) : [doc];
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var nd = nodes[i];
      var name = r.title ? wh.pdfh(nd, r.title) : '';
      var pic = r.img ? wh.pdfh(nd, r.img) : '';
      var desc = r.desc ? wh.pdfh(nd, r.desc) : '';
      var link = r.link ? wh.pdfh(nd, r.link) : '';
      var extraText = r.text ? wh.pdfh(nd, r.text) : '';
      if (!trimStr(name) && !trimStr(link)) continue;
      var abs = link ? joinUrl(baseForLinks || baseHost, link) : '';
      var vid = abs ? vidFromLink(abs) : ('auto_' + (i + 1));
      if (abs) LINK_MAP.set(vid, abs);
      out.push(normVod(site, {
        vod_id: vid,
        vod_name: trimStr(name) || trimStr(extraText) || vid,
        vod_pic: trimStr(pic),
        vod_remarks: trimStr(desc)
      }));
    }
    return out;
  }

  function drpyDetailBody(vid) {
    var tpl = rule.detailUrl || rule.detail_url;
    var target = '';
    if (LINK_MAP.has(vid)) target = LINK_MAP.get(vid);
    if (!target && tpl) target = pageUrl(tpl, { id: vid, fyid: vid, wd: vid });
    if (!target) target = joinUrl(baseHost, '/' + vid);
    return { url: target, body: req(target, { headers: { 'User-Agent': ua } }) };
  }

  function drpyDetail(vid) {
    var got = drpyDetailBody(vid);
    var body = got.body;
    var doc = wh.parse(body);
    var lv2 = rule['二级'] || rule.level2 || rule.detail || null;
    var o = {};
    var tabsSel = '', listsSel = '';
    if (lv2 && typeof lv2 === 'object' && !Array.isArray(lv2)) {
      o.title = trimStr(pick(lv2, ['title', 'name'])) || '';
      o.img = trimStr(pick(lv2, ['img', 'pic'])) || '';
      o.desc = trimStr(pick(lv2, ['desc'])) || '';
      o.content = trimStr(pick(lv2, ['content', 'intro'])) || '';
      o.year = trimStr(pick(lv2, ['year'])) || '';
      o.area = trimStr(pick(lv2, ['area'])) || '';
      o.actor = trimStr(pick(lv2, ['actor'])) || '';
      o.director = trimStr(pick(lv2, ['director'])) || '';
      tabsSel = trimStr(pick(lv2, ['tabs', 'tab', 'playFrom', 'play_from']));
      listsSel = trimStr(pick(lv2, ['lists', 'list', 'playList', 'play_url']));
    } else if (typeof lv2 === 'string' && lv2) {
      var p = splitSemis(lv2);
      o.title = p[0] || '';
      o.img = p[1] || '';
      o.desc = p[2] || '';
      o.content = p[3] || '';
      tabsSel = p[4] || '';
      listsSel = p[5] || '';
    }
    var name = o.title ? wh.pdfh(doc, o.title) : (wh.pdfh(doc, 'h1&&Text') || wh.pdfh(doc, 'title&&Text'));
    var pic = o.img ? wh.pdfh(doc, o.img) : '';
    var desc = o.desc ? wh.pdfh(doc, o.desc) : '';
    var content = o.content ? wh.pdfh(doc, o.content) : (desc || '');
    var groups = {}, flags = [];
    if (listsSel) {
      var tabNames = tabsSel ? selNodes(doc, tabsSel).map(function (n) { return trimStr(wh.pdfh(n, 'Text')); }).filter(Boolean) : [];
      var extractLinksFromNodes = function (nodeList) {
        var epsOut = [];
        for (var k = 0; k < nodeList.length; k++) {
          var nd = nodeList[k];
          var links = wh.selectAll(nd, 'a');
          if (!links.length) links = [nd];
          for (var j = 0; j < links.length; j++) {
            var href = wh.pdfh(links[j], 'href') || wh.pdfh(links[j], 'data-href');
            if (!href || href === '#' || /^javascript:/i.test(href)) continue;
            var nm = trimStr(wh.pdfh(links[j], 'Text')) || ('第' + (epsOut.length + 1) + '集');
            epsOut.push({ name: nm, url: joinUrl(got.url, href) });
          }
        }
        return epsOut;
      };
      if (listsSel.indexOf('#id') >= 0) {
        var maxTabs = Math.max(tabNames.length, 10);
        for (var ti = 0; ti < maxTabs; ti++) {
          var perSel = listsSel.split('#id').join(String(ti));
          var matched = selNodes(doc, perSel);
          if (!matched.length) {
            if (ti >= tabNames.length && ti > 0) break;
            continue;
          }
          var eps = extractLinksFromNodes(matched);
          if (eps.length) {
            var flag = tabNames[ti] || ('线路' + (flags.length + 1));
            if (groups[flag]) flag = flag + '_' + (ti + 1);
            groups[flag] = eps;
            flags.push(flag);
          }
        }
      } else {
        var containers = selNodes(doc, listsSel);
        for (var i = 0; i < containers.length; i++) {
          var flag2 = tabNames[i] || ('线路' + (i + 1));
          var eps2c = extractLinksFromNodes([containers[i]]);
          if (eps2c.length) {
            if (groups[flag2]) flag2 = flag2 + '_' + (i + 1);
            groups[flag2] = eps2c;
            flags.push(flag2);
          }
        }
      }
    }
    if (!flags.length) {
      var all = wh.selectAll(doc, 'a');
      var eps2 = [];
      for (var x = 0; x < all.length; x++) {
        var h = wh.pdfh(all[x], 'href');
        if (h && MEDIA_RE.test(h)) eps2.push({ name: trimStr(wh.pdfh(all[x], 'Text')) || ('第' + (eps2.length + 1) + '集'), url: joinUrl(got.url, h) });
      }
      if (eps2.length) { groups['线路1'] = eps2; flags.push('线路1'); }
    }
    var playUrl = flags.map(function (f) { return (groups[f] || []).map(function (e) { return e.name + '$' + e.url; }).join('#'); }).join('$$$');
    var vod = normVod(site, {
      vod_id: vid, vod_name: trimStr(name), vod_pic: trimStr(pic),
      vod_remarks: trimStr(desc), vod_year: o.year ? wh.pdfh(doc, o.year) : '',
      vod_area: o.area ? wh.pdfh(doc, o.area) : '',
      vod_actor: o.actor ? wh.pdfh(doc, o.actor) : '',
      vod_director: o.director ? wh.pdfh(doc, o.director) : '',
      vod_content: trimStr(content),
      vod_play_from: flags.join('$$$'),
      vod_play_url: playUrl
    });
    return { url: got.url, vod: vod, flags: flags, groups: groups };
  }

  function detailResult(vod, flags, groups) {
    var src = pickEpisodes(flags, groups);
    return {
      vod: vod,
      play_from: flags,
      episodes: groups[src] || [],
      episodes_src: src,
      episodes_by_src: groups
    };
  }

  function ensureLoaded() {
    if (loadError) throw new Error('SCRIPT_LOAD_FAILED: ' + String(loadError && loadError.message || loadError));
  }

  function dispatch(action, args) {
    args = args || {};
    ensureLoaded();
    var a = String(action || '').toLowerCase();

    if (a === 'init') {
      return {
        loaded: true, style: style, script: scriptPath,
        title: str(rule.title || rule.name || ''),
        host: str(rule.host || baseHost),
        native: Object.keys(native).filter(function (k) { return !!native[k]; }),
        hasRule: !!rule && Object.keys(rule).length > 0
      };
    }

    if (a === 'home') {
      if (native.homeContent) {
        var r1 = callNative(native.homeContent, [args.filter == null ? false : args.filter]) || {};
        return { 'class': (r1['class'] || r1.classes || []).map(normClass), list: (r1.list || []).map(function (v) { return normVod(site, v); }) };
      }
      if (native.home) {
        var r2 = callNative(native.home, [args.filter == null ? '' : args.filter]) || {};
        var cls2 = [];
        if (Array.isArray(r2)) cls2 = r2;
        else if (r2 && r2['class']) cls2 = r2['class'];
        var list2 = (r2 && r2.list) ? r2.list : [];
        if (native.homeVod) {
          var r3 = callNative(native.homeVod, []) || {};
          if ((!list2 || !list2.length) && r3 && r3.list) list2 = r3.list;
        }
        return { 'class': cls2.map(normClass), list: (list2 || []).map(function (v) { return normVod(site, v); }) };
      }
      if (native.homeVod) {
        var r4 = callNative(native.homeVod, []) || {};
        return { 'class': [], list: (r4.list || []).map(function (v) { return normVod(site, v); }) };
      }
      // drpy
      var homeTpl = rule.homeUrl || rule.home_url || '/';
      var homeUrl = pageUrl(homeTpl, {});
      var homeBody = req(homeUrl, { headers: { 'User-Agent': ua } });
      var cls = drpyClasses(homeBody);
      var rec = rule['推荐'] || '';
      var lv1 = rule['一级'] || rule.level1 || rule.list || '';
      var list = [];
      if (rec && rec !== '*' && rec !== '*;*;*;*;*' && typeof rec === 'string' && !rec.startsWith('js:')) {
        list = drpyList(homeBody, rec, homeUrl);
      }
      if (!list.length && lv1 && (typeof lv1 !== 'string' || !lv1.startsWith('js:'))) {
        list = drpyList(homeBody, lv1, homeUrl);
      }
      return { 'class': cls, list: list };
    }

    if (a === 'category') {
      var tid = str(args.tid != null ? args.tid : (args.type_id || ''));
      var page = Math.max(1, Number(args.page || args.pg || 1) || 1);
      if (native.categoryContent) {
        var c0 = callNative(native.categoryContent, [tid, page, args.filter == null ? false : args.filter, args.extend == null ? '' : args.extend]) || {};
        return { list: (c0.list || []).map(function (v) { return normVod(site, v); }), page: Number(c0.page || page), pagecount: Number(c0.pagecount || c0.page_count || 1), total: Number(c0.total || 0), limit: Number(c0.limit || 0) };
      }
      if (native.category) {
        var c1 = callNative(native.category, [tid, page, args.filter == null ? false : args.filter, args.extend == null ? '' : args.extend]) || {};
        return { list: (c1.list || []).map(function (v) { return normVod(site, v); }), page: Number(c1.page || page), pagecount: Number(c1.pagecount || c1.page_count || 1), total: Number(c1.total || 0), limit: Number(c1.limit || 0) };
      }
      var tpl = rule.url || '';
      var hasTemplatePlaceholders = /fyclass|fypage|\{tid\}|\{page\}/i.test(tpl);
      var catUrl = (hasTemplatePlaceholders || !TID_MAP.has(tid))
        ? pageUrl(tpl, { tid: tid, page: page })
        : TID_MAP.get(tid);
      if (!hasTemplatePlaceholders && TID_MAP.has(tid) && page > 1) {
        catUrl += (catUrl.indexOf('?') >= 0 ? '&' : '?') + 'pg=' + page;
      }
      var body = req(catUrl, { headers: { 'User-Agent': ua } });
      var lv = rule['一级'] || rule.level1 || rule.list || '';
      var items = drpyList(body, lv, catUrl);
      return { list: items, page: page, pagecount: 9999, total: items.length, limit: items.length };
    }

    if (a === 'detail') {
      var ids = args.ids != null ? args.ids : args.id;
      var one = Array.isArray(ids) ? ids[0] : (typeof ids === 'string' && ids.indexOf(',') >= 0 ? ids.split(',')[0] : ids);
      var vid = str(one);
      if (native.detailContent) {
        var d0 = callNative(native.detailContent, [[vid]]) || {};
        var v0 = (d0.list && d0.list[0]) || d0;
        var p0 = splitPlay(v0 && v0.vod_play_from, v0 && v0.vod_play_url);
        return detailResult(normVod(site, v0), p0.flags, p0.groups);
      }
      if (native.detail) {
        var d1 = callNative(native.detail, [vid]) || {};
        var v1 = (d1.list && d1.list[0]) || d1;
        var p1 = splitPlay(v1 && (v1.vod_play_from || v1.play_from), v1 && (v1.vod_play_url || v1.play_url));
        return detailResult(normVod(site, v1), p1.flags, p1.groups);
      }
      var det = drpyDetail(vid);
      return detailResult(det.vod, det.flags, det.groups);
    }

    if (a === 'search') {
      var wd = str(args.wd != null ? args.wd : (args.key || args.keyword || ''));
      var quick = !!(args.quick === true || Number(args.quick) === 1 || args.quick === '1');
      var pg = Math.max(1, Number(args.page || args.pg || 1) || 1);
      if (native.searchContent) {
        var s0 = callNative(native.searchContent, [wd, quick]) || {};
        return { list: (s0.list || []).map(function (v) { return normVod(site, v); }) };
      }
      if (native.search) {
        var s1 = callNative(native.search, [wd, quick, pg]) || {};
        return { list: (s1.list || []).map(function (v) { return normVod(site, v); }) };
      }
      var tpl2 = rule.searchUrl || rule.search_url || rule.url || '';
      if (!tpl2) throw new Error('SEARCH_UNSUPPORTED: rule.searchUrl 为空');
      var sUrl = pageUrl(tpl2, { wd: wd, page: pg });
      var sBody = req(sUrl, { headers: { 'User-Agent': ua } });
      var def = rule['搜索'] || rule.search || rule['一级'] || '';
      return { list: drpyList(sBody, def, sUrl) };
    }

    if (a === 'play') {
      var flag = str(args.flag != null ? args.flag : (args.from || ''));
      var vodId = str(args.id != null ? args.id : (args.vod_id || ''));
      var ep = Number(args.ep == null ? 1 : args.ep) || 1;
      var directUrl = str(args.url || '');
      if (native.playerContent && (directUrl || vodId)) {
        var target0 = directUrl;
        if (!target0) {
          var det0 = dispatch('detail', { ids: vodId });
          var list0 = (det0.episodes_by_src && det0.episodes_by_src[flag]) || det0.episodes || [];
          var pick0 = list0[ep - 1] || list0[0];
          target0 = pick0 ? pick0.url : '';
        }
        if (target0) {
          var pv = callNative(native.playerContent, [flag, target0, args.vipFlags || []]) || {};
          return {
            site: str(site.key), vod_id: vodId, flag: flag, ep: String(ep),
            url: str(pv.url || target0), type: 'm3u8',
            headers: pv.header || pv.headers || { 'User-Agent': ua },
            play_url: str(pv.playUrl || ''), parse: Number(pv.parse || 0),
            engine: 'js', name: str((args.name || ''))
          };
        }
      }
      if (native.play && (directUrl || vodId)) {
        var target1 = directUrl;
        if (!target1) {
          var det1 = dispatch('detail', { ids: vodId });
          var list1 = (det1.episodes_by_src && det1.episodes_by_src[flag]) || det1.episodes || [];
          var pick1 = list1[ep - 1] || list1[0];
          target1 = pick1 ? pick1.url : '';
        }
        if (target1) {
          var pr = callNative(native.play, [flag, target1, args.flags || []]) || {};
          return {
            site: str(site.key), vod_id: vodId, flag: flag, ep: String(ep),
            url: str(pr.url || target1), type: 'm3u8',
            headers: pr.header || pr.headers || { 'User-Agent': ua },
            play_url: str(pr.playUrl || ''), parse: Number(pr.parse || 0),
            engine: 'js', name: str((args.name || ''))
          };
        }
      }
      // drpy：从 detail 里取第 ep 集
      var det2 = dispatch('detail', { ids: vodId });
      var srcKey = (det2.episodes_by_src && flag && det2.episodes_by_src[flag]) ? flag : det2.episodes_src;
      var list2 = (det2.episodes_by_src && det2.episodes_by_src[srcKey]) || det2.episodes || [];
      var chosen = directUrl ? { url: directUrl, name: '' } : (list2[ep - 1] || list2[0]);
      if (!chosen || !chosen.url) throw new Error('PLAY_EMPTY: 找不到第 ' + ep + ' 集');
      var chosenUrl = str(chosen.url);
      var needsSniff = !MEDIA_RE.test(chosenUrl) && rule.play_parse !== false;
      return {
        site: str(site.key), vod_id: vodId, flag: srcKey, ep: String(ep),
        url: chosenUrl, type: 'm3u8', headers: { 'User-Agent': ua },
        play_url: '', parse: needsSniff ? 1 : 0, engine: 'js', name: str(chosen.name || '')
      };
    }

    if (a === 'proxy') {
      if (native.proxy) return callNative(native.proxy, [args.params || args, args]);
      throw new Error('PROXY_UNSUPPORTED: 脚本没有 proxy()');
    }

    throw new Error('BAD_ACTION: ' + action);
  }

  return {
    dispatch: dispatch,
    style: style,
    rule: safeJson(rule),
    native: Object.keys(native).filter(function (k) { return !!native[k]; }),
    loadError: loadError ? String(loadError && loadError.message || loadError) : null
  };
}

module.exports = { createRuntime: createRuntime, selNodes: selNodes, normVod: normVod, normClass: normClass, splitPlay: splitPlay, pickEpisodes: pickEpisodes, vidFromLink: vidFromLink, asObj: asObj, safeJson: safeJson };