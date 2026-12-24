const LEARNING_EVENTS_KEY = 'nutritionRecognitionLearning.v1';
const MAX_LEARNING_EVENTS = 300;

export function recordRecognitionObservation(foods = []) {
  const events = foods
    .filter((food) => String(food?.name || '').trim())
    .map((food) => ({
      type: 'observation',
      createdAt: new Date().toISOString(),
      foodId: food.id || '',
      recognizedName: String(food.name || '').trim(),
      confidenceScore: Number(food.confidenceScore || 0),
      recognitionSource: food.recognitionSource || '',
      quantity: Number(food.quantity || 0),
      unitLabel: food.unitLabel || '',
      grams: Number(food.grams || 0),
      hadOfficialNutrients: Boolean(food.nutrients),
    }));
  appendLearningEvents(events);
}

export function recordRecognitionCorrection(food, nextName) {
  const recognizedName = String(food?.name || '').trim();
  const correctedName = String(nextName || '').trim();
  if (!recognizedName || !correctedName || normalize(recognizedName) === normalize(correctedName)) return;

  appendLearningEvents([{
    type: 'correction',
    createdAt: new Date().toISOString(),
    foodId: food.id || '',
    recognizedName,
    correctedName,
    confidenceScore: Number(food.confidenceScore || 0),
    recognitionSource: food.recognitionSource || '',
    originalGrams: Number(food.grams || 0),
  }]);
}

// AI가 넣은 항목을 사용자가 지운 것도 학습 신호다(없는 반찬 추가 패턴).
// 자동 제외에는 쓰지 않고, 요약에서 삭제 비율로만 본다.
export function recordRecognitionRemoval(food) {
  const recognizedName = String(food?.recognizedName || food?.name || '').trim();
  if (!recognizedName || !(Number(food?.confidenceScore) > 0)) return;
  appendLearningEvents([{
    type: 'removal',
    createdAt: new Date().toISOString(),
    foodId: food.id || '',
    recognizedName,
    confidenceScore: Number(food.confidenceScore || 0),
    recognitionSource: food.recognitionSource || '',
    originalGrams: Number(food.grams || 0),
  }]);
}

// 2026-11-28: 위 recordRecognitionCorrection()이 "AI가 뭐라고 했는데 사람이 뭐로 고쳤는지"를
// 계속 기록만 하고, 지금까지 이 기록을 다시 읽어서 쓰는 코드가 없었음(쌓이기만 하고 방치).
// 이 함수로 "같은 이름을 AI가 반복해서 잘못 인식하고, 사람이 매번 같은 이름으로 고치는 패턴"을
// 찾아서 돌려준다 — 추가 AI 호출 없이(기기 로컬 기록만 사용) 같은 실수를 반복 안 하게 하는 용도.
// 기기별 로컬 저장이라 다른 기기에서는 학습 효과가 안 이어짐(센터 전체 공유는 서버 저장이
// 필요해서 범위 밖 — 필요하면 별도로).
const MIN_LEARNED_CORRECTION_OCCURRENCES = 2; // 1번의 우연한 오타성 수정으로 엉뚱하게 자동 적용되는 것 방지

export function getLearnedCorrection(recognizedName) {
  const key = normalize(recognizedName);
  if (!key) return null;

  const matches = readLearningEvents().filter(
    (event) => event.type === 'correction' && normalize(event.recognizedName) === key,
  );
  if (!matches.length) return null;

  const tally = new Map(); // 실제 고친 이름(원문 표시용) -> 횟수
  for (const event of matches) {
    const correctedName = String(event.correctedName || '').trim();
    if (!correctedName) continue;
    tally.set(correctedName, (tally.get(correctedName) || 0) + 1);
  }

  let bestName = '';
  let bestCount = 0;
  let secondCount = 0;
  for (const [name, count] of tally.entries()) {
    if (count > bestCount) {
      secondCount = bestCount;
      bestName = name;
      bestCount = count;
    } else if (count > secondCount) {
      secondCount = count;
    }
  }
  if (bestCount < MIN_LEARNED_CORRECTION_OCCURRENCES) return null;
  // 서로 다른 이름으로 고친 기록이 섞여 있으면(예: 2회 vs 2회, 2회 중 5회) 자동 적용하지 않는다.
  // 과반이면서 2위보다 확실히 많을 때만 같은 실수로 본다.
  if (bestCount * 2 <= matches.length || bestCount <= secondCount) return null;
  return { correctedName: bestName, occurrences: bestCount, totalCorrections: matches.length };
}

export function readRecognitionLearningSummary() {
  const events = readLearningEvents();
  const observations = events.filter((event) => event.type === 'observation');
  const corrections = events.filter((event) => event.type === 'correction');
  const removals = events.filter((event) => event.type === 'removal');
  const tally = new Map();
  for (const event of corrections) {
    const key = `${event.recognizedName} → ${event.correctedName}`;
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  const topCorrections = [...tally.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([pair, count]) => ({ pair, count }));
  return {
    events: events.length,
    observations: observations.length,
    corrections: corrections.length,
    removals: removals.length,
    correctionRate: observations.length ? Math.round((corrections.length / observations.length) * 100) : 0,
    removalRate: observations.length ? Math.round((removals.length / observations.length) * 100) : 0,
    topCorrections,
  };
}

function appendLearningEvents(nextEvents) {
  if (!nextEvents.length) return;
  try {
    const events = [...nextEvents, ...readLearningEvents()].slice(0, MAX_LEARNING_EVENTS);
    localStorage.setItem(LEARNING_EVENTS_KEY, JSON.stringify(events));
  } catch (error) {
    console.warn('[recognitionLearning] Local learning event save failed.', error);
  }
}

function readLearningEvents() {
  try {
    const events = JSON.parse(localStorage.getItem(LEARNING_EVENTS_KEY) || '[]');
    return Array.isArray(events) ? events : [];
  } catch {
    return [];
  }
}

function normalize(value) {
  return String(value || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
}
