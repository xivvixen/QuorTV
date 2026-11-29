/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { isAdultAllowed, isAdultSource } from '@/lib/adult';
import { getAllowedTvboxSiteKeys, getEnabledTvboxSites } from '@/lib/tvbox';

export const runtime = 'nodejs';

// OrionTV & TVBox 兼容资源列表接口
export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const [apiSites, tvboxSites, allowedSet] = await Promise.all([
      getAvailableApiSites(authInfo.username),
      getEnabledTvboxSites(),
      getAllowedTvboxSiteKeys(authInfo.username),
    ]);
    // 无权限的 TVBox 线路直接不返回，避免出现在用户的片库中
    const visibleTvboxSites =
      allowedSet === null ? tvboxSites : tvboxSites.filter((s) => allowedSet.has(s.key));
    const mappedTvbox = visibleTvboxSites.map((s) => ({
      key: `tvbox:${s.key}`,
      api: s.api,
      name: s.repo_name ? `[${s.repo_name}] ${s.name}` : s.name,
      type: s.type,
      repo_id: s.repo_id,
      repo_name: s.repo_name || '',
    }));

    // 18 禁开关：未允许的用户看不到成人线路（源名命中成人关键词）
    const cfgAll = await getConfig();
    const adultAllowed = isAdultAllowed(cfgAll, authInfo.username);
    const visibleApiSites = adultAllowed
      ? apiSites
      : apiSites.filter((s) => !isAdultSource(s.name, s.key, s.api));
    const visibleTvbox = adultAllowed
      ? mappedTvbox
      : mappedTvbox.filter((s) => !isAdultSource(s.name, s.key, s.api));

    return NextResponse.json([...visibleApiSites, ...visibleTvbox]);
  } catch (error) {
    return NextResponse.json({ error: '获取资源失败' }, { status: 500 });
  }
}
