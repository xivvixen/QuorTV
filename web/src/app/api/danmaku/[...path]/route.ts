/* eslint-disable @typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getTvboxEngineUrl } from '@/lib/tvbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * /api/danmaku/* → 引擎 /danmaku/*（B 站弹幕聚合）。
 * 只读接口，登录即可访问。
 */
async function handle(
  request: NextRequest,
  context: { params: { path: string[] } }
): Promise<NextResponse> {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const segments = context.params?.path || [];
  const subPath = segments.map((s) => encodeURIComponent(s)).join('/');
  const url = new URL(request.url);
  const target = new URL(getTvboxEngineUrl() + '/danmaku/' + subPath);
  url.searchParams.forEach((v, k) => target.searchParams.set(k, v));

  try {
    const res = await fetch(target.toString(), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(25000),
    });
    const body = await res.text();
    return new NextResponse(body, {
      status: res.status,
      headers: { 'content-type': res.headers.get('content-type') || 'application/json' },
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, data: null, error: { code: 'UPSTREAM', message: (e && e.message) || '弹幕服务不可用' } },
      { status: 502 }
    );
  }
}

export async function GET(
  request: NextRequest,
  context: { params: { path: string[] } }
) {
  return handle(request, context);
}
