import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deleteCustomFood,
  listCustomFoods,
  saveCustomFood,
  searchCustomFoods,
  validateCustomFood,
} from '../src/services/customFoodStore.js';
import { rankFoodCandidates } from '../src/services/foodMatching.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

test('맥주처럼 DB에 없는 제품을 포장지 숫자로 등록하면 후보로 돌아온다', () => {
  const storage = memoryStorage();
  const result = saveCustomFood(
    { name: '기린 이치방 맥주', servingAmount: 500, servingUnit: 'mL', calories: 200 },
    storage,
  );
  assert.equal(result.ok, true);
  assert.equal(result.candidate.kind, 'custom-food');
  assert.equal(result.candidate.serving, '500mL');
  assert.equal(result.candidate.perServing, true);
  assert.equal(result.candidate.servingAmount, 500);
  assert.equal(result.candidate.servingUnit, 'mL');
  assert.equal(result.candidate.nutrients.calories, 200);
  assert.equal(listCustomFoods(storage).length, 1);
});

test('등록한 음식은 다음 검색에서 정확 일치로 찾힌다', () => {
  const storage = memoryStorage();
  saveCustomFood({ name: '기린 이치방 맥주', servingAmount: 500, servingUnit: 'mL', calories: 200 }, storage);
  assert.equal(searchCustomFoods('기린 이치방 맥주', storage)[0]?.name, '기린 이치방 맥주');
  assert.equal(searchCustomFoods('기린', storage).length, 1);
  assert.equal(searchCustomFoods('콜라', storage).length, 0);
});

test('같은 이름·기준량으로 다시 등록하면 갱신되고 쌓이지 않는다', () => {
  const storage = memoryStorage();
  saveCustomFood({ name: '기린 이치방 맥주', servingAmount: 500, servingUnit: 'mL', calories: 200 }, storage);
  saveCustomFood({ name: '기린 이치방 맥주', servingAmount: 500, servingUnit: 'mL', calories: 210, carb: 15 }, storage);
  const foods = listCustomFoods(storage);
  assert.equal(foods.length, 1);
  assert.equal(foods[0].nutrients.calories, 210);
  assert.equal(foods[0].nutrients.carb, 15);
});

test('이름·기준량·열량이 없으면 등록되지 않는다', () => {
  assert.equal(validateCustomFood({ servingAmount: 500, servingUnit: 'mL', calories: 200 }).ok, false);
  assert.equal(validateCustomFood({ name: '맥주', servingAmount: 0, calories: 200 }).ok, false);
  assert.equal(validateCustomFood({ name: '맥주', servingAmount: 500, servingUnit: 'mL' }).ok, false);
  assert.equal(validateCustomFood({ name: '맥주', servingAmount: 500, servingUnit: 'mL', calories: -1 }).ok, false);
});

test('탄수·단백질·지방은 비워도 되고, 지우면 검색에서 사라진다', () => {
  const storage = memoryStorage();
  const { candidate } = saveCustomFood(
    { name: '동네 빵집 소금빵', servingAmount: 80, servingUnit: 'g', calories: 260 },
    storage,
  );
  assert.equal(candidate.nutrients.carb, '');
  assert.equal(deleteCustomFood(candidate.id, storage), true);
  assert.equal(searchCustomFoods('소금빵', storage).length, 0);
});

test('내 음식은 같은 이름의 공식 후보보다 앞에 온다', () => {
  const custom = { id: 'c1', kind: 'custom-food', name: '기린 이치방 맥주', nutrients: { calories: 200 } };
  const official = { id: 'o1', kind: 'official-product', name: '기린 이치방 맥주', official: true, nutrients: { calories: 190 } };
  const ranked = rankFoodCandidates([official, custom], '기린 이치방 맥주');
  assert.equal(ranked[0].id, 'c1');
});
