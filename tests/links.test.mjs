import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const links = JSON.parse(await readFile(new URL('../data/links.json', import.meta.url), 'utf8'));

test('链接清单是非空数组', () => {
  assert.ok(Array.isArray(links));
  assert.ok(links.length > 0);
});

test('每条链接字段完整且使用 https', () => {
  for (const link of links) {
    assert.equal(typeof link.name, 'string', `name 类型错误：${JSON.stringify(link)}`);
    assert.ok(link.name.trim(), 'name 不能为空');
    assert.match(link.url, /^https:\/\//, `url 必须是 https：${link.url}`);
    assert.equal(typeof link.note, 'string', `note 类型错误：${JSON.stringify(link)}`);
  }
});

test('链接名称与地址不重复', () => {
  const urls = links.map((link) => link.url);
  const names = links.map((link) => link.name);
  assert.equal(new Set(urls).size, urls.length, '存在重复地址');
  assert.equal(new Set(names).size, names.length, '存在重复名称');
});

test('包含官网与百科入口', () => {
  const urls = links.map((link) => link.url);
  assert.ok(urls.includes('https://bluearchive-cn.com/'), '缺少沙勒官网');
  assert.ok(urls.includes('https://kivo.wiki/'), '缺少古书馆 wiki');
});
