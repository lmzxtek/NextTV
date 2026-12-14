"use client";

import {create} from "zustand";
import {persist} from "zustand/middleware";
import {DEFAULT_VIDEO_SOURCES, DEFAULT_DANMAKU_SOURCES} from "../lib/constants";
import {useSubscriptionsStore} from "./useSubscriptionsStore";

/** 广告过滤高级配置默认值（enabled 主开关沿用 blockAdEnabled） */
const DEFAULT_AD_FILTER_SETTINGS = {
  enableDomainRule: true,
  enableHeuristicRule: true,
  minAdDuration: 3,
  maxAdDuration: 120,
  maxConsecutiveAdSegments: 15,
  maxRemovalRatio: 0.35,
  stripDiscontinuity: true,
  customAdDomains: [],
  customSafeDomains: [],
  remoteAdDomains: [],
  remoteSafeDomains: [],
  remoteRulesUrl: "",
  remoteRulesUpdatedAt: 0,
};

/** 将导入/持久化的配置规整为安全可用的结构 */
function normalizeAdFilterSettings(raw) {
  return mergeAdFilterSettings(raw || {});
}

function mergeAdFilterSettings(raw) {
  const base = DEFAULT_AD_FILTER_SETTINGS;
  const num = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const bool = (value, fallback) =>
    typeof value === "boolean" ? value : fallback;
  const list = (value) =>
    Array.isArray(value)
      ? [...new Set(value.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim().toLowerCase()))]
      : [];
  return {
    enableDomainRule: bool(raw.enableDomainRule, base.enableDomainRule),
    enableHeuristicRule: bool(raw.enableHeuristicRule, base.enableHeuristicRule),
    minAdDuration: num(raw.minAdDuration, base.minAdDuration, 0, 600),
    maxAdDuration: num(raw.maxAdDuration, base.maxAdDuration, 1, 3600),
    maxConsecutiveAdSegments: num(
      raw.maxConsecutiveAdSegments,
      base.maxConsecutiveAdSegments,
      1,
      500,
    ),
    maxRemovalRatio: num(raw.maxRemovalRatio, base.maxRemovalRatio, 0.05, 1),
    stripDiscontinuity: bool(raw.stripDiscontinuity, base.stripDiscontinuity),
    customAdDomains: list(raw.customAdDomains),
    customSafeDomains: list(raw.customSafeDomains),
    remoteAdDomains: list(raw.remoteAdDomains),
    remoteSafeDomains: list(raw.remoteSafeDomains),
    remoteRulesUrl:
      typeof raw.remoteRulesUrl === "string" ? raw.remoteRulesUrl.trim() : "",
    remoteRulesUpdatedAt: num(
      raw.remoteRulesUpdatedAt,
      base.remoteRulesUpdatedAt,
      0,
      Number.MAX_SAFE_INTEGER,
    ),
  };
}

