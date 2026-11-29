/* eslint-disable @typescript-eslint/no-explicit-any,no-console */
import he from 'he';
import Hls from 'hls.js';

function getDoubanImageProxyConfig(): {
  proxyType:
  | 'server'
  | 'cmliussss-cdn-tencent'
  | 'cmliussss-cdn-ali'
  | 'custom';
  proxyUrl: string;
} {
  let doubanImageProxyType =
    localStorage.getItem('doubanImageProxyType') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY_TYPE ||
    'server';
  // 兼容历史数据：直连和豆瓣官方精品 CDN 统一使用服务器代理
  if (doubanImageProxyType === 'direct' || doubanImageProxyType === 'img3') {
    doubanImageProxyType = 'server';
  }
  const doubanImageProxy =
    localStorage.getItem('doubanImageProxyUrl') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY ||
    '';
  return {
    proxyType: doubanImageProxyType,
    proxyUrl: doubanImageProxy,
  };
}

/**
 * 处理图片 URL，统一修复防盗链、@Referer 后缀与失效/缺失封面兜底
 */
export function processImageUrl(originalUrl: string, title?: string): string {
  const safeTitle = String(title || '').trim();
  if (!originalUrl) {
    return safeTitle ? `/api/tvbox/img?title=${encodeURIComponent(safeTitle)}` : '';
  }

  // 已走本站代理或内联 data URL 的不再二次改写，避免损坏 /api/tvbox/img?url=...
  if (originalUrl.startsWith('/') || originalUrl.startsWith('data:')) {
    if (
      safeTitle &&
      originalUrl.startsWith('/api/tvbox/img?') &&
      !originalUrl.includes('&title=') &&
      !originalUrl.includes('?title=')
    ) {
      return `${originalUrl}&title=${encodeURIComponent(safeTitle)}`;
    }
    return originalUrl;
  }

  let normalized = originalUrl.trim();
  if (normalized.startsWith('//')) normalized = `https:${normalized}`;
  const atIdx = normalized.search(/@(?:Referer|Referrer|User-Agent|Cookie|Origin|Accept)=|@@/i);
  const cleanNormalized = atIdx !== -1 ? normalized.slice(0, atIdx) : normalized;

  if (!cleanNormalized.includes('doubanio.com')) {
    if (/^https?:\/\//i.test(cleanNormalized)) {
      return `/api/tvbox/img?url=${encodeURIComponent(normalized)}${safeTitle ? `&title=${encodeURIComponent(safeTitle)}` : ''}`;
    }
    return originalUrl;
  }

  const { proxyType, proxyUrl } = getDoubanImageProxyConfig();
  switch (proxyType) {
    case 'server':
      return `/api/tvbox/img?url=${encodeURIComponent(normalized)}${safeTitle ? `&title=${encodeURIComponent(safeTitle)}` : ''}`;
    case 'cmliussss-cdn-tencent':
      return cleanNormalized.replace(
        /img\d+\.doubanio\.com/g,
        'img.doubanio.cmliussss.net'
      );
    case 'cmliussss-cdn-ali':
      return cleanNormalized.replace(
        /img\d+\.doubanio\.com/g,
        'img.doubanio.cmliussss.com'
      );
    case 'custom':
      return `${proxyUrl}${encodeURIComponent(cleanNormalized)}`;
    default:
      return `/api/tvbox/img?url=${encodeURIComponent(normalized)}${safeTitle ? `&title=${encodeURIComponent(safeTitle)}` : ''}`;
  }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function qualityFromWidth(width: number): string {
  if (!width || width <= 0) return 'HD';
  if (width >= 3840) return '4K';
  if (width >= 2560) return '2K';
  if (width >= 1920) return '1080p';
  if (width >= 1280) return '720p';
  if (width >= 854) return '480p';
  return 'SD';
}

function formatSpeed(speedKBps: number): string {
  if (!speedKBps || speedKBps <= 0) return '未知';
  if (speedKBps >= 1024) return `${(speedKBps / 1024).toFixed(1)} MB/s`;
  return `${speedKBps.toFixed(1)} KB/s`;
}

async function probeDirectMediaStream(
  targetUrl: string,
  basePingMs: number
): Promise<{ quality: string; loadSpeed: string; pingTime: number }> {
  const t0 = performance.now();
  const r = await fetchWithTimeout(
    targetUrl,
    { headers: { Range: 'bytes=0-262143' }, cache: 'no-store' },
    4500
  );
  const pingTime = basePingMs > 0 ? basePingMs : Math.round(performance.now() - t0);
  if (!r.ok && r.status !== 206) {
    throw new Error(`HTTP ${r.status}`);
  }
  const tRead = performance.now();
  const buf = await r.arrayBuffer();
  const elapsedMs = Math.max(10, performance.now() - tRead);
  const speedKBps = buf.byteLength > 0 ? (buf.byteLength / 1024) / (elapsedMs / 1000) : 0;

  let width = 0;
  try {
    width = await new Promise<number>((resolve) => {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'metadata';
      const done = (w: number) => {
        clearTimeout(t);
        try {
          v.src = '';
          v.remove();
        } catch {
          /* ignore */
        }
        resolve(w);
      };
      const t = setTimeout(() => done(0), 2500);
      v.onloadedmetadata = () => done(v.videoWidth || 0);
      v.onerror = () => done(0);
      v.src = targetUrl;
    });
  } catch { /* ignore */ }

  return {
    quality: qualityFromWidth(width),
    loadSpeed: formatSpeed(speedKBps),
    pingTime: Math.max(1, Math.round(pingTime)),
  };
}

/**
 * 从播放地址（支持标准 m3u8 及 TVBox 懒解析接口）获取视频质量等级和网络测速信息
 */
export async function getVideoResolutionFromM3u8(
  m3u8Url: string,
  meta?: { source?: string; id?: string }
): Promise<{
  quality: string; // 如720p、1080p等
  loadSpeed: string; // 自动转换为KB/s或MB/s
  pingTime: number; // 网络延迟（毫秒）
  episodesCount?: number;
}> {
  try {
    // 优先使用服务端 /api/tvbox/probe-stream（绕过 CORS / 防盗链，精确测量延迟、吞吐和 ffprobe 分辨率）
    if (meta?.source?.startsWith('tvbox:') && meta?.id) {
      const cleanKey = meta.source.slice('tvbox:'.length);
      try {
        const pr = await fetchWithTimeout(
          `/api/tvbox/probe-stream?site=${encodeURIComponent(cleanKey)}&id=${encodeURIComponent(meta.id)}`,
          { cache: 'no-store' },
          9500
        );
        if (pr.ok) {
          const pj = await pr.json();
          if (pj?.ok && pj.data) {
            const d = pj.data;
            if (!d.playable) {
              throw new Error(d.error || '不可播放');
            }
            return {
              quality: String(d.quality || '未知'),
              loadSpeed: String(d.loadSpeed || '未知'),
              pingTime: Number(d.pingTime) || 0,
              episodesCount: Number(d.episodesCount) || 0,
            };
          }
        }
      } catch (e) {
        if (e instanceof Error && /不可播放|登录|暂无剧集|超时|解析/.test(e.message)) {
          throw e;
        }
      }
    } else if (/^https?:\/\//i.test(m3u8Url)) {
      try {
        const pr = await fetchWithTimeout(
          `/api/tvbox/probe-stream?url=${encodeURIComponent(m3u8Url)}`,
          { cache: 'no-store' },
          9000
        );
        if (pr.ok) {
          const pj = await pr.json();
          if (pj?.ok && pj.data && pj.data.playable) {
            return {
              quality: String(pj.data.quality || '未知'),
              loadSpeed: String(pj.data.loadSpeed || '未知'),
              pingTime: Number(pj.data.pingTime) || 0,
            };
          }
        }
      } catch {
        // fallback to browser probe below
      }
    }

    let targetUrl = m3u8Url;
    let isDirectMedia = false;
    let measuredPing = 0;

    if (targetUrl === 'tvbox:lazy' && meta?.source && meta?.id) {
      const t0 = performance.now();
      const dRes = await fetchWithTimeout(
        `/api/detail?source=${encodeURIComponent(meta.source)}&id=${encodeURIComponent(meta.id)}`,
        { cache: 'no-store' },
        4500
      );
      if (!dRes.ok) throw new Error('Detail resolve failed');
      const dJson = await dRes.json();
      measuredPing = Math.round(performance.now() - t0);
      targetUrl = String(dJson?.episodes?.[0] || '');
    }

    if (!targetUrl || targetUrl === 'tvbox:lazy') {
      throw new Error('No playable URL for speed probe');
    }

    if (targetUrl.startsWith('/api/tvbox/play')) {
      const t0 = performance.now();
      const pRes = await fetchWithTimeout(targetUrl, { cache: 'no-store' }, 5000);
      const pJson = await pRes.json();
      measuredPing = Math.round(performance.now() - t0);
      if (!pJson?.ok || !pJson.data) {
        throw new Error(pJson?.error?.message || 'TVBox play probe failed');
      }
      const d = pJson.data;
      if (d.pan_state === 'need_login' && !d.url) {
        throw new Error('需要登录网盘');
      }
      targetUrl = String(d.proxy_url || d.url || '');
      const rawUrl = String(d.url || '');
      const isM3u8 = d.type === 'hls' || d.type === 'm3u8' || /\.m3u8?(\?|$)/i.test(rawUrl);
      if (
        d.parse === 'pan_login' ||
        (d.parse === 1 && !isM3u8 && !/\.(mp4|mkv|flv)(\?|$)/i.test(rawUrl) && !targetUrl.includes('/proxy'))
      ) {
        throw new Error('需解析或网盘登录的非直连地址');
      }
      isDirectMedia = !isM3u8 && (
        d.type === 'mp4' ||
        targetUrl.includes('/proxy/remux') ||
        /\.(mp4|mkv|flv)(\?|$)/i.test(rawUrl)
      );
    } else if (!/\.m3u8?(\?|$)/i.test(targetUrl) && /\.(mp4|mkv|flv)(\?|$)/i.test(targetUrl)) {
      isDirectMedia = true;
    }

    if (!targetUrl) {
      throw new Error('Empty resolved playback URL');
    }

    if (isDirectMedia) {
      return await probeDirectMediaStream(targetUrl, measuredPing);
    }

    return await new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'metadata';

      const pingStart = performance.now();
      let pingTime = measuredPing;

      if (pingTime <= 0) {
        fetch(targetUrl, { method: 'HEAD', mode: 'no-cors' })
          .then(() => { pingTime = performance.now() - pingStart; })
          .catch(() => { pingTime = performance.now() - pingStart; });
      }

      const hls = new Hls();
      let released = false;
      const cleanup = () => {
        if (released) return;
        released = true;
        try {
          hls.destroy();
        } catch {
          /* ignore */
        }
        try {
          video.src = '';
          video.remove();
        } catch {
          /* ignore */
        }
      };

      let actualLoadSpeed = '未知';
      let hasSpeedCalculated = false;
      let hasMetadataLoaded = false;
      let fragmentStartTime = 0;

      const checkAndResolve = (force = false) => {
        if (
          (hasMetadataLoaded && (hasSpeedCalculated || actualLoadSpeed !== '未知')) ||
          (force && (hasSpeedCalculated || hasMetadataLoaded))
        ) {
          clearTimeout(timeout);
          const width = video.videoWidth;
          cleanup();
          resolve({
            quality: width > 0 ? qualityFromWidth(width) : '未知',
            loadSpeed: actualLoadSpeed,
            pingTime: Math.max(1, Math.round(pingTime)),
          });
          return true;
        }
        return false;
      };

      const timeout = setTimeout(() => {
        if (checkAndResolve(true)) return;
        cleanup();
        reject(new Error('Timeout loading video metadata'));
      }, 5000);

      video.onerror = () => {
        clearTimeout(timeout);
        cleanup();
        reject(new Error('Failed to load video metadata'));
      };

      hls.on(Hls.Events.FRAG_LOADING, () => {
        fragmentStartTime = performance.now();
      });

      hls.on(Hls.Events.FRAG_LOADED, (_event: any, data: any) => {
        if (fragmentStartTime > 0 && data?.payload && !hasSpeedCalculated) {
          const loadTime = performance.now() - fragmentStartTime;
          const size = data.payload.byteLength || 0;
          if (loadTime > 0 && size > 0) {
            const speedKBps = size / 1024 / (loadTime / 1000);
            actualLoadSpeed = formatSpeed(speedKBps);
            hasSpeedCalculated = true;
            checkAndResolve(false);
          }
        }
      });

      hls.loadSource(targetUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.ERROR, (_event: any, data: any) => {
        if (data?.fatal) {
          clearTimeout(timeout);
          cleanup();
          reject(new Error(`HLS播放失败: ${data.type}`));
        }
      });

      video.onloadedmetadata = () => {
        hasMetadataLoaded = true;
        checkAndResolve(false);
      };
    });
  } catch (error) {
    throw new Error(
      `Error getting video resolution: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export function cleanHtmlTags(text: string): string {
  if (!text) return '';

  const cleanedText = text
    .replace(/<[^>]+>/g, '\n') // 将 HTML 标签替换为换行
    .replace(/\n+/g, '\n') // 将多个连续换行合并为一个
    .replace(/[ \t]+/g, ' ') // 将多个连续空格和制表符合并为一个空格，但保留换行符
    .replace(/^\n+|\n+$/g, '') // 去掉首尾换行
    .trim(); // 去掉首尾空格

  // 使用 he 库解码 HTML 实体
  return he.decode(cleanedText);
}
