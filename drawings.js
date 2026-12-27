/* ============================================================
   이정이의 기록 — 🎨 그림 (제목 쓰고 그리기 · 갤러리 · 이어 그리기)

   · 제목을 쓰고 캔버스(800×560)에 자유롭게 그립니다.
     색 고르기(스펙트럼 띠 · 밝기/채도 띠), 펜 굵기 3단계, 지우개,
     되돌리기/다시하기, 전체 지우기를 쓸 수 있고 S펜·터치·마우스 모두 됩니다.
   · 저장하면 갤러리에 액자 카드로 걸리고, 다시 눌러 이어 그리기·제목 고치기·
     이미지 저장(다운로드)·삭제가 됩니다. 그림은 WebP로 압축해 담습니다.
   · 기록은 금고 열쇠로 암호화해 IndexedDB(ShelfStore)에 먼저 저장하고,
     GitHub 동기화가 연결되면 drawings.enc.json으로 올립니다.
   ============================================================ */
(function (root) {
  'use strict';

  var C = root.Shelf;
  var FILE = 'drawings.enc.json';
  var LS_NAME = 'drawings';
  var PUSH_DELAY = 900;
  var POLL_MS = 45000;
  var CANVAS_W = 800;
  var CANVAS_H = 560;
  var MAX_UNDO = 20;

  var DEFAULT_INK = '#3b3532';
  var WIDTHS = [
    { id: 'thin', label: '가는 펜', w: 3 },
    { id: 'mid', label: '중간 펜', w: 7 },
    { id: 'bold', label: '굵은 색칠펜', w: 18, alpha: 0.45 }
  ];

  /* 색 고르기 (일기의 것과 같은 방식) */
  var LAST_COLOR_KEY = 'ijeong_pen_color_v1';
  var TONE_SAT_TOP = 0.55;
  var TONE_GRAY_FROM = 0.85;
  var TONE_BANDS = 12;
  var TONE_STOPS = 7;
  var pick = { h: 0, s: 0, l: 0 };
  var toneTouched = false;
  var colorDrag = { kind: '', id: null };

  var hooks = {};
  var els = {};
  var st = {
    items: [],
    deleted: [],
    sha: null,
    token: '',
    repo: '',
    loaded: false,
    started: false,
    loading: false,
    dirty: false,
    pushTimer: null,
    pollTimer: null,
    localTimer: null,
    shown: false,
    stage: 'gallery',      /* gallery | editor */
    editingId: '',
    busySave: false,
    savedStamp: ''
  };
  var dr = {
    tool: 'pen',
    color: DEFAULT_INK,
    widthId: 'mid',
    width: 7,
    alpha: 1,
    undo: [],
    redo: [],
    drawing: false,
    pointerId: null,
    changed: false,
    restoring: false,
    /* 밑그림(따라 그리기) — 불러온 그림을 보드 캔버스 아래에 연하게 깔아 보기만 합니다.
       메모리 전용(ObjectURL)이라 저장·동기화 객체에 넣지 않고 dr.changed 도 건드리지 않습니다. */
    traceUrl: '',
    traceOpacity: 30,     /* 연하기(%) 10~100 */
    traceHidden: false,   /* 보이기/숨기기 토글 */
    /* 밑그림 위치·크기 — 보드 크기 대비 이동(traceX·traceY %, 보드 기준이라 화면이 커지거나 작아져도 비율 유지)
       와 배율(traceScale 0.3~3.0). traceUnlocked: false = 고정(바로 그리기), true = 위치·크기 조절 모드.
       모두 메모리 전용이라 저장·동기화 객체에 넣지 않고 dr.changed 도 건드리지 않습니다. */
    traceX: 0,
    traceY: 0,
    traceScale: 1,
    traceUnlocked: false
  };

  /* ---------------- 도우미 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function nowISO() { return new Date().toISOString(); }
  function timeOf(item) { var t = Date.parse((item && (item.updatedAt || item.createdAt)) || ''); return isNaN(t) ? 0 : t; }

  function dayLabel(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '';
    return d.getFullYear() + '.' + (d.getMonth() + 1) + '.' + d.getDate();
  }

  function toast(msg) {
    if (typeof hooks.toast === 'function') { try { hooks.toast(msg); return; } catch (e) { /* noop */ } }
  }

  function changed() {
    if (typeof hooks.onChange === 'function') { try { hooks.onChange(); } catch (e) { /* noop */ } }
  }

  function readCfg() {
    try {
      var d = JSON.parse(root.localStorage.getItem('ijeong-app:sync') || 'null') || {};
      st.token = typeof d.token === 'string' ? d.token : '';
      st.repo = typeof d.repo === 'string' && d.repo ? d.repo : '';
    } catch (e) { st.token = ''; }
  }

  function vault() { return root.ShelfVault; }

  /* ---------------- 색 고르기 수식 ---------------- */

  function isHex6(s) { return typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s); }
  function clamp01n(v) { return Math.min(1, Math.max(0, v)); }

  function hexToHsl(hex) {
    var m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || ''));
    if (!m) return { h: 0, s: 0, l: 0 };
    var n = parseInt(m[1], 16);
    var r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    var l = (mx + mn) / 2;
    var d = mx - mn;
    var s = 0, h = 0;
    if (d) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s * 100, l: l * 100 };
  }

  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = Math.min(100, Math.max(0, s)) / 100;
    l = Math.min(100, Math.max(0, l)) / 100;
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs((h / 60) % 2 - 1));
    var m = l - c / 2;
    var r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    function toHex(v) {
      var q = Math.round((v + m) * 255);
      var t = Math.max(0, Math.min(255, q)).toString(16);
      return t.length < 2 ? '0' + t : t;
    }
    return '#' + toHex(r) + toHex(g) + toHex(b);
  }

  function readLastColor() {
    try { var c = root.localStorage.getItem(LAST_COLOR_KEY); return isHex6(c) ? c.toLowerCase() : ''; }
    catch (e) { return ''; }
  }

  function saveLastColor(hex) {
    try { if (isHex6(hex)) root.localStorage.setItem(LAST_COLOR_KEY, hex.toLowerCase()); } catch (e) { /* noop */ }
  }

  function syncPickFromColor(hex) {
    var hsl = hexToHsl(isHex6(hex) ? hex : DEFAULT_INK);
    pick.h = hsl.h; pick.s = hsl.s; pick.l = hsl.l;
  }

  function hueGradientCSS() {
    var stops = [];
    for (var d = 0; d <= 360; d += 15) stops.push(hslToHex(d, 100, 50) + ' ' + (d / 360 * 100).toFixed(2) + '%');
    return 'linear-gradient(90deg,' + stops.join(',') + ')';
  }

  function satAtY(y) {
    if (y <= TONE_SAT_TOP) return 100;
    if (y >= TONE_GRAY_FROM) return 0;
    return 100 * (1 - (y - TONE_SAT_TOP) / (TONE_GRAY_FROM - TONE_SAT_TOP));
  }

  function lightnessAtX(x) {
    if (x <= 0.02) return 0;
    if (x >= 0.98) return 100;
    return x * 100;
  }

  function toneGradientLayers(h) {
    var images = [], sizes = [], positions = [];
    for (var i = 0; i < TONE_BANDS; i++) {
      var y = (i + 0.5) / TONE_BANDS;
      var sat = satAtY(y);
      var stops = [];
      for (var j = 0; j < TONE_STOPS; j++) {
        var light = j / (TONE_STOPS - 1) * 100;
        stops.push(hslToHex(h, sat, light) + ' ' + light.toFixed(1) + '%');
      }
      images.push('linear-gradient(90deg,' + stops.join(',') + ')');
      sizes.push('100% ' + (100 / TONE_BANDS).toFixed(3) + '%');
      positions.push('0 ' + (i / (TONE_BANDS - 1) * 100).toFixed(2) + '%');
    }
    return { image: images.join(','), size: sizes.join(','), pos: positions.join(',') };
  }

  /* ---------------- 자료 모양 ---------------- */

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = String(raw.id || C.newId());
    var img = typeof raw.image === 'string' && /^data:image\//.test(raw.image) ? raw.image : '';
    if (!img) return null;
    var created = String(raw.createdAt || '') || nowISO();
    return {
      id: id,
      title: String(raw.title || '제목 없는 그림'),
      image: img,
      createdAt: created,
      updatedAt: String(raw.updatedAt || created)
    };
  }

  function normalizeList(list) {
    var out = [];
    var seen = {};
    (list || []).forEach(function (raw) {
      var d = normalizeItem(raw);
      if (!d) return;
      if (seen[d.id]) d.id = C.newId();
      seen[d.id] = true;
      out.push(d);
    });
    return out;
  }

  function itemById(id) {
    for (var i = 0; i < st.items.length; i++) if (st.items[i].id === id) return st.items[i];
    return null;
  }

  function sortedItems() {
    return st.items.slice().sort(function (a, b) {
      var d = timeOf(b) - timeOf(a);
      return d !== 0 ? d : String(b.createdAt).localeCompare(String(a.createdAt));
    });
  }

  function summaryText() {
    if (!st.loaded && !st.items.length) return '불러오는 중…';
    return '그림 ' + st.items.length + '점';
  }

  function payload() {
    return {
      app: '이정이의 기록',
      kind: 'drawings',
      version: 1,
      updatedAt: nowISO(),
      count: st.items.length,
      deleted: st.deleted.slice(),
      items: st.items
    };
  }

  function mergeRemote(localItems, localDeleted, remoteItems, remoteDeleted) {
    var deleted = [];
    var seenDel = {};
    (localDeleted || []).concat(remoteDeleted || []).forEach(function (id) {
      if (!id || seenDel[id]) return;
      seenDel[id] = true;
      deleted.push(id);
    });
    var map = {};
    var order = [];
    function put(d) {
      if (!d || !d.id || seenDel[d.id]) return;
      if (!map[d.id]) order.push(d.id);
      map[d.id] = d;
    }
    (remoteItems || []).forEach(function (raw) { put(normalizeItem(raw)); });
    (localItems || []).forEach(function (raw) {
      var d = normalizeItem(raw);
      if (!d || seenDel[d.id]) return;
      var known = map[d.id];
      if (!known) { put(d); return; }
      if (timeOf(d) > timeOf(known)) map[d.id] = d;
    });
    return { items: order.map(function (id) { return map[id]; }), deleted: deleted };
  }

  function dataSignature(items, deleted) {
    return JSON.stringify({
      i: (items || []).slice().sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : 1; })
        .map(function (d) { return [d.id, d.title, d.updatedAt, (d.image || '').length, (d.image || '').slice(-24)]; }),
      d: (deleted || []).slice().sort()
    });
  }

  /* ---------------- 저장 ---------------- */

  function saveLocalSoon() {
    clearTimeout(st.localTimer);
    st.localTimer = setTimeout(function () {
      st.localTimer = null;
      var store = root.ShelfStore;
      if (!store) return;
      store.saveLocal(LS_NAME, payload()).then(function (ok) {
        if (!ok) toast('이 브라우저에는 저장하지 못했어요. 공간을 조금 비워 주세요.');
      });
    }, 350);
  }

  function schedulePush(delay) {
    readCfg();
    if (!st.token) { st.dirty = true; return; }
    clearTimeout(st.pushTimer);
    st.pushTimer = setTimeout(function () { st.pushTimer = null; push(); }, typeof delay === 'number' ? delay : PUSH_DELAY);
  }

  function push() {
    var v = vault();
    readCfg();
    if (!v || !v.isUnlocked()) return Promise.resolve({ ok: false });
    if (!st.token) { st.dirty = true; return Promise.resolve({ ok: false, local: true }); }
    return v.writeEnc(FILE, payload(), st.sha, '이정이의 기록 · 그림 저장').then(function (r) {
      st.sha = r.sha || st.sha;
      st.dirty = false;
      return { ok: true, pushed: true };
    }, function (err) {
      st.dirty = true;
      return { ok: false, error: err };
    });
  }

  function mergeRemoteFile(allowPush) {
    var v = vault();
    readCfg();
    if (!v || !v.isUnlocked() || !st.started) return Promise.resolve({ ok: false });
    if (st.loading) return Promise.resolve({ ok: false, busy: true });
    if (!st.token && !/^https?:/.test(root.location ? root.location.protocol : '')) {
      return Promise.resolve({ ok: true, local: true });
    }
    st.loading = true;
    return v.readEnc(FILE).then(function (r) {
      st.loading = false;
      if (!r || r.missing) {
        if (!allowPush || !st.token || !st.items.length) return { ok: true, empty: true };
        return push().then(function (p) { return { ok: !!(p && p.ok), pushed: !!(p && p.ok) }; });
      }
      if (r.sha) st.sha = r.sha;
      var remote = (r.data && r.data.items) || [];
      var remoteDeleted = (r.data && r.data.deleted) || [];
      var beforeSig = dataSignature(st.items, st.deleted);
      var merged = mergeRemote(st.items, st.deleted, remote, remoteDeleted);
      st.items = merged.items;
      st.deleted = merged.deleted;
      var afterSig = dataSignature(st.items, st.deleted);
      if (beforeSig !== afterSig) { saveLocalSoon(); render(); changed(); }
      if (allowPush && st.token) {
        var remoteSig = dataSignature(normalizeList(remote), remoteDeleted);
        if (remoteSig !== afterSig) {
          return push().then(function (p) { return { ok: !!(p && p.ok), pushed: !!(p && p.ok) }; });
        }
      }
      return { ok: true, changed: beforeSig !== afterSig };
    }, function (err) {
      st.loading = false;
      return { ok: false, error: err };
    });
  }

  function syncWithRemote() { return mergeRemoteFile(true); }

  function registerSync() {
    var s = root.ShelfSync;
    if (!s || typeof s.registerExtra !== 'function') return;
    s.registerExtra('drawings', {
      label: '그림',
      unit: '점',
      count: function () { return st.started ? st.items.length : null; },
      sync: function () { return syncWithRemote(); },
      push: push
    });
  }

  function startPolling() {
    readCfg();
    if (st.pollTimer || !st.token) return;
    st.pollTimer = setInterval(function () {
      if (document.hidden || st.dirty || st.stage === 'editor') return;
      mergeRemoteFile(false);
    }, POLL_MS);
  }

  function stopPolling() { if (st.pollTimer) clearInterval(st.pollTimer); st.pollTimer = null; }

  /* ---------------- 캔버스 ---------------- */

  function canvas() { return els.canvas; }
  function ctx() { var c = canvas(); return c ? c.getContext('2d') : null; }

  function clearCanvas() {
    var g = ctx();
    if (!g) return;
    g.save();
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.clearRect(0, 0, CANVAS_W, CANVAS_H);
    g.restore();
    dr.changed = true;
  }

  function resetPenStyle() {
    var g = ctx();
    if (!g) return;
    g.globalCompositeOperation = dr.tool === 'eraser' ? 'destination-out' : 'source-over';
    g.globalAlpha = dr.tool === 'eraser' ? 1 : dr.alpha;
    g.strokeStyle = dr.color;
    g.lineWidth = dr.tool === 'eraser' ? 28 : dr.width;
    g.lineCap = 'round';
    g.lineJoin = 'round';
  }

  function pointAt(ev) {
    var c = canvas();
    var rect = c.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left) / rect.width * CANVAS_W,
      y: (ev.clientY - rect.top) / rect.height * CANVAS_H
    };
  }

  function hasInk() {
    var c = canvas();
    if (!c) return false;
    var g = c.getContext('2d');
    try {
      var data = g.getImageData(0, 0, c.width, c.height).data;
      for (var i = 3; i < data.length; i += 4) if (data[i] > 6) return true;
    } catch (e) { return true; }
    return false;
  }

  function snapshot() {
    var c = canvas();
    if (!c) return '';
    try { return c.toDataURL('image/webp', 0.7); } catch (e) { /* noop */ }
    try { return c.toDataURL('image/png'); } catch (e2) { return ''; }
  }

  function restoreDrawing(data) {
    var c = canvas();
    var g = ctx();
    if (!c || !g) return;
    g.save();
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.clearRect(0, 0, CANVAS_W, CANVAS_H);
    g.restore();
    if (!data) return;
    dr.restoring = true;
    var img = new Image();
    img.onload = function () {
      var gg = ctx();
      if (gg) gg.drawImage(img, 0, 0, CANVAS_W, CANVAS_H);
      dr.restoring = false;
    };
    img.onerror = function () { dr.restoring = false; };
    img.src = data;
  }

  function pushUndo() {
    var c = canvas();
    if (!c) return;
    var data = snapshot();
    if (!data) return;
    dr.undo.push(data);
    if (dr.undo.length > MAX_UNDO) dr.undo.shift();
    dr.redo = [];
    drawToolbar();
  }

  function undo() {
    if (!dr.undo.length) { toast('되돌릴 것이 없어요.'); return; }
    var cur = snapshot();
    if (cur) dr.redo.push(cur);
    restoreDrawing(dr.undo.pop());
    dr.changed = true;
    drawToolbar();
  }

  function redo() {
    if (!dr.redo.length) { toast('다시 할 것이 없어요.'); return; }
    var cur = snapshot();
    if (cur) dr.undo.push(cur);
    restoreDrawing(dr.redo.pop());
    dr.changed = true;
    drawToolbar();
  }

  function exportDrawing() {
    var c = canvas();
    if (!c) return '';
    var out = document.createElement('canvas');
    out.width = CANVAS_W;
    out.height = CANVAS_H;
    var g = out.getContext('2d');
    g.drawImage(c, 0, 0);
    var data = '';
    try { data = out.toDataURL('image/webp', 0.86); } catch (e) { data = ''; }
    if (!data || data.indexOf('data:image/png') === 0) {
      try { data = out.toDataURL('image/png'); } catch (e2) { data = ''; }
    }
    return data;
  }

  /* ---------------- 밑그림(따라 그리기) ----------------
     고른 그림을 원본 비율 그대로(object-fit: contain) 보드에 연하게 깔아 그 위에 따라 그립니다.
     ObjectURL 은 메모리에만 있어 저장·동기화되지 않고, 에디터를 닫으면 바로 풀어 줍니다.
     · 지우개·그림 전체 지우기는 캔버스만 지우므로 밑그림은 그대로 남습니다.
     · 저장(내보내기)은 캔버스만 담으므로 밑그림은 저장된 그림에 섞이지 않습니다. */

  var TRACE_SCALE_MIN = 0.3;
  var TRACE_SCALE_MAX = 3.0;
  var TRACE_SHIFT_MAX = 100;   /* 보드 크기 대비 % — 화면 밖으로 완전히 사라지지 않게 ±100% 안에서만 */
  var tracePointers = {};      /* 지금 닿고 있는 손가락·포인터: pointerId → { id, x, y } */
  var traceGesture = null;     /* 끌기·핀치 시작 기준값 */

  function clampTraceScale(v) {
    v = Number(v);
    if (!isFinite(v)) v = 1;
    return Math.min(TRACE_SCALE_MAX, Math.max(TRACE_SCALE_MIN, v));
  }

  function clampTraceShift(v) {
    v = Number(v);
    if (!isFinite(v)) v = 0;
    return Math.min(TRACE_SHIFT_MAX, Math.max(-TRACE_SHIFT_MAX, v));
  }

  function resetTracePointers() {
    tracePointers = {};
    traceGesture = null;
  }

  function resetTraceTransform() {
    dr.traceX = 0;
    dr.traceY = 0;
    dr.traceScale = 1;
    dr.traceUnlocked = false;
    resetTracePointers();
  }

  function renderTrace() {
    var img = els.boardTrace;
    var has = !!dr.traceUrl;
    var pct = Math.min(100, Math.max(0, Number(dr.traceOpacity) || 0));
    var sc = clampTraceScale(dr.traceScale);
    var tx = clampTraceShift(dr.traceX);
    var ty = clampTraceShift(dr.traceY);
    dr.traceScale = sc;
    dr.traceX = tx;
    dr.traceY = ty;
    var scPct = Math.round(sc * 100);
    /* 위치·크기 조절 모드이며 밑그림이 보일 때만 이동 레이어와 안내 배지를 켭니다. */
    var moving = has && !!dr.traceUnlocked && !dr.traceHidden;
    if (img) {
      if (has) {
        if (img.getAttribute('src') !== dr.traceUrl) img.src = dr.traceUrl;
        img.hidden = !!dr.traceHidden;
        img.style.opacity = (pct / 100).toFixed(2);
        /* transform-origin: center center — translate % 는 밑그림 요소(보드와 같은 크기) 기준입니다. */
        img.style.transform = 'translate(' + tx.toFixed(2) + '%, ' + ty.toFixed(2) + '%) scale(' + sc.toFixed(3) + ')';
      } else {
        img.removeAttribute('src');
        img.hidden = true;
        img.style.opacity = '';
        img.style.transform = '';
      }
    }
    if (els.board) els.board.classList.toggle('is-tracing-move', moving);
    if (els.traceHandle) els.traceHandle.hidden = !moving;
    if (els.traceBadge) els.traceBadge.hidden = !moving;
    if (els.traceBar) els.traceBar.hidden = !has;
    if (els.traceBtn) els.traceBtn.classList.toggle('has-trace', has);
    if (els.traceOpacity) els.traceOpacity.value = String(pct);
    if (els.tracePct) els.tracePct.textContent = Math.round(pct) + '%';
    if (els.traceToggle) {
      els.traceToggle.textContent = dr.traceHidden ? '보이기' : '숨기기';
      els.traceToggle.setAttribute('aria-pressed', dr.traceHidden ? 'false' : 'true');
    }
    if (els.traceScale) els.traceScale.value = String(scPct);
    if (els.traceScalePct) els.traceScalePct.textContent = scPct + '%';
    if (els.traceLock) {
      els.traceLock.textContent = dr.traceUnlocked ? '🔒 고정' : '✋ 위치/크기';
      els.traceLock.setAttribute('aria-pressed', dr.traceUnlocked ? 'true' : 'false');
      els.traceLock.title = dr.traceUnlocked ? '밑그림 위치·크기 고정하고 그리기' : '밑그림을 끌어서 옮기거나 크기 바꾸기';
    }
  }

  function clearTrace() {
    if (dr.traceUrl) {
      try { root.URL.revokeObjectURL(dr.traceUrl); } catch (e) { /* noop */ }
    }
    dr.traceUrl = '';
    dr.traceOpacity = 30;
    dr.traceHidden = false;
    resetTraceTransform();
    renderTrace();
  }

  function onTraceFile(file) {
    if (!file) return;
    if (file.type && !/^image\//.test(file.type)) {
      toast('그림 파일만 밑그림으로 넣을 수 있어요.');
      return;
    }
    var url = root.URL.createObjectURL(file);
    var probe = new Image();
    probe.onload = function () {
      var prev = dr.traceUrl;
      dr.traceUrl = url;
      dr.traceHidden = false;
      resetTraceTransform();
      renderTrace();
      if (prev && prev !== url) {
        try { root.URL.revokeObjectURL(prev); } catch (e) { /* noop */ }
      }
      toast('밑그림을 깔았어요. 연하게 보이는 그림 위에 따라 그려 보세요.');
    };
    probe.onerror = function () {
      try { root.URL.revokeObjectURL(url); } catch (e) { /* noop */ }
      toast('밑그림을 읽지 못했어요. 다른 그림으로 해 보세요.');
    };
    probe.src = url;
  }

  /* ---------------- 밑그림 위치·크기 제스처 ----------------
     traceUnlocked === true 일 때만 보드 전체를 덮는 #dr-trace-handle 이 입력을 받습니다.
     · 1포인터 끌기: 보드 크기 대비 % 로 traceX·traceY 이동
     · 2포인터 핀치: 두 손가락 거리 비율로 traceScale, 가운데 점의 이동을 위치에 반영
     · 마우스 휠: 크기를 5%씩 조금씩 바꿉니다(데스크톱 보조). */

  function tracePointerList() {
    var out = [];
    for (var k in tracePointers) {
      if (Object.prototype.hasOwnProperty.call(tracePointers, k)) out.push(tracePointers[k]);
    }
    return out;
  }

  /* 지금 닿아 있는 포인터(1개=끌기, 2개=핀치)를 기준으로 제스처 시작값을 다시 잡습니다. */
  function traceBaseFromPointers() {
    var list = tracePointerList();
    if (!list.length) { traceGesture = null; return; }
    if (list.length === 1) {
      traceGesture = { mode: 'drag', pid: list[0].id, sx: list[0].x, sy: list[0].y, x0: dr.traceX, y0: dr.traceY };
    } else {
      var a = list[0], c = list[1];
      var dx = c.x - a.x, dy = c.y - a.y;
      traceGesture = {
        mode: 'pinch', idA: a.id, idB: c.id,
        d0: Math.max(1, Math.sqrt(dx * dx + dy * dy)),
        mx: (a.x + c.x) / 2, my: (a.y + c.y) / 2,
        s0: dr.traceScale, x0: dr.traceX, y0: dr.traceY
      };
    }
  }

  function onTraceHandleDown(e) {
    if (!dr.traceUrl || !dr.traceUnlocked || dr.traceHidden) return;
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
    var h = els.traceHandle;
    if (h && h.setPointerCapture) {
      try { h.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    }
    tracePointers[e.pointerId] = { id: e.pointerId, x: e.clientX, y: e.clientY };
    traceBaseFromPointers();
    e.preventDefault();
  }

  function onTraceHandleMove(e) {
    if (!traceGesture || !tracePointers[e.pointerId]) return;
    tracePointers[e.pointerId].x = e.clientX;
    tracePointers[e.pointerId].y = e.clientY;
    var b = els.board ? els.board.getBoundingClientRect() : null;
    if (!b || !b.width || !b.height) return;
    var g = traceGesture;
    if (g.mode === 'drag') {
      if (e.pointerId !== g.pid) return;
      dr.traceX = clampTraceShift(g.x0 + (e.clientX - g.sx) / b.width * 100);
      dr.traceY = clampTraceShift(g.y0 + (e.clientY - g.sy) / b.height * 100);
    } else {
      var a = tracePointers[g.idA], c = tracePointers[g.idB];
      if (!a || !c) return;
      var dx = c.x - a.x, dy = c.y - a.y;
      var d = Math.sqrt(dx * dx + dy * dy);
      dr.traceScale = clampTraceScale(g.s0 * (d / g.d0));
      var mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
      dr.traceX = clampTraceShift(g.x0 + (mx - g.mx) / b.width * 100);
      dr.traceY = clampTraceShift(g.y0 + (my - g.my) / b.height * 100);
    }
    renderTrace();
    e.preventDefault();
  }

  function onTraceHandleUp(e) {
    if (!tracePointers[e.pointerId]) return;
    delete tracePointers[e.pointerId];
    /* 한 손가락이 남으면 그 손가락의 지금 자리에서 끌기를 이어 갑니다. */
    traceBaseFromPointers();
    var h = els.traceHandle;
    try {
      if (h && h.hasPointerCapture && h.hasPointerCapture(e.pointerId)) h.releasePointerCapture(e.pointerId);
    } catch (err) { /* noop */ }
  }

  function onTraceWheel(e) {
    if (!dr.traceUrl || !dr.traceUnlocked || dr.traceHidden) return;
    e.preventDefault();
    /* 한 번 넘길 때 5%씩(슬라이더 step 과 같게) — 트랙패드 관성으로 확 뛰지 않게 합니다. */
    var step = e.deltaY < 0 ? 0.05 : -0.05;
    dr.traceScale = clampTraceScale(Math.round((dr.traceScale + step) * 100) / 100);
    renderTrace();
  }

  /* ---------------- 색·굵기 그리기 ---------------- */

  function drawColorPicker() {
    if (els.chip) {
      els.chip.style.background = dr.color;
      els.chip.setAttribute('title', '현재 색 ' + dr.color);
    }
    if (els.spec) {
      if (!els.spec.getAttribute('data-ready')) {
        els.spec.style.backgroundImage = hueGradientCSS();
        els.spec.setAttribute('data-ready', '1');
      }
      els.spec.setAttribute('aria-valuenow', String(Math.round(pick.h)));
      els.spec.setAttribute('aria-valuetext', '색상 ' + Math.round(pick.h) + '도, ' + dr.color);
    }
    if (els.specMarker) {
      els.specMarker.style.left = (clamp01n(pick.h / 360) * 100).toFixed(2) + '%';
      els.specMarker.style.background = dr.color;
    }
    if (els.tone) {
      var g = toneGradientLayers(pick.h);
      els.tone.style.backgroundImage = g.image;
      els.tone.style.backgroundSize = g.size;
      els.tone.style.backgroundPosition = g.pos;
      els.tone.setAttribute('aria-valuenow', String(Math.round(pick.l)));
      els.tone.setAttribute('aria-valuetext', '밝기 ' + Math.round(pick.l) + '%, 선명도 ' + Math.round(pick.s) + '%');
    }
    if (els.toneMarker) {
      els.toneMarker.style.left = (clamp01n(pick.l / 100) * 100).toFixed(2) + '%';
      els.toneMarker.style.top = (clamp01n(1 - pick.s / 100) * 100).toFixed(2) + '%';
      els.toneMarker.style.background = dr.color;
    }
  }

  function applyPickerColor() {
    dr.color = hslToHex(pick.h, pick.s, pick.l);
    if (dr.tool !== 'pen') {
      dr.tool = 'pen';
      if (els.eraser) { els.eraser.classList.remove('is-active'); els.eraser.setAttribute('aria-pressed', 'false'); }
    }
    drawColorPicker();
  }

  function pickerPos(el, ev) {
    var r = el.getBoundingClientRect();
    return {
      x: clamp01n(r.width ? (ev.clientX - r.left) / r.width : 0),
      y: clamp01n(r.height ? (ev.clientY - r.top) / r.height : 0)
    };
  }

  function setHueAt(ev) {
    var p = pickerPos(els.spec, ev);
    pick.h = Math.min(359.99, p.x * 360);
    if (!toneTouched) { pick.s = 100; pick.l = 50; }
    applyPickerColor();
  }

  function setToneAt(ev) {
    var p = pickerPos(els.tone, ev);
    pick.l = lightnessAtX(p.x);
    pick.s = satAtY(p.y);
    applyPickerColor();
  }

  function nudgeHue(delta) {
    pick.h = ((pick.h + delta) % 360 + 360) % 360;
    if (!toneTouched) { pick.s = 100; pick.l = 50; }
    applyPickerColor();
    saveLastColor(dr.color);
  }

  function nudgeTone(dl, ds) {
    pick.l = Math.min(100, Math.max(0, pick.l + dl));
    pick.s = Math.min(100, Math.max(0, pick.s + ds));
    applyPickerColor();
    saveLastColor(dr.color);
  }

  function drawToolbar() {
    drawColorPicker();
    if (els.widths) {
      els.widths.innerHTML = WIDTHS.map(function (w) {
        var dot = Math.min(22, 6 + w.w);
        return '<button type="button" class="dwidth' + (w.id === dr.widthId ? ' is-active' : '') + '" data-width="' + w.id + '" aria-label="' + w.label + '" aria-pressed="' + (w.id === dr.widthId) + '"><i style="width:' + dot + 'px;height:' + dot + 'px"></i></button>';
      }).join('');
    }
    if (els.eraser) {
      els.eraser.classList.toggle('is-active', dr.tool === 'eraser');
      els.eraser.setAttribute('aria-pressed', dr.tool === 'eraser' ? 'true' : 'false');
    }
    if (els.undo) els.undo.disabled = dr.undo.length === 0;
    if (els.redo) els.redo.disabled = dr.redo.length === 0;
  }

  /* ---------------- 캔버스 이벤트 ---------------- */

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
    /* 밑그림 위치·크기 조절 중에는 캔버스에 선이 그려지지 않게 막습니다(핸들이 위에서 입력을 받고 있음). */
    if (dr.traceUnlocked && dr.traceUrl && !dr.traceHidden) return;
    var g = ctx();
    if (!g) return;
    pushUndo();
    if (canvas().setPointerCapture) {
      try { canvas().setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    }
    dr.drawing = true;
    dr.pointerId = e.pointerId;
    dr.changed = true;
    resetPenStyle();
    var p = pointAt(e);
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.lineTo(p.x + 0.01, p.y + 0.01);
    g.stroke();
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!dr.drawing) return;
    if (dr.pointerId !== null && e.pointerId !== dr.pointerId) return;
    var g = ctx();
    if (!g) return;
    var p = pointAt(e);
    g.lineTo(p.x, p.y);
    g.stroke();
    e.preventDefault();
  }

  function onPointerUp(e) {
    if (!dr.drawing) return;
    dr.drawing = false;
    dr.pointerId = null;
    var g = ctx();
    if (g) {
      g.closePath();
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    }
  }

  /* ---------------- 화면: 갤러리 ---------------- */

  function cardHTML(d) {
    return '<article class="dr-card">'
      + '<button type="button" class="dr-frame" data-open-dr="' + esc(d.id) + '" aria-label="' + esc(d.title) + ' 그림 이어 그리기">'
      + '<img src="' + esc(d.image) + '" alt="' + esc(d.title) + '" loading="lazy" decoding="async">'
      + '</button>'
      + '<h3 class="dr-card-title">' + esc(d.title) + '</h3>'
      + '<p class="dr-card-meta">' + esc(dayLabel(d.updatedAt || d.createdAt)) + '</p>'
      + '</article>';
  }

  function renderGallery() {
    if (!els.list) return;
    var list = sortedItems();
    els.list.innerHTML = list.map(cardHTML).join('');
    if (els.empty) els.empty.hidden = list.length > 0;
    if (els.sub) {
      els.sub.textContent = list.length
        ? '그림 ' + list.length + '점이 액자에 걸려 있어요. 누르면 이어서 그릴 수 있어요.'
        : '제목을 쓰고 그린 그림이 여기 걸려요.';
    }
  }

  function render() {
    if (!els.viewDrawing) return;
    if (st.stage === 'gallery') renderGallery();
  }

  /* ---------------- 화면: 편집기 ---------------- */

  function setStage(stage) {
    st.stage = stage;
    if (els.gallery) els.gallery.hidden = stage !== 'gallery';
    if (els.editor) els.editor.hidden = stage !== 'editor';
    if (els.viewDrawing) els.viewDrawing.setAttribute('data-stage', stage);
    if (stage === 'gallery') renderGallery();
    else if (stage === 'editor') drawToolbar();
  }

  function openEditor(item) {
    clearTrace();
    st.editingId = item ? item.id : '';
    dr.undo = [];
    dr.redo = [];
    dr.changed = false;
    dr.tool = 'pen';
    dr.widthId = 'mid';
    dr.width = 7;
    dr.alpha = 1;
    dr.color = readLastColor() || DEFAULT_INK;
    syncPickFromColor(dr.color);
    toneTouched = dr.color.toLowerCase() !== DEFAULT_INK;
    if (els.title) els.title.value = item ? item.title : '';
    if (els.deleteBtn) els.deleteBtn.hidden = !item;
    if (els.savedStamp) els.savedStamp.textContent = item ? '최근 ' + dayLabel(item.updatedAt) : '새 그림';
    clearCanvas();
    dr.changed = false;
    if (item && item.image) restoreDrawing(item.image);
    setStage('editor');
    root.scrollTo(0, 0);
  }

  function closeEditor() {
    st.editingId = '';
    dr.undo = [];
    dr.redo = [];
    dr.drawing = false;
    if (els.title) els.title.value = '';
    clearCanvas();
    dr.changed = false;
    clearTrace();
    setStage('gallery');
    root.scrollTo(0, 0);
  }

  function saveEditor(silent) {
    if (st.busySave) return;
    var title = els.title ? els.title.value.trim() : '';
    var ink = hasInk();
    if (!title && !ink) {
      toast('제목을 쓰거나 그림을 그려 주세요.');
      return;
    }
    var image = exportDrawing();
    if (!image) { toast('그림을 저장하지 못했어요. 다시 시도해 주세요.'); return; }
    st.busySave = true;
    var now = nowISO();
    var existing = st.editingId ? itemById(st.editingId) : null;
    if (existing) {
      existing.title = title || existing.title || '제목 없는 그림';
      existing.image = image;
      existing.updatedAt = now;
    } else {
      var item = {
        id: C.newId(),
        title: title || '제목 없는 그림',
        image: image,
        createdAt: now,
        updatedAt: now
      };
      st.items.push(item);
      st.editingId = item.id;
    }
    st.busySave = false;
    saveLocalSoon();
    schedulePush();
    changed();
    if (els.savedStamp) els.savedStamp.textContent = '저장됨 · ' + dayLabel(now);
    if (!silent) {
      toast('그림을 저장했어요.');
      closeEditor();
    }
  }

  function downloadEditor() {
    var image = exportDrawing();
    if (!image) return;
    var title = (els.title ? els.title.value.trim() : '') || '그림';
    var ext = image.indexOf('data:image/png') === 0 ? 'png' : 'webp';
    var a = document.createElement('a');
    a.href = image;
    a.download = title.replace(/[\\/:*?"<>|]/g, '_') + '.' + ext;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { try { a.remove(); } catch (e) { /* noop */ } }, 200);
    toast('그림을 이미지 파일로 내려받았어요.');
  }

  function deleteEditorItem() {
    if (!st.editingId) return;
    var d = itemById(st.editingId);
    if (!d) { closeEditor(); return; }
    root.ShelfUI.confirm({
      title: '그림을 지울까요?',
      message: '「' + d.title + '」 그림을 지워요. 되돌릴 수 없어요.',
      okText: '지우기'
    }).then(function (ok) {
      if (!ok) return;
      st.items = st.items.filter(function (x) { return x.id !== d.id; });
      if (st.deleted.indexOf(d.id) < 0) st.deleted.push(d.id);
      saveLocalSoon();
      schedulePush();
      changed();
      toast('그림을 지웠어요.');
      closeEditor();
    });
  }

  /* ---------------- 이벤트 묶기 ---------------- */

  var bound = false;

  function bindOnce() {
    if (bound) return;
    bound = true;
    els = {
      viewDrawing: $('view-drawing'),
      gallery: $('dr-gallery'),
      list: $('dr-list'),
      empty: $('dr-empty'),
      sub: $('dr-sub'),
      newBtn: $('dr-new'),
      emptyAdd: $('dr-empty-add'),
      editor: $('dr-editor'),
      back: $('dr-back'),
      title: $('dr-title'),
      canvas: $('dr-canvas'),
      board: $('dr-board'),
      chip: $('dr-color-chip'),
      spec: $('dr-spectrum'),
      specMarker: $('dr-spectrum-marker'),
      tone: $('dr-brightness'),
      toneMarker: $('dr-brightness-marker'),
      widths: $('dr-widths'),
      eraser: $('dr-eraser'),
      undo: $('dr-undo'),
      redo: $('dr-redo'),
      clear: $('dr-clear'),
      download: $('dr-download'),
      deleteBtn: $('dr-delete'),
      save: $('dr-save'),
      savedStamp: $('dr-saved-stamp'),
      boardTrace: $('dr-trace'),
      traceBtn: $('dr-trace-btn'),
      traceInput: $('dr-trace-input'),
      traceBar: $('dr-trace-bar'),
      traceOpacity: $('dr-trace-opacity'),
      tracePct: $('dr-trace-pct'),
      traceToggle: $('dr-trace-toggle'),
      traceScale: $('dr-trace-scale'),
      traceScalePct: $('dr-trace-scale-pct'),
      traceLock: $('dr-trace-lock'),
      traceReset: $('dr-trace-reset'),
      traceHandle: $('dr-trace-handle'),
      traceBadge: $('dr-trace-badge'),
      traceClear: $('dr-trace-clear')
    };

    if (els.newBtn) els.newBtn.addEventListener('click', function () { openEditor(null); });
    if (els.emptyAdd) els.emptyAdd.addEventListener('click', function () { openEditor(null); });

    if (els.list) {
      els.list.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-open-dr]');
        if (!btn) return;
        var item = itemById(btn.getAttribute('data-open-dr'));
        if (item) openEditor(item);
      });
    }

    if (els.back) els.back.addEventListener('click', function () { closeEditor(); });
    if (els.save) els.save.addEventListener('click', function () { saveEditor(false); });
    if (els.download) els.download.addEventListener('click', downloadEditor);
    if (els.deleteBtn) els.deleteBtn.addEventListener('click', deleteEditorItem);

    /* 밑그림 — 불러오기·연하기·숨기기·크기·위치/고정·원래대로·지우기 */
    if (els.traceBtn && els.traceInput) {
      els.traceBtn.addEventListener('click', function () { els.traceInput.click(); });
      els.traceInput.addEventListener('change', function () {
        var f = els.traceInput.files && els.traceInput.files[0];
        els.traceInput.value = '';
        if (f) onTraceFile(f);
      });
    }
    if (els.traceOpacity) {
      els.traceOpacity.addEventListener('input', function () {
        dr.traceOpacity = Math.min(100, Math.max(0, Number(els.traceOpacity.value) || 0));
        renderTrace();
      });
    }
    if (els.traceToggle) {
      els.traceToggle.addEventListener('click', function () {
        if (!dr.traceUrl) return;
        dr.traceHidden = !dr.traceHidden;
        /* 숨긴 채로는 옮기거나 키울 수 없으니 숨길 때는 위치·크기 조절 모드도 끕니다. */
        if (dr.traceHidden) { dr.traceUnlocked = false; resetTracePointers(); }
        renderTrace();
      });
    }
    if (els.traceScale) {
      els.traceScale.addEventListener('input', function () {
        dr.traceScale = clampTraceScale((Number(els.traceScale.value) || 100) / 100);
        renderTrace();
      });
    }
    if (els.traceLock) {
      els.traceLock.addEventListener('click', function () {
        if (!dr.traceUrl) return;
        dr.traceUnlocked = !dr.traceUnlocked;
        /* 숨김 상태에서 위치/크기를 누르면 자동으로 다시 보이게 합니다. */
        if (dr.traceHidden) dr.traceHidden = false;
        resetTracePointers();
        renderTrace();
        if (dr.traceUnlocked) toast('밑그림을 끌어서 옮기고, 두 손가락(마우스 휠)으로 크기를 바꿔 보세요. 다 되면 🔒 고정을 누르세요.');
      });
    }
    if (els.traceReset) {
      els.traceReset.addEventListener('click', function () {
        if (!dr.traceUrl) return;
        dr.traceX = 0;
        dr.traceY = 0;
        dr.traceScale = 1;
        traceBaseFromPointers();
        renderTrace();
        toast('밑그림을 원래 자리·크기로 되돌렸어요.');
      });
    }
    if (els.traceHandle) {
      els.traceHandle.addEventListener('pointerdown', onTraceHandleDown);
      els.traceHandle.addEventListener('pointermove', onTraceHandleMove);
      els.traceHandle.addEventListener('pointerup', onTraceHandleUp);
      els.traceHandle.addEventListener('pointercancel', onTraceHandleUp);
      els.traceHandle.addEventListener('wheel', onTraceWheel, { passive: false });
      els.traceHandle.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
    if (els.traceClear) {
      els.traceClear.addEventListener('click', function () {
        if (!dr.traceUrl) return;
        clearTrace();
        toast('밑그림을 지웠어요. 그린 선은 그대로 있어요.');
      });
    }

    var c = canvas();
    if (c) {
      c.addEventListener('pointerdown', onPointerDown);
      c.addEventListener('pointermove', onPointerMove);
      c.addEventListener('pointerup', onPointerUp);
      c.addEventListener('pointercancel', onPointerUp);
      c.addEventListener('pointerleave', onPointerUp);
      c.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }

    /* 색 고르기 — 위 스펙트럼 띠, 아래 밝기·채도 띠 */
    if (els.spec) {
      els.spec.addEventListener('pointerdown', function (e) {
        if (typeof e.button === 'number' && e.button !== 0) return;
        e.preventDefault();
        try { els.spec.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
        colorDrag.kind = 'hue'; colorDrag.id = e.pointerId;
        setHueAt(e);
      });
      els.spec.addEventListener('pointermove', function (e) {
        if (colorDrag.kind !== 'hue' || colorDrag.id !== e.pointerId) return;
        e.preventDefault();
        setHueAt(e);
      });
      var endHue = function (e) {
        if (colorDrag.kind !== 'hue' || (e && colorDrag.id !== e.pointerId)) return;
        colorDrag.kind = ''; colorDrag.id = null;
        saveLastColor(dr.color);
      };
      els.spec.addEventListener('pointerup', endHue);
      els.spec.addEventListener('pointercancel', endHue);
      els.spec.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeHue(-5); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); nudgeHue(5); }
      });
    }
    if (els.tone) {
      els.tone.addEventListener('pointerdown', function (e) {
        if (typeof e.button === 'number' && e.button !== 0) return;
        e.preventDefault();
        try { els.tone.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
        colorDrag.kind = 'tone'; colorDrag.id = e.pointerId;
        toneTouched = true;
        setToneAt(e);
      });
      els.tone.addEventListener('pointermove', function (e) {
        if (colorDrag.kind !== 'tone' || colorDrag.id !== e.pointerId) return;
        e.preventDefault();
        setToneAt(e);
      });
      var endTone = function (e) {
        if (colorDrag.kind !== 'tone' || (e && colorDrag.id !== e.pointerId)) return;
        colorDrag.kind = ''; colorDrag.id = null;
        saveLastColor(dr.color);
      };
      els.tone.addEventListener('pointerup', endTone);
      els.tone.addEventListener('pointercancel', endTone);
      els.tone.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); toneTouched = true; nudgeTone(-2, 0); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); toneTouched = true; nudgeTone(2, 0); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); toneTouched = true; nudgeTone(0, 5); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); toneTouched = true; nudgeTone(0, -5); }
      });
    }
    if (els.widths) {
      els.widths.addEventListener('click', function (e) {
        var b = e.target.closest('[data-width]');
        if (!b) return;
        for (var i = 0; i < WIDTHS.length; i++) {
          if (WIDTHS[i].id === b.getAttribute('data-width')) {
            dr.widthId = WIDTHS[i].id;
            dr.width = WIDTHS[i].w;
            dr.alpha = WIDTHS[i].alpha || 1;
          }
        }
        dr.tool = 'pen';
        drawToolbar();
      });
    }
    if (els.eraser) {
      els.eraser.addEventListener('click', function () {
        dr.tool = dr.tool === 'eraser' ? 'pen' : 'eraser';
        drawToolbar();
      });
    }
    if (els.undo) els.undo.addEventListener('click', undo);
    if (els.redo) els.redo.addEventListener('click', redo);
    if (els.clear) {
      els.clear.addEventListener('click', function () {
        if (!hasInk()) { clearCanvas(); dr.changed = true; drawToolbar(); return; }
        pushUndo();
        clearCanvas();
        toast('그림을 모두 지웠어요. 되돌리기로 되살릴 수 있어요.');
      });
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !st.started || !st.token || st.dirty) return;
      mergeRemoteFile(false);
    });
    root.addEventListener('online', function () {
      if (!st.started || !st.token) return;
      mergeRemoteFile(false);
    });
  }

  /* ---------------- 시작 / 보이기 / 잠금 ---------------- */

  function start() {
    bindOnce();
    if (st.started) return Promise.resolve({ ok: true });
    st.started = true;
    readCfg();
    var store = root.ShelfStore;
    var load = store ? store.loadLocal(LS_NAME) : Promise.resolve(null);
    return load.then(function (data) {
      if (data) {
        st.items = normalizeList(data.items);
        st.deleted = Array.isArray(data.deleted) ? data.deleted.filter(Boolean) : [];
      }
      st.loaded = true;
      render();
      changed();
      return mergeRemoteFile(false).then(function () {
        startPolling();
        return { ok: true };
      });
    }, function () {
      st.loaded = true;
      render();
      return { ok: true };
    });
  }

  function show() {
    bindOnce();
    st.shown = true;
    if (!st.started) { start(); return; }
    render();
  }

  function hide() { st.shown = false; }

  function lock() {
    clearTimeout(st.localTimer); st.localTimer = null;
    clearTimeout(st.pushTimer); st.pushTimer = null;
    stopPolling();
    st.items = [];
    st.deleted = [];
    st.sha = null;
    st.started = false;
    st.loaded = false;
    st.dirty = false;
    st.stage = 'gallery';
    st.editingId = '';
    st.shown = false;
    dr.undo = []; dr.redo = []; dr.drawing = false;
    clearTrace();
    if (els.list) els.list.innerHTML = '';
    if (els.gallery) els.gallery.hidden = false;
    if (els.editor) els.editor.hidden = true;
    clearCanvas();
    dr.changed = false;
    if (els.title) els.title.value = '';
    if (els.viewDrawing) els.viewDrawing.setAttribute('data-stage', 'gallery');
  }

  root.ShelfDrawing = {
    init: function (h) { hooks = h || {}; bindOnce(); registerSync(); },
    start: start,
    show: show,
    hide: hide,
    lock: lock,
    summaryText: summaryText,
    sync: syncWithRemote,
    registerSync: registerSync,
    _state: function () {
      return {
        items: st.items.length,
        stage: st.stage,
        editingId: st.editingId,
        color: dr.color,
        tool: dr.tool,
        widthId: dr.widthId,
        undo: dr.undo.length,
        redo: dr.redo.length,
        titles: st.items.map(function (d) { return d.title + '|' + (d.image || '').slice(0, 16); }),
        trace: {
          on: !!dr.traceUrl, opacity: dr.traceOpacity, hidden: dr.traceHidden,
          x: dr.traceX, y: dr.traceY, scale: dr.traceScale, unlocked: dr.traceUnlocked
        }
      };
    },
    _canvasPoint: function (x, y) { return pointAt({ clientX: x, clientY: y }); }
  };

  registerSync();
})(typeof globalThis !== 'undefined' ? globalThis : this);
