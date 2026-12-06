/* ============================================================
   两步路轨迹去底 —— 界面逻辑
   只做「读控件 → 调 core → 画到 canvas」，不含任何图像算法
   ============================================================ */
(function () {
"use strict";

var files = [];      // { name, img: ImageData, url }
var curIdx = -1;
var result = null;   // { data, kept, ... }

var outCv = $('out'), outCtx = outCv.getContext('2d');
var origCv = $('orig'), origCtx = origCv.getContext('2d');

/* --- 预览缩放 / 平移 ------------------------------------------------
   用 transform 而不是改 canvas 尺寸：缩放不重算像素，任意倍率都清晰
   （已经在 GPU 合成的原始位图上做缩放）。*/
var view = $('view'), paper = $('paper');
var zs = { s: 1, x: 0, y: 0, fit: true };
var ZMIN = 0.1, ZMAX = 8;
var fittedFor = null;   // 上一次做过「适配」的那张图，换图才重新适配

function applyView(){
  paper.style.transform = 'translate(' + zs.x.toFixed(2) + 'px,' + zs.y.toFixed(2) + 'px) scale(' + zs.s.toFixed(4) + ')';
  $('zVal').textContent = Math.round(zs.s * 100) + '%';
  if (curPhoto >= 0) syncTf();   // 手柄要按当前预览倍率补偿大小
  if (cropMode) syncCrop();
}

function viewSize(){
  return { w: view.clientWidth, h: view.clientHeight };
}

function fitView(){
  if (!result) return;
  var v = viewSize(), pad = 32;
  var iw = outCv.width, ih = outCv.height;
  if (!iw || !ih) return;
  var s = Math.min((v.w - pad * 2) / iw, (v.h - pad * 2) / ih);
  // 小图不放大到比 100% 更大，避免一进来就糊
  zs.s = Math.min(s, 1);
  zs.x = (v.w - iw * zs.s) / 2;
  zs.y = (v.h - ih * zs.s) / 2;
  zs.fit = true;
  applyView();
}

// 以视口内某点 (px,py) 为锚点缩放，锚点下的像素保持不动
function zoomAt(px, py, factor){
  var s2 = Math.min(ZMAX, Math.max(ZMIN, zs.s * factor));
  if (s2 === zs.s) return;
  var k = s2 / zs.s;
  zs.x = px - (px - zs.x) * k;
  zs.y = py - (py - zs.y) * k;
  zs.s = s2;
  zs.fit = false;
  applyView();
}

view.addEventListener('wheel', function(e){
  if (!result) return;
  e.preventDefault();
  var r = view.getBoundingClientRect();
  // 触控板捏合会给出 ctrlKey=true 的小增量，乘个系数更跟手
  var d = e.deltaY * (e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 100 : 1));
  var f = Math.pow(1.0015, -d * (e.ctrlKey ? 2.2 : 1));
  zoomAt(e.clientX - r.left, e.clientY - r.top, f);
}, { passive: false });

var drag = null;
view.addEventListener('pointerdown', function(e){
  if (!result || e.button !== 0) return;
  /* 预览层里浮着工具栏（裁剪条）和按钮：一旦在这里 setPointerCapture，
     pointerup 会被改派到 #view，按钮的 click 永远不会触发。 */
  if (e.target.closest && e.target.closest('#cropBar, button, input, label, a')) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, ox: zs.x, oy: zs.y, moved: false };
  view.classList.add('dragging');
  try { view.setPointerCapture(e.pointerId); } catch (err){ /* 合成事件没有真实 pointer，忽略 */ }
});
view.addEventListener('pointermove', function(e){
  if (!drag || e.pointerId !== drag.id) return;
  var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
  zs.x = drag.ox + dx;
  zs.y = drag.oy + dy;
  if (drag.moved) zs.fit = false;
  applyView();
});
function endDrag(e){
  if (!drag || (e && e.pointerId !== drag.id)) return;
  drag = null;
  view.classList.remove('dragging');
}
view.addEventListener('pointerup', endDrag);
view.addEventListener('pointercancel', endDrag);

// 双击：在「适配窗口」和「100%」之间切换，锚点是双击位置
view.addEventListener('dblclick', function(e){
  if (!result) return;
  var r = view.getBoundingClientRect();
  if (zs.fit || zs.s < 0.999){
    zoomAt(e.clientX - r.left, e.clientY - r.top, 1 / zs.s);
  } else {
    fitView();
  }
});

