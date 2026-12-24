// 음식 후보 매칭·비가식 제외·분석 품질 요약 (2026-12-19)
// 귤 사진이 "청귤 캐모마일티"로 잡히고 귤껍질까지 음식으로 뜨던 문제 대응:
//  - 정확 일치 > 접두 > 부분 포함 순으로 정렬하고, 같은 등급이면 짧은 이름(단일 식품) 우선
//  - 껍질·뼈·포장·식기 등 비가식 항목은 후보에서 제외
//  - CMS 요약 전송용 analysisQuality/corrections 계산
import { checkMealSanity } from './measurementConfidence.js';

const NON_EDIBLE_TERMS = [
  '껍질', '껍데기', '뼈', '꼭지', '씨앗', '포장지', '포장', '비닐', '봉지',
  '접시', '그릇', '수저', '젓가락', '빨대', '컵홀더', '냅킨', '테이블', '배경',
];

// 비가식 단어가 들어 있어도 실제 음식인 이름. 예전에는 부분 문자열만 봐서
// 뼈해장국·씨앗호떡 같은 정상 음식까지 후보에서 사라졌다.
const EDIBLE_NAME_EXCEPTIONS = ['뼈해장국', '씨앗호떡', '포장마차', '뼈없는', '껍질째'];

export function normalizeFoodName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^0-9a-z가-힣]/g, '');
}

export function isNonEdibleFoodName(name) {
  const normalized = normalizeFoodName(name);
  if (!normalized) return true;
  if (EDIBLE_NAME_EXCEPTIONS.some((term) => normalized.includes(normalizeFoodName(term)))) return false;
  return NON_EDIBLE_TERMS.some((term) => normalized.includes(normalizeFoodName(term)));
}

// 같은 음식을 다르게 부르는 표기. 매칭할 때만 한쪽으로 모아
// "달걀" 인식 결과가 "계란" 후보와 정확 일치로 잡히게 한다.
const SYNONYM_REPLACEMENTS = [
  [/달걀/g, '계란'],
  [/공기밥|흰쌀밥|쌀밥/g, '밥'],
  [/아이스아메리카노/g, '아메리카노'],
];

export function canonicalFoodName(value) {
  let name = normalizeFoodName(value);
  for (const [pattern, replacement] of SYNONYM_REPLACEMENTS) name = name.replace(pattern, replacement);
  return name;
}

// 후보 점수: 이름이 얼마나 겹치는지(커버리지)를 본다.
// 예전 등급 방식은 "김치찌개"를 찾을 때 "김치"(검색어가 후보로 시작)가
// "돼지고기김치찌개"(후보가 검색어를 포함)보다 앞섰다 — 짧은 부분 이름이
// 실제 요리를 이기는 문제라, 겹치는 길이가 긴 쪽을 우선한다.
function matchScore(candidateName, query) {
  if (candidateName === query) return 1000;
  if (candidateName.startsWith(query)) return 800 + (query.length / candidateName.length) * 100;
  if (candidateName.includes(query)) return 650 + (query.length / candidateName.length) * 100;
  if (query.startsWith(candidateName)) return 550 + (candidateName.length / query.length) * 100;
  if (query.includes(candidateName)) return 450 + (candidateName.length / query.length) * 100;
  // 공통 접두 길이만으로 약하게 정렬 (완전히 다른 이름들 사이의 순서 유지용)
  let common = 0;
  while (common < Math.min(candidateName.length, query.length) && candidateName[common] === query[common]) common += 1;
  return common * 10;
}

const BEVERAGE_SUFFIXES = ['라떼', '에이드', '스무디', '주스', '쥬스', '음료', '커피', '캐모마일티', '허브티', '녹차', '홍차', '보리차', '유자차', '생강차'];

function isBeverageName(name) {
  // '티'/'차' 한 글자만 보면 스파게티·김치 같은 음식까지 음료로 밀려난다.
  return BEVERAGE_SUFFIXES.some((term) => name.endsWith(term));
}

export function rankFoodCandidates(candidates, query) {
  const normalizedQuery = canonicalFoodName(query);
  const list = (candidates || []).filter((candidate) => candidate?.name && !isNonEdibleFoodName(candidate.name));
  if (!normalizedQuery) return list;
  const queryIsBeverage = isBeverageName(normalizedQuery);
  return list
    .map((candidate, index) => {
      const name = canonicalFoodName(candidate.name);
      let score = matchScore(name, normalizedQuery);
      // 단일 식품(귤)을 찾는데 음료·차 상품(청귤 캐모마일티)이 부분 일치로 앞지르지 않게 감점.
      // 검색어 자체가 음료면 감점하지 않는다.
      if (!queryIsBeverage && score < 800 && isBeverageName(name)) score -= 150;
      // 영양정보가 실제로 있는 후보를, 이름만 같은 빈 후보보다 조금 우선한다.
      if (candidate.nutrients) score += 5;
      if (candidate.official) score += 3;
      // 사용자가 직접 등록한 음식은 본인이 확인한 숫자라 같은 이름이면 공식 후보보다 우선한다.
      if (candidate.kind === 'custom-food') score += 10;
      return { candidate, index, score, length: name.length };
    })
    .sort((a, b) => b.score - a.score || a.length - b.length || a.index - b.index)
    .map((item) => item.candidate);
}

export function buildAnalysisQuality(reports) {
  const items = (reports || []).flatMap((report) => (Array.isArray(report?.items) ? report.items : []));
  const confidences = items
    .map((item) => Number(item.confidenceScore || 0))
    .filter((value) => value > 0 && value <= 1);
  const corrections = [];
  items.forEach((item) => {
    const from = String(item.recognizedName || '').trim();
    const to = String(item.foodName || item.name || '').trim();
    if (from && to && normalizeFoodName(from) !== normalizeFoodName(to)) {
      corrections.push({ from, to });
    }
  });
  const sanityFlags = (reports || []).flatMap((report) => checkMealSanity(report));
  const lowConfidenceItemCount = confidences.filter((value) => value < 0.6).length;
  const pendingItemCount = items.filter((item) => item.isPendingInfo).length;
  return {
    analysisQuality: {
      photoMealCount: (reports || []).length,
      itemCount: items.length,
      lowConfidenceItemCount,
      pendingItemCount,
      sanityFlagCount: sanityFlags.length,
      sanityFlagCodes: [...new Set(sanityFlags.map((flag) => flag.code))],
      // 트레이너가 먼저 봐야 하는 기록 표시. 점수 하나가 아니라 사유 기준으로 정한다.
      needsReview: lowConfidenceItemCount > 0 || pendingItemCount > 0 || sanityFlags.length > 0,
      correctedItemCount: corrections.length,
      averageConfidence: confidences.length
        ? Math.round((confidences.reduce((sum, value) => sum + value, 0) / confidences.length) * 100) / 100
        : 0,
      minConfidence: confidences.length ? Math.min(...confidences) : 0,
    },
    corrections: corrections.slice(0, 20),
  };
}
