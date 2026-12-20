import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../functions/api/nutrition-search.js';

// D1 한도 초과(2026-12-19) 재발 방지: 공공 검색이 풀스캔 쿼리를 만들지 않는지
// 실제 DB 없이 prepare된 SQL/바인딩으로 검증한다.

function mockDb({ failMatch = false } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, binds: null };
      calls.push(call);
      return {
        bind(...binds) {
          call.binds = binds;
          return {
            async all() {
              if (failMatch && sql.includes('MATCH')) throw new Error('no such table: public_foods_fts');
              if (sql.includes('brand_menus')) return { results: [], meta: { rows_read: 3 } };
              if (sql.includes('food_name = ?1')) {
                return {
                  results: [{ food_id: 1, food_name: '김치찌개', calories_kcal: 100 }],
                  meta: { rows_read: 1 },
                };
              }
              return {
                results: [
                  { food_id: 1, food_name: '김치찌개', calories_kcal: 100 },
                  { food_id: 2, food_name: '김치찌개 라면', calories_kcal: 400 },
                ],
                meta: { rows_read: 12 },
              };
            },
          };
        },
      };
    },
  };
}

async function search(query, db, { cacheMode = 'ok' } = {}) {
  const cacheKeys = [];
  const waits = [];
  if (cacheMode === 'none') delete globalThis.caches;
  else globalThis.caches = {
    default: {
      async match(key) {
        cacheKeys.push(key.url);
        if (cacheMode === 'throw') throw new Error('cache down');
        return null;
      },
      async put() { if (cacheMode === 'throw') throw new Error('cache down'); },
    },
  };
  // 실제 Pages Functions 컨텍스트 모양: waitUntil 직접 전달, ctx 없음.
  const response = await onRequestGet({
    request: new Request(`https://example.test/api/nutrition-search?q=${encodeURIComponent(query)}&limit=8`),
    env: { NUTRITION_DB: db },
    waitUntil(promise) { waits.push(promise); },
  });
  await Promise.allSettled(waits);
  return { response, body: await response.json(), cacheKeys };
}

test('3글자 이상은 trigram MATCH 1회 + matched 상한으로 검색한다', async () => {
  const db = mockDb();
  const { body } = await search('김치 찌개', db);
  const matchCalls = db.calls.filter((call) => call.sql.includes('MATCH'));
  assert.equal(matchCalls.length, 1);
  assert.ok(!matchCalls[0].sql.includes('UNION'));
  assert.ok(!/food_name LIKE \?1 ESCAPE/.test(matchCalls[0].sql));
  // 공백 제거·정규화된 검색어로 MATCH, matched LIMIT = limit*10
  assert.equal(matchCalls[0].binds[0], '{food_name search_name} : "김치찌개"');
  assert.equal(matchCalls[0].binds[1], 80);
  // 완전일치가 앞에 오고 중복(food_id 1)은 한 번만
  assert.deepEqual(body.candidates.map((candidate) => candidate.name), ['김치찌개', '김치찌개 라면']);
});

test('1~2글자는 범위 접두 검색을 쓰고 MATCH/앞 와일드카드 LIKE를 쓰지 않는다', async () => {
  const db = mockDb();
  await search('김치', db);
  const publicCalls = db.calls.filter((call) => call.sql.includes('public_foods') && !call.sql.includes('brand_menus'));
  assert.ok(publicCalls.some((call) => call.sql.includes('food_name >= ?1 AND food_name < ?2')));
  assert.ok(!publicCalls.some((call) => call.sql.includes('MATCH')));
  assert.ok(!db.calls.some((call) => call.binds?.some((bind) => typeof bind === 'string' && bind.startsWith('%')) && call.sql.includes('public_foods_fts')));
});

test('FTS 조회가 실패해도 풀스캔 LIKE로 폴백하지 않고 완전일치만 반환한다', async () => {
  const db = mockDb({ failMatch: true });
  const { body } = await search('김치찌개', db);
  assert.deepEqual(body.candidates.map((candidate) => candidate.name), ['김치찌개']);
  // 폴백 풀스캔(6개 컬럼 OR LIKE)이 없어야 한다
  assert.ok(!db.calls.some((call) => call.sql.includes('manufacturer_name LIKE')));
  assert.ok(!db.calls.some((call) => call.sql.includes('report_no LIKE')));
});

test('캐시 키는 공백·대소문자 표기와 무관하게 정규화된다', async () => {
  const first = await search('김치 찌개', mockDb());
  const second = await search('김치찌개', mockDb());
  assert.equal(first.cacheKeys[0], second.cacheKeys[0]);
});


test('Pages 컨텍스트(ctx 없음)에서도 200과 meta를 반환한다', async () => {
  const { response, body } = await search('김치찌개', mockDb());
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.meta, { official: 'ok', publicExact: 'ok', publicMatch: 'fts', degraded: false });
});

test('캐시가 없거나 캐시 예외여도 검색은 죽지 않는다', async () => {
  for (const cacheMode of ['none', 'throw']) {
    const { response, body } = await search('김치찌개', mockDb(), { cacheMode });
    assert.equal(response.status, 200, cacheMode);
    assert.equal(body.candidates[0].name, '김치찌개');
  }
});

test('FTS 실패는 meta.degraded로 드러나고 완전일치는 유지된다', async () => {
  const { body } = await search('김치찌개', mockDb({ failMatch: true }));
  assert.equal(body.meta.publicMatch, 'unavailable');
  assert.equal(body.meta.degraded, true);
  assert.deepEqual(body.candidates.map((c) => c.name), ['김치찌개']);
});

test('D1 전체 실패여도 1101이 아니라 JSON으로 응답한다', async () => {
  const db = { prepare() { return { bind() { return { async all() { throw new Error('d1 down'); } }; } }; } };
  const { response, body } = await search('김치찌개', db);
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.candidates, []);
  assert.equal(body.meta.degraded, true);
});
