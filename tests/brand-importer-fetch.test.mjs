import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithRetry, isBlockedError, BrandSourceBlockedError } from '../scripts/lib/fetchWithRetry.mjs';
import { extractNutritionTable, parseNutrients } from '../scripts/lib/myproteinNutrition.mjs';

const noSleep = async () => {};
const okResponse = () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('ok').buffer });

test('fetchWithRetry: 연결 끊김 후 재시도해 성공한다', async () => {
  let calls = 0;
  const response = await fetchWithRetry('https://example.com', {
    sleepImpl: noSleep,
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) throw new Error('socket hang up');
      return okResponse();
    },
  });
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
});

test('fetchWithRetry: 5xx는 재시도, 403은 차단 오류로 즉시 구분한다', async () => {
  let calls = 0;
  await assert.rejects(
    fetchWithRetry('https://example.com', {
      sleepImpl: noSleep,
      fetchImpl: async () => {
        calls += 1;
        return { ok: false, status: 403 };
      },
    }),
    (error) => error instanceof BrandSourceBlockedError && isBlockedError(error),
  );
  assert.equal(calls, 1);

  calls = 0;
  const response = await fetchWithRetry('https://example.com', {
    sleepImpl: noSleep,
    fetchImpl: async () => {
      calls += 1;
      return calls < 2 ? { ok: false, status: 503 } : okResponse();
    },
  });
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test('마이프로틴 영어 표(Per 100g / Per 30g, kJ·kcal 합친 셀)를 읽는다', () => {
  const html = `<table>
    <tr><th>Typical Values</th><th>Per 100g</th><th>Per 30g</th></tr>
    <tr><td>Energy</td><td>1630kJ / 390kcal</td><td>489kJ / 117kcal</td></tr>
    <tr><td>Fat</td><td>6g</td><td>1.8g</td></tr>
    <tr><td>of which saturates</td><td>1g</td><td>0.3g</td></tr>
    <tr><td>Carbohydrate</td><td>10g</td><td>3g</td></tr>
    <tr><td>of which sugars</td><td>4g</td><td>1.2g</td></tr>
    <tr><td>Protein</td><td>75g</td><td>22.5g</td></tr>
    <tr><td>Salt</td><td>1.0g</td><td>0.3g</td></tr>
  </table>`;
  const table = extractNutritionTable(html);
  assert.equal(table.servingGram, 30);
  const nutrients = parseNutrients(table.rows, table.servingCellIndex);
  assert.equal(nutrients.calories, 117);
  assert.equal(nutrients.protein, 22.5);
  assert.equal(nutrients.saturatedFat, 0.3);
  assert.equal(nutrients.sodium, 120); // 소금 0.3g → 나트륨 120mg
});

test('마이프로틴 1회 제공량만 있는 한국어 표를 읽는다', () => {
  const html = `<table>
    <tr><th>영양정보</th><th>1회 제공량 (25g)</th></tr>
    <tr><td>열량</td><td>100kcal</td></tr>
    <tr><td>단백질</td><td>20g</td></tr>
    <tr><td>나트륨</td><td>0.15g</td></tr>
  </table>`;
  const table = extractNutritionTable(html);
  assert.equal(table.servingGram, 25);
  const nutrients = parseNutrients(table.rows, table.servingCellIndex);
  assert.equal(nutrients.calories, 100);
  assert.equal(nutrients.sodium, 150);
});

test('마이프로틴 기존 한국어 표(100g당 | 30g당)도 그대로 읽는다', () => {
  const html = `<table>
    <tr><th>일반적인 영양성분</th><th>100g당</th><th>30g당</th></tr>
    <tr><td>열량</td><td>1630kJ</td><td>489kJ</td></tr>
    <tr><td>열량</td><td>390kcal</td><td>117kcal</td></tr>
    <tr><td>단백질</td><td>75g</td><td>22.5g</td></tr>
  </table>`;
  const table = extractNutritionTable(html);
  assert.equal(table.servingGram, 30);
  assert.equal(parseNutrients(table.rows, table.servingCellIndex).calories, 117);
});

test('제공량을 확인할 수 없는 표는 건너뛴다', () => {
  const html = `<table><tr><th>유효성분</th><th>함량</th></tr><tr><td>크레아틴</td><td>5g</td></tr></table>`;
  assert.equal(extractNutritionTable(html), null);
});

test('헤더 표와 본문 표가 나뉜 영어 표를 읽는다', () => {
  const html = `<table><tr><td>NUTRITIONAL INFORMATION</td></tr>
    <tr><td>Typical Values</td><td>Per 100g</td><td>Per 30g</td></tr></table>
    <table><tr><td>Energy</td><td>381kcal</td><td>114kcal</td></tr>
    <tr><td>Protein</td><td>75g</td><td>22.5g</td></tr></table>`;
  const table = extractNutritionTable(html);
  assert.equal(table.servingGram, 30);
  assert.equal(parseNutrients(table.rows, table.servingCellIndex).calories, 114);
});

test('그램 없는 1회 제공량당 열은 열량 비율로 제공량을 역산한다', () => {
  const html = `<table>
    <tr><th></th><th>100g당</th><th>1회 제공량당</th></tr>
    <tr><td>열량</td><td>367kcal</td><td>220kcal</td></tr>
    <tr><td>단백질</td><td>50g</td><td>30g</td></tr></table>`;
  const table = extractNutritionTable(html);
  assert.equal(table.servingGram, 60);
  assert.equal(parseNutrients(table.rows, table.servingCellIndex).protein, 30);
});

test('100g당만 있는 표는 100g 기준으로 저장한다', () => {
  const html = `<table>
    <tr><th></th><th>100g당</th></tr>
    <tr><td>열량</td><td>628kcal</td></tr>
    <tr><td>지방</td><td>49g</td></tr></table>`;
  const table = extractNutritionTable(html);
  assert.equal(table.servingGram, 100);
  assert.equal(parseNutrients(table.rows, table.servingCellIndex).calories, 628);
});
