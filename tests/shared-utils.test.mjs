import test from 'node:test';
import assert from 'node:assert/strict';

import { formatBeijingTime } from '../assets/time.mjs';
import {
  readStorageJson,
  readStorageText,
  writeStorageJson,
  writeStorageText,
} from '../assets/storage.mjs';
import { canvasToPngBlob } from '../assets/download.mjs';
import { createAvatarSheet } from '../assets/avatar.mjs';

test('formatBeijingTime 换算 UTC+8 并保留分隔符与回退值', () => {
  assert.equal(formatBeijingTime('2026-04-17T06:05:00Z'), '2026-04-17 14:05');
  assert.equal(formatBeijingTime('2026-04-17T18:30:00Z'), '2026-04-18 02:30');
  assert.equal(formatBeijingTime('2026-04-17T06:05:00Z', { separator: '/' }), '2026/04/17 14:05');
  assert.equal(formatBeijingTime(''), '');
  assert.equal(formatBeijingTime('', { fallback: '—' }), '—');
  assert.equal(formatBeijingTime('not-a-date'), 'not-a-date');
  assert.equal(formatBeijingTime('not-a-date', { fallback: '—' }), '—');
});

test('storage 封装安全读写并在异常或损坏数据时回退', () => {
  const map = new Map();
  const mock = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
  };
  assert.equal(readStorageText('missing', 'def', mock), 'def');
  assert.equal(writeStorageText('k', 42, mock), true);
  assert.equal(readStorageText('k', null, mock), '42');

  assert.equal(writeStorageJson('obj', { a: [1, 2] }, mock), true);
  assert.deepEqual(readStorageJson('obj', null, mock), { a: [1, 2] });

  map.set('broken', '{not-json');
  assert.deepEqual(readStorageJson('broken', [], mock), []);

  const brokenStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('quota'); },
  };
  assert.equal(readStorageText('k', 'fb', brokenStorage), 'fb');
  assert.equal(readStorageJson('k', 'fb', brokenStorage), 'fb');
  assert.equal(writeStorageText('k', 'v', brokenStorage), false);
  assert.equal(writeStorageJson('k', { a: 1 }, brokenStorage), false);
});

test('canvasToPngBlob 正常返回 Blob 并在空结果时拒绝', async () => {
  const fakeBlob = { size: 12, type: 'image/png' };
  const okCanvas = { toBlob: (cb) => cb(fakeBlob) };
  assert.equal(await canvasToPngBlob(okCanvas), fakeBlob);

  const badCanvas = { toBlob: (cb) => cb(null) };
  await assert.rejects(() => canvasToPngBlob(badCanvas, '失败提示'), /失败提示/);
});

test('createAvatarSheet 预计算网格位置并应用雪碧图样式', () => {
  assert.equal(createAvatarSheet(null, { baseUrl: 'https://example.com/usage/' }), null);
  const sheet = createAvatarSheet(
    { src: '../data/usage-avatars.webp', cols: 4, idx: { 10000: 0, 10005: 5 } },
    { baseUrl: 'https://example.com/usage/' },
  );
  assert.equal(sheet.url, 'https://example.com/data/usage-avatars.webp');
  assert.equal(sheet.rows, 1);
  assert.deepEqual(sheet.lookup(10005), {
    pos: 5,
    col: 1,
    row: 1,
    cols: 4,
    rows: 1,
    url: 'https://example.com/data/usage-avatars.webp',
  });
  assert.equal(sheet.lookup(99999), null);

  const el = { style: {} };
  assert.equal(sheet.applySprite(el, 10005, 30), true);
  assert.equal(el.style.backgroundImage, 'url("https://example.com/data/usage-avatars.webp")');
  assert.equal(el.style.backgroundSize, '120px 30px');
  assert.equal(el.style.backgroundPosition, '-30px -30px');

  const elAuto = { style: {} };
  assert.equal(sheet.applySprite(elAuto, 10005, 34, { autoHeight: true }), true);
  assert.equal(elAuto.style.backgroundSize, '136px auto');
  assert.equal(sheet.applySprite(elAuto, 99999, 34), false);
});
