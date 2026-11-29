/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getCacheTime, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { getAllowedTvboxSiteKeys, getEnabledTvboxSites, searchTvboxOneSite } from '@/lib/tvbox';
import { filterAdultSites, filterAdultVods, isAdultAllowed, isAdultSource } from '@/lib/adult';

export const runtime = 'nodejs';

// OrionTV 兼容接口
export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const resourceId = searchParams.get('resourceId');

  if (!query || !resourceId) {
    const cacheTime = await getCacheTime();
    return NextResponse.json(
      { result: null, error: '缺少必要参数: q 或 resourceId' },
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
  const rawApiSites = await getAvailableApiSites(authInfo.username);
  const apiSites = adultAllowed ? rawApiSites : filterAdultSites(rawApiSites);

  try {
    let results: any[];
    if (resourceId.startsWith('tvbox:')) {
      const allowedSet = await getAllowedTvboxSiteKeys(authInfo.username);
      const cleanKey = resourceId.slice('tvbox:'.length);
      if (allowedSet !== null && !allowedSet.has(cleanKey)) {
        return NextResponse.json(
          { error: `无权访问指定视频源: ${resourceId}`, result: null },
          { status: 403 }
        );
      }
      if (!adultAllowed) {
        // 成人线路直接拒绝（即使知道 key 也不让它被搜到）
        const tvSites = await getEnabledTvboxSites().catch(() => [] as any[]);
        const hit = (tvSites as any[]).find((s) => s.key === cleanKey);
        if (hit ? isAdultSource(hit.name, hit.key, hit.api) : isAdultSource(cleanKey)) {
          return NextResponse.json(
            { error: '该视频源属于成人内容，已被过滤', result: null },
            { status: 403 }
          );
        }
      }
      results = await searchTvboxOneSite(resourceId, query);
    } else {
      // 根据 resourceId 查找对应的 API 站点
      const targetSite = apiSites.find((site) => site.key === resourceId);
      if (!targetSite) {
        return NextResponse.json(
          {
            error: `未找到指定的视频源: ${resourceId}`,
            result: null,
          },
          { status: 404 }
        );
      }
      results = await searchFromApi(targetSite, query);
    }
    let result = results.filter((r) => r.title === query);
    if (!result.length && resourceId.startsWith('tvbox:')) {
      result = results;
    }
    if (!adultAllowed) {
      result = filterAdultVods(result as any[]) as any[];
    }
    const cacheTime = await getCacheTime();

    if (result.length === 0) {
      return NextResponse.json(
        {
          error: '未找到结果',
          result: null,
        },
        { status: 404 }
      );
    } else {
      return NextResponse.json(
        { results: result },
        {
          headers: {
            'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
            'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
            'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
            'Netlify-Vary': 'query',
          },
        }
      );
    }
  } catch (error) {
    return NextResponse.json(
      {
        error: '搜索失败',
        result: null,
      },
      { status: 500 }
    );
  }
}
