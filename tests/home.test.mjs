import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const [html, script, css] = await Promise.all([
  read('../index.html'),
  read('../assets/home.js'),
  read('../assets/home.css'),
]);

test('首页挂载快捷链接容器与脚本', () => {
  assert.match(html, /id="quickLinks"/);
  assert.match(html, /assets\/home\.js/);
});

test('首页提供四个功能入口（含插件下载且不含表情包生成）', () => {
  assert.match(html, /href="calendar\/"/);
  assert.match(html, /href="gift\/"/);
  assert.match(html, /href="usage\/"/);
  assert.match(html, /href="plugins\/"/);
  assert.match(html, /插件下载/);
  assert.doesNotMatch(html, /href="meme\/"/);
});

test('快捷链接同时展示名称与备注', () => {
  assert.match(script, /createElement\('strong'\)/, '链接名称应放在 strong 里');
  assert.match(script, /createElement\('small'\)/, '链接备注应放在 small 里');
  assert.match(script, /link\.note/, '备注不应只停留在 title 提示');
});

test('快捷链接桌面端排成四列两行，窄屏降为两列', () => {
  const grid = /\.quick-links\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/;
  assert.match(css, grid, '桌面端应为四列网格');
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.quick-links\s*\{[^}]*repeat\(2,/m, '窄屏应降为两列');
});

test('页面留白比紧凑版更宽松', () => {
  const main = /main\s*\{[^}]*width:\s*min\(1180px[^}]*padding:\s*clamp\(56px[^}]*88px/s;
  assert.match(css, main, 'main 宽度与上下留白应放宽');
  assert.match(css, /\.tiles\s*\{[^}]*gap:\s*22px/, '功能卡片间距应放宽');
});

test('首页主视觉使用自定义头图', () => {
  assert.match(html, /class="hero-image"[^>]*src="assets\/hero\.jpg"/);
});
