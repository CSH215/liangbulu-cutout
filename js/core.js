/* ============================================================
   两步路轨迹去底 —— 核心算法
   全部阈值来自 1260×2222 真图实测，改动前先看注释里的「为什么」
   对外只暴露 LBLCore.processImage(src, opts)
   ============================================================ */
(function (global) {
"use strict";

var INK = 52;   /* 卡片墨色：正文/数字最暗 53~58，图标 48 左右 */

/* ---------- 通用 ---------- */
function ss(e0, e1, x){            // smoothstep，e0>e1 为下降沿
  var t = (x - e0) / (e1 - e0);
  t = t < 0 ? 0 : (t > 1 ? 1 : t);
  return t * t * (3 - 2 * t);
}

function dilate(m, w, h, r){       // 4 邻域方形膨胀
  var out = m, n, i, p;
  for (var k = 0; k < r; k++){
    n = out.slice();
    for (var y = 0; y < h; y++){
      for (var x = 0; x < w; x++){
        i = y * w + x;
        if (out[i]) continue;
        if ((y > 0 && out[i - w]) || (y < h - 1 && out[i + w]) ||
            (x > 0 && out[i - 1]) || (x < w - 1 && out[i + 1])) n[i] = 1;
      }
    }
    out = n;
  }
  return out;
}

function erode(m, w, h, r){        // 边界外视为 0，避免图像边缘被误腐蚀
  var out = m, n, i;
  for (var k = 0; k < r; k++){
    n = out.slice();
    for (var y = 0; y < h; y++){
      for (var x = 0; x < w; x++){
        i = y * w + x;
        if (!out[i]) continue;
        if (y === 0 || y === h - 1 || x === 0 || x === w - 1 ||
            !out[i - w] || !out[i + w] || !out[i - 1] || !out[i + 1]) n[i] = 0;
      }
    }
    out = n;
  }
  return out;
}

function fillHoles(b, w, h){       // 填满被 b 包住的空腔（图钉白数字、圆环白字）
  var free = new Uint8Array(w * h), vis = new Uint8Array(w * h);
  var cur = [], i;
  for (i = 0; i < w * h; i++) free[i] = b[i] ? 0 : 1;
  function push(idx){ if (free[idx] && !vis[idx]){ vis[idx] = 1; cur.push(idx); } }
  for (i = 0; i < w; i++){ push(i); push((h - 1) * w + i); }
  for (i = 0; i < h; i++){ push(i * w); push(i * w + w - 1); }
  while (cur.length){
    var nx = [];
    for (var k = 0; k < cur.length; k++){
      var p = cur[k], y = (p / w) | 0, x = p % w;
      if (y > 0){ var a = p - w; if (free[a] && !vis[a]){ vis[a] = 1; nx.push(a); } }
      if (y < h - 1){ var c = p + w; if (free[c] && !vis[c]){ vis[c] = 1; nx.push(c); } }
      if (x > 0){ var d = p - 1; if (free[d] && !vis[d]){ vis[d] = 1; nx.push(d); } }
      if (x < w - 1){ var e = p + 1; if (free[e] && !vis[e]){ vis[e] = 1; nx.push(e); } }
    }
    cur = nx;
  }
  var res = new Uint8Array(w * h);
  for (i = 0; i < w * h; i++) res[i] = (b[i] || (free[i] && !vis[i])) ? 1 : 0;
  return res;
}

/* 行游程 + 并查集连通域。参数 mask 为 0/1 的 Uint8Array，长度 w*h。
   返回 labels（-1 表示背景）与 stats（下标即 label 值）。 */
function labelRuns(mask, w, h){
  var parent = [];
  function find(a){ while (parent[a] !== a){ parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
  function union(a, b){ var ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; }

  var rY = [], rS = [], rE = [], rID = [];
  var pS = [], pE = [], pID = [];
  for (var y = 0; y < h; y++){
    var cS = [], cE = [], cID = [], base = y * w, x = 0;
    while (x < w){
      if (mask[base + x]){
        var s = x;
        while (x < w && mask[base + x]) x++;
        var e = x - 1, id = parent.length;
        parent.push(id);
        for (var k = 0; k < pS.length; k++){
          if (pE[k] >= s && pS[k] <= e) union(id, pID[k]);
        }
        cS.push(s); cE.push(e); cID.push(id);
        rY.push(y); rS.push(s); rE.push(e); rID.push(id);
      } else x++;
    }
    pS = cS; pE = cE; pID = cID;
  }

  var roots = new Map(), labels = new Int32Array(w * h).fill(-1);
  var st = [];
  for (var i = 0; i < rID.length; i++){
    var rt = find(rID[i]);
    var li = roots.get(rt);
    if (li === undefined){
      li = st.length; roots.set(rt, li);
      st.push({ area:0, minx:w, maxx:-1, miny:h, maxy:-1, sumx:0, sumy:0 });
    }
    var s2 = st[li], yy = rY[i], ss2 = rS[i], ee = rE[i];
    s2.area += ee - ss2 + 1;
    if (ss2 < s2.minx) s2.minx = ss2;
    if (ee > s2.maxx) s2.maxx = ee;
    if (yy < s2.miny) s2.miny = yy;
    if (yy > s2.maxy) s2.maxy = yy;
    for (var xx = ss2; xx <= ee; xx++) labels[yy * w + xx] = li;
  }
  return { labels: labels, stats: st };
}

/* ---------- 主流程 ---------- */
function processImage(src, o){
  var t0 = performance.now();
  var W = src.width, H = src.height, N = W * H;
  var d = src.data;

  var R = new Uint8Array(N), G = new Uint8Array(N), B = new Uint8Array(N);
  var VAL = new Uint8Array(N), MN = new Uint8Array(N), SAT = new Uint8Array(N);
  for (var i = 0, p = 0; i < N; i++, p += 4){
    var r = d[p], g = d[p + 1], b = d[p + 2];
    R[i] = r; G[i] = g; B[i] = b;
    var mx = r > g ? r : g; if (b > mx) mx = b;
    var mn = r < g ? r : g; if (b < mn) mn = b;
    VAL[i] = mx; MN[i] = mn;
    SAT[i] = mx > 0 ? Math.floor((mx - mn) * 255 / mx) : 0;
  }

  /* 1. 卡片上边界：卡片里有彩色渐变尺和头像会打断「连续白行」，
        所以先对白行占比做边缘填充的滑动平均 */
  var whiteRow = new Float32Array(H);
  for (var y = 0; y < H; y++){
    var cnt = 0, base = y * W;
    for (var x = 0; x < W; x++){
      var q = base + x;
      if (VAL[q] > 238 && SAT[q] < 45) cnt++;
    }
    whiteRow[y] = cnt / W;
  }
  var k = Math.max(9, (((H / 27) | 0) | 1));
  var sm = new Float32Array(H);
  for (y = 0; y < H; y++){
    var a = 0, a0 = y - (k >> 1), a1 = y + (k >> 1);
    for (var j = a0; j <= a1; j++) a += whiteRow[j < 0 ? 0 : (j > H - 1 ? H - 1 : j)];
    sm[y] = a / k;
  }
  var cardTop = H;
  for (y = H - 1; y >= 0 && sm[y] > 0.55; y--) cardTop = y;
  if (cardTop < H * 0.25) cardTop = H;
  var mapH = cardTop;

  /* 2. 卡片面板左右边界与圆角 */
  var panelMask = new Uint8Array(N);
  var panelX0 = 0, panelX1 = W - 1;
  if (cardTop < H){
    var b0 = Math.min(H - 1, cardTop + 60), b1 = H - 20;
    var colw = new Float32Array(W);
    for (x = 0; x < W; x++){
      var c2 = 0, tot = 0;
      for (y = b0; y < b1; y++){
        tot++;
        var q2 = y * W + x;
        if (VAL[q2] > 232 && SAT[q2] < 40) c2++;
      }
      colw[x] = tot ? c2 / tot : 0;
    }
    panelX0 = -1; panelX1 = -1;
    for (x = 0; x < W; x++) if (colw[x] > 0.55){ if (panelX0 < 0) panelX0 = x; panelX1 = x; }
    if (panelX0 < 0){ panelX0 = 0; panelX1 = W - 1; }
    var radius = 40;
    for (y = cardTop; y < H; y++){
      var ins0 = 0, ins1 = 0;
      if (y - cardTop < radius){
        for (x = panelX0; x <= Math.min(W - 1, panelX0 + radius); x++){
          var q3 = y * W + x;
          if (VAL[q3] > 232 && SAT[q3] < 40){ ins0 = x - panelX0; break; }
        }
        for (x = panelX1; x >= Math.max(0, panelX1 - radius); x--){
          var q4 = y * W + x;
          if (VAL[q4] > 232 && SAT[q4] < 40){ ins1 = panelX1 - x; break; }
        }
      }
      for (x = panelX0 + ins0; x <= panelX1 - ins1; x++) panelMask[y * W + x] = 1;
    }
  }

  /* 3. 地图底色：低饱和像素的 4096 桶众数 */
  var bins = new Int32Array(4096);
  for (i = 0; i < mapH * W; i++){
    if (SAT[i] >= 90) continue;
    bins[((R[i] >> 4) << 8) | ((G[i] >> 4) << 4) | (B[i] >> 4)]++;
  }
  var bestBin = 0;
  for (i = 1; i < 4096; i++) if (bins[i] > bins[bestBin]) bestBin = i;
  var sr = 0, sg = 0, sb = 0, sn = 0;
  for (i = 0; i < mapH * W; i++){
    if (SAT[i] >= 90) continue;
    if ((((R[i] >> 4) << 8) | ((G[i] >> 4) << 4) | (B[i] >> 4)) !== bestBin) continue;
    sr += R[i]; sg += G[i]; sb += B[i]; sn++;
  }
  var bgr = sr / sn, bgg = sg / sn, bgb = sb / sn;
  var BG = new Float32Array(N);
  for (i = 0; i < N; i++){
    var dr = R[i] - bgr, dg = G[i] - bgg, db = B[i] - bgb;
    BG[i] = Math.sqrt(dr * dr + dg * dg + db * db);
  }

  var A = new Float32Array(N);
  var cardA = null;   /* 卡片文字自己的 alpha（7c 白底反解只认它） */
  var cardU = null;   /* 参与白底反解的像素掩码 */

  /* 局部封口：本体 + 内部白字 + 贴身白描边
     白描边不能只按「离底色远」取色 —— 白色道路常从图钉旁擦过，会抠出一截白条。
     改用窗口内白像素连通域：触及窗口边框的是道路（延伸到窗外），只有被窗口
     完整包住的白色小团块才是描边或白字。 */
  function seal(comp, w, h, x0, x1, y0, y1, grow){
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(W - 1, x1); y1 = Math.min(H - 1, y1);
    var ww = x1 - x0 + 1, hh = y1 - y0 + 1;
    if (ww <= 0 || hh <= 0) return;
    var bb = new Uint8Array(ww * hh), i2, xx, yy;
    for (yy = 0; yy < hh; yy++)
      for (xx = 0; xx < ww; xx++)
        bb[yy * ww + xx] = comp[(yy + y0) * w + (xx + x0)];

    /* 开运算：地名文字是深灰低饱和、和图钉同色，笔画常与图钉相连，
       用 3 次腐蚀削掉细笔画，再膨胀回来 */
    bb = erode(bb, ww, hh, 3);
    bb = dilate(bb, ww, hh, 3);

    var lc = labelRuns(bb, ww, hh), big = -1, ba = 0;
    for (i2 = 0; i2 < lc.stats.length; i2++)
      if (lc.stats[i2].area > ba){ ba = lc.stats[i2].area; big = i2; }
    if (big >= 0){
      var nb = new Uint8Array(ww * hh);
      for (i2 = 0; i2 < ww * hh; i2++) nb[i2] = lc.labels[i2] === big ? 1 : 0;
      bb = nb;
    }
    var near = dilate(bb, ww, hh, grow + 1);

    var white = new Uint8Array(ww * hh);
    for (yy = 0; yy < hh; yy++)
      for (xx = 0; xx < ww; xx++){
        var q = (yy + y0) * w + (xx + x0);
        white[yy * ww + xx] = (MN[q] > 195 && BG[q] > 30) ? 1 : 0;
      }
    var lw = labelRuns(white, ww, hh), keepW = new Uint8Array(ww * hh);
    for (i2 = 0; i2 < lw.stats.length; i2++){
      var s3 = lw.stats[i2];
      var touches = s3.minx <= 0 || s3.miny <= 0 || s3.maxx >= ww - 1 || s3.maxy >= hh - 1;
      if (touches || s3.area > 5000) continue;
      for (yy = s3.miny; yy <= s3.maxy; yy++)
        for (xx = s3.minx; xx <= s3.maxx; xx++)
          if (lw.labels[yy * ww + xx] === i2) keepW[yy * ww + xx] = 1;
    }
    var region = fillHoles(bb, ww, hh);
    for (i2 = 0; i2 < ww * hh; i2++)
      if (keepW[i2] && near[i2]) region[i2] = 1;

    for (yy = 0; yy < hh; yy++)
      for (xx = 0; xx < ww; xx++)
        if (region[yy * ww + xx]) A[(yy + y0) * w + (xx + x0)] = 1;
  }

  /* 4. 轨迹线：S≈0.9~1.0；橙色高速路 S≈0.62、水体 S≈0.49，
        阈值必须高于 0.7，否则整条高速公路会被当成轨迹抠出来 */
  var soft = new Float32Array(N);
  var selRoute = new Uint8Array(N);
  if (o.keepRoute){
    var binm = new Uint8Array(N);
    for (i = 0; i < mapH * W; i++){
      if (BG[i] < 26) continue;
      var v = ss(o.satLo - 0.12, o.satLo + 0.04, SAT[i] / 255)
            * ss(o.valLo - 0.10, o.valLo + 0.04, VAL[i] / 255);
      soft[i] = v;
      if (v > 0.40) binm[i] = 1;
    }
    var lr = labelRuns(binm, W, H);
    var keepR = new Uint8Array(lr.stats.length);
    for (i = 0; i < lr.stats.length; i++){
      var s4 = lr.stats[i], w4 = s4.maxx - s4.minx + 1, h4 = s4.maxy - s4.miny + 1;
      if (w4 <= 0 || h4 <= 0) continue;
      /* 轨迹是细长连通带：最长边常 >90。
         短段另开一条活路，但必须够亮：轨迹芯部 V≈246，而绿地 POI 图标
         （穹庐山那个水滴）V≈187、51×47、fill 0.22 —— 只按 fill 放宽会把
         图标整块吞进来，在左上角多出一个绿色 V 形。 */
      var mv4 = 0, cnt4 = 0;
      for (var y4 = s4.miny; y4 <= s4.maxy; y4++)
        for (var x4 = s4.minx; x4 <= s4.maxx; x4++)
          if (lr.labels[y4 * W + x4] === i){ mv4 += VAL[y4 * W + x4]; cnt4++; }
      if (cnt4) mv4 /= cnt4;
      var longEnough = Math.max(w4, h4) >= 90;
      var shortBright = Math.max(w4, h4) >= 40 && mv4 >= 230 && w4 * h4 >= 1200;
      if (s4.area >= 400 && (longEnough || shortBright) && s4.area < N * 0.45) keepR[i] = 1;
    }

    /* 4b. 续接：轨迹被图钉、起终点标记、路名压过的地方会被门槛切碎成
        几十像素的小段，主干保住了、碎段丢掉，视觉上就是「中间被吞了」。
        这里把「与已保留轨迹膨胀 3px 后接触」的碎段捡回来；孤立的路名文字、
        POI 图标离主干远，碰不到，仍然会被挡在外面。 */
    var grow = new Uint8Array(N);
    for (i = 0; i < N; i++){
      var lk0 = lr.labels[i];
      grow[i] = (lk0 >= 0 && keepR[lk0]) ? 1 : 0;
    }
    for (var it3 = 0; it3 < 3; it3++){
      var nx3 = grow.slice(0);
      for (var y13 = 0; y13 < mapH; y13++){
        for (var x13 = 0; x13 < W; x13++){
          var q13b = y13 * W + x13;
          if (nx3[q13b]) continue;
          if ((x13 > 0 && grow[q13b - 1]) || (x13 < W - 1 && grow[q13b + 1]) ||
              (y13 > 0 && grow[q13b - W]) || (y13 < mapH - 1 && grow[q13b + W])) nx3[q13b] = 1;
        }
      }
      grow = nx3;
    }
    for (i = 0; i < lr.stats.length; i++){
      var s5 = lr.stats[i];
      if (keepR[i] || s5.area < 120 || s5.area >= N * 0.45) continue;
      var hit5 = false;
      for (var y15 = s5.miny; y15 <= s5.maxy && !hit5; y15++)
        for (var x15 = s5.minx; x15 <= s5.maxx; x15++)
          if (lr.labels[y15 * W + x15] === i && grow[y15 * W + x15]){ hit5 = true; break; }
      if (hit5) keepR[i] = 1;
    }

    for (i = 0; i < N; i++){
      var li2 = lr.labels[i];
      if (li2 >= 0 && keepR[li2]){ A[i] = soft[i]; selRoute[i] = 1; }
    }
  }

  /* 5. 公里数标号：深灰水滴 + 白数字，实测 w64~65 h77~78 fill0.60~0.67 */
  var pinCore = new Uint8Array(N);   /* 深灰本体，不含外圈白描边 */
  var pinList = [];
  if (o.keepPins){
    var pinm = new Uint8Array(N);
    for (i = 0; i < mapH * W; i++)
      if (VAL[i] <= o.pinV && SAT[i] <= 110) pinm[i] = 1;
    var lp = labelRuns(pinm, W, H);
    for (i = 0; i < lp.stats.length; i++){
      var s5 = lp.stats[i], w5 = s5.maxx - s5.minx + 1, h5 = s5.maxy - s5.miny + 1;
      if (w5 <= 0 || h5 <= 0) continue;
      var fillR = s5.area / (w5 * h5);
      if (s5.area >= 1200 && w5 >= 40 && w5 <= 110 && h5 >= 40 && h5 <= 115 && fillR >= 0.52){
        var comp = new Uint8Array(N);
        for (var q5 = s5.miny; q5 <= s5.maxy; q5++)
          for (var x5 = s5.minx; x5 <= s5.maxx; x5++)
            if (lp.labels[q5 * W + x5] === i){ comp[q5 * W + x5] = 1; pinCore[q5 * W + x5] = 1; }
        seal(comp, W, H, s5.minx - 3, s5.maxx + 3, s5.miny - 3, s5.maxy + 4, 2);
        pinList.push(s5);
      }
    }
  }

  /* 6. 起终点：红 (227,61,28) S=0.85 / 蓝 (28,155,219) S=0.87
        红色 POI 图标 S=0.63、橙色高速路 S=0.62 —— 靠 S≥0.75 且 G<130 排除 */
  if (o.keepMarks){
    var redm = new Uint8Array(N), bluem = new Uint8Array(N);
    for (i = 0; i < mapH * W; i++){
      if (R[i] > 150 && R[i] - G[i] > 80 && R[i] - B[i] > 90 && SAT[i] > 190 && G[i] < 130) redm[i] = 1;
      if (B[i] > 150 && B[i] - R[i] > 80 && B[i] - G[i] > 40 && SAT[i] > 190) bluem[i] = 1;
    }
    [redm, bluem].forEach(function(m){
      var lm = labelRuns(m, W, H);
      for (var j = 0; j < lm.stats.length; j++){
        var s6 = lm.stats[j], w6 = s6.maxx - s6.minx + 1, h6 = s6.maxy - s6.miny + 1;
        if (s6.area < 600 || w6 > 130 || h6 > 130 || w6 < 25 || h6 < 25) continue;
        var comp2 = new Uint8Array(N);
        for (var yy6 = s6.miny; yy6 <= s6.maxy; yy6++)
          for (var xx6 = s6.minx; xx6 <= s6.maxx; xx6++)
            if (lm.labels[yy6 * W + xx6] === j) comp2[yy6 * W + xx6] = 1;
        seal(comp2, W, H, s6.minx - 8, s6.maxx + 8, s6.miny - 8, s6.maxy + 8, 8);
      }
    });
  }

  /* 6b. 桥接断口：图钉的白色描边会把从旁边擦过的轨迹整段盖住，
         在原图里那段像素根本不存在，调阈值救不回来，只能补线。
         只在「两个端头都贴着同一个图钉、缺口 <=70px」时补，避免凭空连线。 */
  var CR = null, CG = null, CB = null;
  if (o.keepRoute && pinList.length){
    CR = R.slice(0); CG = G.slice(0); CB = B.slice(0);

    function coreColor(px, py, rad){
      rad = rad || 9;
      var xa = Math.max(0, px - rad), xb = Math.min(W - 1, px + rad);
      var ya = Math.max(0, py - rad), yb = Math.min(H - 1, py + rad);
      var cr = [], cg = [], cb = [], k2;
      for (var yy2 = ya; yy2 <= yb; yy2++)
        for (var xx2 = xa; xx2 <= xb; xx2++){
          k2 = yy2 * W + xx2;
          if (selRoute[k2] && soft[k2] > 0.9){ cr.push(R[k2]); cg.push(G[k2]); cb.push(B[k2]); }
        }
      if (cr.length < 4){
        cr = []; cg = []; cb = [];
        for (var yy3 = ya; yy3 <= yb; yy3++)
          for (var xx3 = xa; xx3 <= xb; xx3++){
            k2 = yy3 * W + xx3;
            if (selRoute[k2]){ cr.push(R[k2]); cg.push(G[k2]); cb.push(B[k2]); }
          }
      }
      if (!cr.length) return [R[py * W + px], G[py * W + px], B[py * W + px]];
      function med(arr){
        var s = arr.slice().sort(function(a, b){ return a - b; });
        return s[s.length >> 1];
      }
      return [med(cr), med(cg), med(cb)];
    }

    function drawBridge(p0, p1, c0, c1){
      var bw = 7.5, half = bw / 2;
      var x0b = Math.max(0, Math.floor(Math.min(p0[0], p1[0]) - half - 3));
      var x1b = Math.min(W - 1, Math.ceil(Math.max(p0[0], p1[0]) + half + 3));
      var y0b = Math.max(0, Math.floor(Math.min(p0[1], p1[1]) - half - 3));
      var y1b = Math.min(H - 1, Math.ceil(Math.max(p0[1], p1[1]) + half + 3));
      var dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      var L2 = Math.max(dx * dx + dy * dy, 1e-6);
      var mset = [];
      for (var yy4 = y0b; yy4 <= y1b; yy4++)
        for (var xx4 = x0b; xx4 <= x1b; xx4++){
          var t = ((xx4 - p0[0]) * dx + (yy4 - p0[1]) * dy) / L2;
          t = t < 0 ? 0 : (t > 1 ? 1 : t);
          var dd2 = Math.sqrt(Math.pow(xx4 - (p0[0] + t * dx), 2)
                            + Math.pow(yy4 - (p0[1] + t * dy), 2));
          var aa = ss(half + 0.9, half - 0.9, dd2);
          if (aa <= 0.02) continue;
          var k3 = yy4 * W + xx4;
          if (aa > A[k3]) A[k3] = aa;
          mset.push([k3, t, aa]);
        }
      /* 颜色写进：①原本空的像素 ②桥线附近、不属于图钉深灰芯的像素。
         ②是为了把白描边被压住那一小块也染掉，否则缺口尽头留个白楔子。 */
      for (var mi = 0; mi < mset.length; mi++){
        var k4 = mset[mi][0], t2 = mset[mi][1];
        if (!pinCore[k4]){
          CR[k4] = c0[0] + (c1[0] - c0[0]) * t2;
          CG[k4] = c0[1] + (c1[1] - c0[1]) * t2;
          CB[k4] = c0[2] + (c1[2] - c0[2]) * t2;
        } else if (mset[mi][2] > 0.5){
          /* 深灰芯上不染色，保持水滴干净 */
        }
      }
    }

    var nbr = 0;
    for (var pi = 0; pi < pinList.length; pi++){
      var sp = pinList[pi];
      var pcx = (sp.minx + sp.maxx) / 2, pcy = (sp.miny + sp.maxy) / 2;
      var padv = 18;
      var wx0 = Math.max(0, sp.minx - padv), wx1 = Math.min(W - 1, sp.maxx + padv);
      var wy0 = Math.max(0, sp.miny - padv), wy1 = Math.min(H - 1, sp.maxy + padv);
      var wwd = wx1 - wx0 + 1, whd = wy1 - wy0 + 1;
      var winm = new Uint8Array(wwd * whd);
      for (var wy = 0; wy < whd; wy++)
        for (var wx = 0; wx < wwd; wx++)
          winm[wy * wwd + wx] = selRoute[(wy + wy0) * W + (wx + wx0)];
      var wl = labelRuns(winm, wwd, whd), reps = [];
      for (var wj = 0; wj < wl.stats.length; wj++){
        var bestd = 1e18, bx = 0, by = 0, na = 0;
        var wsj = wl.stats[wj];
        for (var y5 = wsj.miny; y5 <= wsj.maxy; y5++)
          for (var x5b = wsj.minx; x5b <= wsj.maxx; x5b++){
            if (wl.labels[y5 * wwd + x5b] !== wj) continue;
            na++;
            var gx = x5b + wx0, gy = y5 + wy0;
            var dq = (gx - pcx) * (gx - pcx) + (gy - pcy) * (gy - pcy);
            if (dq < bestd){ bestd = dq; bx = gx; by = gy; }
          }
        if (na >= 8) reps.push([bx, by]);
      }
      if (reps.length < 2) continue;
      var bestPair = null;
      for (var ai = 0; ai < reps.length; ai++)
        for (var bi = ai + 1; bi < reps.length; bi++){
          var ddx = reps[ai][0] - reps[bi][0], ddy = reps[ai][1] - reps[bi][1];
          var dl = Math.sqrt(ddx * ddx + ddy * ddy);
          if (!bestPair || dl > bestPair[0]) bestPair = [dl, ai, bi];
        }
      if (!bestPair) continue;
      var dlen = bestPair[0], ra = reps[bestPair[1]], rb = reps[bestPair[2]];
      var lim = Math.max(sp.maxx - sp.minx, sp.maxy - sp.miny) / 2 + 22;
      if (dlen < 12 || dlen > 70) continue;
      if (Math.max(Math.hypot(ra[0] - pcx, ra[1] - pcy),
                   Math.hypot(rb[0] - pcx, rb[1] - pcy)) > lim) continue;
      drawBridge(ra, rb, coreColor(ra[0], ra[1]), coreColor(rb[0], rb[1]));
      nbr++;
    }
  }
  if (!CR){ CR = R; CG = G; CB = B; }


  if (o.keepCard && cardTop < H){
    /* 面板内缩 3px：卡片边缘是白→绿的抗锯齿过渡，会留下一条灰白细线 */
    var inner = new Uint8Array(W * (H - cardTop));
    for (i = 0; i < W * (H - cardTop); i++) inner[i] = panelMask[cardTop * W + i];
    inner = erode(inner, W, H - cardTop, 3);
    cardA = new Float32Array(N);   /* 只记卡片文字自己的 alpha，供 7c 反解用 */
    cardU = new Uint8Array(N);     /* 该像素是否做白底反解（彩色品牌色不做） */
    for (var yy7 = cardTop; yy7 < H; yy7++){
      for (var xx7 = 0; xx7 < W; xx7++){
        var q7 = yy7 * W + xx7;
        /* 墨量模型：观测 = 墨色*a + 255*(1-a) → a = (255-观测)/(255-墨色)。
           不用「越白越透」的平滑映射：那样 mn=210 的抗锯齿边会得到 a=0.87，
           配近白原色压到深色底上就是一圈白雾（用户反馈的白边）。 */
        var a7 = (255 - MN[q7]) / (255 - INK);
        if (a7 > 1) a7 = 1; else if (a7 < 0) a7 = 0;
        /* 彩色元素（绿色 logo、彩色渐变尺）不是「白底上的灰墨」，
           墨量模型会把品牌色拉暗；它们改用「越白越透」，且 7c 不做反解。 */
        var chroma7 = SAT[q7] >= 60;
        if (chroma7) a7 = ss(250, 206, MN[q7]);
        if (SAT[q7] > 52 && MN[q7] > 170) a7 = 0;   // 剔除地图绿的残留
        if (!inner[(yy7 - cardTop) * W + xx7]) a7 = 0;
        if (a7 < 0.08) a7 = 0;
        if (o.cardMode === 'solid') a7 = a7 > 0.28 ? 1 : 0;
        cardA[q7] = a7;
        if (a7 > 0 && !chroma7 && a7 < 0.985) cardU[q7] = 1;
        if (a7 > A[q7]) A[q7] = a7;
      }
    }
  }

  /* 7a. 清碎块：没有暗芯的浅色团块（卡片顶部拖拽胶囊、文字抗锯齿虚边）
         与地图区的零星碎点 */
  (function(){
    var al0 = new Uint8Array(N);
    for (var i2 = 0; i2 < N; i2++) al0[i2] = (A[i2] * 255 >= 4) ? 1 : 0;
    var lc2 = labelRuns(al0, W, H);
    for (var j = 0; j < lc2.stats.length; j++){
      var s7 = lc2.stats[j];
      if (s7.area >= 2500) continue;
      var darkest = 255;
      for (var y7 = s7.miny; y7 <= s7.maxy; y7++)
        for (var x7 = s7.minx; x7 <= s7.maxx; x7++){
          var q7 = y7 * W + x7;
          if (lc2.labels[q7] === j && MN[q7] < darkest) darkest = MN[q7];
        }
      var drop = false;
      if (s7.miny >= cardTop){
        if (darkest > 210) drop = true;
      } else if (s7.area < 30) drop = true;
      if (drop)
        for (var y8 = s7.miny; y8 <= s7.maxy; y8++)
          for (var x8 = s7.minx; x8 <= s7.maxx; x8++){
            var q8 = y8 * W + x8;
            if (lc2.labels[q8] === j) A[q8] = 0;
          }
    }
  })();

  /* 7b. 头像：圆形实拍照片 + 右下角蓝色性别徽标。
     不能把 bbox 整块置成不透明 —— 四周会带出白描边锯齿、地图绿抗锯齿、
     以及压在头像背后的小蓝点（POI），在深色底上就是一圈杂色。
     头像是几何圆，所以「拟合圆 + 圆内实心」，半径外扩 4.5px 把白描边吃进来。 */
  if (cardTop < H){
    var ax0 = Math.floor(W * 0.70), ax1 = W;
    var ay0 = Math.max(0, cardTop - 190), ay1 = Math.min(H, cardTop + 200);
    var aw = ax1 - ax0, ah = ay1 - ay0;
    var ph = new Uint8Array(aw * ah);
    for (var y9 = 0; y9 < ah; y9++)
      for (var x9 = 0; x9 < aw; x9++){
        var q9 = (y9 + ay0) * W + (x9 + ax0);
        ph[y9 * aw + x9] = (BG[q9] > 42 && MN[q9] < 238) ? 1 : 0;
      }
    var la = labelRuns(ph, aw, ah), best = -1, barea = 0;
    for (var j2 = 0; j2 < la.stats.length; j2++){
      var s8 = la.stats[j2], w8 = s8.maxx - s8.minx + 1, h8 = s8.maxy - s8.miny + 1;
      if (w8 < 90 || h8 < 90 || w8 > 300 || h8 > 300) continue;
      if (Math.max(w8, h8) / Math.min(w8, h8) > 1.35) continue;
      if (s8.area > barea){ barea = s8.area; best = j2; }
    }
    if (best >= 0){
      var s9 = la.stats[best];
      /* 圆拟合：只用团块的上弧（每列第一个像素）+ 左弧（每行第一个像素），
         这两段不会被右下角的徽标污染。 */
      var ptsX = [], ptsY = [];
      for (var xc = s9.minx; xc <= s9.maxx; xc++){
        for (var yc = s9.miny; yc <= s9.maxy; yc++)
          if (la.labels[yc * aw + xc] === best){ ptsX.push(xc + ax0); ptsY.push(yc + ay0); break; }
      }
      for (var yc2 = s9.miny; yc2 <= s9.maxy; yc2++){
        for (var xc2 = s9.minx; xc2 <= s9.maxx; xc2++)
          if (la.labels[yc2 * aw + xc2] === best){ ptsX.push(xc2 + ax0); ptsY.push(yc2 + ay0); break; }
      }
      var dcx = 0, dcy = 0, dr = 0, got = false;
      if (ptsX.length >= 30){
        var px2 = ptsX.slice(), py2 = ptsY.slice();
        for (var it = 0; it < 5; it++){
          /* 解 [2x 2y 1]·[cx cy c] = x²+y²（3×3 正规方程，克拉默法则） */
          var Sxx = 0, Sxy = 0, Sx = 0, Syy = 0, Sy = 0, n = px2.length;
          var Sxz = 0, Syz = 0, Sz = 0;
          for (var k9 = 0; k9 < n; k9++){
            var ex = 2 * px2[k9], ey = 2 * py2[k9];
            var ez = px2[k9] * px2[k9] + py2[k9] * py2[k9];
            Sxx += ex * ex; Sxy += ex * ey; Sx += ex;
            Syy += ey * ey; Sy += ey; Sxz += ex * ez; Syz += ey * ez; Sz += ez;
          }
          var det = Sxx * (Syy * n - Sy * Sy) - Sxy * (Sxy * n - Sy * Sx) + Sx * (Sxy * Sy - Syy * Sx);
          if (Math.abs(det) < 1e-9) break;
          var detX = Sxz * (Syy * n - Sy * Sy) - Sxy * (Syz * n - Sy * Sz) + Sx * (Syz * Sy - Syy * Sz);
          var detY = Sxx * (Syz * n - Sy * Sz) - Sxz * (Sxy * n - Sy * Sx) + Sx * (Sxy * Sz - Syz * Sx);
          var detC = Sxx * (Syy * Sz - Syz * Sy) - Sxy * (Sxy * Sz - Syz * Sx) + Sxz * (Sxy * Sy - Syy * Sx);
          var nc = detX / det, ny = detY / det, cc2 = detC / det;
          var r2 = cc2 + nc * nc + ny * ny;
          if (r2 <= 0) break;
          dcx = nc; dcy = ny; dr = Math.sqrt(r2); got = true;
          var nx2 = [], ny2 = [];
          for (var k10 = 0; k10 < px2.length; k10++){
            var dd3 = Math.abs(Math.hypot(px2[k10] - dcx, py2[k10] - dcy) - dr);
            if (dd3 < 3){ nx2.push(px2[k10]); ny2.push(py2[k10]); }
          }
          if (nx2.length < 30 || nx2.length === px2.length) break;
          px2 = nx2; py2 = ny2;
        }
      }
      if (!got || dr <= 20){
        dcx = (s9.minx + s9.maxx) / 2 + ax0;
        dcy = (s9.miny + s9.maxy) / 2 + ay0;
        dr = Math.max(s9.maxx - s9.minx, s9.maxy - s9.miny) / 2;
        got = false;
      }
      var rad = dr + 4.5;   /* 外扩吃进白描边：白环是两步路画在头像上的，属头像本体 */

      /* 蓝徽标：强蓝、圆、面积够；压在头像右下，一半在头像圆外 */
      var blm = new Uint8Array(aw * ah);
      for (var y11 = 0; y11 < ah; y11++)
        for (var x11 = 0; x11 < aw; x11++){
          var q11 = (y11 + ay0) * W + (x11 + ax0);
          if (B[q11] > 170 && B[q11] - R[q11] > 60 && B[q11] - G[q11] > 25 && SAT[q11] > 110)
            blm[y11 * aw + x11] = 1;
        }
      var lb3 = labelRuns(blm, aw, ah), badge = null;
      for (var j3 = 0; j3 < lb3.stats.length; j3++){
        var bs = lb3.stats[j3];
        var bw = bs.maxx - bs.minx + 1, bh = bs.maxy - bs.miny + 1;
        if (bs.area < 300 || bw > 90 || bh > 90 || bw < 18 || bh < 18) continue;
        if (Math.max(bw, bh) / Math.min(bw, bh) > 1.4) continue;
        var bdx = (bs.minx + bs.maxx) / 2 + ax0, bdy = (bs.miny + bs.maxy) / 2 + ay0;
        if (Math.hypot(bdx - dcx, bdy - dcy) <= rad + Math.max(bw, bh)){
          badge = [bdx, bdy, Math.max(bw, bh) / 2 + 1.5];
          break;
        }
      }

      for (var y12 = 0; y12 < ah; y12++){
        for (var x12 = 0; x12 < aw; x12++){
          var q12 = (y12 + ay0) * W + (x12 + ax0);
          var dAv = Math.hypot(x12 + ax0 - dcx, y12 + ay0 - dcy);
          /* 圆边向内收 1px 再软化：外扩的 rad 之外原本还留着一圈
             半透明地图绿（实测 alpha 中位 33），缩放到别的底上就是毛边 */
          var aAv = ss(rad - 1.0, rad - 3.0, dAv);
          if (dAv > rad - 1.0 && MN[q12] > 185) aAv = 0;
          if (badge){
            var dBd = Math.hypot(x12 + ax0 - badge[0], y12 + ay0 - badge[1]);
            aAv = Math.max(aAv, ss(badge[2] - 0.5, badge[2] - 2.5, dBd));
          }
          if (o.keepAvatar){
            if (aAv > A[q12]) A[q12] = aAv;
          } else if (aAv > 0.02){
            /* 剔除时要把整圆（含外扩）清零，否则抗锯齿边会留成一圈绿毛 */
            A[q12] = 0;
          }
        }
      }
    }
  }

  /* 7c. 卡片区白底反解：卡片是白底深字，若只把「白到什么程度」当 alpha、
          RGB 仍留原值，抗锯齿边就是「近白 + 低 alpha」，压深色底仍是一层白雾。
         按 观测 = 原色*a + 255*(1-a) 反解出原色（只在卡片区；地图区底色是绿，
         套这个公式会算错，而那里 alpha 接近 1 本来就不需要反解）。
         只对「来自卡片文字那一步」的 alpha 反解：头像/徽标是实拍照片，
         不是画在白底上的，套白底公式会把它们变暗。 */
  if (cardTop < H && cardA){
    if (CR === R){ CR = R.slice(0); CG = G.slice(0); CB = B.slice(0); }
    for (var yy13 = cardTop; yy13 < H; yy13++){
      for (var xx13 = 0; xx13 < W; xx13++){
        var q13 = yy13 * W + xx13;
        var a13 = cardA[q13];
        if (a13 <= 0.02 || a13 >= 0.985 || !cardU[q13]) continue;
        var inv = (1 - a13) * 255;
        var cr2 = (R[q13] - inv) / a13;
        var cg2 = (G[q13] - inv) / a13;
        var cb2 = (B[q13] - inv) / a13;
        CR[q13] = cr2 < 0 ? 0 : (cr2 > 255 ? 255 : cr2);
        CG[q13] = cg2 < 0 ? 0 : (cg2 > 255 ? 255 : cg2);
        CB[q13] = cb2 < 0 ? 0 : (cb2 > 255 ? 255 : cb2);
      }
    }
  }

  /* 8. 输出 */
  var al = new Uint8Array(N);
  for (i = 0; i < N; i++){
    var av2 = A[i] * 255;
    al[i] = av2 < 4 ? 0 : (av2 > 255 ? 255 : av2 | 0);
  }

  // 内容包围盒：自动裁空白用它，手动裁剪也拿它当初始框的位置
  var minx = W, maxx = -1, miny = H, maxy = -1;
  for (y = 0; y < H; y++)
    for (x = 0; x < W; x++)
      if (al[y * W + x] > 2){
        if (x < minx) minx = x; if (x > maxx) maxx = x;
        if (y < miny) miny = y; if (y > maxy) maxy = y;
      }
  var bbox = maxx > minx ? { x: minx, y: miny, w: maxx - minx + 1, h: maxy - miny + 1 } : null;

  var outW = W, outH = H, offX = 0, offY = 0;
  if (o.crop){
    // 手动裁剪优先级最高：o.crop 用原图坐标，这里只做边界收敛
    var cx0 = Math.max(0, Math.round(o.crop.x)), cy0 = Math.max(0, Math.round(o.crop.y));
    var cx1 = Math.min(W, Math.round(o.crop.x + o.crop.w));
    var cy1 = Math.min(H, Math.round(o.crop.y + o.crop.h));
    if (cx1 - cx0 >= 1 && cy1 - cy0 >= 1){
      offX = cx0; offY = cy0; outW = cx1 - cx0; outH = cy1 - cy0;
    }
  } else if (o.autoCrop && bbox){
    var pad = 10;
    offX = Math.max(0, bbox.x - pad); offY = Math.max(0, bbox.y - pad);
    outW = Math.min(W, bbox.x + bbox.w + pad) - offX;
    outH = Math.min(H, bbox.y + bbox.h + pad) - offY;
  }

  var out = new ImageData(outW, outH);
  var od = out.data;
  for (y = 0; y < outH; y++){
    for (x = 0; x < outW; x++){
      var si = (y + offY) * W + (x + offX), di = (y * outW + x) * 4;
      var a8 = al[si];
      od[di] = CR[si]; od[di + 1] = CG[si]; od[di + 2] = CB[si];
      od[di + 3] = a8;
      if (a8 === 0){ od[di] = 0; od[di + 1] = 0; od[di + 2] = 0; }
    }
  }
  var kept = 0;
  for (i = 0; i < N; i++) if (al[i] > 2) kept++;
  return {
    data: out, kept: kept, total: N,
    ms: performance.now() - t0,
    cardTop: cardTop, cardDetected: cardTop < H,
    bbox: bbox,
    crop: { x: offX, y: offY, w: outW, h: outH },
    srcW: W, srcH: H,
    size: outW + '×' + outH
  };
}

global.LBLCore = { processImage: processImage };
})(typeof window !== "undefined" ? window : this);
