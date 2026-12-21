/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { getAllowedTvboxSiteKeys, getEnabledTvboxSites, engineJson, searchTvboxOneSite } from '@/lib/tvbox';
import { filterAdultSites, filterAdultVods, isAdultAllowed } from '@/lib/adult';

const NON_PLAYABLE_TVBOX_RE =
  /豆瓣|片单|配置|push|直播|预告|音乐|听歌|听书|戏曲|短视频|短视|相声|小品|商店|设置|急救|教学|编程|武术|地理|DJ|MTV|看球|我的云盘/i;
const NON_PLAYABLE_TVBOX_API_RE =
  /^(?:csp_Douban|FishConfig|MDrive|YGP|alllive|MTV1|csp_LocalFile|csp_Push)$/i;
const PAN_TVBOX_RE =
  /网盘|云盘|夸克|阿里|百度|优汐|优视|115|迅雷|玩偶|二小|闪电|至臻|蜡笔|木偶|欧歌|小米|盘搜|盘社|米盘|七夜|Zhaozy|小雅|虎斑|多多|天逸|影巢|wogg|duopan|mogg|kkso|gugeso|zhuiju-us|pansearch|pansou|mipanso|dovx|yiso|upyun/i;
const PAN_TVBOX_API_RE =
  /csp_(?:WoGG|Wogg|WoGGGuard|Mogg|Wobg|Duopan|PanSearch|PanSou|MIPanSo|Dovx|Zhaozy|YiSo|UpYun|Quark|UC|Ali|BaiDu|Xunlei|Kwps|Muou|Erxiao|Shandian|Zhizhen|Labi|Ouge|XiaoMi|Huban|Wex.*(?:Pan|Wogg|Mogg|Quark))/i;
