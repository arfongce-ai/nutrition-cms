import test from 'node:test';
import assert from 'node:assert/strict';
import { isNonEdibleFoodName, rankFoodCandidates } from '../src/services/foodMatching.js';
import { normalizeVisionFoods } from '../functions/api/vision-analyze.js';

// localStorage 목: recognitionLearningStore는 브라우저 전제를 둔다.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, v),
};
const { getLearnedCorrection } = await import('../src/services/recognitionLearningStore.js');
function seedCorrections(recognized, correctedList) {
  store.set('nutritionRecognitionLearning.v1', JSON.stringify(
    correctedList.map((correctedName) => ({ type: 'correction', recognizedName: recognized, correctedName })),
  ));
}

test('김치찌개 검색에서 김치보다 실제 요리가 앞선다', () => {
  const ranked = rankFoodCandidates([{ name: '김치' }, { name: '돼지고기김치찌개' }], '김치찌개');
  assert.equal(ranked[0].name, '돼지고기김치찌개');
});

test('달걀 인식은 계란 후보와 정확 일치로 잡힌다', () => {
  const ranked = rankFoodCandidates([{ name: '계란말이' }, { name: '계란' }], '달걀');
  assert.equal(ranked[0].name, '계란');
});

test('스파게티는 음료로 밀려나지 않고, 귤은 캐모마일티보다 앞선다', () => {
  assert.equal(rankFoodCandidates([{ name: '토마토스파게티' }, { name: '스파게티면' }], '스파게티')[0].name, '스파게티면');
  assert.equal(rankFoodCandidates([{ name: '청귤 캐모마일티' }, { name: '귤' }], '귤')[0].name, '귤');
  // 검색어 자체가 음료면 감점 없음
  assert.equal(rankFoodCandidates([{ name: '녹차' }, { name: '녹차아이스크림' }], '녹차')[0].name, '녹차');
});

test('뼈해장국·씨앗호떡은 비가식이 아니고 귤껍질은 비가식이다', () => {
  assert.equal(isNonEdibleFoodName('뼈해장국'), false);
  assert.equal(isNonEdibleFoodName('씨앗호떡'), false);
  assert.equal(isNonEdibleFoodName('귤껍질'), true);
  assert.equal(isNonEdibleFoodName('닭뼈'), true);
});

test('학습 보정은 과반일 때만 자동 적용된다', () => {
  seedCorrections('청귤티', ['귤', '귤']);
  assert.equal(getLearnedCorrection('청귤티')?.correctedName, '귤');
  seedCorrections('청귤티', ['귤', '귤', '오렌지', '오렌지']);
  assert.equal(getLearnedCorrection('청귤티'), null);
  seedCorrections('청귤티', ['귤', '귤', '오렌지', '한라봉', '레몬']);
  assert.equal(getLearnedCorrection('청귤티'), null);
});

test('비전 결과 중복은 합쳐지고 신뢰도순으로 정렬된다', () => {
  const foods = normalizeVisionFoods([
    { name: '김치', confidence: 0.6, estimatedGrams: 30, quantity: 1 },
    { name: '밥', confidence: 0.9, estimatedGrams: 210, quantity: 1 },
    { name: '김치', confidence: 0.7, estimatedGrams: 20, quantity: 1 },
    { name: '귤껍질', confidence: 0.9, estimatedGrams: 10, quantity: 1 },
    { name: '뼈해장국', confidence: 0.8, estimatedGrams: 400, quantity: 1 },
  ], 'cloudflare-gemma-fast');
  assert.deepEqual(foods.map((f) => f.name), ['밥', '뼈해장국', '김치']);
  assert.equal(foods[2].estimatedGrams, 50);
  assert.equal(foods[2].quantity, 2);
  assert.equal(foods[2].confidence, 0.7);
});

test('수량 대비 중량이 모순이면 중량을 비운다', () => {
  const foods = normalizeVisionFoods([
    { name: '귤', confidence: 0.8, estimatedGrams: 8, quantity: 4 },
    { name: '계란', confidence: 0.8, estimatedGrams: 100, quantity: 2 },
  ], 'openai');
  assert.equal(foods.find((f) => f.name === '귤').estimatedGrams, 0);
  assert.equal(foods.find((f) => f.name === '계란').estimatedGrams, 100);
});
