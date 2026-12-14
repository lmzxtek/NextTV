import { afterEach, describe, expect, mock, test } from "bun:test";
import { copyTextToClipboard } from "./util";

const originalClipboard = Object.getOwnPropertyDescriptor(
  globalThis.navigator,
  "clipboard",
);

afterEach(() => {
  if (originalClipboard) {
    Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
  } else {
    delete globalThis.navigator.clipboard;
  }
  mock.restore();
});

describe("copyTextToClipboard", () => {
  test("通过 Clipboard API 复制完整链接", async () => {
    const writeText = mock(() => Promise.resolve());
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const url = "https://cdn.example.com/path/video.m3u8?token=abc";
    expect(await copyTextToClipboard(url)).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(url);
  });

  test("空链接直接返回失败且不调用剪贴板", async () => {
    const writeText = mock(() => Promise.resolve());
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    expect(await copyTextToClipboard("")).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});
