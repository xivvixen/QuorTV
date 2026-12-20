'use strict';
// CMS 引擎（契约 §5.1）—— 主进程内，零第三方依赖
// 支持三种 type：
//   cms      : TVBox 标准 CMS JSON（ac=list / ac=videolist / ac=detail&ids=）
//   cms_xml  : 同上但返回 XML
//   cms_html : 直接抓网页 HTML（用自写轻量选择器）
//
// 统一对象见契约 §3.1，缺字段给 ""，不给 null。

const { buildUrl, joinUrl } = require('../lib/http');
const { parseXml, findAll, getText, decodeEntities } = require('../lib/xml');

const TEXT_FIELDS = ['vod_name', 'vod_pic', 'vod_remarks', 'vod_year', 'vod_area', 'vod_lang',
  'type_id', 'type_name', 'vod_actor', 'vod_director', 'vod_content', 'vod_score',
  'vod_play_from', 'vod_play_url'];

function str(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return '';
  return String(v).trim();
}

function stripTags(s) {
  return decodeEntities(String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''))
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function pick(obj, names) {
  for (let i = 0; i < names.length; i++) {
    const v = obj[names[i]];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return '';
}

// 统一 normalize：任何 CMS / XML / 爬虫的原始项 -> Vod（契约 §3.1）
// 列表接口（/api/home 与 /api/category）只需要这些字段。
// vod_content / vod_play_url / vod_actor 这类长字段一律不返回：
// ffzy.tv 的 ac=videolist 单页原始响应 488104 字节，裁成列表字段后约 8KB。
const LIST_FIELDS = ['vod_id', 'vod_name', 'vod_pic', 'vod_remarks', 'vod_year',
  'vod_area', 'vod_score', 'type_id', 'type_name', 'vod_time'];

function trimForList(vod) {
  const out = { site: vod.site, site_name: vod.site_name };
  LIST_FIELDS.forEach(function (k) {
    out[k] = vod[k] === undefined || vod[k] === null ? '' : vod[k];
  });
  return out;
}

function normalizeVod(site, raw) {
  const r = raw || {};
  const vod = {
    site: site.key,
    site_name: site.name,
    vod_id: str(pick(r, ['vod_id', 'id', 'ids', 'vodId'])),
    vod_name: stripTags(str(pick(r, ['vod_name', 'name', 'title']))),
    vod_pic: str(pick(r, ['vod_pic', 'pic', 'vod_pic_thumb', 'img'])),
    vod_remarks: stripTags(str(pick(r, ['vod_remarks', 'remarks', 'note', 'vod_note']))),
    vod_year: str(pick(r, ['vod_year', 'year'])),
    vod_area: str(pick(r, ['vod_area', 'area'])),
    vod_lang: str(pick(r, ['vod_lang', 'lang'])),
    type_id: str(pick(r, ['type_id', 'tid', 'typeId'])),
    type_name: stripTags(str(pick(r, ['type_name', 'typeName', 'tname']))),
    vod_actor: stripTags(str(pick(r, ['vod_actor', 'actor']))),
    vod_director: stripTags(str(pick(r, ['vod_director', 'director']))),
    vod_content: stripTags(str(pick(r, ['vod_content', 'vod_blurb', 'content', 'des', 'desc']))),
    vod_score: str(pick(r, ['vod_score', 'score'])),
    vod_play_from: str(pick(r, ['vod_play_from', 'play_from'])),
    vod_play_url: str(pick(r, ['vod_play_url', 'play_url']))
  };
  TEXT_FIELDS.forEach(function (k) {
    if (vod[k] === undefined || vod[k] === null) vod[k] = '';
  });
  return vod;
}

function normalizeCategory(raw) {
  const r = raw || {};
  return {
    type_id: str(pick(r, ['type_id', 'id', 'tid'])),
    type_name: stripTags(str(pick(r, ['type_name', 'name', 'title']))),
    type_pid: str(pick(r, ['type_pid', 'pid', 'parent']))
  };
}

// ---- XML 分支：<list><video><id>..</id>..<dl><dd flag="m3u8">...</dd></dl></video></list> / <class><ty id="" >名</ty></class>
function xmlToArray(xml, itemTag) {
  const root = parseXml(xml);
  const nodes = findAll(root, itemTag);
  return nodes.map(function (n) {
    const o = Object.assign({}, n.attrs);
    (n.children || []).forEach(function (c) {
      if (c.name === 'dl') {
        const dds = findAll(c, 'dd');
        if (dds.length) {
          const flags = [];
          const urls = [];
          dds.forEach(function (dd, idx) {
            const urlText = getText(dd);
            if (!urlText) return;
            flags.push(str(dd.attrs && dd.attrs.flag) || ('线路' + (idx + 1)));
            urls.push(urlText);
          });
          if (urls.length) {
            o.vod_play_from = flags.join('$$$');
            o.vod_play_url = urls.join('$$$');
          }
        }
        return;
      }
      const t = getText(c);
      if (t && o[c.name] === undefined) o[c.name] = t;
    });
    if (n.attrs.id && o.vod_id === undefined) o.vod_id = n.attrs.id;
    return o;
  });
}

function parseXmlPayload(body) {
  // 兼容 TVBox xml 接口最常见的两种结构
  const out = { class: [], list: [], page: 1, pagecount: 1, total: 0, limit: 20 };
  const clsNodes = findAll(parseXml(body), 'ty');
  out.class = clsNodes.map(function (n) {
    return { type_id: str(n.attrs.id), type_name: stripTags(getText(n)), type_pid: str(n.attrs.pid || '0') };
  });
  out.list = xmlToArray(body, 'video');
  if (!out.list.length) out.list = xmlToArray(body, 'vod');
  const m = {
    page: /<page>([\s\S]*?)<\/page>/i.exec(body),
    pagecount: /<pagecount>([\s\S]*?)<\/pagecount>/i.exec(body),
    total: /<total>([\s\S]*?)<\/total>/i.exec(body),
    limit: /<limit>([\s\S]*?)<\/limit>/i.exec(body)
  };
  Object.keys(m).forEach(function (k) { if (m[k]) out[k] = Number(m[k][1]) || out[k]; });
  return out;
}

// ---- HTML 分支：极简 CSS 选择器（.cls  #id  tag  tag.cls  [attr=val]） ----
function parseSelector(sel) {
  const parts = String(sel || '').trim().split(/\s+/).filter(Boolean);
  return parts.map(function (p) {
    const out = { tag: '', cls: '', id: '', attr: '' };
    const am = /\[([\w-]+)\s*=\s*["']?([^"']*)["']?\]/.exec(p);
    if (am) { out.attr = am[1]; out.attrVal = am[2]; p = p.slice(0, am.index); }
    const im = /#([\w-]+)/.exec(p);
    if (im) { out.id = im[1]; p = p.replace(im[0], ''); }
    const cm = /\.([\w-]+)/g;
    let m;
    const cls = [];
    while ((m = cm.exec(p))) cls.push(m[1]);
    out.cls = cls.join(' ');
    out.tag = p.replace(/\.[\w-]+/g, '').replace(/[#\[\]].*/g, '').trim().toLowerCase();
    return out;
  });
}

function parseHtmlNodes(html) {
  // 只建一层平铺的节点表（tagName / attrs / class / id / 起止位置），足够做常见站点的列表抓取
  const nodes = [];
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))*)\s*(\/?)>/g;
  const stack = [];
  let m;
  while ((m = re.exec(html))) {
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    if (closing) {
      const i = stack.map(function (x) { return x.name; }).lastIndexOf(name);
      if (i >= 0) {
        const node = stack[i];
        node.end = m.index;
        node.inner = html.slice(node.openEnd, m.index);
        stack.length = i;
      }
      continue;
    }
    const attrs = {};
    const ar = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    let am;
    while ((am = ar.exec(m[3] || ''))) attrs[am[1].toLowerCase()] = decodeEntities(am[2] !== undefined ? am[2] : am[3] !== undefined ? am[3] : am[4] || '');
    const node = {
      name: name,
      attrs: attrs,
      cls: attrs.class || '',
      id: attrs.id || '',
      start: m.index,
      openEnd: re.lastIndex,
      end: -1,
      inner: ''
    };
    nodes.push(node);
    if (!m[4] && ['img', 'br', 'input', 'meta', 'link', 'hr'].indexOf(name) < 0) stack.push(node);
    else { node.end = re.lastIndex; }
  }
  return nodes;
}

