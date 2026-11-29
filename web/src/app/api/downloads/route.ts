import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DIST_DIR = path.resolve(process.cwd(), '../dist');

interface ArtifactMeta {
  platform: string;
  arch: string;
  note: string;
  order: number;
}

const ARTIFACT_META: Record<string, ArtifactMeta> = {
  'LunaTV-Selene-macos-universal.dmg': {
    platform: 'macOS 安装包 (DMG)',
    arch: 'Universal (Intel + Apple Silicon)',
    note: '双击打开后拖入 Applications 即可；若提示无法验证开发者，右键「打开」或系统设置允许一次。',
    order: 1,
  },
  'LunaTV-Selene-macos.app.zip': {
    platform: 'macOS 免安装压缩包 (APP)',
    arch: 'Universal (Intel + Apple Silicon)',
    note: '解压后直接将 Selene.app 拖入「应用程序」。',
    order: 2,
  },
  'LunaTV-Selene-macos-arm64.zip': {
    platform: 'macOS 免安装压缩包 (Apple Silicon)',
    arch: 'arm64',
    note: '解压后直接将 Selene.app 拖入「应用程序」；首次打开需右键「打开」。',
    order: 3,
  },
  'LunaTV-Selene-macos-arm64.dmg': {
    platform: 'macOS 安装包 (Apple Silicon)',
    arch: 'arm64',
    note: '双击打开后拖入 Applications 即可。',
    order: 4,
  },
  'LunaTV-Selene-ios-unsigned.ipa': {
    platform: 'iOS / iPadOS (TrollStore / 自签)',
    arch: 'ARM64 (兼容 iOS 13.0 / 14.6+)',
    note: '使用巨魔 TrollStore 或 Sideloadly / AltStore 安装。',
    order: 5,
  },
  'LunaTV-Selene-android.apk': {
    platform: 'Android 手机 / 平板',
    arch: 'Universal APK',
    note: '直接安装到 Android 手机或平板。',
    order: 6,
  },
  'LunaTV-Selene-TV-android.apk': {
    platform: 'Android TV / 电视盒子',
    arch: 'Universal APK',
    note: '适配电视遥控器焦点的 TV 端客户端。',
    order: 7,
  },
  'LunaTV-Selene-linux-x64.tar.gz': {
    platform: 'Linux 桌面端',
    arch: 'x86_64',
    note: '解压后运行 ./Selene 即可启动（需安装 libmpv 运行库）。',
    order: 8,
  },
  'LunaTV-Selene-windows-x64.zip': {
    platform: 'Windows 桌面端',
    arch: 'x64',
    note: '解压后运行 selene.exe；若提示缺少运行库，安装 Microsoft Visual C++ 2015-2022 x64 运行库即可。',
    order: 9,
  },
  'tvbox-android-bridge.apk': {
    platform: 'ReDroid JAR 桥接服务',
    arch: 'ARM64',
    note: '仅用于 ReDroid / Android 容器内运行 TVBox JAR 爬虫中转，普通用户无需安装。',
    order: 10,
  },
};

export async function GET(req: NextRequest) {
  const authInfo = getAuthInfoFromCookie(req);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    if (!fs.existsSync(DIST_DIR)) {
      return NextResponse.json({ ok: true, data: [] });
    }
    const entries = fs.readdirSync(DIST_DIR, { withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => {
        const full = path.join(DIST_DIR, e.name);
        const st = fs.statSync(full);
        const meta = ARTIFACT_META[e.name] || {
          platform: e.name,
          arch: '-',
          note: '',
          order: 99,
        };
        return {
          filename: e.name,
          platform: meta.platform,
          arch: meta.arch,
          note: meta.note,
          order: meta.order,
          size: st.size,
          mtime: st.mtime.toISOString(),
          url: `/api/downloads/${encodeURIComponent(e.name)}`,
        };
      })
      .sort((a, b) => a.order - b.order || a.filename.localeCompare(b.filename));

    return NextResponse.json({ ok: true, data: files });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || '读取客户端列表失败' },
      { status: 500 }
    );
  }
}
