import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const swSource = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
const navSource = await readFile(new URL('../assets/nav.js', import.meta.url), 'utf8');

function createMockHeaders(init = {}) {
  const map = new Map(Object.entries(init).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  return {
    get(name) {
      return map.get(String(name).toLowerCase()) ?? null;
    },
  };
}

function createMockResponse(body, { status = 200, type = 'basic', headers = {} } = {}) {
  const response = {
    status,
    type,
    ok: status >= 200 && status < 300,
    headers: createMockHeaders(headers),
    async text() {
      return String(body);
    },
    clone() {
      return createMockResponse(body, { status, type, headers });
    },
  };
  return response;
}

function createMockRequest(url, { method = 'GET', cache = 'default', mode = 'cors' } = {}) {
  return { url: String(url), method, cache, mode };
}

function createSwHarness({ scope = 'https://ba-guihua.github.io/start/', fetchImpl } = {}) {
  const listeners = new Map();
  const cacheStores = new Map();
  const deletedCaches = [];
  const fetchCalls = [];
  let skipWaitingCalled = false;
  let clientsClaimCalled = false;

  function ensureStore(name) {
    if (!cacheStores.has(name)) cacheStores.set(name, new Map());
    return cacheStores.get(name);
  }

  function makeCacheObj(name) {
    const store = ensureStore(name);
    const putCalls = [];
    return {
      putCalls,
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        return store.get(key) ?? undefined;
      },
      async put(req, res) {
        const key = typeof req === 'string' ? req : req.url;
        putCalls.push(key);
        store.set(key, res);
      },
    };
  }

  const cacheObjects = new Map();
  const caches = {
    async open(name) {
      if (!cacheObjects.has(name)) cacheObjects.set(name, makeCacheObj(name));
      return cacheObjects.get(name);
    },
    async keys() {
      return [...cacheStores.keys()];
    },
    async delete(name) {
      deletedCaches.push(name);
      cacheObjects.delete(name);
      return cacheStores.delete(name);
    },
  };

  const fetch = async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    fetchCalls.push(url);
    if (fetchImpl) return fetchImpl(req);
    return createMockResponse(`body:${url}`);
  };

  const self = {
    location: new URL(`${scope}sw.js`),
    registration: { scope },
    clients: {
      async claim() {
        clientsClaimCalled = true;
      },
    },
    skipWaiting() {
      skipWaitingCalled = true;
      return Promise.resolve();
    },
    addEventListener(name, handler) {
      listeners.set(name, handler);
    },
  };

  const context = vm.createContext({
    self,
    caches,
    fetch,
    URL,
    Request: class MockRequest {
      constructor(url, init = {}) {
        this.url = String(url);
        this.method = init.method || 'GET';
        this.cache = init.cache || 'default';
        this.mode = init.mode || 'cors';
      }
    },
    Response: class MockResponse {},
    Promise,
    RegExp,
    console,
  });

  vm.runInContext(swSource, context, { filename: 'sw.js' });

  async function dispatchFetch(req) {
    const handler = listeners.get('fetch');
    let responded = false;
    let responsePromise = null;
    const waitUntilPromises = [];
    const event = {
      request: req,
      respondWith(p) {
        responded = true;
        responsePromise = Promise.resolve(p);
      },
      waitUntil(p) {
        waitUntilPromises.push(Promise.resolve(p));
      },
    };
    handler(event);
    const response = responded ? await responsePromise : undefined;
    return { responded, response, waitUntilPromises };
  }

  async function dispatchActivate() {
    const handler = listeners.get('activate');
    const waits = [];
    handler({ waitUntil: (p) => waits.push(Promise.resolve(p)) });
    await Promise.all(waits);
  }

  return {
    context,
    cacheStores,
    cacheObjects,
    deletedCaches,
    fetchCalls,
    get skipWaitingCalled() { return skipWaitingCalled; },
    get clientsClaimCalled() { return clientsClaimCalled; },
    dispatchFetch,
    dispatchActivate,
  };
}

test('classifyRequest 准确区分 static / shell / bypass（兼容子路径与根路径）', () => {
  const { context } = createSwHarness();
  const classify = (url, opts, scope = 'https://ba-guihua.github.io/start/') =>
    context.classifyRequest(createMockRequest(url, opts), scope);

  // static: 不变图片、礼物图标、离线库、模板
  assert.equal(classify('https://ba-guihua.github.io/start/assets/hero.jpg'), 'static');
  assert.equal(classify('https://ba-guihua.github.io/start/gift/assets/gifts/item_icon_favor_0.webp'), 'static');
  assert.equal(classify('https://ba-guihua.github.io/start/gift/vendor/tesseract/tesseract.min.js'), 'static');
  assert.equal(classify('https://ba-guihua.github.io/start/usage/excel/template.xlsx'), 'static');
  assert.equal(classify('http://127.0.0.1:8768/assets/hero.svg', {}, 'http://127.0.0.1:8768/'), 'static');

  // shell: HTML、CSS、JS/MJS 与头像雪碧图
  assert.equal(classify('https://ba-guihua.github.io/start/', { mode: 'navigate' }), 'shell');
  assert.equal(classify('https://ba-guihua.github.io/start/gift/', { mode: 'navigate' }), 'shell');
  assert.equal(classify('https://ba-guihua.github.io/start/assets/base.css'), 'shell');
  assert.equal(classify('https://ba-guihua.github.io/start/gift/app.mjs'), 'shell');
  assert.equal(classify('https://ba-guihua.github.io/start/data/usage-avatars.webp'), 'shell');
  assert.equal(classify('http://127.0.0.1:8768/plugins/', { mode: 'navigate' }, 'http://127.0.0.1:8768/'), 'shell');

  // bypass: data/*.json、手动刷新、sw.js、跨源、POST、作用域外
  assert.equal(classify('https://ba-guihua.github.io/start/data/calendar.json'), 'bypass');
  assert.equal(classify('https://ba-guihua.github.io/start/data/gift-items.json'), 'bypass');
  assert.equal(classify('https://ba-guihua.github.io/start/assets/hero.jpg?t=12345'), 'bypass');
  assert.equal(classify('https://ba-guihua.github.io/start/assets/base.css', { cache: 'no-store' }), 'bypass');
  assert.equal(classify('https://ba-guihua.github.io/start/sw.js'), 'bypass');
  assert.equal(classify('https://github.com/BA-guihua/start/releases/download/plugins-v1/a.zip'), 'bypass');
  assert.equal(classify('https://ba-guihua.github.io/start/index.html', { method: 'POST' }), 'bypass');
  assert.equal(classify('https://ba-guihua.github.io/other/index.html'), 'bypass');
});

