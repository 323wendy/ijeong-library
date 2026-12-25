# ✨ my scrapbook (`ijeong-library`)

문민아 님의 딸 **한이정**이 쓰는 개인 기록 웹앱입니다.
엄마의 `나만의 기록`(my-library)을 바탕으로 하되, 이정이에게 맞게 다시 만들었어요.
주소(배포 후): `https://323wendy.github.io/ijeong-library/`

## 다섯 갈래 탭

| 탭 | 내용 |
|---|---|
| 🗓️ **하루** | 달력에 S펜·터치로 글씨·그림, 자판 글상자, 📷 배경 사진, 스티커(기본 105종 + 한국어 이모지 검색 1,923종) |
| 📚 **문화** | 📚 독서 · 🎬 영상 두 가지만 (웹툰·웹소설, 비밀 보관함 없음). 별점 0~3개, 통계, 정보 자동 찾기 |
| ✍️ **글쓰기** | 책장(전시) · 책 만들기(제목·한 줄 소개·파스텔 표지색 10종·표지 그림 20종) · 챕터 쓰기(제목·본문·글자 수·자동 저장) · 챕터 순서 바꾸기(▲▼ 또는 끌어서) · 「📖 책처럼 보기」 |
| 🎨 **그림** | 제목을 쓰고 캔버스(800×560)에 그리기(스펙트럼 색·밝기/채도·굵기 3단계·지우개·되돌리기/다시하기·전체 지우기) · 갤러리 액자 · 이어 그리기 · 이미지 저장(WebP) · 삭제 |
| 📷 **사진첩** | 좋아하는 사진 여러 장 올리기(긴 변 1280px·0.8 압축) · 제목/날짜/한 줄 메모 · 크게 보기(이전/다음) · 이미지 저장 · 삭제 |

## 잠금·암호화

- 처음 열면 **새 비밀번호**(4자 이상)를 정하는 화면이 나옵니다. 정한 비밀번호는 어디에도 저장되지 않아요.
- 비밀번호에서 PBKDF2-SHA256(210,000회)으로 열쇠를 만들고 모든 기록을 AES-GCM으로 암호화합니다.
- 저장소(GitHub)에는 암호문만 올라가요: `vault.enc.json`, `books.enc.json`, `videos.enc.json`,
  `diary.enc.json`, `writings.enc.json`, `drawings.enc.json`, `photos.enc.json`
- 기기에 먼저 저장되는 기록은 **IndexedDB**(`storage.js`)에 암호문으로 담습니다(그림·사진 용량 대비).
- ☁️ 동기화를 연결하면(GitHub 토큰) 위 6개 데이터 파일을 서로 맞춥니다.
  `☁️ 동기화` → 저장소 `323wendy/ijeong-library` → 토큰(repo 권한) 순서로 입력.

## 파일

| 파일 | 역할 |
|---|---|
| `index.html` · `styles.css` | 화면과 스타일 (다섯 탭 + 새 탭 스타일) |
| `core.js` | 독서·영상 기록 로직 (Shelf) |
| `vault.js` | 첫 화면 잠금·전체 암호화 (ShelfVault) |
| `sync.js` | ☁️ 기기 간 동기화 (ShelfSync — books/videos + 하루/글쓰기/그림/사진첩) |
| `storage.js` | IndexedDB + 암호문 로컬 저장, 확인 대화상자 (ShelfStore · ShelfUI) |
| `diary.js` | 🗓️ 하루 달력 (ShelfDiary) |
| `writings.js` | ✍️ 글쓰기 (ShelfWriting) |
| `drawings.js` | 🎨 그림 (ShelfDrawing) |
| `photos.js` | 📷 사진첩 (ShelfPhotos) |
| `app.js` | 탭 전환, 문화(독서·영상) 화면, 동기화 화면, 시작 |
| `sw.js` | 서비스워커 — 캐시 이름 `ijeong-v3`, 앱 껍데기는 네트워크 우선 |
| `emoji-ko.json` · `stickers/` · `icons/` | 이모지 검색 데이터, 스티커, 앱 아이콘 |
| `fonts/caveat-latin.woff2` | 제목(`my scrapbook`) 전용 손글씨 폰트 Caveat (Google Fonts, OFL) |

## 아직 남은 일 (배포 전)

1. **비밀번호 확정**: 이정이(또는 엄마)가 정할 비밀번호.
2. **저장소 초기화**: GitHub `323wendy/ijeong-library` 공개 저장소 생성 +
   확정 비밀번호로 만든 `vault.enc.json`(금고 머리말)과 빈 데이터 파일 업로드 여부 결정.
   → `vault.enc.json` 이 저장소에 있으면 다른 기기(폰·PC)에서도 "비밀번호 넣기" 화면으로 열려요.
   (없으면 처음 연 기기마다 "새 비밀번호 정하기"가 떠서 기기마다 다른 열쇠가 만들어집니다.)
3. GitHub Pages(`main` 브랜치 `/root`) 배포.
