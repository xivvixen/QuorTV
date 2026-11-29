/* eslint-disable no-constant-condition */

import fs from "node:fs";

import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { engineJson } from "@/lib/tvbox";

const defaultUA = 'AptvPlayer/1.4.10'

export interface MergedLiveSource {
  key: string;
  name: string;
  url: string;
  ua?: string;
  epg?: string;
  from: 'config' | 'custom';
  channelNumber?: number;
  avgLatencyMs?: number;
  disabled?: boolean;
}

interface EngineLiveProbe {
  ok?: boolean;
  total_raw?: number;
  tested?: number;
  alive_count?: number;
  avg_latency_ms?: number;
  min_latency_ms?: number;
  error?: string;
  at?: string;
}

interface EngineLiveRow {
  id: string;
  repo_id: string;
  repo_name?: string;
  name: string;
  url: string;
  epg?: string;
  ua?: string;
  enabled?: number;
  probe?: EngineLiveProbe;
  checked_channels?: Array<{
    id: string;
    tvgId?: string;
    name: string;
    logo?: string;
    group?: string;
    url: string;
    latencyMs?: number;
  }>;
}

export async function getAllLiveSources(): Promise<MergedLiveSource[]> {
  const [config, tvboxLives] = await Promise.all([
    getConfig().catch(() => null),
    engineJson<EngineLiveRow[]>('/lives').catch(() => null),
  ]);
  const baseSources: MergedLiveSource[] = ((config?.LiveConfig || []) as MergedLiveSource[]).filter((s) => !s.disabled);
  const seenUrls = new Set(baseSources.map((s) => s.url));
  const extraSources: MergedLiveSource[] = [];
  if (Array.isArray(tvboxLives)) {
    for (const l of tvboxLives) {
      if (!l || !l.url || seenUrls.has(l.url)) continue;
      if (l.probe?.at && (l.probe.alive_count || 0) === 0) continue;
      seenUrls.add(l.url);
      extraSources.push({
        key: `tvbox_live:${l.id}`,
        name: l.name || 'TVBox直播',
        url: l.url,
        ua: l.ua || '',
        epg: l.epg || '',
        from: 'custom',
        channelNumber: l.probe?.alive_count || undefined,
        avgLatencyMs: l.probe?.avg_latency_ms || undefined,
      });
    }
  }
  extraSources.sort((a, b) => {
    const ac = a.channelNumber || 0;
    const bc = b.channelNumber || 0;
    if (ac !== bc) return bc - ac;
    return (a.avgLatencyMs || 99999) - (b.avgLatencyMs || 99999);
  });
  return [...baseSources, ...extraSources];
}

export interface LiveChannels {
  channelNumber: number;
  channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
    latencyMs?: number;
  }[];
  epgUrl: string;
  epgs: {
    [key: string]: {
      start: string;
      end: string;
      title: string;
    }[];
  };
  cachedAt?: number;
}

const cachedLiveChannels: { [key: string]: LiveChannels } = {};

export function deleteCachedLiveChannels(key: string) {
  delete cachedLiveChannels[key];
}

export async function getCachedLiveChannels(key: string): Promise<LiveChannels | null> {
  const cached = cachedLiveChannels[key];
  if (!cached || !cached.cachedAt || Date.now() - cached.cachedAt > 60_000) {
    const allSources = await getAllLiveSources();
    const liveInfo = allSources.find(live => live.key === key);
    if (!liveInfo) {
      return null;
    }
    const channelNum = await refreshLiveChannels(liveInfo);
    if (channelNum === 0) {
      return null;
    }
    if (!key.startsWith('tvbox_live:')) {
      const config = await getConfig();
      const cfgItem = config.LiveConfig?.find(live => live.key === key);
      if (cfgItem) {
        cfgItem.channelNumber = channelNum;
        await db.saveAdminConfig(config);
      }
    }
  }
  return cachedLiveChannels[key] || null;
}

