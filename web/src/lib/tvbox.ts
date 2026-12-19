/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 服务端 TVBox 引擎侧车客户端（默认 http://127.0.0.1:3002）
 */

import { getUserSourceAccess } from './config';
import { SearchResult } from './types';

interface TvboxRepoSummary {
  id: string;
  children?: TvboxRepoSummary[];
}

let cachedMetaAt = 0;
let cachedMetaData: { repos: TvboxRepoSummary[]; sites: TvboxSiteInfo[] } | null = null;

async function getTvboxReposAndSitesCached(): Promise<{ repos: TvboxRepoSummary[]; sites: TvboxSiteInfo[] }> {
  if (cachedMetaData && Date.now() - cachedMetaAt < 10_000) {
    return cachedMetaData;
  }
  const [repos, sites] = await Promise.all([
    engineJson<TvboxRepoSummary[]>('/repos').catch(() => null),
    engineJson<TvboxSiteInfo[]>('/sites?enabled=1').catch(() => null),
  ]);
  const res = {
    repos: Array.isArray(repos) ? repos : [],
    sites: Array.isArray(sites) ? sites : [],
  };
  cachedMetaData = res;
  cachedMetaAt = Date.now();
  return res;
}

/**
 * 解析指定用户在 TVBox 侧可访问的 site key 集合；
 * 返回 null 表示该用户未受分组/源白名单限制（可访问全部已启用 TVBox 源）。
 */
export async function getAllowedTvboxSiteKeys(username?: string): Promise<Set<string> | null> {
  const access = await getUserSourceAccess(username);
  if (access.unrestricted) return null;

  const allowed = new Set<string>(access.allowedTvboxSiteKeys);
  if (access.allowedTvboxRepoIds.size > 0) {
    const { repos, sites } = await getTvboxReposAndSitesCached();
    const expandedRepoIds = new Set<string>(access.allowedTvboxRepoIds);
    for (const r of repos) {
      if (expandedRepoIds.has(r.id) && Array.isArray(r.children)) {
        for (const c of r.children) {
          if (c?.id) expandedRepoIds.add(c.id);
        }
      }
    }
    for (const s of sites) {
      if (expandedRepoIds.has(s.repo_id)) {
        allowed.add(s.key);
      }
    }
  }
  return allowed;
}

export function getTvboxEngineUrl(): string {
  return (process.env.TVBOX_ENGINE_URL || 'http://127.0.0.1:3002').replace(/\/$/, '');
}

export interface TvboxSiteInfo {
  key: string;
  repo_id: string;
  repo_name?: string;
  name: string;
  type: string;
  api: string;
  ext: string;
  jar: string;
  searchable: number;
  quickSearch: number;
  filterable: number;
  enabled: number;
  probe?: { ok?: boolean; latency_ms?: number; error?: string };
}

export async function engineJson<T = any>(path: string, init?: RequestInit): Promise<T | null> {
  try {
    const r = await fetch(`${getTvboxEngineUrl()}${path}`, {
      ...init,
      cache: 'no-store',
    });
    const j = await r.json();
    if (j && j.ok) return j.data as T;
    return null;
  } catch {
    return null;
  }
}

export async function getEnabledTvboxSites(): Promise<TvboxSiteInfo[]> {
  const sites = await engineJson<TvboxSiteInfo[]>('/sites?enabled=1');
  return Array.isArray(sites) ? sites : [];
}

export function mapTvboxVodToSearchResult(item: any, fallbackSiteKey?: string, fallbackSiteName?: string): SearchResult {
  const siteKey = String(item.site || fallbackSiteKey || '');
  const siteName = String(item.site_name || fallbackSiteName || siteKey);
  const title = String(item.vod_name || '').trim();
  const rawPicTrimmed = String(item.vod_pic || '').trim();
  const rawPic = rawPicTrimmed.startsWith('//') ? `https:${rawPicTrimmed}` : rawPicTrimmed;
  const titleParam = title ? `&title=${encodeURIComponent(title)}` : '';
  const poster = rawPic && /^https?:\/\//i.test(rawPic)
    ? `/api/tvbox/img?url=${encodeURIComponent(rawPic)}${titleParam}`
    : (title ? `/api/tvbox/img?title=${encodeURIComponent(title)}` : rawPic);

  return {
    id: String(item.vod_id || ''),
    title,
    poster,
    // 用占位数组避免被搜索页当成"0集"过滤，真正选集在详情/播放时由 TVBox 引擎展开
    episodes: ['tvbox:lazy'],
    episodes_titles: [String(item.vod_remarks || '点击播放')],
    source: siteKey.startsWith('tvbox:') ? siteKey : `tvbox:${siteKey}`,
    source_name: siteName,
    class: String(item.type_name || ''),
    year: String(item.vod_year || '').match(/\d{4}/)?.[0] || '',
    desc: String(item.vod_content || item.vod_remarks || ''),
    type_name: String(item.type_name || ''),
  };
}

