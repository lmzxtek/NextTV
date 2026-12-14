/**
 * M3U8 广告过滤引擎
 *
 * 核心算法参考 DecoTV 的 src/lib/ad-filter.ts（其算法移植自 dongguatv
 * ad-filter v3.1），并借鉴 webhtv/webhtv 的保守跳过思路：差异映射时
 * 不合并跨 DISCONTINUITY 的块、不自动跳过超长块、毫秒边界向内取整。
 * 把 M3U8 按 #EXT-X-DISCONTINUITY 切分为若干分组，
 * 识别“主内容组”（时长最长的分组），将其余时长较短、分段较少的分组
 * 判定为广告；同时叠加广告/白名单域名规则，并加入误杀保护。
 *
 * 本模块刻意保持为纯 JS、零依赖，不引入 hls.js，便于在播放器页面之外
 * 单测与复用。配置可由“内置规则 + 远程规则 + 用户自定义规则”合并而成。
 */

/** 单次处理的播放列表体积上限，防止超大列表阻塞主线程 */
export const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;

/** 强制判定为广告的域名片段：命中后无视白名单 */
export const FORCE_AD_DOMAIN_PATTERNS = [
  "ffzyad",
  "vip.ffzyad.com",
  "bytegoofy.com",
  "mimg.0c1q0l.cn",
  "mc.usihnbcq.cn",
  "wan.51img1.com",
  "iqiyi.hbuioo.com",
  "casino",
  "macau",
  "aomen",
  "gambling",
  "bet365",
  "1xbet",
  "188bet",
  "22bet",
  "bookmaker",
  "sportsbook",
];

/** 默认广告域名规则（子串匹配，忽略大小写） */
export const DEFAULT_AD_DOMAIN_PATTERNS = [
  "doubleclick",
  "googlesyndication",
  "googleadservices",
  "adsystem",
  "adservice",
  "baidu.com/adm",
  "pos.baidu.com",
  "cpro.baidu",
  "eclick.baidu",
  "baidustatic.com/adm",
  "gdt.qq.com",
  "l.qq.com",
  "e.qq.com",
  "adsmind.gdtimg",
  "tanx.com",
  "alimama.com",
  "mmstat.com",
  "atanx.alicdn",
  "ykad.",
  "ykimg.com/material",
  "iusmob.",
  "pangle.",
  "pangolin.",
  "bytedance.com/ad",
  "oceanengine.",
  "csjad.",
  "iqiyiad.",
  "iqiyi.com/cupid",
  "cupid.iqiyi",
  "mgtvad.",
  "admaster.",
  "miaozhen.",
  "adcdn.",
  "ad-cdn.",
  "/ad/",
  "/ads/",
  "advert",
  "adsrv",
  "adpush",
  "adx.",
  "dsp.",
  "rtb.",
  "ssp.",
  "tracking",
  "analytics",
  "commercial",
  "insert.",
  "preroll",
  "midroll",
  "postroll",
  "vip.ffzyad.com",
  ...FORCE_AD_DOMAIN_PATTERNS,
];

/** 默认白名单：命中后不再按广告域名规则处理（强制广告规则除外） */
export const DEFAULT_SAFE_DOMAINS = [
  "hhuus.com",
  "bvvvvvvvvv1f.com",
  "play-cdn",
  "modujx",
  "ffzy",
  "sdzy",
  "wujin",
  "heimuer",
  "lzizy",
  "alicdn.com",
  "aliyuncs.com",
  "aliyun",
  "qcloud",
  "myqcloud.com",
  "ksyun",
  "ks-cdn",
  "huaweicloud",
  "hwcdn",
  "baidubce",
  "bcebos.com",
  "cdn.bcebos",
  "cdn.jsdelivr",
  "bootcdn",
  "staticfile",
  "unpkg",
  "cdnjs",
];

/**
 * 结构化广告规则：按主机名 / 路径 / 查询参数 / 文件名分别匹配，
 * 避免把正片 URL 中偶然出现的 "ad" 子串（如 download、loading）误判为广告。
 */
export const DEFAULT_AD_HOST_PATTERNS = [
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "adservice.google.com",
  "adnxs.com",
  "rubiconproject.com",
  "openx.net",
  "pubmatic.com",
  "criteo.com",
  "taboola.com",
  "outbrain.com",
  "exoclick.com",
  "adcolony.com",
  "applovin.com",
  "unityads.com",
  "vungle.com",
  "chartboost.com",
  "adsmind.gdtimg.com",
  "iqiyiad.com",
  "mgtvad.com",
  "pangle.io",
  "pangolin.com",
  "oceanengine.com",
];