export async function refreshLiveChannels(liveInfo: {
  key: string;
  name: string;
  url: string;
  ua?: string;
  epg?: string;
  from: 'config' | 'custom';
  channelNumber?: number;
  disabled?: boolean;
}): Promise<number> {
  if (cachedLiveChannels[liveInfo.key]) {
    delete cachedLiveChannels[liveInfo.key];
  }
  const ua = liveInfo.ua || defaultUA;

  if (liveInfo.key.startsWith('tvbox_live:')) {
    const liveId = liveInfo.key.slice('tvbox_live:'.length);
    try {
      const rows = await engineJson<EngineLiveRow[]>(`/lives?id=${encodeURIComponent(liveId)}&includeChannels=1`);
      const row = Array.isArray(rows) ? rows[0] : null;
      if (row && Array.isArray(row.checked_channels) && row.checked_channels.length > 0) {
        const verified = row.checked_channels.map((ch, idx) => ({
          id: ch.id || `${liveInfo.key}-ok-${idx}`,
          tvgId: ch.tvgId || '',
          name: ch.name,
          logo: ch.logo || '',
          group: ch.group || '无分组',
          url: ch.url,
          latencyMs: ch.latencyMs,
        }));
        const epgUrl = liveInfo.epg || '';
        const epgs = await parseEpg(epgUrl, ua, verified.map(c => c.tvgId).filter(Boolean));
        cachedLiveChannels[liveInfo.key] = {
          channelNumber: verified.length,
          channels: verified,
          epgUrl,
          epgs,
          cachedAt: Date.now(),
        };
        return verified.length;
      }
    } catch { /* fall through to raw fetch */ }
  }

  let data = '';
  if (!/^https?:\/\//i.test(liveInfo.url) && fs.existsSync(liveInfo.url)) {
    data = fs.readFileSync(liveInfo.url, 'utf8');
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(liveInfo.url, {
        headers: {
          'User-Agent': ua,
        },
        signal: controller.signal,
      });
      data = await response.text();
    } finally {
      clearTimeout(timer);
    }
  }
  const result = parseM3U(liveInfo.key, data);
  const epgUrl = liveInfo.epg || result.tvgUrl;
  const epgs = await parseEpg(epgUrl, liveInfo.ua || defaultUA, result.channels.map(channel => channel.tvgId).filter(tvgId => tvgId));
  cachedLiveChannels[liveInfo.key] = {
    channelNumber: result.channels.length,
    channels: result.channels,
    epgUrl: epgUrl,
    epgs: epgs,
    cachedAt: Date.now(),
  };
  return result.channels.length;
}

async function parseEpg(epgUrl: string, ua: string, tvgIds: string[]): Promise<{
  [key: string]: {
    start: string;
    end: string;
    title: string;
  }[]
}> {
  if (!epgUrl) {
    return {};
  }

  const tvgs = new Set(tvgIds);
  const result: { [key: string]: { start: string; end: string; title: string }[] } = {};

  try {
    const response = await fetch(epgUrl, {
      headers: {
        'User-Agent': ua,
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) {
      return {};
    }

    // 使用 ReadableStream 逐行处理，避免将整个文件加载到内存
    const reader = response.body?.getReader();
    if (!reader) {
      return {};
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let currentTvgId = '';
    let currentProgram: { start: string; end: string; title: string } | null = null;
    let shouldSkipCurrentProgram = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');

      // 保留最后一行（可能不完整）
      buffer = lines.pop() || '';

      // 处理完整的行
      for (const line of lines) {
        const trimmedLine = line.trim();
        if (!trimmedLine) continue;

        // 解析 <programme> 标签
        if (trimmedLine.startsWith('<programme')) {
          // 提取 tvg-id
          const tvgIdMatch = trimmedLine.match(/channel="([^"]*)"/);
          currentTvgId = tvgIdMatch ? tvgIdMatch[1] : '';

          // 提取开始时间
          const startMatch = trimmedLine.match(/start="([^"]*)"/);
          const start = startMatch ? startMatch[1] : '';

          // 提取结束时间
          const endMatch = trimmedLine.match(/stop="([^"]*)"/);
          const end = endMatch ? endMatch[1] : '';

          if (currentTvgId && start && end) {
            currentProgram = { start, end, title: '' };
            // 优化：如果当前频道不在我们关注的列表中，标记为跳过
            shouldSkipCurrentProgram = !tvgs.has(currentTvgId);
          }
        }
        // 解析 <title> 标签 - 只有在需要解析当前节目时才处理
        else if (trimmedLine.startsWith('<title') && currentProgram && !shouldSkipCurrentProgram) {
          // 处理带有语言属性的title标签，如 <title lang="zh">远方的家2025-60</title>
          const titleMatch = trimmedLine.match(/<title(?:\s+[^>]*)?>(.*?)<\/title>/);
          if (titleMatch && currentProgram) {
            currentProgram.title = titleMatch[1];

            // 保存节目信息（这里不需要再检查tvgs.has，因为shouldSkipCurrentProgram已经确保了相关性）
            if (!result[currentTvgId]) {
              result[currentTvgId] = [];
            }
            result[currentTvgId].push({ ...currentProgram });

            currentProgram = null;
          }
        }
        // 处理 </programme> 标签
        else if (trimmedLine === '</programme>') {
          currentProgram = null;
          currentTvgId = '';
          shouldSkipCurrentProgram = false; // 重置跳过标志
        }
      }
    }
  } catch (error) {
    // ignore
  }

  return result;
}

