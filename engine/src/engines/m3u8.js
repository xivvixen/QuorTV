'use strict';
// m3u8 直连源引擎（契约 §2 type:"m3u8"）
// api 指向一个媒体清单 JSON 或单个 m3u8：
//   - 单个 m3u8: 直接把整条清单当成 1 个 vod（vod_id = 清单名）
//   - JSON: {"name":"x","episodes":[{"name":"第01集","url":"..."}]} 或 TVBox 简化数组

function str(v) { return v === undefined || v === null ? '' : String(v); }

module.exports = {
  type: 'm3u8',

  async init() { return {}; },

  async home(site, ctx) {
    const one = await this._load(site, ctx);
    return { class: [{ type_id: 'all', type_name: '全部', type_pid: '0' }], list: [one] };
  },

  async category(site, opts, ctx) {
    const all = await this._all(site, ctx);
    return { list: all, page: 1, pagecount: 1, total: all.length, limit: all.length };
  },

  async _load(site, ctx) {
    if (!site._m3u8Cache) {
      const res = await ctx.fetch(site.api, { timeout: site.timeout || 15000 });
      const text = res.text();
      site._m3u8Cache = parseManifest(site, text);
    }
    return site._m3u8Cache[0];
  },

  async _all(site, ctx) {
    if (!site._m3u8Cache) await this._load(site, ctx);
    return site._m3u8Cache;
  },

  async detail(site, ids, ctx) {
    const all = await this._all(site, ctx);
    const id = Array.isArray(ids) ? String(ids[0]) : String(ids);
    const vod = all.find(function (v) { return v.vod_id === id; }) || all[0];
    if (!vod) throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
    const eps = parsePlayUrl(vod.vod_play_url);
    return { vod: vod, play_from: ['m3u8'], episodes: eps, flags: { m3u8: eps } };
  },

  async search(site, wd, quick, ctx) {
    const all = await this._all(site, ctx);
    const q = String(wd || '').toLowerCase();
    return { list: all.filter(function (v) { return v.vod_name.toLowerCase().indexOf(q) >= 0; }) };
  },

  async play(site, opts, ctx) {
    const det = await this.detail(site, opts.id, ctx);
    const eps = det.episodes;
    const idx = Math.max(0, Math.min(Number(opts.ep) || 0, eps.length - 1));
    const ep = eps[idx] || eps[0];
    return {
      site: site.key, vod_id: det.vod.vod_id, flag: 'm3u8', ep: String(idx),
      url: ep.url, type: 'm3u8', headers: site.headers || {}, play_url: '', parse: 0, engine: 'm3u8', name: ep.name
    };
  }
};

function parseManifest(site, text) {
  const t = String(text || '').trim();
  if (t.startsWith('{')) {
    let j = null;
    try { j = JSON.parse(t); } catch (e) { j = null; }
    if (j) {
      const arr = Array.isArray(j) ? j : (Array.isArray(j.list) ? j.list : (j.episodes ? [j] : []));
      if (arr.length) {
        return arr.map(function (raw, i) {
          const eps = Array.isArray(raw.episodes) ? raw.episodes : [];
          return {
            site: site.key,
            site_name: site.name,
            vod_id: str(raw.vod_id || raw.id || ('m3u8-' + (i + 1))),
            vod_name: str(raw.vod_name || raw.name || site.name),
            vod_pic: str(raw.vod_pic || raw.pic || ''),
            vod_remarks: str(raw.vod_remarks || (eps.length ? eps.length + '集' : '')),
            vod_year: '', vod_area: '', vod_lang: '', type_id: 'all', type_name: '全部',
            vod_actor: '', vod_director: '', vod_content: '', vod_score: '',
            vod_play_from: 'm3u8',
            vod_play_url: eps.map(function (e, k) {
              return str(e.name || ('第' + (k + 1) + '集')) + '$' + str(e.url || e);
            }).join('#')
          };
        });
      }
    }
  }
  // 纯 m3u8：一条清单 = 一个可播条目
  const name = (function () {
    try { return site.name || new URL(site.api).pathname.split('/').pop(); } catch (e) { return site.name; }
  })();
  return [{
    site: site.key, site_name: site.name, vod_id: 'm3u8-1', vod_name: name,
    vod_pic: '', vod_remarks: t.indexOf('#EXTM3U') >= 0 ? 'm3u8' : 'unknown',
    vod_year: '', vod_area: '', vod_lang: '', type_id: 'all', type_name: '全部',
    vod_actor: '', vod_director: '', vod_content: '', vod_score: '',
    vod_play_from: 'm3u8', vod_play_url: '正片$' + site.api
  }];
}

function parsePlayUrl(playUrl) {
  return String(playUrl || '').split('#').map(function (line) {
    const t = line.trim();
    if (!t) return null;
    const i = t.indexOf('$');
    if (i < 0) return { name: t, url: t };
    return { name: t.slice(0, i), url: t.slice(i + 1) };
  }).filter(Boolean);
}

module.exports.parseManifest = parseManifest;
