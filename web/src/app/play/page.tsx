/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import Artplayer from 'artplayer';
import Hls from 'hls.js';
import { Heart } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  deleteSkipConfig,
  generateStorageKey,
  getAllPlayRecords,
  getSkipConfig,
  isFavorited,
  saveFavorite,
  savePlayRecord,
  saveSkipConfig,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  buildSearchFallbackQueries,
  rankAndFilterSources,
} from '@/lib/titleMatch';
import { SearchResult } from '@/lib/types';
import { getVideoResolutionFromM3u8, processImageUrl } from '@/lib/utils';

import DanmakuOverlay, {
  type DanmakuItem,
  type DanmakuSettings,
  DEFAULT_DANMAKU_SETTINGS,
} from '@/components/DanmakuOverlay';
import DanmakuSettingsModal, {
  type DanmakuCandidate,
} from '@/components/DanmakuSettingsModal';
import EpisodeSelector from '@/components/EpisodeSelector';
import PageLayout from '@/components/PageLayout';

// 扩展 HTMLVideoElement 类型以支持 hls 属性
declare global {
  interface HTMLVideoElement {
    hls?: any;
  }
}

// Wake Lock API 类型声明
interface WakeLockSentinel {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

function PlayPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // -----------------------------------------------------------------------------
  // 状态变量（State）
  // -----------------------------------------------------------------------------
  const [loading, setLoading] = useState(true);
  const [loadingStage, setLoadingStage] = useState<
    'searching' | 'preferring' | 'fetching' | 'ready'
  >('searching');
  const [loadingMessage, setLoadingMessage] = useState('正在搜索播放源...');
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SearchResult | null>(null);

  // 收藏状态
  const [favorited, setFavorited] = useState(false);

  // 跳过片头片尾配置
  const [skipConfig, setSkipConfig] = useState<{
    enable: boolean;
    intro_time: number;
    outro_time: number;
  }>({
    enable: false,
    intro_time: 0,
    outro_time: 0,
  });
  const skipConfigRef = useRef(skipConfig);
  useEffect(() => {
    skipConfigRef.current = skipConfig;
  }, [
    skipConfig,
    skipConfig.enable,
    skipConfig.intro_time,
    skipConfig.outro_time,
  ]);

  // 跳过检查的时间间隔控制
  const lastSkipCheckRef = useRef(0);

