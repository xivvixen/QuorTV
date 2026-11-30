'use client';

import { useEffect } from 'react';

/**
 * 让「横向列表」在桌面浏览器上也能用鼠标操作：
 * 1) Shift + 滚轮 → 横向滚动（很多鼠标没有横向滚轮）；
 * 2) 按住左键拖动 → 抓取式横向拖动，拖过 5px 会吞掉这次点击，避免误触进详情。
 * 只作用于真正能横向滚动的容器（scrollWidth > clientWidth），不影响页面纵向滚动。
 */
function findHorizontalScroller(start: Element | null): HTMLElement | null {
  let node: Element | null = start;
  while (node && node !== document.body) {
    if (node instanceof HTMLElement) {
      const style = window.getComputedStyle(node);
      const canScrollX = /(auto|scroll)/.test(style.overflowX);
      if (canScrollX && node.scrollWidth - node.clientWidth > 4) return node;
    }
    node = node.parentElement;
  }
  return null;
}

export default function HorizontalScrollEnhancer() {
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!event.shiftKey || event.deltaX !== 0) return;
      const scroller = findHorizontalScroller(event.target as Element);
      if (!scroller) return;
      const before = scroller.scrollLeft;
      scroller.scrollLeft = before + event.deltaY;
      if (scroller.scrollLeft !== before) event.preventDefault();
    };

    let dragging = false;
    let moved = false;
    let startX = 0;
    let startLeft = 0;
    let scroller: HTMLElement | null = null;

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || event.shiftKey) return;
      const target = event.target as Element;
      if (target.closest('input, textarea, select, button, a')) return;
      const found = findHorizontalScroller(target);
      if (!found) return;
      dragging = true;
      moved = false;
      scroller = found;
      startX = event.clientX;
      startLeft = found.scrollLeft;
      found.style.cursor = 'grabbing';
      found.style.userSelect = 'none';
    };

    const onMouseMove = (event: MouseEvent) => {
      if (!dragging || !scroller) return;
      const dx = event.clientX - startX;
      if (Math.abs(dx) > 5) moved = true;
      scroller.scrollLeft = startLeft - dx;
      if (moved) event.preventDefault();
    };

    const finish = () => {
      if (scroller) {
        scroller.style.cursor = '';
        scroller.style.userSelect = '';
      }
      dragging = false;
      scroller = null;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!moved) return;
      event.stopPropagation();
      event.preventDefault();
      moved = false;
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', finish);
    window.addEventListener('mouseleave', finish);
    document.addEventListener('click', onClickCapture, true);

    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('mouseleave', finish);
      document.removeEventListener('click', onClickCapture, true);
    };
  }, []);

  return null;
}
