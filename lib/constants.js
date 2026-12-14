export const ItemTypes = {
  MOVIE: "movie",
  TV: "tv",
  ANA: "ana",
};

// 与 app/globals.css 的 --color-background-light / html.dark 保持一致，
// 供 PWA 标题栏（theme-color）在 Service Worker 预渲染前使用。
export const THEME_COLORS = {
  light: "#f5f4f0",
  dark: "#17191c",
};

export const DEFAULT_VIDEO_SOURCES = [
  {
    id: "1",
    name: "光速",
    key: "gszy",
    url: "https://api.guangsuapi.com/api.php/provide/vod/josn",
    enabled: true,
    type: "video",
  },
  {
    id: "2",
    name: "厂长",
    key: "czzy",
    url: "https://api.changzhang.tv/api.php/provide/vod/",
    enabled: true,
    type: "video",
  },
  {
    id: "3",
    name: "豪华",
    key: "hhzy",
    url: "https://hhzyapi.com/api.php/provide/vod/at/json",
    enabled: true,
    type: "video",
  },
  {
    id: "4",
    name: "红牛",
    key: "hnzy",
    url: "https://www.hongniuzy2.com/api.php/provide/vod/at/josn",
    enabled: true,
    type: "video",
  },
  {
    id: "5",
    name: "猫眼",
    key: "myzy",
    url: "https://api.maoyanapi.top/api.php/provide/vod/at/json",
    enabled: true,
    type: "video",
  },
  {
    id: "6",
    name: "如意",
    key: "rycj",
    url: "https://cj.rycjapi.com/api.php/provide/vod",
    enabled: true,
    type: "video",
  },
  {
    id: "7",
    name: "OK",
    key: "okzy",
    url: "https://api.okzyw.net/api.php/provide/vod",
    enabled: true,
    type: "video",
  },
  {
    id: "8",
    name: "鸭鸭",
    key: "yyzy",
    url: "https://cj.yayazy.net/api.php/provide/vod",
    enabled: true,
    type: "video",
  }
];

// 弹幕默认关闭：不预置任何弹幕源，用户需在设置中显式添加并启用
export const DEFAULT_DANMAKU_SOURCES = [];
