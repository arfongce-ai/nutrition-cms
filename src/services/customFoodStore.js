// 사용자가 직접 등록한 음식 저장소 (2026-12-19)
// DB에 없는 제품(예: 기린 이치방 맥주 500mL 200kcal)을 포장지 숫자대로 등록하면
// 이 기기에 저장되고, 다음 검색·사진 인식 때 후보로 다시 뜬다.
// 서버 공유 DB에 바로 올리지 않는 이유: 누구나 아무 숫자나 올리면 다른 회원 기록까지
// 오염된다. 공유가 필요해지면 검토 큐를 거치는 별도 단계로 분리한다.

export const CUSTOM_FOODS_KEY = 'nutritionCustomFoods.v1';
export const CUSTOM_FOOD_UNITS = ['g', 'mL', '개', '캔', '병', '봉', '팩', '컵', '그릇', '조각', '인분', '회'];
const MAX_CUSTOM_FOODS = 200;
const NUTRIENT_KEYS = ['calories', 'carb', 'protein', 'fat', 'sugar', 'sodium'];

export function normalizeCustomFoodName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^0-9a-z가-힣]/g, '');
}

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function toNumber(value) {
  if (value === '' || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// 입력 검증. 통과하면 저장 가능한 음식 객체, 아니면 한국어 오류 목록을 돌려준다.
export function validateCustomFood(input = {}) {
  const errors = [];
  const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) errors.push('음식 이름을 입력해 주세요.');

  const servingAmount = toNumber(input.servingAmount);
  if (servingAmount === null || servingAmount <= 0 || servingAmount > 10000) {
    errors.push('기준량은 0보다 크고 10,000 이하로 입력해 주세요. (예: 500)');
  }
  const servingUnit = CUSTOM_FOOD_UNITS.includes(input.servingUnit) ? input.servingUnit : 'g';

  const nutrients = {};
  for (const key of NUTRIENT_KEYS) {
    const value = toNumber(input[key]);
    if (value === null) {
      nutrients[key] = '';
      continue;
    }
    if (value < 0 || value > 100000) {
      errors.push('영양 숫자는 0 이상으로 입력해 주세요.');
      nutrients[key] = '';
      continue;
    }
    nutrients[key] = Math.round(value * 100) / 100;
  }
  if (nutrients.calories === '') errors.push('열량(kcal)은 꼭 입력해 주세요. 포장지에 적힌 숫자를 적어주세요.');

  if (errors.length) return { ok: false, errors: [...new Set(errors)], food: null };
  return {
    ok: true,
    errors: [],
    food: { name, servingAmount, servingUnit, nutrients },
  };
}

export function listCustomFoods(storage = defaultStorage()) {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(CUSTOM_FOODS_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      const result = validateCustomFood({
        name: entry?.name,
        servingAmount: entry?.servingAmount,
        servingUnit: entry?.servingUnit,
        ...(entry?.nutrients || {}),
      });
      return result.ok
        ? [{ ...result.food, id: entry?.id || customFoodId(result.food), createdAt: entry?.createdAt || '' }]
        : [];
    });
  } catch {
    return [];
  }
}

function customFoodId(food) {
  return `custom-${normalizeCustomFoodName(food.name)}-${food.servingAmount}${food.servingUnit}`;
}

// 같은 이름+기준량으로 다시 등록하면 새로 쌓지 않고 숫자를 갱신한다.
export function saveCustomFood(input, storage = defaultStorage()) {
  const validated = validateCustomFood(input);
  if (!validated.ok) return { ok: false, errors: validated.errors, candidate: null };
  if (!storage) return { ok: false, errors: ['이 기기에 저장할 수 없어요. 브라우저 저장 공간을 확인해 주세요.'], candidate: null };

  const food = { ...validated.food, id: customFoodId(validated.food), createdAt: new Date().toISOString() };
  const existing = listCustomFoods(storage).filter((entry) => entry.id !== food.id);
  const next = [food, ...existing].slice(0, MAX_CUSTOM_FOODS);
  try {
    storage.setItem(CUSTOM_FOODS_KEY, JSON.stringify(next));
  } catch {
    return { ok: false, errors: ['이 기기에 저장할 수 없어요. 브라우저 저장 공간을 확인해 주세요.'], candidate: null };
  }
  return { ok: true, errors: [], candidate: toCustomFoodCandidate(food) };
}

export function deleteCustomFood(id, storage = defaultStorage()) {
  if (!storage) return false;
  try {
    const next = listCustomFoods(storage).filter((entry) => entry.id !== id);
    storage.setItem(CUSTOM_FOODS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function toCustomFoodCandidate(food) {
  return {
    id: food.id || customFoodId(food),
    kind: 'custom-food',
    name: food.name,
    grams: String(food.servingAmount),
    serving: `${food.servingAmount}${food.servingUnit}`,
    brand: '',
    category: '내가 등록한 음식',
    sourceLabel: '직접 등록 (포장지 숫자)',
    sourceUrl: '',
    official: false,
    nutrients: { ...food.nutrients },
    perServing: true,
    servingAmount: food.servingAmount,
    servingUnit: food.servingUnit,
  };
}

// 검색어와 이름이 겹치는 내 음식만 후보로 돌려준다. 정확 일치가 맨 앞.
export function searchCustomFoods(query, storage = defaultStorage()) {
  const normalized = normalizeCustomFoodName(query);
  if (!normalized) return [];
  return listCustomFoods(storage)
    .map((food) => {
      const name = normalizeCustomFoodName(food.name);
      let score = 0;
      if (name === normalized) score = 1000;
      else if (name.startsWith(normalized) || normalized.startsWith(name)) score = 800;
      else if (name.includes(normalized) || normalized.includes(name)) score = 600;
      return { food, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => toCustomFoodCandidate(item.food));
}
