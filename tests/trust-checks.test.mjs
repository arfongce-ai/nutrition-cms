import test from 'node:test';
import assert from 'node:assert/strict';
import { assessMeasurementConfidence, checkMealSanity } from '../src/services/measurementConfidence.js';
import { buildAnalysisQuality } from '../src/services/foodMatching.js';

test('sanity flags oversized item, duplicate, macro mismatch, oversized meal', () => {
  const report = {
    items: [
      { name: '김밥', grams: 1500, calories: 900, carb: 10, protein: 5, fat: 2, nameConfirmed: true, portionConfirmed: true },
      { name: '김밥', grams: 200, calories: 300, carb: 50, protein: 10, fat: 7, nameConfirmed: true, portionConfirmed: true },
    ],
    totals: { calories: 2600 },
  };
  const codes = checkMealSanity(report).map((flag) => flag.code);
  assert.ok(codes.includes('oversized-item'));
  assert.ok(codes.includes('duplicate-item'));
  assert.ok(codes.includes('macro-mismatch'));
  assert.ok(codes.includes('oversized-meal'));
  const assessed = assessMeasurementConfidence(report);
  assert.equal(assessed.level, 'low');
  assert.ok(assessed.sanityFlags.length >= 4);
});

test('normal meal and alcohol are not flagged', () => {
  const report = {
    items: [
      { name: '현미밥', grams: 210, calories: 347, carb: 73.5, protein: 7.4, fat: 2.5, nameConfirmed: true, portionConfirmed: true },
      { name: '맥주', grams: 500, calories: 200, carb: 15, protein: 1, fat: 0, nameConfirmed: true, portionConfirmed: true },
    ],
    totals: { calories: 547 },
  };
  assert.deepEqual(checkMealSanity(report), []);
});

test('analysisQuality carries needsReview with reasons, not just a score', () => {
  const { analysisQuality } = buildAnalysisQuality([
    { items: [{ name: '불고기', confidenceScore: 0.5, grams: 200, calories: 300, carb: 20, protein: 25, fat: 15 }], totals: { calories: 300 } },
    { items: [{ name: '계란', confidenceScore: 0.9, grams: 50, calories: 75, carb: 1, protein: 6, fat: 5 }], totals: { calories: 75 } },
  ]);
  assert.equal(analysisQuality.needsReview, true);
  assert.equal(analysisQuality.lowConfidenceItemCount, 1);
  assert.equal(analysisQuality.sanityFlagCount, 0);
  const clean = buildAnalysisQuality([{ items: [{ name: '계란', confidenceScore: 0.9, grams: 50, calories: 75, carb: 1, protein: 6, fat: 5 }], totals: { calories: 75 } }]);
  assert.equal(clean.analysisQuality.needsReview, false);
});
