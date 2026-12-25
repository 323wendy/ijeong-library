/* ============================================================
   이정이의 기록 — 📷 사진첩 (좋아하는 사진 저장 · 제목/메모 · 크게 보기)

   · 좋아하는 사진을 여러 장 한 번에 올릴 수 있어요(긴 변 1280px 이하, WebP/JPEG 0.8로
     브라우저에서 자동으로 줄여 담습니다).
   · 각 사진에 제목(선택)·날짜(기본 오늘)·한 줄 메모(선택)를 붙이고 고칠 수 있어요.
   · 사진을 누르면 크게 보기(라이트박스)로 넘겨 보며 메모 수정·이미지 저장·삭제가 됩니다.
   · 기록은 금고 열쇠로 암호화해 IndexedDB(ShelfStore)에 먼저 저장하고,
     GitHub 동기화가 연결되면 photos.enc.json으로 올립니다.
   ============================================================ */
(function (root) {
  'use strict';

  var C = root.Shelf;
  var FILE = 'photos.enc.json';
  var LS_NAME = 'photos';
  var PUSH_DELAY = 900;
  var POLL_MS = 45000;
  var MAX_EDGE = 1280;
  var QUALITY = 0.8;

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
    busy: false,
    pushTimer: null,
    pollTimer: null,
    localTimer: null,
    shown: false,
    viewerId: '',
    editTimer: null
  };

  /* ---------------- 도우미 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function nowISO() { return new Date().toISOString(); }
  function timeOf(item) { var t = Date.parse((item && (item.updatedAt || item.createdAt)) || ''); return isNaN(t) ? 0 : t; }

  function dayLabel(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return '';
    return Number(m[1]) + '.' + Number(m[2]) + '.' + Number(m[3]);
  }

  function toast(msg) {
    if (typeof hooks.toast === 'function') { try { hooks.toast(msg); return; } catch (e) { /* noop */ } }
  }

  function changed() {
    if (typeof hooks.onChange === 'function') { try { hooks.onChange(); } catch (e) { /* noop */ } }
  }

  function readCfg() {
    try {
      var d = JSON.parse(root.localStorage.getItem('reading-app:sync') || 'null') || {};
      st.token = typeof d.token === 'string' ? d.token : '';
      st.repo = typeof d.repo === 'string' && d.repo ? d.repo : '';
    } catch (e) { st.token = ''; }
  }

  function vault() { return root.ShelfVault; }

  /* ---------------- 자료 모양 ---------------- */

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var img = typeof raw.image === 'string' && /^data:image\//.test(raw.image) ? raw.image : '';
    if (!img) return null;
    var created = String(raw.createdAt || '') || nowISO();
    var date = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || '')) ? String(raw.date) : created.slice(0, 10);
    return {
      id: String(raw.id || C.newId()),
      title: String(raw.title || ''),
      memo: String(raw.memo || ''),
      date: date,
      image: img,
      width: Number(raw.width) || 0,
      height: Number(raw.height) || 0,
      createdAt: created,
      updatedAt: String(raw.updatedAt || created)
    };
  }

  function normalizeList(list) {
    var out = [];
    var seen = {};
    (list || []).forEach(function (raw) {
      var p = normalizeItem(raw);
      if (!p) return;
      if (seen[p.id]) p.id = C.newId();
      seen[p.id] = true;
      out.push(p);
    });
    return out;
  }

  function itemById(id) {
    for (var i = 0; i < st.items.length; i++) if (st.items[i].id === id) return st.items[i];
    return null;
  }

  function sortedItems() {
    return st.items.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return timeOf(b) - timeOf(a);
    });
  }

  function summaryText() {
    if (!st.loaded && !st.items.length) return '불러오는 중…';
    return '사진 ' + st.items.length + '장';
  }

  function payload() {
    return {
      app: '이정이의 기록',
      kind: 'photos',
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
    function put(p) {
      if (!p || !p.id || seenDel[p.id]) return;
      if (!map[p.id]) order.push(p.id);
      map[p.id] = p;
    }
    (remoteItems || []).forEach(function (raw) { put(normalizeItem(raw)); });
    (localItems || []).forEach(function (raw) {
      var p = normalizeItem(raw);
      if (!p || seenDel[p.id]) return;
      var known = map[p.id];
      if (!known) { put(p); return; }
      if (timeOf(p) > timeOf(known)) map[p.id] = p;
    });
    return { items: order.map(function (id) { return map[id]; }), deleted: deleted };
  }

  function dataSignature(items, deleted) {
    return JSON.stringify({
      i: (items || []).slice().sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : 1; })
        .map(function (p) { return [p.id, p.title, p.memo, p.date, p.updatedAt, (p.image || '').length, (p.image || '').slice(-24)]; }),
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
    return v.writeEnc(FILE, payload(), st.sha, '이정이의 기록 · 사진첩 저장').then(function (r) {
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
    s.registerExtra('photos', {
      label: '사진',
      unit: '장',
      count: function () { return st.started ? st.items.length : null; },
      sync: function () { return syncWithRemote(); },
      push: push
    });
  }

  function startPolling() {
    readCfg();
    if (st.pollTimer || !st.token) return;
    st.pollTimer = setInterval(function () {
      if (document.hidden || st.dirty || st.viewerId) return;
      mergeRemoteFile(false);
    }, POLL_MS);
  }

  function stopPolling() { if (st.pollTimer) clearInterval(st.pollTimer); st.pollTimer = null; }

  /* ---------------- 사진 줄이기 (긴 변 1280px 이하 · 0.8 압축) ---------------- */

  function resizePhoto(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type || '')) { reject(new Error('사진 파일이 아니에요.')); return; }
      var url = root.URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var iw = img.naturalWidth || img.width;
          var ih = img.naturalHeight || img.height;
          if (!iw || !ih) { root.URL.revokeObjectURL(url); reject(new Error('사진 크기를 읽지 못했어요.')); return; }
          var s = Math.min(1, MAX_EDGE / Math.max(iw, ih));
          var w = Math.max(1, Math.round(iw * s));
          var h = Math.max(1, Math.round(ih * s));
          var c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          var g = c.getContext('2d');
          g.fillStyle = '#ffffff';
          g.fillRect(0, 0, w, h);
          g.drawImage(img, 0, 0, w, h);
          var data = '';
          try { data = c.toDataURL('image/webp', QUALITY); } catch (e) { data = ''; }
          if (!data || data.indexOf('data:image/webp') !== 0) {
            try { data = c.toDataURL('image/jpeg', QUALITY); } catch (e2) { data = ''; }
          }
          root.URL.revokeObjectURL(url);
          if (!data) { reject(new Error('사진을 바꾸지 못했어요.')); return; }
          resolve({ data: data, width: w, height: h });
        } catch (err) {
          root.URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        root.URL.revokeObjectURL(url);
        reject(new Error('사진을 열지 못했어요.'));
      };
      img.src = url;
    });
  }

  function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return Promise.resolve();
    st.busy = true;
    if (els.busy) els.busy.hidden = false;
    var added = 0;
    var failed = 0;
    var chain = Promise.resolve();
    files.forEach(function (file) {
      chain = chain.then(function () {
        return resizePhoto(file).then(function (res) {
          var now = nowISO();
          st.items.push({
            id: C.newId(),
            title: '',
            memo: '',
            date: todayKey(),
            image: res.data,
            width: res.width,
            height: res.height,
            createdAt: now,
            updatedAt: now
          });
          added++;
          render();
          changed();
        }, function () { failed++; });
      });
    });
    return chain.then(function () {
      st.busy = false;
      if (els.busy) els.busy.hidden = true;
      if (added) {
        saveLocalSoon();
        schedulePush();
        toast('사진 ' + added + '장을 담았어요.' + (failed ? ' (' + failed + '장은 열지 못했어요)' : ''));
      } else {
        toast('사진을 담지 못했어요. 다른 사진으로 다시 해 주세요.');
      }
      render();
      changed();
    });
  }

  /* ---------------- 화면: 갤러리 ---------------- */

  function cardHTML(p) {
    return '<article class="ph-card">'
      + '<button type="button" class="ph-thumb" data-open-ph="' + esc(p.id) + '" aria-label="' + esc(p.title || '사진') + ' 크게 보기">'
      + '<img src="' + esc(p.image) + '" alt="' + esc(p.title || '사진') + '" loading="lazy" decoding="async">'
      + '</button>'
      + '<h3 class="ph-card-title">' + esc(p.title || '제목 없음') + '</h3>'
      + '<p class="ph-card-meta">' + esc(dayLabel(p.date)) + '</p>'
      + '</article>';
  }

  function render() {
    if (!els.grid) return;
    var list = sortedItems();
    els.grid.innerHTML = list.map(cardHTML).join('');
    if (els.empty) els.empty.hidden = list.length > 0;
    if (els.sub) {
      els.sub.textContent = list.length
        ? '좋아하는 사진 ' + list.length + '장이 모여 있어요.'
        : '좋아하는 사진을 모아 두는 곳이에요.';
    }
  }

  /* ---------------- 화면: 크게 보기(라이트박스) ---------------- */

  function fillViewer() {
    var p = itemById(st.viewerId);
    if (!p) { closeViewer(); return; }
    var list = sortedItems();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === p.id) idx = i;
    if (els.viewerImg) { els.viewerImg.src = p.image; els.viewerImg.alt = p.title || '사진'; }
    if (els.viewerTitle) els.viewerTitle.textContent = p.title || '사진 보기';
    if (els.viewerNo) els.viewerNo.textContent = (idx + 1) + ' / ' + list.length;
    if (els.eTitle) els.eTitle.value = p.title || '';
    if (els.eDate) els.eDate.value = p.date || todayKey();
    if (els.eMemo) els.eMemo.value = p.memo || '';
    if (els.prev) els.prev.disabled = list.length <= 1;
    if (els.next) els.next.disabled = list.length <= 1;
  }

  function openViewer(id) {
    st.viewerId = id;
    fillViewer();
    if (els.viewer) els.viewer.hidden = false;
    document.body.classList.add('modal-open');
    root.scrollTo(0, 0);
  }

  function closeViewer() {
    st.viewerId = '';
    if (els.viewer) els.viewer.hidden = true;
    if (!document.querySelector('.modal:not([hidden])')) document.body.classList.remove('modal-open');
  }

  function viewerStep(delta) {
    var list = sortedItems();
    if (!list.length) return;
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === st.viewerId) idx = i;
    if (idx < 0) idx = 0;
    var next = (idx + delta + list.length) % list.length;
    st.viewerId = list[next].id;
    fillViewer();
  }

  function saveViewerEdits(silent) {
    var p = itemById(st.viewerId);
    if (!p) return;
    var title = els.eTitle ? els.eTitle.value.trim() : p.title;
    var memo = els.eMemo ? els.eMemo.value.trim() : p.memo;
    var date = els.eDate && /^\d{4}-\d{2}-\d{2}$/.test(els.eDate.value) ? els.eDate.value : p.date;
    if (p.title === title && p.memo === memo && p.date === date) {
      if (!silent) toast('바뀐 내용이 없어요.');
      return;
    }
    p.title = title;
    p.memo = memo;
    p.date = date;
    p.updatedAt = nowISO();
    saveLocalSoon();
    schedulePush();
    render();
    fillViewer();
    if (els.viewerTitle) els.viewerTitle.textContent = p.title || '사진 보기';
    changed();
    if (!silent) toast('사진 정보를 저장했어요.');
  }

  function deleteViewerItem() {
    var p = itemById(st.viewerId);
    if (!p) return;
    root.ShelfUI.confirm({
      title: '사진을 지울까요?',
      message: '「' + (p.title || '제목 없는 사진') + '」 사진을 사진첩에서 지워요. 되돌릴 수 없어요.',
      okText: '지우기'
    }).then(function (ok) {
      if (!ok) return;
      st.items = st.items.filter(function (x) { return x.id !== p.id; });
      if (st.deleted.indexOf(p.id) < 0) st.deleted.push(p.id);
      saveLocalSoon();
      schedulePush();
      closeViewer();
      render();
      changed();
      toast('사진을 지웠어요.');
    });
  }

  function downloadViewerImage() {
    var p = itemById(st.viewerId);
    if (!p) return;
    var ext = p.image.indexOf('data:image/webp') === 0 ? 'webp' : 'jpg';
    var a = document.createElement('a');
    a.href = p.image;
    a.download = (p.title || '사진').replace(/[\\/:*?"<>|]/g, '_') + '.' + ext;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { try { a.remove(); } catch (e) { /* noop */ } }, 200);
    toast('사진을 이미지 파일로 내려받았어요.');
  }

  /* ---------------- 이벤트 묶기 ---------------- */

  var bound = false;

  function bindOnce() {
    if (bound) return;
    bound = true;
    els = {
      viewPhotos: $('view-photos'),
      grid: $('ph-grid'),
      empty: $('ph-empty'),
      sub: $('ph-sub'),
      add: $('ph-add'),
      emptyAdd: $('ph-empty-add'),
      input: $('ph-input'),
      busy: $('ph-busy'),
      viewer: $('ph-viewer-modal'),
      viewerImg: $('ph-viewer-img'),
      viewerTitle: $('ph-viewer-title'),
      viewerNo: $('ph-viewer-no'),
      viewerClose: $('ph-viewer-close'),
      eTitle: $('ph-e-title'),
      eDate: $('ph-e-date'),
      eMemo: $('ph-e-memo'),
      prev: $('ph-prev'),
      next: $('ph-next'),
      deleteBtn: $('ph-delete'),
      download: $('ph-download'),
      editSave: $('ph-edit-save')
    };

    if (els.add) els.add.addEventListener('click', function () { if (els.input) els.input.click(); });
    if (els.emptyAdd) els.emptyAdd.addEventListener('click', function () { if (els.input) els.input.click(); });
    if (els.input) {
      els.input.addEventListener('change', function () {
        var files = els.input.files;
        addFiles(files).then(function () { try { els.input.value = ''; } catch (e) { /* noop */ } }, function () { try { els.input.value = ''; } catch (e) { /* noop */ } });
      });
    }

    if (els.grid) {
      els.grid.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-open-ph]');
        if (!btn) return;
        openViewer(btn.getAttribute('data-open-ph'));
      });
    }

    if (els.viewerClose) els.viewerClose.addEventListener('click', closeViewer);
    if (els.viewer) els.viewer.addEventListener('click', function (e) { if (e.target === els.viewer) closeViewer(); });
    if (els.prev) els.prev.addEventListener('click', function () { viewerStep(-1); });
    if (els.next) els.next.addEventListener('click', function () { viewerStep(1); });
    if (els.editSave) els.editSave.addEventListener('click', function () { saveViewerEdits(false); });
    if (els.deleteBtn) els.deleteBtn.addEventListener('click', deleteViewerItem);
    if (els.download) els.download.addEventListener('click', downloadViewerImage);

    /* 메모·제목은 입력을 멈추면 잠깐 뒤에 저절로 저장 */
    [els.eTitle, els.eMemo, els.eDate].forEach(function (node) {
      if (!node) return;
      var ev = node.type === 'date' ? 'change' : 'input';
      node.addEventListener(ev, function () {
        clearTimeout(st.editTimer);
        st.editTimer = setTimeout(function () { st.editTimer = null; saveViewerEdits(true); }, 900);
      });
    });

    document.addEventListener('keydown', function (e) {
      if (els.viewer && !els.viewer.hidden) {
        var tag = (e.target && e.target.tagName) || '';
        if (e.key === 'Escape') { closeViewer(); return; }
        if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
        if (e.key === 'ArrowLeft') { e.preventDefault(); viewerStep(-1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); viewerStep(1); }
      }
    });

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
    clearTimeout(st.editTimer); st.editTimer = null;
    stopPolling();
    st.items = [];
    st.deleted = [];
    st.sha = null;
    st.started = false;
    st.loaded = false;
    st.dirty = false;
    st.busy = false;
    st.viewerId = '';
    st.shown = false;
    if (els.viewer) els.viewer.hidden = true;
    if (els.grid) els.grid.innerHTML = '';
    if (els.busy) els.busy.hidden = true;
  }

  root.ShelfPhotos = {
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
        viewerId: st.viewerId,
        busy: st.busy,
        titles: st.items.map(function (p) { return (p.title || '') + '|' + (p.memo || '') + '|' + p.date + '|' + p.width + 'x' + p.height; })
      };
    }
  };

  registerSync();
})(typeof globalThis !== 'undefined' ? globalThis : this);
