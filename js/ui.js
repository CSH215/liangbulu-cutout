/* ============================================================
   两步路轨迹去底 —— 界面逻辑
   只做「读控件 → 调 core → 画到 canvas」，不含任何图像算法
   ============================================================ */
(function () {
"use strict";

var files = [];      // { name, img: ImageData, url }
var curIdx = -1;
var result = null;   // { data, kept, ... }
var photoBg = null;  // 照片预览底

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
    autoCrop: $('cCrop').checked,
    satLo: +$('sat').value / 100,
    valLo: +$('val').value / 100,
    pinV: +$('pin').value
  };
}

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
  zs.s = 1; zs.x = 0; zs.y = 0; zs.fit = true;
  applyView();
  $('empty').style.display = '';
  $('paper').classList.remove('has');
  $('s-size').textContent = '—';
  $('s-time').textContent = '—';
  $('s-pix').textContent = '—';
  $('warn').classList.remove('on');
  drawThumbs();
}

function selectFile(i){
  curIdx = i;
  drawThumbs();
  render();
}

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
  var p = $('paper');
  var cmping = $('cmp').checked;
  p.className = b.dataset.bg + (cmping ? ' cmp' : '');
  if (b.dataset.bg === 'photo'){
    if (!photoBg){
      photoBg = document.createElement('canvas');
      photoBg.width = 4; photoBg.height = 7;
      var c = photoBg.getContext('2d');
      var g = c.createLinearGradient(0, 0, 0, 7);
      g.addColorStop(0, '#5b8fc9'); g.addColorStop(0.45, '#8fb6d8');
      g.addColorStop(0.55, '#3f6b52'); g.addColorStop(1, '#22402f');
      c.fillStyle = g; c.fillRect(0, 0, 4, 7);
    }
    outCv.style.background = 'url(' + photoBg.toDataURL() + ')';
    outCv.style.backgroundSize = '100% 100%';
  } else {
    outCv.style.background = '';
  }
};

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
  render();
};

function toBlob(cb){
  if (!result){ cb(null); return; }
  outCv.toBlob(function(b){ cb(b); }, 'image/png');
}

function saveName(f){
  var base = (f.name || 'trajectory').replace(/\.[^.]+$/, '');
  return base + '_去底.png';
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
