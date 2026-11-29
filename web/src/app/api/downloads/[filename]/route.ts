import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DIST_DIR = path.resolve(process.cwd(), '../dist');

export async function GET(
  req: NextRequest,
  context: { params: { filename: string } }
) {
  const authInfo = getAuthInfoFromCookie(req);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rawName = context.params?.filename || '';
  const safeName = path.basename(decodeURIComponent(rawName));
  if (!safeName || safeName !== rawName || safeName.includes('..') || safeName.startsWith('.')) {
    return NextResponse.json({ error: 'Invalid filename' }, { status: 400 });
  }

  const fullPath = path.join(DIST_DIR, safeName);
  if (!fullPath.startsWith(DIST_DIR + path.sep) || !fs.existsSync(fullPath)) {
    return NextResponse.json({ error: 'File not found' }, { status: 404 });
  }

  const st = fs.statSync(fullPath);
  if (!st.isFile()) {
    return NextResponse.json({ error: 'Not a file' }, { status: 404 });
  }

  const nodeStream = fs.createReadStream(fullPath);
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;

  return new NextResponse(webStream, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(st.size),
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`,
      'Cache-Control': 'no-store',
    },
  });
}
