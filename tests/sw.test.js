import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

/**
 * The service worker decides which app.js a visitor actually gets.
 *
 * It used to serve JS stale-while-revalidate while serving the document from
 * the network, so the first load after a deploy paired a NEW index.html with
 * the OLD script from cache: new buttons with no handlers, new ids the script
 * never set up. These tests pin the rule that caused it — code must go to the
 * network first, every time it is reachable.
 */

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'sw.js'), 'utf8');

const ORIGIN = 'https://arutypes.test';

class FakeResponse {
  constructor(body, { ok = true, type = 'basic', status = 200 } = {}) {
    this.body = body;
    this.ok = ok;
    this.type = type;
    this.status = status;
  }
  clone() {
    return new FakeResponse(this.body, this);
  }
  static error() {
    return new FakeResponse('', { ok: false, type: 'error', status: 0 });
  }
}

function makeRequest(path, { mode = 'no-cors', method = 'GET' } = {}) {
  return { url: `${ORIGIN}${path}`, mode, method, headers: {} };
}

function load({ cached = {}, network = async () => new FakeResponse('network') } = {}) {
  const listeners = {};
  const puts = [];
  const fetches = [];

  const keyOf = (req) => (typeof req === 'string' ? new URL(req, ORIGIN).href : req.url);

  const cache = {
    add: async () => {},
    put: async (req, res) => puts.push(keyOf(req)),
    match: async (req) => cached[keyOf(req)],
  };

  const context = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type, fn) => {
        (listeners[type] ??= []).push(fn);
      },
      skipWaiting: () => {},
      clients: { claim: () => Promise.resolve() },
    },
    caches: {
      open: async () => cache,
      match: async (req) => cached[keyOf(req)],
      keys: async () => [],
      delete: async () => true,
    },
    fetch: async (req) => {
      fetches.push(typeof req === 'string' ? req : req.url);
      return network(req);
    },
    URL,
    Response: FakeResponse,
    Promise,
    console,
  };

  vm.runInNewContext(source, context);

  const fire = async (request) => {
    let responded;
    listeners.fetch[0]({ request, respondWith: (p) => (responded = p) });
    return responded ? await responded : undefined;
  };

  return { fire, puts, fetches, listeners };
}

const text = (response) => response?.body;

test('code is fetched from the network even when a stale copy is cached', async () => {
  const { fire, fetches } = load({
    cached: { [`${ORIGIN}/app.js`]: new FakeResponse('STALE SCRIPT') },
    network: async () => new FakeResponse('FRESH SCRIPT'),
  });

  const response = await fire(makeRequest('/app.js'));
  assert.equal(text(response), 'FRESH SCRIPT', 'the cached script must not win');
  assert.ok(fetches.includes(`${ORIGIN}/app.js`), 'the network was actually asked');
});

test('the document is fetched from the network too', async () => {
  const { fire } = load({
    cached: { [`${ORIGIN}/`]: new FakeResponse('OLD DOC') },
    network: async () => new FakeResponse('NEW DOC'),
  });

  const response = await fire(makeRequest('/', { mode: 'navigate' }));
  assert.equal(text(response), 'NEW DOC');
});

test('fresh code replaces the cached copy', async () => {
  const { fire, puts } = load({
    network: async () => new FakeResponse('FRESH'),
  });

  await fire(makeRequest('/lib/audio.js'));
  assert.ok(
    puts.some((url) => url.endsWith('/lib/audio.js')),
    `cached anew: ${puts.join(', ')}`,
  );
});

test('images are still served from cache for speed', async () => {
  const { fire, fetches } = load({
    cached: { [`${ORIGIN}/assets/icon-192.png`]: new FakeResponse('PNG BYTES') },
    network: async () => new FakeResponse('NEW PNG'),
  });

  const response = await fire(makeRequest('/assets/icon-192.png'));
  assert.equal(text(response), 'PNG BYTES', 'static assets stay cache-first');
  // the background refresh still asks the network, but after answering
  assert.ok(fetches.every((url) => url.endsWith('.png')), 'only the asset was refreshed');
});

test('offline still works for both the document and the code', async () => {
  const offline = async () => {
    throw new Error('offline');
  };

  const nav = load({
    cached: { [`${ORIGIN}/index.html`]: new FakeResponse('CACHED DOC') },
    network: offline,
  });
  assert.equal(text(await nav.fire(makeRequest('/', { mode: 'navigate' }))), 'CACHED DOC');

  const js = load({
    cached: { [`${ORIGIN}/app.js`]: new FakeResponse('CACHED SCRIPT') },
    network: offline,
  });
  assert.equal(text(await js.fire(makeRequest('/app.js'))), 'CACHED SCRIPT');
});

test('cross-origin requests are left alone', async () => {
  const { listeners } = load();
  let responded;
  listeners.fetch[0]({
    request: { url: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono', method: 'GET', mode: 'cors' },
    respondWith: () => (responded = true),
  });
  assert.equal(responded, undefined, 'not intercepted');
});

test('non-GET requests are ignored', async () => {
  const { listeners } = load();
  let responded;
  listeners.fetch[0]({
    request: makeRequest('/app.js', { method: 'POST' }),
    respondWith: () => (responded = true),
  });
  assert.equal(responded, undefined);
});
