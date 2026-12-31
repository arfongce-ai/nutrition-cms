import test from 'node:test';
import assert from 'node:assert/strict';
import { reloadOnServiceWorkerUpdate } from '../src/services/serviceWorkerReload.js';

function setup(controller) {
  const container = new EventTarget();
  container.controller = controller;
  let reloads = 0;
  reloadOnServiceWorkerUpdate(container, () => { reloads += 1; });
  return { change: () => container.dispatchEvent(new Event('controllerchange')), count: () => reloads };
}

test('first install on a new device does not reload, so the one-time link code exchange can finish', () => {
  const page = setup(null);
  page.change();
  assert.equal(page.count(), 0);
  page.change();
  assert.equal(page.count(), 1, 'a later update still reloads');
});

test('an update on a device that already had the app reloads once', () => {
  const page = setup({});
  page.change();
  page.change();
  assert.equal(page.count(), 1);
});
