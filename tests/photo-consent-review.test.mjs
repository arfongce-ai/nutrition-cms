import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getPhotoConsent, setPhotoConsent, needsPhotoConsentAsk, photoConsentGranted } from '../src/services/photoConsent.js';

function fakeStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) };
}

test('동의 상태가 없으면 한 번 묻고, 선택하면 저장된다', () => {
  const storage = fakeStorage();
  assert.equal(needsPhotoConsentAsk(storage), true);
  assert.equal(photoConsentGranted(storage), false);
  setPhotoConsent('granted', storage);
  assert.equal(getPhotoConsent(storage).status, 'granted');
  assert.equal(needsPhotoConsentAsk(storage), false);
  assert.equal(photoConsentGranted(storage), true);
  setPhotoConsent('declined', storage);
  assert.equal(photoConsentGranted(storage), false);
});

// cmsSync는 브라우저 전용 import를 타므로 소스 검사로 고정한다.
const cmsSync = readFileSync(new URL('../src/services/cmsSync.js', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');

test('사진은 동의한 경우에만 끼니 상세에 실린다', () => {
  assert.match(cmsSync, /consentStatus === 'granted'/);
  assert.match(cmsSync, /photoConsent: consent\?\.status \|\| 'undecided'/);
  assert.match(cmsSync, /meals: buildMealsForCms\(todays, consent\?\.status\)/);
  assert.match(cmsSync, /MAX_PHOTO_DATA_URL_LENGTH/);
});

test('끼니마다 needsReview와 사유가 계산된다', () => {
  assert.match(cmsSync, /LOW_CONFIDENCE/);
  assert.match(cmsSync, /PENDING_INFO/);
  assert.match(cmsSync, /needsReview: reviewReasons\.length > 0/);
});

test('동의 화면은 거부해도 기록 가능하다고 안내한다', () => {
  assert.match(app, /선생님이 식단 사진을 볼 수 있어요/);
  assert.match(app, /동의하지 않아도 기록은 그대로 할 수 있어요/);
  assert.match(app, /setPhotoConsent\('declined'\)/);
});
