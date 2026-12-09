import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  BRACKETS,
  battleLabel,
  buildEntries,
  buildStudent,
  calculateStatistics,
  coverageIssues,
  entryKey,
  formatBeijingTime,
  formatDate,
  markText,
  normalizeRules,
  prepareModel,
  rankStudents,
  ruleKey,
  selectRange,
  studentSearchText,
  undatedStudents,
} from '../usage/excel/statistics.mjs';
import { LAYOUT, buildWorkbook, columnLetter, columnIndex } from '../usage/excel/workbook.mjs';
import { FIRST_ID, LAST_ID, RULES, loadFixture } from './fixtures/usage-excel/fixture.mjs';

const require = createRequire(import.meta.url);
const JSZip = require('../usage/excel/vendor/jszip.min.js');

const templatePath = fileURLToPath(new URL('../usage/excel/template.xlsx', import.meta.url));

const { catalog, compact } = await loadFixture();
const model = prepareModel(catalog);

function panel(result, bracket) {
  const found = result.panels.find((item) => item.bracket === bracket);
  assert.ok(found, `缺少分段 ${bracket}`);
  return found;
}

async function calculate(rules = [], { firstId = FIRST_ID, lastId = LAST_ID, onLoadFull } = {}) {
  const { loadFull } = await loadFixture();
  const spy = async (year) => {
    if (onLoadFull) onLoadFull(year);
    return loadFull(year);
  };
  return calculateStatistics({ model, snapshot: compact, firstId, lastId, rules, loadFull: spy });
}

const byId = (results, id) => results.find((result) => result.id === id);

// —— 统计口径 ——

test('场次目录按日期升序、学生按实装顺序排序', () => {
  const shuffled = prepareModel({
    ...catalog,
    students: [...catalog.students].reverse(),
    battles: [...catalog.battles].reverse(),
  });
  assert.deepEqual(shuffled.students.map((student) => student.id), [10000, 10001, 10002, 10003, 10004]);
  assert.equal(shuffled.oldestDate, 20240301);
  assert.equal(shuffled.latestDate, 20250901);
  assert.equal(shuffled.periodCount, 19);
  assert.equal(shuffled.latest.TA.title, '黑白');
  assert.equal(shuffled.latest.GA.title, '耶索德');
});

test('首尾学生均计入，按实装顺序取闭区间', () => {
  assert.deepEqual(selectRange(model, 10000, 10004).map((student) => student.id),
    [10000, 10001, 10002, 10003, 10004]);
  assert.deepEqual(selectRange(model, 10001, 10002).map((student) => student.id), [10001, 10002]);
  assert.deepEqual(selectRange(model, 10002, 10002).map((student) => student.id), [10002]);
  assert.throws(() => selectRange(model, 10003, 10001), /请选择有效的首尾学生/);
  assert.throws(() => selectRange(model, 99999, 10001), /请选择有效的首尾学生/);
});

test('默认使用率严格大于 20% 才计入', async () => {
  const results = await calculate();
  const first = panel(byId(results, 10000), '1-20000名');
  // 20% 的 S4 与 19% 的 S6 都不计入，21% 的 S5 计入。
  assert.equal(first.metrics[0], 4);
  const keys = first.details.map((detail) => detail.battle.k);
  assert.ok(!keys.includes('JP/20240601.db|'));
});

test('同一期大决战的多种护甲合计为一次', async () => {
  const results = await calculate();
  const result = byId(results, 10000);
  const first = panel(result, '1-20000名');
  // 两种护甲都计入平均值（(50+30+40+25+21)/5），但出场次数只算一期。
  assert.equal(first.metrics[0], 4, '两种护甲只计一期');
  assert.equal(first.metrics[1], 33.2);
  assert.ok(first.details.some((detail) => detail.battle.k === 'JP/20240501.db|Heavy'));

  const row = result.raidRows.find((item) => item.battle.db === 'JP/20240501.db');
  assert.deepEqual(row.marks[0], ['Heavy', 'Light']);
  assert.equal(result.raidRows.length, 5);
});

