/* ============================================================
   站点配置：先用内置默认值把页面渲染出来，再尽力 fetch ./config.json 覆盖。
   为什么不直接 fetch 了再渲染：file:// 双击打开时 Chrome 会拦本地 fetch，
   那样会白屏。内置一份默认值，双击打开照样能用；部署到静态托管后
   会自动读到真的 config.json。
   ============================================================ */
"use strict";

window.SITE = {
  version: "1.3.0",
  author: "黎擎",
  updated: "2026-12-06",
  repo: "https://github.com/CSH215/liangbulu-cutout",
  license: "MIT",
  licenseUrl: "https://github.com/CSH215/liangbulu-cutout/blob/main/LICENSE",
  stats: {
    provider: "https://abacus.jasoncameron.dev",
    namespace: "liangbulu-cutout",
    visitsKey: "visits",
    usesKey: "uses"
  },
  defaults: { satLo: 0.76, valLo: 0.72, pinV: 135 }
};

(function () {
  function apply(cfg) {
    if (!cfg || typeof cfg !== "object") return;
    ["version", "author", "updated", "repo", "license", "licenseUrl"].forEach(function (k) {
      if (typeof cfg[k] === "string" && cfg[k]) window.SITE[k] = cfg[k];
    });
    if (cfg.stats && typeof cfg.stats === "object") {
      Object.keys(cfg.stats).forEach(function (k) { window.SITE.stats[k] = cfg.stats[k]; });
    }
    if (cfg.defaults && typeof cfg.defaults === "object") {
      Object.keys(cfg.defaults).forEach(function (k) {
        if (typeof cfg.defaults[k] === "number") window.SITE.defaults[k] = cfg.defaults[k];
      });
    }
    if (window.LBLMeta) window.LBLMeta.render();
  }

  // file:// 下 fetch 相对路径会被拦（CORS: Cross origin requests are only
  // supported for protocol schemes: http, https...），失败就静默用内置值。
  if (location.protocol === "http:" || location.protocol === "https:") {
    fetch("config.json", { cache: "no-cache" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (cfg) { if (cfg) apply(cfg); })
      .catch(function () { /* 读不到就用内置默认值 */ });
  }
  window.SITE._apply = apply;
})();
