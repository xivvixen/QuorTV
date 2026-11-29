import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getCacheTime, getConfig } from '@/lib/config';
import { getDetailFromApi } from '@/lib/downstream';
import { getAllowedTvboxSiteKeys, getEnabledTvboxSites, getTvboxDetail } from '@/lib/tvbox';
import { filterAdultSites, isAdultAllowed, isAdultRecord, isAdultSource } from '@/lib/adult';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const sourceCode = searchParams.get('source');

  if (!id || !sourceCode) {
    return NextResponse.json({ error: '缺少必要参数' }, { status: 400 });
  }

  const config = await getConfig();
  const adultAllowed = isAdultAllowed(config, authInfo.username);

  if (sourceCode.startsWith('tvbox:')) {
    try {
      const allowedSet = await getAllowedTvboxSiteKeys(authInfo.username);
      const cleanKey = sourceCode.slice('tvbox:'.length);
      if (allowedSet !== null && !allowedSet.has(cleanKey)) {
        return NextResponse.json({ error: '当前用户分组无权访问该播放源' }, { status: 403 });
      }
      if (!adultAllowed) {
        // 成人线路 / 成人影片直接拒绝，避免绕过搜索直接拿详情
        const tvSites = await getEnabledTvboxSites().catch(() => [] as any[]);
        const hit = (tvSites as any[]).find((s) => s.key === cleanKey);
        if (hit ? isAdultSource(hit.name, hit.key, hit.api) : isAdultSource(cleanKey)) {
          return NextResponse.json({ error: '该视频源属于成人内容，已被过滤' }, { status: 403 });
        }
      }
      const result = await getTvboxDetail(sourceCode, id);
      if (!adultAllowed && isAdultRecord((result as any)?.title, (result as any)?.type_name, (result as any)?.desc)) {
        return NextResponse.json({ error: '该影片属于成人内容，已被过滤' }, { status: 403 });
      }
      return NextResponse.json(result, {
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return NextResponse.json(
        { error: (error as Error).message },
        { status: 500 }
      );
    }
  }

  if (!/^[\w-]+$/.test(id)) {
    return NextResponse.json({ error: '无效的视频ID格式' }, { status: 400 });
  }

  try {
    const rawApiSites = await getAvailableApiSites(authInfo.username);
    const apiSites = adultAllowed ? rawApiSites : filterAdultSites(rawApiSites);
    const apiSite = apiSites.find((site) => site.key === sourceCode);

    if (!apiSite) {
      return NextResponse.json({ error: '无效的API来源' }, { status: 400 });
    }

    const result = await getDetailFromApi(apiSite, id);
    if (!adultAllowed && isAdultRecord((result as any)?.title, (result as any)?.type_name, (result as any)?.desc)) {
      return NextResponse.json({ error: '该影片属于成人内容，已被过滤' }, { status: 403 });
    }
    const cacheTime = await getCacheTime();

    return NextResponse.json(result, {
      headers: {
        'Cache-Control': `private, max-age=${cacheTime}`,
        'Vary': 'Cookie',
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message },
      { status: 500 }
    );
  }
}