test('同一分段只出场一期时平均值留空', async () => {
  const results = await calculate();
  assert.deepEqual(panel(byId(results, 10000), 'Lunatic难度').metrics, [1, null, 30, 6]);
  assert.deepEqual(panel(byId(results, 10002), '1-20000名').metrics, [1, null, 25, 10]);
  assert.deepEqual(panel(byId(results, 10002), '1-1000名').metrics, [null, null, null, null]);
});

test('平均值、最高使用率与最高自出率', async () => {
  const results = await calculate();
  const first = panel(byId(results, 10000), '1-20000名');
  assert.equal(first.metrics[1], 33.2);
  assert.equal(first.metrics[2], 50);
  assert.equal(first.metrics[3], 30);
  assert.equal(first.best.battle.k, 'JP/20240301.db|');
  assert.equal(first.topOwn.battle.k, 'JP/20240501.db|Heavy');
  assert.equal(first.details.length, 3);
  assert.deepEqual(first.details.map((detail) => detail.u), [50, 40, 30]);
});

test('各指标单独排名，空值不参与排名，并列同名次', async () => {
  const results = await calculate();
  const one = byId(results, 10000);
  const three = byId(results, 10003);
  const two = byId(results, 10001);
  const five = byId(results, 10004);

  assert.deepEqual(panel(one, '1-20000名').ranks, [[2, 5], [3, 4], [3, 5], [1, 5]]);
  assert.deepEqual(panel(two, '1-20000名').ranks, [[3, 5], [2, 4], [2, 5], [3, 5]]);
  assert.deepEqual(panel(three, '1-20000名').ranks, [[3, 5], [1, 4], [1, 5], [1, 5]]);
  assert.deepEqual(panel(five, '1-20000名').ranks, [[1, 5], [4, 4], [4, 5], [4, 5]]);
  assert.deepEqual(panel(byId(results, 10002), '1-20000名').ranks, [[5, 5], null, [4, 5], [4, 5]]);

  // Lunatic 只有两人有数据，平均值全部留空。
  assert.deepEqual(panel(one, 'Lunatic难度').ranks, [[1, 2], null, [2, 2], [2, 2]]);
  assert.deepEqual(panel(two, 'Lunatic难度').ranks, [[1, 2], null, [1, 2], [1, 2]]);
  assert.deepEqual(panel(one, '1-100名').ranks, [[1, 3], [3, 3], [3, 3], [3, 3]]);
});

test('特殊规则让不足 20% 的场次参与统计，并懒加载完整明细', async () => {
  const years = [];
  const results = await calculate([RULES[0]], { onLoadFull: (year) => years.push(year) });
  const target = panel(byId(results, 10000), '1-1000名');
  assert.deepEqual(years, ['2024']);
  assert.deepEqual(target.metrics, [3, 21.33, 25, 15]);
  assert.deepEqual(target.details.map((detail) => detail.battle.k),
    ['JP/20240301.db|', 'JP/20240401.db|', 'JP/20240801.db|Elastic']);
  const row = byId(results, 10000).raidRows.find((item) => item.battle.db === 'JP/20240801.db');
  assert.deepEqual(row.marks[2], ['Elastic']);
});

test('没有特殊规则时不读取完整明细', async () => {
  const years = [];
  await calculate([], { onLoadFull: (year) => years.push(year) });
  assert.deepEqual(years, []);
});

test('特殊规则可分别关闭打勾、计次与平均', async () => {
  const results = await calculate([RULES[1]]);
  const result = byId(results, 10001);
  const first = panel(result, '1-20000名');
  assert.deepEqual(first.metrics, [1, null, 60, 25]);
  const row = result.raidRows.find((item) => item.battle.db === 'JP/20240301.db');
  assert.deepEqual(row.marks[0], [], '关闭打勾后该期的一档不留标记');
  assert.deepEqual(row.marks[2], [''], '同一期的其他分段仍然打勾');
});

test('三个开关都关闭的规则不产生任何统计', async () => {
  const results = await calculate([{ ...RULES[1], average: false }]);
  const result = byId(results, 10001);
  assert.deepEqual(panel(result, '1-20000名').metrics, [1, null, 35, 25]);
  assert.equal(result.raidRows.length, 4);
});

