# HANDOFF — Codex ↔ Claude Code 인수인계

규칙은 `AGENTS.md` 참고. 작업을 시작하기 전에 읽고, 끝나면 갱신한다.
공개 저장소이므로 비밀값·개인정보 기록 금지.

## 작업 잠금
같은 파일을 동시에 수정하지 않기 위한 표. 작업이 끝나면 내 줄을 지운다.

| 도구 | 수정 중인 파일/영역 | 시작 일시 |
|------|--------------------|-----------|
| (없음) | | |

## 프로젝트 현황 (2026-09-22 기준, 착수 전 `git status`로 재확인)

### 저장소 (2026-09-22 실측 — 직접 clone해서 확인함)
- 공식 저장소: `arfongce-ai/nutrition-cms` — main 브랜치에 이미 병합·push 완료(커밋 `5612999`). CMS연동 파일(AppGate.jsx, cmsSync.js, nutritionLink.js, sessionGuard.js, nutritionFeedback.js, FeedbackSheet.jsx) 전부 main에 있음
- CMS: `arfongce-ai/momgagym-cms2` (React/Vite, Cloudflare Pages, Firebase) — nutrition-*.js 5개 함수, firestore.rules 잠금 전부 main에 반영 확인됨
- 폐기 대상: `C:\Users\DONG\Documents\GitHub\nutrition-cms` 사본, `nutrition-cms-setup.ps1` (실행하면 히스토리가 다시 갈라짐)

### 영양앱 ↔ CMS 연동
- 방식: nutrition-cms가 HTTPS API로 CMS에 요약을 보내고, 트레이너가 회원상세 "영양 기록" 탭을 열 때 조회
- CMS 쪽: `functions/api/nutrition-link.js`, `nutrition-session.js`, `nutrition-summary.js`, `nutrition-feedback.js`, `teacher-nutrition.js`, `_middleware.js`, `_shared/cors.js`, `firestore.rules`, `MemberDetail.jsx`, `teacherNutritionService.js`
- 영양앱 쪽: `AppGate.jsx`, `FeedbackSheet.jsx`, `cmsSync.js`, `nutritionLink.js`, `sessionGuard.js`, `nutritionFeedback.js`, `main.jsx`, `App.jsx`(삽입 5곳), `.env.example`
- 안전장치: `VITE_REQUIRE_MEMBER_LINK=true`일 때만 연결 화면 활성화 (왕복 테스트 통과 전에는 켜지 않는다)

### 테스트 기준선 (2026-09-22 실측)
- momgagym-cms2: `npm test` 3059/3070 통과. 기존부터 실패 중인 11개는 무관. `.github/test-baseline.json`의 `minPassing`이 이 숫자를 자동으로 지킨다(회귀 게이트, 아래 참고)
- nutrition-cms: `npm test` 33/33, `npm run build` 성공

### 자동 게이트 (신규, 2026-09-22 추가)
- momgagym-cms2: `.github/workflows/regression-gate.yml` — 어느 브랜치든 push/PR마다 실행. 기존 11개 실패는 넘어가고, 통과 개수가 기준선(`minPassing`)보다 줄면(=새 회귀) 워크플로우 실패로 표시. 기존 배포(`cloudflare-pages.yml`)는 건드리지 않음. GitHub 서버에서만 돌고 CMS/Firestore에 접근하지 않아 CMS 속도와 무관
- nutrition-cms: `.github/workflows/ci.yml` — push/PR마다 `npm test`(33/33 기준, 하나라도 실패하면 워크플로우 실패) + `npm run build`
- 기존 실패를 고치면 `.github/test-baseline.json`의 `minPassing`을 올려서 기준을 다시 조인다
- 주의: `dashboard-snapshot.yml`이 30분마다 Firestore를 읽는다. CMS 앱 자체를 느리게 하진 않지만 Firestore 무료 읽기 할당량을 가장 많이 쓰는 항목이라 늘어나면 여기부터 확인

