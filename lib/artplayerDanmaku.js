/**
 * artplayer-plugin-danmuku compares config changes with JSON.stringify.
 * Function loaders stringify to undefined, so switching one loader function
 * to another can be ignored. Clear with an array first to force the update.
 */
export async function replaceDanmakuLoader(danmakuPlugin, loader) {
  if (!danmakuPlugin) return;

  try {
    danmakuPlugin.config({ danmuku: [] });
    await danmakuPlugin.load();

    danmakuPlugin.config({ danmuku: loader });
    await danmakuPlugin.load();
  } catch (error) {
    // 插件已通过 error 事件显示提示，捕获 load 的拒绝以免产生未处理异常。
    console.error("弹幕加载失败:", error);
  }
}

/**
 * 把弹幕开关的实际状态即时同步到 ArtPlayer 设置项与弹幕层。
 *
 * ArtPlayer 的 setting item 上 switch / tooltip 是带 setter 的属性，
 * 直接赋值即可更新对应 DOM，不需要重建设置面板（重建会丢失展开状态）。
 */
export function syncDanmakuSwitch(item, enabled, danmakuPlugin) {
  if (item) {
    item.switch = enabled;
    item.tooltip = enabled ? "已开启" : "已关闭";
  }
  if (danmakuPlugin) {
    if (enabled) {
      danmakuPlugin.show();
    } else {
      danmakuPlugin.hide();
    }
  }
}

/**
 * 订阅弹幕源启用状态的变化，只在“整体开/关”翻转时回调。
 * 这样播放器开关可与设置页、导入配置等外部改动保持同步。
 */
export function subscribeDanmakuEnabled(store, onChange) {
  let previous = store.getState().danmakuSources.some((source) => source.enabled);
  return store.subscribe((state) => {
    const enabled = state.danmakuSources.some((source) => source.enabled);
    if (enabled === previous) return;
    previous = enabled;
    onChange(enabled);
  });
}

export function bindDanmakuLoadNotices(art) {
  let isSourceLoad = false;

  art.on("artplayerPluginDanmuku:config", (option) => {
    // 空数组用于初始化和切集清空，不应触发加载结果提示。
    isSourceLoad = typeof option.danmuku === "function";
  });

  art.on("artplayerPluginDanmuku:loaded", (danmus) => {
    if (!isSourceLoad) return;

    art.notice.show = danmus.length > 0
      ? "弹幕装填成功"
      : "弹幕加载失败，请手动设置弹幕";
  });

  art.on("artplayerPluginDanmuku:error", () => {
    art.notice.show = "弹幕加载失败，请手动设置弹幕";
  });
}