test('规则引用不可用场次或缺失明细时报错', async () => {
  await assert.rejects(
    calculate([{ student: 10000, battle: 'JP/29990101.db|', bracket: '1-1000名' }]),
    /特殊规则引用了不可用的赛季或分段/,
  );
  await assert.rejects(
    calculate([{ student: 10002, battle: 'JP/20240801.db|Elastic', bracket: '1-1000名' }]),
    /没有可核实的出场记录/,
  );
  await assert.rejects(
    calculate([{ student: 10000, battle: 'JP/20240801.db|Elastic', bracket: '1-1000名' }], {
      onLoadFull: () => { throw Error('网络不可用'); },
    }),
    /网络不可用/,
  );
});

test('规则清洗：补默认值并按学生+场次+分段去重', () => {
  const rules = normalizeRules([
    { student: '10000', battle: 'JP/20240301.db|', bracket: '1-20000名' },
    { student: 10000, battle: 'JP/20240301.db|', bracket: '1-20000名', mark: false },
    { student: 10000, battle: 'JP/20240301.db|', bracket: '不存在的分段' },
    null,
    { student: 10000 },
  ]);
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0], {
    student: 10000,
    battle: 'JP/20240301.db|',
    bracket: '1-20000名',
    mark: true,
    count: true,
    average: true,
  });
  assert.equal(ruleKey(rules[0]), '10000|JP/20240301.db||1-20000名');
  assert.deepEqual(normalizeRules(null), []);
});

test('场次展示名与标记文字', () => {
  const battle = model.battleByKey.get('JP/20240501.db|Heavy');
  assert.equal(battleLabel(battle), 'S3室内黑影');
  assert.equal(battleLabel(battle, { armor: true }), 'S3黄室内黑影');
  assert.equal(battleLabel(model.battleByKey.get('JP/20240301.db|'), { armor: true }), 'S1野外气垫船');
  assert.equal(markText([['Heavy', 'Light'], [], ['Heavy'], []]), '一档（黄/红） / 前1000名（黄）');
  assert.equal(markText([[''], [], [], []]), '一档');
  assert.equal(formatDate(20261118), '2026-11-18');
  assert.equal(formatBeijingTime('2026-11-18T04:00:00Z'), '2026-11-18 12:00');
});

test('覆盖不足与实装日缺失的提示', () => {
  assert.deepEqual(coverageIssues(model), []);
  const short = prepareModel({ ...catalog, battles: catalog.battles.slice(0, 4) });
  const issues = coverageIssues(short);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /快照缺少已结算场次/);
  assert.match(issues[1], /早于快照最新期/);
  assert.deepEqual(coverageIssues(null), ['数据尚未就绪。']);

  const undated = prepareModel({
    ...catalog,
    students: catalog.students.map((student, index) => (index === 0 ? { ...student, released: '' } : student)),
  });
  assert.deepEqual(undatedStudents(undated).map((student) => student.name), ['爱露']);
  assert.deepEqual(undatedStudents(model), []);
});

test('搜索文本覆盖姓名、英文名与学生 ID', () => {
  assert.equal(studentSearchText({ id: 10000, name: '爱露', en: 'Aru' }), '爱露 aru 10000');
  assert.ok(studentSearchText({ id: 10000, name: '爱露', nameEn: 'Aru' }).includes('aru'));
});

test('buildStudent 忽略分母为 0 的分段记录', () => {
  const battle = model.battleByKey.get('JP/20240301.db|');
  const entries = buildEntries([{ k: battle.k, br: [{ b: '1-20000名', u: 80, o: 10, p: 12, d: 0, s: [0, 0, 0, 0, 0] }] }], model.battleByKey);
  const result = buildStudent(model.students[0], entries);
  assert.deepEqual(result.panels[0].metrics, [null, null, null, null]);
  assert.equal(result.raidRows.length, 0);
});

test('rankStudents 不改动没有数据的分段', () => {
  const results = rankStudents([{ panels: BRACKETS.map(() => ({ metrics: [null, null, null, null], ranks: [null, null, null, null] })) }]);
  assert.deepEqual(results[0].panels[0].ranks, [null, null, null, null]);
});

test('entryKey 与列号换算', () => {
  assert.equal(entryKey('JP/20240301.db|', '1-100名'), '["JP/20240301.db|","1-100名"]');
  assert.equal(columnLetter(1), 'A');
  assert.equal(columnLetter(25), 'Y');
  assert.equal(columnLetter(27), 'AA');
  assert.equal(columnIndex('AA'), 27);
});