### 미완료 (사용자 액션 포함)
- Cloudflare Pages에 `NUTRITION_LINK_SECRET` 등록 (등록 전까지 연결코드 교환 시 503)
- nutrition-cms `VITE_FIREBASE_PROJECT_ID`가 CMS(`momgagym-cms`)와 같은 프로젝트인지 확인
- 실기기 왕복 테스트: 연결코드 발급 → 교환 → 식사·물 기록 → 요약 전송 → CMS "영양 기록" 탭 → 피드백 → 앱 읽음/답변 → 연결 해제
- nutrition-cms 익명 로그인 / 넓은 Firestore 규칙 → 회원 인증 기반으로 강화 (실서비스 전 필수)
- CMS `serviceStatus`(active/suspended/cancelled) 신설. 기존 `isMemberExpired()`는 유지하고 그 위에 얹는다
- 바벨 궤적 잔상(`LiftingMeasure.jsx`, `recordingOverlay.js`) 라이브 카메라 검증

### 설계 원칙
- 있던 것에 추가 (대체·병행 구현 금지), UI는 단순하게
- 무료 티어 원칙 (Notion, GitHub Actions, Firebase, Cloudflare Pages)
- AI 평가는 확정 판정이 아니라 측정값 + 신뢰도 + 원본 영상 + 트레이너 확인값을 함께 저장
- 진행 순서: 회원 로그인·권한 → 트레이너 대시보드 → 실시간 피드백 → 자세·보행 AI 모듈 → AI 기반 플랜 → Notion 동기화

## 작업 로그
최신 항목이 위. 형식을 그대로 복사해서 쓴다.

### 2026-12-25 · Muse · 사진 동의 + 선생님 검토함 연동 (PR만, 병합 전)
- 한 일: 회원 사진 공유 동의 화면(첫 접속 1회, 기존 회원 포함, 거부해도 기록 가능)과 동의 상태 저장(photoConsent.js). CMS 전송에 photoConsent와 끼니 상세(meals: 음식·양·수치·출처·신뢰도, 끼니별 needsReview+사유) 추가. 사진 축소본은 동의(granted)한 경우에만, 400KB 상한 안에서 전송
- 변경 파일: src/services/photoConsent.js, src/services/cmsSync.js, src/App.jsx, tests/photo-consent-review.test.mjs, docs/HANDOFF.md
- 테스트: npm test 110/110 (신규 4개), npm run build 성공
- 남은 위험: 동의 변경 UI는 아직 없음(한 번 정하면 기기 저장값 유지). 사진은 축소본이라 세밀한 양 판정은 제한적
- 다음에 할 일: CMS 검토함 PR과 함께 병합 승인, 실기기 동의 화면·전송 확인

### 2026-12-24 · Muse · 신뢰도 장치 보강 (PR만, 병합 전)
- 한 일: 외부 앱(Cronometer 출처 표기, Cal AI 저신뢰 확인) 대비 빈틈 보강. 코드 이상값 검사(checkMealSanity: 항목 1200g 초과, 한 끼 2500kcal 초과, 탄단지-열량 35% 이상 불일치(술 제외), 같은 음식 중복) — 값을 몰래 고치지 않고 확인 요청만 표시. analysisQuality에 sanityFlagCount/needsReview(저신뢰·영양정보 없음·이상값 사유 기준) 추가해 CMS 전송. 음식 카드에 출처 배지 상시 표시+저신뢰(<0.6, 미확인) 항목 "없으면 빼주세요" 경고. AI 항목 삭제도 학습 기록(removal)에 남기고 요약에 삭제율 추가
- 변경 파일: src/services/measurementConfidence.js, foodMatching.js, recognitionLearningStore.js, src/components/MealPresentation.jsx, src/App.jsx, src/styles/index.css, tests/trust-checks.test.mjs, docs/HANDOFF.md
- 테스트: npm test 106/106 (신규 3개), npm run build 성공
- 남은 위험: 이상값 기준(1200g/2500kcal/35%)은 임시값이라 실제 기록 분포로 조정 필요. 저신뢰 항목 기본 제외는 하지 않음(사용자 확인 후 삭제). 정확도 수치는 한식 100끼 측정 전 홍보 금지 유지
- 다음에 할 일: PR 검토 후 병합 승인, 실기기에서 출처 배지·저신뢰 경고 확인

