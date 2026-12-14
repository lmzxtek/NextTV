import { describe, expect, test } from "bun:test";
import {
  fetchRemoteAdRules,
  isAllowedRuleUrl,
  MAX_REMOTE_RULE_BYTES,
  parseRemoteAdRules,
} from "./adRules";

function response({ status = 200, body = "", etag = "" }) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => body,
    headers: { get: (name) => (name.toLowerCase() === "etag" ? etag : null) },
  };
}

describe("远程广告规则 - URL 与载荷校验", () => {
  test("仅允许 https 与本地开发地址", () => {
    expect(isAllowedRuleUrl("https://example.com/rules.json")).toBe(true);
    expect(isAllowedRuleUrl("http://localhost:8080/rules.json")).toBe(true);
    expect(isAllowedRuleUrl("http://127.0.0.1/rules.json")).toBe(true);
    expect(isAllowedRuleUrl("http://example.com/rules.json")).toBe(false);
    expect(isAllowedRuleUrl("https://user:pass@example.com/rules.json")).toBe(false);
    expect(isAllowedRuleUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedRuleUrl("a".repeat(3000))).toBe(false);
  });

  test("兼容多种字段名并归一化规则", () => {
    const parsed = parseRemoteAdRules(
      JSON.stringify({
        version: "2026-12",
        ad_domain_patterns: [" NewAd.Example.com ", "newad.example.com", ""],
        safe_domains: ["Trusted.Example.com"],
        unknownField: "ignored",
      }),
    );

    expect(parsed.ok).toBe(true);
    expect(parsed.rules.version).toBe("2026-12");
    expect(parsed.rules.adDomains).toEqual(["newad.example.com"]);
    expect(parsed.rules.safeDomains).toEqual(["trusted.example.com"]);
    expect(parsed.rules.forceAdDomains).toEqual([]);
  });

  test("拒绝非法、超限与空载荷", () => {
    expect(parseRemoteAdRules("not json").reason).toBe("invalid-json");
    expect(parseRemoteAdRules("[]").reason).toBe("invalid-schema");
    expect(parseRemoteAdRules(JSON.stringify({ adDomains: "bad" })).reason).toBe(
      "invalid-schema",
    );
    expect(parseRemoteAdRules(JSON.stringify({ adDomains: [] })).reason).toBe(
      "empty-rules",
    );
    expect(
      parseRemoteAdRules(JSON.stringify({ adDomains: ["bad\u0000pattern"] })).reason,
    ).toBe("empty-rules");
    expect(
      parseRemoteAdRules("x".repeat(MAX_REMOTE_RULE_BYTES + 1)).reason,
    ).toBe("too-large");
  });

  test("单条规则长度与数量受限", () => {
    const parsed = parseRemoteAdRules(
      JSON.stringify({
        adDomains: [
          "a".repeat(201),
          ...Array.from({ length: 2100 }, (_, i) => `ad-${i}.example`),
        ],
      }),
    );

    expect(parsed.ok).toBe(true);
    expect(parsed.rules.adDomains.length).toBe(2000);
    expect(parsed.rules.adDomains[0]).toBe("ad-0.example");
  });
});

describe("远程广告规则 - 拉取与回退", () => {
  test("成功拉取并返回 ETag", async () => {
    const body = JSON.stringify({
      version: 7,
      adDomains: ["ads.example"],
      safeDomains: ["safe.example"],
    });
    const result = await fetchRemoteAdRules("https://example.com/rules.json", {
      fetchImpl: async () => response({ body, etag: '"v7"' }),
    });

    expect(result.ok).toBe(true);
    expect(result.notModified).toBe(false);
    expect(result.etag).toBe('"v7"');
    expect(result.rules.version).toBe("7");
  });

  test("304 返回 notModified，由调用方保留现有规则", async () => {
    let sentEtag = "";
    const result = await fetchRemoteAdRules("https://example.com/rules.json", {
      etag: '"v7"',
      fetchImpl: async (_url, options) => {
        sentEtag = options.headers["If-None-Match"];
        return response({ status: 304 });
      },
    });

    expect(result.ok).toBe(true);
    expect(result.notModified).toBe(true);
    expect(sentEtag).toBe('"v7"');
  });

  test("网络失败与 HTTP 错误只返回原因", async () => {
    expect((await fetchRemoteAdRules("ftp://example.com/r.json")).reason).toBe(
      "invalid-url",
    );
    expect(
      (await fetchRemoteAdRules("https://example.com/r.json", {
        fetchImpl: async () => response({ status: 500 }),
      })).reason,
    ).toBe("http-500");
    expect(
      (await fetchRemoteAdRules("https://example.com/r.json", {
        fetchImpl: async () => {
          const error = new Error("boom");
          error.name = "AbortError";
          throw error;
        },
      })).reason,
    ).toBe("timeout");
  });
});
