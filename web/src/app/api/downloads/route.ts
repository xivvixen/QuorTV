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
  'LunaTV-Selene-macos-arm64.dmg': {
    platform: 'macOS 安装包 (DMG)',
    arch: 'arm64（Apple Silicon M1/M2/M3/M4）',
    note: '双击打开后拖入 Applications 即可；若提示无法验证开发者，右键「打开」或系统设置允许一次。',
    order: 3,
  },
  'LunaTV-Selene-macos-arm64.zip': {
    platform: 'macOS 免安装压缩包 (APP)',
    arch: 'arm64（Apple Silicon M1/M2/M3/M4）',
    note: '解压后直接将 Selene.app 拖入「应用程序」；首次打开需右键「打开」。',
    order: 4,
  },
  'LunaTV-Selene-macos-intel.zip': {
    platform: 'macOS 免安装压缩包 (APP)',
    arch: 'x86_64（Intel Mac）',
    note: 'Intel 机型专用；Apple Silicon 请用 arm64 版本。解压后首次打开需右键「打开」。',
    order: 5,
  },
  'LunaTV-Selene-ios-unsigned.ipa': {
    platform: 'iOS / iPadOS (TrollStore / 自签)',
    arch: 'ARM64 (兼容 iOS 13.0 / 14.6+)',
    note: '使用巨魔 TrollStore 或 Sideloadly / AltStore 安装。',
    order: 6,
  },
  'LunaTV-Selene-android.apk': {
    platform: 'Android 手机 / 平板',
    arch: 'Universal APK',
    note: '直接安装到 Android 手机或平板。',
    order: 7,
  },
  'LunaTV-Selene-TV-arm64-v8a.apk': {
    platform: 'Android TV / 电视盒子（官方 Selene-TV 二次开发）',
    arch: 'arm64-v8a',
    note: '绝大多数电视盒子 / 智能电视用这个。遥控器焦点导航，内置应用内更新。',
    order: 8,
  },
  'LunaTV-Selene-TV-armeabi-v7a.apk': {
    platform: 'Android TV / 电视盒子（官方 Selene-TV 二次开发）',
    arch: 'armeabi-v7a',
    note: '老款 32 位电视盒子用这个；arm64 设备请优先装上一项。',
    order: 9,
  },
  'LunaTV-Selene-linux-x64.tar.gz': {
    platform: 'Linux 桌面端',
    arch: 'x86_64',
    note: '解压后运行 ./Selene 即可启动（需安装 libmpv 运行库）。',
    order: 10,
  },
  'LunaTV-Selene-windows-x64.zip': {
    platform: 'Windows 桌面端',
    arch: 'x64',
    note: '解压后运行 selene.exe；若提示缺少运行库，安装 Microsoft Visual C++ 2015-2022 x64 运行库即可。',
    order: 11,
  },
  'tvbox-android-bridge.apk': {
    platform: 'ReDroid JAR 桥接服务',
    arch: 'ARM64',
    note: '仅用于 ReDroid / Android 容器内运行 TVBox JAR 爬虫中转，普通用户无需安装。',
    order: 12,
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
