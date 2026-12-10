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
  // 完全没出场的分段：次数写 0（表格照写 0），其余留空。
  assert.deepEqual(panel(byId(results, 10002), '1-1000名').metrics, [0, null, null, null]);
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

  assert.deepEqual(panel(one, '1-20000名').ranks, [[2, 5], [3, 4], [3, 4], [1, 4]]);
  assert.deepEqual(panel(two, '1-20000名').ranks, [[3, 5], [2, 4], [2, 4], [3, 4]]);
  assert.deepEqual(panel(three, '1-20000名').ranks, [[3, 5], [1, 4], [1, 4], [1, 4]]);
  assert.deepEqual(panel(five, '1-20000名').ranks, [[1, 5], [4, 4], [4, 4], [4, 4]]);
  assert.deepEqual(panel(byId(results, 10002), '1-20000名').ranks, [[5, 5], null, [4, 4], [4, 4]]);

  // Lunatic 只有两人有数据，且次数都是 1：并列第一，分母取末位名次（1）。
  assert.deepEqual(panel(one, 'Lunatic难度').ranks, [[1, 1], null, [2, 2], [2, 2]]);
  assert.deepEqual(panel(two, 'Lunatic难度').ranks, [[1, 1], null, [1, 2], [1, 2]]);
  assert.deepEqual(panel(one, '1-100名').ranks, [[1, 1], [3, 3], [3, 3], [3, 3]]);
});

test('名次分母是该列的末位名次，而不是参评人数', () => {
  // 三次数的取值 3/3/1 → 名次 1/1/3：末位名次 3，参评人数也是 3；
  // 取值 3/1/1 → 名次 1/2/2：末位名次 2，参评人数 3。
  const make = (values) => values.map((value) => ({
    panels: BRACKETS.map((_, bracket) => ({
      metrics: bracket === 0 ? [value, null, null, null] : [0, null, null, null],
      ranks: [null, null, null, null],
    })),
  }));
  const tied = rankStudents(make([3, 1, 1]));
  assert.deepEqual(tied.map((result) => result.panels[0].ranks[0]), [[1, 2], [2, 2], [2, 2]]);
  const spread = rankStudents(make([3, 2, 1]));
  assert.deepEqual(spread.map((result) => result.panels[0].ranks[0]), [[1, 3], [2, 3], [3, 3]]);
  // 次数为 0 表示未参评，不占名次。
  const idle = rankStudents(make([3, 0, 1]));
  assert.deepEqual(idle.map((result) => result.panels[0].ranks[0]), [[1, 2], null, [2, 2]]);
});

test('特殊规则让不足 20% 的场次参与统计，并懒加载完整明细', async () => {
  const years = [];
  const results = await calculate([RULES[0]], { onLoadFull: (year) => years.push(year) });
  const target = panel(byId(results, 10000), '1-1000名');
  assert.deepEqual(years, ['2024']);
  assert.deepEqual(target.metrics, [3, 21.3333, 25, 15]);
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
  assert.deepEqual(result.panels[0].metrics, [0, null, null, null]);
  assert.equal(result.raidRows.length, 0);
});