$('zIn').onclick = function(){ var v = viewSize(); zoomAt(v.w / 2, v.h / 2, 1.25); };
$('zOut').onclick = function(){ var v = viewSize(); zoomAt(v.w / 2, v.h / 2, 0.8); };
$('zFit').onclick = fitView;
$('zVal').onclick = function(){
  var v = viewSize();
  zoomAt(v.w / 2, v.h / 2, 1 / zs.s);
};

// 键盘：+ / - / 0（输入框里打字时不拦截）
document.addEventListener('keydown', function(e){
  if (!result) return;
  var t = e.target.tagName;
  if (t === 'INPUT' || t === 'TEXTAREA' || e.metaKey || e.ctrlKey) return;
  var v = viewSize();
  if (e.key === '+' || e.key === '=') { zoomAt(v.w / 2, v.h / 2, 1.25); e.preventDefault(); }
  else if (e.key === '-' || e.key === '_') { zoomAt(v.w / 2, v.h / 2, 0.8); e.preventDefault(); }
  else if (e.key === '0') { fitView(); e.preventDefault(); }
  // c 切换裁剪模式；裁剪中按 Enter 应用、Esc 取消
  else if (e.key === 'c' || e.key === 'C') { cropMode ? exitCrop(false) : enterCrop(); e.preventDefault(); }
  else if (cropMode && e.key === 'Enter') { exitCrop(true); e.preventDefault(); }
  else if (cropMode && e.key === 'Escape') { exitCrop(false); e.preventDefault(); }
});

// 窗口尺寸变化时，只有处于「适配」状态才重新适配，用户手动缩放过的位置不动
window.addEventListener('resize', function(){ if (zs.fit) fitView(); });

function opts(){
  return {
    keepRoute: $('cRoute').checked,
    keepPins: $('cPins').checked,
    keepMarks: $('cMarks').checked,
    keepCard: $('cCard').checked,
    keepAvatar: $('cAvatar').checked,
    cardMode: document.querySelector('#modeSeg .on').dataset.v,
    autoCrop: cropMode ? false : $('cCrop').checked,
    // 裁剪框还在编辑时按「未裁剪」出图，这样框的坐标和画面像素一一对应
    crop: cropMode ? null : (curFile() && curFile().crop ? curFile().crop : null),
    satLo: +$('sat').value / 100,
    valLo: +$('val').value / 100,
    pinV: +$('pin').value
  };
}

function curFile(){ return curIdx >= 0 ? files[curIdx] : null; }

/* 手动裁剪：cropMode 为真时预览按「未裁剪」整图出，框的坐标就和原图像素一一对应；
   应用后把矩形存进 files[i].crop，之后每次出图都按它裁。 */
var cropMode = false;
var cropBox = { x: 0, y: 0, w: 0, h: 0 };   // 原图像素坐标
var cropDrag = null;
var prevOff = null;   // 上一次出图用的裁剪偏移，裁剪变化时把照片层跟着平移

function render(){
  if (curIdx < 0){ return; }
  $('busy').classList.add('on');
  requestAnimationFrame(function(){
    setTimeout(function(){
      var f = files[curIdx];
      try {
        result = LBLCore.processImage(f.img, opts());
        outCv.width = result.data.width;
        outCv.height = result.data.height;
        outCtx.putImageData(result.data, 0, 0);
        origCv.width = f.img.width;
        origCv.height = f.img.height;
        f._tmp = f._tmp || document.createElement('canvas');
        f._tmp.width = f.img.width; f._tmp.height = f.img.height;
        f._tmp.getContext('2d').putImageData(f.img, 0, 0);
        origCv.style.width = '100%';
        origCv.style.height = '100%';
        origCtx.drawImage(f._tmp, 0, 0);
        $('empty').style.display = 'none';
        $('paper').classList.add('has');
        // 裁剪改变了纸面原点：手动调过的照片跟着平移，否则会整体错位
        var off = result.crop || { x: 0, y: 0 };
        if (prevOff && curPhoto >= 0 && !photos[curPhoto].auto){
          photos[curPhoto].tf.x -= (off.x - prevOff.x);
          photos[curPhoto].tf.y -= (off.y - prevOff.y);
        }
        prevOff = { x: off.x, y: off.y };
        // 纸面尺寸可能变了：没被手动调过的照片重新铺满，调过的保持原位
        if (curPhoto >= 0){
          if (photos[curPhoto].auto) fitPhoto(photos[curPhoto]);
          drawPhoto(); syncTf();
        }
        if (cropMode) syncCrop();
        $('s-size').textContent = result.size;
        $('s-time').textContent = result.ms.toFixed(0) + ' ms';
        $('s-pix').textContent = (result.kept / 1000).toFixed(1) + 'k px';
        // 换图或首次出图时重新适配窗口；同一张图调参数则保持当前缩放和位置
        if (fittedFor !== f){ fittedFor = f; fitView(); }
        var warn = [];
        if (!result.cardDetected) warn.push('没找到底部统计卡片，只处理了地图区。');
        if (!result.kept) warn.push('什么也没保留，把「轨迹饱和度门槛」调低试试。');
        $('warn').textContent = warn.join(' ');
        $('warn').classList.toggle('on', warn.length > 0);
        // 真的出了图才算用了一次；调参数反复重算不重复计数
        if (result.kept > 0 && window.LBLMeta) window.LBLMeta.countUse();
      } catch (err){
        $('warn').textContent = '处理失败：' + err.message;
        $('warn').classList.add('on');
        console.error(err);
      }
      $('busy').classList.remove('on');
    }, 16);
  });
}