function isPanTvboxSite(s: { name?: string; api?: string }): boolean {
  return PAN_TVBOX_RE.test(String(s?.name || '')) || PAN_TVBOX_API_RE.test(String(s?.api || ''));
}

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');

  if (!query) {
    return new Response(
      JSON.stringify({ error: '搜索关键词不能为空' }),
      {
        status: 400,
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );
  }

  const config = await getConfig();
  const adultAllowed = isAdultAllowed(config, authInfo.username);
  const [baseApiSites, rawTvboxSites, allowedTvboxSet] = await Promise.all([
    getAvailableApiSites(authInfo.username),
    getEnabledTvboxSites(),
    getAllowedTvboxSiteKeys(authInfo.username),
  ]);
  // 未开启成人内容时，成人源直接不进入搜索队列
  const rawApiSites = adultAllowed ? baseApiSites : filterAdultSites(baseApiSites);
  const visibleTvboxSites = allowedTvboxSet === null
    ? rawTvboxSites
    : rawTvboxSites.filter((s) => allowedTvboxSet.has(s.key));
  const tvboxSites: any[] = adultAllowed
    ? visibleTvboxSites
    : filterAdultSites(visibleTvboxSites as any[]);
  const coolingKeys = new Set<string>();
  try {
    const rankData = await Promise.race([
      engineJson<{ lines?: Array<{ site: string; cooling?: boolean }> }>('/lines/rank'),
      new Promise<null>((r) => setTimeout(() => r(null), 2000)),
    ]);
    for (const row of rankData?.lines || []) {
      if (row?.cooling && row.site) coolingKeys.add(row.site);
    }
  } catch {
    // ignore
  }
  const seenTvboxEndpoint = new Set<string>();
  const sortedTvbox = [...tvboxSites]
    .filter((s) => {
      if (s.searchable === 0) return false;
      if (s.probe?.ok === false) return false;
      if (coolingKeys.has(s.key)) return false;
      if (NON_PLAYABLE_TVBOX_RE.test(String(s.name || '')) || NON_PLAYABLE_TVBOX_API_RE.test(String(s.api || ''))) {
        return false;
      }
      const sig = `${s.type}|${s.api}|${s.ext || ''}`;
      if (seenTvboxEndpoint.has(sig)) return false;
      seenTvboxEndpoint.add(sig);
      return true;
    })
    .sort((a, b) => {
      const aScore = a.probe?.ok === true ? 0 : (a.probe?.error ? 2 : 1);
      const bScore = b.probe?.ok === true ? 0 : (b.probe?.error ? 2 : 1);
      return aScore - bScore;
    });
  const nonJarTvbox = sortedTvbox.filter((s) => s.type !== 'spider_jar');
  // Android Bridge 走外部 HTTP 服务，不占本机 JVM 内存；放宽 JAR 搜索上限到 60 条，
  // 并为已探活网盘 JAR 预留保底配额（最多 16 条），避免被普通 JAR 站点挤出搜索队列
  const allJarTvbox = sortedTvbox.filter((s) => s.type === 'spider_jar');
  const panJarTvbox = allJarTvbox.filter((s) => isPanTvboxSite(s)).slice(0, 16);
  const panJarKeySet = new Set(panJarTvbox.map((s) => s.key));
  const normalJarTvbox = allJarTvbox
    .filter((s) => !panJarKeySet.has(s.key))
    .slice(0, Math.max(0, 60 - panJarTvbox.length));
  const jarTvbox = [...panJarTvbox, ...normalJarTvbox];

  type SearchTarget = { key: string; name: string; api: string; detail?: string; _isTvbox?: boolean; _type?: string };
  const nonJarSites: SearchTarget[] = [
    ...rawApiSites,
    ...nonJarTvbox.map((s) => ({
      key: `tvbox:${s.key}`,
      name: s.name,
      api: s.api,
      _isTvbox: true,
      _type: s.type,
    })),
  ];
  const jarSites: SearchTarget[] = jarTvbox.map((s) => ({
    key: `tvbox:${s.key}`,
    name: s.name,
    api: s.api,
    _isTvbox: true,
    _type: s.type,
  }));
  const totalSources = nonJarSites.length + jarSites.length;

  // 共享状态
  let streamClosed = false;

  // 创建可读流
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();

      // 辅助函数：安全地向控制器写入数据
      const safeEnqueue = (data: Uint8Array) => {
        try {
          if (streamClosed || (!controller.desiredSize && controller.desiredSize !== 0)) {
            return false;
          }
          controller.enqueue(data);
          return true;
        } catch (error) {
          console.warn('Failed to enqueue data:', error);
          streamClosed = true;
          return false;
        }
      };

      // 发送开始事件
      const startEvent = `data: ${JSON.stringify({
        type: 'start',
        query,
        totalSources,
        timestamp: Date.now()
      })}\n\n`;

      if (!safeEnqueue(encoder.encode(startEvent))) {
        return;
      }

      let completedSources = 0;
      const allResults: any[] = [];

      const searchOne = async (site: SearchTarget, perSiteTimeout: number) => {
        try {
          const searchPromise = Promise.race([
            site._isTvbox ? searchTvboxOneSite(site.key, query) : searchFromApi(site, query),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error(`${site.name} timeout`)), perSiteTimeout)
            ),
          ]);

          const results = (await searchPromise) as any[];
          let filteredResults = results;
          if (!adultAllowed) {
            filteredResults = filterAdultVods(results) as any[];
          }

          completedSources++;
          if (!streamClosed) {
            const sourceEvent = `data: ${JSON.stringify({
              type: 'source_result',
              source: site.key,
              sourceName: site.name,
              results: filteredResults,
              timestamp: Date.now()
            })}\n\n`;
            if (!safeEnqueue(encoder.encode(sourceEvent))) {
              streamClosed = true;
              return;
            }
          }
          if (filteredResults.length > 0) {
            allResults.push(...filteredResults);
          }
        } catch (error) {
          completedSources++;
          if (!streamClosed) {
            const errorEvent = `data: ${JSON.stringify({
              type: 'source_error',
              source: site.key,
              sourceName: site.name,
              error: error instanceof Error ? error.message : '搜索失败',
              timestamp: Date.now()
            })}\n\n`;
            if (!safeEnqueue(encoder.encode(errorEvent))) {
              streamClosed = true;
              return;
            }
          }
        }
      };

      const runPool = async (list: SearchTarget[], workers: number, perSiteTimeout: number) => {
        let idx = 0;
        const n = Math.min(workers, list.length);
        if (n <= 0) return;
        await Promise.all(
          Array.from({ length: n }, async () => {
            while (idx < list.length && !streamClosed) {
              const site = list[idx++];
              await searchOne(site, perSiteTimeout);
            }
          })
        );
      };

      // 非 JAR 站点 6 并发 + JAR 站点 3 并发（经 Android Bridge HTTP 分发，不占本机 JVM）
      await Promise.allSettled([
        runPool(nonJarSites, 6, 12000),
        runPool(jarSites, 3, 9000),
      ]);

      if (!streamClosed) {
        const completeEvent = `data: ${JSON.stringify({
          type: 'complete',
          totalResults: allResults.length,
          completedSources,
          timestamp: Date.now()
        })}\n\n`;
        if (safeEnqueue(encoder.encode(completeEvent))) {
          try {
            controller.close();
          } catch (error) {
            console.warn('Failed to close controller:', error);
          }
        }
      }
    },

    cancel() {
      // 客户端断开连接时，标记流已关闭
      streamClosed = true;
      console.log('Client disconnected, cancelling search stream');
    },
  });

  // 返回流式响应
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Vary': 'Cookie',
    },
  });
}