test('学生的招募类型随统计结果透传', async () => {
  const results = await calculate();
  assert.deepEqual(results.map((result) => result.recruit), ['常驻', '限定', '活动赠送', 'FES限定', '常驻']);
  const unknown = buildStudent({ ...model.students[0], recruit: undefined }, new Map());
  assert.equal(unknown.recruit, '', '缺少招募类型时退化为空串');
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

const BLOCK = LAYOUT.blockRows;

async function build(rules = [], students = null) {
  const results = students ?? await calculate(rules);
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
  assert.equal((main.match(/<row\b/g) ?? []).length, 5 * BLOCK);
  assert.match(main, /<dimension ref="A1:Z125"\/>/);
  const dataRows = [...rank.matchAll(/<row r="(\d+)"/g)].map((match) => Number(match[1])).filter((n) => n >= 3);
  assert.deepEqual(dataRows, [3, 4, 5, 6, 7]);
  assert.match(rank, /<dimension ref="A1:S7"\/>/);
  assert.match(rank, /<autoFilter ref="A2:S7"/);
  assert.match(rank, /<sortState ref="A3:S7"><sortCondition ref="A2:A7"\/><\/sortState>/);
});

test('正表保留模板标签，并写入类型 chip、姓名、实装日与定位', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  for (const label of [
    'Ⅰ 一档', 'Ⅱ Lunatic', 'Ⅲ 前1000名', 'Ⅳ 前100名',
    '一档出场次数', 'Lunatic攻略次数', '出场当期平均使用率',
    '最高一档使用率', '最高Lunatic使用率', '最高一档自出率', '最佳时刻',
    '一档使用率', '自出占比', '未开专', 'S4',
  ]) {
    assert.match(main, new RegExp(`<t[^>]*>${label}</t>`), `缺少标签 ${label}`);
  }
  for (const chip of ['常驻', '限定', '活动赠送', 'FES限定']) {
    assert.match(main, new RegExp(`<t[^>]*>${chip}</t>`), `缺少类型 ${chip}`);
  }
  assert.match(main, /<t xml:space="preserve">爱露<\/t>/);
  assert.match(main, /<t xml:space="preserve">2021\/11\/17实装<\/t>/);
  assert.match(main, /<t xml:space="preserve">输出<\/t>/);
  assert.match(main, /<t xml:space="preserve">#2\/5<\/t>/);
});

test('没有出场记录的学生套用无数据区块', async () => {
  const results = await calculate();
  const idle = buildStudent(
    { id: 10009, name: '未实装', released: '2026-05-01', role: '输出', recruit: '限定' },
    new Map(),
  );
  const { bytes } = await build([], [results[0], idle]);
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(main, /<dimension ref="A1:Z50"\/>/, '两个学生 = 两个 25 行区块');
  assert.match(main, /<t xml:space="preserve">未实装<\/t>/);
  // 模板里的占位说明只有无数据区块带，误用有数据区块会丢成 0 处。
  assert.equal((main.match(/数据正在收集中……/g) ?? []).length, 1);
  assert.equal((main.match(/该学生实装时间太短/g) ?? []).length, 1);
});

test('溢出的就业场次写入批注与 VML 形状', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const comments = await zip.file('xl/comments/comment1.xml').async('string');
  const vml = await zip.file('xl/drawings/commentsDrawing1.vml').async('string');
  // 日奈 13 期：前 12 行上表，第 13 期进批注。
  assert.match(comments, /<comment ref="A122"/);
  assert.match(comments, /S13野外切赛德/);
  assert.equal((comments.match(/<comment /g) ?? []).length, 1);
  assert.equal((vml.match(/<ns1:shape /g) ?? []).length, 1);
  assert.match(vml, /<ns2:Row>121<\/ns2:Row>/);
});

test('列表用满 12 行时不再合并溢出提示格', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const merges = [...main.matchAll(/<mergeCell ref="([^"]+)"\/>/g)].map((match) => match[1]);
  assert.ok(!merges.includes('A122:E122'), '第 12 行是数据，不能与溢出提示格合并');
  assert.ok(merges.includes('A22:E22'), '列表不足 12 行的块保留该合并');
  // 标准块 59 个合并，日奈那一块 58 个。
  assert.equal(merges.length, 59 * 4 + 58);
});

test('数据条统一为薄荷绿，不再按 100% 变色', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const rules = [...main.matchAll(/<cfRule type="dataBar"[^>]*><dataBar>(.*?)<\/dataBar>/g)];
  assert.ok(rules.length > 100, '比率格与练度占比格都带数据条');
  for (const match of rules) {
    assert.match(match[1], /<color rgb="FF00C29C"\/>/);
    assert.match(match[1], /<cfvo type="num" val="0"\/><cfvo type="num" val="1"\/>/);
  }
  assert.doesNotMatch(main, /<dataBar showValue/, '不再写 showValue / minLength / maxLength');
  // 明细表头的使用率格不再画数据条（数值行才画）。
  assert.doesNotMatch(main, /<conditionalFormatting sqref="H14"/);
});

test('数据条同时写入 Excel 2010 扩展，两份定义按 GUID 配对', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');

  const ruleIds = [...main.matchAll(
    /<cfRule type="dataBar"[^>]*>[\s\S]*?<x14:id>([^<]+)<\/x14:id>/g,
  )].map((match) => match[1]);
  const extIds = [...main.matchAll(/<x14:cfRule type="dataBar" id="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.equal(ruleIds.length, 148);
  assert.deepEqual(extIds, ruleIds, '扩展定义的顺序与 GUID 必须跟老式规则一一对应');
  assert.equal(new Set(ruleIds).size, ruleIds.length, 'GUID 不能重复');
  for (const id of ruleIds) {
    assert.match(id, /^\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}$/);
  }

  // 实心数据条靠 gradient="0"，缺了它新版 Excel 会退回渐变。
  const bars = [...main.matchAll(/<x14:dataBar\b[^>]*>/g)].map((match) => match[0]);
  assert.equal(bars.length, 148);
  for (const bar of bars) assert.match(bar, /gradient="0"/);

  // 扩展要挂在工作表末尾的 extLst，且 extLst 必须是最后一个子元素。
  assert.match(main, /<extLst><ext uri="\{78C0D931-6437-407d-A8EE-F0AAD7539E65\}"/);
  assert.ok(main.trimEnd().endsWith('</extLst></worksheet>'), 'extLst 必须在 worksheet 末尾');
  assert.match(main, /<x14:conditionalFormattings><x14:conditionalFormatting /);
});