var timer = null;
function softRender(){
  clearTimeout(timer);
  timer = setTimeout(render, 130);
}

function addFiles(list){
  var arr = Array.from(list).filter(function(f){ return /^image\//.test(f.type); });
  if (!arr.length) return;
  var pending = arr.length;
  arr.forEach(function(f){
    var url = URL.createObjectURL(f);
    var im = new Image();
    im.onload = function(){
      var cv = document.createElement('canvas');
      cv.width = im.naturalWidth; cv.height = im.naturalHeight;
      var cx = cv.getContext('2d');
      cx.drawImage(im, 0, 0);
      files.push({ name: f.name || ('粘贴图-' + files.length), img: cx.getImageData(0, 0, cv.width, cv.height) });
      URL.revokeObjectURL(url);
      if (--pending === 0){
        drawThumbs();
        if (curIdx < 0) selectFile(files.length - arr.length);
      }
    };
    im.onerror = function(){ if (--pending === 0) drawThumbs(); };
    im.src = url;
  });
}

function drawThumbs(){
  var box = $('thumbs');
  box.innerHTML = '';
  files.forEach(function(f, i){
    var el = document.createElement('div');
    el.className = 'thumb' + (i === curIdx ? ' on' : '');
    el.innerHTML = '<i>' + String(i + 1).padStart(2, '0') + '</i><span></span>';
    el.querySelector('span').textContent = f.name;
    el.onclick = function(){ selectFile(i); };
    var x = document.createElement('button');
    x.textContent = '×';
    x.onclick = function(ev){
      ev.stopPropagation();
      files.splice(i, 1);
      if (curIdx >= files.length) curIdx = files.length - 1;
      if (curIdx < 0){ clearAll(); } else { drawThumbs(); render(); }
    };
    el.appendChild(x);
    box.appendChild(el);
  });
  $('dlAll').disabled = files.length < 2;
}

function clearAll(){
  files = []; curIdx = -1; result = null;
  outCv.width = 10; outCv.height = 10;
  fittedFor = null;
  prevOff = null;
  if (cropMode) exitCrop(false, true);
  zs.s = 1; zs.x = 0; zs.y = 0; zs.fit = true;
  applyView();
  $('empty').style.display = '';
  $('paper').classList.remove('has');
  $('s-size').textContent = '—';
  $('s-time').textContent = '—';
  $('s-pix').textContent = '—';
  $('warn').classList.remove('on');
  drawThumbs();
  updateCropLine();
}

function selectFile(i){
  curIdx = i;
  prevOff = null;   // 换图后裁剪偏移重新学，别把上一张的偏移带过来
  if (cropMode) exitCrop(false, true);   // 换图就退出裁剪，不保存半成品
  drawThumbs();
  updateCropLine();
  render();
}

/* ---------- 手动裁剪 ----------
   裁剪框用「原图像素」坐标存。进入裁剪模式时预览按未裁剪整图出
   （autoCrop 也临时关掉），这样框的坐标和画面像素严格一一对应，
   缩放窗口不影响框的数值。 */
function cropTarget(){
  var f = curFile();
  return f ? { f: f, W: f.img.width, H: f.img.height } : null;
}

function syncCrop(){
  var box = document.querySelector('#cropWrap .cbox');
  if (!box) return;
  var k = zs.s || 1;
  // 手柄和边框按预览倍率补偿，缩到 30% 时也还能抓住
  box.style.setProperty('--hs', (12 / k).toFixed(2) + 'px');
  box.style.setProperty('--bw', (1.5 / k).toFixed(2) + 'px');
  box.style.left = cropBox.x + 'px';
  box.style.top = cropBox.y + 'px';
  box.style.width = cropBox.w + 'px';
  box.style.height = cropBox.h + 'px';
  $('cropInfo').textContent = Math.round(cropBox.w) + ' × ' + Math.round(cropBox.h);
}

function updateCropLine(){
  var f = curFile();
  var line = $('cropLine');
  if (!line) return;
  var c = f && f.crop;
  $('cropSize').textContent = c ? (c.w + ' × ' + c.h + ' px') : '未启用';
  $('cropClear').hidden = !c;
  $('cropEdit').textContent = c ? '调整' : '裁剪';
  $('cropBtn').disabled = !f;
}

function enterCrop(){
  var t = cropTarget();
  if (!t || cropMode) return;
  cropMode = true;
  cropDrag = null;
  if (t.f.crop){
    cropBox = { x: t.f.crop.x, y: t.f.crop.y, w: t.f.crop.w, h: t.f.crop.h };
  } else {
    // 初始框给内容包围盒的外扩版（比自动裁剪松一圈），没内容就整图
    var bb = result && result.bbox;
    if (bb){
      var pad = Math.max(12, Math.round(Math.min(t.W, t.H) * 0.02));
      var x0 = Math.max(0, bb.x - pad), y0 = Math.max(0, bb.y - pad);
      var x1 = Math.min(t.W, bb.x + bb.w + pad), y1 = Math.min(t.H, bb.y + bb.h + pad);
      cropBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    } else {
      cropBox = { x: 0, y: 0, w: t.W, h: t.H };
    }
  }
  $('paper').classList.add('crop');
  $('view').classList.add('cropping');
  $('cropBar').classList.add('on');
  $('cropBtn').classList.add('on');
  render();
}

function exitCrop(save, noRender){
  if (!cropMode) return;
  var t = cropTarget();
  cropMode = false;
  cropDrag = null;
  $('paper').classList.remove('crop');
  $('view').classList.remove('cropping');
  $('cropBar').classList.remove('on');
  $('cropBtn').classList.remove('on');
  if (save && t){
    var x = Math.round(cropBox.x), y = Math.round(cropBox.y);
    var w = Math.round(cropBox.w), h = Math.round(cropBox.h);
    x = Math.max(0, Math.min(t.W - 1, x));
    y = Math.max(0, Math.min(t.H - 1, y));
    w = Math.max(1, Math.min(t.W - x, w));
    h = Math.max(1, Math.min(t.H - y, h));
    // 框和整图一样大就等于没裁，别留个无效矩形
    t.f.crop = (x === 0 && y === 0 && w === t.W && h === t.H) ? null : { x: x, y: y, w: w, h: h };
  }
  fittedFor = null;   // 输出尺寸变了，重新适配窗口
  updateCropLine();
  if (!noRender) render();
}

function applyCropDrag(dx, dy){
  var t = cropTarget();
  if (!t || !cropDrag) return;
  var W = t.W, H = t.H, b = cropDrag.box, MIN = 24;
  var x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
  var m = cropDrag.mode;
  if (m === 'move'){
    x0 = Math.min(Math.max(0, b.x + dx), W - b.w);
    y0 = Math.min(Math.max(0, b.y + dy), H - b.h);
    x1 = x0 + b.w; y1 = y0 + b.h;
  } else {
    // 四边各改一个方向，四角同时改两个方向 → 长宽完全自由
    if (m.indexOf('w') >= 0) x0 = Math.min(Math.max(0, b.x + dx), x1 - MIN);
    if (m.indexOf('e') >= 0) x1 = Math.max(Math.min(W, b.x + b.w + dx), x0 + MIN);
    if (m.indexOf('n') >= 0) y0 = Math.min(Math.max(0, b.y + dy), y1 - MIN);
    if (m.indexOf('s') >= 0) y1 = Math.max(Math.min(H, b.y + b.h + dy), y0 + MIN);
  }
  cropBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  syncCrop();
}

$('cropBtn').onclick = function(){ cropMode ? exitCrop(false) : enterCrop(); };
$('cropOk').onclick = function(){ exitCrop(true); };
$('cropNo').onclick = function(){ exitCrop(false); };
$('cropAll').onclick = function(){
  var t = cropTarget();
  if (!t) return;
  cropBox = { x: 0, y: 0, w: t.W, h: t.H };
  syncCrop();
};
$('cropEdit').onclick = function(){ enterCrop(); };
$('cropClear').onclick = function(){
  var f = curFile();
  if (!f) return;
  f.crop = null;
  f._off = null;
  fittedFor = null;
  updateCropLine();
  render();
};

(function(){
  var wrap = $('cropWrap');
  wrap.addEventListener('pointerdown', function(e){
    if (!cropMode) return;
    var t = cropTarget();
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();   // 别让它冒到 #view 变成平移预览
    var h = e.target.closest('[data-c]');
    var r = $('paper').getBoundingClientRect(), k = zs.s || 1;
    cropDrag = {
      mode: h ? h.dataset.c : 'move',
      sx: (e.clientX - r.left) / k,
      sy: (e.clientY - r.top) / k,
      box: { x: cropBox.x, y: cropBox.y, w: cropBox.w, h: cropBox.h }
    };
    try { wrap.setPointerCapture(e.pointerId); } catch (err){}
  });
  wrap.addEventListener('pointermove', function(e){
    if (!cropMode || !cropDrag) return;
    e.preventDefault();
    var r = $('paper').getBoundingClientRect(), k = zs.s || 1;
    applyCropDrag((e.clientX - r.left) / k - cropDrag.sx, (e.clientY - r.top) / k - cropDrag.sy);
  });
  function end(){ cropDrag = null; }
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
})();

/* --- 事件绑定 --- */
$('drop').onclick = function(){ $('file').click(); };
$('file').onchange = function(e){ addFiles(e.target.files); e.target.value = ''; };
['dragenter', 'dragover'].forEach(function(t){
  $('drop').addEventListener(t, function(e){ e.preventDefault(); $('drop').classList.add('over'); });
});
['dragleave', 'drop'].forEach(function(t){
  $('drop').addEventListener(t, function(e){ e.preventDefault(); $('drop').classList.remove('over'); });
});
$('drop').addEventListener('drop', function(e){
  if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});
window.addEventListener('paste', function(e){
  var items = (e.clipboardData || {}).items || [];
  var fs = [];
  for (var i = 0; i < items.length; i++)
    if (items[i].kind === 'file'){ var f = items[i].getAsFile(); if (f) fs.push(f); }
  if (fs.length) addFiles(fs);
});

['cRoute', 'cPins', 'cMarks', 'cCard', 'cAvatar', 'cCrop'].forEach(function(id){
  $(id).onchange = render;
});
$('sat').oninput = function(){ $('v-sat').textContent = (+this.value / 100).toFixed(2); softRender(); };
$('val').oninput = function(){ $('v-val').textContent = (+this.value / 100).toFixed(2); softRender(); };
$('pin').oninput = function(){ $('v-pin').textContent = this.value; softRender(); };

$('modeSeg').onclick = function(e){
  var b = e.target.closest('button');
  if (!b) return;
  [].forEach.call(this.children, function(c){ c.classList.toggle('on', c === b); });
  $('modeHint').textContent = b.dataset.v === 'unmatte'
    ? '原色透明：按白底反算透明度，压在任何背景上都自然，但浅色背景上灰字会发虚。'
    : '实色不透明：文字保持原色且完全不透明，深色背景上最清楚，浅色背景上会显生硬。';
  render();
};

$('bgSeg').onclick = function(e){
  var b = e.target.closest('button');
  if (!b) return;
  [].forEach.call(this.children, function(c){ c.classList.toggle('on', c === b); });
  setBg(b.dataset.bg);
  // 还没选照片就点「照片」：直接弹选图框，省得用户再找
  if (b.dataset.bg === 'photo' && !photos.length){
    $('pFile').click();
    $('warn').textContent = '选一张竖幅照片当底，选好后可以用四角手柄缩放、圆柄旋转。';
    $('warn').classList.add('on');
  }
};

function setBg(name){
  var p = $('paper');
  // 用 classList 逐个增删：直接写 className 会把 has / photo / tf 一起抹掉，
  // 结果纸面直接 display:none（点任何底色都"没反应"就是这个原因）
  ['chk', 'white', 'gray', 'black', 'photo'].forEach(function(k){
    p.classList.toggle(k, k === name);
  });
  p.classList.toggle('cmp', $('cmp').checked);
  drawPhoto();
  syncTf();
}

/* ---------- 照片底：选图 / 切换 / 删除 / 简版 Ctrl+T ---------- */
var photos = [];      // { name, cv, tf: { x, y, s, rot } }
var curPhoto = -1;

function paperW(){ return outCv.width || 10; }
function paperH(){ return outCv.height || 10; }

/* 默认铺满（cover）：短边对齐，居中。auto=true 表示还没被用户手动调过，
   纸面尺寸一变（换图、裁剪开关）就重新铺满。 */
function fitPhoto(ph){
  var pw = paperW(), phh = paperH();
  var s = Math.max(pw / ph.cv.width, phh / ph.cv.height);
  ph.tf = { x: pw / 2, y: phh / 2, s: s, rot: 0 };
  ph.auto = true;
}

function drawPhoto(){
  var cv = $('photoCv'), p = $('paper');
  if (!p.classList.contains('photo') || curPhoto < 0){
    cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
    syncDlLabel();
    return;
  }
  if (cv.width !== paperW() || cv.height !== paperH()){
    cv.width = paperW(); cv.height = paperH();
  }
  var ph = photos[curPhoto], c = cv.getContext('2d');
  c.clearRect(0, 0, cv.width, cv.height);
  c.save();
  c.translate(ph.tf.x, ph.tf.y);
  c.rotate(ph.tf.rot);
  c.scale(ph.tf.s, ph.tf.s);
  c.drawImage(ph.cv, -ph.cv.width / 2, -ph.cv.height / 2);
  c.restore();
  syncDlLabel();
}

/* 导出按钮的文案随模式变：照片底导出的是合成图，不是透明 PNG */
function syncDlLabel(){
  var b = $('dl');
  if (!b) return;
  var comp = useComposite();
  b.textContent = comp ? '下载合成图' : '下载 PNG';
  b.title = comp
    ? '照片 + 轨迹合成后导出为不透明 PNG'
    : '导出透明底 PNG，可直接叠到别的图上';
}

/* 变换框：贴着「纸面」（输出画布）画一圈手柄，照片在框里被缩放/旋转。
   不用「贴照片边界」的画法：照片铺满时会溢出纸面，四角手柄跑到可视区外就抓不到了。 */
function syncTf(){
  var w = $('tfWrap'), p = $('paper');
  // 裁剪时收起变换框：两套手柄叠在一起分不清谁是谁
  var on = p.classList.contains('photo') && curPhoto >= 0 && !cropMode;
  p.classList.toggle('tf', on);
  if (!on) return;
  var pw = paperW(), phh = paperH();
  w.style.width = pw + 'px';
  w.style.height = phh + 'px';
  w.style.transform = 'none';
  // 手柄在屏幕上保持固定大小，不随预览缩放变小
  var k = zs.s || 1;
  w.style.setProperty('--hs', (13 / k).toFixed(2) + 'px');
  w.style.setProperty('--ro', (26 / k).toFixed(2) + 'px');
  w.style.setProperty('--bw', (1.5 / k).toFixed(2) + 'px');
}

/* 拖动：移动 / 四角缩放 / 圆柄旋转。全部在纸面坐标系里算。 */
var tfDrag = null;
$('tfWrap').addEventListener('pointerdown', function(e){
  var h = e.target.closest('[data-h]');
  if (!h || curPhoto < 0) return;
  e.preventDefault();
  e.stopPropagation();
  var ph = photos[curPhoto];
  var r = $('paper').getBoundingClientRect();
  // 屏幕像素 → 纸面像素
  var toPaper = function(ev){
    return { x: (ev.clientX - r.left) / (zs.s || 1), y: (ev.clientY - r.top) / (zs.s || 1) };
  };
  var start = toPaper(e);
  // 旋转、缩放都以照片自身中心为基准，照片被拖偏后也不会「绕纸面中心乱转」
  var cx = ph.tf.x, cy = ph.tf.y;
  var d0 = Math.hypot(start.x - cx, start.y - cy) || 1;
  var a0 = Math.atan2(start.y - cy, start.x - cx);
  tfDrag = {
    mode: h.dataset.h, toPaper: toPaper, d0: d0, a0: a0, cx: cx, cy: cy,
    s0: ph.tf.s, rot0: ph.tf.rot, x0: ph.tf.x, y0: ph.tf.y, sx: start.x, sy: start.y
  };
  if (h.dataset.h === 'rot') $('view').classList.remove('dragging');
  try { $('tfWrap').setPointerCapture(e.pointerId); } catch (err){}
});
$('tfWrap').addEventListener('pointermove', function(e){
  if (!tfDrag || curPhoto < 0) return;
  e.preventDefault();
  var ph = photos[curPhoto], d = tfDrag, p = d.toPaper(e);
  if (d.mode === 'move'){
    ph.tf.x = d.x0 + (p.x - d.sx);
    ph.tf.y = d.y0 + (p.y - d.sy);
  } else if (d.mode === 'rot'){
    ph.tf.rot = d.rot0 + (Math.atan2(p.y - d.cy, p.x - d.cx) - d.a0);
  } else {
    // 四角：以照片中心为基准等比缩放，照片不会被拉变形
    var dd = Math.hypot(p.x - d.cx, p.y - d.cy);
    ph.tf.s = Math.max(0.02, d.s0 * dd / d.d0);
  }
  ph.auto = false;
  drawPhoto();
  syncTf();
});
function endTf(){ tfDrag = null; }
$('tfWrap').addEventListener('pointerup', endTf);
$('tfWrap').addEventListener('pointercancel', endTf);

$('pAdd').onclick = function(e){ e.stopPropagation(); $('pFile').click(); };
$('pFile').onchange = function(){
  var list = Array.from(this.files || []);
  this.value = '';
  if (!list.length) return;
  // 先按用户选择的顺序占好位置：解码是异步的，谁先 onload 谁先进数组的话，
  // 一次选多张时缩略图顺序就会随机乱掉（实测出现过 2、3、1 这种顺序）。
  var slot = [];
  list.forEach(function(f, k){
    photos.push({ name: f.name || '照片', cv: null, tf: null });
    slot.push(photos.length - 1);
  });
  var base = slot[0];
  var left = list.length;
  function done(){
    if (--left > 0) return;
    // 有解码失败的占位要剔掉
    for (var i = photos.length - 1; i >= 0; i--) if (!photos[i].cv) photos.splice(i, 1);
    if (!photos.length){ syncDlLabel(); return; }
    for (var j = 0; j < photos.length; j++) if (!photos[j].tf) fitPhoto(photos[j]);
    curPhoto = Math.min(base, photos.length - 1);
    $('photoSeg').classList.add('on');
    rebuildThumbs();
    setBg('photo');
    [].forEach.call($('bgSeg').children, function(c){ c.classList.toggle('on', c.dataset.bg === 'photo'); });
    $('warn').classList.remove('on');
  }
  list.forEach(function(f, k){
    var img = new Image(), url = URL.createObjectURL(f);
    img.onload = function(){
      var cv = document.createElement('canvas');
      var k2 = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
      cv.width = Math.round(img.naturalWidth * k2);
      cv.height = Math.round(img.naturalHeight * k2);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      photos[slot[k]].cv = cv;
      done();
    };
    img.onerror = function(){ URL.revokeObjectURL(url); photos[slot[k]].cv = null; done(); };
    img.src = url;
  });
};

/* 缩略图栏：按 photos 顺序重画。每张右上角带 × 删除，触屏也点得到。 */
function rebuildThumbs(){
  var seg = $('photoSeg');
  [].forEach.call(seg.querySelectorAll('.pthumb'), function(x){ x.remove(); });
  // 「+ 选照片」是 insertBefore 的锚点，正好留在最右
  // 倒序 prepend，DOM 顺序才和 photos 下标一致（drawThumbsPhotos 靠下标对齐）
  for (var i = photos.length - 1; i >= 0; i--) (function(i){
    var x = photos[i];
    var b = document.createElement('button');
    b.className = 'pthumb' + (i === curPhoto ? ' on' : '');
    b.title = x.name + '（点右上角 × 删除）';
    var im = document.createElement('img');
    im.src = x.cv.toDataURL('image/jpeg', 0.6);
    b.appendChild(im);
    var del = document.createElement('button');
    del.className = 'x';
    del.textContent = '×';
    del.title = '移除这张照片';
    del.onclick = function(ev){
      ev.stopPropagation();
      removePhoto(i);
    };
    b.appendChild(del);
    b.onclick = function(ev){ ev.stopPropagation(); choosePhoto(i); };
    seg.insertBefore(b, seg.firstChild);
  })(i);
  if (!photos.length) seg.classList.remove('on');
}

function removePhoto(i){
  if (!photos[i]) return;
  photos.splice(i, 1);
  curPhoto = photos.length ? Math.min(i, photos.length - 1) : -1;
  rebuildThumbs();
  if (curPhoto < 0){
    // 全删完了：退回棋盘底，导出按钮文案也跟着回到「下载 PNG」
    setBg('chk');
    [].forEach.call($('bgSeg').children, function(c){ c.classList.toggle('on', c.dataset.bg === 'chk'); });
    drawThumbsPhotos();
    syncDlLabel();
  } else {
    if (!photos[curPhoto].tf) fitPhoto(photos[curPhoto]);
    choosePhoto(curPhoto);
  }
}

function drawThumbsPhotos(){
  var seg = $('photoSeg');
  var bs = seg.querySelectorAll('.pthumb');
  [].forEach.call(bs, function(b, i){ b.classList.toggle('on', i === curPhoto); });
}

function choosePhoto(i){
  curPhoto = i;
  if (photos[i] && !photos[i].tf) fitPhoto(photos[i]);
  drawThumbsPhotos();
  if (!$('paper').classList.contains('photo')) setBg('photo');
  else { drawPhoto(); syncTf(); }
}

/* 合成图：照片层 + 轨迹层，用于「照片底」导出 */
function composeCanvas(){
  var pw = paperW(), phh = paperH();
  var cv = document.createElement('canvas');
  cv.width = pw; cv.height = phh;
  var c = cv.getContext('2d');
  if (curPhoto >= 0 && $('paper').classList.contains('photo')){
    var ph = photos[curPhoto];
    c.save();
    c.translate(ph.tf.x, ph.tf.y);
    c.rotate(ph.tf.rot);
    c.scale(ph.tf.s, ph.tf.s);
    c.drawImage(ph.cv, -ph.cv.width / 2, -ph.cv.height / 2);
    c.restore();
  }
  c.drawImage(outCv, 0, 0);
  return cv;
}

function useComposite(){
  return curPhoto >= 0 && $('paper').classList.contains('photo');
}

$('cmp').onchange = function(){
  $('paper').classList.toggle('cmp', this.checked);
};

$('reset').onclick = function(){
  $('sat').value = 76; $('v-sat').textContent = '0.76';
  $('val').value = 72; $('v-val').textContent = '0.72';
  $('pin').value = 135; $('v-pin').textContent = '135';
  $('cRoute').checked = $('cPins').checked = $('cMarks').checked = $('cCard').checked = true;
  $('cAvatar').checked = false; $('cCrop').checked = false;
  [].forEach.call($('modeSeg').children, function(c){ c.classList.toggle('on', c.dataset.v === 'unmatte'); });
  // 照片位置也复位（回到默认铺满居中）
  if (curPhoto >= 0) fitPhoto(photos[curPhoto]);
  setBg('chk');
  [].forEach.call($('bgSeg').children, function(c){ c.classList.toggle('on', c.dataset.bg === 'chk'); });
  render();
};

function toBlob(cb){
  if (!result){ cb(null); return; }
  // 用了照片底就导出合成图（照片 + 轨迹），否则导出透明 PNG
  if (useComposite()){
    composeCanvas().toBlob(function(b){ cb(b); }, 'image/png');
    return;
  }
  outCv.toBlob(function(b){ cb(b); }, 'image/png');
}

function saveName(f){
  var base = (f.name || 'trajectory').replace(/\.[^.]+$/, '');
  return base + (useComposite() ? '_合成.png' : '_去底.png');
}

$('dl').onclick = function(){
  if (!result) return;
  toBlob(function(blob){
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = saveName(files[curIdx]);
    a.click();
    setTimeout(function(){ URL.revokeObjectURL(a.href); }, 4000);
  });
};

$('copy').onclick = function(){
  if (!result) return;
  toBlob(function(blob){
    if (!navigator.clipboard || !window.ClipboardItem){
      alert('这个浏览器不支持直接复制图片，请用「下载 PNG」。');
      return;
    }
    navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(function(){
      var b = $('copy'), t = b.textContent;
      b.textContent = '已复制';
      setTimeout(function(){ b.textContent = t; }, 1200);
    }, function(){
      alert('复制失败，浏览器可能拦截了剪贴板权限，请用「下载 PNG」。');
    });
  });
};

$('dlAll').onclick = function(){
  if (files.length < 2) return;
  var i = 0;
  (function next(){
    if (i >= files.length) return;
    var keep = curIdx;
    selectFile(i);
    setTimeout(function(){
      toBlob(function(blob){
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = saveName(files[i]);
        a.click();
        setTimeout(function(){ URL.revokeObjectURL(a.href); }, 3000);
        i++;
        setTimeout(next, 400);
      });
    }, 320);
  })();
};

/* 演示模式：
   ① index.html?demo&f=lb1.jpg（同目录有 src/ 示例图时才有效）
   ② window.__DEMO__ = 'src/lb1.jpg'（自检页用，分享出去的页面不会走这里） */
(function(){
  var url = null;
  if (typeof window.__DEMO__ === 'string') url = window.__DEMO__;
  else {
    var q = new URLSearchParams(location.search);
    if (q.has('demo')) url = './src/' + (q.get('f') || 'lb1.jpg');
  }
  if (!url) return;
  fetch(url).then(function(r){ return r.blob(); }).then(function(b){
    addFiles([new File([b], url.replace(/^.*\//, ''), { type: b.type || 'image/jpeg' })]);
  }).catch(function(){});
})();

drawThumbs();

})();
