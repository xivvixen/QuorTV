'use strict';

const { CookieClient, DEFAULT_UA } = require('./net');

const net = new CookieClient();
const QQ_HEADERS = {
  'Content-Type': 'application/json',
  Origin: 'https://v.qq.com',
  Referer: 'https://v.qq.com/',
  'User-Agent': DEFAULT_UA,
};
const DM_HEADERS = {
  Referer: 'https://v.qq.com/',
  'User-Agent': 'Mozilla/5.0',
};

function stripEm(s) {
  return String(s || '').replace(/<\/?em>/gi, '').trim();
}

function hexToDec(hexIn) {
  if (!hexIn) return 16777215;
  let hex = String(hexIn).replace(/^#/, '').trim();
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  const n = parseInt(hex, 16);
  return Number.isFinite(n) ? n : 16777215;
}

function mapMode(p) {
  if (p === 2) return 5;
  if (p === 3) return 4;
  return 1;
}

async function search(keyword) {
  const out = [];
  if (!keyword) return out;
  const body = JSON.stringify({
    query: keyword,
    version: '',
    retry: 0,
    grp: 1,
    preQid: '',
    pagenum: 0,
    pagesize: 30,
    queryFrom: 0,
    isneedQc: true,
    adClientInfo: '',
    extraInfo: { isNewMarkLabel: '1', multi_terminal_pc: '1', themeType: '1' },
  });
  const url =
    'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2';
  const json = await net.postJson(url, body, QQ_HEADERS);
  if (!json || json.ret !== 0 || !json.data) return out;

  const items = [];
  const normal = json.data.normalList && json.data.normalList.itemList;
  if (Array.isArray(normal)) items.push.apply(items, normal);
  if (Array.isArray(json.data.areaBoxList)) {
    for (const box of json.data.areaBoxList) {
      if (box && Array.isArray(box.itemList)) items.push.apply(items, box.itemList);
    }
  }

  const seen = new Set();
  for (const it of items) {
    if (!it || !it.videoInfo) continue;
    const doc = it.doc || {};
    const docId = String(doc.id || '').trim();
    if (!docId || seen.has(docId)) continue;
    if (doc.dataType !== undefined && Number(doc.dataType) !== 2) continue;
    const vi = it.videoInfo;
    const sites = vi.playSites || vi.episodeSites || [];
    if (!Array.isArray(sites) || !sites.some((s) => s && s.enName === 'qq')) continue;
    seen.add(docId);
    const y = Number(vi.year);
    out.push({
      provider: 'tencent',
      mediaId: docId,
      title: stripEm(vi.title),
      type: String(vi.typeName || ''),
      year: Number.isFinite(y) && y > 0 ? y : null,
      episodeCount: null,
    });
  }
  return out;
}

async function getPageData(cid, ctx) {
  const body = JSON.stringify({
    page_params: {
      req_from: 'web_vsite',
      page_id: 'vsite_episode_list',
      page_type: 'detail_operation',
      id_type: '1',
      page_size: '',
      cid,
      vid: '',
      lid: '',
      page_num: '',
      page_context: ctx || '',
      detail_page_type: '1',
    },
    has_cache: 1,
  });
  const url =
    'https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vversion_name=8.2.96&vversion_platform=2';
  return net.postJson(url, body, QQ_HEADERS);
}

function extractModule(json) {
  if (!json || json.ret !== 0) return null;
  const mld = json.data && json.data.module_list_datas;
  const mds = Array.isArray(mld) && mld[0] && mld[0].module_datas;
  return Array.isArray(mds) ? mds[0] || null : null;
}

function collectEpisodes(mod, acc, startIdx) {
  let idx = startIdx;
  const lists = mod && mod.item_data_lists && mod.item_data_lists.item_datas;
  if (!Array.isArray(lists)) return idx;
  for (const item of lists) {
    const p = item && item.item_params;
    if (!p) continue;
    const vid = String(p.vid || '').trim();
    const playTitle = String(p.play_title || '').trim();
    if (!vid || !playTitle) continue;
    idx++;
    acc.push({
      provider: 'tencent',
      episodeId: vid,
      title: playTitle || '第' + idx + '集',
      index: idx,
    });
  }
  return idx;
}

async function episodes(mediaId) {
  const out = [];
  if (!mediaId) return out;
  const mod = extractModule(await getPageData(mediaId, ''));
  if (!mod) return out;
  let tabs = [];
  try {
    const rawTabs = mod.module_params && mod.module_params.tabs;
    if (rawTabs) tabs = JSON.parse(rawTabs);
  } catch {
    tabs = [];
  }
  let idx = 0;
  if (Array.isArray(tabs) && tabs.length > 0) {
    for (const tab of tabs) {
      if (!tab) continue;
      const modT = tab.selected ? mod : extractModule(await getPageData(mediaId, tab.page_context || ''));
      if (modT) idx = collectEpisodes(modT, out, idx);
    }
  } else {
    collectEpisodes(mod, out, idx);
  }
  return out;
}

async function comments(episodeId, opts) {
  const out = [];
  if (!episodeId) return out;
  const maxSeg = Math.min(Math.max(1, Number(opts && opts.maxSeg) || 40), 200);
  const base = await net.getJson(
    'https://dm.video.qq.com/barrage/base/' + encodeURIComponent(episodeId),
    DM_HEADERS
  );
  const index = base && base.segment_index;
  if (!index || typeof index !== 'object') return out;
  const keys = Object.keys(index).sort((a, b) => (Number(a) || 0) - (Number(b) || 0));
  const selected = keys.slice(0, maxSeg);
  for (let i = 0; i < selected.length; i += 4) {
    const chunk = selected.slice(i, i + 4);
    const segResults = await Promise.all(
      chunk.map((k) => {
        const segName = index[k] && index[k].segment_name;
        if (!segName) return Promise.resolve(null);
        return net.getJson(
          'https://dm.video.qq.com/barrage/segment/' +
            encodeURIComponent(episodeId) +
            '/' +
            encodeURIComponent(segName),
          DM_HEADERS
        );
      })
    );
    for (const seg of segResults) {
      const list = seg && seg.barrage_list;
      if (!Array.isArray(list)) continue;
      for (const bb of list) {
        if (!bb || !bb.content) continue;
        const timeMs = Number(bb.time_offset) || 0;
        let mode = 1;
        let color = 16777215;
        if (bb.content_style) {
          try {
            const cs = JSON.parse(bb.content_style);
            mode = mapMode(Number(cs.position));
            if (Array.isArray(cs.gradient_colors) && cs.gradient_colors.length > 0) {
              color = hexToDec(cs.gradient_colors[0]);
            } else if (cs.color) {
              color = hexToDec(cs.color);
            }
          } catch {}
        }
        out.push({ timeMs, mode, color, content: String(bb.content) });
      }
    }
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

module.exports = { key: 'tencent', display: '腾讯视频', search, episodes, comments };