test('比率格写入 0–100 数据验证', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');

  const count = Number(/<dataValidations count="(\d+)">/.exec(main)[1]);
  const elements = [...main.matchAll(/<dataValidation\b[^>]*>[\s\S]*?<\/dataValidation>/g)]
    .map((match) => match[0]);
  assert.equal(elements.length, count);

  const refs = new Set();
  for (const element of elements) {
    assert.match(element, /type="decimal"/);
    assert.match(element, /errorStyle="information"/, '填错只提示，不拦输入');
    assert.match(element, /allowBlank="1"/);
    assert.match(element, /<formula1>0<\/formula1><formula2>100<\/formula2>/);
    const sqref = /sqref="([^"]*)"/.exec(element)[1];
    assert.ok(sqref.length <= 3000, 'sqref 过长的部分要拆到下一组');
    for (const ref of sqref.split(' ')) refs.add(ref);
  }

  // 平均 / 最高 / 自出三格按面板左列逐个登记，明细占比整行覆盖四个面板。
  // 爱露的 Lunatic 只出场一期，平均值留空，所以 K8 不该有验证。
  for (const ref of ['F8', 'F10', 'F12', 'K10', 'P8', 'P10', 'U8', 'U12']) {
    assert.ok(refs.has(ref), `缺少 ${ref}`);
  }
  assert.ok(!refs.has('K8'), '空白的平均格不登记验证');
  for (const row of [16, 19, 22]) assert.ok(refs.has(`F${row}:Y${row}`), `缺少 F${row}:Y${row}`);
  // 完全没有数据的分段不登记。
  assert.ok(!refs.has('K58'), '铃美的一档以外分段没有数据');
  // 数据验证排在条件格式之后。
  assert.ok(main.indexOf('<dataValidations') > main.indexOf('<conditionalFormatting sqref'));
});

test('学生多到验证引用超长时拆成多条 dataValidation', async () => {
  const base = await calculate();
  // 100 个学生：引用总长会越过 3000 字符上限。
  const many = Array.from({ length: 20 }, () => base).flat();
  const { bytes } = await build([], many);
  const zip = await JSZip.loadAsync(bytes);
  const main = await zip.file('xl/worksheets/sheet1.xml').async('string');

  const count = Number(/<dataValidations count="(\d+)">/.exec(main)[1]);
  const elements = [...main.matchAll(/<dataValidation\b[^>]*>[\s\S]*?<\/dataValidation>/g)]
    .map((match) => match[0]);
  assert.equal(elements.length, count);
  assert.ok(count > 1, '超长 sqref 要拆分');

  const refs = new Set();
  for (const element of elements) {
    const sqref = /sqref="([^"]*)"/.exec(element)[1];
    assert.ok(sqref.length <= 3000, `sqref 过长：${sqref.length}`);
    for (const ref of sqref.split(' ')) refs.add(ref);
  }
  // 第 10 块开始的引用仍被覆盖（区块首行 226，平均值在 +8 行）。
  assert.ok(refs.has('F233'), '第 10 个学生的平均使用率也要登记');
  assert.ok(refs.has('F241:Y241'));
});

test('正表按名次回填专属字体色', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const styles = await zip.file('xl/styles.xml').async('string');
  for (const rgb of ['FFFF00E6', 'FFFF0000', 'FFF88825', 'FF277C4F']) {
    assert.match(styles, new RegExp(`<color rgb="${rgb}"\\s*/>`));
  }
  const fonts = /<fonts count="(\d+)">/.exec(styles);
  assert.ok(Number(fonts[1]) > 8, '追加了名次与类型字体');
});

test('排名表写类型、名次与「—」占位', async () => {
  const { bytes } = await build();
  const zip = await JSZip.loadAsync(bytes);
  const rank = await zip.file('xl/worksheets/sheet2.xml').async('string');
  for (const text of ['常驻', '限定', '赠送', 'FES']) {
    assert.match(rank, new RegExp(`<t xml:space="preserve">${text}<\/t>`));
  }
  assert.match(rank, /<t xml:space="preserve">—<\/t>/);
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
