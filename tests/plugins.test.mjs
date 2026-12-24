import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatSize, isValidPlugin, shortHash } from '../plugins/core.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const [manifestRaw, navJs, pluginsHtml, pluginsCss] = await Promise.all([
  read('../data/plugins.json'),
  read('../assets/nav.js'),
  read('../plugins/index.html'),
  read('../plugins/style.css'),
]);

const manifest = JSON.parse(manifestRaw);

test('formatSize 正确格式化 B / KB / MB 与异常输入', () => {
  assert.equal(formatSize(0), '0 B');
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(2048), '2.0 KB');
  assert.equal(formatSize(403790), '394.3 KB');
  assert.equal(formatSize(1024 * 1024 * 2.5), '2.50 MB');
  assert.equal(formatSize(-1), '未知大小');
  assert.equal(formatSize('abc'), '未知大小');
});

test('shortHash 正确截断 SHA-256 并处理空值', () => {
  assert.equal(shortHash(''), '');
  assert.equal(shortHash(null), '');
  assert.equal(shortHash('ABCDEF0123456789'), 'abcdef012345…');
  assert.equal(shortHash('abc123', 12), 'abc123');
});

test('isValidPlugin 正确拦截缺失或非法字段', () => {
  const valid = {
    id: 'demo',
    name: '示例工具',
    version: 'v1.0',
    fileName: 'demo.zip',
    downloadUrl: 'https://github.com/BA-guihua/start/releases/download/plugins-v1/demo.zip',
    sizeBytes: 12345,
    sha256: 'a'.repeat(64),
    highlights: ['特性一'],
    usageSteps: ['步骤一'],
  };
  assert.equal(isValidPlugin(valid), true);
  assert.equal(isValidPlugin({ ...valid, downloadUrl: 'http://example.com/a.zip' }), false);
  assert.equal(isValidPlugin({ ...valid, sha256: 'bad' }), false);
  assert.equal(isValidPlugin({ ...valid, sizeBytes: 0 }), false);
  assert.equal(isValidPlugin({ ...valid, highlights: [] }), false);
  assert.equal(isValidPlugin({ ...valid, usageSteps: [] }), false);
  assert.equal(isValidPlugin(null), false);
});

test('data/plugins.json 清单包含 3 个合法的 plugins-v1 Release 插件', () => {
  assert.equal(manifest.releaseTag, 'plugins-v1');
  assert.equal(manifest.releaseUrl, 'https://github.com/BA-guihua/start/releases/tag/plugins-v1');
  assert.match(manifest.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(manifest.plugins));
  assert.equal(manifest.plugins.length, 3);

  const ids = manifest.plugins.map((item) => item.id);
  assert.deepEqual(ids, ['ba-pause-cutter', 'ba-axis-tool', 'mumu-point-tool']);

  for (const plugin of manifest.plugins) {
    assert.equal(isValidPlugin(plugin), true, `插件条目无效：${plugin.id}`);
    assert.ok(
      plugin.downloadUrl.startsWith('https://github.com/BA-guihua/start/releases/download/plugins-v1/'),
      `下载地址应指向 plugins-v1 Release：${plugin.downloadUrl}`,
    );
    assert.ok(plugin.downloadUrl.endsWith(plugin.fileName), `下载地址与文件名不一致：${plugin.fileName}`);
  }

  const axis = manifest.plugins.find((item) => item.id === 'ba-axis-tool');
  assert.equal(axis.version, 'v2.0');
  assert.equal(axis.fileName, 'ba-axis-tool-v2.0.zip');
  assert.equal(axis.sizeBytes, 501644);
  assert.equal(axis.sha256, '0f6fe3f758b0cbd8242fc402cddb704aa3d1e01e2d7c5fcccd19e1fc5fa431be');
});

test('导航与页面结构正确切换到插件下载', () => {
  assert.match(navJs, /path:\s*'plugins\/'/);
  assert.match(navJs, /插件下载/);
  assert.doesNotMatch(navJs, /meme\//);

  assert.match(pluginsHtml, /id="pluginList"/);
  assert.match(pluginsHtml, /id="status"/);
  assert.match(pluginsHtml, /src="app\.mjs"/);
  assert.match(pluginsCss, /\.plugins-page/);
});
