import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [html, script, css] = await Promise.all([
  readFile(new URL('../usage/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../usage/app.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../usage/style.css', import.meta.url), 'utf8'),
]);

test('查询页从目录读取招募类型并渲染徽标', () => {
  assert.match(script, /loadJson\('usage-catalog\.json'/, '目录是招募类型的唯一来源');
  assert.match(script, /RECRUIT_CLASS/, '需要类型到样式的映射');
  assert.match(script, /recruitChip\(student\.id\)/, '学生详情头部应插入徽标');
});

test('招募类型徽标有四种配色', () => {
  for (const chip of ['常驻', '限定', '活动赠送', 'FES限定']) {
    assert.match(script, new RegExp(`${chip}: 'r-`), `缺少 ${chip} 的映射`);
  }
  for (const name of ['r-perm', 'r-limit', 'r-event', 'r-fes']) {
    assert.match(css, new RegExp(`\\.recruit\\.${name}`), `缺少 .recruit.${name} 样式`);
  }
});

test('出场率查询页隐藏 Excel 导出入口', () => {
  assert.match(html, /<a\s[^>]*id="excel-link"[^>]*\bhidden\b/, 'Excel 导出入口应带 hidden 属性');
  assert.match(css, /\.excel-link\[hidden\]\s*\{\s*display:\s*none;?\s*\}/, '需要防止 .btn-refresh 的 display:flex 覆盖 [hidden]');
});
