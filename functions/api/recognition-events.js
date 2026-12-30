// 익명 사용 데이터 수집 (2026-12-20)
// 목적: 인식명→확정명 수정률, provider별 실패/수정 패턴을 모아 신뢰도·정확도를 높인다.
// 사진·회원 이름·회원/기기 식별자는 받지 않는다. 허용 필드만 골라 저장한다.
// 직접 등록 음식은 공용 DB에 자동 반영하지 않고 검토 큐에만 쌓는다(숫자 오염 방지).
// 테이블이 아직 운영 DB에 없으면(마이그레이션 0003 미적용) 202로 응답해
// 앱 기록 흐름을 막지 않는다. 운영 적용은 별도 승인 후에만 한다.

import { verifyMemberConnection } from '../_shared/memberAuth.js';

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
};

const SOURCE_KINDS = ['photo', 'search', 'custom', 'manual', 'barcode', 'unknown'];
const PROVIDERS = ['cloudflare-gemma-fast', 'openai', 'local', 'manual', 'unknown'];

export function onRequestOptions() {
  return new Response(null, { headers });
}

export function sanitizeRecognitionEvent(input = {}) {
  const recognizedName = clean(input.recognizedName, 120);
  const confirmedName = clean(input.confirmedName, 120);
  if (!recognizedName && !confirmedName) return null;
  return {
    recognizedName,
    confirmedName: confirmedName || recognizedName,
    confidence: clamp(Number(input.confidence || 0), 0, 1),
    provider: PROVIDERS.includes(input.provider) ? input.provider : 'unknown',
    corrected: Boolean(input.corrected) || (recognizedName && confirmedName && normalize(recognizedName) !== normalize(confirmedName)),
    sourceKind: SOURCE_KINDS.includes(input.sourceKind) ? input.sourceKind : 'unknown',
  };
}

export function sanitizeCustomFoodReview(input = {}) {
  const name = clean(input.name, 60);
  const servingAmount = Number(input.servingAmount);
  const calories = Number(input.calories ?? input.nutrients?.calories);
  if (!name || !(servingAmount > 0 && servingAmount <= 10000) || !(calories >= 0 && calories <= 100000)) return null;
  const unit = ['g', 'mL', '개', '캔', '병', '봉', '팩', '컵', '그릇', '조각', '인분', '회'].includes(input.servingUnit)
    ? input.servingUnit : 'g';
  const nutrient = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 100000 ? number : null;
  };
  return {
    name,
    servingAmount,
    servingUnit: unit,
    calories,
    carb: nutrient(input.carb ?? input.nutrients?.carb),
    protein: nutrient(input.protein ?? input.nutrients?.protein),
    fat: nutrient(input.fat ?? input.nutrients?.fat),
  };
}

// 집계 요약(순수 함수): 수정률과 provider별 건수를 본다. 정확도 홍보 숫자로 쓰지 않는다.
export function summarizeRecognitionEvents(events = []) {
  const rows = (Array.isArray(events) ? events : []).map(sanitizeRecognitionEvent).filter(Boolean);
  const byProvider = {};
  let corrected = 0;
  for (const row of rows) {
    if (row.corrected) corrected += 1;
    byProvider[row.provider] = byProvider[row.provider] || { total: 0, corrected: 0 };
    byProvider[row.provider].total += 1;
    if (row.corrected) byProvider[row.provider].corrected += 1;
  }
  return {
    total: rows.length,
    corrected,
    correctionRate: rows.length ? Math.round((corrected / rows.length) * 1000) / 10 : 0,
    byProvider,
  };
}

export async function onRequestPost({ request, env }) {
  // 인증만 확인하고 식별자는 저장하지 않는다(익명 수집 원칙 유지).
  const auth = await verifyMemberConnection(request, env);
  if (!auth.ok) return respond({ ok: false, code: auth.code, message: auth.message }, auth.status);
  let body;
  try {
    body = await request.json();
  } catch {
    return respond({ ok: false, code: 'invalid_request', message: '올바른 요청이 아닙니다.' }, 400);
  }
  const events = (Array.isArray(body?.events) ? body.events : []).slice(0, 30)
    .map(sanitizeRecognitionEvent).filter(Boolean);
  const customFoods = (Array.isArray(body?.customFoods) ? body.customFoods : []).slice(0, 10)
    .map(sanitizeCustomFoodReview).filter(Boolean);
  if (!events.length && !customFoods.length) {
    return respond({ ok: false, code: 'empty_events', message: '보낼 익명 데이터가 없습니다.' }, 400);
  }
  if (!env?.NUTRITION_DB) {
    return respond({ ok: true, stored: false, code: 'migration_pending', accepted: events.length + customFoods.length }, 202);
  }
  try {
    const now = new Date().toISOString();
    for (const event of events) {
      await env.NUTRITION_DB.prepare(`
        INSERT INTO recognition_events (id, created_at, recognized_name, confirmed_name, confidence, provider, corrected, source_kind)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(crypto.randomUUID(), now, event.recognizedName, event.confirmedName, event.confidence, event.provider, event.corrected ? 1 : 0, event.sourceKind).run();
    }
    for (const food of customFoods) {
      await env.NUTRITION_DB.prepare(`
        INSERT INTO custom_food_review_queue (id, created_at, food_name, serving_amount, serving_unit, calories_kcal, carbohydrates_g, protein_g, fat_g, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).bind(crypto.randomUUID(), now, food.name, food.servingAmount, food.servingUnit, food.calories, food.carb, food.protein, food.fat).run();
    }
    return respond({ ok: true, stored: true, accepted: events.length + customFoods.length });
  } catch (error) {
    // 마이그레이션 0003 미적용이면 테이블이 없다. 앱을 막지 않고 미저장으로 알린다.
    console.error('recognition-events store failed', error?.message || error);
    return respond({ ok: true, stored: false, code: 'migration_pending', accepted: events.length + customFoods.length }, 202);
  }
}

function clean(value, maxLength) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalize(value) {
  return String(value || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function respond(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers });
}
