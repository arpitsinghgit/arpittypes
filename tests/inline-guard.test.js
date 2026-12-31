import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

/**
 * The inline script in <head> runs before app.js and is the only thing that can
 * rescue a browser which is being served an older build by a service worker.
 * It is inlined on purpose: a cached app.js cannot help here.
 */

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
const inline = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
const BUILD = /var BUILD = '([^']+)'/.exec(inline)[1];

function run({ hostname, controller = null, registrations = [], storage = {} }) {
  const calls = { unregistered: [], cachesDeleted: [], reloads: 0 };
  const localStorage = {
    getItem: (k) => (k in storage ? storage[k] : null),
    setItem: (k, v) => (storage[k] = v),
  };
  const sessionStorage = {
    getItem: () => null,
    setItem: () => {},
  };

  const navigator = {
    serviceWorker: {
      controller,
      getRegistrations: async () => registrations,
      register: async () => {},
    },
  };

  const context = {
    location: {
      hostname,
      reload: () => calls.reloads++,
    },
    navigator,
    localStorage,
    sessionStorage,
    window: {
      caches: {
        keys: async () => ['arpittypes-shell-v1', 'arpittypes-runtime-v1'],
        delete: async (k) => calls.cachesDeleted.push(k),
      },
    },
    Promise,
  };
  context.caches = context.window.caches; // the real window exposes it globally too
  context.window.localStorage = localStorage;
  context.window.sessionStorage = sessionStorage;
  context.window.location = context.location;

  vm.runInNewContext(inline, context);
  return { calls, storage };
}

const registration = () => ({
  unregister() {
    return Promise.resolve(true);
  },
});

test('the inline guard knows its build', () => {
  assert.match(BUILD, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(html.includes(`build ${BUILD}`), 'the footer stamp matches the guard');
});

test('a preview host drops every worker and reloads once', async () => {
  const removed = [];
  const reg = {
    unregister() {
      removed.push('x');
      return Promise.resolve(true);
    },
  };
  const { calls } = run({
    hostname: '3000-abc.e2b.app',
    registrations: [reg],
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(removed.length, 1, 'worker unregistered');
  assert.ok(calls.cachesDeleted.length >= 1, 'cache storage cleared');
  assert.equal(calls.reloads, 1, 'page reloaded once');
});

test('a preview host with no worker does nothing', async () => {
  const { calls } = run({ hostname: '3000-abc.e2b.app', registrations: [] });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.reloads, 0, 'no reload, no flicker');
});

test('production keeps its worker when the build has not changed', async () => {
  const { calls } = run({
    hostname: 'arpittypes.vercel.app',
    controller: {},
    registrations: [registration()],
    storage: { 'at.build': BUILD },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.reloads, 0);
  assert.deepEqual(calls.cachesDeleted, []);
});

test('production evicts a worker left over from an older build', async () => {
  const { calls, storage } = run({
    hostname: 'arpittypes.vercel.app',
    controller: {},
    registrations: [registration()],
    storage: { 'at.build': '2020-01-01T00:00Z' },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.cachesDeleted.length >= 1, 'stale caches removed');
  assert.equal(calls.reloads, 1, 'reloaded onto the new build');
  assert.equal(storage['at.build'], BUILD, 'build recorded');
});

test('a first visit to production never reloads', async () => {
  // on a genuine first visit no worker controls the page yet
  const { calls } = run({
    hostname: 'arpittypes.vercel.app',
    controller: null,
    registrations: [],
    storage: {},
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.reloads, 0, 'nothing to evict on a first visit');
  assert.deepEqual(calls.cachesDeleted, []);
});

test('a visitor carrying a worker from before this build is evicted once', async () => {
  // build stamp not recorded yet, but a worker is already in charge: that
  // worker belongs to an older build and is serving the older script
  const { calls, storage } = run({
    hostname: 'arpittypes.vercel.app',
    controller: {},
    registrations: [registration()],
    storage: {},
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.cachesDeleted.length >= 1, 'old caches dropped');
  assert.equal(calls.reloads, 1, 'reloaded onto this build');
  assert.equal(storage['at.build'], BUILD, 'build recorded for next time');
});
