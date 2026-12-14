import { formatTime } from "@/lib/util";

/**
 * 播放层面的广告跳过高控制器。
 *
 * HLS.js 场景下广告分段已从播放列表中移除，本控制器默认不启用；
 * 在原生 HLS（iOS Safari 等）或播放列表无法改写时，用 adFilter 给出的
 * 原始时间轴区间按 currentTime 跳过广告，确保“检测结果真正作用到播放”。
 */
export function createAdSkipController() {
  let ranges = [];
  let activeRange = null;
  let enabled = false;

  const normalize = (next) =>
    (Array.isArray(next) ? next : [])
      .filter(
        (range) =>
          range &&
          Number.isFinite(range.start) &&
          Number.isFinite(range.end) &&
          range.end > range.start,
      )
      .map((range) => ({ start: range.start, end: range.end }))
      .sort((a, b) => a.start - b.start);

  return {
    setRanges(next) {
      ranges = normalize(next);
      activeRange = null;
    },
    getRanges() {
      return ranges;
    },
    enable() {
      enabled = true;
      activeRange = null;
    },
    disable() {
      enabled = false;
      activeRange = null;
    },
    isEnabled() {
      return enabled;
    },
    /**
     * 在 video:timeupdate 中调用。命中广告区间时直接 seek 到区间结尾，
     * 并用播放器气泡告知用户。
     */
    handleTimeUpdate(art) {
      if (!enabled || !ranges.length || !art) return;
      const current = art.currentTime || 0;
      const hit = ranges.find(
        (range) => current >= range.start - 0.3 && current < range.end - 0.3,
      );
      if (!hit) {
        activeRange = null;
        return;
      }
      if (activeRange === hit) return;
      activeRange = hit;
      const duration = hit.end - hit.start;
      art.currentTime = hit.end;
      art.notice.show = `🛡️ 已跳过广告（约 ${formatTime(Math.round(duration))}）`;
    },
  };
}
