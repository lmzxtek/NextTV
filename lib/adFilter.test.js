import { describe, expect, test } from "bun:test";
import {
  computeAdTimeRanges,
  DEFAULT_AD_FILTER_CONFIG,
  filterAdsFromM3U8,
  filterM3U8,
  getPlaylistMediaStats,
  mergeAdFilterConfig,
  shouldBypassFilteredPlaylist,
} from "./adFilter";

describe("filterM3U8 - 域名规则", () => {
  test("移除强制广告域名分片并保留正片", () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXTINF:6.0,",
      "https://vip.ffzyad.com/casino-roll.ts",
      "#EXTINF:10.0,",
      "https://video.example.com/main.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const result = filterM3U8(playlist);

    expect(result.changed).toBe(true);
    expect(result.adsRemoved).toBe(1);
    expect(result.heuristic).toBe(false);
    expect(result.filtered).not.toContain("vip.ffzyad.com");
    expect(result.filtered).toContain("https://video.example.com/main.ts");
    expect(result.signature).not.toBe("");
  });

  test("白名单域名不会被普通广告关键词误判", () => {
    const playlist = [
      "#EXTM3U",
      "#EXTINF:6.0,",
      "https://alicdn.com/ads/promo.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const result = filterM3U8(playlist);

    expect(result.adsRemoved).toBe(0);
    expect(result.filtered).toContain("alicdn.com/ads/promo.ts");
  });

  test("可单独关闭域名规则", () => {
    const playlist = [
      "#EXTM3U",
      "#EXTINF:6.0,",
      "https://vip.ffzyad.com/casino-roll.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const config = mergeAdFilterConfig({ enableDomainRule: false });
    const result = filterM3U8(playlist, config);

    expect(result.adsRemoved).toBe(0);
    expect(result.filtered).toContain("vip.ffzyad.com");
  });
});

describe("filterM3U8 - 分组启发式", () => {
  const buildPlaylist = () => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3"];
    // 正片：60 秒
    for (let i = 0; i < 10; i++) {
      lines.push("#EXTINF:6.0,");
      lines.push(`https://video.example.com/main-${i}.ts`);
    }
    // 广告：12 秒的独立分组
    lines.push("#EXT-X-DISCONTINUITY");
    for (let i = 0; i < 2; i++) {
      lines.push("#EXTINF:6.0,");
      lines.push(`https://cdn.example.com/ad-${i}.ts`);
    }
    // 回到正片
    lines.push("#EXT-X-DISCONTINUITY");
    for (let i = 10; i < 20; i++) {
      lines.push("#EXTINF:6.0,");
      lines.push(`https://video.example.com/main-${i}.ts`);
    }
    lines.push("#EXT-X-ENDLIST");
    return lines.join("\n");
  };

  test("删除短分组，保留最长主内容组", () => {
    const result = filterM3U8(buildPlaylist());

    expect(result.changed).toBe(true);
    expect(result.heuristic).toBe(true);
    expect(result.adsRemoved).toBe(2);
    expect(result.adsDuration).toBeCloseTo(12);
    expect(result.filtered).not.toContain("ad-0.ts");
    expect(result.filtered).toContain("main-19.ts");
  });

  test("长视频不会因大量 discontinuity 分组被误删", () => {
    const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:6"];
    for (let group = 0; group < 20; group++) {
      lines.push("#EXT-X-DISCONTINUITY");
      for (let index = 0; index < 10; index++) {
        lines.push("#EXTINF:6.0,");
        lines.push(`https://video.example.com/g${group}/main-${index}.ts`);
      }
    }
    lines.push("#EXT-X-ENDLIST");

    const result = filterM3U8(lines.join("\n"));

    expect(result.adsRemoved).toBe(0);
    expect(result.filtered).toContain("g19/main-9.ts");
  });

  test("过滤后内容异常变短时整体放弃", () => {
    const original = ["#EXTM3U", "#EXT-X-VERSION:3"];
    for (let i = 0; i < 120; i++) {
      original.push("#EXTINF:6.0,");
      original.push(`https://video.example.com/main-${i}.ts`);
    }
    original.push("#EXT-X-ENDLIST");
    const filtered = [
      "#EXTM3U",
      "#EXTINF:6.0,",
      "https://video.example.com/main-0.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    expect(shouldBypassFilteredPlaylist(original.join("\n"), filtered)).toBe(true);
  });
});

describe("filterM3U8 - SCTE-35 广告标记", () => {
  test("移除 CUE-OUT 到 CUE-IN 之间的广告段并保留正片", () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXTINF:6.0,",
      "https://cdn.video.com/main-0.ts",
      "#EXT-X-CUE-OUT:DURATION=18",
      "#EXTINF:6.0,",
      "https://cdn.video.com/ad-0.ts",
      "#EXTINF:6.0,",
      "https://cdn.video.com/ad-1.ts",
      "#EXTINF:6.0,",
      "https://cdn.video.com/ad-2.ts",
      "#EXT-X-CUE-IN",
      "#EXTINF:6.0,",
      "https://cdn.video.com/main-1.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const result = filterM3U8(playlist);

    expect(result.changed).toBe(true);
    expect(result.adsRemoved).toBe(3);
    expect(result.adsDuration).toBeCloseTo(18);
    expect(result.strategy).toBe("广告标记");
    expect(result.filtered).not.toContain("ad-0.ts");
    expect(result.filtered).not.toContain("#EXT-X-CUE-OUT");
    expect(result.filtered).toContain("main-0.ts");
    expect(result.filtered).toContain("main-1.ts");
  });

  test("兼容 DATERANGE SCTE35-OUT / SCTE35-IN 标记", () => {
    const playlist = [
      "#EXTM3U",
      '#EXT-X-DATERANGE:ID="ad-1",SCTE35-OUT=0xFC',
      "#EXTINF:6.0,",
      "https://cdn.video.com/ad-a.ts",
      '#EXT-X-DATERANGE:ID="ad-1",SCTE35-IN=0xFC',
      "#EXTINF:6.0,",
      "https://cdn.video.com/main.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const result = filterM3U8(playlist);

    expect(result.adsRemoved).toBe(1);
    expect(result.filtered).not.toContain("ad-a.ts");
    expect(result.filtered).toContain("main.ts");
  });

  test("广告标记与域名规则同时命中时报告组合规则", () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-CUE-OUT:DURATION=6",
      "#EXTINF:6.0,",
      "https://vip.ffzyad.com/casino.ts",
      "#EXT-X-CUE-IN",
      "#EXTINF:6.0,",
      "https://cdn.video.com/main.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const result = filterM3U8(playlist);

    expect(result.adsRemoved).toBe(1);
    expect(result.strategy).toBe("组合规则");
  });
});

