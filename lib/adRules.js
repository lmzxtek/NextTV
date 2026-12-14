/**
 * 广告规则的动态更新：校验、限流、版本与回退。
 *
 * 设计目标：规则源不可信时也不能影响播放。所有解析都是纯数据操作，
 * 不执行远程脚本；失败时由调用方保留上一次成功的规则（last known good）。
 */

export const MAX_REMOTE_RULE_BYTES = 512 * 1024;
export const MAX_REMOTE_RULES = 2000;
export const MAX_PATTERN_LENGTH = 200;

/** 仅允许 https（本地开发可用 http://localhost、127.0.0.1） */
export function isAllowedRuleUrl(value) {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url || url.length > 2048) return false;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:") return true;
    return (
      parsed.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function normalizeRuleList(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const pattern = item.trim().toLowerCase();
    if (!pattern || pattern.length > MAX_PATTERN_LENGTH) continue;
    // 控制字符可能来自被污染的响应，直接跳过而非尝试转义
    if (/[\u0000-\u001f\u007f]/.test(pattern)) continue;
    if (seen.has(pattern)) continue;
    seen.add(pattern);
    result.push(pattern);
    if (result.length >= MAX_REMOTE_RULES) break;
  }
  return result;
}

/**
 * 解析远程规则文本。兼容多种常见字段命名，未知字段一律忽略。
 * @returns {{ok: true, rules: object} | {ok: false, reason: string}}
 */
export function parseRemoteAdRules(text) {
  if (typeof text !== "string" || !text) return { ok: false, reason: "empty-body" };
  if (text.length > MAX_REMOTE_RULE_BYTES) return { ok: false, reason: "too-large" };

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { ok: false, reason: "invalid-schema" };
  }

  const adDomains = normalizeRuleList(
    data.adDomains ?? data.adDomainPatterns ?? data.ad_domain_patterns,
  );
  const safeDomains = normalizeRuleList(data.safeDomains ?? data.safe_domains);
  const forceAdDomains = normalizeRuleList(
    data.forceAdDomains ?? data.force_ad_domains,
  );
  if (
    adDomains === null ||
    safeDomains === null ||
    forceAdDomains === null
  ) {
    return { ok: false, reason: "invalid-schema" };
  }
  if (!adDomains.length && !safeDomains.length && !forceAdDomains.length) {
    return { ok: false, reason: "empty-rules" };
  }

  const rawVersion = data.version ?? data.revision;
  const version =
    typeof rawVersion === "string"
      ? rawVersion.slice(0, 64)
      : Number.isFinite(rawVersion)
        ? String(rawVersion)
        : "";

  return {
    ok: true,
    rules: { adDomains, safeDomains, forceAdDomains, version },
  };
}

/**
 * 拉取并校验规则。304 视为成功（由调用方保留现有规则），
 * 网络异常/超时只返回原因，不抛出。
 */
export async function fetchRemoteAdRules(url, options = {}) {
  if (!isAllowedRuleUrl(url)) return { ok: false, reason: "invalid-url" };

  const {
    etag = "",
    timeoutMs = 8000,
    signal,
    fetchImpl = globalThis.fetch,
  } = options;
  if (typeof fetchImpl !== "function") return { ok: false, reason: "no-fetch" };

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), Math.max(1000, timeoutMs))
    : null;
  const abort = () => controller?.abort();
  signal?.addEventListener?.("abort", abort, { once: true });

  try {
    const response = await fetchImpl(url, {
      cache: "no-store",
      signal: controller?.signal,
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    if (response.status === 304) {
      return { ok: true, notModified: true, etag, rules: null };
    }
    if (!response.ok) return { ok: false, reason: `http-${response.status}` };

    const text = await response.text();
    const parsed = parseRemoteAdRules(text);
    if (!parsed.ok) return parsed;
    return {
      ok: true,
      notModified: false,
      etag: response.headers?.get?.("etag") || "",
      rules: parsed.rules,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error?.name === "AbortError" ? "timeout" : error?.message || "network-error",
    };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.("abort", abort);
  }
}
