#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""两步路运动记录截图去底色 —— Python 参考实现（与 index.html 的 JS 算法一一对应）。

用途
----
网页版（index.html）是给用户日常用的；这个脚本用于：
  1) 批量处理多张截图；
  2) 在命令行核对网页版的抠图结果是否一致；
  3) 需要微调阈值时先在这里快速试，确认后再同步到网页。

用法
----
    python validate.py src/lb1.jpg out.png

输出 out.png（透明底 RGBA），并额外生成三张预览：
    out_on_dark.jpg / out_on_light.jpg / out_on_photo.jpg

依赖：numpy + Pillow（本机 Python 3 自带，无需 scipy / opencv）。
"""

import sys
import time

import numpy as np
from PIL import Image

# 头像默认剔除（它不是"运动信息"，且剔除后合成更干净）；需要保留就传 --avatar
KEEP_AVATAR = False

# 卡片文字的墨色：实测正文与数字最暗 53~58，图标 48 左右。alpha 用
# a = (255-mn)/(255-INK) 反推，INK 越小笔画越"实"；52 能让 210 那档抗锯齿边
# 得到 0.22 的低透明度，压深色底不再泛白雾。
INK = 52.0


# --------------------------------------------------------------------------
# 基础工具
# --------------------------------------------------------------------------
def ss(e0, e1, x):
    """smoothstep：x 从 e0 到 e1 平滑过渡到 0→1（e0 > e1 时反向）。"""
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def dilate(m, r=1):
    """方形结构元膨胀 r 次。逐次扩张比一次性半径 r 的方框更接近圆形。"""
    out = m.copy()
    for _ in range(r):
        n = out.copy()
        n[1:, :] |= out[:-1, :]
        n[:-1, :] |= out[1:, :]
        n[:, 1:] |= out[:, :-1]
        n[:, :-1] |= out[:, 1:]
        out = n
    return out


def erode(m, r=1):
    """方形结构元腐蚀 r 次。边界按 False 处理，否则图像边缘会被当成前景。"""
    out = m.copy()
    for _ in range(r):
        n = out.copy()
        n[1:, :] &= out[:-1, :]
        n[:-1, :] &= out[1:, :]
        n[:, 1:] &= out[:, :-1]
        n[:, :-1] &= out[:, 1:]
        n[0, :] = False
        n[-1, :] = False
        n[:, 0] = False
        n[:, -1] = False
        out = n
    return out


def fill_holes(b):
    """填内部空洞：从边界洪泛标记外部空腔，剩下没被标记的空腔就是洞。"""
    h, w = b.shape
    free = ~b
    vis = np.zeros((h, w), bool)
    cur = np.zeros((h, w), bool)
    cur[0, :] |= free[0, :]
    cur[-1, :] |= free[-1, :]
    cur[:, 0] |= free[:, 0]
    cur[:, -1] |= free[:, -1]
    while cur.any():
        vis |= cur
        n = cur.copy()
        n[1:, :] |= cur[:-1, :]
        n[:-1, :] |= cur[1:, :]
        n[:, 1:] |= cur[:, :-1]
        n[:, :-1] |= cur[:, 1:]
        cur = n & free & ~vis
    return b | (~vis & free)


def label_runs(mask):
    """四邻接连通域标注（行游程 + 并查集）。

    为什么不用 BFS：1260×2222 的图上逐个像素入栈要几十秒，行游程版是几十毫秒。
    返回 (labels, stats)：labels 是 int32 平面，-1 表示背景；
    stats[i] = {area, minx, maxx, miny, maxy}，下标即 label 值。
    """
    h, w = mask.shape
    parent = []

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)

    run_row, run_s, run_e = [], [], []
    for y in range(h):
        row = mask[y]
        x = 0
        while x < w:
            if not row[x]:
                x += 1
                continue
            s = x
            while x < w and row[x]:
                x += 1
            run_row.append(y)
            run_s.append(s)
            run_e.append(x - 1)
            parent.append(len(parent))

    starts = [0] * (h + 1)
    for y in run_row:
        starts[y + 1] += 1
    for y in range(h):
        starts[y + 1] += starts[y]

    # 相邻两行的游程只要横向有重叠就合并
    for i in range(len(run_row)):
        y = run_row[i]
        if y == 0:
            continue
        for j in range(starts[y - 1], starts[y]):
            if run_s[j] > run_e[i] or run_e[j] < run_s[i]:
                continue
            union(i, j)

    labels = np.full((h, w), -1, np.int32)
    roots = {}
    for i in range(len(run_row)):
        r = find(i)
        if r not in roots:
            roots[r] = len(roots)
        labels[run_row[i], run_s[i]:run_e[i] + 1] = roots[r]

    stats = []
    for _ in roots:
        stats.append({"area": 0, "minx": w, "maxx": -1, "miny": h, "maxy": -1})
    for i in range(len(run_row)):
        s = stats[labels[run_row[i], run_s[i]]]
        s["area"] += run_e[i] - run_s[i] + 1
        if run_s[i] < s["minx"]:
            s["minx"] = run_s[i]
        if run_e[i] > s["maxx"]:
            s["maxx"] = run_e[i]
        if run_row[i] < s["miny"]:
            s["miny"] = run_row[i]
        if run_row[i] > s["maxy"]:
            s["maxy"] = run_row[i]
    return labels, stats


# --------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------
def run(SRC, OUT, keep_avatar=KEEP_AVATAR, card_mode="unmatte",
        sat_lo=0.76, val_lo=0.72, pin_v=135, autocrop=False):
    t0 = time.time()
    img = np.asarray(Image.open(SRC).convert("RGB")).astype(np.uint8)
    H, W = img.shape[:2]
    N = W * H
    R = img[:, :, 0].astype(np.int16)
    G = img[:, :, 1].astype(np.int16)
    B = img[:, :, 2].astype(np.int16)
    MX = img.max(2).astype(np.float32)
    MN = img.min(2).astype(np.float32)
    VAL = MX
    SAT = np.where(MX > 0, (MX - MN) * 255.0 / np.maximum(MX, 1), 0).astype(np.float32)

    # ---- 1. 卡片上边界 ----------------------------------------------------
    # 卡片里有彩色渐变尺、头像会打断"连续白行"，所以先对白行占比做滑动平均，
    # 再从底往上找第一段稳定 >0.55 的行。pad 必须用 edge 模式：用 same 模式会
    # 因零填充把图像末尾拉低，导致检测到 cardTop = H（即认不出卡片）。
    white_row = ((VAL > 238) & (SAT < 45)).mean(axis=1)
    k = max(9, (H // 27) | 1)
    pad = np.pad(white_row, (k // 2, k // 2), mode="edge")
    sm = np.convolve(pad, np.ones(k) / k, mode="valid")
    card_top = H
    y = H - 1
    while y >= 0 and sm[y] > 0.55:
        card_top = y
        y -= 1
    if card_top < H * 0.25:
        card_top = H
    mapH = card_top
    print("cardTop = %d (H=%d)" % (card_top, H))

    # ---- 2. 卡片面板左右边界与圆角 ---------------------------------------
    panel_mask = np.zeros((H, W), bool)
    if card_top < H:
        band = slice(min(H - 1, card_top + 60), H - 20)
        colw = ((VAL[band] > 232) & (SAT[band] < 40)).mean(axis=0)
        okcol = colw > 0.55
        xs = np.flatnonzero(okcol)
        if len(xs):
            px0, px1 = int(xs[0]), int(xs[-1])
        else:
            px0, px1 = 0, W - 1
        radius = 40
        for yy in range(card_top, H):
            ins0 = ins1 = 0
            if yy - card_top < radius:
                for xx in range(px0, min(W - 1, px0 + radius) + 1):
                    if VAL[yy, xx] > 232 and SAT[yy, xx] < 40:
                        ins0 = xx - px0
                        break
                for xx in range(px1, max(0, px1 - radius) - 1, -1):
                    if VAL[yy, xx] > 232 and SAT[yy, xx] < 40:
                        ins1 = px1 - xx
                        break
            panel_mask[yy, px0 + ins0:px1 - ins1 + 1] = True
        print("卡片面板 x[%d,%d] y[%d,%d]" % (px0, px1, card_top, H - 1))

    # ---- 3. 地图底色 ------------------------------------------------------
    # 取低饱和像素的 4096 桶众数再求均值：地图绿占全图约 69%，众数必然稳定命中。
    flat = img[:mapH].reshape(-1, 3)
    satf = SAT[:mapH].reshape(-1)
    low = flat[satf < 90]
    key = ((low[:, 0] >> 4) << 8) | ((low[:, 1] >> 4) << 4) | (low[:, 2] >> 4)
    cnt = np.bincount(key, minlength=4096)
    best = int(np.argmax(cnt))
    sel = low[key == best]
    bgr, bgg, bgb = sel.mean(axis=0)
    BG = np.sqrt((R - bgr) ** 2 + (G - bgg) ** 2 + (B - bgb) ** 2).astype(np.float32)
    print("背景主色 = (%.1f, %.1f, %.1f)" % (bgr, bgg, bgb))

    A = np.zeros((H, W), np.float32)

    # ---- 局部封口（图钉与起终点共用）--------------------------------------
    # 白描边不能只按"离底色远"取：白色道路常从图钉旁擦过，会抠出一截白条。
    # 改用窗口内白像素连通域：触及窗口边框的是道路（延伸到窗外），
    # 只有被窗口完整包住的白色小团块才是描边或白字。
    def seal(comp, x0, x1, y0, y1, grow):
        x0, y0 = max(0, x0), max(0, y0)
        x1, y1 = min(W - 1, x1), min(H - 1, y1)
        ww, hh = x1 - x0 + 1, y1 - y0 + 1
        if ww <= 0 or hh <= 0:
            return
        bb = comp[y0:y1 + 1, x0:x1 + 1].copy()
        # 开运算：地名文字是深灰低饱和、与图钉同色且笔画相连，先用腐蚀削掉细笔画
        bb = dilate(erode(bb, 3), 3)
        lc, st = label_runs(bb)
        if len(st):
            big = int(np.argmax([s["area"] for s in st]))
            bb = (lc == big)
        near = dilate(bb, grow + 1)
        white = (MN[y0:y1 + 1, x0:x1 + 1] > 195) & (BG[y0:y1 + 1, x0:x1 + 1] > 30)
        lw, sw = label_runs(white)
        keep_w = np.zeros_like(white)
        for i, s in enumerate(sw):
            touches = (s["minx"] <= 0 or s["miny"] <= 0
                       or s["maxx"] >= ww - 1 or s["maxy"] >= hh - 1)
            if touches or s["area"] > 5000:
                continue
            keep_w |= (lw == i)
        region = fill_holes(bb)
        region |= (keep_w & near)
        A[y0:y1 + 1, x0:x1 + 1] = np.where(region, 1.0, A[y0:y1 + 1, x0:x1 + 1])

    # ---- 4. 轨迹线 --------------------------------------------------------
    # 轨迹 S≈0.95~1.0；橙色高速路 S≈0.62、水体 S≈0.49，所以阈值必须高于 0.7。
    soft = np.zeros((H, W), np.float32)
    sel_route = np.zeros((H, W), bool)
    if True:
        s = (ss(sat_lo - 0.12, sat_lo + 0.04, SAT[:mapH] / 255.0)
             * ss(val_lo - 0.10, val_lo + 0.04, VAL[:mapH] / 255.0))
        s[BG[:mapH] < 26] = 0
        soft[:mapH] = s
        binm = np.zeros((H, W), bool)
        binm[:mapH] = s > 0.40
        lab, st = label_runs(binm)
        keep = np.zeros(len(st), bool)
        for i, sv in enumerate(st):
            w = sv["maxx"] - sv["minx"] + 1
            h = sv["maxy"] - sv["miny"] + 1
            if w <= 0 or h <= 0:
                continue
            box = (slice(sv["miny"], sv["maxy"] + 1), slice(sv["minx"], sv["maxx"] + 1))
            mv = float(VAL[box][lab[box] == i].mean())
            # 细长带：最长边 >90。
            # 短段另开活路，但必须够亮：轨迹芯部 V≈246，而绿地 POI 图标
            # （穹窿山那个水滴）V≈187、51×47、fill 0.22 —— 只按 fill 放宽会把
            # 图标整块吞进来，在左上角多出一个绿色 V 形。
            long_enough = max(w, h) >= 90
            short_bright = max(w, h) >= 40 and mv >= 230 and w * h >= 1200
            if sv["area"] >= 400 and (long_enough or short_bright) and sv["area"] < N * 0.45:
                keep[i] = True
        sel_route = (lab >= 0) & keep[lab.clip(0)]
        A = np.where(sel_route, soft, A)
        print("轨迹块 %d 个 / %d px" % (int(keep.sum()), int(sel_route.sum())))

    # ---- 5. 公里数图钉 ----------------------------------------------------
    # 深灰水滴 + 白数字，实测 10 个全是 w64~65 h77~78 fill0.60~0.67
    pins = []
    pin_core = np.zeros((H, W), bool)
    pinm = np.zeros((H, W), bool)
    pinm[:mapH] = (VAL[:mapH] <= pin_v) & (SAT[:mapH] <= 110)
    lab, st = label_runs(pinm)
    for i, sv in enumerate(st):
        w = sv["maxx"] - sv["minx"] + 1
        h = sv["maxy"] - sv["miny"] + 1
        if w <= 0 or h <= 0:
            continue
        if (sv["area"] >= 1200 and 40 <= w <= 110 and 40 <= h <= 115
                and sv["area"] / (w * h) >= 0.52):
            comp = (lab == i)
            pin_core |= comp
            seal(comp, sv["minx"] - 3, sv["maxx"] + 3, sv["miny"] - 3, sv["maxy"] + 4, 2)
            pins.append((i, sv))
    print("图钉 %d 个" % len(pins))

    # ---- 6. 起终点 --------------------------------------------------------
    # 终点红环 (227,61,28) S=0.85；起点蓝 (28,155,219) S=0.87。
    # 地图上的红色 POI 图标 S≈0.63、橙色高速路 S≈0.62 —— 靠 S>0.75 + G<130 排除。
    redm = np.zeros((H, W), bool)
    bluem = np.zeros((H, W), bool)
    redm[:mapH] = ((R[:mapH] > 150) & (R[:mapH] - G[:mapH] > 80)
                   & (R[:mapH] - B[:mapH] > 90) & (SAT[:mapH] > 190) & (G[:mapH] < 130))
    bluem[:mapH] = ((B[:mapH] > 150) & (B[:mapH] - R[:mapH] > 80)
                    & (B[:mapH] - G[:mapH] > 40) & (SAT[:mapH] > 190))
    nm = 0
    for m in (redm, bluem):
        lab, st = label_runs(m)
        for i, sv in enumerate(st):
            w = sv["maxx"] - sv["minx"] + 1
            h = sv["maxy"] - sv["miny"] + 1
            if sv["area"] < 600 or w > 130 or h > 130 or w < 25 or h < 25:
                continue
            seal((lab == i), sv["minx"] - 8, sv["maxx"] + 8,
                 sv["miny"] - 8, sv["maxy"] + 8, 8)
            nm += 1
            print("   标记 %s %5dpx x[%4d,%4d] y[%4d,%4d]"
                  % ("红" if m is redm else "蓝", sv["area"],
                     sv["minx"], sv["maxx"], sv["miny"], sv["maxy"]))
    print("起终点 %d 个" % nm)

    # ---- 6b. 桥接断口 -----------------------------------------------------
    # 图钉自带的白色描边会把从旁边擦过的轨迹整段盖住，那段像素在原图里根本
    # 不存在，调阈值救不回来，只能补线。只在「两个端头都贴着同一个图钉、
    # 缺口 <=70px」时补，避免凭空连接两段真不同的路。
    rgba = img.copy()

    def core_color(p, rad=9):
        """取端头附近轨迹芯部的中位色。

        端头那点常是白路/白描边融合出的浅色，直接用会补出一条发白的薄荷绿。
        """
        x, y = int(p[0]), int(p[1])
        xa, xb = max(0, x - rad), min(W - 1, x + rad)
        ya, yb = max(0, y - rad), min(H - 1, y + rad)
        box = (slice(ya, yb + 1), slice(xa, xb + 1))
        sel = sel_route[box] & (soft[box] > 0.9)
        if sel.sum() < 4:
            sel = sel_route[box]
        if sel.sum() < 1:
            return img[y, x].astype(np.float32)
        return np.median(img[box][sel].astype(np.float32), axis=0)

    def draw_bridge(p0, p1, c0, c1, bw=7.5):
        (x0, y0), (x1, y1) = p0, p1
        half = bw / 2.0
        bx0 = max(0, int(min(x0, x1) - half - 3))
        bx1 = min(W - 1, int(max(x0, x1) + half + 3))
        by0 = max(0, int(min(y0, y1) - half - 3))
        by1 = min(H - 1, int(max(y0, y1) + half + 3))
        yy, xx = np.mgrid[by0:by1 + 1, bx0:bx1 + 1]
        dx, dy = x1 - x0, y1 - y0
        L2 = max(dx * dx + dy * dy, 1e-6)
        t = np.clip(((xx - x0) * dx + (yy - y0) * dy) / L2, 0, 1)
        d = np.hypot(xx - (x0 + t * dx), yy - (y0 + t * dy))
        a = ss(half + 0.9, half - 0.9, d)
        sl = (slice(by0, by1 + 1), slice(bx0, bx1 + 1))
        m = a > 0.02
        sub = A[sl]
        sub[m] = np.maximum(sub[m], a[m])
        A[sl] = sub
        # 颜色写进「原本空着的像素」+「桥线附近非图钉芯的像素」。
        # 后者是为了把白描边遮住的那一小块也染掉，否则缺口尽头留个白楔子。
        paint = m | (dilate(m, 3) & ~pin_core[sl])
        col = (np.asarray(c0, np.float32)[None, None, :] * (1 - t[..., None])
               + np.asarray(c1, np.float32)[None, None, :] * t[..., None])
        sub_c = rgba[sl]
        sub_c[paint] = col[paint].astype(np.uint8)
        rgba[sl] = sub_c

    nb = 0
    for i, sv in pins:
        cx = (sv["minx"] + sv["maxx"]) / 2.0
        cy = (sv["miny"] + sv["maxy"]) / 2.0
        padv = 18
        x0 = max(0, sv["minx"] - padv)
        x1 = min(W - 1, sv["maxx"] + padv)
        y0 = max(0, sv["miny"] - padv)
        y1 = min(H - 1, sv["maxy"] + padv)
        wl, wst = label_runs(sel_route[y0:y1 + 1, x0:x1 + 1])
        reps = []
        for j in range(len(wst)):
            ys_, xs_ = np.nonzero(wl == j)
            if len(xs_) < 8:
                continue
            gx, gy = xs_ + x0, ys_ + y0
            kk = int(np.argmin((gx - cx) ** 2 + (gy - cy) ** 2))
            reps.append((float(gx[kk]), float(gy[kk])))
        if len(reps) < 2:
            continue
        best = None
        for a_i in range(len(reps)):
            for b_i in range(a_i + 1, len(reps)):
                dd = np.hypot(reps[a_i][0] - reps[b_i][0],
                              reps[a_i][1] - reps[b_i][1])
                if best is None or dd > best[0]:
                    best = (dd, a_i, b_i)
        if best is None:
            continue
        dd, a_i, b_i = best
        limit = max(sv["maxx"] - sv["minx"], sv["maxy"] - sv["miny"]) / 2.0 + 22
        if dd < 12 or dd > 70:
            continue
        if max(np.hypot(reps[a_i][0] - cx, reps[a_i][1] - cy),
               np.hypot(reps[b_i][0] - cx, reps[b_i][1] - cy)) > limit:
            continue
        draw_bridge(reps[a_i], reps[b_i],
                    core_color(reps[a_i]), core_color(reps[b_i]))
        nb += 1
        print("   桥接 图钉(%.0f,%.0f) (%.0f,%.0f)-(%.0f,%.0f) 缺口%.0fpx"
              % (cx, cy, reps[a_i][0], reps[a_i][1], reps[b_i][0], reps[b_i][1], dd))
    print("桥接 %d 处" % nb)

    # ---- 7. 底部卡片文字与彩色元素 ---------------------------------------
    # 卡片是「纯白底 + 深色字」。alpha 必须用**墨量模型**：把观测灰度看作
    #     观测 = 墨色*alpha + 255*(1-alpha)  →  alpha = (255-观测)/(255-墨色)
    # 而不是「越白越透」的平滑映射。两者在纯白底上合成结果几乎一样，但压到
    # 深色底上差别巨大：平滑映射下 mn=210 的抗锯齿边得到 alpha=0.87，配近白
    # 原色就是一圈白雾（用户反馈的图标/文字白边）；墨量模型下同一个像素只有
    # alpha=0.22 且原色被还原成墨色，白雾消失。
    # 墨色实测：正文与数字最暗 53~58，图标 48 左右，取 INK=52。
    if card_top < H:
        smn = MN[card_top:]
        ssat = SAT[card_top:]
        # 彩色元素（绿色 logo、彩色渐变尺）本身就是饱和色，直接用「越白越透」
        # 映射就能拿到接近 1 的 alpha，保留原色；它们的边缘由下面统一的
        # 白边处理兜着。灰/黑文字才走墨量模型。
        a = np.clip((255.0 - smn) / (255.0 - INK), 0, 1)
        chroma = ssat >= 60
        a[chroma] = ss(250, 206, smn)[chroma]
        a[(ssat > 52) & (smn > 170)] = 0
        inner = erode(panel_mask[card_top:], 3)
        a[~inner] = 0
        # 极淡的抗锯齿边直接丢掉：压到深色底上它们只是一层灰雾
        a[a < 0.08] = 0
        if card_mode == "solid":
            a = np.where(a > 0.28, 1.0, 0.0)
        card_a = np.zeros((H, W), np.float32)
        card_a[card_top:] = a
        # 彩色像素不做白底反解：它们不是「白底上的灰墨」，反解会把品牌色拉暗
        card_u = np.zeros((H, W), bool)
        card_u[card_top:] = inner & ~chroma
        A[card_top:] = np.maximum(A[card_top:], a)
        print("卡片文字 %d px" % int((A[card_top:] > 0.05).sum()))

        # ---- 7a. 清碎块 ----------------------------------------------
        # 卡片里的拖拽小胶囊和整片文字的抗锯齿虚边共同点是：团块内最暗像素
        # 也不低于 210。真文字一定有深色笔画芯（实测最暗 53~61）。
        al0 = (np.clip(A, 0, 1) * 255).astype(np.uint8)
        al0[al0 < 4] = 0
        cl, cst = label_runs(al0 > 2)
        drop = np.zeros(len(cst), bool)
        for i, sv in enumerate(cst):
            if sv["area"] >= 2500:
                continue
            box = (slice(sv["miny"], sv["maxy"] + 1), slice(sv["minx"], sv["maxx"] + 1))
            darkest = MN[box][cl[box] == i].min() if sv["area"] else 255
            if sv["miny"] >= card_top:
                if darkest > 210:
                    drop[i] = True
            elif sv["area"] < 30:
                drop[i] = True
        if drop.any():
            A[(cl >= 0) & drop[cl.clip(0)]] = 0.0
        print("清理碎块 %d 个" % int(drop.sum()))

    # ---- 7b. 头像 --------------------------------------------------------
    # 头像是几何圆，所以「拟合圆 + 圆内实心」，半径外扩 4.5px 把两步路画的
    # 白描边吃进来。直接把 bbox 置 1 会带出白描边锯齿、地图绿抗锯齿、
    # 以及压在头像背后的小蓝点（POI），在深色底上就是一圈杂色。
    if card_top < H:
        ax0, ax1 = int(W * 0.70), W
        ay0, ay1 = max(0, card_top - 190), min(H, card_top + 200)
        aw, ah = ax1 - ax0, ay1 - ay0
        photo = (BG[ay0:ay1, ax0:ax1] > 42) & (MN[ay0:ay1, ax0:ax1] < 238)
        lab, st = label_runs(photo)
        best, barea = -1, 0
        for i, sv in enumerate(st):
            w = sv["maxx"] - sv["minx"] + 1
            h = sv["maxy"] - sv["miny"] + 1
            if not (90 <= w <= 300 and 90 <= h <= 300):
                continue
            if max(w, h) / max(1, min(w, h)) > 1.35:
                continue
            if sv["area"] > barea:
                best, barea = i, sv["area"]
        if best >= 0:
            sv = st[best]
            tm = (lab == best)
            # 只用上弧（每列第一个像素）+ 左弧（每行第一个像素）拟合：
            # 这两段不会被右下角的蓝色徽标污染。
            pts = []
            for xc in range(sv["minx"], sv["maxx"] + 1):
                col = np.nonzero(tm[:, xc])[0]
                if len(col):
                    pts.append((xc + ax0, col[0] + ay0))
            for yc in range(sv["miny"], sv["maxy"] + 1):
                row = np.nonzero(tm[yc, :])[0]
                if len(row):
                    pts.append((row[0] + ax0, yc + ay0))
            disc = None
            if len(pts) >= 30:
                p = np.array(pts, float)
                for _ in range(5):
                    M3 = np.c_[2 * p[:, 0], 2 * p[:, 1], np.ones(len(p))]
                    bb2 = p[:, 0] ** 2 + p[:, 1] ** 2
                    sol, *_ = np.linalg.lstsq(M3, bb2, rcond=None)
                    cx, cy = sol[0], sol[1]
                    r2 = sol[2] + cx ** 2 + cy ** 2
                    if r2 <= 0:
                        break
                    r = float(np.sqrt(r2))
                    d = np.abs(np.hypot(p[:, 0] - cx, p[:, 1] - cy) - r)
                    kk = d < 3
                    if kk.sum() < 30 or kk.all():
                        disc = (cx, cy, r)
                        break
                    p = p[kk]
                    disc = (cx, cy, r)
            if disc is None:
                disc = ((sv["minx"] + sv["maxx"]) / 2.0 + ax0,
                        (sv["miny"] + sv["maxy"]) / 2.0 + ay0,
                        max(sv["maxx"] - sv["minx"], sv["maxy"] - sv["miny"]) / 2.0)
            cx, cy, r = disc
            r += 4.5
            # 蓝色性别徽标：半个圆在头像外，按它自己的圆补进来
            bl = ((B[ay0:ay1, ax0:ax1] > 170)
                  & (B[ay0:ay1, ax0:ax1] - R[ay0:ay1, ax0:ax1] > 60)
                  & (B[ay0:ay1, ax0:ax1] - G[ay0:ay1, ax0:ax1] > 25)
                  & (SAT[ay0:ay1, ax0:ax1] > 110))
            bl_lab, bl_st = label_runs(bl)
            badge = None
            for i, bs in enumerate(bl_st):
                bw = bs["maxx"] - bs["minx"] + 1
                bh = bs["maxy"] - bs["miny"] + 1
                if bs["area"] < 300 or bw > 90 or bh > 90 or bw < 18 or bh < 18:
                    continue
                if max(bw, bh) / max(1, min(bw, bh)) > 1.4:
                    continue
                bd = ((bs["minx"] + bs["maxx"]) / 2.0 + ax0,
                      (bs["miny"] + bs["maxy"]) / 2.0 + ay0)
                if np.hypot(bd[0] - cx, bd[1] - cy) <= r + max(bw, bh):
                    badge = (bd[0], bd[1], max(bw, bh) / 2.0 + 1.5)
                    break
            yy = np.arange(ay0, ay1)[:, None].astype(np.float32)
            xx = np.arange(ax0, ax1)[None, :].astype(np.float32)
            a_av = ss(r + 1.0, r - 2.0, np.hypot(xx - cx, yy - cy))
            if badge is not None:
                d_bd = np.hypot(xx - badge[0], yy - badge[1])
                a_av = np.maximum(a_av, ss(badge[2] + 1.0, badge[2] - 2.0, d_bd))
            sl = (slice(ay0, ay1), slice(ax0, ax1))
            if keep_avatar:
                A[sl] = np.maximum(A[sl], a_av)
                print("保留头像 圆心(%.0f,%.0f) r=%.0f%s"
                      % (cx, cy, r, "  +徽标" if badge is not None else ""))
            else:
                # 剔除时整圆清零（含外扩），否则抗锯齿边会留成一圈绿毛
                A[sl] = np.where(a_av > 0.02, 0.0, A[sl])
                print("移除头像 圆心(%.0f,%.0f) r=%.0f" % (cx, cy, r))

    # ---- 7c. 卡片区白底反解 ----------------------------------------------
    # 卡片是纯白底 + 深色字。若只把「白到什么程度」当 alpha、RGB 仍留原值，
    # 抗锯齿边就是「近白 + 低 alpha」，压到深色底上仍是一层白雾 —— 用户看到
    # 的图标与文字白边就是这个。正确做法是按白底反解出原色：
    #     观测 = 原色*a + 255*(1-a)  →  原色 = (观测 - 255*(1-a)) / a
    # 只在卡片区做：地图区底色是绿 (196,246,197) 不是白，套这个公式会算错；
    # 地图区的轨迹与图钉 alpha 接近 1，公式对它们几乎无影响。
    if card_top < H:
        a_c = np.clip(card_a[card_top:], 0, 1)
        m_c = (a_c > 0.02) & (a_c < 0.985) & card_u[card_top:]
        if m_c.any():
            den = np.where(m_c, a_c, 1.0)
            sub = rgba[card_top:]
            for ch in range(3):
                orig = (sub[:, :, ch].astype(np.float32)
                        - (1.0 - den) * 255.0) / den
                val = np.where(m_c, np.clip(orig, 0, 255), sub[:, :, ch])
                sub[:, :, ch] = val.astype(np.uint8)
            rgba[card_top:] = sub

    # ---- 8. 输出 ---------------------------------------------------------
    al = (np.clip(A, 0, 1) * 255).astype(np.uint8)
    al[al < 4] = 0
    # 默认按原图尺寸输出：画布不裁，轨迹与统计文字的相对位置和比例跟截图完全一致，
    # 直接盖回原位置能对齐。需要小图时用 --crop 显式开启裁剪。
    ox0 = oy0 = 0
    ox1, oy1 = W, H
    if autocrop:
        ys, xs = np.nonzero(al > 2)
        pad = 10
        ox0 = max(0, int(xs.min()) - pad)
        oy0 = max(0, int(ys.min()) - pad)
        ox1 = min(W, int(xs.max()) + pad + 1)
        oy1 = min(H, int(ys.max()) + pad + 1)
    out = np.dstack([rgba, al])[oy0:oy1, ox0:ox1]
    Image.fromarray(out, "RGBA").save(OUT)
    # 记下裁剪偏移，方便把输出图坐标映回原图：原图坐标 = 输出坐标 + (ox0, oy0)
    with open(OUT + ".crop", "w", encoding="utf-8") as fh:
        fh.write("%d %d" % (ox0, oy0))
    print("写出 %s  %dx%d  %.1fs  保留 %d px (%.2f%%)"
          % (OUT, out.shape[1], out.shape[0], time.time() - t0,
             int((al > 2).sum()), (al > 2).sum() / N * 100))

    for nm2, col in (("dark", (20, 22, 24)), ("light", (245, 246, 247))):
        base = Image.new("RGBA", (out.shape[1], out.shape[0]), col + (255,))
        base.alpha_composite(Image.fromarray(out, "RGBA"))
        base.convert("RGB").save(OUT.replace(".png", "_on_%s.jpg" % nm2), quality=90)
    try:
        bgp = (Image.open("src/lb2.jpg").convert("RGB")
               .resize((out.shape[1], out.shape[0])).convert("RGBA"))
        bgp.alpha_composite(Image.fromarray(out, "RGBA"))
        bgp.convert("RGB").save(OUT.replace(".png", "_on_photo.jpg"), quality=90)
    except OSError:
        pass
    print("预览已生成")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    keep = ("--avatar" in sys.argv)
    crop = ("--crop" in sys.argv)
    src = args[0] if args else "src/lb1.jpg"
    out = args[1] if len(args) > 1 else "out.png"
    run(src, out, keep_avatar=keep, autocrop=crop)