function matchSimple(node, part) {
  if (part.tag && node.name !== part.tag) return false;
  if (part.id && node.id !== part.id) return false;
  if (part.cls) {
    const have = String(node.cls).split(/\s+/);
    const want = part.cls.split(/\s+/);
    for (let i = 0; i < want.length; i++) if (have.indexOf(want[i]) < 0) return false;
  }
  if (part.attr && node.attrs[part.attr] !== part.attrVal) return false;
  return true;
}

function selectAll(html, selector) {
  const parts = parseSelector(selector);
  if (!parts.length) return [];
  const nodes = parseHtmlNodes(html);
  let hits = nodes.filter(function (n) { return matchSimple(n, parts[0]); });
  for (let i = 1; i < parts.length && hits.length; i++) {
    const part = parts[i];
    const next = [];
    hits.forEach(function (parent) {
      nodes.forEach(function (n) {
        if (n.start > parent.openEnd && (parent.end < 0 || n.start < parent.end) && matchSimple(n, part)) next.push(n);
      });
    });
    hits = next;
  }
  return hits;
}

function attrOf(node, name) {
  if (!node) return '';
  return decodeEntities(node.attrs[String(name).toLowerCase()] || '');
}

function textOf(node) {
  return stripTags(node ? node.inner : '');
}