  // 去广告开关（从 localStorage 继承，默认 true）
  const [blockAdEnabled, setBlockAdEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const v = localStorage.getItem('enable_blockad');
      if (v !== null) return v === 'true';
    }
    return true;
  });
  const blockAdEnabledRef = useRef(blockAdEnabled);
  useEffect(() => {
    blockAdEnabledRef.current = blockAdEnabled;
  }, [blockAdEnabled]);

  // 视频基本信息
  const [videoTitle, setVideoTitle] = useState(searchParams.get('title') || '');
  const [videoYear, setVideoYear] = useState(searchParams.get('year') || '');
  const [videoCover, setVideoCover] = useState('');
  const [videoDoubanId, setVideoDoubanId] = useState(0);
  // 当前源和ID
  const [currentSource, setCurrentSource] = useState(
    searchParams.get('source') || ''
  );
  const [currentId, setCurrentId] = useState(searchParams.get('id') || '');

  // 搜索所需信息
  const [searchTitle] = useState(searchParams.get('stitle') || '');
  const [searchType] = useState(searchParams.get('stype') || '');

  // 是否需要优选
  const [needPrefer, setNeedPrefer] = useState(
    searchParams.get('prefer') === 'true'
  );
  const needPreferRef = useRef(needPrefer);
  useEffect(() => {
    needPreferRef.current = needPrefer;
  }, [needPrefer]);
  // 集数相关
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(0);

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const videoTitleRef = useRef(videoTitle);
  const videoYearRef = useRef(videoYear);
  const detailRef = useRef<SearchResult | null>(detail);
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);

  // 同步最新值到 refs
  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
    videoTitleRef.current = videoTitle;
    videoYearRef.current = videoYear;
  }, [
    currentSource,
    currentId,
    detail,
    currentEpisodeIndex,
    videoTitle,
    videoYear,
  ]);

  // 视频播放地址
  const [videoUrl, setVideoUrl] = useState('');
  const [videoPlayType, setVideoPlayType] = useState<'m3u8' | 'mp4' | ''>('');
  const [tvboxLines, setTvboxLines] = useState<string[]>([]);
  const [tvboxActiveLine, setTvboxActiveLine] = useState<string>('');
  const [tvboxEpisodesBySrc, setTvboxEpisodesBySrc] = useState<Record<string, any[]>>({});
  const [autoSwitchNotice, setAutoSwitchNotice] = useState<string>('');

  // 播放超时自动切源/换线开关与超时时间（支持用户随时切换并持久化到 localStorage）
  const [autoSwitchEnabled, setAutoSwitchEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const v = localStorage.getItem('lunatv_auto_switch_timeout');
      if (v !== null) return v === 'true';
    }
    return true;
  });
  const [autoSwitchTimeoutSec, setAutoSwitchTimeoutSec] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const v = Number(localStorage.getItem('lunatv_auto_switch_timeout_sec'));
      if ([8, 10, 15, 20].includes(v)) return v;
    }
    return 10;
  });
  const [autoSwitchCountdown, setAutoSwitchCountdown] = useState<number | null>(null);
  const [playbackAttemptId, setPlaybackAttemptId] = useState<number>(0);

  const autoSwitchEnabledRef = useRef<boolean>(autoSwitchEnabled);
  const autoSwitchTimeoutSecRef = useRef<number>(autoSwitchTimeoutSec);
  const playbackAttemptIdRef = useRef<number>(playbackAttemptId);
  const expandedDetailsCacheRef = useRef<Map<string, any>>(new Map());
  const playFetchAbortRef = useRef<AbortController | null>(null);
  const playRequestSeqRef = useRef<number>(0);
  const failoverHopsRef = useRef<number>(0);
  const errorRef = useRef<string | null>(error);

  useEffect(() => { autoSwitchEnabledRef.current = autoSwitchEnabled; }, [autoSwitchEnabled]);
  useEffect(() => { autoSwitchTimeoutSecRef.current = autoSwitchTimeoutSec; }, [autoSwitchTimeoutSec]);
  useEffect(() => { playbackAttemptIdRef.current = playbackAttemptId; }, [playbackAttemptId]);
  useEffect(() => { errorRef.current = error; }, [error]);

  const handleToggleAutoSwitch = (forcedVal?: boolean) => {
    const next = typeof forcedVal === 'boolean' ? forcedVal : !autoSwitchEnabledRef.current;
    autoSwitchEnabledRef.current = next;
    setAutoSwitchEnabled(next);
    if (!next) {
      setAutoSwitchCountdown(null);
    }
    try {
      localStorage.setItem('lunatv_auto_switch_timeout', String(next));
    } catch { /* ignore */ }
  };

  const handleAutoSwitchTimeoutChange = (sec: number) => {
    const valid = [8, 10, 15, 20].includes(sec) ? sec : 10;
    autoSwitchTimeoutSecRef.current = valid;
    setAutoSwitchTimeoutSec(valid);
    try {
      localStorage.setItem('lunatv_auto_switch_timeout_sec', String(valid));
    } catch { /* ignore */ }
  };

  const tvboxLinesRef = useRef<string[]>([]);
  const tvboxActiveLineRef = useRef<string>('');
  const tvboxEpisodesBySrcRef = useRef<Record<string, any[]>>({});
  const availableSourcesRef = useRef<SearchResult[]>([]);
  const triedLinesRef = useRef<Set<string>>(new Set());
  const triedSourcesRef = useRef<Set<string>>(new Set());
  const failoverPromiseRef = useRef<Promise<boolean> | null>(null);
  const altSearchPromiseRef = useRef<Promise<SearchResult[]> | null>(null);
  const altSearchTriggeredRef = useRef<boolean>(false);
  const lineFailoverHopsRef = useRef<number>(0);
  const switchGenRef = useRef<number>(0);
  const isManualSwitchingRef = useRef<boolean>(false);
  const precomputedVideoInfoRef = useRef<Map<string, any>>(new Map());

  // 下一集自动预加载缓存状态与引用
  const [preloadNextEnabled, setPreloadNextEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const v = localStorage.getItem('lunatv_preload_next');
      if (v !== null) return v === 'true';
    }
    return true;
  });
  const preloadNextEnabledRef = useRef<boolean>(preloadNextEnabled);
  useEffect(() => {
    preloadNextEnabledRef.current = preloadNextEnabled;
  }, [preloadNextEnabled]);

  const [nextPreloadState, setNextPreloadState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [videoResolution, setVideoResolution] = useState<string>('');
  const [panQualities, setPanQualities] = useState<
    Array<{
      id: string;
      label: string;
      width: number;
      height: number;
      url: string;
      proxy_url: string;
      type: string;
      current: boolean;
    }>
  >([]);
  const [currentPanQuality, setCurrentPanQuality] = useState<string>('');

  // 实时读取 <video> 的真实解码分辨率并展示在播放器左上角
  useEffect(() => {
    const formatRes = (w: number, h: number): string => {
      if (!w || !h) return '';
      const tag =
        h >= 2100 || w >= 3800
          ? '4K'
          : h >= 1400 || w >= 2500
          ? '2K'
          : h >= 1000 || w >= 1900
          ? '1080P'
          : h >= 700 || w >= 1200
          ? '720P'
          : '';
      return tag ? `${tag} · ${w}×${h}` : `${w}×${h}`;
    };
    let boundVideo: HTMLVideoElement | null = null;
    const onMeta = () => {
      if (!boundVideo) return;
      const label = formatRes(boundVideo.videoWidth, boundVideo.videoHeight);
      if (label) setVideoResolution(label);
    };
    const timer = window.setInterval(() => {
      const v = artRef.current?.querySelector('video') as HTMLVideoElement | null;
      if (v && v !== boundVideo) {
        if (boundVideo) {
          boundVideo.removeEventListener('loadedmetadata', onMeta);
          boundVideo.removeEventListener('resize', onMeta);
          boundVideo.removeEventListener('playing', onMeta);
        }
        boundVideo = v;
        v.addEventListener('loadedmetadata', onMeta);
        v.addEventListener('resize', onMeta);
        v.addEventListener('playing', onMeta);
        onMeta();
      } else if (v) {
        onMeta();
      }
    }, 800);
    return () => {
      window.clearInterval(timer);
      if (boundVideo) {
        boundVideo.removeEventListener('loadedmetadata', onMeta);
        boundVideo.removeEventListener('resize', onMeta);
        boundVideo.removeEventListener('playing', onMeta);
      }
    };
  }, [videoUrl]);

  const handleSelectPanQuality = (q: {
    id: string;
    label: string;
    proxy_url: string;
    url: string;
    type: string;
  }) => {
    if (q.id === currentPanQuality) return;
    const nextUrl = String(q.proxy_url || q.url || '');
    if (!nextUrl) return;
    const resumeSec = artPlayerRef.current ? artPlayerRef.current.currentTime || 0 : 0;
    resumeTimeRef.current = resumeSec;
    setCurrentPanQuality(q.id);
    setVideoResolution('');
    setVideoPlayType(q.type === 'm3u8' || q.type === 'hls' ? 'm3u8' : 'mp4');
    setVideoUrl(nextUrl);
  };
  const nextEpisodeCacheRef = useRef<
    Map<string, { targetUrl: string; rawUrl: string; playType: 'm3u8' | 'mp4' | '' }>
  >(new Map());
  const nextPreloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextPreloadInFlightRef = useRef<string>('');

  const handleTogglePreloadNext = () => {
    const next = !preloadNextEnabledRef.current;
    preloadNextEnabledRef.current = next;
    setPreloadNextEnabled(next);
    if (!next) {
      if (nextPreloadTimerRef.current) clearTimeout(nextPreloadTimerRef.current);
      setNextPreloadState('idle');
    }
    try {
      localStorage.setItem('lunatv_preload_next', String(next));
    } catch { /* ignore */ }
  };

  useEffect(() => { tvboxLinesRef.current = tvboxLines; }, [tvboxLines]);
  useEffect(() => { tvboxActiveLineRef.current = tvboxActiveLine; }, [tvboxActiveLine]);
  useEffect(() => { tvboxEpisodesBySrcRef.current = tvboxEpisodesBySrc; }, [tvboxEpisodesBySrc]);

  // 总集数
  const totalEpisodes = detail?.episodes?.length || 0;

  // 用于记录是否需要在播放器 ready 后跳转到指定进度
  const resumeTimeRef = useRef<number | null>(null);
  // 上次使用的音量，默认 0.7
  const lastVolumeRef = useRef<number>(0.7);
  // 上次使用的播放速率，默认 1.0
  const lastPlaybackRateRef = useRef<number>(1.0);

  // 换源相关状态
  const [availableSources, setAvailableSources] = useState<SearchResult[]>([]);
  const [sourceSearchLoading, setSourceSearchLoading] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(
    null
  );

  // 优选和测速开关
  const [optimizationEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableOptimization');
      if (saved !== null) {
        try {
          return JSON.parse(saved);
        } catch {
          /* ignore */
        }
      }
    }
    return true;
  });

  // 保存优选时的测速结果，避免EpisodeSelector重复测速
  const [precomputedVideoInfo, setPrecomputedVideoInfo] = useState<
    Map<string, { quality: string; loadSpeed: string; pingTime: number; hasError?: boolean }>
  >(new Map());
  useEffect(() => { availableSourcesRef.current = availableSources; }, [availableSources]);
  useEffect(() => { precomputedVideoInfoRef.current = precomputedVideoInfo; }, [precomputedVideoInfo]);

  // 折叠状态（仅在 lg 及以上屏幕有效）
  const [isEpisodeSelectorCollapsed, setIsEpisodeSelectorCollapsed] =
    useState(false);

  // 换源加载状态
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [videoLoadingStage, setVideoLoadingStage] = useState<
    'initing' | 'sourceChanging'
  >('initing');

  // 播放进度保存相关
  const saveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastSaveTimeRef = useRef<number>(0);

  const artPlayerRef = useRef<any>(null);
  const artRef = useRef<HTMLDivElement | null>(null);

  // ── 弹幕（6 平台服务端聚合 + 样式设置 + 手动切换） ─────────────────────
  const [danmakuEnabled, setDanmakuEnabled] = useState(true);
  const [danmakuList, setDanmakuList] = useState<DanmakuItem[]>([]);
  const [danmakuProvider, setDanmakuProvider] = useState('');
  const [danmakuMediaTitle, setDanmakuMediaTitle] = useState('');
  const [danmakuCandidates, setDanmakuCandidates] = useState<DanmakuCandidate[]>([]);
  const [danmakuSettingsOpen, setDanmakuSettingsOpen] = useState(false);
  const [danmakuSettings, setDanmakuSettings] = useState<DanmakuSettings>(() => {
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem('quortv_danmaku_settings');
        if (raw) return { ...DEFAULT_DANMAKU_SETTINGS, ...JSON.parse(raw) };
      } catch { /* ignore */ }
    }
    return DEFAULT_DANMAKU_SETTINGS;
  });
  const [aspectRatioMode, setAspectRatioMode] = useState<'contain' | 'cover' | 'fill'>(() => {
    if (typeof window !== 'undefined') {
      const v = window.localStorage.getItem('quortv_aspect_ratio');
      if (v === 'cover' || v === 'fill' || v === 'contain') return v;
    }
    return 'contain';
  });
  const [skipMode, setSkipMode] = useState<'auto' | 'manual'>(() => {
    if (typeof window !== 'undefined') {
      const v = window.localStorage.getItem('quortv_skip_mode');
      if (v === 'manual' || v === 'auto') return v;
    }
    return 'auto';
  });
  const skipModeRef = useRef<'auto' | 'manual'>(skipMode);
  useEffect(() => {
    skipModeRef.current = skipMode;
  }, [skipMode]);

  const [introSegments, setIntroSegments] = useState<
    Array<{ type: 'intro' | 'recap' | 'outro'; startMs: number; endMs: number | null }>
  >([]);
  const introSegmentsRef = useRef(introSegments);
  useEffect(() => {
    introSegmentsRef.current = introSegments;
  }, [introSegments]);
  const introSkippedEpisodeRef = useRef<string>('');
  const [activeSkipPrompt, setActiveSkipPrompt] = useState<{
    label: string;
    targetSec: number;
    isOutro?: boolean;
  } | null>(null);
  const [migratePrompt, setMigratePrompt] = useState<{
    key: string;
    sourceName: string;
    index: number;
    playTime: number;
  } | null>(null);
  const tvboxPlayStartRef = useRef<{ site: string; at: number } | null>(null);

  // 读取/保存开关（默认开）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setDanmakuEnabled(window.localStorage.getItem('quortv_danmaku') !== '0');
  }, []);

  const updateDanmakuSettings = (next: DanmakuSettings) => {
    setDanmakuSettings(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('quortv_danmaku_settings', JSON.stringify(next));
      } catch { /* ignore */ }
    }
  };

  const applyAspectRatio = (mode: 'contain' | 'cover' | 'fill') => {
    setAspectRatioMode(mode);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('quortv_aspect_ratio', mode);
      } catch { /* ignore */ }
    }
    const video = artRef.current?.querySelector('video') as HTMLVideoElement | null;
    if (video) {
      video.style.objectFit = mode;
    }
  };

  const handleToggleSkipMode = () => {
    const next: 'auto' | 'manual' = skipMode === 'auto' ? 'manual' : 'auto';
    setSkipMode(next);
    skipModeRef.current = next;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('quortv_skip_mode', next);
      } catch { /* ignore */ }
    }
    setActiveSkipPrompt(null);
  };

  const toggleDanmaku = () => {
    const next = !danmakuEnabled;
    setDanmakuEnabled(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('quortv_danmaku', next ? '1' : '0');
    }
  };

  const enabledSourcesKey = (danmakuSettings.enabledSources || []).join(',');

  // 按 片名 + 集数 拉 6 平台弹幕（服务端聚合）
  useEffect(() => {
    if (!danmakuEnabled) {
      setDanmakuList([]);
      return;
    }
    const title = String(videoTitle || '').trim();
    if (!title || title === '未命名视频') {
      setDanmakuList([]);
      return;
    }
    let alive = true;
    const q = new URLSearchParams({
      title,
      episode: String(currentEpisodeIndex + 1),
    });
    if (enabledSourcesKey) q.set('sources', enabledSourcesKey);
    const epTitle = detail?.episodes_titles?.[currentEpisodeIndex];
    if (epTitle) q.set('episodeTitle', String(epTitle));

    fetch('/api/danmaku/match?' + q.toString(), { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        const d = j?.data;
        setDanmakuList(Array.isArray(d?.comments) ? d.comments : []);
        setDanmakuProvider(String(d?.display || d?.provider || ''));
        setDanmakuMediaTitle(String(d?.mediaTitle || ''));
        setDanmakuCandidates(Array.isArray(d?.candidates) ? d.candidates : []);
      })
      .catch(() => {
        if (alive) setDanmakuList([]);
      });
    return () => {
      alive = false;
    };
  }, [danmakuEnabled, videoTitle, currentEpisodeIndex, detail, enabledSourcesKey]);

  // 自动片头片尾兜底：无手动配置时查 /api/tvbox/intro/segments（服务端用 doubanId 提取 imdb）
  useEffect(() => {
    introSkippedEpisodeRef.current = '';
    setActiveSkipPrompt(null);
    const dId = Number(videoDoubanId || detail?.douban_id || 0);
    const title = String(videoTitle || '').trim();
    if (!dId || dId <= 0) {
      setIntroSegments([]);
      return;
    }
    let alive = true;
    const q = new URLSearchParams({
      doubanId: String(dId),
      episode: String(currentEpisodeIndex + 1),
    });
    if (title) q.set('title', title);
    fetch('/api/tvbox/intro/segments?' + q.toString(), { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        const segs = j?.data?.segments;
        setIntroSegments(Array.isArray(segs) ? segs : []);
      })
      .catch(() => {
        if (alive) setIntroSegments([]);
      });
    return () => {
      alive = false;
    };
  }, [videoDoubanId, detail?.douban_id, videoTitle, currentEpisodeIndex]);

  // Wake Lock 相关
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  // -----------------------------------------------------------------------------
  // 工具函数（Utils）
  // -----------------------------------------------------------------------------

  // 标题标准化与多别名生成（修复片库详情进入时因后缀/译名差异搜不到备用源）
  const normVideoTitle = (s: string) =>
    String(s || '')
      .replace(/[\s·\-_:：()（）【】[\]'"《》/]+/g, '')
      .toLowerCase();

  const cleanVideoTitle = (s: string) =>
    String(s || '')
      .replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g, ' ')
      .replace(/\b(4K|2K|1080P|720P|HD|BD|TS|TC|CAM|DVD|WEB-?DL|HEVC|X265|H264)\b/gi, ' ')
      .replace(/(?:第[一二三四五六七八九十\d]+[季部番期]|全\d+集|全集|国语|粤语|日语|中字|双语|未删减|修复版|重制版|剧场版|总集篇|完结)$/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const buildAltSearchQueries = (rawTitle: string): string[] => {
    const raw = String(rawTitle || '').trim();
    const cleaned = cleanVideoTitle(raw);
    const out: string[] = [];
    const push = (q: string) => {
      const t = q.trim();
      if (t && !out.includes(t)) out.push(t);
    };
    push(cleaned);
    push(raw);

    const aliasMap: Record<string, string[]> = {
      '海贼王': ['航海王'],
      '航海王': ['海贼王'],
      '死神': ['境界', '境·界'],
      '名侦探柯南': ['柯南'],
      '火影忍者': ['火影忍者疾风传'],
      '进击的巨人': ['进击的巨人最终季'],
    };
    for (const [k, vals] of Object.entries(aliasMap)) {
      if (cleaned.includes(k) || raw.includes(k)) {
        vals.forEach(push);
      }
    }
    const prefixMatch = cleaned.split(/[：:·\s]+/)[0];
    if (prefixMatch && prefixMatch.length >= 2 && prefixMatch !== cleaned) {
      push(prefixMatch);
    }
    return out;
  };

  const searchAlternativeSources = async (
    baseDetail: SearchResult | null,
    baseTitle: string
  ): Promise<SearchResult[]> => {
    const queries = buildAltSearchQueries(baseTitle || baseDetail?.title || '');
    if (queries.length === 0) {
      return baseDetail ? [baseDetail] : [];
    }
    setSourceSearchLoading(true);
    try {
      const normTargets = Array.from(new Set(queries.map(normVideoTitle).filter(Boolean)));
      const exactCollected: SearchResult[] = [];
      const partialCollected: SearchResult[] = [];

      for (const q of queries.slice(0, 3)) {
        try {
          const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
            cache: 'no-store',
            signal: AbortSignal.timeout(12000),
          });
          if (!resp.ok) continue;
          const j = await resp.json();
          const rawList: SearchResult[] = Array.isArray(j?.results) ? j.results : [];
          for (const item of rawList) {
            if (!item?.id || String(item.id).startsWith('msearch:')) continue;
            if (String(item.id).length > 120 && /主演[：:]|查看详情/.test(String(item.id))) continue;
            const itNorm = normVideoTitle(item.title);
            const itCleanNorm = normVideoTitle(cleanVideoTitle(item.title));
            if (!itNorm) continue;
            const isExact = normTargets.some((t) => itNorm === t || itCleanNorm === t);
            if (isExact) {
              exactCollected.push(item);
            } else {
              const isPartial = normTargets.some(
                (t) =>
                  (itCleanNorm.length >= 2 && (itCleanNorm.includes(t) || t.includes(itCleanNorm))) ||
                  (itNorm.length >= 2 && (itNorm.includes(t) || t.includes(itNorm)))
              );
              if (isPartial) partialCollected.push(item);
            }
          }
          if (exactCollected.length >= 24) break;
        } catch {
          /* try next query variant */
        }
      }

      const isPanName = (s: SearchResult) =>
        /(quark|uc|ali|115|夸克|云盘|网盘|pan)/i.test(String(s.source_name || '') + ' ' + String(s.source || ''));
      exactCollected.sort((a, b) => Number(isPanName(a)) - Number(isPanName(b)));
      partialCollected.sort((a, b) => Number(isPanName(a)) - Number(isPanName(b)));
      const collected = [...exactCollected, ...partialCollected];

      const mergedMap = new Map<string, SearchResult>();
      const seenNameTitle = new Set<string>();
      if (baseDetail) {
        mergedMap.set(`${baseDetail.source}|${baseDetail.id}`, baseDetail);
        seenNameTitle.add(`${baseDetail.source_name || baseDetail.source}|${normVideoTitle(baseDetail.title)}`);
      }
      for (const m of collected) {
        const k = `${m.source}|${m.id}`;
        const nt = `${m.source_name || m.source}|${normVideoTitle(m.title)}`;
        if (mergedMap.has(k) || seenNameTitle.has(nt)) continue;
        mergedMap.set(k, m);
        seenNameTitle.add(nt);
        if (mergedMap.size >= 30) break;
      }
      const mergedList = Array.from(mergedMap.values());
      availableSourcesRef.current = mergedList;
      setAvailableSources(mergedList);
      return mergedList;
    } catch {
      const fallback = baseDetail ? [baseDetail] : [];
      if (fallback.length > 0 && availableSourcesRef.current.length === 0) {
        availableSourcesRef.current = fallback;
        setAvailableSources(fallback);
      }
      return fallback;
    } finally {
      setSourceSearchLoading(false);
    }
  };

  // 展开 TVBox 懒加载条目获取真实选集与多线路
  const expandTvboxSource = async (item: SearchResult): Promise<any | null> => {
    if (!item?.source?.startsWith('tvbox:')) return item;
    if (
      Array.isArray(item.episodes) &&
      item.episodes.length > 0 &&
      item.episodes[0] !== 'tvbox:lazy' &&
      Array.isArray((item as any).tvbox_lines)
    ) {
      return item;
    }
    const cacheKey = `${item.source}|${item.id}`;
    const cached = expandedDetailsCacheRef.current.get(cacheKey);
    if (cached) return cached;
    try {
      const res = await fetch(
        `/api/detail?source=${encodeURIComponent(item.source)}&id=${encodeURIComponent(item.id)}`,
        { cache: 'no-store', signal: AbortSignal.timeout(6000) }
      );
      if (!res.ok) return null;
      const loaded = await res.json();
      if (!loaded || !Array.isArray(loaded.episodes) || loaded.episodes.length === 0 || loaded.episodes[0] === 'tvbox:lazy') {
        return null;
      }
      expandedDetailsCacheRef.current.set(cacheKey, loaded);
      return loaded;
    } catch {
      return null;
    }
  };

  // 播放源优选函数（仅并发测速前 6 条候选，总预算上限 5.5 秒，避免主页跳播放久等）
  const preferBestSource = async (
    sources: SearchResult[]
  ): Promise<SearchResult> => {
    if (sources.length <= 1) return sources[0];

    const candidates = sources.slice(0, 6);
    const MAX_CONCURRENT_TEST = 6;
    const allResults: Array<{
      source: SearchResult;
      testResult: { quality: string; loadSpeed: string; pingTime: number };
    } | null> = new Array(candidates.length).fill(null);
    let succeededCount = 0;
    const startedAt = Date.now();
    let resolveRace: (() => void) | null = null;

    const testOne = async (index: number) => {
      const source = candidates[index];
      try {
        let targetSource = source;
        if (source.source?.startsWith('tvbox:') && source.episodes?.[0] === 'tvbox:lazy') {
          const expanded = await expandTvboxSource(source);
          if (!expanded) return;
          targetSource = expanded;
        }
        if (!targetSource.episodes || targetSource.episodes.length === 0) {
          return;
        }
        const episodeUrl =
          targetSource.episodes.length > 1 && targetSource.episodes[1]
            ? targetSource.episodes[1]
            : targetSource.episodes[0];
        const testResult = await getVideoResolutionFromM3u8(episodeUrl, {
          source: targetSource.source,
          id: targetSource.id,
        });

        allResults[index] = { source: targetSource, testResult };
        succeededCount += 1;
        if (succeededCount >= 2 && Date.now() - startedAt >= 1200 && resolveRace) {
          resolveRace();
        }
      } catch {
        allResults[index] = null;
      }
    };

    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(MAX_CONCURRENT_TEST, candidates.length) },
      async () => {
        while (cursor < candidates.length) {
          const current = cursor++;
          await testOne(current);
        }
      }
    );
    await Promise.race([
      Promise.all(workers),
      new Promise<void>((resolve) => {
        resolveRace = resolve;
        setTimeout(resolve, 5500);
      }),
    ]);

    const newVideoInfoMap = new Map<
      string,
      {
        quality: string;
        loadSpeed: string;
        pingTime: number;
        hasError?: boolean;
      }
    >();
    allResults.forEach((result, index) => {
      const source = candidates[index];
      const sourceKey = `${source.source}-${source.id}`;
      if (result) {
        newVideoInfoMap.set(sourceKey, result.testResult);
      } else {
        newVideoInfoMap.set(sourceKey, {
          quality: '超时',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
        });
      }
    });

    const successfulResults = allResults.filter(Boolean) as Array<{
      source: SearchResult;
      testResult: { quality: string; loadSpeed: string; pingTime: number };
    }>;

    setPrecomputedVideoInfo(newVideoInfoMap);

    if (successfulResults.length === 0) {
      console.warn('首批候选中暂未测到可用流，将直接尝试展开可用源');
      return candidates[0];
    }

    // 找出所有有效速度的最大值，用于线性映射
    const validSpeeds = successfulResults
      .map((result) => {
        const speedStr = result.testResult.loadSpeed;
        if (speedStr === '未知' || speedStr === '测量中...') return 0;

        const match = speedStr.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
        if (!match) return 0;

        const value = parseFloat(match[1]);
        const unit = match[2];
        return unit === 'MB/s' ? value * 1024 : value; // 统一转换为 KB/s
      })
      .filter((speed) => speed > 0);

    const maxSpeed = validSpeeds.length > 0 ? Math.max(...validSpeeds) : 1024; // 默认1MB/s作为基准

    // 找出所有有效延迟的最小值和最大值，用于线性映射
    const validPings = successfulResults
      .map((result) => result.testResult.pingTime)
      .filter((ping) => ping > 0);

    const minPing = validPings.length > 0 ? Math.min(...validPings) : 50;
    const maxPing = validPings.length > 0 ? Math.max(...validPings) : 1000;

    // 计算每个结果的评分
    const resultsWithScore = successfulResults.map((result) => ({
      ...result,
      score: calculateSourceScore(
        result.testResult,
        maxSpeed,
        minPing,
        maxPing
      ),
    }));

    // 按综合评分排序，选择最佳播放源
    resultsWithScore.sort((a, b) => b.score - a.score);

    console.log('播放源评分排序结果:');
    resultsWithScore.forEach((result, index) => {
      console.log(
        `${index + 1}. ${result.source.source_name
        } - 评分: ${result.score.toFixed(2)} (${result.testResult.quality}, ${result.testResult.loadSpeed
        }, ${result.testResult.pingTime}ms)`
      );
    });

    return resultsWithScore[0].source;
  };

  // 计算播放源综合评分
  const calculateSourceScore = (
    testResult: {
      quality: string;
      loadSpeed: string;
      pingTime: number;
    },
    maxSpeed: number,
    minPing: number,
    maxPing: number
  ): number => {
    let score = 0;

    // 分辨率评分 (40% 权重)
    const qualityScore = (() => {
      switch (testResult.quality) {
        case '4K':
          return 100;
        case '2K':
          return 85;
        case '1080p':
          return 75;
        case '720p':
          return 60;
        case '480p':
          return 40;
        case 'SD':
          return 20;
        default:
          return 0;
      }
    })();
    score += qualityScore * 0.4;

    // 下载速度评分 (40% 权重) - 基于最大速度线性映射
    const speedScore = (() => {
      const speedStr = testResult.loadSpeed;
      if (speedStr === '未知' || speedStr === '测量中...') return 30;

      // 解析速度值
      const match = speedStr.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
      if (!match) return 30;

      const value = parseFloat(match[1]);
      const unit = match[2];
      const speedKBps = unit === 'MB/s' ? value * 1024 : value;

      // 基于最大速度线性映射，最高100分
      const speedRatio = speedKBps / maxSpeed;
      return Math.min(100, Math.max(0, speedRatio * 100));
    })();
    score += speedScore * 0.4;

    // 网络延迟评分 (20% 权重) - 基于延迟范围线性映射
    const pingScore = (() => {
      const ping = testResult.pingTime;
      if (ping <= 0) return 0; // 无效延迟给默认分

      // 如果所有延迟都相同，给满分
      if (maxPing === minPing) return 100;

      // 线性映射：最低延迟=100分，最高延迟=0分
      const pingRatio = (maxPing - ping) / (maxPing - minPing);
      return Math.min(100, Math.max(0, pingRatio * 100));
    })();
    score += pingScore * 0.2;

    return Math.round(score * 100) / 100; // 保留两位小数
  };

  const switchToTvboxLine = (lineName: string, isManual = false) => {
    const rawEps = tvboxEpisodesBySrcRef.current[lineName] || [];
    const curSrc = currentSourceRef.current;
    const curId = currentIdRef.current;
    const cleanKey = curSrc.replace(/^tvbox:/, '');
    if (isManual) {
      switchGenRef.current += 1;
      playRequestSeqRef.current += 1;
      if (playFetchAbortRef.current) {
        try { playFetchAbortRef.current.abort(); } catch { /* ignore */ }
        playFetchAbortRef.current = null;
      }
      lineFailoverHopsRef.current = 0;
      setError(null);
      setAutoSwitchNotice('');
    }
    setAutoSwitchCountdown(null);
    setTvboxActiveLine(lineName);
    tvboxActiveLineRef.current = lineName;
    setDetail((prev) =>
      prev
        ? {
            ...prev,
            episodes: rawEps.map(
              (_e, idx) =>
                `/api/tvbox/play?site=${encodeURIComponent(cleanKey)}&id=${encodeURIComponent(curId)}&flag=${encodeURIComponent(lineName)}&ep=${idx}`
            ),
            episodes_titles: rawEps.map((e, idx) => String(e?.name || `第${idx + 1}集`)),
          }
        : prev
    );
    setCurrentEpisodeIndex((idx) => (idx < rawEps.length ? idx : 0));
  };

  const tryAutoFailover = async (reason: string, forceManual = false): Promise<boolean> => {
    if (!forceManual && (!autoSwitchEnabledRef.current || isManualSwitchingRef.current)) {
      return false;
    }
    if (failoverPromiseRef.current) {
      return await failoverPromiseRef.current;
    }
    const startGen = switchGenRef.current;
    const work = (async (): Promise<boolean> => {
      if (failoverHopsRef.current >= 12) {
        setIsVideoLoading(false);
        setAutoSwitchCountdown(null);
        setAutoSwitchNotice(`已连续尝试 12 个播放源均不可用（${reason}），请手动选源或返回搜索`);
        return false;
      }
      setAutoSwitchCountdown(null);

      const curSrc = currentSourceRef.current;
      const curId = currentIdRef.current;
      const curLine = tvboxActiveLineRef.current;
      if (curSrc && curId && curLine) {
        triedLinesRef.current.add(`${curSrc}|${curId}|${curLine}`);
      }

      // 1) 同源内切换下一条未尝试的线路（同一源最多连续尝试 6 条线路，超出后跨源）
      if (lineFailoverHopsRef.current < 6) {
        const nextLine = tvboxLinesRef.current.find((l) => {
          if (!l || l === curLine) return false;
          if (triedLinesRef.current.has(`${curSrc}|${curId}|${l}`)) return false;
          const eps = tvboxEpisodesBySrcRef.current[l];
          return Array.isArray(eps) && eps.length > 0;
        });
        if (nextLine) {
          if (!forceManual && startGen !== switchGenRef.current) return false;
          lineFailoverHopsRef.current += 1;
          triedLinesRef.current.add(`${curSrc}|${curId}|${nextLine}`);
          setError(null);
          setAutoSwitchNotice(`当前线路「${curLine || '默认'}」${reason}，已自动切换至「${nextLine}」`);
          switchToTvboxLine(nextLine, false);
          return true;
        }
      }

      // 2) 跨源切换下一条可用源（若后台搜索尚在进行或未触发则先补全）
      failoverHopsRef.current += 1;
      lineFailoverHopsRef.current = 0;
      if (curSrc && curId) {
        triedSourcesRef.current.add(`${curSrc}|${curId}`);
      }
      const getCandidates = () =>
        availableSourcesRef.current.filter((s) => {
          const k = `${s.source}|${s.id}`;
          if (s.source === curSrc && s.id === curId) return false;
          return !triedSourcesRef.current.has(k);
        });

      let candidates = getCandidates();
      if (candidates.length === 0 && altSearchPromiseRef.current) {
        setAutoSwitchNotice(`当前线路${reason}，正在自动查找备用源...`);
        await altSearchPromiseRef.current.catch(() => []);
        if (!forceManual && startGen !== switchGenRef.current) return false;
        candidates = getCandidates();
      }
      if (candidates.length === 0 && !altSearchTriggeredRef.current) {
        altSearchTriggeredRef.current = true;
        setAutoSwitchNotice(`当前线路${reason}，正在跨源搜索备用源...`);
        await searchAlternativeSources(
          detailRef.current,
          searchTitle || videoTitleRef.current
        );
        if (!forceManual && startGen !== switchGenRef.current) return false;
        candidates = getCandidates();
      }
      candidates.sort((a, b) => {
        const aErr = precomputedVideoInfoRef.current.get(`${a.source}-${a.id}`)?.hasError ? 1 : 0;
        const bErr = precomputedVideoInfoRef.current.get(`${b.source}-${b.id}`)?.hasError ? 1 : 0;
        return aErr - bErr;
      });
      for (const nextSrc of candidates) {
        if (!forceManual && startGen !== switchGenRef.current) return false;
        triedSourcesRef.current.add(`${nextSrc.source}|${nextSrc.id}`);
        if (nextSrc.source?.startsWith('tvbox:') && nextSrc.episodes?.[0] === 'tvbox:lazy') {
          const expanded = await expandTvboxSource(nextSrc);
          if (!forceManual && startGen !== switchGenRef.current) return false;
          if (!expanded) continue;
        }
        if (!forceManual && startGen !== switchGenRef.current) return false;
        setError(null);
        setAutoSwitchNotice(`已${forceManual ? '手动' : '自动'}切换至「${nextSrc.source_name || nextSrc.source}」（原因：${reason}）`);
        await handleSourceChange(nextSrc.source, nextSrc.id, nextSrc.title, false);
        return true;
      }
      setIsVideoLoading(false);
      setAutoSwitchNotice(`暂无更多可切换的备用源（最后原因：${reason}）`);
      return false;
    })();

    failoverPromiseRef.current = work;
    try {
      return await work;
    } finally {
      if (failoverPromiseRef.current === work) {
        failoverPromiseRef.current = null;
      }
    }
  };

  // 更新视频地址（支持 TVBox 懒解析播放链接与代理，带 8.5s 超时与请求中止控制）
  const updateVideoUrl = (
    detailData: SearchResult | null,
    episodeIndex: number
  ) => {
    if (playFetchAbortRef.current) {
      try { playFetchAbortRef.current.abort(); } catch { /* ignore */ }
      playFetchAbortRef.current = null;
    }

    if (
      !detailData ||
      !detailData.episodes ||
      episodeIndex >= detailData.episodes.length
    ) {
      setVideoUrl('');
      setVideoPlayType('');
      return;
    }
    const newUrl = detailData?.episodes[episodeIndex] || '';
    if (!newUrl) {
      setVideoUrl('');
      setVideoPlayType('');
      return;
    }

    if (newUrl === 'tvbox:lazy') {
      if (detailData.source?.startsWith('tvbox:')) {
        setIsVideoLoading(true);
        setPlaybackAttemptId((n) => n + 1);
        expandTvboxSource(detailData).then(async (expanded) => {
          if (expanded) {
            const linesArr = Array.isArray(expanded.tvbox_lines) ? expanded.tvbox_lines : [];
            const activeLineStr = String(expanded.tvbox_active_line || '');
            const bySrcObj = expanded.tvbox_episodes_by_src || {};
            setTvboxLines(linesArr);
            tvboxLinesRef.current = linesArr;
            setTvboxActiveLine(activeLineStr);
            tvboxActiveLineRef.current = activeLineStr;
            setTvboxEpisodesBySrc(bySrcObj);
            tvboxEpisodesBySrcRef.current = bySrcObj;
            detailRef.current = expanded;
            setDetail(expanded);
          } else {
            const switched = await tryAutoFailover('详情展开失败');
            if (!switched) {
              setIsVideoLoading(false);
              setError('未能解析该播放源的剧集列表');
            }
          }
        });
      }
      return;
    }

    if (newUrl.startsWith('/api/tvbox/play')) {
      const nextKey = `${currentSourceRef.current}|${currentIdRef.current}|${tvboxActiveLineRef.current}|${episodeIndex + 1}`;
      setNextPreloadState(nextEpisodeCacheRef.current.has(nextKey) ? 'ready' : 'idle');
      const cacheKey = `${currentSourceRef.current}|${currentIdRef.current}|${tvboxActiveLineRef.current}|${episodeIndex}`;
      const preloaded = nextEpisodeCacheRef.current.get(cacheKey);
      if (preloaded && preloaded.targetUrl) {
        setIsVideoLoading(false);
        setAutoSwitchCountdown(null);
        setPlaybackAttemptId((n) => n + 1);
        setVideoPlayType(preloaded.playType);
        setVideoUrl(preloaded.targetUrl);
        return;
      }

      setIsVideoLoading(true);
      setAutoSwitchCountdown(null);
      setPlaybackAttemptId((n) => n + 1);

      const seq = ++playRequestSeqRef.current;
      const reqGen = switchGenRef.current;
      const tvboxSiteKey = currentSourceRef.current.replace(/^tvbox:/, '');
      tvboxPlayStartRef.current = tvboxSiteKey ? { site: tvboxSiteKey, at: Date.now() } : null;
      const ctrl = new AbortController();
      playFetchAbortRef.current = ctrl;
      const timer = setTimeout(() => {
        try { ctrl.abort(new Error('解析播放地址超时')); } catch { /* ignore */ }
      }, 8500);

      fetch(newUrl, { cache: 'no-store', signal: ctrl.signal })
        .then((r) => r.json())
        .then((j) => {
          clearTimeout(timer);
          if (seq !== playRequestSeqRef.current || reqGen !== switchGenRef.current) return;
          if (!j?.ok || !j.data) {
            throw new Error(j?.error?.message || 'TVBox 解析播放地址失败');
          }
          const d = j.data;
          if (d.pan_state === 'need_login' && !d.url) {
            throw new Error('该网盘线路需要先到管理后台登录对应网盘账号');
          }
          const targetUrl = String(d.proxy_url || d.url || '');
          const rawUrl = String(d.url || '');
          if (!targetUrl || targetUrl.startsWith('msearch:')) {
            throw new Error('未获取到可播放视频地址');
          }
          const isM3u8 = d.type === 'hls' || d.type === 'm3u8' || /\.m3u8?(\?|$)/i.test(rawUrl);
          const isMp4 = d.type === 'mp4' || targetUrl.includes('/proxy/remux') || /\.(mp4|mkv|flv)(\?|$)/i.test(rawUrl);
          if (d.parse === 'pan_login' || (d.parse === 1 && !isM3u8 && !isMp4 && !targetUrl.includes('/proxy'))) {
            throw new Error('该线路返回网页解析地址，无法直接播放');
          }
          setVideoPlayType(isM3u8 ? 'm3u8' : (isMp4 ? 'mp4' : ''));
          if (Array.isArray(d.qualities) && d.qualities.length > 0) {
            setPanQualities(d.qualities);
            setCurrentPanQuality(String(d.current_quality || d.qualities.find((x: any) => x.current)?.id || d.qualities[0].id || ''));
          } else {
            setPanQualities([]);
            setCurrentPanQuality('');
          }
          setVideoResolution('');
          setVideoUrl(targetUrl);
        })
        .catch(async (err) => {
          clearTimeout(timer);
          if (tvboxSiteKey) {
            fetch('/api/tvbox/lines/record', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                site: tvboxSiteKey,
                ok: false,
                ms: Math.max(1, Date.now() - (tvboxPlayStartRef.current?.at || Date.now())),
                plays: 0,
              }),
            }).catch(() => { /* ignore */ });
            tvboxPlayStartRef.current = null;
          }
          if (seq !== playRequestSeqRef.current || reqGen !== switchGenRef.current || isManualSwitchingRef.current) return;
          const msg = err?.name === 'AbortError'
            ? '解析播放地址超时'
            : (err instanceof Error ? err.message : '解析播放失败');
          const switched = await tryAutoFailover(msg);
          if (!switched) {
            setIsVideoLoading(false);
            if (!autoSwitchEnabledRef.current) {
              setAutoSwitchNotice(`当前线路加载失败（${msg}），超时自动切源已关闭，可点击「换下一源」手动切换`);
            } else if (!availableSourcesRef.current.length && tvboxLinesRef.current.length <= 1) {
              setError(msg);
            }
          }
        });
      return;
    }
    setIsVideoLoading(true);
    setAutoSwitchCountdown(null);
    setPlaybackAttemptId((n) => n + 1);
    setVideoPlayType('');
    if (newUrl !== videoUrl) {
      setVideoUrl(newUrl);
    }
  };

  const ensureVideoSource = (video: HTMLVideoElement | null, url: string) => {
    if (!video || !url) return;
    const sources = Array.from(video.getElementsByTagName('source'));
    const existed = sources.some((s) => s.src === url);
    if (!existed) {
      // 移除旧的 source，保持唯一
      sources.forEach((s) => s.remove());
      const sourceEl = document.createElement('source');
      sourceEl.src = url;
      video.appendChild(sourceEl);
    }

    // 始终允许远程播放（AirPlay / Cast）
    video.disableRemotePlayback = false;
    // 如果曾经有禁用属性，移除之
    if (video.hasAttribute('disableRemotePlayback')) {
      video.removeAttribute('disableRemotePlayback');
    }
  };

  // Wake Lock 相关函数
  const requestWakeLock = async () => {
    try {
      if ('wakeLock' in navigator) {
        wakeLockRef.current = await (navigator as any).wakeLock.request(
          'screen'
        );
        console.log('Wake Lock 已启用');
      }
    } catch (err) {
      console.warn('Wake Lock 请求失败:', err);
    }
  };

  const releaseWakeLock = async () => {
    try {
      if (wakeLockRef.current) {
        await wakeLockRef.current.release();
        wakeLockRef.current = null;
        console.log('Wake Lock 已释放');
      }
    } catch (err) {
      console.warn('Wake Lock 释放失败:', err);
    }
  };

  // 清理播放器资源的统一函数
  const cleanupPlayer = () => {
    if (artPlayerRef.current) {
      try {
        // 销毁 HLS 实例
        if (artPlayerRef.current.video && artPlayerRef.current.video.hls) {
          artPlayerRef.current.video.hls.destroy();
        }

        // 销毁 ArtPlayer 实例
        artPlayerRef.current.destroy();
        artPlayerRef.current = null;

        console.log('播放器资源已清理');
      } catch (err) {
        console.warn('清理播放器资源时出错:', err);
        artPlayerRef.current = null;
      }
    }
  };

  // 去广告相关函数
  function filterAdsFromM3U8(m3u8Content: string): string {
    if (!m3u8Content) return '';

    // 按行分割M3U8内容
    const lines = m3u8Content.split('\n');
    const filteredLines = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // 只过滤#EXT-X-DISCONTINUITY标识
      if (!line.includes('#EXT-X-DISCONTINUITY')) {
        filteredLines.push(line);
      }
    }

    return filteredLines.join('\n');
  }

  // 跳过片头片尾配置相关函数
  const handleSkipConfigChange = async (newConfig: {
    enable: boolean;
    intro_time: number;
    outro_time: number;
  }) => {
    if (!currentSourceRef.current || !currentIdRef.current) return;

    try {
      setSkipConfig(newConfig);
      if (!newConfig.enable && !newConfig.intro_time && !newConfig.outro_time) {
        await deleteSkipConfig(currentSourceRef.current, currentIdRef.current);
        artPlayerRef.current.setting.update({
          name: '跳过片头片尾',
          html: '跳过片头片尾',
          switch: skipConfigRef.current.enable,
          onSwitch: function (item: any) {
            const newConfig = {
              ...skipConfigRef.current,
              enable: !item.switch,
            };
            handleSkipConfigChange(newConfig);
            return !item.switch;
          },
        });
        artPlayerRef.current.setting.update({
          name: '设置片头',
          html: '设置片头',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
          tooltip:
            skipConfigRef.current.intro_time === 0
              ? '设置片头时间'
              : `${formatTime(skipConfigRef.current.intro_time)}`,
          onClick: function () {
            const currentTime = artPlayerRef.current?.currentTime || 0;
            if (currentTime > 0) {
              const newConfig = {
                ...skipConfigRef.current,
                intro_time: currentTime,
              };
              handleSkipConfigChange(newConfig);
              return `${formatTime(currentTime)}`;
            }
          },
        });
        artPlayerRef.current.setting.update({
          name: '设置片尾',
          html: '设置片尾',
          icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
          tooltip:
            skipConfigRef.current.outro_time >= 0
              ? '设置片尾时间'
              : `-${formatTime(-skipConfigRef.current.outro_time)}`,
          onClick: function () {
            const outroTime =
              -(
                artPlayerRef.current?.duration -
                artPlayerRef.current?.currentTime
              ) || 0;
            if (outroTime < 0) {
              const newConfig = {
                ...skipConfigRef.current,
                outro_time: outroTime,
              };
              handleSkipConfigChange(newConfig);
              return `-${formatTime(-outroTime)}`;
            }
          },
        });
      } else {
        await saveSkipConfig(
          currentSourceRef.current,
          currentIdRef.current,
          newConfig
        );
      }
      console.log('跳过片头片尾配置已保存:', newConfig);
    } catch (err) {
      console.error('保存跳过片头片尾配置失败:', err);
    }
  };

  const formatTime = (seconds: number): string => {
    if (seconds === 0) return '00:00';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = Math.round(seconds % 60);

    if (hours === 0) {
      // 不到一小时，格式为 00:00
      return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
        .toString()
        .padStart(2, '0')}`;
    } else {
      // 超过一小时，格式为 00:00:00
      return `${hours.toString().padStart(2, '0')}:${minutes
        .toString()
        .padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
    }
  };

  class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config: any) {
      super(config);
      const load = this.load.bind(this);
      this.load = function (context: any, config: any, callbacks: any) {
        // 拦截manifest和level请求
        if (
          (context as any).type === 'manifest' ||
          (context as any).type === 'level'
        ) {
          const onSuccess = callbacks.onSuccess;
          callbacks.onSuccess = function (
            response: any,
            stats: any,
            context: any
          ) {
            // 如果是m3u8文件，处理内容以移除广告分段
            if (response.data && typeof response.data === 'string') {
              // 过滤掉广告段 - 实现更精确的广告过滤逻辑
              response.data = filterAdsFromM3U8(response.data);
            }
            return onSuccess(response, stats, context, null);
          };
        }
        // 执行原始load方法
        load(context, config, callbacks);
      };
    }
  }

  // 当集数索引变化时自动更新视频地址
  useEffect(() => {
    updateVideoUrl(detail, currentEpisodeIndex);
  }, [detail, currentEpisodeIndex]);

  // 播放超时自动切换看门狗：开启开关后，若超过设定秒数仍未出画或缓冲长期停滞，自动尝试下一线路/源
  useEffect(() => {
    if (loading || !autoSwitchEnabled || error || playbackAttemptId === 0) {
      setAutoSwitchCountdown(null);
      return;
    }

    const timeoutSec = autoSwitchTimeoutSec;
    let startedAt = Date.now();
    let lastProgressAt = Date.now();
    let lastTime = -1;
    let triggered = false;

    const timer = setInterval(() => {
      if (triggered || !autoSwitchEnabledRef.current || errorRef.current) {
        clearInterval(timer);
        return;
      }
      if (isManualSwitchingRef.current) {
        startedAt = Date.now();
        lastProgressAt = Date.now();
        return;
      }
      if (document.visibilityState === 'hidden') {
        lastProgressAt = Date.now();
        return;
      }

      const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
      const hasFrame = Boolean(
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        (video.currentTime > 0.15 || video.readyState >= 3)
      );

      if (hasFrame && video) {
        setIsVideoLoading(false);
        failoverHopsRef.current = 0;
        lineFailoverHopsRef.current = 0;
        if (video.paused || video.ended) {
          lastProgressAt = Date.now();
          setAutoSwitchCountdown(null);
          return;
        }
        if (Math.abs(video.currentTime - lastTime) > 0.05) {
          lastTime = video.currentTime;
          lastProgressAt = Date.now();
          setAutoSwitchCountdown(null);
          return;
        }
        // 已出画但缓冲卡死：统计卡顿秒数
        const stalledSec = Math.floor((Date.now() - lastProgressAt) / 1000);
        const remain = Math.max(0, timeoutSec - stalledSec);
        if (stalledSec >= 3 && remain > 0) {
          setAutoSwitchCountdown(remain);
        }
        if (stalledSec >= timeoutSec) {
          triggered = true;
          clearInterval(timer);
          setAutoSwitchCountdown(null);
          tryAutoFailover(`缓冲卡顿超过 ${timeoutSec}s`);
        }
        return;
      }

      // 尚未出画阶段（包含 /api/tvbox/play 解析、HLS 拉流与首帧解码）
      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      const remain = Math.max(0, timeoutSec - elapsedSec);
      if (elapsedSec >= 2 && remain > 0) {
        setAutoSwitchCountdown(remain);
      }
      if (elapsedSec >= timeoutSec) {
        triggered = true;
        clearInterval(timer);
        setAutoSwitchCountdown(null);
        tryAutoFailover(`超时 ${timeoutSec}s 未出画`);
      }
    }, 1000);

    return () => {
      clearInterval(timer);
    };
  }, [
    loading,
    autoSwitchEnabled,
    autoSwitchTimeoutSec,
    playbackAttemptId,
    error,
  ]);

  // 进入页面时直接获取全部源信息
  useEffect(() => {
    const fetchSourceDetail = async (
      source: string,
      id: string
    ): Promise<SearchResult[]> => {
      try {
        const detailResponse = await fetch(
          `/api/detail?source=${source}&id=${id}`
        );
        if (!detailResponse.ok) {
          throw new Error('获取视频详情失败');
        }
        const detailData = (await detailResponse.json()) as SearchResult;
        setAvailableSources([detailData]);
        return [detailData];
      } catch (err) {
        console.error('获取视频详情失败:', err);
        return [];
      } finally {
        setSourceSearchLoading(false);
      }
    };
    const fetchSourcesData = async (query: string): Promise<SearchResult[]> => {
      // 根据搜索词获取全部源信息，若原标题命中不足则自动按降级词重试（如「第二季 Part 2」→核心片名/「第2季」）
      try {
        const targetTitle = videoTitleRef.current || query;
        const queries = buildSearchFallbackQueries(query).slice(0, 3);
        const aggregated: SearchResult[] = [];
        let deduped: SearchResult[] = [];

        for (const q of queries) {
          const response = await fetch(
            `/api/search?q=${encodeURIComponent(q)}`,
            { cache: 'no-store' }
          );
          if (!response.ok) {
            if (aggregated.length === 0) throw new Error('搜索失败');
            break;
          }
          const data = await response.json();
          const rawList: SearchResult[] = Array.isArray(data?.results)
            ? data.results
            : [];
          aggregated.push(...rawList);
          deduped = rankAndFilterSources(
            aggregated,
            targetTitle,
            videoYearRef.current,
            searchType
          );
          if (deduped.length >= 3) break;
        }

        availableSourcesRef.current = deduped;
        setAvailableSources(deduped);
        return deduped;
      } catch (err) {
        setSourceSearchError(err instanceof Error ? err.message : '搜索失败');
        availableSourcesRef.current = [];
        setAvailableSources([]);
        return [];
      } finally {
        setSourceSearchLoading(false);
      }
    };

    const initAll = async () => {
      if (!currentSource && !currentId && !videoTitle && !searchTitle) {
        setError('缺少必要参数');
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadingStage(currentSource && currentId ? 'fetching' : 'searching');
      setLoadingMessage(
        currentSource && currentId
          ? '🎬 正在获取视频详情...'
          : '🔍 正在搜索播放源...'
      );

      if (currentSource && currentId && currentSource.startsWith('tvbox:')) {
        let sourcesInfo = await fetchSourceDetail(currentSource, currentId);
        if (sourcesInfo.length === 0) {
          const fallbackQuery = (searchTitle || videoTitleRef.current || '').trim();
          if (fallbackQuery) {
            setLoadingStage('searching');
            setLoadingMessage('🔍 原站点详情加载失败，正在跨源查找可用播放源...');
            altSearchTriggeredRef.current = true;
            const altList = await searchAlternativeSources(null, fallbackQuery);
            let picked: any = null;
            for (const cand of altList) {
              if (cand.source?.startsWith('tvbox:') && cand.episodes?.[0] === 'tvbox:lazy') {
                picked = await expandTvboxSource(cand);
                if (picked) break;
              } else if (Array.isArray(cand.episodes) && cand.episodes.length > 0) {
                picked = cand;
                break;
              }
            }
            if (picked) {
              setAutoSwitchNotice(`原站点详情加载失败，已自动切换至「${picked.source_name || picked.source}」`);
              sourcesInfo = [picked];
            }
          }
        }
        if (sourcesInfo.length === 0) {
          setError('未找到匹配结果');
          setLoading(false);
          return;
        }
        const detailData = sourcesInfo[0] as any;
        setNeedPrefer(false);
        setCurrentSource(detailData.source);
        currentSourceRef.current = detailData.source;
        setCurrentId(detailData.id);
        currentIdRef.current = detailData.id;
        setVideoYear(detailData.year || '');
        setVideoTitle(detailData.title || videoTitleRef.current);
        setVideoCover(detailData.poster || '');
        setVideoDoubanId(detailData.douban_id || 0);
        const linesArr = Array.isArray(detailData.tvbox_lines) ? detailData.tvbox_lines : [];
        const activeLineStr = String(detailData.tvbox_active_line || '');
        const bySrcObj = detailData.tvbox_episodes_by_src || {};
        setTvboxLines(linesArr);
        tvboxLinesRef.current = linesArr;
        setTvboxActiveLine(activeLineStr);
        tvboxActiveLineRef.current = activeLineStr;
        setTvboxEpisodesBySrc(bySrcObj);
        tvboxEpisodesBySrcRef.current = bySrcObj;
        setDetail(detailData);
        detailRef.current = detailData;
        if (availableSourcesRef.current.length === 0) {
          availableSourcesRef.current = [detailData];
          setAvailableSources([detailData]);
        }
        if (currentEpisodeIndex >= detailData.episodes.length) {
          setCurrentEpisodeIndex(0);
        }
        setLoadingStage('ready');
        setLoadingMessage('✨ 准备就绪，即将开始播放...');
        setLoading(false);

        // 后台补充搜索同片其他播放源，便于"换源 / 自动测速 / 自动换线"工作
        const altQuery = (searchTitle || detailData.title || videoTitleRef.current || '').trim();
        if (altQuery && !altSearchTriggeredRef.current) {
          altSearchTriggeredRef.current = true;
          altSearchPromiseRef.current = searchAlternativeSources(detailData, altQuery);
        }
        return;
      }

      let sourcesInfo = await fetchSourcesData(searchTitle || videoTitle);
      if (
        currentSource &&
        currentId &&
        !sourcesInfo.some(
          (source) => source.source === currentSource && source.id === currentId
        )
      ) {
        sourcesInfo = await fetchSourceDetail(currentSource, currentId);
      }
      if (sourcesInfo.length === 0) {
        setError('未找到匹配结果');
        setLoading(false);
        return;
      }

      let detailData: any = sourcesInfo[0];
      // 指定源和id且无需优选
      if (currentSource && currentId && !needPreferRef.current) {
        const target = sourcesInfo.find(
          (source) => source.source === currentSource && source.id === currentId
        );
        if (target) {
          detailData = target;
        } else {
          setError('未找到匹配结果');
          setLoading(false);
          return;
        }
      }

      // 未指定源和 id 或需要优选，且开启优选开关
      if (
        (!currentSource || !currentId || needPreferRef.current) &&
        optimizationEnabled
      ) {
        setLoadingStage('preferring');
        setLoadingMessage('⚡ 正在优选最佳播放源...');

        detailData = await preferBestSource(sourcesInfo);
      }

      // 展开 TVBox 懒加载条目（确保绝不会把 "tvbox:lazy" 传给播放器）
      if (detailData.source?.startsWith('tvbox:') && detailData.episodes?.[0] === 'tvbox:lazy') {
        setLoadingStage('fetching');
        setLoadingMessage('🎬 正在解析剧集与线路...');
        let expanded = await expandTvboxSource(detailData);
        if (!expanded) {
          for (const alt of sourcesInfo) {
            if (alt.source === detailData.source && alt.id === detailData.id) continue;
            if (alt.source?.startsWith('tvbox:')) {
              expanded = await expandTvboxSource(alt);
              if (expanded) break;
            } else if (Array.isArray(alt.episodes) && alt.episodes.length > 0) {
              expanded = alt;
              break;
            }
          }
        }
        if (!expanded) {
          setError('所选播放源暂无法获取可播放剧集，请返回搜索换源');
          setLoading(false);
          return;
        }
        detailData = expanded;
      }

      if (detailData.source?.startsWith('tvbox:')) {
        const linesArr = Array.isArray(detailData.tvbox_lines) ? detailData.tvbox_lines : [];
        const activeLineStr = String(detailData.tvbox_active_line || '');
        const bySrcObj = detailData.tvbox_episodes_by_src || {};
        setTvboxLines(linesArr);
        tvboxLinesRef.current = linesArr;
        setTvboxActiveLine(activeLineStr);
        tvboxActiveLineRef.current = activeLineStr;
        setTvboxEpisodesBySrc(bySrcObj);
        tvboxEpisodesBySrcRef.current = bySrcObj;
      } else {
        setTvboxLines([]);
        tvboxLinesRef.current = [];
        setTvboxActiveLine('');
        tvboxActiveLineRef.current = '';
        setTvboxEpisodesBySrc({});
        tvboxEpisodesBySrcRef.current = {};
      }

      setNeedPrefer(false);
      setCurrentSource(detailData.source);
      currentSourceRef.current = detailData.source;
      setCurrentId(detailData.id);
      currentIdRef.current = detailData.id;
      setVideoYear(detailData.year || '');
      setVideoTitle(detailData.title || videoTitleRef.current);
      setVideoCover(detailData.poster || '');
      setVideoDoubanId(detailData.douban_id || 0);
      setDetail(detailData);
      detailRef.current = detailData;
      if (currentEpisodeIndex >= detailData.episodes.length) {
        setCurrentEpisodeIndex(0);
      }

      // 规范URL参数
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', detailData.source);
      newUrl.searchParams.set('id', detailData.id);
      if (detailData.year) newUrl.searchParams.set('year', detailData.year);
      newUrl.searchParams.set('title', detailData.title);
      newUrl.searchParams.delete('prefer');
      window.history.replaceState({}, '', newUrl.toString());

      setLoadingStage('ready');
      setLoadingMessage('✨ 准备就绪，即将开始播放...');
      setLoading(false);

      if (availableSourcesRef.current.length <= 2) {
        const altQuery = (searchTitle || detailData.title || videoTitleRef.current || '').trim();
        if (altQuery && !altSearchTriggeredRef.current) {
          altSearchTriggeredRef.current = true;
          altSearchPromiseRef.current = searchAlternativeSources(detailData, altQuery);
        }
      }
    };

    initAll();
  }, []);

  // 播放记录处理
  useEffect(() => {
    // 仅在初次挂载时检查播放记录
    const initFromHistory = async () => {
      if (!currentSource || !currentId) return;

      try {
        const allRecords = await getAllPlayRecords();
        const key = generateStorageKey(currentSource, currentId);
        const record = allRecords[key];

        if (record) {
          const targetIndex = record.index - 1;
          const targetTime = record.play_time;

          // 更新当前选集索引
          if (targetIndex !== currentEpisodeIndex) {
            setCurrentEpisodeIndex(targetIndex);
          }

          // 保存待恢复的播放进度，待播放器就绪后跳转
          resumeTimeRef.current = targetTime;
          setMigratePrompt(null);
        } else {
          const curTitleNorm = normVideoTitle(
            cleanVideoTitle(detailRef.current?.title || videoTitleRef.current || searchTitle || '')
          );
          if (curTitleNorm) {
            let bestRecKey = '';
            let bestRec: any = null;
            for (const [recKey, rec] of Object.entries(allRecords)) {
              if (!rec || recKey === key) continue;
              const rNorm = normVideoTitle(cleanVideoTitle(rec.title || rec.search_title || ''));
              if (!rNorm || rNorm !== curTitleNorm) continue;
              if (!bestRec || (rec.save_time || 0) > (bestRec.save_time || 0)) {
                bestRec = rec;
                bestRecKey = recKey;
              }
            }
            const maxEps = detailRef.current?.episodes?.length || 999;
            if (bestRec && bestRec.index >= 1 && bestRec.index <= maxEps) {
              setMigratePrompt({
                key: bestRecKey,
                sourceName: bestRec.source_name || bestRecKey.split('+')[0] || '其他源',
                index: bestRec.index,
                playTime: bestRec.play_time || 0,
              });
            }
          }
        }
      } catch (err) {
        console.error('读取播放记录失败:', err);
      }
    };

    initFromHistory();
  }, []);

  // 跳过片头片尾配置处理
  useEffect(() => {
    // 仅在初次挂载时检查跳过片头片尾配置
    const initSkipConfig = async () => {
      if (!currentSource || !currentId) return;

      try {
        const config = await getSkipConfig(currentSource, currentId);
        if (config) {
          setSkipConfig(config);
        }
      } catch (err) {
        console.error('读取跳过片头片尾配置失败:', err);
      }
    };

    initSkipConfig();
  }, []);

  // 处理换源
  const handleSourceChange = async (
    newSource: string,
    newId: string,
    newTitle: string,
    isManual = true
  ) => {
    const myGen = isManual ? ++switchGenRef.current : switchGenRef.current;
    if (isManual) {
      isManualSwitchingRef.current = true;
      playRequestSeqRef.current += 1;
      if (playFetchAbortRef.current) {
        try { playFetchAbortRef.current.abort(); } catch { /* ignore */ }
        playFetchAbortRef.current = null;
      }
      failoverHopsRef.current = 0;
      lineFailoverHopsRef.current = 0;
      triedLinesRef.current.clear();
      triedSourcesRef.current.delete(`${newSource}|${newId}`);
      setError(null);
      setAutoSwitchCountdown(null);
      setAutoSwitchNotice('');
    }
    try {
      // 显示换源加载状态
      setVideoLoadingStage('sourceChanging');
      setIsVideoLoading(true);

      // 记录当前播放进度（仅在同一集数切换时恢复）
      const currentPlayTime = artPlayerRef.current?.currentTime || 0;
      console.log('换源前当前播放时间:', currentPlayTime);

      // 清除前一个历史记录
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deletePlayRecord(
            currentSourceRef.current,
            currentIdRef.current
          );
          console.log('已清除前一个播放记录');
        } catch (err) {
          console.error('清除播放记录失败:', err);
        }
      }
      if (myGen !== switchGenRef.current) return;

      // 清除并设置下一个跳过片头片尾配置
      if (currentSourceRef.current && currentIdRef.current) {
        try {
          await deleteSkipConfig(
            currentSourceRef.current,
            currentIdRef.current
          );
          await saveSkipConfig(newSource, newId, skipConfigRef.current);
        } catch (err) {
          console.error('清除跳过片头片尾配置失败:', err);
        }
      }
      if (myGen !== switchGenRef.current) return;

      let newDetail: any = availableSourcesRef.current.find(
        (source) => source.source === newSource && source.id === newId
      );
      if (newSource.startsWith('tvbox:') && (!newDetail || newDetail.episodes?.[0] === 'tvbox:lazy')) {
        try {
          const dRes = await fetch(`/api/detail?source=${encodeURIComponent(newSource)}&id=${encodeURIComponent(newId)}`, { cache: 'no-store' });
          if (myGen !== switchGenRef.current) return;
          if (dRes.ok) {
            const loaded = await dRes.json();
            newDetail = loaded;
            setAvailableSources((prev) =>
              prev.map((s) => (s.source === newSource && s.id === newId ? loaded : s))
            );
          }
        } catch {
          /* ignore */
        }
      }
      if (myGen !== switchGenRef.current) return;
      if (!newDetail) {
        setIsVideoLoading(false);
        setError('未找到匹配结果');
        return;
      }

      if (newSource.startsWith('tvbox:')) {
        const linesArr = Array.isArray(newDetail.tvbox_lines) ? newDetail.tvbox_lines : [];
        const activeLineStr = String(newDetail.tvbox_active_line || '');
        const bySrcObj = newDetail.tvbox_episodes_by_src || {};
        setTvboxLines(linesArr);
        tvboxLinesRef.current = linesArr;
        setTvboxActiveLine(activeLineStr);
        tvboxActiveLineRef.current = activeLineStr;
        setTvboxEpisodesBySrc(bySrcObj);
        tvboxEpisodesBySrcRef.current = bySrcObj;
      } else {
        setTvboxLines([]);
        tvboxLinesRef.current = [];
        setTvboxActiveLine('');
        tvboxActiveLineRef.current = '';
        setTvboxEpisodesBySrc({});
        tvboxEpisodesBySrcRef.current = {};
      }

      // 尝试跳转到当前正在播放的集数
      let targetIndex = currentEpisodeIndex;

      // 如果当前集数超出新源的范围，则跳转到第一集
      if (!newDetail.episodes || targetIndex >= newDetail.episodes.length) {
        targetIndex = 0;
      }

      // 如果仍然是同一集数且播放进度有效，则在播放器就绪后恢复到原始进度
      if (targetIndex !== currentEpisodeIndex) {
        resumeTimeRef.current = 0;
      } else if (
        (!resumeTimeRef.current || resumeTimeRef.current === 0) &&
        currentPlayTime > 1
      ) {
        resumeTimeRef.current = currentPlayTime;
      }

      // 更新URL参数（不刷新页面）
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', newSource);
      newUrl.searchParams.set('id', newId);
      newUrl.searchParams.set('year', newDetail.year);
      window.history.replaceState({}, '', newUrl.toString());

      setVideoTitle(newDetail.title || newTitle);
      setVideoYear(newDetail.year);
      setVideoCover(newDetail.poster);
      setVideoDoubanId(newDetail.douban_id || 0);
      setCurrentSource(newSource);
      currentSourceRef.current = newSource;
      setCurrentId(newId);
      currentIdRef.current = newId;
      setDetail(newDetail);
      detailRef.current = newDetail;
      setCurrentEpisodeIndex(targetIndex);
      currentEpisodeIndexRef.current = targetIndex;
      setPlaybackAttemptId((n) => n + 1);
    } catch (err) {
      if (myGen !== switchGenRef.current) return;
      // 隐藏换源加载状态
      setIsVideoLoading(false);
      setError(err instanceof Error ? err.message : '换源失败');
    } finally {
      if (myGen === switchGenRef.current) {
        isManualSwitchingRef.current = false;
      }
    }
  };

  useEffect(() => {
    document.addEventListener('keydown', handleKeyboardShortcuts);
    return () => {
      document.removeEventListener('keydown', handleKeyboardShortcuts);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 集数切换
  // ---------------------------------------------------------------------------
  // 处理集数切换
  const handleEpisodeChange = (episodeNumber: number) => {
    if (episodeNumber >= 0 && episodeNumber < totalEpisodes) {
      // 在更换集数前保存当前播放进度
      if (artPlayerRef.current && artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      setCurrentEpisodeIndex(episodeNumber);
    }
  };

  const handlePreviousEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx > 0) {
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      setCurrentEpisodeIndex(idx - 1);
    }
  };

  const handleNextEpisode = () => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (d && d.episodes && idx < d.episodes.length - 1) {
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        saveCurrentPlayProgress();
      }
      setCurrentEpisodeIndex(idx + 1);
    }
  };

  // ---------------------------------------------------------------------------
  // 键盘快捷键
  // ---------------------------------------------------------------------------
  // 处理全局快捷键
  const handleKeyboardShortcuts = (e: KeyboardEvent) => {
    // 忽略输入框中的按键事件
    if (
      (e.target as HTMLElement).tagName === 'INPUT' ||
      (e.target as HTMLElement).tagName === 'TEXTAREA'
    )
      return;

    // Alt + 左箭头 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
      if (detailRef.current && currentEpisodeIndexRef.current > 0) {
        handlePreviousEpisode();
        e.preventDefault();
      }
    }

    // Alt + 右箭头 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
      const d = detailRef.current;
      const idx = currentEpisodeIndexRef.current;
      if (d && idx < d.episodes.length - 1) {
        handleNextEpisode();
        e.preventDefault();
      }
    }

    // 左箭头 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
      if (artPlayerRef.current && artPlayerRef.current.currentTime > 5) {
        artPlayerRef.current.currentTime -= 10;
        e.preventDefault();
      }
    }

    // 右箭头 = 快进
    if (!e.altKey && e.key === 'ArrowRight') {
      if (
        artPlayerRef.current &&
        artPlayerRef.current.currentTime < artPlayerRef.current.duration - 5
      ) {
        artPlayerRef.current.currentTime += 10;
        e.preventDefault();
      }
    }

    // 上箭头 = 音量+
    if (e.key === 'ArrowUp') {
      if (artPlayerRef.current && artPlayerRef.current.volume < 1) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume + 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 下箭头 = 音量-
    if (e.key === 'ArrowDown') {
      if (artPlayerRef.current && artPlayerRef.current.volume > 0) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume - 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 空格 = 播放/暂停
    if (e.key === ' ') {
      if (artPlayerRef.current) {
        artPlayerRef.current.toggle();
        e.preventDefault();
      }
    }

    // f 键 = 切换全屏
    if (e.key === 'f' || e.key === 'F') {
      if (artPlayerRef.current) {
        artPlayerRef.current.fullscreen = !artPlayerRef.current.fullscreen;
        e.preventDefault();
      }
    }
  };

  // ---------------------------------------------------------------------------
  // 播放记录相关
  // ---------------------------------------------------------------------------
  // 保存播放进度
  const saveCurrentPlayProgress = async () => {
    if (
      !artPlayerRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current ||
      !videoTitleRef.current ||
      !detailRef.current?.source_name
    ) {
      return;
    }

    const player = artPlayerRef.current;
    const currentTime = player.currentTime || 0;
    const duration = player.duration || 0;

    // 如果播放时间太短（少于5秒）或者视频时长无效，不保存
    if (currentTime < 1 || !duration) {
      return;
    }

    try {
      await savePlayRecord(currentSourceRef.current, currentIdRef.current, {
        title: videoTitleRef.current,
        source_name: detailRef.current?.source_name || '',
        year: detailRef.current?.year,
        cover: detailRef.current?.poster || '',
        index: currentEpisodeIndexRef.current + 1, // 转换为1基索引
        total_episodes: detailRef.current?.episodes.length || 1,
        play_time: Math.floor(currentTime),
        total_time: Math.floor(duration),
        save_time: Date.now(),
        search_title: searchTitle,
      });

      lastSaveTimeRef.current = Date.now();
      console.log('播放进度已保存:', {
        title: videoTitleRef.current,
        episode: currentEpisodeIndexRef.current + 1,
        year: detailRef.current?.year,
        progress: `${Math.floor(currentTime)}/${Math.floor(duration)}`,
      });
    } catch (err) {
      console.error('保存播放进度失败:', err);
    }
  };

  useEffect(() => {
    // 页面即将卸载时保存播放进度和清理资源
    const handleBeforeUnload = () => {
      saveCurrentPlayProgress();
      releaseWakeLock();
      cleanupPlayer();
    };

    // 页面可见性变化时保存播放进度和释放 Wake Lock
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveCurrentPlayProgress();
        releaseWakeLock();
      } else if (document.visibilityState === 'visible') {
        // 页面重新可见时，如果正在播放则重新请求 Wake Lock
        if (artPlayerRef.current && !artPlayerRef.current.paused) {
          requestWakeLock();
        }
      }
    };

    // 添加事件监听器
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      // 清理事件监听器
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentEpisodeIndex, detail, artPlayerRef.current]);

  // 清理定时器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 收藏相关
  // ---------------------------------------------------------------------------
  // 每当 source 或 id 变化时检查收藏状态
  useEffect(() => {
    if (!currentSource || !currentId) return;
    (async () => {
      try {
        const fav = await isFavorited(currentSource, currentId);
        setFavorited(fav);
      } catch (err) {
        console.error('检查收藏状态失败:', err);
      }
    })();
  }, [currentSource, currentId]);

  // 监听收藏数据更新事件
  useEffect(() => {
    if (!currentSource || !currentId) return;

    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, any>) => {
        const key = generateStorageKey(currentSource, currentId);
        const isFav = !!favorites[key];
        setFavorited(isFav);
      }
    );

    return unsubscribe;
  }, [currentSource, currentId]);

  // 切换收藏
  const handleToggleFavorite = async () => {
    if (
      !videoTitleRef.current ||
      !detailRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current
    )
      return;

    try {
      if (favorited) {
        // 如果已收藏，删除收藏
        await deleteFavorite(currentSourceRef.current, currentIdRef.current);
        setFavorited(false);
      } else {
        // 如果未收藏，添加收藏
        await saveFavorite(currentSourceRef.current, currentIdRef.current, {
          title: videoTitleRef.current,
          source_name: detailRef.current?.source_name || '',
          year: detailRef.current?.year,
          cover: detailRef.current?.poster || '',
          total_episodes: detailRef.current?.episodes.length || 1,
          save_time: Date.now(),
          search_title: searchTitle,
        });
        setFavorited(true);
      }
    } catch (err) {
      console.error('切换收藏失败:', err);
    }
  };

  useEffect(() => {
    if (
      !Artplayer ||
      !Hls ||
      !videoUrl ||
      loading ||
      currentEpisodeIndex === null ||
      !artRef.current
    ) {
      return;
    }

    // 确保选集索引有效
    if (
      !detail ||
      !detail.episodes ||
      currentEpisodeIndex >= detail.episodes.length ||
      currentEpisodeIndex < 0
    ) {
      setError(`选集索引无效，当前共 ${totalEpisodes} 集`);
      return;
    }

    if (!videoUrl) {
      setError('视频地址无效');
      return;
    }
    console.log(videoUrl);

    // 检测是否为WebKit浏览器
    const isWebkit =
      typeof window !== 'undefined' &&
      typeof (window as any).webkitConvertPointFromNodeToPage === 'function';

    // 非WebKit浏览器且播放器已存在，使用switch方法切换
    if (!isWebkit && artPlayerRef.current) {
      if (videoPlayType) {
        artPlayerRef.current.type = videoPlayType;
      }
      artPlayerRef.current.switch = videoUrl;
      artPlayerRef.current.title = `${videoTitle} - 第${currentEpisodeIndex + 1
        }集`;
      artPlayerRef.current.poster = videoCover;
      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
      return;
    }

    // WebKit浏览器或首次创建：销毁之前的播放器实例并创建新的
    if (artPlayerRef.current) {
      cleanupPlayer();
    }

    try {
      // 创建新的播放器实例
      Artplayer.PLAYBACK_RATE = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
      Artplayer.USE_RAF = false;
      Artplayer.FULLSCREEN_WEB_IN_BODY = true;

      artPlayerRef.current = new Artplayer({
        container: artRef.current,
        url: videoUrl,
        ...(videoPlayType ? { type: videoPlayType } : {}),
        poster: videoCover,
        volume: 0.7,
        isLive: false,
        muted: false,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: false,
        screenshot: false,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: false,
        mutex: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        theme: '#22c55e',
        lang: 'zh-cn',
        hotkey: false,
        fastForward: true,
        autoOrientation: true,
        lock: true,
        moreVideoAttr: {
          crossOrigin: 'anonymous',
        },
        // HLS 支持配置
        customType: {
          m3u8: function (video: HTMLVideoElement, url: string) {
            if (!Hls) {
              console.error('HLS.js 未加载');
              return;
            }

            if (video.hls) {
              video.hls.destroy();
            }
            const hls = new Hls({
              debug: false, // 关闭日志
              enableWorker: true, // WebWorker 解码，降低主线程压力
              lowLatencyMode: false, // 点播无需低延迟，关闭后缓冲更充足，弱网下不易卡顿

              /* 缓冲/内存相关 */
              maxBufferLength: 60, // 前向缓冲最大 60s，出网带宽小的源可提前缓冲，减少卡顿
              maxMaxBufferLength: 120, // 网络较差时允许缓冲区扩大到 120s
              backBufferLength: 30, // 仅保留 30s 已播放内容，避免内存占用
              maxBufferSize: 100 * 1000 * 1000, // 约 100MB，超出后触发清理

              /* 自定义loader */
              loader: blockAdEnabledRef.current
                ? CustomHlsJsLoader
                : Hls.DefaultConfig.loader,
            });

            hls.loadSource(url);
            hls.attachMedia(video);
            video.hls = hls;

            ensureVideoSource(video, url);

            let hlsNetRetries = 0;
            hls.on(Hls.Events.ERROR, function (event: any, data: any) {
              console.error('HLS Error:', event, data);
              if (data.fatal) {
                switch (data.type) {
                  case Hls.ErrorTypes.NETWORK_ERROR:
                    if (hlsNetRetries < 1) {
                      hlsNetRetries += 1;
                      console.log('网络错误，尝试恢复...');
                      hls.startLoad();
                    } else {
                      hls.destroy();
                      if (!isManualSwitchingRef.current) {
                        tryAutoFailover('HLS 网络加载失败').then((switched) => {
                          if (!switched && !autoSwitchEnabledRef.current) {
                            setIsVideoLoading(false);
                            setAutoSwitchNotice('HLS 网络加载失败，超时自动切源已关闭，可点击「换下一源」');
                          }
                        });
                      }
                    }
                    break;
                  case Hls.ErrorTypes.MEDIA_ERROR:
                    if (hlsNetRetries < 1) {
                      hlsNetRetries += 1;
                      console.log('媒体错误，尝试恢复...');
                      hls.recoverMediaError();
                    } else {
                      hls.destroy();
                      if (!isManualSwitchingRef.current) {
                        tryAutoFailover('媒体解码失败').then((switched) => {
                          if (!switched && !autoSwitchEnabledRef.current) {
                            setIsVideoLoading(false);
                            setAutoSwitchNotice('媒体解码失败，超时自动切源已关闭，可点击「换下一源」');
                          }
                        });
                      }
                    }
                    break;
                  default:
                    console.log('无法恢复的错误');
                    hls.destroy();
                    if (!isManualSwitchingRef.current) {
                      tryAutoFailover('播放器流异常').then((switched) => {
                        if (!switched && !autoSwitchEnabledRef.current) {
                          setIsVideoLoading(false);
                          setAutoSwitchNotice('播放器流异常，超时自动切源已关闭，可点击「换下一源」');
                        }
                      });
                    }
                    break;
                }
              }
            });
          },
        },
        icons: {
          loading:
            '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MCIgaGVpZ2h0PSI1MCIgdmlld0JveD0iMCAwIDUwIDUwIj48cGF0aCBkPSJNMjUuMjUxIDYuNDYxYy0xMC4zMTggMC0xOC42ODMgOC4zNjUtMTguNjgzIDE4LjY4M2g0LjA2OGMwLTguMDcgNi41NDUtMTQuNjE1IDE0LjYxNS0xNC42MTVWNi40NjF6IiBmaWxsPSIjMDA5Njg4Ij48YW5pbWF0ZVRyYW5zZm9ybSBhdHRyaWJ1dGVOYW1lPSJ0cmFuc2Zvcm0iIGF0dHJpYnV0ZVR5cGU9IlhNTCIgZHVyPSIxcyIgZnJvbT0iMCAyNSAyNSIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiIHRvPSIzNjAgMjUgMjUiIHR5cGU9InJvdGF0ZSIvPjwvcGF0aD48L3N2Zz4=">',
        },
        settings: [
          {
            name: '超时自动切源',
            html: '超时自动切源',
            switch: autoSwitchEnabledRef.current,
            onSwitch: function (item) {
              const next = !item.switch;
              handleToggleAutoSwitch(next);
              return next;
            },
          },
          {
            html: '去广告',
            icon: '<text x="50%" y="50%" font-size="20" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff">AD</text>',
            tooltip: blockAdEnabled ? '已开启' : '已关闭',
            onClick() {
              const newVal = !blockAdEnabled;
              try {
                localStorage.setItem('enable_blockad', String(newVal));
                if (artPlayerRef.current) {
                  resumeTimeRef.current = artPlayerRef.current.currentTime;
                  if (
                    artPlayerRef.current.video &&
                    artPlayerRef.current.video.hls
                  ) {
                    artPlayerRef.current.video.hls.destroy();
                  }
                  artPlayerRef.current.destroy();
                  artPlayerRef.current = null;
                }
                setBlockAdEnabled(newVal);
              } catch (_) {
                // ignore
              }
              return newVal ? '当前开启' : '当前关闭';
            },
          },
          {
            name: '跳过片头片尾',
            html: '跳过片头片尾',
            switch: skipConfigRef.current.enable,
            onSwitch: function (item) {
              const newConfig = {
                ...skipConfigRef.current,
                enable: !item.switch,
              };
              handleSkipConfigChange(newConfig);
              return !item.switch;
            },
          },
          {
            html: '删除跳过配置',
            onClick: function () {
              handleSkipConfigChange({
                enable: false,
                intro_time: 0,
                outro_time: 0,
              });
              return '';
            },
          },
          {
            name: '设置片头',
            html: '设置片头',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
            tooltip:
              skipConfigRef.current.intro_time === 0
                ? '设置片头时间'
                : `${formatTime(skipConfigRef.current.intro_time)}`,
            onClick: function () {
              const currentTime = artPlayerRef.current?.currentTime || 0;
              if (currentTime > 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  intro_time: currentTime,
                };
                handleSkipConfigChange(newConfig);
                return `${formatTime(currentTime)}`;
              }
            },
          },
          {
            name: '设置片尾',
            html: '设置片尾',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
            tooltip:
              skipConfigRef.current.outro_time >= 0
                ? '设置片尾时间'
                : `-${formatTime(-skipConfigRef.current.outro_time)}`,
            onClick: function () {
              const outroTime =
                -(
                  artPlayerRef.current?.duration -
                  artPlayerRef.current?.currentTime
                ) || 0;
              if (outroTime < 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  outro_time: outroTime,
                };
                handleSkipConfigChange(newConfig);
                return `-${formatTime(-outroTime)}`;
              }
            },
          },
        ],
        // 控制栏配置
        controls: [
          {
            position: 'left',
            index: 13,
            html: '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg></i>',
            tooltip: '播放下一集',
            click: function () {
              handleNextEpisode();
            },
          },
        ],
      });

      // 监听播放器事件
      artPlayerRef.current.on('ready', () => {
        setError(null);

        // 播放器就绪后，如果正在播放则请求 Wake Lock
        if (artPlayerRef.current && !artPlayerRef.current.paused) {
          requestWakeLock();
        }
      });

      // 监听播放状态变化，控制 Wake Lock
      artPlayerRef.current.on('play', () => {
        requestWakeLock();
      });

      artPlayerRef.current.on('pause', () => {
        releaseWakeLock();
        saveCurrentPlayProgress();
      });

      // 如果播放器初始化时已经在播放状态，则请求 Wake Lock
      if (artPlayerRef.current && !artPlayerRef.current.paused) {
        requestWakeLock();
      }

      artPlayerRef.current.on('video:volumechange', () => {
        lastVolumeRef.current = artPlayerRef.current.volume;
      });
      artPlayerRef.current.on('video:ratechange', () => {
        lastPlaybackRateRef.current = artPlayerRef.current.playbackRate;
      });

      // 后台预缓存下一集解析与首段视频流（支持无缝切集）
      const preloadNextEpisode = async () => {
        if (!preloadNextEnabledRef.current) return;
        const d = detailRef.current;
        const idx = currentEpisodeIndexRef.current;
        if (!d || !Array.isArray(d.episodes) || idx + 1 >= d.episodes.length) {
          setNextPreloadState('idle');
          return;
        }
        const nextEpIdx = idx + 1;
        const nextRawEpUrl = d.episodes[nextEpIdx];
        if (!nextRawEpUrl || nextRawEpUrl === 'tvbox:lazy') return;
        const cacheKey = `${currentSourceRef.current}|${currentIdRef.current}|${tvboxActiveLineRef.current}|${nextEpIdx}`;
        if (nextEpisodeCacheRef.current.has(cacheKey)) {
          setNextPreloadState('ready');
          return;
        }
        if (nextPreloadInFlightRef.current === cacheKey) return;
        nextPreloadInFlightRef.current = cacheKey;
        setNextPreloadState('loading');

        try {
          let targetUrl = nextRawEpUrl;
          let rawUrl = nextRawEpUrl;
          let playType: 'm3u8' | 'mp4' | '' = '';

          if (nextRawEpUrl.startsWith('/api/tvbox/play')) {
            const r = await fetch(nextRawEpUrl, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
            const j = await r.json();
            if (!j?.ok || !j.data) throw new Error('play resolve failed');
            const pd = j.data;
            targetUrl = String(pd.proxy_url || pd.url || '');
            rawUrl = String(pd.url || '');
            if (!targetUrl || pd.pan_state === 'need_login') throw new Error('not preloadable');
            const isM3u8 = pd.type === 'hls' || pd.type === 'm3u8' || /\.m3u8?(\?|$)/i.test(rawUrl);
            const isMp4 = pd.type === 'mp4' || targetUrl.includes('/proxy/remux') || /\.(mp4|mkv|flv)(\?|$)/i.test(rawUrl);
            playType = isM3u8 ? 'm3u8' : (isMp4 ? 'mp4' : '');
          } else if (/\.m3u8?(\?|$)/i.test(targetUrl)) {
            playType = 'm3u8';
          }

          nextEpisodeCacheRef.current.set(cacheKey, { targetUrl, rawUrl, playType });

          // 若走本站代理的 HLS 清单，触发服务端 ?cache=1 预缓存清单和前 3 个分片到内存
          if (targetUrl.startsWith('/api/tvbox/proxy') && !targetUrl.includes('/proxy/remux')) {
            const sep = targetUrl.includes('?') ? '&' : '?';
            const mRes = await fetch(`${targetUrl}${sep}cache=1`, { cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null);
            if (mRes && mRes.ok && playType === 'm3u8') {
              const mText = await mRes.text();
              const segUrls = mText
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => l && !l.startsWith('#') && l.startsWith('/api/tvbox/proxy'))
                .slice(0, 3);
              await Promise.allSettled(
                segUrls.map((su) => {
                  const sSep = su.includes('?') ? '&' : '?';
                  return fetch(`${su}${sSep}cache=1`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
                })
              );
            }
          }
          if (currentEpisodeIndexRef.current === idx) {
            setNextPreloadState('ready');
          }
        } catch {
          if (currentEpisodeIndexRef.current === idx) {
            setNextPreloadState('error');
          }
        } finally {
          if (nextPreloadInFlightRef.current === cacheKey) {
            nextPreloadInFlightRef.current = '';
          }
        }
      };

      // 监听视频可播放事件，这时恢复播放进度并启动下一集预缓存
      artPlayerRef.current.on('video:canplay', () => {
        const videoEl = artRef.current?.querySelector('video') as HTMLVideoElement | null;
        if (videoEl) {
          videoEl.style.objectFit = aspectRatioMode;
        }
        if (tvboxPlayStartRef.current) {
          const rec = tvboxPlayStartRef.current;
          tvboxPlayStartRef.current = null;
          fetch('/api/tvbox/lines/record', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              site: rec.site,
              ok: true,
              ms: Math.max(1, Date.now() - rec.at),
              plays: 1,
            }),
          }).catch(() => { /* ignore */ });
        }
        if (nextPreloadTimerRef.current) clearTimeout(nextPreloadTimerRef.current);
        nextPreloadTimerRef.current = setTimeout(() => {
          preloadNextEpisode();
        }, 2000);
        // 若存在需要恢复的播放进度，则跳转
        if (resumeTimeRef.current && resumeTimeRef.current > 0) {
          try {
            const duration = artPlayerRef.current.duration || 0;
            let target = resumeTimeRef.current;
            if (duration && target >= duration - 2) {
              target = Math.max(0, duration - 5);
            }
            artPlayerRef.current.currentTime = target;
            console.log('成功恢复播放进度到:', resumeTimeRef.current);
          } catch (err) {
            console.warn('恢复播放进度失败:', err);
          }
        }
        resumeTimeRef.current = null;

        setTimeout(() => {
          if (
            Math.abs(artPlayerRef.current.volume - lastVolumeRef.current) > 0.01
          ) {
            artPlayerRef.current.volume = lastVolumeRef.current;
          }
          if (
            Math.abs(
              artPlayerRef.current.playbackRate - lastPlaybackRateRef.current
            ) > 0.01 &&
            isWebkit
          ) {
            artPlayerRef.current.playbackRate = lastPlaybackRateRef.current;
          }
          artPlayerRef.current.notice.show = '';
        }, 0);

        // 隐藏换源加载状态
        setIsVideoLoading(false);
      });

      // 监听视频时间更新事件，实现跳过片头片尾（手动配置优先，无则走 IntroDB 兜底；支持自动/按钮两种模式）
      artPlayerRef.current.on('video:timeupdate', () => {
        const currentTime = artPlayerRef.current.currentTime || 0;
        const duration = artPlayerRef.current.duration || 0;
        const now = Date.now();

        // 限制跳过检查频率为1.5秒一次
        if (now - lastSkipCheckRef.current < 1500) return;
        lastSkipCheckRef.current = now;

        const hasManual =
          skipConfigRef.current.enable &&
          (skipConfigRef.current.intro_time > 0 || skipConfigRef.current.outro_time < 0);

        if (hasManual) {
          if (
            skipConfigRef.current.intro_time > 0 &&
            currentTime < skipConfigRef.current.intro_time
          ) {
            if (skipModeRef.current === 'manual') {
              setActiveSkipPrompt({
                label: `跳过片头 (${formatTime(skipConfigRef.current.intro_time)})`,
                targetSec: skipConfigRef.current.intro_time,
              });
              return;
            }
            artPlayerRef.current.currentTime = skipConfigRef.current.intro_time;
            artPlayerRef.current.notice.show = `已跳过片头 (${formatTime(
              skipConfigRef.current.intro_time
            )})`;
            setActiveSkipPrompt(null);
            return;
          }

          if (
            skipConfigRef.current.outro_time < 0 &&
            duration > 0 &&
            currentTime >
              artPlayerRef.current.duration + skipConfigRef.current.outro_time
          ) {
            if (skipModeRef.current === 'manual') {
              setActiveSkipPrompt({
                label: '跳过片尾',
                targetSec: duration,
                isOutro: true,
              });
              return;
            }
            if (
              currentEpisodeIndexRef.current <
              (detailRef.current?.episodes?.length || 1) - 1
            ) {
              handleNextEpisode();
            } else {
              artPlayerRef.current.pause();
            }
            artPlayerRef.current.notice.show = `已跳过片尾 (${formatTime(
              skipConfigRef.current.outro_time
            )})`;
            setActiveSkipPrompt(null);
            return;
          }
          setActiveSkipPrompt(null);
          return;
        }

        // IntroDB 兜底
        const segs = introSegmentsRef.current || [];
        if (!segs.length) {
          setActiveSkipPrompt(null);
          return;
        }
        const curMs = currentTime * 1000;
        const hit = segs.find((s) => {
          const endMs = s.endMs ?? duration * 1000;
          return curMs >= s.startMs && curMs < endMs - 800;
        });
        if (!hit) {
          setActiveSkipPrompt(null);
          return;
        }
        const targetSec = hit.endMs ? hit.endMs / 1000 : duration;
        const epKey = `${currentSourceRef.current}|${currentIdRef.current}|${currentEpisodeIndexRef.current}|${hit.type}`;
        if (skipModeRef.current === 'manual') {
          const label =
            hit.type === 'recap'
              ? '跳过前情回顾'
              : hit.type === 'outro'
              ? '跳过片尾'
              : '跳过片头';
          setActiveSkipPrompt({
            label,
            targetSec,
            isOutro: hit.type === 'outro',
          });
          return;
        }
        if (introSkippedEpisodeRef.current === epKey) return;
        introSkippedEpisodeRef.current = epKey;
        if (hit.type === 'outro') {
          if (
            currentEpisodeIndexRef.current <
            (detailRef.current?.episodes?.length || 1) - 1
          ) {
            handleNextEpisode();
          } else {
            artPlayerRef.current.pause();
          }
          artPlayerRef.current.notice.show = '已自动跳过片尾';
        } else {
          artPlayerRef.current.currentTime = targetSec;
          artPlayerRef.current.notice.show =
            hit.type === 'recap' ? '已自动跳过前情回顾' : '已自动跳过片头';
        }
        setActiveSkipPrompt(null);
      });

      artPlayerRef.current.on('error', (err: any) => {
        console.error('播放器错误:', err);
        if (isManualSwitchingRef.current) return;
        if (artPlayerRef.current && artPlayerRef.current.currentTime > 0) {
          return;
        }
        tryAutoFailover('视频流无法加载').then((switched) => {
          if (!switched && !autoSwitchEnabledRef.current) {
            setIsVideoLoading(false);
            setAutoSwitchNotice('视频流无法加载，超时自动切源已关闭，可点击「换下一源」');
          }
        });
      });

      artPlayerRef.current.on('video:error', () => {
        if (isManualSwitchingRef.current) return;
        if (artPlayerRef.current && artPlayerRef.current.currentTime > 0) {
          return;
        }
        tryAutoFailover('视频解码或网络失败').then((switched) => {
          if (!switched && !autoSwitchEnabledRef.current) {
            setIsVideoLoading(false);
            setAutoSwitchNotice('视频解码或网络失败，超时自动切源已关闭，可点击「换下一源」');
          }
        });
      });

      // 监听视频播放结束事件：释放 Wake Lock 并无缝自动播放下一集
      artPlayerRef.current.on('video:ended', () => {
        releaseWakeLock();

        const d = detailRef.current;
        const idx = currentEpisodeIndexRef.current;
        if (d && d.episodes && idx < d.episodes.length - 1) {
          const nextKey = `${currentSourceRef.current}|${currentIdRef.current}|${tvboxActiveLineRef.current}|${idx + 1}`;
          const delayMs = nextEpisodeCacheRef.current.has(nextKey) ? 120 : 800;
          setTimeout(() => {
            setCurrentEpisodeIndex(idx + 1);
          }, delayMs);
        }
      });

      artPlayerRef.current.on('video:timeupdate', () => {
        const now = Date.now();
        let interval = 5000;
        if (process.env.NEXT_PUBLIC_STORAGE_TYPE === 'upstash') {
          interval = 20000;
        }
        if (now - lastSaveTimeRef.current > interval) {
          saveCurrentPlayProgress();
          lastSaveTimeRef.current = now;
        }
      });

      if (artPlayerRef.current?.video) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }
    } catch (err) {
      console.error('创建播放器失败:', err);
      setError('播放器初始化失败');
    }
  }, [Artplayer, Hls, videoUrl, loading, blockAdEnabled]);

  // 当组件卸载时清理定时器、Wake Lock 和播放器资源
  useEffect(() => {
    return () => {
      // 清理定时器
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }

      // 释放 Wake Lock
      releaseWakeLock();

      // 销毁播放器实例
      cleanupPlayer();
    };
  }, []);

  if (loading) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 动画影院图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>
                  {loadingStage === 'searching' && '🔍'}
                  {loadingStage === 'preferring' && '⚡'}
                  {loadingStage === 'fetching' && '🎬'}
                  {loadingStage === 'ready' && '✨'}
                </div>
                {/* 旋转光环 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl opacity-20 animate-spin'></div>
              </div>

              {/* 浮动粒子效果 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 进度指示器 */}
            <div className='mb-6 w-80 mx-auto'>
              <div className='flex justify-center space-x-2 mb-4'>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${loadingStage === 'searching' || loadingStage === 'fetching'
                    ? 'bg-green-500 scale-125'
                    : loadingStage === 'preferring' ||
                      loadingStage === 'ready'
                      ? 'bg-green-500'
                      : 'bg-gray-300'
                    }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${loadingStage === 'preferring'
                    ? 'bg-green-500 scale-125'
                    : loadingStage === 'ready'
                      ? 'bg-green-500'
                      : 'bg-gray-300'
                    }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${loadingStage === 'ready'
                    ? 'bg-green-500 scale-125'
                    : 'bg-gray-300'
                    }`}
                ></div>
              </div>

              {/* 进度条 */}
              <div className='w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden'>
                <div
                  className='h-full bg-gradient-to-r from-green-500 to-emerald-600 rounded-full transition-all duration-1000 ease-out'
                  style={{
                    width:
                      loadingStage === 'searching' ||
                        loadingStage === 'fetching'
                        ? '33%'
                        : loadingStage === 'preferring'
                          ? '66%'
                          : '100%',
                  }}
                ></div>
              </div>
            </div>

            {/* 加载消息 */}
            <div className='space-y-2'>
              <p className='text-xl font-semibold text-gray-800 dark:text-gray-200 animate-pulse'>
                {loadingMessage}
              </p>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  if (error) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 错误图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>😵</div>
                {/* 脉冲效果 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl opacity-20 animate-pulse'></div>
              </div>

              {/* 浮动错误粒子 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-red-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-yellow-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 错误信息 */}
            <div className='space-y-4 mb-8'>
              <h2 className='text-2xl font-bold text-gray-800 dark:text-gray-200'>
                哎呀，出现了一些问题
              </h2>
              <div className='bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4'>
                <p className='text-red-600 dark:text-red-400 font-medium'>
                  {error}
                </p>
              </div>
              <p className='text-sm text-gray-500 dark:text-gray-400'>
                请检查网络连接或尝试刷新页面
              </p>
            </div>

            {/* 操作按钮 */}
            <div className='space-y-3'>
              <button
                onClick={() =>
                  videoTitle
                    ? router.push(`/search?q=${encodeURIComponent(videoTitle)}`)
                    : router.back()
                }
                className='w-full px-6 py-3 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-xl font-medium hover:from-green-600 hover:to-emerald-700 transform hover:scale-105 transition-all duration-200 shadow-lg hover:shadow-xl'
              >
                {videoTitle ? '🔍 返回搜索' : '← 返回上页'}
              </button>

              <button
                onClick={() => window.location.reload()}
                className='w-full px-6 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-xl font-medium hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200'
              >
                🔄 重新尝试
              </button>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout activePath='/play'>
      <div className='flex flex-col gap-3 py-4 px-5 lg:px-[3rem] 2xl:px-20'>
        {/* 第一行：影片标题 */}
        <div className='py-1'>
          <h1 className='text-xl font-semibold text-gray-900 dark:text-gray-100'>
            {videoTitle || '影片标题'}
            {totalEpisodes > 1 && (
              <span className='text-gray-500 dark:text-gray-400'>
                {` > ${detail?.episodes_titles?.[currentEpisodeIndex] || `第 ${currentEpisodeIndex + 1} 集`}`}
              </span>
            )}
          </h1>
          {autoSwitchNotice && (
            <div className='mt-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg text-xs bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'>
              <span>⚡ {autoSwitchNotice}</span>
              <button
                type='button'
                onClick={() => setAutoSwitchNotice('')}
                className='text-[11px] opacity-70 hover:opacity-100'
              >
                关闭
              </button>
            </div>
          )}
          {!isVideoLoading && autoSwitchCountdown !== null && autoSwitchEnabled && (
            <div className='mt-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg text-xs bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'>
              <span>⏳ 当前线路缓冲卡顿，{autoSwitchCountdown}s 后无画面将自动切换...</span>
              <button
                type='button'
                onClick={() => tryAutoFailover('手动立即切换', true)}
                className='px-2 py-0.5 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700'
              >
                立即切换
              </button>
            </div>
          )}
        </div>
        {/* 第二行：播放器和选集 */}
        <div className='space-y-2'>
          {/* 顶部便捷控制条（移动端与桌面端均可见：超时自动切源开关 + 时长 + 快速换源 + 桌面侧栏折叠） */}
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='flex flex-wrap items-center gap-2'>
              <button
                type='button'
                role='switch'
                aria-checked={autoSwitchEnabled}
                data-testid='auto-switch-toggle'
                onClick={() => handleToggleAutoSwitch()}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                  autoSwitchEnabled
                    ? 'bg-emerald-50/90 dark:bg-emerald-900/30 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                    : 'bg-white/80 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'
                }`}
              >
                <span>超时自动切源</span>
                <span
                  className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                    autoSwitchEnabled ? 'bg-green-500' : 'bg-gray-400 dark:bg-gray-600'
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
                      autoSwitchEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>

              {autoSwitchEnabled && (
                <select
                  aria-label='自动切源超时时长'
                  data-testid='auto-switch-timeout'
                  value={autoSwitchTimeoutSec}
                  onChange={(e) => handleAutoSwitchTimeoutChange(Number(e.target.value))}
                  className='px-2.5 py-1 rounded-full text-xs border border-gray-200 dark:border-gray-700 bg-white/80 dark:bg-gray-800/80 text-gray-700 dark:text-gray-200 focus:outline-none'
                >
                  <option value={8}>8秒超时</option>
                  <option value={10}>10秒超时</option>
                  <option value={15}>15秒超时</option>
                  <option value={20}>20秒超时</option>
                </select>
              )}

              <select
                aria-label='画面比例'
                value={aspectRatioMode}
                onChange={(e) => applyAspectRatio(e.target.value as 'contain' | 'cover' | 'fill')}
                className='px-2.5 py-1 rounded-full text-xs border border-gray-200 dark:border-gray-700 bg-white/80 dark:bg-gray-800/80 text-gray-700 dark:text-gray-200 focus:outline-none'
              >
                <option value='contain'>画面: 默认</option>
                <option value='cover'>画面: 铺满</option>
                <option value='fill'>画面: 拉伸</option>
              </select>

              <button
                type='button'
                onClick={handleToggleSkipMode}
                className='px-3 py-1.5 rounded-full text-xs font-medium bg-white/80 hover:bg-white dark:bg-gray-800/80 dark:hover:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 shadow-sm transition-all'
                title='切换跳过片头片尾的交互方式'
              >
                跳过片头: {skipMode === 'auto' ? '自动' : '按钮'}
              </button>

              <button
                type='button'
                data-testid='manual-next-source'
                onClick={() => tryAutoFailover('手动切换', true)}
                className='px-3 py-1.5 rounded-full text-xs font-medium bg-white/80 hover:bg-white dark:bg-gray-800/80 dark:hover:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 shadow-sm transition-all'
              >
                ↻ 换下一源
              </button>

              <button
                type='button'
                data-testid='download-episode-btn'
                onClick={() => {
                  const epRaw = detail?.episodes?.[currentEpisodeIndex] || '';
                  const epName = detail?.episodes_titles?.[currentEpisodeIndex] || (totalEpisodes > 1 ? `第${currentEpisodeIndex + 1}集` : '正片');
                  const safeFilename = `${videoTitle || 'video'}-${epName}.mp4`;
                  let dlUrl = '';
                  if (epRaw.startsWith('/api/tvbox/play?')) {
                    dlUrl = epRaw.replace('/api/tvbox/play?', '/api/tvbox/download?') + `&filename=${encodeURIComponent(safeFilename)}`;
                  } else if (videoUrl) {
                    const cleanDirect = videoUrl.includes('/api/tvbox/proxy') || videoUrl.includes('/api/tvbox/proxy/remux')
                      ? (() => {
                          try {
                            const u = new URL(videoUrl, window.location.origin);
                            return u.searchParams.get('url') || videoUrl;
                          } catch {
                            return videoUrl;
                          }
                        })()
                      : videoUrl;
                    dlUrl = `/api/tvbox/download?url=${encodeURIComponent(cleanDirect)}&filename=${encodeURIComponent(safeFilename)}`;
                  }
                  if (!dlUrl) {
                    setAutoSwitchNotice('当前暂无可下载的视频流，请等待视频加载完成后再试');
                    return;
                  }
                  const a = document.createElement('a');
                  a.href = dlUrl;
                  a.download = safeFilename;
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  setAutoSwitchNotice(`已开始下载到本地：${safeFilename}`);
                }}
                className='px-3 py-1.5 rounded-full text-xs font-medium bg-white/80 hover:bg-white dark:bg-gray-800/80 dark:hover:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 shadow-sm transition-all'
              >
                ⬇ 下载本集
              </button>

              {totalEpisodes > 1 && (
                <button
                  type='button'
                  data-testid='preload-next-toggle'
                  onClick={handleTogglePreloadNext}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                    preloadNextEnabled
                      ? 'bg-emerald-50/90 dark:bg-emerald-900/30 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                      : 'bg-white/80 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  <span>预缓存下一集</span>
                  {preloadNextEnabled && nextPreloadState === 'ready' && (
                    <span data-testid='preload-ready-badge' className='text-[11px] font-semibold text-green-600 dark:text-green-400'>
                      ✓ 已缓存
                    </span>
                  )}
                  {preloadNextEnabled && nextPreloadState === 'loading' && (
                    <span className='text-[11px] text-amber-600 dark:text-amber-300'>
                      缓存中...
                    </span>
                  )}
                </button>
              )}
            </div>

            {/* 折叠控制 - 仅在 lg 及以上屏幕显示 */}
            <div className='hidden lg:flex justify-end'>
              <button
                onClick={() =>
                  setIsEpisodeSelectorCollapsed(!isEpisodeSelectorCollapsed)
                }
                className='group relative flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-white/80 hover:bg-white dark:bg-gray-800/80 dark:hover:bg-gray-800 backdrop-blur-sm border border-gray-200/50 dark:border-gray-700/50 shadow-sm hover:shadow-md transition-all duration-200'
                title={
                  isEpisodeSelectorCollapsed ? '显示选集面板' : '隐藏选集面板'
                }
              >
                <svg
                  className={`w-3.5 h-3.5 text-gray-500 dark:text-gray-400 transition-transform duration-200 ${isEpisodeSelectorCollapsed ? 'rotate-180' : 'rotate-0'
                    }`}
                  fill='none'
                  stroke='currentColor'
                  viewBox='0 0 24 24'
                >
                  <path
                    strokeLinecap='round'
                    strokeLinejoin='round'
                    strokeWidth='2'
                    d='M9 5l7 7-7 7'
                  />
                </svg>
                <span className='text-xs font-medium text-gray-600 dark:text-gray-300'>
                  {isEpisodeSelectorCollapsed ? '显示' : '隐藏'}
                </span>

                {/* 精致的状态指示点 */}
                <div
                  className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full transition-all duration-200 ${isEpisodeSelectorCollapsed
                    ? 'bg-orange-400 animate-pulse'
                    : 'bg-green-400'
                    }`}
                ></div>
              </button>
            </div>
          </div>

          <div
            className={`grid gap-4 lg:h-[500px] xl:h-[650px] 2xl:h-[750px] transition-all duration-300 ease-in-out ${isEpisodeSelectorCollapsed
              ? 'grid-cols-1'
              : 'grid-cols-1 md:grid-cols-4'
              }`}
          >
            {/* 播放器 */}
            <div
              className={`h-full transition-all duration-300 ease-in-out rounded-xl border border-white/0 dark:border-white/30 ${isEpisodeSelectorCollapsed ? 'col-span-1' : 'md:col-span-3'
                }`}
            >
              <div className='relative w-full h-[300px] lg:h-full'>
                <div
                  ref={artRef}
                  className='bg-black w-full h-full rounded-xl overflow-hidden shadow-lg'
                ></div>

                {/* 弹幕层（6 平台服务端聚合，跟随 video 时间轴） */}
                <DanmakuOverlay
                  containerRef={artRef}
                  comments={danmakuList}
                  enabled={danmakuEnabled}
                  settings={danmakuSettings}
                />

                {/* 左上角当前视频实时分辨率角标 */}
                {videoResolution && (
                  <div className='pointer-events-none absolute top-3 left-3 z-[450] rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] font-medium text-white border border-white/20 backdrop-blur-sm'>
                    {videoResolution}
                  </div>
                )}

                {/* 网盘画质选择 + 弹幕开关 + 设置按钮 */}
                <div className='absolute top-3 right-3 z-[450] flex items-center gap-1.5 flex-wrap justify-end max-w-[72%]'>
                  {panQualities.length >= 2 && (
                    <div className='flex items-center gap-1 rounded-full bg-black/55 px-1.5 py-0.5 border border-white/25 backdrop-blur-sm'>
                      {panQualities.map((q) => (
                        <button
                          key={q.id}
                          type='button'
                          onClick={() => handleSelectPanQuality(q)}
                          title={`切换至 ${q.label}${q.width && q.height ? ` (${q.width}×${q.height})` : ''}`}
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            currentPanQuality === q.id
                              ? 'bg-emerald-500 text-white'
                              : 'text-white/80 hover:bg-white/15 hover:text-white'
                          }`}
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type='button'
                    onClick={toggleDanmaku}
                    title={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
                    className='rounded-full bg-black/55 hover:bg-black/75 px-3 py-1 text-xs font-medium text-white border border-white/25 backdrop-blur-sm transition-colors'
                  >
                    {danmakuEnabled
                      ? `💬 弹幕 开${danmakuList.length ? ` ${danmakuList.length}` : ''}`
                      : '💬 弹幕 关'}
                  </button>
                  <button
                    type='button'
                    onClick={() => setDanmakuSettingsOpen(true)}
                    title='弹幕来源与显示设置'
                    className='rounded-full bg-black/55 hover:bg-black/75 px-2.5 py-1 text-xs font-medium text-white border border-white/25 backdrop-blur-sm transition-colors'
                  >
                    ⚙
                  </button>
                </div>

                {/* 手动跳过片头/片尾按钮（skipMode === 'manual' 时触发） */}
                {activeSkipPrompt && (
                  <button
                    type='button'
                    onClick={() => {
                      if (!artPlayerRef.current) return;
                      if (activeSkipPrompt.isOutro) {
                        if (
                          currentEpisodeIndexRef.current <
                          (detailRef.current?.episodes?.length || 1) - 1
                        ) {
                          handleNextEpisode();
                        } else {
                          artPlayerRef.current.pause();
                        }
                      } else {
                        artPlayerRef.current.currentTime = activeSkipPrompt.targetSec;
                      }
                      setActiveSkipPrompt(null);
                    }}
                    className='absolute bottom-16 right-4 z-[460] rounded-full bg-green-600/90 hover:bg-green-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg border border-white/25 backdrop-blur-sm transition-all'
                  >
                    {activeSkipPrompt.label} ⏭
                  </button>
                )}

                {/* 换源加载蒙层 */}
                {isVideoLoading && (
                  <div className='absolute inset-0 bg-black/85 backdrop-blur-sm rounded-xl flex items-center justify-center z-[500] transition-all duration-300'>
                    <div className='text-center max-w-md mx-auto px-6'>
                      {/* 动画影院图标 */}
                      <div className='relative mb-8'>
                        <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                          <div className='text-white text-4xl'>🎬</div>
                          {/* 旋转光环 */}
                          <div className='absolute -inset-2 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl opacity-20 animate-spin'></div>
                        </div>

                        {/* 浮动粒子效果 */}
                        <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                          <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                          <div
                            className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                            style={{ animationDelay: '0.5s' }}
                          ></div>
                          <div
                            className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                            style={{ animationDelay: '1s' }}
                          ></div>
                        </div>
                      </div>

                      {/* 换源消息 */}
                      <div className='space-y-3'>
                        <p className='text-xl font-semibold text-white animate-pulse'>
                          {videoLoadingStage === 'sourceChanging'
                            ? '🔄 切换播放源...'
                            : '🔄 视频加载中...'}
                        </p>
                        {autoSwitchEnabled && autoSwitchCountdown !== null && (
                          <div className='flex flex-col items-center gap-2'>
                            <p
                              data-testid='auto-switch-countdown'
                              className='text-xs text-emerald-300 bg-black/50 px-3 py-1 rounded-full border border-emerald-500/40'
                            >
                              ⏳ 连接中，{autoSwitchCountdown}s 后无画面将自动切换
                            </p>
                            <button
                              type='button'
                              onClick={() => tryAutoFailover('手动跳过当前卡顿源', true)}
                              className='text-xs px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white border border-white/20'
                            >
                              不等了，立即换下一源
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 选集和换源 - 在移动端始终显示，在 lg 及以上可折叠 */}
            <div
              className={`h-[300px] lg:h-full md:overflow-hidden flex flex-col gap-2 transition-all duration-300 ease-in-out ${isEpisodeSelectorCollapsed
                ? 'md:col-span-1 lg:hidden lg:opacity-0 lg:scale-95'
                : 'md:col-span-1 lg:opacity-100 lg:scale-100'
                }`}
            >
              {tvboxLines.length > 1 && (
                <div className='flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-1 flex-shrink-0'>
                  {tvboxLines.map((lineName) => (
                    <button
                      key={lineName}
                      type='button'
                      onClick={() => switchToTvboxLine(lineName, true)}
                      className={`flex-shrink-0 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                        tvboxActiveLine === lineName
                          ? 'bg-green-600 text-white'
                          : 'bg-white/70 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                      }`}
                    >
                      {lineName}
                    </button>
                  ))}
                </div>
              )}
              <div className='flex-1 min-h-0'>
                <EpisodeSelector
                  totalEpisodes={totalEpisodes}
                  episodes_titles={detail?.episodes_titles || []}
                  value={currentEpisodeIndex + 1}
                  onChange={handleEpisodeChange}
                  onSourceChange={handleSourceChange}
                  currentSource={currentSource}
                  currentId={currentId}
                  videoTitle={searchTitle || videoTitle}
                  videoCover={videoCover}
                  availableSources={availableSources}
                  sourceSearchLoading={sourceSearchLoading}
                  sourceSearchError={sourceSearchError}
                  precomputedVideoInfo={precomputedVideoInfo}
                />
              </div>
            </div>
          </div>
        </div>

        {/* 跨源迁移播放记录提示 */}
        {migratePrompt && (
          <div className='flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-900/25 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200'>
            <span>
              发现来自「{migratePrompt.sourceName}」第 {migratePrompt.index} 集（{formatTime(migratePrompt.playTime)}）的观看进度
            </span>
            <div className='flex items-center gap-2'>
              <button
                type='button'
                onClick={async () => {
                  const targetIdx = Math.max(0, migratePrompt.index - 1);
                  const targetTime = migratePrompt.playTime;
                  setCurrentEpisodeIndex(targetIdx);
                  resumeTimeRef.current = targetTime;
                  if (artPlayerRef.current && targetTime > 0) {
                    try { artPlayerRef.current.currentTime = targetTime; } catch { /* ignore */ }
                  }
                  if (currentSourceRef.current && currentIdRef.current) {
                    await savePlayRecord(currentSourceRef.current, currentIdRef.current, {
                      title: videoTitleRef.current || detailRef.current?.title || '',
                      source_name: detailRef.current?.source_name || currentSourceRef.current,
                      cover: detailRef.current?.poster || videoCover || '',
                      year: detailRef.current?.year || videoYear || '',
                      index: migratePrompt.index,
                      total_episodes: detailRef.current?.episodes?.length || 1,
                      play_time: targetTime,
                      total_time: artPlayerRef.current?.duration || 0,
                      save_time: Date.now(),
                      search_title: searchTitle || videoTitleRef.current || '',
                    }).catch(() => { /* ignore */ });
                  }
                  setMigratePrompt(null);
                  setAutoSwitchNotice(`已迁移至第 ${migratePrompt.index} 集 ${formatTime(targetTime)}`);
                }}
                className='px-3 py-1 rounded-full bg-amber-600 hover:bg-amber-700 text-white font-medium'
              >
                一键迁移进度
              </button>
              <button
                type='button'
                onClick={() => setMigratePrompt(null)}
                className='px-2 py-1 text-amber-700 dark:text-amber-300 hover:underline'
              >
                忽略
              </button>
            </div>
          </div>
        )}

        {/* 详情展示 */}
        <div className='grid grid-cols-1 md:grid-cols-4 gap-4'>
          {/* 文字区 */}
          <div className='md:col-span-3'>
            <div className='p-6 flex flex-col min-h-0'>
              {/* 标题 */}
              <h1 className='text-3xl font-bold mb-2 tracking-wide flex items-center flex-shrink-0 text-center md:text-left w-full'>
                {videoTitle || '影片标题'}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleFavorite();
                  }}
                  className='ml-3 flex-shrink-0 hover:opacity-80 transition-opacity'
                >
                  <FavoriteIcon filled={favorited} />
                </button>
              </h1>

              {/* 关键信息行 */}
              <div className='flex flex-wrap items-center gap-3 text-base mb-4 opacity-80 flex-shrink-0'>
                {detail?.class && (
                  <span className='text-green-600 font-semibold'>
                    {detail.class}
                  </span>
                )}
                {(detail?.year || videoYear) && (
                  <span>{detail?.year || videoYear}</span>
                )}
                {detail?.source_name && (
                  <span className='border border-gray-500/60 px-2 py-[1px] rounded'>
                    {detail.source_name}
                  </span>
                )}
                {detail?.type_name && <span>{detail.type_name}</span>}
              </div>
              {/* 剧情简介 */}
              {detail?.desc && (
                <div
                  className='mt-0 text-base leading-relaxed opacity-90 overflow-y-auto pr-2 flex-1 min-h-0 scrollbar-hide'
                  style={{ whiteSpace: 'pre-line' }}
                >
                  {detail.desc}
                </div>
              )}
            </div>
          </div>

          {/* 封面展示 */}
          <div className='hidden md:block md:col-span-1 md:order-first'>
            <div className='pl-0 py-4 pr-6'>
              <div className='relative bg-gray-300 dark:bg-gray-700 aspect-[2/3] flex items-center justify-center rounded-xl overflow-hidden'>
                {videoCover ? (
                  <>
                    <img
                      src={processImageUrl(videoCover, videoTitle)}
                      alt={videoTitle}
                      className='w-full h-full object-cover'
                    />

                    {/* 豆瓣链接按钮 */}
                    {videoDoubanId !== 0 && (
                      <a
                        href={`https://movie.douban.com/subject/${videoDoubanId.toString()}`}
                        target='_blank'
                        rel='noopener noreferrer'
                        className='absolute top-3 left-3'
                      >
                        <div className='bg-green-500 text-white text-xs font-bold w-8 h-8 rounded-full flex items-center justify-center shadow-md hover:bg-green-600 hover:scale-[1.1] transition-all duration-300 ease-out'>
                          <svg
                            width='16'
                            height='16'
                            viewBox='0 0 24 24'
                            fill='none'
                            stroke='currentColor'
                            strokeWidth='2'
                            strokeLinecap='round'
                            strokeLinejoin='round'
                          >
                            <path d='M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71'></path>
                            <path d='M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'></path>
                          </svg>
                        </div>
                      </a>
                    )}
                  </>
                ) : (
                  <span className='text-gray-600 dark:text-gray-400'>
                    封面图片
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
        <DanmakuSettingsModal
          open={danmakuSettingsOpen}
          onClose={() => setDanmakuSettingsOpen(false)}
          settings={danmakuSettings}
          onSettingsChange={updateDanmakuSettings}
          currentProvider={danmakuProvider}
          currentMediaTitle={danmakuMediaTitle}
          commentCount={danmakuList.length}
          candidates={danmakuCandidates}
          defaultKeyword={String(videoTitle || '').trim()}
          onPickCandidate={async (cand) => {
            const q = new URLSearchParams({
              provider: cand.provider,
              mediaId: cand.mediaId,
              title: String(videoTitle || cand.title || '').trim(),
              episode: String(currentEpisodeIndex + 1),
            });
            const epTitle = detail?.episodes_titles?.[currentEpisodeIndex];
            if (epTitle) q.set('episodeTitle', String(epTitle));
            const r = await fetch('/api/danmaku/match?' + q.toString(), { cache: 'no-store' });
            const j = await r.json();
            const d = j?.data;
            setDanmakuList(Array.isArray(d?.comments) ? d.comments : []);
            setDanmakuProvider(String(d?.display || cand.display || cand.provider));
            setDanmakuMediaTitle(String(d?.mediaTitle || cand.title || ''));
          }}
          onSearchKeyword={async (keyword) => {
            const q = new URLSearchParams({ title: keyword });
            if (enabledSourcesKey) q.set('sources', enabledSourcesKey);
            const r = await fetch('/api/danmaku/search?' + q.toString(), { cache: 'no-store' });
            const j = await r.json();
            const flat = j?.data?.media;
            return Array.isArray(flat) ? flat : [];
          }}
        />
      </div>
    </PageLayout>
  );
}

// FavoriteIcon 组件
const FavoriteIcon = ({ filled }: { filled: boolean }) => {
  if (filled) {
    return (
      <svg
        className='h-7 w-7'
        viewBox='0 0 24 24'
        xmlns='http://www.w3.org/2000/svg'
      >
        <path
          d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'
          fill='#ef4444' /* Tailwind red-500 */
          stroke='#ef4444'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      </svg>
    );
  }
  return (
    <Heart className='h-7 w-7 stroke-[1] text-gray-600 dark:text-gray-300' />
  );
};

export default function PlayPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <PlayPageClient />
    </Suspense>
  );
}