### 2026-12-22 · Muse · 음식 인식 재료 중복 계산 억제 (PR #26 병합)
- 한 일: 프롬프트에 한 그릇 혼합 요리(비빔밥·볶음밥·김밥 등) 재료 분리 금지, 안 보이는 반찬 추측 추가 금지, 양념 별도 항목 금지, 같은 음식 다른 이름 중복 금지 추가. 후처리(normalizeVisionFoods)에 별칭 병합(소불고기=불고기, 흰쌀밥=밥 등), 양념·소스 제거(다른 음식 있을 때만), 혼합 요리 재료 분해 억제(밥 든 요리 옆 맨밥은 항상, 그 외 재료는 2개 이상 같이 올 때만) 추가. 시범 10장 원본 재적용: 비빔밥 11→1개, 불고기 중복 합산, 된장찌개 고추장 제거 확인
- 변경 파일: functions/api/vision-analyze.js, tests/recognition-accuracy.test.mjs, docs/HANDOFF.md
- 테스트: npm test 103/103 (main 병합 상태), npm run build 성공
- 남은 위험: 사진에 없는 반찬(된장찌개 사진의 불고기 등)은 코드로 판별 불가라 프롬프트 억제만 적용 — 실제 효과는 재측정 필요. 재료 1개만 같이 온 경우는 별도 반찬으로 남김. 중량 과대 추정(김밥 600g 등)은 이번 범위 밖
- 다음에 할 일: 병합 후 시범 10장 재촬영 측정으로 재료 중복·없는 반찬 재확인

### 2026-12-31 · Claude Code · 처음 접속한 기기에서 QR·링크 연결이 끊기던 문제 수정
- 한 일: 운영에서 연결 왕복 테스트를 하다 발견. 처음 접속한 기기는 서비스워커 첫 설치 직후 화면이 자동 새로고침되는데, 이때 1회용 연결코드 교환이 중간에 끊겨 코드는 사용 처리되고 연결코드 입력 화면만 남았다. 첫 설치 때는 새로고침하지 않고, 이미 설치된 기기의 새 버전 교체 때만 새로고침하게 함
- 변경 파일: src/main.jsx, src/services/serviceWorkerReload.js(신규), tests/service-worker-reload.test.mjs(신규)
- 테스트: npm test 115/115 (신규 2개), 빌드 성공. 수정 전·후 빌드를 새 브라우저로 열어 비교: 수정 전 연결 안 됨, 수정 후 연결됨 (CMS 응답은 가짜, 1.2초 지연)
- 남은 위험: 실제 폰의 카카오톡 안 브라우저는 확인 못 함
- 다음에 할 일: 병합 후 운영에서 새 기기 QR 연결 재확인

### 2026-12-28 · Claude Code · 사진 분석 실패를 "음식 없음"과 구분 (PR만, 병합 전)
- 한 일: 서버는 AI 실패를 오류로 돌려주는데 화면이 그 오류를 빈 목록으로 바꿔 "음식을 찾지 못했어요"로 보이던 문제 수정. 실패 이유(한도·설정·시간 초과·일시 실패)별 안내와 "이 사진 다시 분석하기" 버튼 추가. 사진을 눌러 다시 찾을 때도 같은 구분 적용. AI가 예외 없이 빈 응답만 준 경우도 서버에서 502로 처리
- 변경 파일: functions/api/vision-analyze.js, src/services/visionFailure.js(신규), src/App.jsx, tests/meal-flow.test.mjs, scripts/verify-meal-ui.mjs(사진 동의 화면이 생긴 뒤 멈추던 것도 수정)
- 테스트: npm test 113/113 (신규 3개), npm run build 성공. 화면 점검 스크립트는 전 단계 통과, 마지막 콘솔 오류 검사만 작업 환경에서 cdn.jsdelivr.net이 막혀 실패(글자 인식 파일)
- 남은 위험: 실제 AI 실패를 운영에서 재현한 것은 아님(가짜 응답으로 확인)
- 다음에 할 일: PR 검토 후 병합 승인, 실기기 왕복(연결→기록→CMS 탭) 확인

