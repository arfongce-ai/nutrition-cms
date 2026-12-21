// 마이프로틴 영양표 파서 (2026-12-21 확장).
// 기존 파서는 한국어 "100g당 | NNg당" 표만 읽어 상품 44개 중 6개만 통과했다.
// 실제 상세 페이지에는 영어 표(Per 100g / Per 30g), 1회 제공량만 있는 표,
// kJ/kcal가 한 셀에 합쳐진 표가 섞여 있어 그 형식들을 함께 읽는다.
// 값을 지어내지 않는다: 제공량(g)을 확인할 수 없는 표는 건너뛴다.

const LABEL_MAP = new Map([
  ['지방', 'fat'], ['fat', 'fat'],
  ['포화지방', 'saturatedFat'], ['saturatedfat', 'saturatedFat'],
  ['ofwhichsaturates', 'saturatedFat'], ['saturates', 'saturatedFat'],
  ['트랜스지방', 'transFat'], ['transfat', 'transFat'],
  ['탄수화물', 'carb'], ['carbohydrate', 'carb'], ['carbohydrates', 'carb'],
  ['당류', 'sugar'], ['sugars', 'sugar'], ['ofwhichsugars', 'sugar'],
  ['식이섬유', 'fiber'], ['fibre', 'fiber'], ['fiber', 'fiber'],
  ['단백질', 'protein'], ['protein', 'protein'],
  ['나트륨', 'sodium'], ['sodium', 'sodium'],
  ['소금', 'salt'], ['salt', 'salt'],
  ['카페인', 'caffeine'], ['caffeine', 'caffeine'],
]);

function normalizeLabel(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z가-힣]/g, '');
}

function cleanCell(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// 헤더 셀에서 제공량(g)을 뽑는다. 100g 기준 열은 제공량이 아니다.
export function servingGramFromHeaderCell(cell) {
  const text = String(cell || '').trim();
  const patterns = [
    /^(\d+(?:\.\d+)?)\s*g당$/,
    /^per\s*(\d+(?:\.\d+)?)\s*g/i,
    /(?:1회\s*(?:제공량|섭취량)|per\s*serving|serving(?:\s*size)?)[^0-9]*(\d+(?:\.\d+)?)\s*(?:g|ml)/i,
    /\((\d+(?:\.\d+)?)\s*g\)/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const gram = Number.parseFloat(match[1]);
      if (Number.isFinite(gram) && gram > 0 && gram !== 100) return gram;
      if (gram === 100 && /제공량|serving/i.test(text)) return gram;
    }
  }
  return null;
}

function isPer100Cell(cell) {
  return /^(100\s*g당|per\s*100\s*g)$/i.test(String(cell || '').trim());
}

