# 캘린더

사내에서 서버 없이 쓰는 캘린더다. 설계는 [`docs/DESIGN.md`](../docs/DESIGN.md)에 있다.

- 월/주/일/목록 보기, 끌어서 만들기·옮기기·길이 조절, 종일 칸과 시간표 오가기, 여러 날과 자정을 넘는 일정
- 오른쪽 버튼 메뉴, 자판으로 일정 이동(`↑` `↓`)과 삭제(`Delete`). 전체 단축키는 `?`
- 반복 일정과 종료일. 간격, 요일, `둘째 화요일`, `말일`을 직접 정할 수 있다. 바꾸거나 지울 때 `이 일정만 / 이후 모두 / 전체` 선택
- 공휴일과 대체공휴일(2022~2050년 내장), 임시공휴일 자동 받기, 회사 휴무일 추가와 파일 가져오기
- 본문 에디터: 글꼴 11종, 크기, 색, 형광펜, 정렬, 제목, 목록, 체크리스트, 표, 인용, 코드. `# `, `- `, `[ ] `처럼 입력하면 바로 서식이 된다. `MD`를 누르면 마크다운 원문으로 고친다
- PlantUML: `다이어그램` 단추, ` ```plantuml `, `@startuml` 붙여넣기. 커서가 밖에 있으면 그림만 보인다. 서버나 Java가 필요 없다
- 캡처한 이미지 붙여넣기, 끌어다 놓기, 크기 조절(한 장에 10MB까지)
- 템플릿: 새 일정과 편집 화면에서 불러오기, 지금 내용을 템플릿으로 저장
- 카테고리 추가·편집·순서·삭제, 7일 휴지통, 되돌리기와 다시 하기(최근 50번, 앱을 끄면 비워짐)
- 테마 8종(미니멀, 선명, 소프트, 노르드, 로제 파인, 카푸친, 솔라라이즈드, 고대비)과 밝기(시스템/라이트/다크), 강조색, 일정 모양, 간격, 움직임, 시작 요일, 주말, 근무 시간
- 하루 한 번 자동 백업(14개 보관), 직접 백업, 복원, 백업 폴더 변경

- 기록 창: 일정에서 있었던 일을 쓰는 대로 저장. `Alt+T`로 지금 시각 넣기
- 주간보고: 주차나 기간의 일정과 할 일을 골라 한 장으로 정리해 복사, 인쇄, 저장
- 할 일: 기한, 시간 배정, 달력으로 끌기, 완료
- `Ctrl+K` 빠른 입력과 전체 검색. 다른 프로그램을 쓰는 중에는 `Ctrl+Alt+N`
- Windows 알림(5분 뒤 다시, 열기), 창을 닫아도 트레이에 상주, 로그인할 때 자동 시작
- 친구의 캘린더 구독(보기 전용): 카테고리마다 공유 안 함, 일부 공개, 모두에게 공개를 정하고, 친구는 골라서 구독
- 전체 크기와 미리보기 창 크기 조절, 왼쪽 목록 접기(`B`)

## 구독하기

두 PC 모두 0.5.0 이상이어야 한다. 0.4에서 맺은 연결은 이어지지 않으므로 다시 요청한다.

1. 두 사람 모두 `설정 > 구독`에서 이름을 적고 `친구가 내 PC에 접속하도록 허용`을 켠다. Windows 방화벽이 물으면 허용한다. 구독만 하고 내 일정은 공유하지 않을 사람은 켜지 않아도 된다.
2. 설정에 보이는 주소(`192.168.0.10:47810` 형식)를 상대에게 알려 준다. 한 사람이 상대의 주소를 넣고 `친구 요청`을 누른다. 상대는 접속을 허용해 둔 상태여야 한다.
3. 두 화면의 번호를 메신저나 전화로 비교하고, 같으면 두 사람 모두 `번호가 같습니다`를 누른다.
4. 보여줄 카테고리는 `설정 > 카테고리`에서 `모두에게 공개`나 `일부 공개`로 바꾼다. `일부 공개`는 볼 친구를 고른다.
5. 친구는 `설정 > 구독`의 친구 칸에서 구독할 캘린더를 고른다.

`비공개`로 표시한 일정과 할 일은 보내지 않는다. 상대가 꺼져 있으면 마지막으로 받은 내용을 보여준다.

포트는 TCP 47810이다. 접속이 안 되면 IT 담당자에게 이 포트의 인바운드 허용을 요청한다.

## 설치

GitHub Actions의 `캘린더` 실행에서 `team-calendar-windows`를 내려받아 설치한다. 관리자 권한은 필요 없다. WebView2가 없는 PC에서는 설치할 때 인터넷이 필요하다.

데이터는 `%APPDATA%\kr.internal.team-calendar\calendar.db`에 있고, 이미지는 `assets`에 있다. 백업은 기본으로 같은 위치의 `backups`에 만들고 이미지도 함께 복사한다. 이미지까지 옮기려면 백업 파일만이 아니라 `backups` 폴더를 통째로 옮겨야 한다. 앱을 다시 설치해도 유지된다.

## 공휴일

앱에 든 계산(고정일, 설·추석·부처님오신날, 대체공휴일, 2028년까지의 선거일)이 기본이라 인터넷이 없어도 나온다. 그 위에 아래 순서로 덮어쓴다.

1. `설정 > 공휴일`에서 직접 추가하거나 숨긴 날. ICS, JSON, CSV 파일로 한꺼번에 넣을 수 있다
2. 회사에서 정한 주소나 공유 폴더의 파일(입력했을 때)
3. Google의 대한민국 공휴일 캘린더. 일주일에 한 번 확인하고, 막혀 있으면 하루 뒤 다시 시도한다. 공휴일 목록만 내려받고 일정은 보내지 않는다. 설정에서 끌 수 있다

CSV는 한 줄에 `2027-01-08,회사 휴일`처럼 쓴다. 엑셀에서 저장한 파일도 읽는다. 새로 정해진 임시공휴일과 그 뒤의 선거일은 받아 오거나 직접 넣어야 한다.

## 구조

| 위치 | 역할 |
|---|---|
| `src-tauri/src/store.rs` | 일정, 카테고리, 휴지통, 설정. 화면과 Tauri에 의존하지 않는다 |
| `src-tauri/src/repeat.rs` | 반복 일정의 날짜 계산 |
| `src-tauri/src/db.rs` | 스키마와 되돌리기 기록. 배포한 뒤에는 `MIGRATIONS` 끝에만 추가한다 |
| `src-tauri/src/backup.rs` | 백업과 복원 |
| `src-tauri/src/images.rs` | 이미지 저장, 읽기, 정리 |
| `src-tauri/src/holidays.rs`, `src/lib/holidays.ts` | 공휴일 받기와 파일 읽기, 내장 공휴일 계산 |
| `src-tauri/src/remind.rs`, `search.rs` | 알릴 때가 된 일정, 전체 검색 |
| `src-tauri/src/share.rs`, `net.rs` | 공유 서버와 구독, TLS 통신 |
| `src-tauri/src/lan.rs` | 친구에게 알려 줄 IPv4 주소 고르기 |
| `src-tauri/src/api.rs` | 화면에서 부르는 명령 |
| `src/state.ts` | 화면 상태와 저장 요청 |
| `src/lib/quick.ts`, `report.ts` | 한 줄 입력 해석, 주간보고 |
| `src/lib/rich.ts` | 본문의 형식과 마크다운 변환 |
| `src/lib/fonts.ts`, `src/lib/uml.ts` | 글꼴과 색 목록, PlantUML 그리기 |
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
cargo test --lib --test store --test share --manifest-path src-tauri/Cargo.toml
```

