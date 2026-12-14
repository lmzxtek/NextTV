import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  bindDanmakuLoadNotices,
  replaceDanmakuLoader,
  subscribeDanmakuEnabled,
  syncDanmakuSwitch,
} from "./artplayerDanmaku";

function createPlayer() {
  const listeners = new Map();
  const art = {
    notice: { show: "" },
    on(event, callback) {
      listeners.set(event, callback);
    },
    emit(event, value) {
      listeners.get(event)?.(value);
    },
  };
  let danmuku = [];
  const plugin = {
    config(option) {
      danmuku = option.danmuku;
      art.emit("artplayerPluginDanmuku:config", option);
    },
    async load() {
      try {
        const danmus = typeof danmuku === "function" ? await danmuku() : danmuku;
        art.emit("artplayerPluginDanmuku:loaded", danmus);
      } catch (error) {
        art.emit("artplayerPluginDanmuku:error", error);
        throw error;
      }
    },
  };
  bindDanmakuLoadNotices(art);
  return { art, plugin };
}

afterEach(() => mock.restore());

describe("弹幕加载结果提示", () => {
  test("初始化和切集清空弹幕不显示结果提示", async () => {
    const { art, plugin } = createPlayer();
    await plugin.load();
    expect(art.notice.show).toBe("");
    plugin.config({ danmuku: [] });
    await plugin.load();
    expect(art.notice.show).toBe("");
  });

  test("实际弹幕装填成功显示成功提示", async () => {
    const { art, plugin } = createPlayer();
    await replaceDanmakuLoader(plugin, async () => [{ text: "测试弹幕" }]);
    expect(art.notice.show).toBe("弹幕装填成功");
  });

  test("实际加载返回空列表提示手动设置", async () => {
    const { art, plugin } = createPlayer();
    await replaceDanmakuLoader(plugin, async () => []);
    expect(art.notice.show).toBe("弹幕加载失败，请手动设置弹幕");
  });

  test("加载错误显示失败提示并捕获插件抛出的异常", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    const { art, plugin } = createPlayer();
    const error = new Error("请求失败");
    await expect(replaceDanmakuLoader(plugin, async () => { throw error; })).resolves.toBeUndefined();
    expect(art.notice.show).toBe("弹幕加载失败，请手动设置弹幕");
    expect(errors).toHaveBeenCalledWith("弹幕加载失败:", error);
  });

  test("失败后手动重载成功会更新提示", async () => {
    spyOn(console, "error").mockImplementation(() => {});
    const { art, plugin } = createPlayer();
    await replaceDanmakuLoader(plugin, async () => { throw new Error("请求失败"); });
    await replaceDanmakuLoader(plugin, async () => [{ text: "手动弹幕" }]);
    expect(art.notice.show).toBe("弹幕装填成功");
  });
});

describe("弹幕开关状态同步", () => {
  test("同步开关时同时更新设置项视觉与弹幕层显隐", () => {
    const item = { switch: false, tooltip: "已关闭" };
    const states = [];
    const plugin = {
      show: () => states.push("show"),
      hide: () => states.push("hide"),
    };

    syncDanmakuSwitch(item, true, plugin);
    expect(item.switch).toBe(true);
    expect(item.tooltip).toBe("已开启");
    expect(states).toEqual(["show"]);

    syncDanmakuSwitch(item, false, plugin);
    expect(item.switch).toBe(false);
    expect(item.tooltip).toBe("已关闭");
    expect(states).toEqual(["show", "hide"]);
  });

  test("仅在整体开/关翻转时通知，无源时点击不会误判为开启", () => {
    let sources = [{ enabled: false }];
    const listeners = new Set();
    const store = {
      getState: () => ({ danmakuSources: sources }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const changes = [];
    const unsubscribe = subscribeDanmakuEnabled(store, (enabled) => changes.push(enabled));

    sources = [{ enabled: true }];
    listeners.forEach((listener) => listener(store.getState()));
    sources = [{ enabled: true }, { enabled: true }];
    listeners.forEach((listener) => listener(store.getState()));
    sources = [{ enabled: false }];
    listeners.forEach((listener) => listener(store.getState()));

    expect(changes).toEqual([true, false]);
    unsubscribe();
    expect(listeners.size).toBe(0);
  });
});
