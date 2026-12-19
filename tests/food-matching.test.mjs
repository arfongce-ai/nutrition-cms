import test from 'node:test';
import assert from 'node:assert/strict';
import { isNonEdibleFoodName, rankFoodCandidates, buildAnalysisQuality } from '../src/services/foodMatching.js';

test('귤 검색에서 단일 식품이 청귤 캐모마일티보다 앞선다', () => {
  const ranked = rankFoodCandidates([
    { name: '크리스피크림도넛 청귤 캐모마일티 ICE(L)' },
    { name: '귤' },
  ], '귤');
  assert.equal(ranked[0].name, '귤');
});

test('귤껍질 등 비가식 항목은 제외된다', () => {
  assert.equal(isNonEdibleFoodName('귤껍질'), true);
  assert.equal(isNonEdibleFoodName('귤'), false);
  const ranked = rankFoodCandidates([{ name: '귤껍질' }, { name: '귤' }], '귤');
  assert.deepEqual(ranked.map((item) => item.name), ['귤']);
});

test('analysisQuality와 corrections를 계산한다', () => {
  const { analysisQuality, corrections } = buildAnalysisQuality([
    { items: [
      { foodName: '귤', recognizedName: '청귤 캐모마일티', confidenceScore: 0.5 },
      { foodName: '밥', recognizedName: '밥', confidenceScore: 0.9 },
    ] },
  ]);
  assert.equal(analysisQuality.photoMealCount, 1);
  assert.equal(analysisQuality.itemCount, 2);
  assert.equal(analysisQuality.lowConfidenceItemCount, 1);
  assert.equal(analysisQuality.correctedItemCount, 1);
  assert.equal(analysisQuality.averageConfidence, 0.7);
  assert.deepEqual(corrections, [{ from: '청귤 캐모마일티', to: '귤' }]);
});