export async function searchTvboxOneSite(siteKey: string, query: string): Promise<SearchResult[]> {
  const cleanKey = siteKey.replace(/^tvbox:/, '');
  const data = await engineJson<{ list: any[] }>(
    `/search?sites=${encodeURIComponent(cleanKey)}&wd=${encodeURIComponent(query)}`
  );
  const list = data?.list || [];
  return list.map((it) => mapTvboxVodToSearchResult(it, cleanKey));
}

export async function searchTvboxAllSites(query: string, excludeSiteKeys?: string[]): Promise<SearchResult[]> {
  const qs = excludeSiteKeys && excludeSiteKeys.length > 0
    ? `/search?wd=${encodeURIComponent(query)}&exclude_sites=${encodeURIComponent(excludeSiteKeys.join(','))}`
    : `/search?wd=${encodeURIComponent(query)}`;
  const data = await engineJson<{ list: any[] }>(qs);
  const list = data?.list || [];
  return list.map((it) => mapTvboxVodToSearchResult(it));
}

export async function getTvboxDetail(siteKey: string, vodId: string): Promise<SearchResult & {
  tvbox_lines?: string[];
  tvbox_active_line?: string;
  tvbox_episodes_by_src?: Record<string, { name: string; url: string; flag?: string }[]>;
}> {
  const cleanKey = siteKey.replace(/^tvbox:/, '');
  const r = await fetch(
    `${getTvboxEngineUrl()}/detail?site=${encodeURIComponent(cleanKey)}&id=${encodeURIComponent(vodId)}`,
    { cache: 'no-store' }
  );
  const j = await r.json();
  if (!j || !j.ok || !j.data) {
    throw new Error(j?.error?.message || 'TVBox 获取详情失败');
  }
  const d = j.data;
  const vod = d.vod || {};
  const bySrc = d.episodes_by_src || {};
  const playFrom: string[] = Array.isArray(d.play_from) && d.play_from.length
    ? d.play_from
    : Object.keys(bySrc);
  const activeFlag = d.episodes_src || playFrom[0] || '';
  const eps: any[] = (activeFlag && Array.isArray(bySrc[activeFlag]) ? bySrc[activeFlag] : d.episodes) || [];

  const rawPicTrimmed = String(vod.vod_pic || '').trim();
  const rawPic = rawPicTrimmed.startsWith('//') ? `https:${rawPicTrimmed}` : rawPicTrimmed;
  const title = String(vod.vod_name || vodId);
  const titleParam = title ? `&title=${encodeURIComponent(title)}` : '';
  const poster = rawPic && /^https?:\/\//i.test(rawPic)
    ? `/api/tvbox/img?url=${encodeURIComponent(rawPic)}${titleParam}`
    : (title ? `/api/tvbox/img?title=${encodeURIComponent(title)}` : rawPic);

  return {
    id: String(vod.vod_id || vodId),
    title,
    poster,
    episodes: eps.map((_e, idx) => `/api/tvbox/play?site=${encodeURIComponent(cleanKey)}&id=${encodeURIComponent(vodId)}&flag=${encodeURIComponent(activeFlag)}&ep=${idx}`),
    episodes_titles: eps.map((e, idx) => String(e?.name || `第${idx + 1}集`)),
    source: `tvbox:${cleanKey}`,
    source_name: String(d.site_name || cleanKey),
    class: String(vod.type_name || ''),
    year: String(vod.vod_year || '').match(/\d{4}/)?.[0] || '',
    desc: String(vod.vod_content || ''),
    type_name: String(vod.type_name || ''),
    tvbox_lines: playFrom,
    tvbox_active_line: activeFlag,
    tvbox_episodes_by_src: bySrc,
  };
}
