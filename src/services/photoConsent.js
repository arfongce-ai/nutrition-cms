// src/services/photoConsent.js
// 회원 음식 사진을 담당 선생님이 CMS에서 볼 수 있게 할지 묻는 동의 상태.
// 동의하지 않아도 기록·전송(숫자만)은 그대로 된다. 동의한 경우에만
// cmsSync가 끼니 사진(축소본)을 함께 보낸다. 기존 회원도 상태가 없으면
// 다음 접속 때 한 번 물어본다(App.jsx 동의 화면).
const PHOTO_CONSENT_KEY = 'nutritionPhotoConsent.v1';

export function getPhotoConsent(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem(PHOTO_CONSENT_KEY) || 'null');
    if (parsed && (parsed.status === 'granted' || parsed.status === 'declined')) return parsed;
  } catch {}
  return null;
}

export function setPhotoConsent(status, storage = globalThis.localStorage) {
  const value = { status: status === 'granted' ? 'granted' : 'declined', at: new Date().toISOString() };
  try { storage?.setItem(PHOTO_CONSENT_KEY, JSON.stringify(value)); } catch {}
  return value;
}

/** 아직 묻지 않았으면 true — 첫 기록 전/기존 회원 다음 접속 때 한 번 묻는다. */
export function needsPhotoConsentAsk(storage = globalThis.localStorage) {
  return getPhotoConsent(storage) === null;
}

export function photoConsentGranted(storage = globalThis.localStorage) {
  return getPhotoConsent(storage)?.status === 'granted';
}
