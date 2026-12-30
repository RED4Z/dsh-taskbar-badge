import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { badgeCommand, normalizeCount } from '../index.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

async function mountClient(initialSnapshot, list) {
  const requests = [];
  let definition;
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value; } } },
    console: { warn() {}, log() {}, error() {} },
    fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  new vm.Script(await readFile(new URL('../client.js', import.meta.url), 'utf8'), { filename: 'client.js' }).runInContext(sandbox);
  assert.equal(definition.id, 'dsh-taskbar-badge');
  const plugin = definition.factory();
  assert.ok(plugin.inject.includes('uiSession:sessionStatus'));

  let snapshot = initialSnapshot;
  const statusListeners = new Set();
  const status = {
    getSnapshot: () => snapshot,
    subscribe(listener) { statusListeners.add(listener); return () => statusListeners.delete(listener); },
  };
  const sessions = {
    list: {
      getSnapshot: () => list,
      subscribe() { return () => {}; },
    },
  };
  const cleanups = [];
  plugin.apply({
    uiSession: { sessionStatus: status },
    sessions,
    effect(effect) {
      const cleanup = effect();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
  });
  return {
    plugin,
    requests,
    push(next) { snapshot = next; for (const listener of statusListeners) listener(); },
    dispose() { for (const cleanup of cleanups) cleanup(); },
  };
}

test('normalizeCount clamps and truncates counts', () => {
  assert.equal(normalizeCount(-1), 0);
  assert.equal(normalizeCount('3'), 3);
  assert.equal(normalizeCount(2.9), 2);
  assert.equal(normalizeCount(Number.NaN), 0);
  assert.equal(normalizeCount(5000), 999);
});

test('badgeCommand gives orange priority, then green, then clear', () => {
  assert.equal(badgeCommand({ pending: 0, completed: 0 }), 'clear');
  assert.equal(badgeCommand({ pending: 0, completed: 4 }), 'set green 4');
  assert.equal(badgeCommand({ pending: 2, completed: 9 }), 'set orange 2');
  assert.equal(badgeCommand({ pending: 2000, completed: 0 }), 'set orange 999');
});

test('client aggregates only user-facing sessions and reports updates', async () => {
  const list = {
    byId: {
      approval: { origin: 'user', blank: false },
      done: { origin: 'user', blank: false },
      running: { origin: 'user', blank: false },
      child: { origin: 'subagent', blank: false },
      side: { origin: 'side', blank: false },
      blank: { origin: 'user', blank: true },
    },
  };
  const snapshot = new Map([
    ['approval', { pendingInteraction: {}, completionUnread: true, running: false }],
    ['done', { pendingInteraction: undefined, completionUnread: true, running: false }],
    ['running', { pendingInteraction: undefined, completionUnread: true, running: true }],
    ['child', { pendingInteraction: {}, completionUnread: true, running: false }],
    ['side', { pendingInteraction: undefined, completionUnread: true, running: false }],
    ['blank', { pendingInteraction: {}, completionUnread: true, running: false }],
    ['missing', { pendingInteraction: {}, completionUnread: true, running: false }],
  ]);
  const mounted = await mountClient(snapshot, list);
  try {
    await tick();
    assert.deepEqual(mounted.requests[0], {
      url: '/__dsh-taskbar-badge/report',
      body: { pending: 1, completed: 1 },
    });
    assert.equal(mounted.requests.length, 1);

    mounted.push(new Map([
      ['approval', { pendingInteraction: undefined, completionUnread: false, running: true }],
      ['done', { pendingInteraction: undefined, completionUnread: true, running: false }],
    ]));
    await tick();
    assert.equal(mounted.requests.length, 2);
    assert.deepEqual(mounted.requests[1].body, { pending: 0, completed: 1 });
  } finally {
    mounted.dispose();
  }
});
