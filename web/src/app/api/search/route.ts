/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getCacheTime, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { getAllowedTvboxSiteKeys, getEnabledTvboxSites, searchTvboxAllSites } from '@/lib/tvbox';
import { filterAdultSites, filterAdultVods, isAdultAllowed } from '@/lib/adult';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');

  if (!query) {
    const cacheTime = await getCacheTime();
    return NextResponse.json(
      { results: [] },
      {
        headers: {
          'Cache-Control': `private, max-age=${cacheTime}`,
          'Vary': 'Cookie',
        },
      }
    );
  }

  const config = await getConfig();
  const adultAllowed = isAdultAllowed(config, authInfo.username);
  const [rawApiSites, allowedTvboxSet] = await Promise.all([
    getAvailableApiSites(authInfo.username),
    getAllowedTvboxSiteKeys(authInfo.username),
  ]);
  // 未开启成人内容时，成人源直接不参与搜索（连请求都不发出）
  const apiSites = adultAllowed ? rawApiSites : filterAdultSites(rawApiSites);

  // 添加超时控制和错误处理，避免慢接口拖累整体响应
  const searchPromises = apiSites.map((site) =>
    Promise.race([
      searchFromApi(site, query),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`${site.name} timeout`)), 20000)
      ),
    ]).catch((err) => {
      console.warn(`搜索失败 ${site.name}:`, err.message);
      return []; // 返回空数组而不是抛出错误
    })
  );

  try {
    const skipTvbox = allowedTvboxSet !== null && allowedTvboxSet.size === 0;
    const excludeTvboxKeys: string[] = [];
    let hasVisibleTvbox = !skipTvbox;
    if (!skipTvbox) {
      const enabledTvbox = await getEnabledTvboxSites();
      const visibleTvbox = allowedTvboxSet === null
        ? enabledTvbox
        : enabledTvbox.filter((s) => allowedTvboxSet.has(s.key));
      const safeTvbox = adultAllowed ? visibleTvbox : filterAdultSites(visibleTvbox as any[]);
      const safeKeySet = new Set(safeTvbox.map((s: any) => String(s.key)));
      for (const s of enabledTvbox) {
        if (!safeKeySet.has(s.key)) excludeTvboxKeys.push(s.key);
      }
      hasVisibleTvbox = safeTvbox.length > 0;
    }
    const [results, rawTvboxResults] = await Promise.all([
      Promise.allSettled(searchPromises),
      hasVisibleTvbox ? searchTvboxAllSites(query, excludeTvboxKeys).catch(() => []) : Promise.resolve([]),
    ]);
    const tvboxResults = allowedTvboxSet === null
      ? rawTvboxResults
      : rawTvboxResults.filter((r) => allowedTvboxSet.has(String(r.source || '').replace(/^tvbox:/, '')));
    const successResults = results
      .filter((result) => result.status === 'fulfilled')
      .map((result) => (result as PromiseFulfilledResult<any>).value);
    let flattenedResults = [...successResults.flat(), ...tvboxResults];
    if (!adultAllowed) {
      flattenedResults = filterAdultVods(flattenedResults as any[]) as any[];
    }
    const cacheTime = await getCacheTime();

    if (flattenedResults.length === 0) {
      // no cache if empty
      return NextResponse.json({ results: [] }, { status: 200 });
    }

    return NextResponse.json(
      { results: flattenedResults },
      {
        headers: {
          'Cache-Control': `private, max-age=${cacheTime}`,
          'Vary': 'Cookie',
        },
      }
    );
  } catch (error) {
    return NextResponse.json({ error: '搜索失败' }, { status: 500 });
  }
}