test('static 策略为 Cache-First：命中后不再发请求，且不缓存 404', async () => {
  const harness = createSwHarness({
    fetchImpl: (req) => {
      if (req.url.includes('missing.webp')) return createMockResponse('not found', { status: 404 });
      return createMockResponse('img-v1', { status: 200, type: 'basic' });
    },
  });

  const url = 'https://ba-guihua.github.io/start/gift/assets/gifts/item_icon_favor_0.webp';
  const first = await harness.dispatchFetch(createMockRequest(url));
  assert.equal(first.responded, true);
  assert.equal(await first.response.text(), 'img-v1');
  assert.equal(harness.fetchCalls.length, 1);

  const second = await harness.dispatchFetch(createMockRequest(url));
  assert.equal(second.responded, true);
  assert.equal(await second.response.text(), 'img-v1');
  assert.equal(harness.fetchCalls.length, 1, '二次命中 static 缓存不应再发起网络请求');

  const missingUrl = 'https://ba-guihua.github.io/start/gift/assets/gifts/missing.webp';
  const missing = await harness.dispatchFetch(createMockRequest(missingUrl));
  assert.equal(missing.response.status, 404);
  assert.equal(harness.cacheStores.get('ba-nav-static-v1').has(missingUrl), false, '404 不应写入缓存');
});

test('shell 策略为 SWR：ETag 未变跳过写入，新版更新缓存', async () => {
  let version = 1;
  let etag = '"v1"';
  const harness = createSwHarness({
    fetchImpl: () => createMockResponse(`shell-v${version}`, {
      status: 200,
      type: 'basic',
      headers: { ETag: etag },
    }),
  });

  const url = 'https://ba-guihua.github.io/start/data/usage-avatars.webp';

  // 首次走网络并写入缓存
  const first = await harness.dispatchFetch(createMockRequest(url));
  assert.equal(await first.response.text(), 'shell-v1');
  const shellCache = harness.cacheObjects.get('ba-nav-shell-v1');
  assert.equal(shellCache.putCalls.length, 1);

  // 二次命中旧缓存，后台 ETag 未变 -> 不重写缓存
  const second = await harness.dispatchFetch(createMockRequest(url));
  assert.equal(await second.response.text(), 'shell-v1');
  await Promise.all(second.waitUntilPromises);
  assert.equal(shellCache.putCalls.length, 1, 'ETag 相同时应跳过无意义的 cache.put');

  // 后台内容更新 -> 立即返回旧版，后台写入新版
  version = 2;
  etag = '"v2"';
  const third = await harness.dispatchFetch(createMockRequest(url));
  assert.equal(await third.response.text(), 'shell-v1');
  await Promise.all(third.waitUntilPromises);
  assert.equal(shellCache.putCalls.length, 2, 'ETag 变化后应更新缓存');

  const fourth = await harness.dispatchFetch(createMockRequest(url));
  assert.equal(await fourth.response.text(), 'shell-v2');
  await Promise.all(fourth.waitUntilPromises);
});

test('activate 仅清理旧版本 static/shell 缓存，保留 ba-nav-data-v1', async () => {
  const harness = createSwHarness();
  await harness.context.caches.open('ba-nav-static-v0');
  await harness.context.caches.open('ba-nav-shell-v0');
  await harness.context.caches.open('ba-nav-static-v1');
  await harness.context.caches.open('ba-nav-shell-v1');
  await harness.context.caches.open('ba-nav-data-v1');
  await harness.context.caches.open('other-app-cache');

  await harness.dispatchActivate();
  assert.deepEqual(harness.deletedCaches.sort(), ['ba-nav-shell-v0', 'ba-nav-static-v0']);
  assert.equal(harness.cacheStores.has('ba-nav-static-v1'), true);
  assert.equal(harness.cacheStores.has('ba-nav-shell-v1'), true);
  assert.equal(harness.cacheStores.has('ba-nav-data-v1'), true, '绝不能删除 assets/data.mjs 的 ba-nav-data-v1');
  assert.equal(harness.cacheStores.has('other-app-cache'), true);
  assert.equal(harness.clientsClaimCalled, true);
});

test('assets/nav.js 通过 root 作用域正确注册 sw.js', () => {
  assert.match(navSource, /'serviceWorker' in navigator/);
  assert.match(navSource, /navigator\.serviceWorker\.register\(\s*new URL\('sw\.js', root\)\.href,\s*\{\s*scope:\s*root\.pathname\s*\}\s*\)/);
});
