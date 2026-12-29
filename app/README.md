# 캘린더

혼자 쓰는 캘린더에 본문 에디터와 템플릿까지 넣은 2단계 버전이다. 설계는 [`docs/DESIGN.md`](../docs/DESIGN.md)에 있다.

- 월/주/일/목록 보기, 끌어서 만들기·옮기기·길이 조절, 여러 날과 자정을 넘는 일정
- 반복 일정과 종료일. 바꾸거나 지울 때 `이 일정만 / 이후 모두 / 전체` 선택
- 본문 에디터: 제목, 목록, 체크리스트, 표, 인용, 코드. `# `, `- `, `[ ] `처럼 입력하면 바로 서식이 되고 마크다운으로 복사할 수 있다
- 캡처한 이미지 붙여넣기, 끌어다 놓기, 크기 조절(한 장에 10MB까지)
- 템플릿: 새 일정과 편집 화면에서 불러오기, 지금 내용을 템플릿으로 저장
- 카테고리 추가·편집·순서·삭제, 7일 휴지통, 되돌리기(최근 50번, 앱을 끄면 비워짐)
- 테마 8종(미니멀, 선명, 소프트, 노르드, 로제 파인, 카푸친, 솔라라이즈드, 고대비)과 밝기(시스템/라이트/다크), 강조색, 일정 모양, 간격, 움직임, 시작 요일, 주말, 근무 시간
- 하루 한 번 자동 백업(14개 보관), 직접 백업, 복원, 백업 폴더 변경

할 일·빠른 입력·검색·알림·트레이는 3단계, 공유는 4단계다. 지금은 창을 닫으면 앱이 종료된다.

## 설치

GitHub Actions의 `캘린더` 실행에서 `team-calendar-windows`를 내려받아 설치한다. 관리자 권한은 필요 없다. WebView2가 없는 PC에서는 설치할 때 인터넷이 필요하다.

데이터는 `%APPDATA%\kr.internal.team-calendar\calendar.db`에 있고, 이미지는 `assets`에 있다. 백업은 기본으로 같은 위치의 `backups`에 만들고 이미지도 함께 복사한다. 이미지까지 옮기려면 백업 파일만이 아니라 `backups` 폴더를 통째로 옮겨야 한다. 앱을 다시 설치해도 유지된다.

## 구조

| 위치 | 역할 |
|---|---|
| `src-tauri/src/store.rs` | 일정, 카테고리, 휴지통, 설정. 화면과 Tauri에 의존하지 않는다 |
| `src-tauri/src/repeat.rs` | 반복 일정의 날짜 계산 |
| `src-tauri/src/db.rs` | 스키마와 되돌리기 기록. 배포한 뒤에는 `MIGRATIONS` 끝에만 추가한다 |
| `src-tauri/src/backup.rs` | 백업과 복원 |
| `src-tauri/src/images.rs` | 이미지 저장, 읽기, 정리 |
| `src-tauri/src/api.rs` | 화면에서 부르는 명령 |
| `src/state.ts` | 화면 상태와 저장 요청 |
| `src/lib/rich.ts` | 본문의 형식과 마크다운 변환 |
| `src/lib/themes.ts` | 테마의 색과 모양 |
| `src/ui/` | 화면. 끌기는 `drag.ts`, 움직임은 `../motion.ts` |

## 개발

```bash
npm ci
```

```bash
npm run tauri dev
```

테스트:

```bash
npm test
```

```bash
cargo test --test store --manifest-path src-tauri/Cargo.toml
```

앱 창 없이 브라우저로 화면을 볼 때는 `cargo run --example dev_server -- <데이터 폴더>`와 `npm run dev`를 함께 켠다. `npm run e2e`는 같은 방식으로 주요 동작을 시험하며 Playwright가 필요하다.

## 테마 추가

`src/lib/themes.ts`에 항목을 넣고 `src/lib/types.ts`와 `src-tauri/src/model.rs`의 `design` 목록에 이름을 더한다. `npm test`가 라이트와 다크에서 글자와 선이 잘 보이는지 검사한다.

색은 [Nord](https://github.com/nordtheme/nord), [Rosé Pine](https://github.com/rose-pine/rose-pine-palette), [Catppuccin](https://github.com/catppuccin/palette), [Solarized](https://github.com/altercation/solarized)의 공개 팔레트를 바탕으로 했고, 읽기 어려운 보조 글자색과 선은 조금 진하게 바꿨다.
