// 自定义 HLS 加载器单独成文件，避免 lib/util 的轻量工具函数把 hls.js 带进非播放页面的包里
import Hls from "hls.js";
import { useSettingsStore } from "@/store/useSettingsStore";
import { filterM3U8, mergeAdFilterConfig } from "@/lib/adFilter";

/** 过滤结果订阅者：播放器 hook 注册后用 ArtPlayer notice 展示气泡 */
const resultListeners = new Set();

/**
 * 订阅广告过滤结果。
 * @returns 取消订阅函数
 */
export function onAdFilterResult(listener) {
  if (typeof listener !== "function") return () => {};
  resultListeners.add(listener);
  return () => resultListeners.delete(listener);
}

function notifyAdFilterResult(result) {
  if (!result?.changed || !result.adsRemoved) return;
  resultListeners.forEach((listener) => {
    try {
      listener(result);
    } catch (error) {
      console.warn("[adFilter] 过滤结果通知失败:", error);
    }
  });
}

/** 每次请求时读取最新配置，避免设置变更需要刷新页面才生效 */
function buildRuntimeConfig() {
  const { blockAdEnabled, adFilterConfig } = useSettingsStore.getState();
  return mergeAdFilterConfig({ ...adFilterConfig, enabled: blockAdEnabled });
}

export class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
  constructor(config) {
    super(config);
    const load = this.load.bind(this);
    this.load = function (context, config, callbacks) {
      // 拦截 manifest 和 level 请求
      if (context.type === "manifest" || context.type === "level") {
        const onSuccess = callbacks.onSuccess;
        callbacks.onSuccess = function (response, stats, context) {
          if (response.data && typeof response.data === "string") {
            try {
              const result = filterM3U8(response.data, buildRuntimeConfig());
              if (result.changed) {
                response.data = result.filtered;
                if (result.adsRemoved > 0) {
                  // 与项目现有日志机制一致，统一使用 console
                  console.log("[adFilter] 已成功过滤广告片段", {
                    count: result.adsRemoved,
                    duration: result.adsDuration.toFixed(1),
                    strategy: result.heuristic ? "分组启发式" : "域名规则",
                  });
                  notifyAdFilterResult(result);
                }
              }
            } catch (error) {
              // 过滤失败不能影响播放，回退到原始播放列表
              console.warn("[adFilter] 过滤失败，已使用原始播放列表:", error);
            }
          }
          return onSuccess(response, stats, context, null);
        };
      }
      // 执行原始 load 方法
      load(context, config, callbacks);
    };
  }
}