/** 路径中出现这些片段时视为广告资源（忽略大小写） */
export const AD_PATH_PATTERN_SOURCE =
  "(?:^|/)(?:ad(?:s|vert|vertisement)?|sponsor|preroll|midroll|postroll|bumper|interstitial|vast|vmap|ima|adunit|adtag|clicktrack|impression|tracking|analytics|beacon)(?:[/_]|$)";

/** 查询参数中的广告投放/追踪标识 */
export const AD_QUERY_PATTERN_SOURCE =
  "(?:^|[?&])(?:ad|adid|adunit|adtag|ad_zone|zoneid|vast|vmap|impression|clickid|cmp|tracking|analytics|beacon|pix)(?:=|$)";

/** 常见广告分片命名；刻意不含裸 ad- 前缀，以免误伤普通分片 */
export const AD_SEGMENT_NAME_PATTERN_SOURCE =
  "(?:^|[/_-])(?:ads|advert|advertisement|preroll|midroll|postroll|bumper|interstitial|adunit|adtag)[-_]?\\d*(?:\\.[a-z0-9]+)?$";

/**
 * 默认配置。enableDomainRule / enableHeuristicRule 可在设置页单独关闭，
 * 便于在误杀场景下只保留其中一种匹配方式。
 */
export const DEFAULT_AD_FILTER_CONFIG = {
  enabled: true,
  enableDomainRule: true,
  enableHeuristicRule: true,
  /** 按主机名/路径/参数/文件名做结构化匹配，比整串 includes 更精准 */
  enableStructuredRules: true,
  minAdDuration: 3,
  maxAdDuration: 120,
  maxConsecutiveAdSegments: 15,
  /** 时间跳过时单个广告块超过该秒数则保留，避免长正片变成不可跳转区间 */
  maxAutoSkipDuration: 120,
  /**
   * 与最长分组时长之比达到该值的分组视为主内容，不参与广告判定。
   * 正片常被拆成多个等长 discontinuity 分组，此阈值可避免误删后半段。
   */
  mainContentMinRatio: 0.5,
  /** 误杀保护：启发式删除时长占比超过该值时回退到仅域名规则 */
  maxRemovalRatio: 0.35,
  /** 长视频（>=10min）误杀保护：过滤后剩余时长占比下限 */
  minRemainingRatio: 0.5,
  /** 兼容原有行为：移除残留的 #EXT-X-DISCONTINUITY 标记 */
  stripDiscontinuity: true,
  adDomainPatterns: DEFAULT_AD_DOMAIN_PATTERNS,
  adHostPatterns: DEFAULT_AD_HOST_PATTERNS,
  safeDomains: DEFAULT_SAFE_DOMAINS,
  forceAdDomains: FORCE_AD_DOMAIN_PATTERNS,
  /** 以下由 store 合并注入，默认值留空 */
  customAdDomains: [],
  customSafeDomains: [],
  remoteAdDomains: [],
  remoteSafeDomains: [],
  remoteForceAdDomains: [],
};

const MAX_HEURISTIC_REMOVAL_RATIO = 0.35;
const MIN_LONG_FORM_DURATION = 10 * 60;
const MIN_LONG_FORM_REMAINING_RATIO = 0.5;

/** 将数组配置规整为去空、去重、小写的字符串数组 */
function normalizePatternList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const pattern = item.trim().toLowerCase();
    if (!pattern || seen.has(pattern)) continue;
    seen.add(pattern);
    result.push(pattern);
  }
  return result;
}

const MERGED_CONFIG_CACHE_MAX = 16;
const mergedConfigCache = new Map();

function configCacheKey(override) {
  try {
    return JSON.stringify(override, Object.keys(override).sort());
  } catch {
    return "";
  }
}

function cachePut(map, key, value, limit) {
  if (!key) return value;
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
  return value;
}

/**
 * 合并配置为运行时使用的完整规则集。
 * 覆盖顺序：内置规则 < 远程规则 < 用户自定义规则；
 * 白名单同理，用户可补充自己的安全域名。
 * 结果按输入缓存：HLS 每次 level 请求都会调用，避免重复合并与编译规则。
 */
