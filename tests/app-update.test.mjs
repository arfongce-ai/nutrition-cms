import assert from 'node:assert/strict';
import test from 'node:test';
import { extractBundlePath, isNewBundleAvailable } from '../src/services/appUpdate.js';

const html = (hash) => `<script type="module" crossorigin src="/assets/index-${hash}.js"></script>`;

test('진입 HTML에서 해시 번들 경로를 뽑는다', () => {
  assert.equal(extractBundlePath(html('B6RXxzg1')), '/assets/index-B6RXxzg1.js');
  assert.equal(extractBundlePath('<html></html>'), null);
  assert.equal(extractBundlePath(null), null);
});

test('번들 해시가 바뀌면 새 버전으로 본다', () => {
  assert.equal(isNewBundleAvailable('/assets/index-OLDHASH1.js', html('B6RXxzg1')), true);
  assert.equal(isNewBundleAvailable('/assets/index-B6RXxzg1.js', html('B6RXxzg1')), false);
});

test('비교할 수 없으면 새 버전으로 보지 않는다 (오탐 방지)', () => {
  assert.equal(isNewBundleAvailable(null, html('B6RXxzg1')), false);
  assert.equal(isNewBundleAvailable('/assets/index-B6RXxzg1.js', ''), false);
});
