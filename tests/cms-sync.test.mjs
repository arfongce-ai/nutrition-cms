import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// cmsSync는 브라우저 전용 import(import.meta.env 등)를 타므로 소스 검사로 고정한다.
const cmsSync = readFileSync(new URL('../src/services/cmsSync.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');

test('전송 실패가 조용히 묻히지 않고 상태로 남는다', () => {
  assert.match(cmsSync, /nutritionCmsSyncStatus\.v1/);
  assert.match(cmsSync, /describeCmsSyncResult/);
  assert.match(cmsSync, /선생님께 아직 안 갔어요/);
  assert.match(cmsSync, /NOT_CONNECTED/);
});

test('저장하면 전송 결과를 회원 화면 문구에 붙인다', () => {
  assert.match(app, /await syncSummaryToCms\(dateKey\(options\.createdAt/);
  assert.match(app, /저장됨 · \$\{syncMessage\}/);
  assert.doesNotMatch(app, /fire-and-forget/);
});

test('수정·삭제·되돌리기·하루 일기 저장 때도 다시 전송한다', () => {
  assert.ok((app.match(/syncSummaryToCms\(/g) || []).length >= 5);
  assert.match(app, /syncTodaySummaryToCms\(\{ date: selectedDay \}\)/);
});

test('앱을 다시 열면 실패했던 날짜를 재전송한다', () => {
  assert.match(app, /getCmsSyncStatus\(\)/);
  assert.match(app, /!status\.synced && status\.date/);
});

test('하루 합계는 UTC 문자열이 아니라 로컬 날짜로 묶는다', () => {
  assert.match(cmsSync, /dateKey\(r\.createdAt\) === dateYMD/);
  assert.doesNotMatch(cmsSync, /startsWith\(dateYMD\)/);
});