/**
 * 解析M3U文件内容，提取频道信息
 * @param m3uContent M3U文件的内容字符串
 * @returns 频道信息数组
 */
function parseM3U(sourceKey: string, m3uContent: string): {
  tvgUrl: string;
  channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[];
} {
  const channels: {
    id: string;
    tvgId: string;
    name: string;
    logo: string;
    group: string;
    url: string;
  }[] = [];

  const lines = m3uContent.replace(/^\uFEFF/, '').split('\n').map(line => line.trim()).filter(line => line.length > 0);
  const isNoticeChannel = (grp: string, chName: string) =>
    /更新时间|公告|免责|声明|说明|介绍/i.test(grp) ||
    /^\d{4}-\d{2}-\d{2}[\s_T]+\d{2}:\d{2}/.test(chName) ||
    /更新时间|公众号|免责/i.test(chName);

  // 兼容 TVBox txt 直播源格式（分组,#genre# + 频道名,url1#url2）
  const isGenreFormat = lines.some(l => /,#genre#/i.test(l)) && !lines.some(l => l.startsWith('#EXTINF:'));
  if (isGenreFormat) {
    let curGroup = '默认分组';
    let channelIndex = 0;
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      if (/,?\s*#genre#/i.test(line)) {
        curGroup = line.split(',')[0].trim() || '默认分组';
        continue;
      }
      const commaIdx = line.indexOf(',');
      if (commaIdx <= 0) continue;
      const chName = line.slice(0, commaIdx).trim();
      const rawUrls = line.slice(commaIdx + 1).trim();
      const candidates = rawUrls.split('#').map(u => u.trim()).filter(u => /^https?:\/\//i.test(u));
      if (!chName || candidates.length === 0 || isNoticeChannel(curGroup, chName)) continue;
      channels.push({
        id: `${sourceKey}-${channelIndex}`,
        tvgId: '',
        name: chName,
        logo: '',
        group: curGroup,
        url: candidates[0],
      });
      channelIndex++;
    }
    return { tvgUrl: '', channels };
  }

  let tvgUrl = '';
  let channelIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 检查是否是 #EXTM3U 行，提取 tvg-url
    if (line.startsWith('#EXTM3U')) {
      // 支持两种格式：x-tvg-url 和 url-tvg
      const tvgUrlMatch = line.match(/(?:x-tvg-url|url-tvg)="([^"]*)"/);
      tvgUrl = tvgUrlMatch ? tvgUrlMatch[1].split(',')[0].trim() : '';
      continue;
    }

    // 检查是否是 #EXTINF 行
    if (line.startsWith('#EXTINF:')) {
      // 提取 tvg-id
      const tvgIdMatch = line.match(/tvg-id="([^"]*)"/);
      const tvgId = tvgIdMatch ? tvgIdMatch[1] : '';

      // 提取 tvg-name
      const tvgNameMatch = line.match(/tvg-name="([^"]*)"/);
      const tvgName = tvgNameMatch ? tvgNameMatch[1] : '';

      // 提取 tvg-logo
      const tvgLogoMatch = line.match(/tvg-logo="([^"]*)"/);
      const logo = tvgLogoMatch ? tvgLogoMatch[1] : '';

      // 提取 group-title
      const groupTitleMatch = line.match(/group-title="([^"]*)"/);
      const group = groupTitleMatch ? groupTitleMatch[1] : '无分组';

      // 提取标题（#EXTINF 行最后的逗号后面的内容）
      const titleMatch = line.match(/,([^,]*)$/);
      const title = titleMatch ? titleMatch[1].trim() : '';

      // 优先使用 tvg-name，如果没有则使用标题
      const name = title || tvgName || '';

      // 检查下一行是否是URL
      if (i + 1 < lines.length && !lines[i + 1].startsWith('#')) {
        const url = lines[i + 1];

        // 只有当有名称和URL且非公告/更新时间占位行时才添加
        if (name && url && !isNoticeChannel(group, name)) {
          channels.push({
            id: `${sourceKey}-${channelIndex}`,
            tvgId,
            name,
            logo,
            group,
            url
          });
          channelIndex++;
        }

        // 跳过下一行，因为已经处理了
        i++;
      }
    }
  }

  return { tvgUrl, channels };
}

