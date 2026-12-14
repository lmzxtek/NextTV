import { describe, expect, test } from "bun:test";
import { createAdSkipController } from "./adSkip";

function createArt() {
  return { currentTime: 0, notice: { show: "" } };
}

describe("广告时间区间跳过控制器", () => {
  test("命中区间时 seek 到区间结尾并提示，且只提示一次", () => {
    const controller = createAdSkipController();
    controller.setRanges([
      { start: 30, end: 50 },
      { start: 100, end: 110 },
    ]);
    controller.enable();
    const art = createArt();

    art.currentTime = 31;
    controller.handleTimeUpdate(art);
    expect(art.currentTime).toBe(50);
    expect(art.notice.show).toContain("已跳过广告");

    art.currentTime = 51;
    controller.handleTimeUpdate(art);
    expect(art.currentTime).toBe(51);
  });

  test("未启用时不修改播放进度", () => {
    const controller = createAdSkipController();
    controller.setRanges([{ start: 10, end: 20 }]);
    const art = createArt();
    art.currentTime = 12;

    controller.handleTimeUpdate(art);
    expect(art.currentTime).toBe(12);
  });

  test("HLS.js 改写播放列表后禁用控制器不会误跳正片", () => {
    const controller = createAdSkipController();
    controller.enable();
    controller.setRanges([{ start: 10, end: 20 }]);
    controller.disable();
    const art = createArt();
    art.currentTime = 12;

    controller.handleTimeUpdate(art);
    expect(art.currentTime).toBe(12);
    expect(art.notice.show).toBe("");
  });

  test("忽略非法区间", () => {
    const controller = createAdSkipController();
    controller.setRanges([{ start: 10, end: 5 }, null, { start: 2, end: 4 }]);
    controller.enable();
    expect(controller.getRanges()).toEqual([{ start: 2, end: 4 }]);
  });
});