const HTML_RULES = {
  item: '.module-item, .module-poster-item, .stui-vodlist__box, li.vod, .public-list-box, .vod-list-item',
  link: 'a',
  title: 'a',
  pic: 'img',
  remark: '.module-item-text, .module-item-note, .pic-text, .public-list-prb, .stui-vodlist__thumb'
};

function htmlVods(site, html) {
  const boxes = selectAll(html, HTML_RULES.item);
  const out = [];
  boxes.forEach(function (box) {
    const a = selectAll(box.inner, 'a')[0];
    const img = selectAll(box.inner, 'img')[0];
    const remarkNode = selectAll(box.inner, '.module-item-text')[0] ||
      selectAll(box.inner, '.module-item-note')[0] ||
      selectAll(box.inner, '.pic-text')[0] ||
      selectAll(box.inner, '.public-list-prb')[0];
    if (!a) return;
    let href = attrOf(a, 'href');
    let vid = '';
    const idm = /(\/vod\/detail\/id\/|\/voddetail\/|\/detail\/|\/vod\/)(\d+)/.exec(href);
    if (idm) vid = idm[2];
    if (!vid) {
      const qm = /[?&](?:id|ids|vod_id)=(\d+)/.exec(href);
      if (qm) vid = qm[1];
    }
    if (!vid) {
      const am = /(\d+)\.html/.exec(href);
      if (am) vid = am[1];
    }
    if (!vid) return;
    const raw = {
      vod_id: vid,
      vod_name: textOf(a) || attrOf(a, 'title'),
      vod_pic: attrOf(img, 'data-original') || attrOf(img, 'data-src') || attrOf(img, 'src'),
      vod_remarks: textOf(remarkNode),
      type_id: '',
      vod_play_from: '',
      vod_play_url: ''
    };
    out.push(normalizeVod(site, raw));
  });
  return out;
}

function isXmlBody(text) {
  return /^\s*<\?xml|^\s*<rss|^\s*<list/i.test(String(text || ''));
}

function looksLikeHtml(text) {
  return /<html|<div|<ul|<li/i.test(String(text || '').slice(0, 4000));
}

