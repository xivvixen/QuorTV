'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */

import { useEffect, useRef } from 'react';

export interface DanmakuItem {
  timeMs: number;
  mode: number;
  color: number;
  content: string;
}

export interface DanmakuSettings {
  area: number; // 0.33 | 0.5 | 1.0
  opacity: number; // 0.4 ~ 1.0
  speed: number; // 0.5 | 0.75 | 1.0 | 1.5 | 2.0
  fontSize: number; // 0.7 | 0.85 | 1.0 | 1.2 | 1.4
  density: number; // 0.25 | 0.5 | 0.75 | 1.0
  preventOverlap: boolean;
  enabledSources: string[];
}

export const DEFAULT_DANMAKU_SOURCES = [
  'bilibili',
  'tencent',
  'iqiyi',
  'youku',
  'mgtv',
  'letv',
];

export const DEFAULT_DANMAKU_SETTINGS: DanmakuSettings = {
  area: 0.5,
  opacity: 0.85,
  speed: 1.0,
  fontSize: 1.0,
  density: 1.0,
  preventOverlap: true,
  enabledSources: DEFAULT_DANMAKU_SOURCES,
};

interface Props {
  containerRef: React.RefObject<HTMLDivElement | null>;
  comments: DanmakuItem[];
  enabled: boolean;
  settings?: DanmakuSettings;
}

const BASE_DURATION_SEC = 9;
const BASE_FONT_PX = 18;

/**
 * 轻量弹幕层：rAF 跟随 video.currentTime，支持区域比例/透明度/速度/字号/密度/防重叠。
 */
export default function DanmakuOverlay({
  containerRef,
  comments,
  enabled,
  settings = DEFAULT_DANMAKU_SETTINGS,
}: Props) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef<Array<{ el: HTMLDivElement; endAt: number }>>([]);
  const laneFreeRef = useRef<number[]>([]);
  const cursorRef = useRef(0);
  const lastTimeRef = useRef(0);
  const seqRef = useRef(0);

  const fontScale = Math.max(0.6, Math.min(1.6, settings.fontSize || 1));
  const speedMul = Math.max(0.4, Math.min(2.5, settings.speed || 1));
  const durationSec = Number((BASE_DURATION_SEC / speedMul).toFixed(2));
  const areaRatio = Math.max(0.25, Math.min(1, settings.area || 0.5));
  const opacity = Math.max(0.2, Math.min(1, settings.opacity || 0.85));
  const density = Math.max(0.1, Math.min(1, settings.density || 1));
  const preventOverlap = settings.preventOverlap !== false;
  const laneHeight = Math.round(28 * fontScale + 6);

  useEffect(() => {
    const layer = layerRef.current;
    if (layer) layer.innerHTML = '';
    nodesRef.current = [];
    laneFreeRef.current = [];
    cursorRef.current = 0;
    lastTimeRef.current = 0;
    seqRef.current = 0;
  }, [comments, areaRatio, fontScale, density]);

  useEffect(() => {
    if (!enabled) {
      const layer = layerRef.current;
      if (layer) layer.innerHTML = '';
      nodesRef.current = [];
      return;
    }
    const layer = layerRef.current;
    const container = containerRef.current;
    if (!layer || !container) return;

    const sorted = comments.slice().sort((a, b) => a.timeMs - b.timeMs);

    let raf = 0;
    let paused = false;

    const getLaneCount = () => {
      const h = layer.clientHeight || 360;
      return Math.max(2, Math.floor((h * areaRatio) / laneHeight));
    };

    const tick = () => {
      const video = container.querySelector('video') as HTMLVideoElement | null;
      if (video && layer) {
        const t = video.currentTime * 1000;
        if (video.paused !== paused) {
          paused = video.paused;
          layer.style.setProperty('animation-play-state', paused ? 'paused' : 'running');
          layer.classList.toggle('quortv-danmaku-paused', paused);
        }
        if (t < lastTimeRef.current - 800) {
          layer.innerHTML = '';
          nodesRef.current = [];
          laneFreeRef.current = [];
          cursorRef.current = 0;
        }
        if (t >= lastTimeRef.current) {
          while (cursorRef.current < sorted.length && sorted[cursorRef.current].timeMs <= t) {
            const item = sorted[cursorRef.current++];
            spawn(item);
          }
        }
        lastTimeRef.current = t;

        const now = performance.now();
        nodesRef.current = nodesRef.current.filter((n) => {
          if (n.endAt <= now) {
            n.el.remove();
            return false;
          }
          return true;
        });
      }
      raf = requestAnimationFrame(tick);
    };

    const spawn = (item: DanmakuItem) => {
      if (!layer) return;
      seqRef.current += 1;
      if (density < 1 && (seqRef.current % 100) / 100 >= density) {
        return;
      }

      const laneCount = getLaneCount();
      if (laneFreeRef.current.length !== laneCount) {
        const next = new Array(laneCount).fill(0);
        for (let i = 0; i < Math.min(laneCount, laneFreeRef.current.length); i++) {
          next[i] = laneFreeRef.current[i];
        }
        laneFreeRef.current = next;
      }

      const now = performance.now();
      let lane = 0;
      let best = Infinity;
      for (let i = 0; i < laneCount; i++) {
        if (laneFreeRef.current[i] < best) {
          best = laneFreeRef.current[i];
          lane = i;
        }
      }
      if (preventOverlap && best > now) return;
      const holdMs = Math.max(1100, Math.round(2400 / speedMul));
      laneFreeRef.current[lane] = now + holdMs;

      const el = document.createElement('div');
      el.textContent = item.content;
      el.className = 'quortv-danmaku-item';
      el.style.top = lane * laneHeight + 6 + 'px';
      el.style.opacity = String(opacity);
      el.style.fontSize = Math.round(BASE_FONT_PX * fontScale) + 'px';
      if (item.color && item.color !== 16777215) {
        el.style.color = '#' + (item.color & 0xffffff).toString(16).padStart(6, '0');
      }
      if (item.mode === 5 || item.mode === 4) {
        el.style.top = item.mode === 5 ? '18%' : '76%';
        el.style.left = '50%';
        el.style.transform = 'translate(-50%, -50%)';
        el.style.animation = 'none';
        el.style.fontSize = Math.round((BASE_FONT_PX + 2) * fontScale) + 'px';
        setTimeout(() => el.remove(), 4200);
        layer.appendChild(el);
        return;
      }
      el.style.animation = 'quortv-danmaku-move ' + durationSec + 's linear forwards';
      layer.appendChild(el);
      nodesRef.current.push({ el, endAt: now + durationSec * 1000 });
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    comments,
    enabled,
    containerRef,
    opacity,
    durationSec,
    areaRatio,
    fontScale,
    density,
    preventOverlap,
    laneHeight,
    speedMul,
  ]);

  if (!enabled) return null;
  return (
    <div
      ref={layerRef}
      className='quortv-danmaku-layer absolute inset-0 overflow-hidden pointer-events-none z-[400]'
    />
  );
}
