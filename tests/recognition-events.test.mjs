import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost, sanitizeRecognitionEvent, summarizeRecognitionEvents } from '../functions/api/recognition-events.js';
import { buildRecognitionEventPayload } from '../src/services/recognitionEventSync.js';

test('익명 이벤트는 식별자·사진 필드를 받지 않는다', () => {
  const event = sanitizeRecognitionEvent({ recognizedName: '김치', confirmedName: '깍두기', confidence: 0.7, provider: 'openai', memberName: '테스트이름', image: 'data:...', deviceId: 'x' });
  assert.deepEqual(Object.keys(event).sort(), ['confidence', 'confirmedName', 'corrected', 'provider', 'recognizedName', 'sourceKind']);
  assert.equal(event.corrected, true);
});

test('클라이언트 payload에 이름·식별자가 없다', () => {
  const payload = buildRecognitionEventPayload([{ recognizedName: '김치', name: '깍두기', confidenceScore: 0.7, recognitionSource: 'openai', memberName: '테스트이름' }]);
  assert.ok(!JSON.stringify(payload).includes('테스트이름'));
  assert.equal(payload.events[0].corrected, true);
});

test('수정률 요약', () => {
  const summary = summarizeRecognitionEvents([
    { recognizedName: '김치', confirmedName: '깍두기', provider: 'openai' },
    { recognizedName: '밥', confirmedName: '밥', provider: 'openai' },
  ]);
  assert.equal(summary.correctionRate, 50);
  assert.equal(summary.byProvider.openai.total, 2);
});

test('테이블 미적용이면 202 migration_pending으로 앱을 막지 않는다', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
  try {
  const request = new Request('https://example.test/api/recognition-events', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify({ events: [{ recognizedName: '김치', confirmedName: '김치' }] }),
  });
  const env = { NUTRITION_DB: { prepare() { return { bind() { return { async run() { throw new Error('no such table'); } }; } }; } } };
  const response = await onRequestPost({ request, env });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).code, 'migration_pending');
  } finally { globalThis.fetch = originalFetch; }
});
