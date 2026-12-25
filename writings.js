/* ============================================================
   이정이의 기록 — ✍️ 글쓰기 (책장 · 챕터 쓰기 · 책처럼 읽기)

   · 이정이가 만든 책이 파스텔 표지 카드로 책장에 전시됩니다.
   · 책을 열면 챕터 목록(위/아래 버튼·끌어서 순서 바꾸기)이 있고,
     챕터를 눌러 제목·본문을 쓰고(글자 수 표시·자동 저장),
     「책처럼 보기」로 책 페이지처럼 넘겨 읽을 수 있어요.
   · 기록은 금고 열쇠로 암호화해 IndexedDB(ShelfStore)에 먼저 저장하고,
     GitHub 동기화가 연결되면 writings.enc.json으로 올립니다.
   ============================================================ */
(function (root) {
  'use strict';

  var C = root.Shelf;
  var FILE = 'writings.enc.json';
  var LS_NAME = 'writings';
  var PUSH_DELAY = 900;
  var POLL_MS = 45000;
  var AUTOSAVE_MS = 900;

  /* 표지 파스텔 10색 — 이름·바탕색·글자색 */
  var COVER_COLORS = [
    { id: 'rose', name: '분홍', bg: '#f9c9d4', ink: '#7e4453', soft: '#fde7ec' },
    { id: 'peach', name: '복숭아', bg: '#fbd6bb', ink: '#8a5636', soft: '#fdede0' },
    { id: 'butter', name: '노랑', bg: '#f8e7a8', ink: '#7d6620', soft: '#fcf3d4' },
    { id: 'sage', name: '연두', bg: '#cfe6c4', ink: '#47693c', soft: '#e9f4e2' },
    { id: 'mint', name: '민트', bg: '#bfe8de', ink: '#2f6a5d', soft: '#e1f5f0' },
    { id: 'sky', name: '하늘', bg: '#c6e2fa', ink: '#35608a', soft: '#e5f2fd' },
    { id: 'lavender', name: '라벤더', bg: '#dcd2f6', ink: '#5a4b8a', soft: '#efeafc' },
    { id: 'lilac', name: '보라', bg: '#efd0ef', ink: '#77457a', soft: '#f9e8f9' },
    { id: 'cream', name: '크림', bg: '#f4e8d4', ink: '#7a6244', soft: '#faf3e7' },
    { id: 'cloud', name: '구름', bg: '#dfe4ea', ink: '#4d5866', soft: '#eef1f5' }
  ];

  var COVER_EMOJIS = ['📖', '🐱', '🐶', '🐻', '🐰', '🦊', '🦄', '🐥', '🌈', '⭐', '🌸', '🍀', '🦋', '🍓', '🎈', '🌙', '🍒', '🫧', '🎨', '✨'];

  var hooks = {};
  var els = {};
  var st = {
    books: [],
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
    editTimer: null,
    shown: false,
    stage: 'shelf',        /* shelf | book | editor | reader */
    bookId: '',
    chapterId: '',
    readerPage: 0,
    dragId: '',
    modal: { open: false, mode: 'new', bookId: '', color: COVER_COLORS[0].id, emoji: COVER_EMOJIS[0] },
    chapterModal: { mode: 'add', chapterId: '' }
  };

  /* ---------------- 도우미 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function nowISO() { return new Date().toISOString(); }

  function timeOf(item) {
    var t = Date.parse((item && (item.updatedAt || item.createdAt)) || '');
    return isNaN(t) ? 0 : t;
  }

  function hm(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '';
    var h = d.getHours();
    var m = ('0' + d.getMinutes()).slice(-2);
    var ap = h < 12 ? '오전' : '오후';
    var hh = h % 12; if (!hh) hh = 12;
    return ap + ' ' + hh + ':' + m;
  }

  function dayLabel(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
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

  function colorDef(id) {
    for (var i = 0; i < COVER_COLORS.length; i++) if (COVER_COLORS[i].id === id) return COVER_COLORS[i];
    return COVER_COLORS[0];
  }

  function validColor(id) { return colorDef(id).id; }

  function validEmoji(e) {
    e = String(e || '').trim();
    return e || COVER_EMOJIS[0];
  }

  function normalizeChapter(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var created = String(raw.createdAt || '') || nowISO();
    return {
      id: String(raw.id || C.newId()),
      title: String(raw.title || ''),
      body: String(raw.body || ''),
      createdAt: created,
      updatedAt: String(raw.updatedAt || created)
    };
  }

  function normalizeBook(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var title = String(raw.title || '').trim();
    if (!title) return null;
    var chapters = (Array.isArray(raw.chapters) ? raw.chapters : []).map(normalizeChapter).filter(Boolean);
    var created = String(raw.createdAt || '') || nowISO();
    return {
      id: String(raw.id || C.newId()),
      title: title,
      intro: String(raw.intro || ''),
      color: validColor(raw.color),
      emoji: validEmoji(raw.emoji),
      chapters: chapters,
      createdAt: created,
      updatedAt: String(raw.updatedAt || created)
    };
  }

  function normalizeList(list) {
    var out = [];
    var seen = {};
    (list || []).forEach(function (raw) {
      var b = normalizeBook(raw);
      if (!b) return;
      if (seen[b.id]) b.id = C.newId();
      seen[b.id] = true;
      out.push(b);
    });
    return out;
  }

  function bookById(id) {
    for (var i = 0; i < st.books.length; i++) if (st.books[i].id === id) return st.books[i];
    return null;
  }

  function currentBook() { return bookById(st.bookId); }

  function chapterById(book, id) {
    if (!book) return null;
    for (var i = 0; i < book.chapters.length; i++) if (book.chapters[i].id === id) return book.chapters[i];
    return null;
  }

  function chapterIndexOf(book, id) {
    if (!book) return -1;
    for (var i = 0; i < book.chapters.length; i++) if (book.chapters[i].id === id) return i;
    return -1;
  }

  function sortedBooks() {
    return st.books.slice().sort(function (a, b) {
      var d = timeOf(b) - timeOf(a);
      return d !== 0 ? d : String(b.createdAt).localeCompare(String(a.createdAt));
    });
  }

  function totalChapters() {
    var n = 0;
    st.books.forEach(function (b) { n += (b.chapters || []).length; });
    return n;
  }

  function summaryText() {
    if (!st.loaded && !st.books.length) return '불러오는 중…';
    return '책 ' + st.books.length + '권 · 챕터 ' + totalChapters() + '개';
  }

  function payload() {
    return {
      app: '이정이의 기록',
      kind: 'writings',
      version: 1,
      updatedAt: nowISO(),
      count: st.books.length,
      deleted: st.deleted.slice(),
      books: st.books
    };
  }

  function mergeRemote(localBooks, localDeleted, remoteBooks, remoteDeleted) {
    var deleted = [];
    var seenDel = {};
    (localDeleted || []).concat(remoteDeleted || []).forEach(function (id) {
      if (!id || seenDel[id]) return;
      seenDel[id] = true;
      deleted.push(id);
    });
    var map = {};
    var order = [];
    function put(b) {
      if (!b || !b.id || seenDel[b.id]) return;
      if (!map[b.id]) order.push(b.id);
      map[b.id] = b;
    }
    (remoteBooks || []).forEach(function (raw) { put(normalizeBook(raw)); });
    (localBooks || []).forEach(function (raw) {
      var b = normalizeBook(raw);
      if (!b || seenDel[b.id]) return;
      var known = map[b.id];
      if (!known) { put(b); return; }
      if (timeOf(b) > timeOf(known)) map[b.id] = b;
    });
    return { books: order.map(function (id) { return map[id]; }), deleted: deleted };
  }

  function dataSignature(books, deleted) {
    return JSON.stringify({
      b: (books || []).slice().sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : 1; }),
      d: (deleted || []).slice().sort()
    });
  }

  /* ---------------- 저장 ---------------- */

  function setSaved(text) {
    if (els.chSaved) els.chSaved.textContent = text || '';
  }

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
    st.pushTimer = setTimeout(function () {
      st.pushTimer = null;
      push();
    }, typeof delay === 'number' ? delay : PUSH_DELAY);
  }

  function push() {
    var v = vault();
    readCfg();
    if (!v || !v.isUnlocked()) return Promise.resolve({ ok: false });
    if (!st.token) { st.dirty = true; return Promise.resolve({ ok: false, local: true }); }
    return v.writeEnc(FILE, payload(), st.sha, '이정이의 기록 · 글쓰기 저장').then(function (r) {
      st.sha = r.sha || st.sha;
      st.dirty = false;
      return { ok: true, pushed: true };
    }, function (err) {
      st.dirty = true;
      return { ok: false, error: err };
    });
  }

  function applyData(data) {
    var books = normalizeList(data && data.books);
    var deleted = Array.isArray(data && data.deleted) ? data.deleted.filter(Boolean) : [];
    st.books = books;
    st.deleted = deleted;
  }

  /* 원격 파일을 받아 이 기기 기록과 합칩니다. allowPush가 참이면 다른 점을 올립니다. */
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
        if (!allowPush || !st.token || !st.books.length) return { ok: true, empty: true };
        return push().then(function (p) { return { ok: !!(p && p.ok), pushed: !!(p && p.ok) }; });
      }
      if (r.sha) st.sha = r.sha;
      var remote = (r.data && r.data.books) || [];
      var remoteDeleted = (r.data && r.data.deleted) || [];
      var merged = mergeRemote(st.books, st.deleted, remote, remoteDeleted);
      var beforeSig = dataSignature(st.books, st.deleted);
      st.books = merged.books;
      st.deleted = merged.deleted;
      var afterSig = dataSignature(st.books, st.deleted);
      if (beforeSig !== afterSig) { saveLocalSoon(); render(); changed(); }
      if (allowPush && st.token) {
        var remoteSig = dataSignature(normalizeList(remote), remoteDeleted);
        if (remoteSig !== afterSig) {
          return push().then(function (p) {
            return { ok: !!(p && p.ok), pushed: !!(p && p.ok) };
          });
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
    s.registerExtra('writings', {
      label: '글쓰기',
      unit: '권',
      count: function () { return st.started ? st.books.length : null; },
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

  function stopPolling() {
    if (st.pollTimer) clearInterval(st.pollTimer);
    st.pollTimer = null;
  }

  /* ---------------- 화면: 책장 ---------------- */

  function coverStyle(book) {
    var c = colorDef(book.color);
    return '--cv:' + c.bg + ';--cvi:' + c.ink + ';--cvs:' + c.soft + ';';
  }

  function bookCardHTML(b) {
    var last = b.chapters.length ? b.chapters[b.chapters.length - 1].updatedAt : b.updatedAt;
    return '<article class="wr-card">'
      + '<button type="button" class="wr-cover" data-open-book="' + esc(b.id) + '" style="' + coverStyle(b) + '" aria-label="' + esc(b.title) + ' 책 열기">'
      + '<span class="wr-cover-spine" aria-hidden="true"></span>'
      + '<span class="wr-cover-emoji" aria-hidden="true">' + esc(b.emoji) + '</span>'
      + '<span class="wr-cover-title">' + esc(b.title) + '</span>'
      + '<span class="wr-cover-rule" aria-hidden="true"></span>'
      + '<span class="wr-cover-by">이정이 글</span>'
      + '</button>'
      + '<h3 class="wr-card-title">' + esc(b.title) + '</h3>'
      + '<p class="wr-card-meta">' + b.chapters.length + '챕터 · ' + esc(dayLabel(last)) + '</p>'
      + '</article>';
  }

  function renderShelf() {
    if (!els.books) return;
    var list = sortedBooks();
    els.books.innerHTML = list.map(bookCardHTML).join('');
    if (els.shelfEmpty) els.shelfEmpty.hidden = list.length > 0;
    if (els.shelfSub) {
      els.shelfSub.textContent = list.length
        ? '책 ' + list.length + '권 · 챕터 ' + totalChapters() + '개가 책장에 전시되어 있어요.'
        : '이정이가 만든 책이 여기에 전시돼요.';
    }
  }

  /* ---------------- 화면: 책 열기 ---------------- */

  function renderBook() {
    var b = currentBook();
    if (!b) { setStage('shelf'); return; }
    if (els.bookCover) {
      els.bookCover.style.cssText = coverStyle(b);
      els.bookCover.innerHTML = '<span class="wr-mini-emoji" aria-hidden="true">' + esc(b.emoji) + '</span>';
    }
    if (els.bookTitle) els.bookTitle.textContent = b.title;
    if (els.bookIntro) { els.bookIntro.textContent = b.intro || ''; els.bookIntro.hidden = !b.intro; }
    var totalChars = 0;
    b.chapters.forEach(function (c) { totalChars += String(c.body || '').length; });
    if (els.bookMeta) els.bookMeta.textContent = '챕터 ' + b.chapters.length + '개 · ' + totalChars + '자 · 최근 ' + dayLabel(b.updatedAt) + ' ' + hm(b.updatedAt);
    if (els.chapterCount) els.chapterCount.textContent = b.chapters.length + '개';

    if (els.chapters) {
      els.chapters.innerHTML = b.chapters.map(function (c, i) {
        var preview = String(c.body || '').replace(/\s+/g, ' ').trim();
        if (preview.length > 46) preview = preview.slice(0, 46) + '…';
        return '<li class="wr-chapter" draggable="true" data-ch-id="' + esc(c.id) + '">'
          + '<span class="wr-ch-handle" aria-hidden="true" title="끌어서 순서 바꾸기">☰</span>'
          + '<button type="button" class="wr-ch-open" data-ch-open="' + esc(c.id) + '">'
          + '<span class="wr-ch-no">' + (i + 1) + '</span>'
          + '<span class="wr-ch-texts">'
          + '<span class="wr-ch-name">' + esc(c.title || ('챕터 ' + (i + 1))) + '</span>'
          + '<span class="wr-ch-preview">' + esc(preview || '아직 쓴 내용이 없어요') + '</span>'
          + '</span>'
          + '</button>'
          + '<span class="wr-ch-btns">'
          + '<button type="button" class="wr-ch-btn" data-ch-up="' + esc(c.id) + '" aria-label="위로 옮기기"' + (i === 0 ? ' disabled' : '') + '>▲</button>'
          + '<button type="button" class="wr-ch-btn" data-ch-down="' + esc(c.id) + '" aria-label="아래로 옮기기"' + (i === b.chapters.length - 1 ? ' disabled' : '') + '>▼</button>'
          + '<button type="button" class="wr-ch-btn" data-ch-rename="' + esc(c.id) + '" aria-label="챕터 제목 고치기">✏️</button>'
          + '<button type="button" class="wr-ch-btn del" data-ch-del="' + esc(c.id) + '" aria-label="챕터 지우기">🗑</button>'
          + '</span>'
          + '</li>';
      }).join('');
    }
    if (els.emptyChapters) els.emptyChapters.hidden = b.chapters.length > 0;
  }

  /* ---------------- 화면: 챕터 쓰기 ---------------- */

  function updateCount() {
    if (!els.chBody || !els.chCount) return;
    els.chCount.textContent = els.chBody.value.length + '자';
  }

  function openChapterEditor(chapterId) {
    var b = currentBook();
    var c = chapterById(b, chapterId);
    if (!c) return;
    st.chapterId = chapterId;
    setStage('editor');
  }

  function fillEditor() {
    var b = currentBook();
    var c = chapterById(b, st.chapterId);
    if (!c) { setStage('book'); return; }
    if (els.chTitle) els.chTitle.value = c.title || '';
    if (els.chBody) els.chBody.value = c.body || '';
    updateCount();
    setSaved(c.body ? '저장됨 · ' + hm(c.updatedAt) : '');
  }

  function saveChapter(silent) {
    var b = currentBook();
    var c = chapterById(b, st.chapterId);
    if (!b || !c) return;
    var title = els.chTitle ? els.chTitle.value.trim() : c.title;
    var body = els.chBody ? els.chBody.value : c.body;
    if (c.title === title && c.body === body) {
      if (!silent) setSaved('저장됨 · ' + hm(c.updatedAt));
      return;
    }
    c.title = title;
    c.body = body;
    c.updatedAt = nowISO();
    b.updatedAt = nowISO();
    saveLocalSoon();
    schedulePush();
    if (els.chCount) els.chCount.textContent = body.length + '자';
    setSaved('저장했어요 · ' + hm(c.updatedAt));
    changed();
    if (!silent) toast('챕터를 저장했어요.');
  }

  function scheduleAutosave() {
    clearTimeout(st.editTimer);
    setSaved('쓰는 중…');
    st.editTimer = setTimeout(function () {
      st.editTimer = null;
      saveChapter(true);
      setSaved('자동 저장됨 · ' + hm(nowISO()));
    }, AUTOSAVE_MS);
  }

  /* ---------------- 화면: 책처럼 보기 ---------------- */

  function readerPages(book) {
    var pages = [{ type: 'cover' }];
    book.chapters.forEach(function (c, i) { pages.push({ type: 'chapter', index: i }); });
    return pages;
  }

  function paragraphsHTML(text) {
    var body = String(text || '').replace(/\r/g, '');
    if (!body.trim()) return '<p class="wr-page-empty">아직 이 챕터에는 글이 없어요.</p>';
    return body.split(/\n\s*\n+/).map(function (para) {
      var lines = para.split(/\n/).map(function (l) { return esc(l); }).join('<br>');
      return '<p>' + lines + '</p>';
    }).join('');
  }

  function renderReader() {
    var b = currentBook();
    if (!b) { setStage('book'); return; }
    var pages = readerPages(b);
    if (st.readerPage < 0) st.readerPage = 0;
    if (st.readerPage >= pages.length) st.readerPage = pages.length - 1;
    var page = pages[st.readerPage];
    var html = '';
    if (page.type === 'cover') {
      html = '<div class="wr-page wr-page-cover" style="' + coverStyle(b) + '">'
        + '<span class="wr-page-cover-emoji" aria-hidden="true">' + esc(b.emoji) + '</span>'
        + '<h2 class="wr-page-cover-title">' + esc(b.title) + '</h2>'
        + (b.intro ? '<p class="wr-page-cover-intro">' + esc(b.intro) + '</p>' : '')
        + '<p class="wr-page-cover-by">이정이 글</p>'
        + '<p class="wr-page-cover-meta">챕터 ' + b.chapters.length + '개</p>'
        + '</div>';
    } else if (page.type === 'chapter') {
      var c = b.chapters[page.index];
      html = '<div class="wr-page">'
        + '<p class="wr-page-head">CHAPTER ' + (page.index + 1) + '</p>'
        + '<h2 class="wr-page-title">' + esc(c.title || ('챕터 ' + (page.index + 1))) + '</h2>'
        + '<div class="wr-page-body">' + paragraphsHTML(c.body) + '</div>'
        + '<p class="wr-page-foot">' + esc(b.title) + '</p>'
        + '</div>';
    }
    if (els.readerPage) els.readerPage.innerHTML = html;
    if (els.pageNo) els.pageNo.textContent = (st.readerPage + 1) + ' / ' + pages.length;
    if (els.prev) els.prev.disabled = st.readerPage <= 0;
    if (els.next) els.next.disabled = st.readerPage >= pages.length - 1;
  }

  function readerGo(delta) {
    var b = currentBook();
    if (!b) return;
    var pages = readerPages(b);
    var next = st.readerPage + delta;
    if (next < 0 || next >= pages.length) return;
    st.readerPage = next;
    renderReader();
    if (els.readerPage) els.readerPage.scrollTop = 0;
    root.scrollTo(0, 0);
  }

  /* ---------------- 화면 전환 ---------------- */

  function setStage(stage) {
    st.stage = stage;
    var map = { shelf: els.shelf, book: els.book, editor: els.editor, reader: els.reader };
    ['shelf', 'book', 'editor', 'reader'].forEach(function (k) {
      if (map[k]) map[k].hidden = k !== stage;
    });
    if (stage === 'shelf') renderShelf();
    else if (stage === 'book') renderBook();
    else if (stage === 'editor') fillEditor();
    else if (stage === 'reader') renderReader();
    if (els.viewWriting) els.viewWriting.setAttribute('data-stage', stage);
  }

  function render() {
    if (!els.viewWriting) return;
    if (st.stage === 'shelf') renderShelf();
    else if (st.stage === 'book') { if (!currentBook()) setStage('shelf'); else renderBook(); }
    else if (st.stage === 'reader') { if (!currentBook()) setStage('shelf'); else renderReader(); }
  }

  /* ---------------- 책 만들기 / 정보 고치기 ---------------- */

  function renderBookModal() {
    var m = st.modal;
    if (els.inColors) {
      els.inColors.innerHTML = COVER_COLORS.map(function (c) {
        var on = m.color === c.id;
        return '<button type="button" class="wr-swatch' + (on ? ' is-active' : '') + '" data-color="' + c.id + '" style="background:' + c.bg + ';color:' + c.ink + '" aria-pressed="' + on + '" aria-label="' + c.name + ' 표지" title="' + c.name + '">'
          + (on ? '✓' : '') + '</button>';
      }).join('');
    }
    if (els.inEmojis) {
      var list = COVER_EMOJIS.slice();
      if (list.indexOf(m.emoji) < 0) list.unshift(m.emoji);
      els.inEmojis.innerHTML = list.map(function (e) {
        var on = m.emoji === e;
        return '<button type="button" class="wr-emoji-btn' + (on ? ' is-active' : '') + '" data-emoji="' + esc(e) + '" aria-pressed="' + on + '" aria-label="표지 그림 ' + esc(e) + '">' + esc(e) + '</button>';
      }).join('');
    }
    if (els.bookModalTitle) els.bookModalTitle.textContent = m.mode === 'edit' ? '책 정보 고치기' : '새 책 만들기';
    if (els.bookSave) els.bookSave.textContent = m.mode === 'edit' ? '저장' : '만들기';
    if (els.inTitleError) els.inTitleError.hidden = true;
  }

  function openBookModal(mode, bookId) {
    var b = bookId ? bookById(bookId) : null;
    st.modal = { open: true, mode: mode, bookId: bookId || '', color: b ? b.color : COVER_COLORS[0].id, emoji: b ? b.emoji : COVER_EMOJIS[0] };
    if (els.inTitle) els.inTitle.value = b ? b.title : '';
    if (els.inIntro) els.inIntro.value = b ? (b.intro || '') : '';
    renderBookModal();
    if (els.bookModal) els.bookModal.hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(function () { if (els.inTitle) { try { els.inTitle.focus(); } catch (e) { /* noop */ } } }, 80);
  }

  function closeBookModal() {
    st.modal.open = false;
    if (els.bookModal) els.bookModal.hidden = true;
    if (!document.querySelector('.modal:not([hidden])')) document.body.classList.remove('modal-open');
  }

  function saveBookModal() {
    var title = els.inTitle ? els.inTitle.value.trim() : '';
    if (!title) {
      if (els.inTitleError) els.inTitleError.hidden = false;
      if (els.inTitle) els.inTitle.focus();
      return;
    }
    var intro = els.inIntro ? els.inIntro.value.trim() : '';
    if (st.modal.mode === 'edit') {
      var b = bookById(st.modal.bookId);
      if (!b) { closeBookModal(); return; }
      b.title = title;
      b.intro = intro;
      b.color = st.modal.color;
      b.emoji = st.modal.emoji;
      b.updatedAt = nowISO();
      saveLocalSoon();
      schedulePush();
      closeBookModal();
      if (st.stage === 'book') renderBook(); else renderShelf();
      changed();
      toast('책 정보를 고쳤어요.');
      return;
    }
    var now = nowISO();
    var book = {
      id: C.newId(),
      title: title,
      intro: intro,
      color: st.modal.color,
      emoji: st.modal.emoji,
      chapters: [],
      createdAt: now,
      updatedAt: now
    };
    st.books.push(book);
    saveLocalSoon();
    schedulePush();
    closeBookModal();
    changed();
    toast('「' + title + '」 책을 만들었어요! 이제 챕터를 써 볼까요?');
    st.bookId = book.id;
    setStage('book');
    root.scrollTo(0, 0);
  }

  /* ---------------- 책 지우기 ---------------- */

  function deleteBook() {
    var b = currentBook();
    if (!b) { return; }
    root.ShelfUI.confirm({
      title: '책을 지울까요?',
      message: '「' + b.title + '」 책과 챕터 ' + b.chapters.length + '개를 모두 지워요. 되돌릴 수 없어요.',
      okText: '지우기'
    }).then(function (ok) {
      if (!ok) return;
      st.books = st.books.filter(function (x) { return x.id !== b.id; });
      if (st.deleted.indexOf(b.id) < 0) st.deleted.push(b.id);
      saveLocalSoon();
      schedulePush();
      st.bookId = '';
      setStage('shelf');
      changed();
      toast('책을 지웠어요.');
    });
  }

  /* ---------------- 챕터 추가 · 제목 · 삭제 · 순서 ---------------- */

  function openChapterModal(mode, chapterId) {
    st.chapterModal = { mode: mode, chapterId: chapterId || '' };
    var b = currentBook();
    var c = b && chapterId ? chapterById(b, chapterId) : null;
    if (els.chapterModalTitle) els.chapterModalTitle.textContent = mode === 'edit' ? '챕터 제목 고치기' : '새 챕터 만들기';
    if (els.inChapter) els.inChapter.value = c ? (c.title || '') : '';
    if (els.chapterOk) els.chapterOk.textContent = mode === 'edit' ? '저장' : '만들기';
    if (els.chapterModal) els.chapterModal.hidden = false;
    document.body.classList.add('modal-open');
    setTimeout(function () { if (els.inChapter) { try { els.inChapter.focus(); els.inChapter.select(); } catch (e) { /* noop */ } } }, 80);
  }

  function closeChapterModal() {
    if (els.chapterModal) els.chapterModal.hidden = true;
    if (!document.querySelector('.modal:not([hidden])')) document.body.classList.remove('modal-open');
  }

  function confirmChapterModal() {
    var b = currentBook();
    if (!b) { closeChapterModal(); return; }
    var title = els.inChapter ? els.inChapter.value.trim() : '';
    if (st.chapterModal.mode === 'edit') {
      var c = chapterById(b, st.chapterModal.chapterId);
      closeChapterModal();
      if (!c) return;
      c.title = title || c.title;
      c.updatedAt = nowISO();
      b.updatedAt = nowISO();
      saveLocalSoon();
      schedulePush();
      renderBook();
      changed();
      toast('챕터 제목을 고쳤어요.');
      return;
    }
    var now = nowISO();
    var no = b.chapters.length + 1;
    var chapter = {
      id: C.newId(),
      title: title || ('챕터 ' + no),
      body: '',
      createdAt: now,
      updatedAt: now
    };
    b.chapters.push(chapter);
    b.updatedAt = now;
    closeChapterModal();
    saveLocalSoon();
    schedulePush();
    changed();
    st.chapterId = chapter.id;
    setStage('editor');
    setTimeout(function () { if (els.chBody) { try { els.chBody.focus(); } catch (e) { /* noop */ } } }, 120);
  }

  function deleteChapter(chapterId) {
    var b = currentBook();
    var c = chapterById(b, chapterId);
    if (!b || !c) return;
    root.ShelfUI.confirm({
      title: '챕터를 지울까요?',
      message: '「' + (c.title || '제목 없는 챕터') + '」 챕터를 지워요. 되돌릴 수 없어요.',
      okText: '지우기'
    }).then(function (ok) {
      if (!ok) return;
      b.chapters = b.chapters.filter(function (x) { return x.id !== chapterId; });
      b.updatedAt = nowISO();
      saveLocalSoon();
      schedulePush();
      renderBook();
      changed();
      toast('챕터를 지웠어요.');
    });
  }

  function moveChapter(chapterId, delta) {
    var b = currentBook();
    var i = chapterIndexOf(b, chapterId);
    if (!b || i < 0) return;
    var j = i + delta;
    if (j < 0 || j >= b.chapters.length) return;
    var moved = b.chapters.splice(i, 1)[0];
    b.chapters.splice(j, 0, moved);
    b.updatedAt = nowISO();
    saveLocalSoon();
    schedulePush();
    renderBook();
    changed();
    toast((delta < 0 ? '챕터를 위로 옮겼어요.' : '챕터를 아래로 옮겼어요.'));
  }

  function moveChapterBefore(dragId, targetId) {
    var b = currentBook();
    var from = chapterIndexOf(b, dragId);
    var to = chapterIndexOf(b, targetId);
    if (!b || from < 0 || to < 0 || from === to) return;
    var moved = b.chapters.splice(from, 1)[0];
    var insertAt = chapterIndexOf(b, targetId) + (from < to ? 1 : 0);
    b.chapters.splice(insertAt, 0, moved);
    b.updatedAt = nowISO();
    saveLocalSoon();
    schedulePush();
    renderBook();
    changed();
  }

  /* ---------------- 이벤트 묶기 ---------------- */

  var bound = false;

  function bindOnce() {
    if (bound) return;
    bound = true;
    els = {
      viewWriting: $('view-writing'),
      shelf: $('wr-shelf'),
      books: $('wr-books'),
      shelfEmpty: $('wr-shelf-empty'),
      shelfSub: $('wr-shelf-sub'),
      newBook: $('wr-new-book'),
      emptyAdd: $('wr-empty-add'),
      book: $('wr-book'),
      bookCover: $('wr-book-cover'),
      bookTitle: $('wr-book-title'),
      bookIntro: $('wr-book-intro'),
      bookMeta: $('wr-book-meta'),
      bookEdit: $('wr-book-edit'),
      bookDelete: $('wr-book-delete'),
      readBtn: $('wr-read'),
      back: $('wr-back'),
      chapters: $('wr-chapters'),
      chapterCount: $('wr-chapter-count'),
      emptyChapters: $('wr-empty-chapters'),
      addChapter: $('wr-add-chapter'),
      editor: $('wr-editor'),
      editorBack: $('wr-editor-back'),
      chTitle: $('wr-ch-title'),
      chBody: $('wr-ch-body'),
      chCount: $('wr-ch-count'),
      chSaved: $('wr-ch-saved'),
      chSave: $('wr-ch-save'),
      reader: $('wr-reader'),
      readerBack: $('wr-reader-back'),
      readerPage: $('wr-reader-page'),
      pageNo: $('wr-page-no'),
      prev: $('wr-prev'),
      next: $('wr-next'),
      bookModal: $('wr-book-modal'),
      bookModalTitle: $('wr-book-modal-title'),
      bookModalClose: $('wr-book-modal-close'),
      bookCancel: $('wr-book-cancel'),
      bookSave: $('wr-book-save'),
      inTitle: $('wr-in-title'),
      inTitleError: $('wr-in-title-error'),
      inIntro: $('wr-in-intro'),
      inColors: $('wr-in-colors'),
      inEmojis: $('wr-in-emojis'),
      chapterModal: $('wr-chapter-modal'),
      chapterModalTitle: $('wr-chapter-modal-title'),
      inChapter: $('wr-in-chapter'),
      chapterCancel: $('wr-chapter-cancel'),
      chapterOk: $('wr-chapter-ok')
    };

    if (els.newBook) els.newBook.addEventListener('click', function () { openBookModal('new', ''); });
    if (els.emptyAdd) els.emptyAdd.addEventListener('click', function () { openBookModal('new', ''); });

    if (els.books) {
      els.books.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-open-book]');
        if (!btn) return;
        st.bookId = btn.getAttribute('data-open-book');
        setStage('book');
        root.scrollTo(0, 0);
      });
    }

    if (els.back) els.back.addEventListener('click', function () { st.bookId = ''; setStage('shelf'); root.scrollTo(0, 0); });
    if (els.bookEdit) els.bookEdit.addEventListener('click', function () { if (currentBook()) openBookModal('edit', st.bookId); });
    if (els.bookDelete) els.bookDelete.addEventListener('click', deleteBook);
    if (els.readBtn) els.readBtn.addEventListener('click', function () { st.readerPage = 0; setStage('reader'); root.scrollTo(0, 0); });
    if (els.addChapter) els.addChapter.addEventListener('click', function () { openChapterModal('add', ''); });

    if (els.chapters) {
      els.chapters.addEventListener('click', function (e) {
        var up = e.target.closest('[data-ch-up]');
        if (up) { moveChapter(up.getAttribute('data-ch-up'), -1); return; }
        var down = e.target.closest('[data-ch-down]');
        if (down) { moveChapter(down.getAttribute('data-ch-down'), 1); return; }
        var ren = e.target.closest('[data-ch-rename]');
        if (ren) { openChapterModal('edit', ren.getAttribute('data-ch-rename')); return; }
        var del = e.target.closest('[data-ch-del]');
        if (del) { deleteChapter(del.getAttribute('data-ch-del')); return; }
        var open = e.target.closest('[data-ch-open]');
        if (open) { openChapterEditor(open.getAttribute('data-ch-open')); root.scrollTo(0, 0); }
      });
      /* 끌어서 순서 바꾸기 (PC 마우스) */
      els.chapters.addEventListener('dragstart', function (e) {
        var li = e.target.closest('.wr-chapter');
        if (!li) return;
        st.dragId = li.getAttribute('data-ch-id');
        li.classList.add('is-dragging');
        try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', st.dragId); } catch (err) { /* noop */ }
      });
      els.chapters.addEventListener('dragover', function (e) {
        if (!st.dragId) return;
        var li = e.target.closest('.wr-chapter');
        if (!li) return;
        e.preventDefault();
        Array.prototype.forEach.call(els.chapters.querySelectorAll('.wr-chapter'), function (n) {
          n.classList.toggle('is-over', n === li && n.getAttribute('data-ch-id') !== st.dragId);
        });
      });
      els.chapters.addEventListener('drop', function (e) {
        if (!st.dragId) return;
        var li = e.target.closest('.wr-chapter');
        if (!li) return;
        e.preventDefault();
        var targetId = li.getAttribute('data-ch-id');
        var dragId = st.dragId;
        st.dragId = '';
        moveChapterBefore(dragId, targetId);
      });
      els.chapters.addEventListener('dragend', function () {
        st.dragId = '';
        Array.prototype.forEach.call(els.chapters.querySelectorAll('.wr-chapter'), function (n) {
          n.classList.remove('is-dragging', 'is-over');
        });
      });
    }

    if (els.editorBack) els.editorBack.addEventListener('click', function () {
      clearTimeout(st.editTimer); st.editTimer = null;
      saveChapter(true);
      setStage('book');
      root.scrollTo(0, 0);
    });
    if (els.chTitle) els.chTitle.addEventListener('input', scheduleAutosave);
    if (els.chBody) els.chBody.addEventListener('input', function () { updateCount(); scheduleAutosave(); });
    if (els.chSave) els.chSave.addEventListener('click', function () {
      clearTimeout(st.editTimer); st.editTimer = null;
      saveChapter(false);
    });

    if (els.readerBack) els.readerBack.addEventListener('click', function () { setStage('book'); root.scrollTo(0, 0); });
    if (els.prev) els.prev.addEventListener('click', function () { readerGo(-1); });
    if (els.next) els.next.addEventListener('click', function () { readerGo(1); });

    /* 책 모달 */
    if (els.bookModalClose) els.bookModalClose.addEventListener('click', closeBookModal);
    if (els.bookCancel) els.bookCancel.addEventListener('click', closeBookModal);
    if (els.bookSave) els.bookSave.addEventListener('click', saveBookModal);
    if (els.inTitle) els.inTitle.addEventListener('input', function () { if (els.inTitleError) els.inTitleError.hidden = true; });
    if (els.inTitle) els.inTitle.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); saveBookModal(); } });
    if (els.inColors) els.inColors.addEventListener('click', function (e) {
      var b = e.target.closest('[data-color]');
      if (!b) return;
      st.modal.color = b.getAttribute('data-color');
      renderBookModal();
    });
    if (els.inEmojis) els.inEmojis.addEventListener('click', function (e) {
      var b = e.target.closest('[data-emoji]');
      if (!b) return;
      st.modal.emoji = b.getAttribute('data-emoji');
      renderBookModal();
    });
    if (els.bookModal) els.bookModal.addEventListener('click', function (e) { if (e.target === els.bookModal) closeBookModal(); });

    /* 챕터 제목 모달 */
    if (els.chapterCancel) els.chapterCancel.addEventListener('click', closeChapterModal);
    if (els.chapterOk) els.chapterOk.addEventListener('click', confirmChapterModal);
    if (els.inChapter) els.inChapter.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); confirmChapterModal(); } });
    if (els.chapterModal) els.chapterModal.addEventListener('click', function (e) { if (e.target === els.chapterModal) closeChapterModal(); });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (els.bookModal && !els.bookModal.hidden) { closeBookModal(); return; }
        if (els.chapterModal && !els.chapterModal.hidden) { closeChapterModal(); return; }
      }
      if (!st.shown || st.stage !== 'reader') return;
      var tag = (e.target && e.target.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); readerGo(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); readerGo(1); }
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
      if (data) applyData(data);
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
    st.books = [];
    st.deleted = [];
    st.sha = null;
    st.started = false;
    st.loaded = false;
    st.dirty = false;
    st.stage = 'shelf';
    st.bookId = '';
    st.chapterId = '';
    st.readerPage = 0;
    st.shown = false;
    if (els.bookModal) els.bookModal.hidden = true;
    if (els.chapterModal) els.chapterModal.hidden = true;
    if (els.books) els.books.innerHTML = '';
    if (els.chapters) els.chapters.innerHTML = '';
    if (els.readerPage) els.readerPage.innerHTML = '';
    if (els.viewWriting) els.viewWriting.setAttribute('data-stage', 'shelf');
  }

  root.ShelfWriting = {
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
        books: st.books.length,
        chapters: totalChapters(),
        stage: st.stage,
        bookId: st.bookId,
        chapterId: st.chapterId,
        readerPage: st.readerPage,
        titles: st.books.map(function (b) { return b.title + '|' + b.chapters.length; })
      };
    }
  };

  registerSync();
})(typeof globalThis !== 'undefined' ? globalThis : this);