describe("filterM3U8 - 兼容性与规则合并", () => {
  test("主播放列表不处理", () => {
    const master = [
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=1000000",
      "variant.m3u8",
    ].join("\n");

    const result = filterM3U8(master);

    expect(result.changed).toBe(false);
    expect(result.filtered).toBe(master);
  });

  test("旧函数签名仍可用且默认清理 DISCONTINUITY", () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-DISCONTINUITY",
      "#EXTINF:6.0,",
      "https://video.example.com/main.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    expect(filterAdsFromM3U8(playlist)).not.toContain("#EXT-X-DISCONTINUITY");
  });

  test("不会误删合法的 DISCONTINUITY-SEQUENCE 标签", () => {
    const lines = [
      "#EXTM3U",
      "#EXT-X-DISCONTINUITY-SEQUENCE:0",
    ];
    for (let i = 0; i < 10; i++) {
      lines.push("#EXTINF:6.0,", `https://cdn.video.com/main-${i}.ts`);
    }
    lines.push("#EXT-X-DISCONTINUITY");
    lines.push("#EXTINF:6.0,", "https://cdn.video.com/ad-0.ts");
    lines.push("#EXT-X-ENDLIST");
    const playlist = lines.join("\n");

    const result = filterM3U8(playlist);

    expect(result.adsRemoved).toBe(1);
    expect(result.filtered).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:0");
    expect(result.filtered).not.toContain("ad-0.ts");
  });

  test("可关闭 DISCONTINUITY 清理", () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-DISCONTINUITY",
      "#EXTINF:6.0,",
      "https://video.example.com/main.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const result = filterM3U8(
      playlist,
      mergeAdFilterConfig({ stripDiscontinuity: false }),
    );

    expect(result.filtered).toContain("#EXT-X-DISCONTINUITY");
  });

  test("自定义规则与内置规则合并并对阈值做边界约束", () => {
    const config = mergeAdFilterConfig({
      customAdDomains: [" MyAd.Example.COM ", "myad.example.com"],
      customSafeDomains: ["trusted.example.com"],
      minAdDuration: -1,
      maxAdDuration: 99999,
    });

    expect(config.adDomainPatterns).toContain("myad.example.com");
    expect(config.safeDomains).toContain("trusted.example.com");
    expect(config.minAdDuration).toBe(0);
    expect(config.maxAdDuration).toBe(3600);
    expect(config.adDomainPatterns.filter((p) => p === "myad.example.com")).toHaveLength(1);
  });

  test("启用开关关闭时不修改内容", () => {
    const playlist = "#EXTM3U\n#EXTINF:6.0,\nhttps://vip.ffzyad.com/casino.ts\n";

    const result = filterM3U8(playlist, mergeAdFilterConfig({ enabled: false }));

    expect(result.changed).toBe(false);
    expect(result.filtered).toBe(playlist);
  });

  test("返回广告时间区间供播放层跳过", () => {
    const lines = ["#EXTM3U"];
    for (let i = 0; i < 3; i++) {
      lines.push("#EXTINF:10.0,", `https://cdn.video.com/main-${i}.ts`);
    }
    lines.push("#EXT-X-CUE-OUT:DURATION=20");
    lines.push("#EXTINF:10.0,", "https://cdn.video.com/ad-0.ts");
    lines.push("#EXTINF:10.0,", "https://cdn.video.com/ad-1.ts");
    lines.push("#EXT-X-CUE-IN");
    lines.push("#EXTINF:10.0,", "https://cdn.video.com/main-3.ts");
    lines.push("#EXT-X-ENDLIST");

    const result = filterM3U8(lines.join("\n"));

    expect(result.adRanges).toEqual([{ start: 30, end: 50 }]);
  });

  test("统计信息可用于气泡提示", () => {
    const stats = getPlaylistMediaStats(
      "#EXTM3U\n#EXTINF:6.0,\na.ts\n#EXTINF:4.0,\nb.ts\n",
    );

    expect(stats.segmentCount).toBe(2);
    expect(stats.totalDuration).toBe(10);
    expect(DEFAULT_AD_FILTER_CONFIG.enabled).toBe(true);
  });
});