export const useSettingsStore = create(
  persist(
    (set, get) => ({
      videoSources: DEFAULT_VIDEO_SOURCES,
      danmakuSources: DEFAULT_DANMAKU_SOURCES,

      // 播放器配置：默认开启广告过滤、关闭弹幕
      blockAdEnabled: true,
      skipConfig: {enable: false, intro_time: 0, outro_time: 0},
      adFilterConfig: DEFAULT_AD_FILTER_SETTINGS,

      // 豆瓣配置
      doubanProxy: "https://movie.douban.cmliussss.com",
      doubanImageProxy: "img.doubanio.cmliussss.com",

      // 设置去广告开关
      setBlockAdEnabled: (enabled) => set({blockAdEnabled: enabled}),

      // 设置跳过配置
      setSkipConfig: (config) => set({skipConfig: config}),

      // 广告过滤高级配置：局部更新并做类型规整
      setAdFilterConfig: (patch) =>
        set((state) => ({
          adFilterConfig: normalizeAdFilterSettings({
            ...state.adFilterConfig,
            ...patch,
          }),
        })),

      // 直接替换自定义规则（设置页文本域使用）
      setAdFilterRules: ({adDomains, safeDomains}) =>
        set((state) => ({
          adFilterConfig: normalizeAdFilterSettings({
            ...state.adFilterConfig,
            customAdDomains: adDomains,
            customSafeDomains: safeDomains,
          }),
        })),

      // 恢复默认高级配置（不影响主开关 blockAdEnabled）
      resetAdFilterConfig: () =>
        set({adFilterConfig: {...DEFAULT_AD_FILTER_SETTINGS}}),

      /**
       * 从远程 URL 拉取规则（JSON: {adDomains:[], safeDomains:[]}）。
       * 失败不会影响现有规则，仅记录日志并返回结果供 UI 提示。
       */
      refreshAdFilterRules: async () => {
        const url = get().adFilterConfig.remoteRulesUrl;
        if (!url || !/^https?:\/\//i.test(url)) {
          return {ok: false, reason: "invalid-url"};
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const response = await fetch(url, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          const toList = (value) =>
            Array.isArray(value)
              ? value
                .filter((item) => typeof item === "string" && item.trim())
                .map((item) => item.trim().toLowerCase())
              : [];
          const remoteAdDomains = toList(
            data.adDomains ?? data.adDomainPatterns ?? data.ad_domain_patterns,
          );
          const remoteSafeDomains = toList(
            data.safeDomains ?? data.safe_domains,
          );
          if (!remoteAdDomains.length && !remoteSafeDomains.length) {
            throw new Error("远程规则为空");
          }
          set((state) => ({
            adFilterConfig: {
              ...state.adFilterConfig,
              remoteAdDomains,
              remoteSafeDomains,
              remoteRulesUpdatedAt: Date.now(),
            },
          }));
          console.log("[adFilter] 远程规则更新成功", {
            url,
            adDomains: remoteAdDomains.length,
            safeDomains: remoteSafeDomains.length,
          });
          return {
            ok: true,
            adDomains: remoteAdDomains.length,
            safeDomains: remoteSafeDomains.length,
          };
        } catch (error) {
          console.warn("[adFilter] 远程规则更新失败:", error?.message || error);
          return {ok: false, reason: error?.message || "unknown"};
        } finally {
          clearTimeout(timer);
        }
      },

      // 一键开关所有弹幕源
      setAllDanmakuSourcesEnabled: (enabled) =>
        set((state) => ({
          danmakuSources: state.danmakuSources.map((source) => ({
            ...source,
            enabled,
          })),
        })),

      // 检查是否有启用的弹幕源
      hasEnabledDanmakuSources: () => {
        const state = get();
        return state.danmakuSources.some((source) => source.enabled);
      },

      // 设置豆瓣代理
      setDoubanProxy: (url) => set({doubanProxy: url}),
      setDoubanImageProxy: (url) => set({doubanImageProxy: url}),

      toggleSource: (id, type) =>
        set((state) => {
          const key = type === "video" ? "videoSources" : "danmakuSources";
          return {
            [key]: state[key].map((source) =>
              source.id === id ? {...source, enabled: !source.enabled} : source,
            ),
          };
        }),

      addSource: (source, type) =>
        set((state) => {
          const key = type === "video" ? "videoSources" : "danmakuSources";
          const newSource = {
            ...source,
            id: Date.now().toString(),
            // 弹幕默认关闭：新增弹幕源后需手动启用；视频源仍默认启用
            enabled: type === "video",
          };
          return {
            [key]: [...state[key], newSource],
          };
        }),

      updateSource: (id, updatedData, type) =>
        set((state) => {
          const key = type === "video" ? "videoSources" : "danmakuSources";
          return {
            [key]: state[key].map((source) =>
              source.id === id ? {...source, ...updatedData} : source,
            ),
          };
        }),

      removeSource: (id, type) =>
        set((state) => {
          const key = type === "video" ? "videoSources" : "danmakuSources";
          return {
            [key]: state[key].filter((source) => source.id !== id),
          };
        }),

      setVideoSources: (videoSources) => set({videoSources}),

      clearAllVideoSources: () => {
        const previousSources = get().videoSources;
        if (!Array.isArray(previousSources)) {
          throw new TypeError("视频源数据格式异常");
        }
        if (previousSources.length === 0) return 0;

        try {
          set({videoSources: []});
          useSubscriptionsStore.getState().invalidateChecksForSourceChanges();
          return previousSources.length;
        } catch (error) {
          try {
            set({videoSources: previousSources});
          } catch {
            // Keep the original failure and show a generic message in the UI.
          }
          throw error;
        }
      },

      moveSource: (id, direction, type) =>
        set((state) => {
          const key = type === "video" ? "videoSources" : "danmakuSources";
          const sources = [...state[key]];
          const index = sources.findIndex((s) => s.id === id);

          if (index === -1) return state;

          const newIndex = direction === "up" ? index - 1 : index + 1;

          if (newIndex < 0 || newIndex >= sources.length) return state;

          [sources[index], sources[newIndex]] = [
            sources[newIndex],
            sources[index],
          ];

          return {[key]: sources};
        }),

      resetToDefaults: (type) =>
        set((state) => {
          if (type === "video") {
            useSubscriptionsStore.getState().clearAppliedSnapshots();
            return {videoSources: DEFAULT_VIDEO_SOURCES};
          } else if (type === "danmaku") {
            return {danmakuSources: DEFAULT_DANMAKU_SOURCES};
          } else {
            useSubscriptionsStore.getState().clearAppliedSnapshots();
            return {
              videoSources: DEFAULT_VIDEO_SOURCES,
              danmakuSources: DEFAULT_DANMAKU_SOURCES,
            };
          }
        }),

      exportSettings: () => {
        const state = get();
        const subscriptions = useSubscriptionsStore.getState().exportSubscriptions();
        return {
          videoSources: state.videoSources,
          danmakuSources: state.danmakuSources,
          subscriptions,
          blockAdEnabled: state.blockAdEnabled,
          adFilterConfig: state.adFilterConfig,
          exportDate: new Date().toISOString(),
        };
      },

      importSettings: (data) =>
        set(() => {
          let videoSources = DEFAULT_VIDEO_SOURCES;
          if (Array.isArray(data.videoSources)) {
            videoSources = data.videoSources
              .map((source, index) => ({
                id: source.id || Date.now().toString() + index,
                name: source.name || source.Name || "",
                key: source.key || source.Key || "",
                url: source.url || source.URL || "",
                description: source.description || source.Description || "",
                enabled: source.enabled !== undefined ? source.enabled !== false : true,
                type: "video",
                ...(source.subscriptionId ? {subscriptionId: source.subscriptionId} : {}),
                ...(source.sourceKey ? {sourceKey: source.sourceKey} : {}),
              }))
              .filter((s) => s.name && s.url);
          }

          let danmakuSources = [];
          if (
            Array.isArray(data.danmakuSources) &&
            data.danmakuSources.length > 0
          ) {
            const source = data.danmakuSources[0]; // Only keep the first one
            if (source.name || source.url) {
              danmakuSources = [
                {
                  id: Date.now().toString() + "d",
                  name: source.name || source.Name || "",
                  url: source.url || source.URL || "",
                  // 导入配置后弹幕仍保持关闭，需用户显式启用
                  enabled: false,
                  type: "danmaku",
                },
              ];
            }
          }

          if (Array.isArray(data.subscriptions)) {
            useSubscriptionsStore.getState().importSubscriptions(data.subscriptions);
          } else {
            useSubscriptionsStore.getState().clearAppliedSnapshots();
          }

          return {
            videoSources:
              videoSources.length > 0 ? videoSources : DEFAULT_VIDEO_SOURCES,
            danmakuSources,
            ...(typeof data.blockAdEnabled === "boolean"
              ? {blockAdEnabled: data.blockAdEnabled}
              : {}),
            ...(data.adFilterConfig
              ? {
                  adFilterConfig: normalizeAdFilterSettings(
                    data.adFilterConfig,
                  ),
                }
              : {}),
          };
        }),
    }),
    {
      name: "nexttv-settings",
      version: 1,
      // v0 存量用户持久化的 blockAdEnabled 多为 false，升级时一次性默认开启；
      // 用户之后仍可自行关闭并按新值持久化。
      migrate: (persistedState, version) => {
        const state = persistedState || {};
        if (version < 1) return {...state, blockAdEnabled: true};
        return state;
      },
    },
  ),
);