module.exports = {
  type: 'cms',
  rawNormalizeVod: normalizeVod,
  normalizeCategory: normalizeCategory,

  async init(site, ctx) {
    return { key: site.key };
  },

  // 剥离影视 App / TVBox 本地代理壳（如 http://127.0.0.1:10079/p/0/proxy/https://...）
  _unwrapApi(rawApi) {
    let s = String(rawApi || '').trim();
    const m = /^https?:\/\/(?:127\.0\.0\.1|localhost):(?:10079|9978)\/p\/\d+\/proxy\/(.+)$/i.exec(s);
    if (m && m[1]) {
      let inner = m[1].trim();
      if (/^https?%3a/i.test(inner)) {
        try { inner = decodeURIComponent(inner); } catch (_) {}
      }
      if (/^https?:\/\//i.test(inner)) return inner;
    }
    return s;
  },

  // 统一拉取 + 智能解析（CMS 三种返回形态都可能出现在同一个 api 上）
  async _fetch(site, params, ctx) {
    const cleanApi = this._unwrapApi(site.api);
    const url = buildUrl(cleanApi, params);
    const referer = site.referer || (function () {
      try { return new URL(cleanApi).origin + '/'; } catch (e) { return ''; }
    })();
    const res = await ctx.fetch(url, {
      timeout: site.timeout || 15000,
      headers: Object.assign({}, site.headers || {}, { Referer: referer })
    });
    const text = res.text();
    return { url: url, status: res.status, text: text };
  },

  _parseListPayload(site, text, wantClass) {
    const out = { class: [], list: [], page: 1, pagecount: 1, total: 0, limit: 20 };
    // 1) JSON
    const trimmed = String(text || '').trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      let j;
      try { j = JSON.parse(trimmed); } catch (e) { j = null; }
      if (j && typeof j === 'object') {
        if (Array.isArray(j.class)) out.class = j.class.map(normalizeCategory);
        const rawList = Array.isArray(j.list) ? j.list : [];
        out.list = rawList.map(function (x) { return normalizeVod(site, x); });
        out.page = Number(j.page || 1) || 1;
        out.pagecount = Number(j.pagecount || j.page_count || 1) || 1;
        out.total = Number(j.total || out.list.length) || out.list.length;
        out.limit = Number(j.limit || out.list.length || 20) || 20;
        return out;
      }
    }
    // 2) XML
    if (isXmlBody(text)) {
      const x = parseXmlPayload(text);
      out.class = x.class;
      out.list = x.list.map(function (v) { return normalizeVod(site, v); });
      out.page = x.page; out.pagecount = x.pagecount; out.total = x.total; out.limit = x.limit;
      return out;
    }
    // 3) HTML
    out.list = htmlVods(site, text);
    const catNodes = selectAll(text, '.nav-menu-item a').concat(selectAll(text, '.stui-header__menu a'));
    out.class = catNodes.map(function (n) {
      const href = attrOf(n, 'href');
      const m = /[?&]type=([\w]+)\/?/.exec(href) || /\/vodtype\/([\w-]+)/.exec(href) || /\/([\w-]+)\//.exec(href);
      return { type_id: m ? m[1] : '', type_name: textOf(n), type_pid: '0' };
    }).filter(function (c) { return c.type_id && c.type_name; });
    out.total = out.list.length;
    out.limit = out.list.length || 20;
    return out;
  },

  // 首页：分类 + 最新更新列表
  //
  // 【为什么不是一次 ac=list 就够了】（lead 实测 + 我这侧复核）
  // CMS 的 ac=list 返回体很省（ffzy.tv 20 条约 6KB），但**字段只有 8 个，没有 vod_pic**，
  // 前端首页就变成 20 个"无封面"的灰块。ac=videolist 才有海报，但它把 vod_content 全文
  // 一起吐出来：ffzy.tv t=30 pg=1 是 488104 字节（约 476KB），20 条就要半兆，手机端顶不住。
  //
  // 所以做法是：先 ac=list 拿分类（唯一需要 class 的地方），再 ac=videolist 拿带图列表，
  // 然后**立刻按 LIST_FIELDS 裁剪**再返回。裁剪不能省 —— 不裁的话 videolist 的原始字节
  // 会原样进 JSON 响应。
  //
  // 降级：videolist 失败/为空就退回 ac=list（vod_pic 为空但不报错），首页至少有内容。
  async home(site, ctx) {
    let classList = [];
    let list = [];
    let listPayload = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      classList = [];
      list = [];
      listPayload = null;
      lastErr = null;
      // 1) 分类 + 兜底列表：ac=list
      try {
        const r1 = await this._fetch(site, { ac: 'list' }, ctx);
        listPayload = this._parseListPayload(site, r1.text, true);
        classList = listPayload.class || [];
      } catch (e) {
        lastErr = e;
        listPayload = null;
      }
      // 2) 带封面的列表：ac=videolist（比用 ac=list 的响应大，但裁完只多几百字节/条）
      try {
        const r2 = await this._fetch(site, { ac: 'videolist' }, ctx);
        const d2 = this._parseListPayload(site, r2.text);
        if (d2.list && d2.list.length) list = d2.list.map(trimForList);
        if (!classList.length && d2.class && d2.class.length) classList = d2.class;
      } catch (e) {
        if (!lastErr) lastErr = e;
        list = [];
      }
      // 3) 降级：videolist 不可用 → 用 ac=list 的结果（无封面，但别让首页挂掉）
      if (!list.length && listPayload && listPayload.list && listPayload.list.length) {
        list = listPayload.list.map(trimForList);
      }
      if (classList.length || list.length) break;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    if (!classList.length && !list.length && lastErr) {
      throw lastErr;
    }
    return { class: classList, list: list };
  },

  async category(site, opts, ctx) {
    opts = opts || {};
    const page = Math.max(1, Number(opts.page) || 1);
    const params = { ac: 'videolist', t: opts.tid || '', pg: page };
    if (opts.extend) params.extend = opts.extend;
    const r = await this._fetch(site, params, ctx);
    const data = this._parseListPayload(site, r.text);
    // 允许某些 CMS 忽略 t 只按 pg 翻页：这里不做二次请求，如实返回
    // 裁剪：分类页同样只要列表字段，不要把 vod_content / vod_play_url 塞进响应
    // （ffzy.tv t=30 pg=1 的 videolist 原始响应 488104 字节，裁完约 8KB）
    return {
      list: (data.list || []).map(trimForList),
      page: data.page || page,
      pagecount: data.pagecount || 1,
      total: data.total || (data.list || []).length,
      limit: data.limit || (data.list || []).length || 20
    };
  },

  async detail(site, ids, ctx) {
    const idList = Array.isArray(ids) ? ids.join(',') : String(ids || '');
    const firstId = idList.split(',')[0].trim();
    const preferVideolist = site.type === 'cms_xml' || /\/inc\/api\.php/i.test(String(site.api || ''));
    let r = await this._fetch(site, { ac: preferVideolist ? 'videolist' : 'detail', ids: idList }, ctx);
    let data = this._parseListPayload(site, r.text);
    const firstVod = data.list[0] || null;
    const missingPlay = !firstVod || !firstVod.vod_play_url || (firstId && String(firstVod.vod_id) !== firstId && data.list.length > 1);
    if (missingPlay) {
      // 部分 CMS 不认 ac=detail（如旧版 XML inc/api.php 会忽略 detail 返回首页列表），切换另一种 ac 重试
      const altAc = preferVideolist ? 'detail' : 'videolist';
      const r2 = await this._fetch(site, { ac: altAc, ids: idList }, ctx);
      const data2 = this._parseListPayload(site, r2.text);
      if (data2.list.length && (data2.list[0].vod_play_url || !firstVod)) {
        r = r2;
        data = data2;
      }
    }
    const vod = data.list[0] || null;
    if (!vod) throw Object.assign(new Error('DETAIL_EMPTY: ' + site.key + ' ids=' + idList), { code: 'NOT_FOUND' });
    // HTML 详情页兜底：补简介 / 播放列表
    if (!vod.vod_play_url && looksLikeHtml(r.text)) {
      const body = selectAll(r.text, '.module-info-introduction')[0] || selectAll(r.text, '.detail-content')[0];
      if (body) vod.vod_content = stripTags(body.inner) || vod.vod_content;
    }
    const parsed = parsePlay(vod);
    return {
      vod: vod,
      play_from: parsed.play_from,
      episodes: parsed.episodes,
      episodes_src: parsed.episodes_src,
      episodes_by_src: parsed.episodes_by_src,
      flags: parsed.flags
    };
  },

  async search(site, wd, quick, ctx) {
    const r = await this._fetch(site, { ac: 'videolist', wd: String(wd || ''), quick: quick ? 1 : '' }, ctx);
    const data = this._parseListPayload(site, r.text);
    return { list: data.list || [] };
  },

  // 播放：不带 flag/src 时，默认线路必须与 detail 的 episodes_src 完全一致。
  //
  // 历史 bug（lead 实测 www.hongniuzy2.com id=124822）：
  //   detail → episodes_src="hnm3u8"、episodes[0] 是可播的 .m3u8
  //   play   → 默认取 play_from[0]="hnyun"，给的是 share 链，前端黑屏
  // 根因是两处各写了一套"选哪条线路"的规则。现在统一走 pickPlayGroup()，
  // 谁都不许再自己取 play_from[0]。
  async play(site, opts, ctx) {
    opts = opts || {};
    const det = await this.detail(site, opts.id, ctx);
    const flags = det.flags || {};
    const requested = String(opts.flag || '').trim();
    const picks = pickPlayGroup(det, requested);
    if (!picks.length) throw Object.assign(new Error('NO_EPISODE: ' + site.key), { code: 'NOT_FOUND' });
    const chosen = picks[0];
    const idx = Math.max(0, Math.min(Number(opts.ep) || 0, chosen.eps.length - 1));
    const ep = chosen.eps[idx] || chosen.eps[0];
    if (!ep) throw Object.assign(new Error('NO_EPISODE: ' + site.key + ' flag=' + chosen.flag), { code: 'NOT_FOUND' });
    const out = buildPlay(site, det.vod, chosen.flag, String(idx), ep.name, ep.url, guessType(ep.url));
    // ---- 契约外附加：把"选了哪条线、为什么、还有哪些线可以试"一次讲清 ----
    out.selected_src = chosen.flag;
    out.selected_reason = chosen.reason;
    out.auto_selected = !requested;
    // fallback_tried 只在自动模式（没指定 src）且发生了回退时非空
    out.fallback_from = chosen.fallback_from || '';
    // 前端"换线路"按钮直接用它，不用自己从 detail 里算
    out.available_srcs = (det.play_from || []).map(function (f) {
      return { flag: f, count: (flags[f] || []).length, playable: (flags[f] || []).some(function (e) { return MEDIA_RE.test(e.url); }) };
    });
    return out;
  }
};

