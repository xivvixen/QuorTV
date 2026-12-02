/* eslint-disable @typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getConfig } from '@/lib/config';
import {
  filterAdultClasses,
  filterAdultVods,
  isAdultAllowed,
  isAdultRecord,
} from '@/lib/adult';
import { getAllowedTvboxSiteKeys, getEnabledTvboxSites, getTvboxEngineUrl } from '@/lib/tvbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ADMIN_ONLY_PREFIXES = [
  'repos',
  'sites',
  'probe',
  'pan',
  'lives',
  'lines',
  'patrol',
];
const SITE_SCOPED_ENDPOINTS = new Set(['home', 'category', 'detail', 'play']);

function needsAdmin(method: string, subPath: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  if (method === 'POST' && subPath === 'lines/record') return false;
  const first = subPath.split('/')[0] || '';
  return ADMIN_ONLY_PREFIXES.includes(first);
}

async function checkAuth(
  request: NextRequest,
  subPath: string
): Promise<{ error: NextResponse | null; username?: string }> {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  if (needsAdmin(request.method, subPath)) {
    const username = authInfo.username;
    if (username !== process.env.USERNAME) {
      const cfg = await getConfig();
      const user = cfg.UserConfig.Users.find((u) => u.username === username);
      if (!user || user.role !== 'admin' || user.banned) {
        return {
          error: NextResponse.json({ error: '权限不足，仅管理员可操作' }, { status: 403 }),
        };
      }
    }
  }
  return { error: null, username: authInfo.username };
}

async function proxyRequest(
  request: NextRequest,
  context: { params: { path: string[] } }
): Promise<NextResponse> {
  const segments = context.params?.path || [];
  const subPath = segments.map((s) => encodeURIComponent(s)).join('/');
  const { error: authErr, username } = await checkAuth(request, segments.join('/'));
  if (authErr) return authErr;

  const url = new URL(request.url);
  const firstSeg = segments[0] || '';
  const cfgAll = await getConfig();
  // 该用户是否允许访问 18 禁资源；false 时后端自动过滤成人分类与影片
  const adultAllowed = isAdultAllowed(cfgAll, username);

  // 非管理员或受用户组/白名单限制的用户，按用户组规则过滤 TVBox 仓库、线路、搜索与播放访问
  let allowedSet: Set<string> | null = null;
  if (request.method === 'GET') {
    allowedSet = await getAllowedTvboxSiteKeys(username);
    if (SITE_SCOPED_ENDPOINTS.has(firstSeg)) {
      const siteParam = url.searchParams.get('site') || '';
      const lunaSite = cfgAll.SourceConfig.find((s) => s.key === siteParam && !s.disabled);
      if (lunaSite && lunaSite.api && !url.searchParams.has('api')) {
        url.searchParams.set('api', lunaSite.api);
        if (lunaSite.name) url.searchParams.set('name', lunaSite.name);
      }
      if (allowedSet !== null && siteParam && !allowedSet.has(siteParam) && !lunaSite) {
        return NextResponse.json(
          { ok: false, error: { code: 'FORBIDDEN', message: '当前用户分组无权访问该线路' } },
          { status: 403 }
        );
      }
    }
  }

  const targetUrl = `${getTvboxEngineUrl()}/${subPath}${url.search}`;

  const fwdHeaders = new Headers();
  ['content-type', 'range', 'accept', 'x-filename', 'x-repo-name'].forEach((h) => {
    const val = request.headers.get(h);
    if (val) fwdHeaders.set(h, val);
  });

  const init: RequestInit & { duplex?: string } = {
    method: request.method,
    headers: fwdHeaders,
    cache: 'no-store',
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (request.body) {
      init.body = request.body;
      init.duplex = 'half';
    }
  }

  try {
    const upstream = await fetch(targetUrl, init as any);

    const FILTERABLE_SEGMENTS = [
      'sites',
      'repos',
      'search',
      'home',
      'category',
      'detail',
    ];
    if (
      request.method === 'GET' &&
      upstream.ok &&
      segments.length === 1 &&
      FILTERABLE_SEGMENTS.includes(firstSeg)
    ) {
      const jsonBody = await upstream.json();
      if (jsonBody && jsonBody.ok && jsonBody.data && !adultAllowed) {
        // 18 禁过滤：剔除成人分类、影片与详情，按用户开关生效
        if (firstSeg === 'detail') {
          const d: any = jsonBody.data;
          const v: any = d && d.vod ? d.vod : d;
          if (
            isAdultRecord(
              v?.vod_name,
              v?.type_name,
              v?.vod_content,
              v?.vod_remarks,
              v?.vod_tag,
              v?.vod_class,
              d?.site_name,
              d?.siteName
            )
          ) {
            return NextResponse.json(
              { ok: false, msg: '该内容属于成人内容，已被过滤' },
              { status: 404, headers: { 'cache-control': 'no-store' } }
            );
          }
        } else if (['home', 'category', 'search'].includes(firstSeg)) {
          if (firstSeg === 'home') {
            if (Array.isArray(jsonBody.data.class)) {
              jsonBody.data.class = filterAdultClasses(jsonBody.data.class);
            }
            if (Array.isArray(jsonBody.data.list)) {
              jsonBody.data.list = filterAdultVods(jsonBody.data.list);
            }
          } else if (Array.isArray(jsonBody.data.list)) {
            jsonBody.data.list = filterAdultVods(jsonBody.data.list);
          }
        }
      }
      if (allowedSet !== null && jsonBody && jsonBody.ok && jsonBody.data) {
        if (firstSeg === 'sites' && Array.isArray(jsonBody.data)) {
          jsonBody.data = jsonBody.data.filter((s: any) => allowedSet!.has(s.key));
        } else if (firstSeg === 'search' && Array.isArray(jsonBody.data.list)) {
          jsonBody.data.list = jsonBody.data.list.filter((it: any) => allowedSet!.has(it.site));
        } else if (firstSeg === 'repos' && Array.isArray(jsonBody.data)) {
          const allSites = await getEnabledTvboxSites();
          const countByRepo = new Map<string, number>();
          for (const s of allSites) {
            if (allowedSet!.has(s.key)) {
              countByRepo.set(s.repo_id, (countByRepo.get(s.repo_id) || 0) + 1);
            }
          }
          jsonBody.data = jsonBody.data
            .map((repo: any) => {
              if (Array.isArray(repo.children) && repo.children.length > 0) {
                const keptChildren = repo.children
                  .map((c: any) => {
                    const cnt = countByRepo.get(c.id) || 0;
                    return { ...c, enabled_count: cnt };
                  })
                  .filter((c: any) => c.enabled_count > 0);
                const rootCnt = countByRepo.get(repo.id) || 0;
                if (keptChildren.length === 0 && rootCnt === 0) return null;
                return { ...repo, enabled_count: rootCnt, children: keptChildren };
              }
              const cnt = countByRepo.get(repo.id) || 0;
              if (cnt === 0) return null;
              return { ...repo, enabled_count: cnt };
            })
            .filter(Boolean);
        }
      }
      return NextResponse.json(jsonBody, {
        status: upstream.status,
        headers: { 'cache-control': 'no-store' },
      });
    }

    const outHeaders = new Headers();
    [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'cache-control',
      'content-disposition',
      'x-cache',
      'x-proxy-status',
      'x-remux',
    ].forEach((h) => {
      const val = upstream.headers.get(h);
      if (val) outHeaders.set(h, val);
    });
    if (!outHeaders.has('cache-control')) {
      outHeaders.set('cache-control', 'no-store');
    }

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: { code: 'ENGINE_UNREACHABLE', message: err?.message || 'TVBox 引擎未启动' } },
      { status: 502 }
    );
  }
}

export async function GET(req: NextRequest, ctx: { params: { path: string[] } }) {
  return proxyRequest(req, ctx);
}
export async function POST(req: NextRequest, ctx: { params: { path: string[] } }) {
  return proxyRequest(req, ctx);
}
export async function PATCH(req: NextRequest, ctx: { params: { path: string[] } }) {
  return proxyRequest(req, ctx);
}
export async function DELETE(req: NextRequest, ctx: { params: { path: string[] } }) {
  return proxyRequest(req, ctx);
}
export async function HEAD(req: NextRequest, ctx: { params: { path: string[] } }) {
  return proxyRequest(req, ctx);
}
