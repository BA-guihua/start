import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

async function htmlFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'tmp') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await htmlFiles(path));
    else if (entry.name.endsWith('.html')) found.push(path);
  }
  return found;
}

const files = await htmlFiles(root);

test('存在首页', () => {
  assert.ok(files.some((file) => file === join(root, 'index.html')), '缺少 index.html');
});

for (const file of files) {
  const name = relative(root, file).replaceAll('\\', '/');

  test(`${name} 引用的本地资源都存在`, async () => {
    const html = await readFile(file, 'utf8');
    const references = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
    for (const reference of references) {
      if (/^(https?:|data:|mailto:|#|\/\/)/.test(reference)) continue;
      const clean = reference.split('#')[0].split('?')[0];
      if (!clean) continue;
      const target = resolve(dirname(file), clean);
      if (clean.endsWith('/')) {
        assert.ok(existsSync(join(target, 'index.html')), `${name} 引用了不存在的目录：${reference}`);
      } else {
        assert.ok(existsSync(target), `${name} 引用了不存在的文件：${reference}`);
      }
    }
  });
}