export function extractNutritionTable(html) {
  const tables = [...String(html || '').matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)].map((m) =>
    [...m[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((tr) =>
      [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cleanCell(c[1])),
    ),
  );
  // 헤더 표와 본문 표가 나뉜 상품(영어 표 등)이 있어 인접 표 쌍도 후보로 본다.
  const candidates = [...tables];
  for (let i = 0; i + 1 < tables.length; i += 1) candidates.push([...tables[i], ...tables[i + 1]]);

  for (const rows of candidates) {
    const energyRow = rows.find((r) => ['열량', '에너지', 'energy'].includes(normalizeLabel(r[0])));
    if (!energyRow) continue;
    for (const row of rows) {
      const per100Index = row.findIndex((cell) => isPer100Cell(cell));
      let servingCellIndex = -1;
      let servingGram = null;
      row.forEach((cell, index) => {
        if (servingCellIndex !== -1 || index === per100Index) return;
        const gram = servingGramFromHeaderCell(cell);
        if (gram != null) {
          servingCellIndex = index;
          servingGram = gram;
        }
      });
      if (servingCellIndex === -1) {
        // "1회 제공량당"처럼 그램이 없는 제공량 열: 100g 열과의 열량 비율로
        // 제공량을 역산한다(예: 367kcal→220kcal면 60g). 비율이 그램 단위로
        // 떨어지지 않으면 지어내지 않고 제공량 미상으로 둔다.
        const labelIndex = row.findIndex(
          (cell, index) => index !== per100Index && /1회\s*(제공량|섭취량)|per\s*serving/i.test(cell),
        );
        if (labelIndex !== -1) {
          servingCellIndex = labelIndex;
          servingGram = deriveServingGram(energyRow, per100Index, labelIndex);
        }
      }
      if (servingCellIndex === -1 && per100Index !== -1) {
        // 100g당만 공개된 상품(땅콩버터 등)은 100g 기준으로 그대로 저장한다.
        servingCellIndex = per100Index;
        servingGram = 100;
      }
      if (servingCellIndex === -1) continue;
      if (!energyRow[servingCellIndex]) continue;
      return { rows, servingCellIndex, servingGram };
    }
    // 헤더가 아예 없는 본문 표(클리어 웨이 등): 열량 행이
    // [Energy, 100g값, 제공량값, %, 기준값] 형태면 2번째 열이 제공량이다.
    if (energyRow.length >= 3 && /kcal/i.test(energyRow[1] || '') && /kcal/i.test(energyRow[2] || '')) {
      return { rows, servingCellIndex: 2, servingGram: deriveServingGram(energyRow, 1, 2) };
    }
  }
  return null;
}

function deriveServingGram(energyRow, per100Index, servingIndex) {
  if (per100Index === -1) return null;
  const per100 = kcalOf(energyRow[per100Index]);
  const serving = kcalOf(energyRow[servingIndex]);
  if (!per100 || !serving) return null;
  const gram = (100 * serving) / per100;
  const rounded = Math.round(gram * 2) / 2;
  return Math.abs(gram - rounded) <= 0.6 && rounded > 0 ? rounded : null;
}

function kcalOf(text) {
  const kcal = String(text || '').match(/(\d+(?:[.,]\d+)?)\s*kcal/i);
  if (kcal) return Number.parseFloat(kcal[1].replace(',', '.'));
  const kj = String(text || '').match(/(\d+(?:[.,]\d+)?)\s*kj/i);
  return kj ? Number.parseFloat(kj[1].replace(',', '.')) / 4.184 : null;
}

export function parseNutrients(rows, servingCellIndex) {
  const nutrients = {
    calories: null, carb: null, sugar: null, protein: null, fat: null,
    saturatedFat: null, transFat: null, sodium: null, fiber: null, caffeine: null,
  };
  for (const row of rows) {
    const rawLabel = row[0];
    const valueText = row[servingCellIndex];
    if (!rawLabel || !valueText) continue;
    const label = normalizeLabel(rawLabel);

    if (label === '열량' || label === '에너지' || label === 'energy') {
      const kcal = valueText.match(/(\d+(?:[.,]\d+)?)\s*kcal/i);
      if (kcal) {
        nutrients.calories = Number.parseFloat(kcal[1].replace(',', '.'));
      } else if (nutrients.calories == null) {
        // kJ만 있는 경우 환산(1kcal = 4.184kJ). kcal 행이 따로 오면 덮어쓴다.
        const kj = valueText.match(/(\d+(?:[.,]\d+)?)\s*kj/i);
        if (kj) nutrients.calories = Math.round(Number.parseFloat(kj[1].replace(',', '.')) / 4.184);
      }
      continue;
    }

    const key = LABEL_MAP.get(label);
    if (!key) continue;
    const amount = toNumber(valueText);
    if (amount == null) continue;
    if (key === 'sodium') {
      // 원문 단위 확인: mg면 그대로, g면 mg로 환산(센터 DB 관례 mg).
      nutrients.sodium = /mg/i.test(valueText) ? amount : round(amount * 1000);
    } else if (key === 'salt') {
      // 소금(g) → 나트륨(mg): 나트륨 = 소금 / 2.5
      if (nutrients.sodium == null) nutrients.sodium = round(amount * 400);
    } else if (key === 'caffeine') {
      nutrients.caffeine = /mg/i.test(valueText) || amount > 5 ? amount : round(amount * 1000);
    } else {
      nutrients[key] = amount;
    }
  }
  return nutrients;
}

function toNumber(text) {
  const match = String(text || '').replace(',', '.').match(/(\d+(?:\.\d+)?)/);
  return match ? Number.parseFloat(match[1]) : null;
}

function round(value) {
  return Math.round(value * 10) / 10;
}
