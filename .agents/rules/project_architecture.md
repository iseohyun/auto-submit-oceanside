# 프로젝트 구조 규칙

- 형태: Manifest V3 크롬 확장, 빌드 단계 없음(순수 JS). 기장 자동예매 확장(gijangcmc-auto-submit)과 같은 꼴.
- 파일: 한 파일에 한 가지 일. 사이트 탭은 `src/content/`(OSC로 이어짐, 읽는 차례는 `manifest.json`), 대시보드는 `src/ui/`(OSU, 차례는 `dashboard.html`),
  함께 쓰는 것은 `src/shared/`. 파일마다 머리에 하는 일을 적고, 파일을 더하거나 옮기면 `README.md`의 「파일」 표도 고친다.
- 저장: 사용자가 정하는 값(`settings` · `drawer` · `applicants`, 사이트마다의 `<사이트>.settings` · `<사이트>.wishes` · `<사이트>.catalog`)은 확장 쪽에서 `src/shared/store.js`(OSS)로만 고친다.
  사이트 탭의 스크립트는 서비스 워커에 부탁한다(서로 덮어쓰지 않게). 저장 모양을 바꾸면 예전 저장을 옮기는 것(`OSS.migrate`)까지 함께 둔다.
- CSS: 단일 중앙 집중형 `src/styles/app.css`.
- 캐시 버스팅: 해당 없음(확장은 다시 불러오기로 반영). 버전은 `manifest.json`의 `version`(SemVer, 사용자 승인 뒤 올림).
- 요청 간격: 기본 5초 ±1초, 최소 3초. 오류 시 간격을 늘린다. 페이지 전체 새로고침으로 감시하지 않는다. 사이트 요청에는 시간 제한을 둔다.
- 개인정보(성명·연락처·카톡 이름·텔레그램 토큰)는 `chrome.storage.local`에만 둔다. 저장소 파일·커밋에 넣지 않는다.
- 카톡 중계(`relay/`, Node 22.13 이상의 크롬 네이티브 메시징 호스트)는 myLore 자료를 읽기만 한다(readOnly). myLore에 이 확장만을 위한 기능을 넣지 않는다.
  설치 때 만드는 `relay/host.cmd` · `relay/kakao_relay.json`은 컴퓨터마다 달라 커밋하지 않는다. `manifest.json`에 `key`를 넣어 확장 ID를 고정하지 않는다.
- 사이트의 본인확인(인증번호)은 건너뛰지 않는다. 실제로 받은(카카오톡·문자) 번호만 넣는다.
- 시험: 감시 · 신청 · 대시보드를 고치면 `dev/test`의 시나리오를 돌린다(모의 서버라 실제 사이트 · 텔레그램에는 아무것도 가지 않는다).
  카톡 중계 프로그램을 고치면 `node dev/test/relay-host.mjs`도 돌린다.
