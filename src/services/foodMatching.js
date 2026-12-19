// 음식 후보 매칭·비가식 제외·분석 품질 요약 (2026-12-19)
// 귤 사진이 "청귤 캐모마일티"로 잡히고 귤껍질까지 음식으로 뜨던 문제 대응:
//  - 정확 일치 > 접두 > 부분 포함 순으로 정렬하고, 같은 등급이면 짧은 이름(단일 식품) 우선
//  - 껍질·뼈·포장·식기 등 비가식 항목은 후보에서 제외
//  - CMS 요약 전송용 analysisQuality/corrections 계산

const NON_EDIBLE_TERMS = [
  '껍질', '껍데기', '뼈', '꼭지', '씨앗', '포장지', '포장', '비닐', '봉지',
  '접시', '그릇', '수저', '젓가락', '빨대', '컵홀더', '냅킨', '테이블', '배경',
];

export function normalizeFoodName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^0-9a-z가-힣]/g, '');
}

export function isNonEdibleFoodName(name) {
  const normalized = normalizeFoodName(name);
  if (!normalized) return true;
  return NON_EDIBLE_TERMS.some((term) => normalized.includes(normalizeFoodName(term)));
}

function matchTier(candidateName, query) {
  if (candidateName === query) return 0;
  if (candidateName.startsWith(query)) return 1;
  if (query.startsWith(candidateName)) return 2;
  if (candidateName.includes(query)) return 3;
  if (query.includes(candidateName)) return 4;
  return 5;
}

const BEVERAGE_TERMS = ['티', '차', '커피', '라떼', '에이드', '주스', '쥬스', '스무디', '음료'];

export function rankFoodCandidates(candidates, query) {
  const normalizedQuery = normalizeFoodName(query);
  const list = (candidates || []).filter((candidate) => candidate?.name && !isNonEdibleFoodName(candidate.name));
  if (!normalizedQuery) return list;
  return list
    .map((candidate, index) => {
      const name = normalizeFoodName(candidate.name);
      const tier = matchTier(name, normalizedQuery);
      // 단일 식품(귤)을 찾는데 음료·차 상품(청귤 캐모마일티)이 부분 일치로 앞지르지 않게 후순위
      const beveragePenalty = tier >= 3 && BEVERAGE_TERMS.some((term) => name.endsWith(term) || name.includes('캐모마일')) ? 1 : 0;
      return { candidate, index, tier, beveragePenalty, length: name.length };
    })
    .sort((a, b) => a.tier - b.tier || a.beveragePenalty - b.beveragePenalty || a.length - b.length || a.index - b.index)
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
  return {
    analysisQuality: {
      photoMealCount: (reports || []).length,
      itemCount: items.length,
      lowConfidenceItemCount: confidences.filter((value) => value < 0.6).length,
      correctedItemCount: corrections.length,
      averageConfidence: confidences.length
        ? Math.round((confidences.reduce((sum, value) => sum + value, 0) / confidences.length) * 100) / 100
        : 0,
      minConfidence: confidences.length ? Math.min(...confidences) : 0,
    },
    corrections: corrections.slice(0, 20),
  };
}