export function mergeAdFilterConfig(override = {}) {
  const key = configCacheKey(override);
  const cached = mergedConfigCache.get(key);
  if (cached) return cached;

  const base = DEFAULT_AD_FILTER_CONFIG;
  const num = (value, fallback, min, max) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  const bool = (value, fallback) =>
    typeof value === "boolean" ? value : fallback;

  const adPatterns = normalizePatternList([
    ...(Array.isArray(override.adDomainPatterns)
      ? override.adDomainPatterns
      : base.adDomainPatterns),
    ...(override.remoteAdDomains || []),
    ...(override.customAdDomains || []),
  ]);
  const safePatterns = normalizePatternList([
    ...(Array.isArray(override.safeDomains)
      ? override.safeDomains
      : base.safeDomains),
    ...(override.remoteSafeDomains || []),
    ...(override.customSafeDomains || []),
  ]);
  const forcePatterns = normalizePatternList([
    ...(Array.isArray(override.forceAdDomains)
      ? override.forceAdDomains
      : base.forceAdDomains),
    ...(override.remoteForceAdDomains || []),
  ]);

  const result = {
    ...base,
    enabled: bool(override.enabled, base.enabled),
    enableDomainRule: bool(override.enableDomainRule, base.enableDomainRule),
    enableHeuristicRule: bool(
      override.enableHeuristicRule,
      base.enableHeuristicRule,
    ),
    enableStructuredRules: bool(
      override.enableStructuredRules,
      base.enableStructuredRules,
    ),
    stripDiscontinuity: bool(
      override.stripDiscontinuity,
      base.stripDiscontinuity,
    ),
    minAdDuration: num(override.minAdDuration, base.minAdDuration, 0, 600),
    maxAdDuration: num(override.maxAdDuration, base.maxAdDuration, 1, 3600),
    maxConsecutiveAdSegments: num(
      override.maxConsecutiveAdSegments,
      base.maxConsecutiveAdSegments,
      1,
      500,
    ),
    maxAutoSkipDuration: num(
      override.maxAutoSkipDuration,
      base.maxAutoSkipDuration,
      0,
      3600,
    ),
    mainContentMinRatio: num(
      override.mainContentMinRatio,
      base.mainContentMinRatio,
      0.1,
      1,
    ),
    maxRemovalRatio: num(
      override.maxRemovalRatio,
      base.maxRemovalRatio,
      0.05,
      1,
    ),
    minRemainingRatio: num(
      override.minRemainingRatio,
      base.minRemainingRatio,
      0.1,
      1,
    ),
    adDomainPatterns: adPatterns,
    adHostPatterns: normalizePatternList(
      Array.isArray(override.adHostPatterns)
        ? override.adHostPatterns
        : base.adHostPatterns,
    ),
    safeDomains: safePatterns,
    forceAdDomains: forcePatterns,
    customAdDomains: normalizePatternList(override.customAdDomains),
    customSafeDomains: normalizePatternList(override.customSafeDomains),
    remoteAdDomains: normalizePatternList(override.remoteAdDomains),
    remoteSafeDomains: normalizePatternList(override.remoteSafeDomains),
    remoteForceAdDomains: normalizePatternList(override.remoteForceAdDomains),
  };

  return cachePut(mergedConfigCache, key, result, MERGED_CONFIG_CACHE_MAX);
}

/** 轻量内容签名，用于气泡提示去重（采样哈希，避免整串遍历开销） */
export function computeContentSignature(content) {
  if (typeof content !== "string" || !content) return "";
  let hash = 2166136261;
  const step = 16;
  for (let i = 0; i < content.length; i += step) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= content.length;
  hash = Math.imul(hash, 16777619);
  return (hash >>> 0).toString(36);
}

/**
 * 过滤结果缓存键：双哈希 + 长度，避免同一播放列表被重复解析。
 * 直播列表每次刷新内容都会变化， naturally miss。
 */
