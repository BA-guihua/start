import assert from 'node:assert/strict';
import test from 'node:test';

import { readBytes, readJson } from '../assets/data.mjs';

const BASE = new URL('https://example.com/data/', 'https://example.com/');

function stubFetch(response) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (typeof response === 'function') return response(url, init);
    return response;
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function jsonResponse(payload) {
  const raw = JSON.stringify(payload);
  return { ok: true, status: 200, text: async () => raw, json: async () => payload };
}

function stubCaches() {
  const store = new Map();
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const mockCache = {
    async match(key) {
      return store.get(String(key)) ?? undefined;
    },
    async put(key, response) {
      store.set(String(key), response);
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async open() {
        return mockCache;
      },
    },
  });
  return {
    store,
    restore() {
      if (originalDescriptor) Object.defineProperty(globalThis, 'caches', originalDescriptor);
      else delete globalThis.caches;
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

test('按 base 解析路径并返回 JSON', async () => {
  const stub = stubFetch(jsonResponse({ ok: 1 }));
  try {
    assert.deepEqual(await readJson(BASE, 'usage/10000.json'), { ok: 1 });
    assert.equal(stub.calls[0].url, 'https://example.com/data/usage/10000.json');
    assert.equal(stub.calls[0].init, undefined, '默认走浏览器缓存的默认策略');
  } finally {
    stub.restore();
  }
});

test('bust 时加时间戳并禁用缓存', async () => {
  const stub = stubFetch(jsonResponse({}));
  try {
    await readJson(BASE, 'usage-index.json', { bust: true });
    const url = new URL(stub.calls[0].url);
    assert.equal(url.pathname, '/data/usage-index.json');
    assert.ok(Number(url.searchParams.get('t')) > 0, '时间戳参数应当存在');
    assert.deepEqual(stub.calls[0].init, { cache: 'no-store' });
  } finally {
    stub.restore();
  }
});

test('HTTP 失败时抛出带路径与状态码的错误', async () => {
  const stub = stubFetch({ ok: false, status: 404 });
  try {
    await assert.rejects(readJson(BASE, 'usage-index.json'), /读取 usage-index\.json 失败（HTTP 404）/);
  } finally {
    stub.restore();
  }
});

test('readBytes 返回二进制内容', async () => {
  const payload = new Uint8Array([1, 2, 3]).buffer;
  const stub = stubFetch({ ok: true, status: 200, arrayBuffer: async () => payload });
  try {
    const bytes = await readBytes(BASE, 'template.xlsx', { bust: true });
    assert.deepEqual(new Uint8Array(bytes), new Uint8Array([1, 2, 3]));
    assert.equal(new URL(stub.calls[0].url).pathname, '/data/template.xlsx');
  } finally {
    stub.restore();
  }
});

test('支持用模块 URL 作为 base 读同目录文件', async () => {
  const stub = stubFetch(jsonResponse({ ok: 2 }));
  try {
    const moduleUrl = 'https://example.com/usage/excel/app.mjs';
    assert.deepEqual(await readJson(moduleUrl, 'template.xlsx'), { ok: 2 });
    assert.equal(stub.calls[0].url, 'https://example.com/usage/excel/template.xlsx');
  } finally {
    stub.restore();
  }
});

test('swr 首次写入缓存，二次秒返且内容未变不触发 onUpdate', async () => {
  const cacheStub = stubCaches();
  const stub = stubFetch(() => jsonResponse({ v: 1 }));
  let updates = 0;
  try {
    assert.deepEqual(await readJson(BASE, 'calendar.json', { swr: true }), { v: 1 });
    assert.equal(cacheStub.store.size, 1);

    const second = await readJson(BASE, 'calendar.json', {
      swr: true,
      onUpdate: () => {
        updates += 1;
      },
    });
    assert.deepEqual(second, { v: 1 });
    await flushMicrotasks();
    assert.equal(stub.calls.length, 2, '二次调用应先返回缓存并在后台静默校验');
    assert.equal(updates, 0, '内容未变化不应触发 onUpdate');
  } finally {
    stub.restore();
    cacheStub.restore();
  }
});

test('swr 后台发现新数据时更新缓存并回调 onUpdate', async () => {
  const cacheStub = stubCaches();
  let version = 1;
  const stub = stubFetch(() => jsonResponse({ v: version }));
  const updated = [];
  try {
    assert.deepEqual(await readJson(BASE, 'calendar.json', { swr: true }), { v: 1 });
    version = 2;
    const immediate = await readJson(BASE, 'calendar.json', {
      swr: true,
      onUpdate: (data) => updated.push(data),
    });
    assert.deepEqual(immediate, { v: 1 }, '应立即返回旧缓存');
    await flushMicrotasks();
    assert.deepEqual(updated, [{ v: 2 }], '后台拿到新版应触发 onUpdate');

    const third = await readJson(BASE, 'calendar.json', { swr: true });
    assert.deepEqual(third, { v: 2 }, '缓存应已更新为新版');
    await flushMicrotasks();
  } finally {
    stub.restore();
    cacheStub.restore();
  }
});

test('bust 穿透网络并顺带刷新规范 URL 的缓存', async () => {
  const cacheStub = stubCaches();
  let version = 1;
  const stub = stubFetch(() => jsonResponse({ v: version }));
  try {
    await readJson(BASE, 'gift-items.json', { swr: true });
    version = 2;
    assert.deepEqual(await readJson(BASE, 'gift-items.json', { bust: true }), { v: 2 });
    assert.equal(cacheStub.store.size, 1, '缓存键不应包含时间戳参数');
    const cached = await cacheStub.store.get('https://example.com/data/gift-items.json').text();
    assert.deepEqual(JSON.parse(cached), { v: 2 });
  } finally {
    stub.restore();
    cacheStub.restore();
  }
});

test('caches 不可用或抛错时自动降级为普通 fetch', async () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async open() {
        throw new Error('caches disabled');
      },
    },
  });
  const stub = stubFetch(() => jsonResponse({ ok: 9 }));
  try {
    assert.deepEqual(await readJson(BASE, 'links.json', { swr: true }), { ok: 9 });
    assert.equal(stub.calls.length, 1);
  } finally {
    stub.restore();
    if (originalDescriptor) Object.defineProperty(globalThis, 'caches', originalDescriptor);
    else delete globalThis.caches;
  }
});
