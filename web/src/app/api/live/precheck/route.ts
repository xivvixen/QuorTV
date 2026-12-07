/* eslint-disable @typescript-eslint/no-explicit-any */

import { NextRequest, NextResponse } from 'next/server';

import { getAllLiveSources } from '@/lib/live';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const url = searchParams.get('url');
  const source = searchParams.get('moontv-source');

  if (!url) {
    return NextResponse.json({ error: 'Missing url' }, { status: 400 });
  }
  const allSources = await getAllLiveSources();
  const liveSource = allSources.find((s: any) => s.key === source);
  const ua = liveSource?.ua || 'AptvPlayer/1.4.10';

  try {
    const decodedUrl = url;
    const response = await fetch(decodedUrl, {
      cache: 'no-cache',
      redirect: 'follow',
      credentials: 'same-origin',
      headers: {
        'User-Agent': ua,
      },
    });

    if (!response.ok) {
      return NextResponse.json({ error: 'Failed to fetch', message: response.statusText }, { status: 500 });
    }

    const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
    if (response.body) {
      response.body.cancel();
    }
    if (
      contentType.includes('video/mp2t') ||
      contentType.includes('video/mpeg') ||
      contentType.includes('application/octet-stream') ||
      response.headers.has('R2H-Upstream-Protocol') ||
      /\/(?:rtp|udp)\//i.test(decodedUrl)
    ) {
      return NextResponse.json({ success: true, type: 'mpegts' }, { status: 200 });
    }
    if (contentType.includes('video/mp4')) {
      return NextResponse.json({ success: true, type: 'mp4' }, { status: 200 });
    }
    if (contentType.includes('video/x-flv')) {
      return NextResponse.json({ success: true, type: 'flv' }, { status: 200 });
    }
    return NextResponse.json({ success: true, type: 'm3u8' }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch', message: error }, { status: 500 });
  }
}