앱 창 없이 브라우저로 화면을 볼 때는 `cargo run --example dev_server -- <데이터 폴더>`와 `npm run dev`를 함께 켠다. `npm run e2e`는 같은 방식으로 주요 동작을 시험하며 Playwright가 필요하다.

## 테마 추가

`src/lib/themes.ts`에 항목을 넣고 `src/lib/types.ts`와 `src-tauri/src/model.rs`의 `design` 목록에 이름을 더한다. `npm test`가 라이트와 다크에서 글자와 선이 잘 보이는지 검사한다.

색은 [Nord](https://github.com/nordtheme/nord), [Rosé Pine](https://github.com/rose-pine/rose-pine-palette), [Catppuccin](https://github.com/catppuccin/palette), [Solarized](https://github.com/altercation/solarized)의 공개 팔레트를 바탕으로 했고, 읽기 어려운 보조 글자색과 선은 조금 진하게 바꿨다.

## 함께 배포하는 것

글꼴(Pretendard, SUIT, Wanted Sans, Noto Sans KR, IBM Plex Sans KR, 고운돋움, 고운바탕, 함렛, 나눔손글씨 펜, D2Coding)은 모두 SIL OFL 1.1이고, 맑은 고딕은 Windows에 있는 것을 쓴다. 다이어그램은 [`@plantuml/core`](https://www.npmjs.com/package/@plantuml/core)(MIT)로 그린다.
