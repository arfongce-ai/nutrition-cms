import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyMemberConnection } from '../functions/_shared/memberAuth.js';
import { onRequestPost as visionPost } from '../functions/api/vision-analyze.js';
import { onRequestPost as eventsPost } from '../functions/api/recognition-events.js';
import { onRequestPost as feedbackPost } from '../functions/api/recognition-feedback.js';

const req = (headers = {}) => new Request('https://example.test/api/x', { method: 'POST', headers });

test('토큰 없으면 401이고 CMS를 호출하지 않는다', async () => {
  let called = false;
  const result = await verifyMemberConnection(req(), {}, async () => { called = true; });
  assert.equal(result.status, 401);
  assert.equal(result.code, 'AUTH_REQUIRED');
  assert.equal(called, false);
});

test('유효한 연결토큰이면 통과한다', async () => {
  const result = await verifyMemberConnection(
    req({ authorization: 'Bearer test-token' }), {},
    async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
  assert.equal(result.ok, true);
});

test('CMS가 거절하면 그 상태·코드를 전달한다', async () => {
  const result = await verifyMemberConnection(
    req({ authorization: 'Bearer test-token' }), {},
    async () => new Response(JSON.stringify({ ok: false, code: 'LINK_DISCONNECTED', message: '연결이 해제되었습니다.' }), { status: 403 }),
  );
  assert.equal(result.status, 403);
  assert.equal(result.code, 'LINK_DISCONNECTED');
});

test('CMS 무응답이면 503으로 닫힌 실패한다', async () => {
  const result = await verifyMemberConnection(
    req({ authorization: 'Bearer test-token' }), {},
    async () => { throw new Error('down'); },
  );
  assert.equal(result.status, 503);
});

test('무인증 vision 요청은 AI를 호출하지 않고 401', async () => {
  let aiCalled = false;
  const env = { AI: { run: async () => { aiCalled = true; return {}; } } };
  const response = await visionPost({ request: req({ 'content-type': 'application/json' }), env });
  assert.equal(response.status, 401);
  assert.equal(aiCalled, false);
});

test('무인증 events/feedback 요청은 401', async () => {
  const events = await eventsPost({ request: req(), env: {} });
  assert.equal(events.status, 401);
  const feedback = await feedbackPost({ request: req(), env: {} });
  assert.equal(feedback.status, 401);
});
