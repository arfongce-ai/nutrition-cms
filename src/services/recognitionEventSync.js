// 익명 인식 데이터 전송 (2026-12-20)
// 사진·회원 이름·식별자는 보내지 않는다. 실패해도 기록 흐름을 막지 않는다.
// 서버가 무인증 오염을 막도록 연결토큰을 헤더로만 보낸다(저장 안 함).
import { getAuthHeaders } from './nutritionLink.js';

export function buildRecognitionEventPayload(foods = [], customFoods = []) {
  const events = (Array.isArray(foods) ? foods : [])
    .filter((food) => String(food?.recognizedName || food?.name || '').trim())
    .slice(0, 30)
    .map((food) => ({
      recognizedName: String(food.recognizedName || food.name || '').trim().slice(0, 120),
      confirmedName: String(food.name || '').trim().slice(0, 120),
      confidence: Math.min(1, Math.max(0, Number(food.confidenceScore || food.confidence || 0) || 0)),
      provider: String(food.recognitionSource || '').includes('openai') ? 'openai'
        : String(food.recognitionSource || '').includes('gemma') || String(food.recognitionSource || '').includes('vision') ? 'cloudflare-gemma-fast'
          : 'unknown',
      corrected: Boolean(food.recognizedName && food.name
        && food.recognizedName.replace(/\s/g, '') !== food.name.replace(/\s/g, '')),
      sourceKind: 'photo',
    }));
  const reviews = (Array.isArray(customFoods) ? customFoods : []).slice(0, 10).map((food) => ({
    name: String(food.name || '').trim().slice(0, 60),
    servingAmount: Number(food.servingAmount || 0),
    servingUnit: food.servingUnit || 'g',
    calories: Number(food.nutrients?.calories ?? food.calories ?? 0),
    carb: food.nutrients?.carb ?? null,
    protein: food.nutrients?.protein ?? null,
    fat: food.nutrients?.fat ?? null,
  })).filter((food) => food.name && food.servingAmount > 0);
  return { events, customFoods: reviews };
}

export async function sendRecognitionEvents(foods = [], customFoods = [], fetchImpl = globalThis.fetch) {
  const payload = buildRecognitionEventPayload(foods, customFoods);
  if (!payload.events.length && !payload.customFoods.length) return { ok: true, skipped: true };
  try {
    const response = await fetchImpl('/api/recognition-events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, skipped: false };
  }
}