// —— 工作簿 ——

async function build(rules = []) {
  const results = await calculate(rules);
  const template = await readFile(templatePath);
  const bytes = await buildWorkbook({ template, students: results, JSZip });
  return { results, bytes };
}

test('生成的工作簿是合法 zip 且包含正表与排名两个工作表', async () => {
  const { bytes } = await build();
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);

  const zip = await JSZip.loadAsync(bytes);
  const book = await zip.file('xl/workbook.xml').async('string');
  assert.match(book, /name="正表"/);
  assert.match(book, /name="排名"/);

  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const rank = await zip.file('xl/worksheets/sheet2.xml').async('string');
  assert.equal((main.match(/<row\b/g) ?? []).length, 5 * LAYOUT.blockRows);
  const dataRows = [...rank.matchAll(/<row r="(\d+)"/g)].map((match) => Number(match[1])).filter((n) => n >= 11);
  assert.deepEqual(dataRows, [11, 12, 13, 14, 15]);
  assert.match(main, /<dimension ref="A1:Y100"\/>/);
  assert.match(rank, /<dimension ref="A1:S15"\/>/);
  assert.match(rank, /<autoFilter ref="A10:S15"\/>/);
  assert.match(book, /_xlnm\.Print_Area[^>]*>'排名'!\$A\$1:\$S\$15/);
});

test('正表保留模板标签，并写入姓名、实装日与名次', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(main, /<t[^>]*>一档 · 前 20,000 名<\/t>/);
  assert.match(main, /<t[^>]*>出场次数<\/t>/);
  assert.match(main, /<t[^>]*>未开专<\/t>/);
  assert.match(main, /<t xml:space="preserve">爱露<\/t>/);
  assert.match(main, /<t xml:space="preserve">2021\/11\/17实装<\/t>/);
  assert.match(main, /<t xml:space="preserve">#1\/5<\/t>/);
});

test('溢出的就业场次写入批注与 VML 形状', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const comments = await zip.file('xl/comments/comment1.xml').async('string');
  const vml = await zip.file('xl/drawings/commentsDrawing1.vml').async('string');
  assert.match(comments, /<comment ref="A98"/);
  assert.match(comments, /S13野外切赛德/);
  assert.equal((comments.match(/<comment /g) ?? []).length, 1);
  assert.equal((vml.match(/<ns1:shape /g) ?? []).length, 1);
  assert.match(vml, /<ns2:Row>97<\/ns2:Row>/);
});

test('使用率超过 100% 的数据条显示为红色', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const red = [...main.matchAll(/<conditionalFormatting sqref="([^"]+)"><cfRule type="dataBar" priority="\d+"><dataBar[^>]*><cfvo[^>]*\/><cfvo[^>]*\/><color rgb="(FFFF0000|FF638EC6)"/g)];
  const redRefs = red.filter((match) => match[2] === 'FFFF0000').map((match) => match[1]).sort();
  assert.deepEqual(redRefs, ['H69', 'I63', 'I64', 'W69', 'X64']);
  assert.ok(red.length > 50, '其余数据条保持默认颜色');
});

test('正表按名次回填前四名专属字体色', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const styles = await zip.file('xl/styles.xml').async('string');
  for (const rgb of ['FFFF00F0', 'FFFF0000', 'FFFF6F00', 'FF184E32']) {
    assert.match(styles, new RegExp(`<color rgb="${rgb}"\\s*/>`));
  }
  const fonts = /<fonts count="(\d+)">/.exec(styles);
  assert.ok(Number(fonts[1]) > 8, '追加了名次字体');
});

test('缺少 JSZip 或统计结果时报错', async () => {
  const template = await readFile(templatePath);
  await assert.rejects(buildWorkbook({ template, students: [], JSZip: null }), /缺少 JSZip/);
  await assert.rejects(buildWorkbook({ template, students: null, JSZip }), /缺少统计结果/);
});

test('带规则的工作簿把低使用率场次写进正表', async () => {
  const { bytes } = await build([RULES[0]]);
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(main, /<t xml:space="preserve">S6野外格兹<\/t>/);
  assert.match(main, /<t xml:space="preserve">S6紫野外格兹<\/t>/);
});
