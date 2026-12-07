/* eslint-disable @typescript-eslint/no-explicit-any */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAllLiveSources } from '@/lib/live';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

let cachedFfmpegPath: string | null | undefined;
function findFfmpeg(): string | null {
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;
  for (const cand of ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg']) {
    try {
      if (fs.existsSync(cand)) {
        cachedFfmpegPath = cand;
        return cand;
      }
    } catch {
      // ignore
    }
  }
  cachedFfmpegPath = null;
  return null;
}

/**
 * 零缓冲实时流代理（用于 rtp2httpd / udpxy / msd_lite 的 HTTP MPEG-TS 直播流）。
 * - 默认 `remux=1`（当宿主机存在 ffmpeg 时）：视频直通（-c:v copy），将电信组播常见的
 *   MP2 / AC-3 音频低延迟实时转为浏览器 MSE 通用的 AAC 48kHz，并清洗首包残缺 GOP；
 * - 浏览器断开或换台时同步 SIGKILL ffmpeg / abort 上游连接，防止组播与转码进程滞留。
 */
export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const targetUrl = searchParams.get('url');
  const source = searchParams.get('moontv-source') || '';
  const wantRemux = searchParams.get('remux') === '1';

  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return NextResponse.json({ error: 'Invalid url' }, { status: 400 });
  }

  const allSources = await getAllLiveSources().catch(() => []);
  const liveSource = allSources.find((s: any) => s.key === source);
  const ua = liveSource?.ua || 'AptvPlayer/1.4.10';

  const ffmpegBin = wantRemux ? findFfmpeg() : null;
  if (ffmpegBin) {
    const args = [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-user_agent',
      ua,
      '-fflags',
      '+nobuffer+discardcorrupt+genpts',
      '-flags',
      'low_delay',
      '-analyzeduration',
      '1200000',
      '-probesize',
      '1200000',
      '-i',
      targetUrl,
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'mpegts',
      '-mpegts_flags',
      'resend_headers',
      'pipe:1',
    ];

    const proc = spawn(ffmpegBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let killed = false;
    const killProc = () => {
      if (killed) return;
      killed = true;
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    };

    const onAbort = () => killProc();
    request.signal.addEventListener('abort', onAbort, { once: true });

    let closed = false;
    const stream = new ReadableStream({
      start(controller) {
        proc.stdout.on('data', (chunk: Buffer) => {
          if (closed) return;
          try {
            controller.enqueue(new Uint8Array(chunk));
          } catch {
            closed = true;
            killProc();
          }
        });
        proc.stdout.on('end', () => {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore
            }
          }
          request.signal.removeEventListener('abort', onAbort);
        });
        proc.on('error', () => {
          killProc();
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore
            }
          }
          request.signal.removeEventListener('abort', onAbort);
        });
        proc.on('close', () => {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore
            }
          }
          request.signal.removeEventListener('abort', onAbort);
        });
        proc.stderr.resume();
      },
      cancel() {
        closed = true;
        killProc();
        request.signal.removeEventListener('abort', onAbort);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: new Headers({
        'Content-Type': 'video/mp2t',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Accel-Buffering': 'no',
        'X-Stream-Remux': 'ffmpeg-aac',
      }),
    });
  }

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
