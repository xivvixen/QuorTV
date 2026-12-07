'use strict';
/**
 * Android ART JAR 桥接客户端：
 *  - 连接 ReDroid 或 Android AVD 内运行的 tvbox-android-bridge.apk (:9966 / :9978)
 *  - 自动上传带 ARM .so 加固壳（饭太硬 ftyguard / 王二小 wexguard / OK okdexguard 等）或纯 DEX TVBox JAR
 *  - 执行 home / category / detail / search / play 并将响应规整成 QuorTV 引擎格式
 *  - 把 127.0.0.1:9978/proxy 改写为 /api/tvbox/android-proxy? 供 Web/App 播放
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const SPLIT_FLAGS = /\$\$\$|\$\$|\|\|\|/;
const MEDIA_RE = /\.(m3u8|mp4|flv|mkv|ts)(\?|#|$)/i;

function str(v) {
  return v == null ? '' : String(v);
}

function normVod(site, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = str(raw.vod_id || raw.id || raw.ids || raw.vid);
  const name = str(raw.vod_name || raw.name || raw.title);
  if (!id && !name) return null;
  return {
    site: str(site && site.key),
    site_name: str(site && (site.name || site.key)),
    vod_id: id,
    vod_name: name || id,
    vod_pic: rewriteLocalProxyUrl(str(raw.vod_pic || raw.pic || raw.img || raw.cover), '/api/tvbox'),
    vod_remarks: str(raw.vod_remarks || raw.remarks || raw.note || raw.desc),
    vod_year: str(raw.vod_year || raw.year),
    vod_area: str(raw.vod_area || raw.area),
    vod_lang: str(raw.vod_lang || raw.lang),
    type_id: str(raw.type_id || raw.tid),
    type_name: str(raw.type_name),
    vod_actor: str(raw.vod_actor || raw.actor),
    vod_director: str(raw.vod_director || raw.director),
    vod_content: str(raw.vod_content || raw.content || raw.intro || raw.desc),
    vod_score: str(raw.vod_score || raw.score),
    vod_play_from: str(raw.vod_play_from || raw.play_from || raw.from),
    vod_play_url: str(raw.vod_play_url || raw.play_url || raw.urls)
  };
}

function normClass(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tid = str(raw.type_id || raw.id || raw.tid);
  const tname = str(raw.type_name || raw.name || raw.title);
  if (!tid && !tname) return null;
  return { type_id: tid || tname, type_name: tname || tid, type_pid: str(raw.type_pid || '0') };
}

function splitPlay(playFrom, playUrl) {
  const pf = str(playFrom).trim();
  const pu = str(playUrl).trim();
  const flags = pf ? pf.split(SPLIT_FLAGS).map((s) => s.trim()).filter(Boolean) : [];
  const groups = {};
  if (pu) {
    const urlGroups = pu.split(SPLIT_FLAGS);
    for (let i = 0; i < urlGroups.length; i++) {
      const flag = flags[i] || ('线路' + (i + 1));
      const eps = String(urlGroups[i]).split('#').map((seg, idx) => {
        const s = seg.trim();
        if (!s) return null;
        const sp = s.indexOf('$');
        if (sp >= 0) return { name: s.slice(0, sp).trim() || ('第' + (idx + 1) + '集'), url: s.slice(sp + 1).trim() };
        return { name: s, url: s };
      }).filter(Boolean);
      groups[flag] = eps;
      if (flags.indexOf(flag) < 0) flags.push(flag);
    }
  }
  return { order: flags.length ? flags : Object.keys(groups), flags: groups };
}

function pickFlag(p) {
  for (const f of p.order) {
    const eps = p.flags[f] || [];
    if (eps.some((e) => MEDIA_RE.test(e.url))) return f;
  }
  return p.order[0] || '';
}

function guessType(url) {
  const u = str(url).toLowerCase();
  if (/\.m3u8(\?|#|$)/.test(u)) return 'm3u8';
  if (/\.mp4(\?|#|$)/.test(u)) return 'mp4';
  if (/\.flv(\?|#|$)/.test(u)) return 'flv';
  if (/\.mkv(\?|#|$)/.test(u)) return 'mkv';
  return 'proxy';
}

function extractPlayCandidate(rawVal) {
  if (rawVal == null) return '';
  if (Array.isArray(rawVal)) {
    // TVBox 多清晰度数组格式：["清晰 480P", "http://127.0.0.1:9978/proxy?...", "流畅 360P", "http://..."]
    for (let i = 0; i < rawVal.length; i++) {
      const item = str(rawVal[i]).trim();
      if (/^(?:https?:\/\/|proxy:\/\/|data:)/i.test(item)) return item;
    }
    return rawVal.length ? str(rawVal[rawVal.length - 1]).trim() : '';
  }
  return str(rawVal).trim();
}

function rewriteLocalProxyUrl(rawUrl, proxyPrefix) {
  let s = extractPlayCandidate(rawUrl);
  // 去掉 TVBox 播放器内核提示前缀（如 tvbox-xg:https://...）
  s = s.replace(/^tvbox-(?:xg|ijk|exo|ali):/i, '');
  const prefix = proxyPrefix || '/api/tvbox';

  // 处理多清晰度字符串格式：
  // 1) "1080P,https://...#720P,https://..."
  // 2) "清晰 480P,http://127.0.0.1:9978/proxy?...,流畅 360P,http://127.0.0.1:9978/proxy?..."
  if (!/^https?:\/\//i.test(s) && !/^proxy:\/\//i.test(s) && !/^data:/i.test(s)) {
    const parts = s.split('#').map((x) => x.trim()).filter(Boolean);
    for (const part of parts) {
      const m = part.match(/^[^,]{1,32},\s*((?:https?:\/\/|proxy:\/\/)[^,]+)/i);
      if (m && m[1]) {
        s = m[1].trim();
        break;
      }
      if (/^(?:https?:\/\/|proxy:\/\/)/i.test(part)) {
        s = part.split(',')[0].trim();
        break;
      }
    }
  } else {
    // 若 URL 后被逗号拼了第二个清晰度项（如 "...&type=mpd,流畅 360P,http://..."），截断到首个逗号前
    const commaMulti = s.match(/^((?:https?:\/\/|proxy:\/\/)[^,]+),[^,]{1,32},\s*(?:https?:\/\/|proxy:\/\/)/i);
    if (commaMulti && commaMulti[1]) {
      s = commaMulti[1].trim();
    }
  }

  if (/^proxy:\/\/(.+)/i.test(s)) {
    const inner = s.replace(/^proxy:\/\//i, '');
    return prefix + '/android-proxy?' + inner;
  }
  if (/^http:\/\/(127\.0\.0\.1|localhost):9978\/proxy/i.test(s)) {
    const qIdx = s.indexOf('?');
    const qs = qIdx >= 0 ? s.slice(qIdx) : '';
    return prefix + '/android-proxy' + qs;
  }
  if (/^http:\/\/(127\.0\.0\.1|localhost):9966\/proxy/i.test(s)) {
    const qIdx = s.indexOf('?');
    const qs = qIdx >= 0 ? s.slice(qIdx) : '';
    return prefix + '/android-proxy' + qs;
  }
  return s;
}

function deriveProxyBaseUrl(baseUrl) {
  try {
    const u = new URL(baseUrl);
    return u.protocol + '//' + u.hostname + ':9978';
  } catch (_) {
    return 'http://127.0.0.1:9978';
  }
}

class AndroidBridge {
  constructor(opts) {
    opts = opts || {};
    this.baseUrl = String(opts.baseUrl || process.env.TVBOX_ANDROID_BRIDGE_URL || 'http://127.0.0.1:9966').replace(/\/+$/, '');
    this.proxyBaseUrl = String(opts.proxyBaseUrl || process.env.TVBOX_ANDROID_PROXY_URL || deriveProxyBaseUrl(this.baseUrl)).replace(/\/+$/, '');
    this.jarManager = opts.jarManager || null;
    this._healthCache = { at: 0, ok: false, data: null };
    this._uploadedKeys = new Set();
    this._uploadLocks = new Map();
  }

  async status(force) {
    const now = Date.now();
    // 成功态缓存 8s，失败态最多缓存 1s，避免 ReDroid 桥接重启恢复后仍长时间误回落到桌面 JVM
    const ttl = this._healthCache.ok ? 8000 : 1000;
    if (!force && now - this._healthCache.at < ttl) {
      return Object.assign({ available: this._healthCache.ok, url: this.baseUrl }, this._healthCache.data || {});
    }
    try {
      const resp = await fetch(this.baseUrl + '/health', { signal: AbortSignal.timeout(4000) });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const j = await resp.json();
      if (!j || !j.ok) throw new Error('invalid bridge health');
      const prevBootKeys = this._healthCache.data && this._healthCache.data.jar_keys;
      this._healthCache = { at: now, ok: true, data: j, failStreak: 0 };
      if (Array.isArray(j.jar_keys) && j.jar_keys.length === 0 && (!prevBootKeys || prevBootKeys.length > 0)) {
        this._uploadedKeys.clear();
      }
      return Object.assign({ available: true, url: this.baseUrl }, j);
    } catch (e) {
      const streak = (this._healthCache.failStreak || 0) + 1;
      // 刚健康过的桥接器偶发高负载慢响应时，不要因为单次超时就立刻回落到重型桌面 dex2jar
      if (this._healthCache.ok && streak < 2 && (now - this._healthCache.at) < 30000) {
        this._healthCache = Object.assign({}, this._healthCache, { failStreak: streak });
        return Object.assign({ available: true, url: this.baseUrl, degraded: true }, this._healthCache.data || {});
      }
      this._healthCache = { at: now, ok: false, data: { error: (e && e.message) || 'offline' }, failStreak: streak };
      this._uploadedKeys.clear();
      return { available: false, url: this.baseUrl, error: (e && e.message) || 'offline' };
    }
  }

  async isAvailable() {
    const st = await this.status(false);
    return !!st.available;
  }

  async ensureJarUploaded(jarSpec) {
    if (!this.jarManager) throw new Error('JarManager not configured');
    const resolved = await this.jarManager.resolveRawJar(jarSpec);
    if (this._uploadedKeys.has(resolved.key)) return resolved.key;

    if (this._uploadLocks.has(resolved.key)) {
      return this._uploadLocks.get(resolved.key);
    }

    const work = (async () => {
      try {
        const chk = await fetch(this.baseUrl + '/jar/has?key=' + encodeURIComponent(resolved.key), {
          signal: AbortSignal.timeout(3000)
        }).then((r) => r.json()).catch(() => null);
        if (chk && chk.ok && chk.exists) {
          this._uploadedKeys.add(resolved.key);
          return resolved.key;
        }
        const buf = fs.readFileSync(resolved.file);
        const upResp = await fetch(this.baseUrl + '/jar/upload?key=' + encodeURIComponent(resolved.key), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: buf,
          signal: AbortSignal.timeout(30000)
        });
        const uj = await upResp.json();
        if (!uj || !uj.ok) throw new Error((uj && uj.error) || 'upload jar to android bridge failed');
        this._uploadedKeys.add(resolved.key);
        return resolved.key;
      } finally {
        this._uploadLocks.delete(resolved.key);
      }
    })();

    this._uploadLocks.set(resolved.key, work);
    return work;
  }

  async _postInvoke(payload, timeoutMs) {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(this.baseUrl + '/invoke', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs || 20000)
        });
        const j = await resp.json();
        if (!j || !j.ok) {
          throw Object.assign(new Error((j && j.error) || 'Android bridge invoke failed'), { code: 'ENGINE_ERROR' });
        }
        return j.data;
      } catch (e) {
        lastErr = e;
        if (attempt === 0 && /fetch failed|ECONNREFUSED|ECONNRESET|socket/i.test(String((e && e.message) || e))) {
          await new Promise((r) => setTimeout(r, 2500));
          const st = await this.status(true);
          if (st.available) continue;
        }
        throw e;
      }
    }
    throw lastErr;
  }

  async invoke(site, action, args, timeoutMs) {
    args = args || {};
    const jarKey = await this.ensureJarUploaded(site.jar);
    const baseReq = {
      jar_key: jarKey,
      jar_url: site.jar || '',
      site_key: site.key || 'site',
      api: site.api || '',
      ext: site.ext || ''
    };

    if (action === 'home') {
      const d = (await this._postInvoke(Object.assign({}, baseReq, { action: 'home', args: { filter: true } }), timeoutMs)) || {};
      const cls = Array.isArray(d.class) ? d.class.map(normClass).filter(Boolean) : [];
      const list = Array.isArray(d.list) ? d.list.map((v) => normVod(site, v)).filter(Boolean) : [];
      return { class: cls, list: list, filters: d.filters || {} };
    }

    if (action === 'category') {
      const page = Math.max(1, Number(args.page || 1) || 1);
      const d = (await this._postInvoke(Object.assign({}, baseReq, {
        action: 'category',
        args: { tid: str(args.tid), page: page, extend: args.extend || {} }
      }), timeoutMs)) || {};
      const vods = Array.isArray(d.list) ? d.list.map((v) => normVod(site, v)).filter(Boolean) : [];
      return {
        list: vods,
        page: Number(d.page) || page,
        pagecount: Number(d.pagecount || d.page_count) || 1,
        total: Number(d.total) || vods.length,
        limit: Number(d.limit) || Math.max(1, vods.length)
      };
    }

    if (action === 'detail') {
      // 注意：部分爬虫（如 csp_SP360 / 官源）把完整 JSON 或带逗号 URL 塞进 vod_id，不能盲目 split(',')
      let ids;
      if (Array.isArray(args.ids)) {
        ids = args.ids.map((s) => str(s).trim()).filter(Boolean);
      } else {
        const rawIds = str(args.ids).trim();
        if (!rawIds) {
          ids = [];
        } else if (rawIds.startsWith('{') || rawIds.startsWith('[') || /^https?:\/\//i.test(rawIds) || rawIds.includes('###')) {
          ids = [rawIds];
        } else {
          ids = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
        }
      }
      const d = (await this._postInvoke(Object.assign({}, baseReq, {
        action: 'detail',
        args: { ids: ids }
      }), timeoutMs)) || {};
      const lst = Array.isArray(d.list) ? d.list.map((v) => normVod(site, v)).filter(Boolean) : [];
      if (!lst.length) throw new Error('DETAIL_EMPTY: ' + site.key);
      const vod = lst[0];
      const p = splitPlay(vod.vod_play_from, vod.vod_play_url);
      const src = pickFlag(p);
      return {
        vod: vod,
        play_from: p.order,
        episodes: p.flags[src] || [],
        episodes_src: src,
        episodes_by_src: p.flags,
        flags: p.flags
      };
    }

    if (action === 'search') {
      const quick = !(args.quick === 0 || args.quick === '0' || args.quick === false);
      const d = (await this._postInvoke(Object.assign({}, baseReq, {
        action: 'search',
        args: { wd: str(args.wd), quick: quick ? 1 : 0 }
      }), timeoutMs)) || {};
      const vods = Array.isArray(d.list) ? d.list.map((v) => normVod(site, v)).filter(Boolean) : [];
      return { list: vods };
    }

    if (action === 'play') {
      const vid = str(args.id || args.vod_id || '');
      let det = null;
      if (!args.url || !args.flag) {
        det = await this.invoke(site, 'detail', { ids: vid }, timeoutMs);
      }
      const order = (det && det.play_from) || [];
      const flagsMap = (det && det.episodes_by_src) || {};
      let group = str(args.flag || '');
      if (!group || (det && !flagsMap[group])) {
        group = (det && det.episodes_src) || order[0] || '';
      }
      const eps = flagsMap[group] || [];
      const epIdx = Math.max(0, Math.min(Math.max(0, eps.length - 1), Number(args.ep) || 0));
      const epObj = eps[epIdx] || { name: '', url: str(args.url || '') };
      let playUrlRaw = str(epObj.url || args.url || '');

      const pdata = (await this._postInvoke(Object.assign({}, baseReq, {
        action: 'play',
        args: { flag: group, url: playUrlRaw, id: vid, vipFlags: [] }
      }), timeoutMs)) || {};

      if (pdata && typeof pdata === 'object') {
        const cand = extractPlayCandidate(pdata.url || pdata.playUrl || pdata.play_url);
        if (cand) playUrlRaw = cand;
      }
      const finalUrl = rewriteLocalProxyUrl(playUrlRaw, args.proxyPrefix || '/api/tvbox');
      const headers = (pdata && (pdata.header || pdata.headers) && typeof (pdata.header || pdata.headers) === 'object')
        ? (pdata.header || pdata.headers)
        : {};
      const parse = Number(pdata && pdata.parse) || 0;
      const avail = order.map((f) => ({
        flag: f,
        count: (flagsMap[f] || []).length,
        playable: (flagsMap[f] || []).some((e) => MEDIA_RE.test(e.url))
      }));

      return {
        site: site.key,
        vod_id: vid,
        flag: group,
        ep: String(epIdx),
        url: finalUrl,
        type: guessType(finalUrl),
        headers: headers,
        play_url: str(pdata && (pdata.playUrl || pdata.play_url)),
        parse: parse,
        engine: 'android_bridge',
        name: str(epObj.name),
        available_srcs: avail
      };
    }

    throw new Error('Unsupported bridge action: ' + action);
  }
}

module.exports = { AndroidBridge };
