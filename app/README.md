# 캘린더

혼자 쓰는 캘린더까지 만든 1단계 버전이다. 설계는 [`docs/DESIGN.md`](../docs/DESIGN.md)에 있다.

- 월/주/일/목록 보기, 끌어서 만들기·옮기기·길이 조절, 여러 날과 자정을 넘는 일정
- 반복 일정과 종료일. 바꾸거나 지울 때 `이 일정만 / 이후 모두 / 전체` 선택
- 카테고리 추가·편집·순서·삭제, 7일 휴지통, 되돌리기(최근 50번, 앱을 끄면 비워짐)
- 테마, 강조색, 일정 모양, 간격, 움직임, 시작 요일, 주말, 근무 시간
- 하루 한 번 자동 백업(14개 보관), 직접 백업, 복원, 백업 폴더 변경

에디터와 템플릿은 2단계, 할 일·빠른 입력·검색·알림·트레이는 3단계, 공유는 4단계다. 지금은 창을 닫으면 앱이 종료된다.

## 설치

GitHub Actions의 `캘린더` 실행에서 `team-calendar-windows`를 내려받아 설치한다. 관리자 권한은 필요 없다. WebView2가 없는 PC에서는 설치할 때 인터넷이 필요하다.

데이터는 `%APPDATA%\kr.internal.team-calendar\calendar.db`에 있고, 백업은 기본으로 같은 위치의 `backups`에 만든다. 앱을 다시 설치해도 유지된다.

## 구조

| 위치 | 역할 |
|---|---|
| `src-tauri/src/store.rs` | 일정, 카테고리, 휴지통, 설정. 화면과 Tauri에 의존하지 않는다 |
| `src-tauri/src/repeat.rs` | 반복 일정의 날짜 계산 |
| `src-tauri/src/db.rs` | 스키마와 되돌리기 기록. 배포한 뒤에는 `MIGRATIONS` 끝에만 추가한다 |
| `src-tauri/src/backup.rs` | 백업과 복원 |
| `src-tauri/src/api.rs` | 화면에서 부르는 명령 |
| `src/state.ts` | 화면 상태와 저장 요청 |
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
