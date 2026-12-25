/* ============================================================
   이정이의 기록 — 저장소 도우미

   · 그림·사진처럼 덩치가 큰 기록(수십~수백 KB)은 브라우저의
     localStorage(약 5MB 한도) 대신 IndexedDB에 담습니다.
   · 담을 때는 늘 금고 열쇠(ShelfVault.encrypt)로 암호문으로 바꿔
     'enc:<이름>' 자리에 넣습니다. 금고를 풀기 전에는 열 수 없어요.
   · IndexedDB를 못 쓰는 환경이면 같은 암호문을 localStorage에 대신 둡니다.
   · 새 탭(글쓰기·그림·사진첩)이 같이 쓰는 확인 대화상자도 여기 있습니다.
   ============================================================ */
(function (root) {
  'use strict';

  var DB_NAME = 'ijeong-library';
  var DB_VER = 1;
  var STORE = 'kv';
  var dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!root.indexedDB) { reject(new Error('no-indexeddb')); return; }
      var req;
      try { req = root.indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        try { if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE); } catch (e) { /* noop */ }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('idb-open-failed')); };
      req.onblocked = function () { reject(new Error('idb-blocked')); };
    });
    dbPromise.catch(function () { dbPromise = null; });
    return dbPromise;
  }

  function tx(mode, fn) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(STORE, mode); } catch (e) { reject(e); return; }
        var req = fn(t.objectStore(STORE));
        t.oncomplete = function () { resolve(req ? req.result : undefined); };
        t.onerror = function () { reject(t.error || new Error('idb-tx-failed')); };
        t.onabort = function () { reject(t.error || new Error('idb-tx-aborted')); };
      });
    });
  }

  function idbGet(key) {
    return tx('readonly', function (s) { return s.get(key); }).then(function (v) { return v === undefined ? null : v; });
  }

  function idbSet(key, value) {
    return tx('readwrite', function (s) { s.put(value, key); return null; });
  }

  function idbDel(key) {
    return tx('readwrite', function (s) { s.delete(key); return null; });
  }

  function encKey(name) { return 'enc:' + name; }

  /* 금고 열쇠로 암호문을 만들어 IndexedDB에 저장합니다.
     IndexedDB를 못 쓰면 같은 암호문(envelope)을 localStorage에 둡니다. */
  function saveLocal(name, value) {
    var v = root.ShelfVault;
    if (!v || !v.isUnlocked()) return Promise.resolve(false);
    return v.encrypt(value).then(function (envelope) {
      return idbSet(encKey(name), envelope).then(function () {
        return true;
      }, function () {
        try {
          root.localStorage.setItem('ijeong:enc:' + name, JSON.stringify(envelope));
          return true;
        } catch (e) { return false; }
      });
    }, function () { return false; });
  }

  function loadLocal(name) {
    var v = root.ShelfVault;
    if (!v || !v.isUnlocked()) return Promise.resolve(null);
    return idbGet(encKey(name)).then(function (envelope) {
      if (!envelope) {
        try {
          var raw = root.localStorage.getItem('ijeong:enc:' + name);
          envelope = raw ? JSON.parse(raw) : null;
        } catch (e) { envelope = null; }
      }
      if (!envelope) return null;
      return v.decrypt(envelope).then(function (value) { return value; }, function () { return null; });
    }, function () { return null; });
  }

  function removeLocal(name) {
    return idbDel(encKey(name)).then(function () { return true; }, function () { return false; });
  }

  /* ---------------- 공용 확인 대화상자 ---------------- */

  var confirmResolve = null;

  function $(id) { return document.getElementById(id); }

  function confirmDialog(opts) {
    opts = opts || {};
    var modal = $('ij-confirm-modal');
    if (!modal) return Promise.resolve(root.confirm ? root.confirm(opts.message || '') : true);
    var title = $('ij-confirm-title');
    var msg = $('ij-confirm-message');
    var ok = $('ij-confirm-ok');
    var cancel = $('ij-confirm-cancel');
    if (title) title.textContent = opts.title || '확인';
    if (msg) msg.textContent = opts.message || '';
    if (ok) {
      ok.textContent = opts.okText || '확인';
      ok.className = opts.danger === false ? 'btn-primary' : 'btn-danger';
    }
    if (cancel) cancel.textContent = opts.cancelText || '취소';
    modal.hidden = false;
    document.body.classList.add('modal-open');
    return new Promise(function (resolve) {
      confirmResolve = function (value) {
        confirmResolve = null;
        modal.hidden = true;
        if (!document.querySelector('.modal:not([hidden])')) document.body.classList.remove('modal-open');
        resolve(value);
      };
    });
  }

  function initConfirm() {
    var modal = $('ij-confirm-modal');
    if (!modal) return;
    var ok = $('ij-confirm-ok');
    var cancel = $('ij-confirm-cancel');
    if (ok) ok.addEventListener('click', function () { if (confirmResolve) confirmResolve(true); });
    if (cancel) cancel.addEventListener('click', function () { if (confirmResolve) confirmResolve(false); });
    modal.addEventListener('click', function (e) { if (e.target === modal && confirmResolve) confirmResolve(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && confirmResolve && !modal.hidden) confirmResolve(false);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initConfirm);
  else initConfirm();

  root.ShelfStore = {
    get: idbGet,
    set: idbSet,
    del: idbDel,
    saveLocal: saveLocal,
    loadLocal: loadLocal,
    removeLocal: removeLocal
  };

  root.ShelfUI = {
    confirm: confirmDialog
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
