/* ============================================================
   页脚信息 + 访问/使用次数统计
   计数服务：abacus.jasoncameron.dev（免费、免注册、返回 Access-Control-Allow-Origin: *，
   所以 file:// 双击打开也能取到数）。连不上就显示「—」，绝不影响出图。
   ============================================================ */
"use strict";

window.LBLMeta = (function () {
  var CFG = window.SITE;
  var countedUse = false;   // 一次打开只计一次「使用」
  var countedVisit = false;

  function txt(id, s) {
    var el = document.getElementById(id);
    if (el) el.textContent = s;
  }

  function num(v) {
    if (typeof v !== "number" || !isFinite(v)) return "—";
    if (v < 10000) return String(v);
    if (v < 1000000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return (v / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
  }

  function render() {
    var r = CFG.repo;
    var set = function (sel, attr, val) {
      var a = document.querySelector(sel);
      if (a && val) a.setAttribute(attr, val);
    };
    set("#ghLink", "href", r);
    set("#ghLink", "aria-label", "GitHub 仓库：" + r);
    // 版本 / 作者 / 更新日期
    txt("fVer", "v" + CFG.version);
    txt("fAuthor", CFG.author);
    txt("fUpd", "更新于 " + CFG.updated);
    // 协议
    var lic = document.querySelector("#licLink");
    if (lic) {
      lic.textContent = CFG.license;
      if (CFG.licenseUrl) lic.href = CFG.licenseUrl;
      else lic.removeAttribute("href");
    }
  }

  /* --- 只有真正部署在线上时才计数 -------------------------------------
     file:// 双击打开、或 localhost/127.0.0.1 的本地预览，都算「自己测试」，
     不该把线上访问数往上刷；这两种情况只读不自增。
     再加一层 sessionStorage 去重：同一个标签页里刷新不重复计。          */
  function isDeployed() {
    var p = location.protocol;
    if (p !== "http:" && p !== "https:") return false;
    var h = (location.hostname || "").toLowerCase();
    if (!h || h === "localhost" || h === "127.0.0.1" || h === "::1") return false;
    if (/^127\./.test(h) || /^192\.168\./.test(h) || /\.local$/.test(h)) return false;
    return true;
  }

  function seen(key) {
    try { return sessionStorage.getItem("lbl_" + key) === "1"; } catch (e) { return false; }
  }

  function mark(key) {
    try { sessionStorage.setItem("lbl_" + key, "1"); } catch (e) { /* 隐私模式忽略 */ }
  }

  /* --- 计数：先 +1，再用返回的 value 显示，省一次请求 ---------------- */
  function bump(key, cb) {
    var base = CFG.stats.provider + "/hit/" + CFG.stats.namespace + "/" + key;
    // 带个时间戳，避免取到浏览器缓存
    fetch(base + "?t=" + Date.now(), { mode: "cors", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { cb(j && typeof j.value === "number" ? j.value : null); })
      .catch(function () { cb(null); });
  }

  function read(key, cb) {
    var base = CFG.stats.provider + "/get/" + CFG.stats.namespace + "/" + key;
    fetch(base + "?t=" + Date.now(), { mode: "cors", cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { cb(j && typeof j.value === "number" ? j.value : null); })
      .catch(function () { cb(null); });
  }

  /* 自增一次；本地打开时退化为只读 */
  function hitOrRead(key, cb) {
    if (!isDeployed() || seen(key)) {
      read(key, cb);
      return;
    }
    mark(key);
    bump(key, function (v) {
      if (v !== null) { cb(v); return; }
      read(key, cb);   // 自增失败（断网/被拦）就退化成只读
    });
  }

  function countVisit() {
    if (countedVisit) return;
    countedVisit = true;
    hitOrRead(CFG.stats.visitsKey, function (v) { txt("cVisit", num(v)); });
  }

  /* 使用次数：成功处理完第一张图才算一次，光打开页面不算 */
  function countUse() {
    if (countedUse) return;
    countedUse = true;
    hitOrRead(CFG.stats.usesKey, function (v) { txt("cUse", num(v)); });
  }

  function init() {
    render();
    txt("cVisit", "—");
    txt("cUse", "—");
    countVisit();
    read(CFG.stats.usesKey, function (v) { txt("cUse", v === null ? "—" : num(v)); });
  }

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();

  return { render: render, countUse: countUse, countVisit: countVisit };
})();