describe("filterM3U8 - 结构化广告识别与误杀保护", () => {
  const playlistWith = (urls) =>
    [
      "#EXTM3U",
      ...urls.flatMap((url) => ["#EXTINF:6.0,", url]),
      "#EXT-X-ENDLIST",
    ].join("\n");

  test("识别广告服务器主机名与 /ads/ 路径", () => {
    const playlist = playlistWith([
      "https://cdn.pubmatic.com/segment.ts",
      "https://cdn.video.com/ads/promo.ts",
      "https://cdn.video.com/main.ts",
    ]);

    const result = filterM3U8(playlist);

    expect(result.adsRemoved).toBe(2);
    expect(result.filtered).not.toContain("pubmatic.com");
    expect(result.filtered).not.toContain("ads/promo.ts");
    expect(result.filtered).toContain("main.ts");
  });

  test("识别查询参数中的广告投放标识", () => {
    const playlist = playlistWith([
      "https://cdn.video.com/segment.ts?adunit=xyz-1",
      "https://cdn.video.com/main.ts",
    ]);

    expect(filterM3U8(playlist).adsRemoved).toBe(1);
  });

  test("download/loading 等正片命名不会被误判", () => {
    const playlist = playlistWith([
      "https://cdn.video.com/download/loading-01.ts",
      "https://cdn.video.com/loading/part-02.ts",
    ]);

    const result = filterM3U8(playlist);

    expect(result.adsRemoved).toBe(0);
    expect(result.filtered).toBe(playlist);
  });

  test("白名单优先于结构化规则，强制广告域名除外", () => {
    const playlist = playlistWith([
      "https://alicdn.com/vast/segment.ts",
      "https://vip.ffzyad.com/vast/segment.ts",
    ]);

    expect(filterM3U8(playlist).filtered).toContain("alicdn.com");
    expect(filterM3U8(playlist).filtered).not.toContain("ffzyad.com");
  });

  test("远程强制广告规则合并后生效", () => {
    const config = mergeAdFilterConfig({
      remoteForceAdDomains: ["newad.example"],
    });
    const playlist = playlistWith([
      "https://newad.example/x.ts",
      "https://cdn.video.com/main.ts",
    ]);

    expect(filterM3U8(playlist, config).adsRemoved).toBe(1);
  });

  test("配置与过滤结果按输入复用，避免重复编译和解析", () => {
    const first = mergeAdFilterConfig({ customAdDomains: ["cached.example"] });
    const second = mergeAdFilterConfig({ customAdDomains: ["cached.example"] });
    expect(first).toBe(second);

    const playlist = playlistWith([
      "https://cached.example/a.ts",
      "https://cdn.video.com/main.ts",
    ]);
    expect(filterM3U8(playlist, first)).toBe(filterM3U8(playlist, second));
  });

  test("时间区间不跨 DISCONTINUITY 合并，超长块保留不跳", () => {
    const segments = [
      { duration: 6, discontinuityGroup: 0 },
      { duration: 6, discontinuityGroup: 1 },
      { duration: 200, discontinuityGroup: 2 },
    ];
    const indices = new Set([0, 1, 2]);

    expect(
      computeAdTimeRanges(segments, indices, { maxAutoSkipDuration: 120 }),
    ).toEqual([
      { start: 0, end: 6 },
      { start: 6, end: 12 },
    ]);
  });

  test("大播放列表过滤后仍完整保留正片", () => {
    const lines = ["#EXTM3U"];
    for (let i = 0; i < 2000; i++) {
      lines.push("#EXTINF:6.0,", `https://cdn.video.com/main-${i}.ts`);
    }
    lines.push(
      "#EXT-X-CUE-OUT:DURATION=6",
      "#EXTINF:6.0,",
      "https://cdn.video.com/ad-large.ts",
      "#EXT-X-CUE-IN",
      "#EXTINF:6.0,",
      "https://cdn.video.com/last.ts",
      "#EXT-X-ENDLIST",
    );

    const result = filterM3U8(lines.join("\n"));

    expect(result.adsRemoved).toBe(1);
    expect(result.filtered).toContain("main-1999.ts");
    expect(result.filtered).toContain("last.ts");
    expect(result.filtered).not.toContain("ad-large.ts");
  });

  test("毫秒边界向内取整，不额外跳过正片", () => {
    const segments = [
      { duration: 1.0004, discontinuityGroup: 0 },
      { duration: 9.0006, discontinuityGroup: 0 },
      { duration: 3, discontinuityGroup: 0 },
    ];
    const ranges = computeAdTimeRanges(segments, new Set([1]));

    expect(ranges).toEqual([{ start: 1.001, end: 10.001 }]);
  });
});
