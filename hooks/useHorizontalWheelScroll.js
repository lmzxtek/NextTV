"use client";

import { useCallback, useRef } from "react";

// deltaMode: 0=像素, 1=行, 2=页
const LINE_HEIGHT = 16;
const SPEED = 1;
const MAX_STEP = 120;
const SMOOTHING = 0.22;
const SETTLE_EPSILON = 0.5;
const SNAP_RESUME_DELAY = 140;

function normalizeWheelDelta(event, clientWidth) {
  let delta = event.deltaY || 0;
  if (event.deltaMode === 1) delta *= LINE_HEIGHT;
  else if (event.deltaMode === 2) delta *= clientWidth;
  return Math.max(-MAX_STEP, Math.min(MAX_STEP, delta * SPEED));
}

/**
 * 让 overflow-x-auto 的横向列表响应鼠标滚轮：
 * - 向下/向前滚 → 向右，向上/向后滚 → 向左；deltaX 占优的触控板手势保持原生行为
 * - 到达两端后不再拦截事件，滚动链交还给页面
 * - 仅在滚轮驱动期间暂停 CSS scroll-snap，停止后恢复（继续观看卡片对齐）
 *
 * 返回回调 ref：列表条件渲染时，节点出现/消失会自动绑定/清理监听。
 */
export function useHorizontalWheelScroll() {
  const cleanupRef = useRef(null);

  const listRef = useCallback((element) => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (!element) return;

    let target = element.scrollLeft;
    let frame = 0;
    let lastFrameTime = 0;
    let snapTimer = 0;
    let snapSuspended = false;
    const reduceMotion = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

    function suspendSnap() {
      if (snapSuspended || reduceMotion?.matches) return;
      const snapType = window.getComputedStyle(element).scrollSnapType;
      if (!snapType || snapType === "none") return;
      element.style.scrollSnapType = "none";
      snapSuspended = true;
    }

    function resumeSnap() {
      clearTimeout(snapTimer);
      snapTimer = setTimeout(() => {
        if (!snapSuspended) return;
        element.style.scrollSnapType = "";
        snapSuspended = false;
      }, SNAP_RESUME_DELAY);
    }

    function animate(now) {
      const elapsed = lastFrameTime ? Math.min(now - lastFrameTime, 64) : 16.7;
      lastFrameTime = now;
      const remaining = target - element.scrollLeft;
      if (Math.abs(remaining) <= SETTLE_EPSILON) {
        element.scrollLeft = target;
        frame = 0;
        lastFrameTime = 0;
        resumeSnap();
        return;
      }
      const factor = 1 - Math.pow(1 - SMOOTHING, elapsed / 16.7);
      element.scrollLeft += remaining * factor;
      frame = requestAnimationFrame(animate);
    }

    function handleWheel(event) {
      if (event.defaultPrevented) return;
      // ctrl=缩放, shift=浏览器原生横向滚动；其余修饰键保留系统手势语义
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;

      const maxScrollLeft = Math.max(0, element.scrollWidth - element.clientWidth);
      if (maxScrollLeft === 0) return;

      const delta = normalizeWheelDelta(event, element.clientWidth);
      if (delta === 0) return;

      const next = Math.max(0, Math.min(maxScrollLeft, target + delta));
      // 已到边界：不 preventDefault，让页面继续纵向滚动
      if (Math.abs(next - target) < SETTLE_EPSILON) return;

      event.preventDefault();
      target = next;

      if (reduceMotion?.matches) {
        cancelAnimationFrame(frame);
        frame = 0;
        element.scrollLeft = target;
        return;
      }

      suspendSnap();
      if (!frame) lastFrameTime = 0;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(animate);
    }

    function handleScroll() {
      // 滚动条拖拽、触摸滑动、键盘滚动后同步目标，避免下一次滚轮跳回旧位置
      if (!frame) target = element.scrollLeft;
    }

    // React 的 onWheel 是 passive 监听，无法 preventDefault，必须用原生监听
    element.addEventListener("wheel", handleWheel, { passive: false });
    element.addEventListener("scroll", handleScroll, { passive: true });

    cleanupRef.current = () => {
      element.removeEventListener("wheel", handleWheel);
      element.removeEventListener("scroll", handleScroll);
      cancelAnimationFrame(frame);
      clearTimeout(snapTimer);
      if (snapSuspended) element.style.scrollSnapType = "";
    };
  }, []);

  return listRef;
}
