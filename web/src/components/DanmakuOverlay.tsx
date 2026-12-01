'use client';

/* eslint-disable @typescript-eslint/no-explicit-any */

import { useEffect, useRef } from 'react';

export interface DanmakuItem {
  timeMs: number;
  mode: number;
  color: number;
  content: string;
}

interface Props {
  /** 播放器容器（Artplayer 挂载点），用于取内部 <video> */
  containerRef: React.RefObject<HTMLDivElement | null>;
  comments: DanmakuItem[];
  enabled: boolean;
  /** 弹幕不透明度 0-1 */
  opacity?: number;
  /** 滚动时长（秒），越大越慢 */
  durationSec?: number;
}

const LANES = 8;
const LANE_HEIGHT = 34;
const LANE_HOLD_MS = 2600;

/**
 * 轻量弹幕层：rAF 跟随 video.currentTime，到点创建一条 DOM 节点并交给 CSS 动画跑完。
 * 视频暂停时整体暂停动画；倒退/换集时清空重来。
 */
export default function DanmakuOverlay({
  containerRef,
  comments,
  enabled,
  opacity = 0.9,
  durationSec = 9,
}: Props) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const nodesRef = useRef<Array<{ el: HTMLDivElement; endAt: number }>>([]);
  const laneFreeRef = useRef<number[]>(new Array(LANES).fill(0));
  const cursorRef = useRef(0);
  const lastTimeRef = useRef(0);

  // 换集/换片/关闭弹幕时清空
  useEffect(() => {
    const layer = layerRef.current;
    if (layer) layer.innerHTML = '';
    nodesRef.current = [];
    laneFreeRef.current = new Array(LANES).fill(0);
    cursorRef.current = 0;
    lastTimeRef.current = 0;
  }, [comments]);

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

    const sorted = comments
      .slice()
      .sort((a, b) => a.timeMs - b.timeMs);

    let raf = 0;
    let paused = false;

    const tick = () => {
      const video = container.querySelector('video') as HTMLVideoElement | null;
      if (video && layer) {
        const t = video.currentTime * 1000;
        // 暂停状态同步到动画
        if (video.paused !== paused) {
          paused = video.paused;
          layer.style.setProperty('animation-play-state', paused ? 'paused' : 'running');
          layer.classList.toggle('danmaku-paused', paused);
        }
        // 倒退/跳转
        if (t < lastTimeRef.current - 800) {
          layer.innerHTML = '';
          nodesRef.current = [];
          laneFreeRef.current = new Array(LANES).fill(0);
          cursorRef.current = 0;
        }
        if (t >= lastTimeRef.current) {
          while (cursorRef.current < sorted.length && sorted[cursorRef.current].timeMs <= t) {
            const item = sorted[cursorRef.current++];
            spawn(item);
          }
        }
        lastTimeRef.current = t;

        // 回收已过期节点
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
      const now = performance.now();
      let lane = 0;
      let best = Infinity;
      for (let i = 0; i < LANES; i++) {
        if (laneFreeRef.current[i] < best) {
          best = laneFreeRef.current[i];
          lane = i;
        }
      }
      if (best > now) return; // 所有轨道都还占着，丢弃这条
      laneFreeRef.current[lane] = now + LANE_HOLD_MS;

      const el = document.createElement('div');
      el.textContent = item.content;
      el.className = 'quortv-danmaku-item';
      el.style.top = lane * LANE_HEIGHT + 6 + 'px';
      el.style.opacity = String(opacity);
      if (item.color && item.color !== 16777215) {
        el.style.color = '#' + (item.color & 0xffffff).toString(16).padStart(6, '0');
      }
      if (item.mode === 5) {
        el.style.top = '45%';
        el.style.left = '50%';
        el.style.transform = 'translate(-50%, -50%)';
        el.style.animation = 'none';
        el.style.fontSize = '22px';
        setTimeout(() => el.remove(), 4500);
        layer.appendChild(el);
        return;
      }
      el.style.animation = 'quortv-danmaku-move ' + durationSec + 's linear forwards';
      layer.appendChild(el);
      nodesRef.current.push({ el, endAt: now + durationSec * 1000 });
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [comments, enabled, containerRef, opacity, durationSec]);

  if (!enabled) return null;
  return (
    <div
      ref={layerRef}
      className='quortv-danmaku-layer absolute inset-0 overflow-hidden pointer-events-none z-[400]'
    />
  );
}
