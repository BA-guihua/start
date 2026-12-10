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
  return { ok: true, status: 200, json: async () => payload };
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
