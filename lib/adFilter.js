/**
 * M3U8 广告过滤引擎
 *
 * 核心算法参考 DecoTV 的 src/lib/ad-filter.ts（其算法移植自 dongguatv
 * ad-filter v3.1）：把 M3U8 按 #EXT-X-DISCONTINUITY 切分为若干分组，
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
 * 默认配置。enableDomainRule / enableHeuristicRule 可在设置页单独关闭，
 * 便于在误杀场景下只保留其中一种匹配方式。
 */
export const DEFAULT_AD_FILTER_CONFIG = {
  enabled: true,
  enableDomainRule: true,
  enableHeuristicRule: true,
  minAdDuration: 3,
  maxAdDuration: 120,
  maxConsecutiveAdSegments: 15,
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
  safeDomains: DEFAULT_SAFE_DOMAINS,
  forceAdDomains: FORCE_AD_DOMAIN_PATTERNS,
  /** 以下三组由 store 合并注入，默认值留空 */
  customAdDomains: [],
  customSafeDomains: [],
  remoteAdDomains: [],
  remoteSafeDomains: [],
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

/**
 * 合并配置为运行时使用的完整规则集。
 * 覆盖顺序：内置规则 < 远程规则 < 用户自定义规则；
 * 白名单同理，用户可补充自己的安全域名。
 */
export function mergeAdFilterConfig(override = {}) {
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
  ]);

  return {
    ...base,
    enabled: bool(override.enabled, base.enabled),
    enableDomainRule: bool(override.enableDomainRule, base.enableDomainRule),
    enableHeuristicRule: bool(
      override.enableHeuristicRule,
      base.enableHeuristicRule,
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
    safeDomains: safePatterns,
    forceAdDomains: forcePatterns,
    customAdDomains: normalizePatternList(override.customAdDomains),
    customSafeDomains: normalizePatternList(override.customSafeDomains),
    remoteAdDomains: normalizePatternList(override.remoteAdDomains),
    remoteSafeDomains: normalizePatternList(override.remoteSafeDomains),
  };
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

function numFromConfig(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isAdDomain(url, config) {
  if (!url) return false;
  const lowerUrl = url.toLowerCase();
  for (const pattern of config.forceAdDomains) {
    if (lowerUrl.includes(pattern)) return true;
  }
  for (const safe of config.safeDomains) {
    if (lowerUrl.includes(safe)) return false;
  }
  for (const pattern of config.adDomainPatterns) {
    if (lowerUrl.includes(pattern)) return true;
  }
  return false;
}

function parseM3U8(content, config) {
  const lines = content.split("\n").map((line) => line.trim());
  const segments = [];
  let currentSegment = null;
  let discontinuityCount = 0;
  let currentDiscontinuityGroup = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#EXT-X-DISCONTINUITY")) {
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

function removeLines(parsed, adIndices, config) {
  const linesToRemove = new Set();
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
    if (line.startsWith("#EXT-X-DISCONTINUITY")) {
      let allAds = true;
      let hasSegments = false;
      for (let j = i + 1; j < parsed.lines.length; j++) {
        const nextLine = parsed.lines[j];
        if (
          nextLine.startsWith("#EXT-X-DISCONTINUITY") ||
          nextLine.startsWith("#EXT-X-ENDLIST")
        ) {
          break;
        }
        if (nextLine && !nextLine.startsWith("#")) {
          hasSegments = true;
          const segIdx = parsed.segments.findIndex((s) => s.url === nextLine);
          if (segIdx >= 0 && !adIndices.has(segIdx)) {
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
        const segIdx = parsed.segments.findIndex((s) => s.url === line);
        if (segIdx >= 0 && !adIndices.has(segIdx)) hadContentBefore = true;
      }
    }
  }

  // 第二轮：移除连续/末尾多余的 DISCONTINUITY
  const cleanedLines = [];
  for (let i = 0; i < filteredLines.length; i++) {
    const line = filteredLines[i];
    if (line.startsWith("#EXT-X-DISCONTINUITY")) {
      let nextNonEmpty = "";
      for (let j = i + 1; j < filteredLines.length; j++) {
        if (filteredLines[j].trim()) {
          nextNonEmpty = filteredLines[j];
          break;
        }
      }
      if (
        nextNonEmpty.startsWith("#EXT-X-DISCONTINUITY") ||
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
    if (!foundFirstSegment && line.startsWith("#EXT-X-DISCONTINUITY")) continue;
    if (line.startsWith("#EXTINF:")) foundFirstSegment = true;
    finalLines.push(line);
  }

  // 第四轮：广告移除后剩余 DISCONTINUITY 已无意义，且部分播放器在此处
  // 会出现音频采样率重置问题。兼容原有行为，默认全部移除。
  const resultLines = config.stripDiscontinuity
    ? finalLines.filter((line) => !line.startsWith("#EXT-X-DISCONTINUITY"))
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
    signature: computeContentSignature(content),
  };
}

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

  const parsed = parseM3U8(content, config);
  const hasDomainSignal = parsed.segments.some((seg) => seg.isAdDomain);
  if (parsed.discontinuityCount === 0 && !hasDomainSignal) {
    return unchanged(content);
  }

  let heuristic = false;
  let adIndices = new Set();
  if (config.enableDomainRule) {
    adIndices = detectDomainAdSegments(parsed.segments);
  }
  if (config.enableHeuristicRule && adIndices.size === 0) {
    adIndices = detectHeuristicAdSegments(parsed.segments, config);
    heuristic = adIndices.size > 0;
  }
  if (adIndices.size === 0) {
    // 兼容原有行为：没有明确广告段时也清理 DISCONTINUITY 标记
    const filtered = config.stripDiscontinuity
      ? parsed.lines
          .filter((line) => !line.startsWith("#EXT-X-DISCONTINUITY"))
          .join("\n")
      : content;
    return {
      filtered,
      adsRemoved: 0,
      adsDuration: 0,
      changed: filtered !== content,
      bypassed: false,
      heuristic: false,
      signature,
    };
  }

  let adsDuration = sumSegmentDuration(parsed.segments, adIndices);

  // 误杀保护 1：删除占比过高时回退到仅域名规则
  if (
    config.enableDomainRule &&
    config.enableHeuristicRule &&
    shouldFallbackToDomainOnlyFiltering(parsed, adsDuration, config)
  ) {
    adIndices = detectDomainAdSegments(parsed.segments);
    adsDuration = sumSegmentDuration(parsed.segments, adIndices);
    heuristic = false;
    if (adIndices.size === 0) return unchanged(content);
  }

  const filtered = removeLines(parsed, adIndices, config);

  // 误杀保护 2：过滤结果异常变短则整体放弃
  if (shouldBypassFilteredPlaylist(content, filtered, config)) {
    if (typeof console !== "undefined") {
      console.warn("[adFilter] 检测到可能的误杀，已跳过本次过滤");
    }
    return { ...unchanged(content), bypassed: true };
  }

  return {
    filtered,
    adsRemoved: adIndices.size,
    adsDuration,
    changed: true,
    bypassed: false,
    heuristic,
    signature,
  };
}

/**
 * 兼容原有函数签名：旧调用方只需过滤后的字符串。
 * 新调用方应直接使用 filterM3U8 以获取统计信息用于日志与气泡提示。
 */
export function filterAdsFromM3U8(m3u8Content, config = DEFAULT_AD_FILTER_CONFIG) {
  if (!m3u8Content) return "";
  return filterM3U8(m3u8Content, config).filtered;
}