### 2026-12-22 · Muse · CMS 전송 실패 표시·재전송 (PR만, 병합 전)
- 한 일: 회원이 찍고 저장했는데 선생님 CMS에서 확인 안 된다는 실측 보고 대응. 기존에는 식사 저장 시 하루 요약을 fire-and-forget으로 보내고 결과를 버려서, 연결 안 됨/오프라인/자격 문제로 실패해도 회원 화면에는 "저장됨"만 떴다. 전송 결과를 localStorage 상태로 남기고 저장 문구에 "선생님께 전송됐어요/아직 안 갔어요+이유"를 붙임. 수정·삭제·되돌리기·하루 일기(물/완료) 저장 때도 해당 날짜 재전송, 앱을 다시 열면 실패했던 날짜 재전송. 하루 합계 날짜 묶음을 UTC 문자열 비교에서 로컬 날짜 비교로 고쳐 한국 시간 새벽 기록이 전날로 밀리지 않게 함. 과거 날짜로 저장한 식사는 그 날짜 요약을 보냄
- 변경 파일: src/services/cmsSync.js, src/App.jsx, tests/cms-sync.test.mjs, docs/HANDOFF.md
- 테스트: npm test 103/103 (신규 5개), npm run build 성공
- 남은 위험: 이미 실패한 기록은 회원이 앱을 다시 열어야 재전송됨. 연결 자체가 다른 회원/선생님 본인 기록으로 돼 있으면 여전히 그쪽으로 감 — 연결 대상 표시는 다음 과제
- 다음에 할 일: PR 검토 후 병합 승인, 실기기 왕복(연결→기록→CMS 탭) 확인

### 2026-12-21 · Muse · 브랜드 임포터 5개 실패 수정 (PR만, 병합 전)
- 한 일: 공통 fetch 재시도(브라우저 헤더+백오프, 403 차단 구분) 추가. 커피빈 재시도, 배스킨라빈스 상세 1건 실패 시 건너뛰고 기존값 유지, 마이프로틴 영어·제공량·나뉜 표 파싱 확장(실행 확인 6→21개, 최소 기준 30→20), 컴포즈·크리스피크림 403 차단 시 경고만 남기고 기존 데이터 유지(점검 스크립트도 blocked로 정상 종료)
- 변경 파일: scripts/lib/fetchWithRetry.mjs, scripts/lib/myproteinNutrition.mjs, scripts/import-{coffeebean,baskinrobbins,myprotein,compose,krispy-kreme}-*.mjs, scripts/check-brand-menu-changes.mjs, tests/brand-importer-fetch.test.mjs
- 테스트: npm test 93/93, npm run build 성공. 실실행: 커피빈 91개, 배스킨라빈스 150개(건너뜀 0), 마이프로틴 21개, 컴포즈·크리스피크림 차단 경고 후 정상 종료(데이터 무변경 확인 후 되돌림)
- 남은 위험: 컴포즈·크리스피크림은 해외 IP·봇 차단이라 국내 실행 환경 없이는 갱신 불가(경고만 남음). 마이프로틴 제공량 역산값은 열량 비율 기반이라 검수 필요
- 다음에 할 일: PR 검토 후 병합 승인, 병합 다음날 자동점검에서 5개 브랜드 결과 확인

### 2026-12-20 · Muse · 한끼코치 검색 500·vision 에러·익명 데이터·내 음식 UI
- 한 일: 검색 Pages 컨텍스트 ctx 오류 수정+meta/degraded+캐시 방어, vision 파싱/제공자 에러 분리+meta, 익명 인식 이벤트·직접등록 검토 큐(마이그레이션 0003 파일만, 운영 미적용), 자주 먹는 음식/내 음식 관리 UI, 학습 요약 topCorrections
- 변경 파일: functions/api/nutrition-search.js, vision-analyze.js, recognition-events.js, migrations/0003, src/App.jsx, src/services/recognitionEventSync.js, recognitionLearningStore.js, tests 3종
- 테스트: npm test 84/84, npm run build 성공
- 남은 위험: 병합·배포 전이라 운영 검색 500은 그대로. 마이그레이션 0002/0003 운영 적용은 별도 승인. 정확도는 한식 100끼 측정 전 미확정
- 다음에 할 일: PR 검토 후 병합·배포 승인, 배포 후 meta로 FTS 상태 확인, 실기기 왕복·맥주 등록 확인

### YYYY-MM-DD HH:MM · 도구(Codex/Claude Code) · 한 줄 요약
- 한 일:
- 변경 파일:
- 테스트: (명령어 → 결과)
- 남은 위험:
- 다음에 할 일:
