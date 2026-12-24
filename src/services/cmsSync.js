// src/services/cmsSync.js
// ════════════════════════════════════════════════════════════════════════
//  회원의 하루 요약과 끼니 상세를 CMS(momgagym-cms2)로 보낸다.
//  음식 사진은 회원이 사진 공유에 동의한 경우에만 축소본을 함께 보낸다
//  (photoConsent.js). 동의하지 않으면 사진 없이 숫자만 간다. CMS 쪽
//  functions/api/nutrition-summary.js도 동의 상태가 granted가 아니면
//  사진을 버리므로 이중 안전장치다.
//
//  waterMl/dayCompleted는 실제 "하루 일기"(diaryInsights.js의
//  readJournal(), DiaryCalendar.jsx의 일기 입력 UI)에 저장된 값을 그대로
//  쓴다 — 2026-09-18에 실제 nutrition-cms 소스를 받아 확인: 물 섭취
//  기록(mL)과 "하루 기록 완료" 체크는 이미 존재하는 기능이었다(이전 조사는
//  이 파일을 못 보고 내린 잘못된 결론이었음 — 이제 실제 데이터를 쓴다).
//
//  dailyNote(일기 메모)는 일부러 보내지 않는다 — 원 스펙 섹션 6 "하루
//  메모는 회원이 선생님과 공유하는 항목으로 별도 동의를 받는다"인데,
//  DiaryCalendar.jsx의 일기 입력에는 "선생님과 공유" 동의 체크박스가 아직
//  없다(그냥 개인 일기 note 필드뿐). 동의 UI가 생기기 전까지는 이 항목을
//  전송 payload에서 아예 뺀다 — CMS 쪽 nutrition-summary.js도 consent!==true면
//  버리므로 이중 안전장치.
//
//  reportStore.js의 readLocalReports()가 Firebase 저장 성공 여부와 무관하게
//  항상 로컬에도 남기므로(saveNutritionReport 참고), "오늘 기록"의 원천은
//  이 로컬 사본을 그대로 쓴다 — 별도 조회 없이 항상 최신 상태.
// ════════════════════════════════════════════════════════════════════════
import { CMS_API_BASE, getConnection } from './nutritionLink';
import { readLocalReports } from './reportStore';
import { readJournal, dateKey } from './diaryInsights';
import { ensureEligible } from './sessionGuard';
import { buildAnalysisQuality } from './foodMatching';
import { checkMealSanity } from './measurementConfidence';
import { getPhotoConsent } from './photoConsent';

const SYNC_STATUS_KEY = 'nutritionCmsSyncStatus.v1';

function saveSyncStatus(status) {
  try { globalThis.localStorage?.setItem(SYNC_STATUS_KEY, JSON.stringify({ ...status, at: new Date().toISOString() })); } catch {}
  return status;
}

/** 마지막 CMS 전송 결과. 회원 화면에서 "선생님께 갔는지"를 보여주는 근거. */
export function getCmsSyncStatus() {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(SYNC_STATUS_KEY) || 'null');
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

/** 전송 결과를 회원에게 보여줄 한 줄 문구로 바꾼다. */
export function describeCmsSyncResult(result) {
  if (result?.synced) return '선생님께 전송됐어요.';
  if (result?.reason === 'NOT_CONNECTED') return '센터와 연결되지 않아 선생님께 아직 안 갔어요. 선생님께 연결코드를 받아 연결해 주세요.';
  if (result?.reason === 'OFFLINE') return '인터넷 연결 때문에 선생님께 아직 안 갔어요. 연결되면 다시 저장하거나 앱을 다시 열어 주세요.';
  if (result?.message) return `선생님께 아직 안 갔어요. ${result.message}`;
  return '선생님께 아직 안 갔어요. 잠시 후 다시 저장해 주세요.';
}

function todayYMD() {
  return dateKey(new Date());
}


const MAX_PHOTO_DATA_URL_LENGTH = 400000;

/**
 * 선생님 검토함용 끼니 상세. needsReview인 끼니가 검토함에 모인다.
 * 사진은 동의(granted)한 경우에만, 축소본(imageUrl)이 상한 안에 들 때만 넣는다.
 */
export function buildMealsForCms(reports, consentStatus) {
  return (reports || []).slice(0, 10).map((report) => {
    const items = (Array.isArray(report.items) ? report.items : []).slice(0, 20).map((item) => {
      const n = item.nutrients || item;
      return {
        name: String(item.foodName || item.name || '').slice(0, 60),
        grams: Number(item.consumedAmount ?? item.grams ?? 0) || 0,
        calories: Number(n.calories || 0) || 0,
        carbG: Number(n.carbohydrates ?? n.carb ?? 0) || 0,
        proteinG: Number(n.protein || 0) || 0,
        fatG: Number(n.fat || 0) || 0,
        sourceLabel: String(item.sourceLabel || '').slice(0, 40),
        confidence: Number(item.confidenceScore || 0) || 0,
        isPendingInfo: Boolean(item.isPendingInfo),
      };
    });
    const sanityFlags = checkMealSanity({
      items: items.map((i) => ({ name: i.name, grams: i.grams, calories: i.calories, carb: i.carbG, protein: i.proteinG, fat: i.fatG })),
      totals: report.totals,
    });
    const reviewReasons = [];
    if (items.some((i) => i.confidence > 0 && i.confidence < 0.6)) reviewReasons.push('LOW_CONFIDENCE');
    if (items.some((i) => i.isPendingInfo)) reviewReasons.push('PENDING_INFO');
    sanityFlags.forEach((f) => reviewReasons.push(f.code));
    const photo = consentStatus === 'granted'
      && typeof report.imageUrl === 'string'
      && report.imageUrl.startsWith('data:image/jpeg;base64,')
      && report.imageUrl.length <= MAX_PHOTO_DATA_URL_LENGTH
      ? report.imageUrl : '';
    const totals = report.totals || {};
    return {
      mealId: String(report.mealId || '').slice(0, 80),
      mealType: String(report.mealType || '').slice(0, 20),
      createdAt: String(report.createdAt || ''),
      summary: String(report.summary || items.map((i) => i.name).join(', ')).slice(0, 200),
      items,
      totals: {
        calories: Number(totals.calories || 0) || 0,
        carbG: Number(totals.carb ?? totals.carbohydrates ?? 0) || 0,
        proteinG: Number(totals.protein || 0) || 0,
        fatG: Number(totals.fat || 0) || 0,
      },
      needsReview: reviewReasons.length > 0,
      reviewReasons: [...new Set(reviewReasons)],
      photo,
    };
  });
}

export function sumDayTotals(reports, journal, dateYMD) {
  // createdAt은 UTC ISO라 문자열 앞부분으로 비교하면 한국 시간 새벽 기록이 전날로 밀린다. 로컬 날짜로 비교한다.
  const todays = reports.filter((r) => dateKey(r.createdAt) === dateYMD);
  const entry = journal[dateYMD] || {};
  const totals = { calories: 0, carbG: 0, proteinG: 0, fatG: 0, sugarG: 0, sodiumMg: 0, waterMl: 0 };
  let missingNutrition = false;

  todays.forEach((report) => {
    const t = report.totals || {};
    totals.calories += Number(t.calories || 0);
    totals.carbG += Number(t.carb || 0);
    totals.proteinG += Number(t.protein || 0);
    totals.fatG += Number(t.fat || 0);
    totals.sugarG += Number(t.sugar || 0);
    totals.sodiumMg += Number(t.sodium || 0);
    if (report.status === 'PENDING' || (report.pendingItems || []).length > 0) missingNutrition = true;
  });

  // 물 섭취는 그날 일기에 실제로 기록된 값만 보낸다(waterRecorded===true일 때만).
  // 기록 안 한 날은 0이 아니라 "모름"에 가깝지만, CMS 쪽 필드가 숫자 하나뿐이라
  // 미기록은 0으로 보낸다 — missingNutrition과 별개로, 향후 "물 미기록" 플래그가
  // CMS 계약에 추가되면 그때 보완한다.
  totals.waterMl = entry.waterRecorded ? Number(entry.waterMl || 0) : 0;

  const consent = getPhotoConsent();
  return {
    ...buildAnalysisQuality(todays),
    photoConsent: consent?.status || 'undecided',
    meals: buildMealsForCms(todays, consent?.status),
    date: dateYMD,
    recordedMealCount: todays.length,
    // "하루 기록 완료"는 회원이 일기에서 직접 체크하는 값(entry.complete)을
    // 그대로 쓴다 — 식사 기록이 있다고 자동으로 완료 처리하지 않는다.
    dayCompleted: Boolean(entry.complete),
    totals,
    missingNutrition,
  };
}

/**
 * 오늘 기록을 CMS로 동기화한다. 연결이 안 되어 있으면 조용히 건너뛴다
 * (연결 전에도 로컬 저장 자체는 계속 되어야 하므로 — 회원 앱은 연결 여부와
 * 무관하게 "기록"만은 늘 가능해야 기존 기능을 안 깨뜨림. 다만 연결·이용권한이
 * 있어야만 실제로 CMS에 반영된다).
 */
export async function syncTodaySummaryToCms(options = {}) {
  const dateYMD = options.date || todayYMD();
  const connection = getConnection();
  if (!connection) return saveSyncStatus({ synced: false, reason: 'NOT_CONNECTED', date: dateYMD });

  try {
    await ensureEligible();
  } catch (e) {
    return saveSyncStatus({ synced: false, reason: e.code || 'INELIGIBLE', message: e.message, date: dateYMD });
  }

  const summary = sumDayTotals(readLocalReports(), readJournal(), dateYMD);

  try {
    const response = await fetch(`${CMS_API_BASE}/api/nutrition-summary`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${connection.connectionToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ...summary,
        sourceUpdatedAt: new Date().toISOString(),
        // consent===true일 때만 dailyNote를 함께 보낸다(요청 스펙 섹션 6) — "선생님과
        // 공유" 동의 UI가 아직 없어(위 파일 상단 주석 참고) 항상 생략한다.
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      return saveSyncStatus({ synced: false, reason: data.code || 'SERVICE_UNAVAILABLE', message: data.message, date: dateYMD });
    }
    return saveSyncStatus({ synced: true, date: dateYMD });
  } catch {
    return saveSyncStatus({ synced: false, reason: 'OFFLINE', date: dateYMD });
  }
}