// utils/urlResolver.js
export function resolveUrl(baseUrl: string, relativePath: string) {
  try {
    // 如果已经是完整的 URL，直接返回
    if (relativePath.startsWith('http://') || relativePath.startsWith('https://')) {
      return relativePath;
    }

    // 如果是协议相对路径 (//example.com/path)
    if (relativePath.startsWith('//')) {
      const baseUrlObj = new URL(baseUrl);
      return `${baseUrlObj.protocol}${relativePath}`;
    }

    // 使用 URL 构造函数处理相对路径
    const baseUrlObj = new URL(baseUrl);
    const resolvedUrl = new URL(relativePath, baseUrlObj);
    return resolvedUrl.href;
  } catch (error) {
    // 降级处理
    return fallbackUrlResolve(baseUrl, relativePath);
  }
}

function fallbackUrlResolve(baseUrl: string, relativePath: string) {
  // 移除 baseUrl 末尾的文件名，保留目录路径
  let base = baseUrl;
  if (!base.endsWith('/')) {
    base = base.substring(0, base.lastIndexOf('/') + 1);
  }

  // 处理不同类型的相对路径
  if (relativePath.startsWith('/')) {
    // 绝对路径 (/path/to/file)
    const urlObj = new URL(base);
    return `${urlObj.protocol}//${urlObj.host}${relativePath}`;
  } else if (relativePath.startsWith('../')) {
    // 上级目录相对路径 (../path/to/file)
    const segments = base.split('/').filter(s => s);
    const relativeSegments = relativePath.split('/').filter(s => s);

    for (const segment of relativeSegments) {
      if (segment === '..') {
        segments.pop();
      } else if (segment !== '.') {
        segments.push(segment);
      }
    }

    const urlObj = new URL(base);
    return `${urlObj.protocol}//${urlObj.host}/${segments.join('/')}`;
  } else {
    // 当前目录相对路径 (file.ts 或 ./file.ts)
    const cleanRelative = relativePath.startsWith('./') ? relativePath.slice(2) : relativePath;
    return base + cleanRelative;
  }
}

// 获取 M3U8 的基础 URL
export function getBaseUrl(m3u8Url: string) {
  try {
    const url = new URL(m3u8Url);
    // 如果 URL 以 .m3u8 结尾，移除文件名
    if (url.pathname.endsWith('.m3u8')) {
      url.pathname = url.pathname.substring(0, url.pathname.lastIndexOf('/') + 1);
    } else if (!url.pathname.endsWith('/')) {
      url.pathname += '/';
    }
    return url.protocol + "//" + url.host + url.pathname;
  } catch (error) {
    return m3u8Url.endsWith('/') ? m3u8Url : m3u8Url + '/';
  }
}