function computeContentCacheKey(content) {
  let a = 2166136261;
  let b = 0x9e3779b9;
  for (let i = 0; i < content.length; i++) {
    const code = content.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b + code, 2246822519);
  }
  return `${content.length}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/** 统计播放列表的分段数与总时长，用于误杀判断 */
export function getPlaylistMediaStats(content) {
  if (typeof content !== "string") return { segmentCount: 0, totalDuration: 0 };
  const durations = Array.from(content.matchAll(/^#EXTINF:([\d.]+)/gim))
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value) && value > 0);
  return {
    segmentCount: durations.length,
    totalDuration: durations.reduce((sum, value) => sum + value, 0),
  };
}

/**
 * 过滤结果异常保护：若过滤后分段数/时长骤降，说明可能误杀正片，
 * 此时应放弃本次过滤结果，回退到原始播放列表。
 */
export function shouldBypassFilteredPlaylist(original, filtered, config = {}) {
  const before = getPlaylistMediaStats(original);
  const after = getPlaylistMediaStats(filtered);
  if (before.segmentCount < 8 || before.totalDuration < 300) return false;
  if (after.segmentCount === 0 || after.totalDuration === 0) return true;
  const segmentRatio = after.segmentCount / before.segmentCount;
  const durationRatio = after.totalDuration / before.totalDuration;
  const minSegmentRatio = numFromConfig(config.minRemainingRatio, 0.5);
  const minDurationRatio = Math.min(
    minSegmentRatio,
    numFromConfig(config.minRemainingRatio, 0.5) + 0.1,
  );
  return segmentRatio < minSegmentRatio || durationRatio < minDurationRatio;
}

/**
 * 精确判断 DISCONTINUITY 标签，避免把 #EXT-X-DISCONTINUITY-SEQUENCE
 * 这一合法 HLS 标签当作广告分隔符误删。
 */
function isDiscontinuityTag(line) {
  if (typeof line !== "string") return false;
  const trimmed = line.trim();
  return (
    trimmed === "#EXT-X-DISCONTINUITY" ||
    /^#EXT-X-DISCONTINUITY\s*:/.test(trimmed)
  );
}

function numFromConfig(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 拆分 URL，保证主机名/路径/查询参数规则各司其职，减少子串误判 */
function parseUrlParts(url) {
  try {
    const parsed = new URL(url, "https://nexttv.invalid/");
    return {
      host: parsed.hostname.toLowerCase(),
      path: parsed.pathname.toLowerCase(),
      query: parsed.search.toLowerCase(),
    };
  } catch {
    const lower = String(url).toLowerCase();
    const match = lower.match(/^(?:[a-z][a-z\d+.-]*:)?\/\/([^/?#]+)([^?#]*)([?][^#]*)?/);
    if (match) {
      return {
        host: match[1].split("@").pop().split(":")[0],
        path: (match[2] || "/").toLowerCase(),
        query: (match[3] || "").toLowerCase(),
      };
    }
    const question = lower.indexOf("?");
    return {
      host: "",
      path: question >= 0 ? lower.slice(0, question) : lower,
      query: question >= 0 ? lower.slice(question) : "",
    };
  }
}

// 以配置对象身份缓存：mergeAdFilterConfig 已对相同输入返回同一对象，
// 编译一次后每个分片只做集合查找与少量正则测试。
const compiledRuleCache = new WeakMap();

/** 把规则编译一次并缓存；分段匹配时只做集合查找与少量正则测试 */
function compileAdRules(config) {
  const cached = compiledRuleCache.get(config);
  if (cached) return cached;

  const force = normalizePatternList(config.forceAdDomains);
  const safe = normalizePatternList(config.safeDomains);
  const domains = normalizePatternList(config.adDomainPatterns);
  const hosts = normalizePatternList(config.adHostPatterns);
  const pathRule = new RegExp(AD_PATH_PATTERN_SOURCE, "i");
  const queryRule = new RegExp(AD_QUERY_PATTERN_SOURCE, "i");
  const nameRule = new RegExp(AD_SEGMENT_NAME_PATTERN_SOURCE, "i");

  const rules = (url) => {
    if (!url) return false;
    const lower = String(url).toLowerCase();
    // 强制广告 > 白名单 > 传统子串（兼容用户自定义规则）> 结构化规则
    for (const pattern of force) if (lower.includes(pattern)) return true;
    for (const pattern of safe) if (lower.includes(pattern)) return false;
    for (const pattern of domains) if (lower.includes(pattern)) return true;
    if (!config.enableStructuredRules) return false;

    const { host, path, query } = parseUrlParts(url);
    for (const pattern of hosts) {
      if (host === pattern || host.endsWith(`.${pattern}`)) return true;
    }
    return pathRule.test(path) || queryRule.test(query) || nameRule.test(path);
  };

  compiledRuleCache.set(config, rules);
  return rules;
}

function isAdDomain(url, config) {
  return compileAdRules(config)(url);
}

function parseM3U8(content, config) {
  const lines = content.split("\n").map((line) => line.trim());
  const segments = [];
  let currentSegment = null;
  let discontinuityCount = 0;
  let currentDiscontinuityGroup = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isDiscontinuityTag(line)) {
      discontinuityCount++;
      currentDiscontinuityGroup = discontinuityCount;
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const match = line.match(/#EXTINF:([\d.]+)/);
      currentSegment = {
        duration: match ? parseFloat(match[1]) : 0,
        discontinuityGroup: currentDiscontinuityGroup,
        lineIndex: i,
        url: "",
        urlLineIndex: -1,
        isAdDomain: false,
      };
      continue;
    }
    if (currentSegment && line && !line.startsWith("#")) {
      currentSegment.url = line;
      currentSegment.urlLineIndex = i;
      currentSegment.isAdDomain =
        config.enableDomainRule && isAdDomain(line, config);
      segments.push(currentSegment);
      currentSegment = null;
    }
  }

  return {
    lines,
    segments,
    discontinuityCount,
    totalDuration: segments.reduce((sum, seg) => sum + seg.duration, 0),
  };
}

/** 基于域名规则直接命中的广告分段索引 */
function detectDomainAdSegments(segments) {
  const indices = new Set();
  segments.forEach((seg, idx) => {
    if (seg.isAdDomain) indices.add(idx);
  });
  return indices;
}

/**
 * 识别行业标准 SCTE-35 广告标记（兼容旧版 filterAdsFromM3U8 的能力）：
 * #EXT-X-CUE-OUT / #EXT-X-CUE-OUT-CONT / #EXT-X-DATERANGE(SCTE35)
 * / #EXT-X-SCTE35 / #EXT-OATCLS-SCTE35 到 #EXT-X-CUE-IN 之间为广告块。
 */
function getScteMarker(line) {
  const upper = line.toUpperCase();
  if (upper.startsWith("#EXT-X-CUE-IN")) return "in";
  if (upper.startsWith("#EXT-X-CUE-OUT")) return "out";
  if (
    upper.startsWith("#EXT-X-SCTE35") ||
    upper.startsWith("#EXT-OATCLS-SCTE35")
  ) {
    return "out";
  }
  if (upper.startsWith("#EXT-X-DATERANGE") && upper.includes("SCTE35")) {
    return upper.includes("SCTE35-IN") ? "in" : "out";
  }
  return null;
}

/** 返回 SCTE-35 广告块内的分段索引，以及需要一并移除的标记行索引 */
function detectCueAdSegments(parsed) {
  const adIndices = new Set();
  const markerLines = new Set();
  const segmentByInfLine = new Map();
  parsed.segments.forEach((seg, idx) => {
    segmentByInfLine.set(seg.lineIndex, idx);
  });

  let inAdBlock = false;
  let pending = new Set();
  const flush = () => {
    pending.forEach((infLine) => {
      const idx = segmentByInfLine.get(infLine);
      if (idx !== undefined) adIndices.add(idx);
    });
    pending.clear();
  };

  for (let i = 0; i < parsed.lines.length; i++) {
    const line = parsed.lines[i];
    const marker = getScteMarker(line);
    if (marker === "out") {
      inAdBlock = true;
      markerLines.add(i);
      continue;
    }
    if (marker === "in") {
      flush();
      inAdBlock = false;
      markerLines.add(i);
      continue;
    }
    if (inAdBlock && line.startsWith("#EXTINF:")) pending.add(i);
  }
  // 未闭合的广告块：沿用旧实现，一直处理到播放列表结束
  flush();

  return { adIndices, markerLines };
}

/**
 * 基于 DISCONTINUITY 分组的启发式识别：
 * 时长最长的分组视为主内容，其余时长在阈值内且分段较少的分组视为广告。
 */
function detectHeuristicAdSegments(segments, config) {
  const adIndices = new Set();
  const groups = {};
  segments.forEach((seg, idx) => {
    const group = seg.discontinuityGroup;
    if (!groups[group]) groups[group] = [];
    groups[group].push({ ...seg, index: idx });
  });

  const groupKeys = Object.keys(groups)
    .map(Number)
    .sort((a, b) => a - b);
  if (groupKeys.length <= 1) return adIndices;

  let mainContentGroup = groupKeys[0];
  let maxDuration = 0;
  const groupDurations = {};
  for (const key of groupKeys) {
    const duration = groups[key].reduce((sum, seg) => sum + seg.duration, 0);
    groupDurations[key] = duration;
    if (duration > maxDuration) {
      maxDuration = duration;
      mainContentGroup = key;
    }
  }

  for (const key of groupKeys) {
    if (key === mainContentGroup) continue;
    const group = groups[key];
    const duration = groupDurations[key];
    // 与最长分组接近的分组大概率同为被切开的正片，直接跳过
    const mainMinRatio = numFromConfig(
      config.mainContentMinRatio,
      DEFAULT_AD_FILTER_CONFIG.mainContentMinRatio,
    );
    if (duration >= maxDuration * mainMinRatio) continue;
    const isAdByDuration =
      duration >= config.minAdDuration && duration <= config.maxAdDuration;
    const isAdBySegmentCount =
      group.length <= config.maxConsecutiveAdSegments;
    if (isAdByDuration && isAdBySegmentCount) {
      group.forEach((seg) => adIndices.add(seg.index));
    }
  }
  return adIndices;
}

/**
 * 把命中的广告分段索引换算为原始播放列表时间轴上的区间。
 * 播放器据此在无法改写播放列表时（如原生 HLS）按时间跳过广告。
 */
export function computeAdTimeRanges(segments, adIndices, options = {}) {
  const cap = Number(options.maxAutoSkipDuration);
  const hasCap = Number.isFinite(cap) && cap > 0;
  const ranges = [];
  let cursor = 0;
  let pending = null;
  let lastGroup = null;

  const flush = () => {
    if (!pending) return;
    // 边界向内取整，宁可少跳一毫秒也不吃掉正片
    const start = Math.ceil(pending.start * 1000) / 1000;
    const end = Math.floor(pending.end * 1000) / 1000;
    if (end > start && (!hasCap || end - start <= cap)) {
      const last = ranges[ranges.length - 1];
      if (last && lastGroup === pending.group && Math.abs(last.end - start) < 0.0001) {
        last.end = end;
      } else {
        ranges.push({ start, end });
        lastGroup = pending.group;
      }
    }
    pending = null;
  };

  segments.forEach((segment, index) => {
    const start = cursor;
    const end = cursor + (segment.duration || 0);
    cursor = end;
    if (!adIndices.has(index)) {
      flush();
      return;
    }
    // 独立广告块不能跨 DISCONTINUITY 合并：一个误判的正片块
    // 不应把紧邻的短广告一起变成不可跳转的区间。
    if (pending && segment.discontinuityGroup !== pending.group) flush();
    if (pending && Math.abs(pending.end - start) < 0.05) pending.end = end;
    else pending = { start, end, group: segment.discontinuityGroup };
  });
  flush();
  return ranges;
}

/** 汇总本次生效的过滤规则，用于日志与气泡提示 */
function strategyFor(domainIndices, cueIndices, heuristicIndices) {
  const parts = [];
  if (cueIndices.size) parts.push("广告标记");
  if (domainIndices.size) parts.push("域名规则");
  if (heuristicIndices.size) parts.push("智能识别");
  return parts.length > 1 ? "组合规则" : parts[0] || "";
}

function sumSegmentDuration(segments, indices) {
  let duration = 0;
  indices.forEach((idx) => {
    duration += segments[idx]?.duration || 0;
  });
  return duration;
}

function shouldFallbackToDomainOnlyFiltering(parsed, adsDuration, config) {
  if (parsed.totalDuration <= 0 || adsDuration <= 0) return false;
  const removalRatio = adsDuration / parsed.totalDuration;
  const remainingDuration = parsed.totalDuration - adsDuration;
  const maxRemovalRatio = Math.min(
    MAX_HEURISTIC_REMOVAL_RATIO,
    config.maxRemovalRatio,
  );
  return (
    removalRatio > maxRemovalRatio ||
    (parsed.totalDuration >= MIN_LONG_FORM_DURATION &&
      remainingDuration / parsed.totalDuration < MIN_LONG_FORM_REMAINING_RATIO)
  );
}

function removeLines(parsed, adIndices, config, extraLineIndices = new Set()) {
  const linesToRemove = new Set(extraLineIndices);
  // 用 URL 所在行号直接定位分片，替代逐行 findIndex 的 O(n²) 扫描
  const segmentIndexByUrlLine = new Map();
  parsed.segments.forEach((seg, idx) => {
    if (seg.urlLineIndex >= 0) segmentIndexByUrlLine.set(seg.urlLineIndex, idx);
  });
  adIndices.forEach((idx) => {
    const seg = parsed.segments[idx];
    linesToRemove.add(seg.lineIndex);
    if (seg.urlLineIndex >= 0) linesToRemove.add(seg.urlLineIndex);
  });

  // 第一轮：移除广告 EXTINF/URL 行，以及完全位于广告组之前的 DISCONTINUITY
  const filteredLines = [];
  let hadContentBefore = false;
  let removedAdGroup = false;
  for (let i = 0; i < parsed.lines.length; i++) {
    const line = parsed.lines[i];
    if (isDiscontinuityTag(line)) {
      let allAds = true;
      let hasSegments = false;
      for (let j = i + 1; j < parsed.lines.length; j++) {
        const nextLine = parsed.lines[j];
        if (
          isDiscontinuityTag(nextLine) ||
          nextLine.startsWith("#EXT-X-ENDLIST")
        ) {
          break;
        }
        if (nextLine && !nextLine.startsWith("#")) {
          hasSegments = true;
          const segIdx = segmentIndexByUrlLine.get(j);
          if (segIdx !== undefined && !adIndices.has(segIdx)) {
            allAds = false;
            break;
          }
        }
      }
      if (hasSegments && allAds) {
        removedAdGroup = true;
        continue;
      }
      if (removedAdGroup && hadContentBefore) {
        filteredLines.push(line);
        removedAdGroup = false;
        continue;
      }
    }
    if (!linesToRemove.has(i)) {
      filteredLines.push(line);
      if (line && !line.startsWith("#")) {
        const segIdx = segmentIndexByUrlLine.get(i);
        if (segIdx !== undefined && !adIndices.has(segIdx)) hadContentBefore = true;
      }
    }
  }

  // 第二轮：移除连续/末尾多余的 DISCONTINUITY
  const cleanedLines = [];
  for (let i = 0; i < filteredLines.length; i++) {
    const line = filteredLines[i];
    if (isDiscontinuityTag(line)) {
      let nextNonEmpty = "";
      for (let j = i + 1; j < filteredLines.length; j++) {
        if (filteredLines[j].trim()) {
          nextNonEmpty = filteredLines[j];
          break;
        }
      }
      if (
        isDiscontinuityTag(nextNonEmpty) ||
        nextNonEmpty.startsWith("#EXT-X-ENDLIST") ||
        !nextNonEmpty
      ) {
        continue;
      }
    }
    cleanedLines.push(line);
  }

  // 第三轮：移除首个分段前的 DISCONTINUITY
  const finalLines = [];
  let foundFirstSegment = false;
  for (const line of cleanedLines) {
    if (!foundFirstSegment && isDiscontinuityTag(line)) continue;
    if (line.startsWith("#EXTINF:")) foundFirstSegment = true;
    finalLines.push(line);
  }

  // 第四轮：广告移除后剩余 DISCONTINUITY 已无意义，且部分播放器在此处
  // 会出现音频采样率重置问题。兼容原有行为，默认全部移除。
  const resultLines = config.stripDiscontinuity
    ? finalLines.filter((line) => !isDiscontinuityTag(line))
    : finalLines;
  return resultLines.join("\n");
}

function unchanged(content) {
  return {
    filtered: content,
    adsRemoved: 0,
    adsDuration: 0,
    changed: false,
    bypassed: false,
    heuristic: false,
    strategy: "",
    adRanges: [],
    signature: computeContentSignature(content),
  };
}

const FILTER_RESULT_CACHE_MAX = 24;
const filterResultCache = new WeakMap();

/**
 * 过滤 M3U8 文本中的广告分段。
 *
 * - 不处理主播放列表（含 #EXT-X-STREAM-INF），交给 HLS.js 自行选择变体；
 * - 仅删除播放列表中的广告分段引用，TS 分片仍由播放器直连上游 CDN；
 * - 返回 FilterResult，供调用方记录日志与展示“已过滤”气泡提示。
 */
export function filterM3U8(content, config = DEFAULT_AD_FILTER_CONFIG) {
  if (typeof content !== "string" || !content) return unchanged(content || "");
  if (!config.enabled) return unchanged(content);

  const signature = computeContentSignature(content);

  // 性能护栏：超大播放列表直接跳过，避免阻塞主线程
  if (content.length > MAX_PLAYLIST_BYTES) {
    if (typeof console !== "undefined") {
      console.warn(
        "[adFilter] 播放列表超过体积上限，跳过过滤:",
        content.length,
      );
    }
    return unchanged(content);
  }

  // 主播放列表不处理（其变体 URL 会由 HLS.js 再次请求，届时会走过滤）
  if (content.includes("#EXT-X-STREAM-INF")) return unchanged(content);

  // 相同内容 + 相同规则直接复用结果，避免重复解析阻塞主线程
  const cacheKey = computeContentCacheKey(content);
  let contentCache = filterResultCache.get(config);
  if (!contentCache) {
    contentCache = new Map();
    filterResultCache.set(config, contentCache);
  }
  const cached = contentCache.get(cacheKey);
  if (cached) return cached;
  const finish = (result) =>
    cachePut(contentCache, cacheKey, result, FILTER_RESULT_CACHE_MAX);

  const parsed = parseM3U8(content, config);
  const hasDomainSignal = parsed.segments.some((seg) => seg.isAdDomain);
  const cue = detectCueAdSegments(parsed);
  const hasCueSignal = cue.adIndices.size > 0;
  if (
    parsed.discontinuityCount === 0 &&
    !hasDomainSignal &&
    !hasCueSignal
  ) {
    return finish(unchanged(content));
  }

  const domainIndices = config.enableDomainRule
    ? detectDomainAdSegments(parsed.segments)
    : new Set();
  let heuristicIndices = new Set();
  if (
    config.enableHeuristicRule &&
    domainIndices.size === 0 &&
    !hasCueSignal
  ) {
    heuristicIndices = detectHeuristicAdSegments(parsed.segments, config);
  }
  // SCTE-35 广告块与域名/启发式结果取并集
  let adIndices = new Set([
    ...domainIndices,
    ...cue.adIndices,
    ...heuristicIndices,
  ]);
  let effectiveStrategy = strategyFor(domainIndices, cue.adIndices, heuristicIndices);
  if (adIndices.size === 0) {
    // 兼容原有行为：没有明确广告段时也清理 DISCONTINUITY 标记
    const filtered = config.stripDiscontinuity
      ? parsed.lines
          .filter((line) => !isDiscontinuityTag(line))
          .join("\n")
      : content;
    return finish({
      filtered,
      adsRemoved: 0,
      adsDuration: 0,
      changed: filtered !== content,
      bypassed: false,
      heuristic: false,
      strategy: "",
      adRanges: [],
      signature,
    });
  }

  let adsDuration = sumSegmentDuration(parsed.segments, adIndices);

  // 误杀保护 1：删除占比过高时回退到“广告标记 + 域名”规则，
  // SCTE-35 是显式标记，比启发式更可靠，因此不参与回退丢弃。
  if (
    config.enableDomainRule &&
    config.enableHeuristicRule &&
    heuristicIndices.size > 0 &&
    shouldFallbackToDomainOnlyFiltering(parsed, adsDuration, config)
  ) {
    adIndices = new Set([...domainIndices, ...cue.adIndices]);
    adsDuration = sumSegmentDuration(parsed.segments, adIndices);
    effectiveStrategy = strategyFor(domainIndices, cue.adIndices, new Set());
    if (adIndices.size === 0) return finish(unchanged(content));
  }

  const filtered = removeLines(parsed, adIndices, config, cue.markerLines);

  // 误杀保护 2：过滤结果异常变短则整体放弃
  if (shouldBypassFilteredPlaylist(content, filtered, config)) {
    if (typeof console !== "undefined") {
      console.warn("[adFilter] 检测到可能的误杀，已跳过本次过滤");
    }
    return finish({
      ...unchanged(content),
      bypassed: true,
      adsRemoved: adIndices.size,
      adsDuration,
      strategy: effectiveStrategy,
      adRanges: computeAdTimeRanges(parsed.segments, adIndices, config),
    });
  }

  return finish({
    filtered,
    adsRemoved: adIndices.size,
    adsDuration,
    changed: true,
    bypassed: false,
    heuristic: heuristicIndices.size > 0,
    strategy: effectiveStrategy,
    adRanges: computeAdTimeRanges(parsed.segments, adIndices, config),
    signature,
  });
}

/**
 * 兼容原有函数签名：旧调用方只需过滤后的字符串。
 * 新调用方应直接使用 filterM3U8 以获取统计信息用于日志与气泡提示。
 */
export function filterAdsFromM3U8(m3u8Content, config = DEFAULT_AD_FILTER_CONFIG) {
  if (!m3u8Content) return "";
  return filterM3U8(m3u8Content, config).filtered;
}