// 直连媒体地址判定（.m3u8 / .mp4 / .flv）。share 链、网页播放页都过不了这个正则。
const MEDIA_RE = /\.(m3u8|mp4|flv)(\?|#|$)/i;

// 「该选哪条线路」的唯一实现。detail 的扁平 episodes 和 play 的默认 flag 都调它，
// 保证两处结论永远一致。
//
// 规则：
//   1) 显式指定 flag/src 且存在 → 只用它（respectSrc=true，不自动回退，前端要试哪条就是哪条）
//   2) 没指定 → 按 play_from 顺序，取第一个「含直连媒体地址」的分组
//   3) 一个都没有 → 退回 play_from[0]
//   4) 兜底：如果第一个候选的地址不是直连媒体（share 链 / 播放页），
//      自动往后试，最多看 3 个 flag（lead 要求："type=proxy 且 URL 不含 .m3u8/.mp4/.flv
//      时自动 fallback 到下一个 flag，最多试 3 个"）
//
// 返回 [{flag, eps, reason, fallback_from}]，第 0 个就是默认。数组形式是为了让调用方能
// 看到"还有哪些备选"，前端换线路时不必再算一遍。
function pickPlayGroup(det, requested) {
  const flags = det.flags || {};
  const order = (det.play_from || []).filter(function (f) { return (flags[f] || []).length; });
  if (!order.length) return [];
  const out = [];
  if (requested && flags[requested] && flags[requested].length) {
    out.push({ flag: requested, eps: flags[requested], reason: 'requested', fallback_from: '' });
  } else {
    // 第一轮：第一个含直连媒体的分组
    let playableIdx = -1;
    for (let i = 0; i < order.length; i++) {
      const eps = flags[order[i]] || [];
      if (eps.some(function (e) { return MEDIA_RE.test(e.url); })) { playableIdx = i; break; }
    }
    if (playableIdx >= 0) {
      out.push({
        flag: order[playableIdx],
        eps: flags[order[playableIdx]],
        reason: playableIdx === 0 ? 'default_first_playable' : 'skipped_non_media_flag',
        fallback_from: playableIdx === 0 ? '' : order.slice(0, playableIdx).join(',')
      });
    } else {
      // 第二轮：全都不像直连媒体，仍然给 play_from[0]（可能是需要 parse 的播放页）
      out.push({ flag: order[0], eps: flags[order[0]], reason: 'no_playable_fallback_first', fallback_from: '' });
    }
    // 把其余线路按顺序附在后面（最多 3 个备选），供前端"换线路"
    let tried = 0;
    for (let i = 0; i < order.length && tried < 3; i++) {
      if (out[0] && order[i] === out[0].flag) continue;
      out.push({ flag: order[i], eps: flags[order[i]], reason: 'alternative', fallback_from: '' });
      tried++;
    }
  }
  return out;
}

function guessType(url) {
  const u = String(url || '').toLowerCase();
  if (u.indexOf('.m3u8') >= 0) return 'm3u8';
  if (u.indexOf('.mp4') >= 0) return 'mp4';
  if (u.indexOf('.flv') >= 0) return 'flv';
  if (/^https?:\/\//.test(u)) return 'proxy';
  return 'proxy';
}

// "ffm3u8$$$feifan" + "第01集$http://a#第02集$http://b" -> { flags:{ffm3u8:[{name,url}]}, play_from:[...], episodes:[...] }
function parsePlay(vod) {
  const fromRaw = String(vod.vod_play_from || '');
  const urlRaw = String(vod.vod_play_url || '');
  const froms = fromRaw.split(/\$\$\$|\$\$|\|\|\|/).map(function (s) { return s.trim(); }).filter(Boolean);
  const groupsRaw = urlRaw.split(/\$\$\$|\$\$|\|\|\|/);
  const flags = {};
  const play_from = [];
  let episodes = [];
  const groups = [];
  groupsRaw.forEach(function (grp, gi) {
    const flag = froms[gi] || froms[0] || ('src' + (gi + 1));
    const eps = String(grp || '').split('#').map(function (line) {
      const t = line.trim();
      if (!t) return null;
      const i = t.indexOf('$');
      let name, url;
      if (i >= 0) { name = t.slice(0, i); url = t.slice(i + 1); }
      else { name = '第' + (episodes.length + 1) + '集'; url = t; }
      if (!url) return null;
      return { name: stripTags(name) || ('第' + (episodes.length + 1) + '集'), url: url.trim() };
    }).filter(Boolean);
    if (!eps.length) return;
    if (!flags[flag]) { flags[flag] = []; play_from.push(flag); }
    flags[flag] = flags[flag].concat(eps);
    groups.push({ flag: flag, eps: eps });
  });
  const episodes_by_src = {};
  groups.forEach(function (g) { episodes_by_src[g.flag] = g.eps; });
  // 扁平 episodes 的选取规则与 /api/play 的默认线路**必须是同一套**（lead 实测 bug：
  // www.hongniuzy2.com id=124822 detail 给可播的 hnm3u8，play 却默认 hnyun 的 share 链，
  // 前端"详情能点、播放黑屏"）。所以这里直接调 pickPlayGroup，不许另写一份。
  const picks = pickPlayGroup({ flags: flags, play_from: play_from }, '');
  const picked = picks[0] || null;
  if (picked) episodes = picked.eps;
  return {
    flags: flags,
    play_from: play_from,
    episodes: episodes,
    episodes_by_src: episodes_by_src,
    episodes_src: picked ? picked.flag : ''
  };
}

function buildPlay(site, vod, flag, ep, epName, url, type) {
  const headers = Object.assign({}, site.headers || {});
  if (site.referer) headers.Referer = site.referer;
  else { try { headers.Referer = new URL(site.api).origin + '/'; } catch (e) {} }
  if (site.ua) headers['User-Agent'] = site.ua;
  const parseNeed = /^https?:\/\//.test(url) === false ? 1 : 0;
  return {
    site: site.key,
    vod_id: vod ? vod.vod_id : '',
    flag: flag,
    ep: String(ep),
    url: url,
    type: type,
    headers: headers,
    play_url: site.playUrl && parseNeed ? site.playUrl : '',
    parse: parseNeed,
    engine: 'cms',
    name: epName || ''
  };
}

module.exports.parsePlay = parsePlay;
module.exports.parseHtmlNodes = parseHtmlNodes;
module.exports.selectAll = selectAll;
