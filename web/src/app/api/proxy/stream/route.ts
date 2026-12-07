/* eslint-disable @typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAllLiveSources } from '@/lib/live';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 零缓冲实时流透传代理（用于 rtp2httpd / udpxy / msd_lite 的 HTTP MPEG-TS 直播流）。
 * 浏览器断开或换台时同步 abort 上游连接，防止组播会话滞留。
 */
export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get('url');
  const source = searchParams.get('moontv-source') || '';

  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return NextResponse.json({ error: 'Invalid url' }, { status: 400 });
  }

  const allSources = await getAllLiveSources().catch(() => []);
  const liveSource = allSources.find((s: any) => s.key === source);
  const ua = liveSource?.ua || 'AptvPlayer/1.4.10';

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  request.signal.addEventListener('abort', onAbort, { once: true });

  try {
    const upstream = await fetch(targetUrl, {
      cache: 'no-store',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': ua,
      },
    });

    if (!upstream.ok || !upstream.body) {
      ctrl.abort();
      return NextResponse.json(
        { error: 'Upstream failed', status: upstream.status },
        { status: upstream.status || 502 }
      );
    }

    const ct = upstream.headers.get('content-type') || 'video/mp2t';
    const headers = new Headers({
      'Content-Type': ct,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Accel-Buffering': 'no',
    });

    const reader = upstream.body.getReader();
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          controller.enqueue(value);
        } catch (err) {
          try {
            controller.close();
          } catch (_) {
            // ignore
          }
          ctrl.abort();
        }
      },
      cancel() {
        ctrl.abort();
        reader.cancel().catch(() => undefined);
      },
    });

    return new Response(stream, { status: 200, headers });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return new Response(null, { status: 499 });
    }
    return NextResponse.json(
      { error: 'Stream proxy error', message: err?.message || String(err) },
      { status: 502 }
    );
  } finally {
    request.signal.removeEventListener('abort', onAbort);
  }
}
