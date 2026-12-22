import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { ICON_VIEW_BOX, KIND_ICON_PATHS, createKindIcon } from '../calendar/icons.mjs';
import {
  HISTORY_LIMIT,
  KINDS,
  addDays,
  addMonths,
  barGeometry,
  clampMonth,
  compareEntries,
  coverageText,
  entriesOverlapping,
  entryKey,
  entrySearchText,
  filterByKinds,
  formatJstStamp,
  formatRange,
  isDateString,
  isMonthString,
  isShortBar,
  layoutWeek,
  monthGrid,
  monthOf,
  monthRange,
  monthSpan,
  monthTitle,
  normalizeEntries,
  normalizeEntry,
  normalizeText,
  pushHistory,
  sanitizeHistory,
  searchEntries,
  toJstDate,
  toJstDateTime,
  todayJst,
  tokenize,
  utcToJst,
  weekItems,
  weekRowCount,
} from '../calendar/core.mjs';

/* ------------------------------ 时间换算 ------------------------------ */

test('UTC 转 JST：同日', () => {
  assert.deepEqual(utcToJst('2026-12-09T02:00:00Z'), { date: '2026-12-09', time: '11:00' });
  assert.equal(toJstDate('2026-12-09T02:00:00Z'), '2026-12-09');
  assert.equal(toJstDateTime('2026-12-09T02:00:00Z'), '2026-12-09 11:00');
});

test('UTC 转 JST：UTC 傍晚落到次日 JST', () => {
  assert.deepEqual(utcToJst('2026-05-19T18:59:59Z'), { date: '2026-05-20', time: '03:59' });
  assert.equal(toJstDate('2026-05-19T19:00:00Z'), '2026-05-20');
});

test('UTC 转 JST：跨年与跨月', () => {
  assert.equal(toJstDate('2025-12-31T15:00:00Z'), '2026-01-01');
  assert.equal(toJstDate('2021-02-28T16:30:00Z'), '2021-03-01');
});

test('UTC 转 JST：带偏移的 ISO 也能换算', () => {
  assert.equal(toJstDateTime('2026-12-09T11:00:00+09:00'), '2026-12-09 11:00');
});

test('UTC 转 JST：非法输入抛错', () => {
  assert.throws(() => utcToJst('2026-12-09'), TypeError);
  assert.throws(() => utcToJst('not-a-time'), TypeError);
});

test('todayJst 按日本时间取日期', () => {
  assert.equal(todayJst(new Date('2026-12-09T15:30:00Z')), '2026-12-10');
  assert.equal(todayJst(new Date('2026-12-09T14:59:00Z')), '2026-12-09');
});

test('formatJstStamp 对空值与非法值返回空串', () => {
  assert.equal(formatJstStamp('2026-12-09T07:09:39Z'), '2026-12-09 16:09');
  assert.equal(formatJstStamp(''), '');
  assert.equal(formatJstStamp(null), '');
  assert.equal(formatJstStamp('乱码'), '');
});

test('日期与月份字符串校验', () => {
  assert.ok(isDateString('2026-02-28'));
  assert.ok(!isDateString('2026-02-30'));
  assert.ok(!isDateString('2026-2-8'));
  assert.ok(!isDateString(20260228));
  assert.ok(isMonthString('2026-12'));
  assert.ok(!isMonthString('2026-13'));
  assert.ok(!isMonthString('2026-1'));
});

test('addDays / addMonths / monthTitle / clampMonth', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-06', 12), '2027-06');
  assert.equal(monthTitle('2026-12'), '2026 年 12 月');
  assert.equal(monthOf('2026-12-09'), '2026-12');
  assert.equal(clampMonth('2020-01', '2021-02', '2026-12'), '2021-02');
  assert.equal(clampMonth('2030-01', '2021-02', '2026-12'), '2026-12');
  assert.equal(clampMonth('2024-05', '2021-02', '2026-12'), '2024-05');
  assert.equal(clampMonth('乱码', '2021-02', '2026-12'), '2026-12');
});

/* ------------------------------ 月历网格 ------------------------------ */

test('monthGrid 周一起始，首末周含相邻月', () => {
  const grid = monthGrid('2026-12');
  assert.equal(grid.length, 5);
  assert.deepEqual(grid[0], ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  assert.equal(grid[4][6], '2027-01-03');
  for (const week of grid) assert.equal(week.length, 7);
});

test('monthGrid：2026 年 2 月首周含 1 月、末周含 3 月', () => {
  const grid = monthGrid('2026-02');
  assert.equal(grid.length, 5);
  assert.equal(grid[0][0], '2026-01-26');
  assert.equal(grid[4][6], '2026-03-01');
});

test('monthSpan 覆盖整张网格', () => {
  assert.deepEqual(monthSpan('2026-12'), { first: '2026-11-30', last: '2027-01-03' });
});

test('monthRange 取数据覆盖的起止月份', () => {
  const entries = [
    { start: '2021-02-04', end: '2021-02-11' },
    { start: '2026-12-09', end: '2026-12-23' },
  ];
  assert.deepEqual(monthRange(entries), { min: '2021-02', max: '2026-12' });
  assert.equal(monthRange([]), null);
});

/* ------------------------------ 条目整理 ------------------------------ */

const sample = {
  kind: 'banner',
  title: '星野、白子',
  titleEn: 'Pick-Up: Hoshino, Shiroko',
  start: '2021-02-04',
  end: '2021-02-11',
  from: '2021-02-04 16:00',
  until: '2021-02-11 13:59',
  source: 'https://yuzutrends.app/dashboard/jp',
  predicted: false,
  students: [
    { id: 10005, name: '星野' },
    { id: 10010, name: '白子' },
  ],
};

test('normalizeEntry 保留合法字段', () => {
  const entry = normalizeEntry(sample);
  assert.equal(entry.kind, 'banner');
  assert.equal(entry.title, '星野、白子');
  assert.equal(entry.season, null);
  assert.deepEqual(entry.students, sample.students);
  assert.equal(entry.predicted, false);
});

test('normalizeEntry 拒绝坏数据', () => {
  assert.equal(normalizeEntry(null), null);
  assert.equal(normalizeEntry({ ...sample, kind: 'unknown' }), null);
  assert.equal(normalizeEntry({ ...sample, title: '  ' }), null);
  assert.equal(normalizeEntry({ ...sample, start: '2021-02-30' }), null);
  assert.equal(normalizeEntry({ ...sample, start: '2021-03-01' }), null); // start > end
});

test('normalizeEntries 去重、排序并过滤坏条目', () => {
  const entries = normalizeEntries({
    entries: [
      { ...sample, title: 'B 条目', start: '2021-03-01', end: '2021-03-05' },
      { ...sample },
      { ...sample },
      { ...sample, kind: '乱写' },
      { ...sample, title: 'A 条目', start: '2021-03-01', end: '2021-03-05' },
    ],
  });
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((entry) => entry.title), ['星野、白子', 'A 条目', 'B 条目']);
});

test('normalizeEntries 对空载荷返回空数组', () => {
  assert.deepEqual(normalizeEntries(null), []);
  assert.deepEqual(normalizeEntries({}), []);
  assert.deepEqual(normalizeEntries({ entries: 'nope' }), []);
});

test('entryKey 与 compareEntries', () => {
  assert.equal(entryKey(sample), 'banner|2021-02-04|2021-02-11|星野、白子');
  const list = [
    { kind: 'raid', title: 'r', start: '2026-01-05', end: '2026-01-06' },
    { kind: 'banner', title: 'b', start: '2026-01-05', end: '2026-01-06' },
    { kind: 'event', title: 'e', start: '2026-01-01', end: '2026-01-02' },
  ];
  assert.deepEqual([...list].sort(compareEntries).map((entry) => entry.kind), ['event', 'banner', 'raid']);
});

test('filterByKinds 与 entriesOverlapping', () => {
  const entries = [
    { kind: 'banner', start: '2026-01-01', end: '2026-01-10' },
    { kind: 'raid', start: '2026-01-05', end: '2026-01-06' },
  ];
  assert.equal(filterByKinds(entries, new Set(['raid'])).length, 1);
  assert.equal(filterByKinds(entries, ['banner', 'raid']).length, 2);
  assert.equal(entriesOverlapping(entries, '2026-01-09', '2026-01-20').length, 1);
  assert.equal(entriesOverlapping(entries, '2026-01-11', '2026-01-20').length, 0);
  assert.equal(entriesOverlapping(entries, '2026-01-06', '2026-01-06').length, 2);
});

test('coverageText 与 formatRange', () => {
  assert.equal(coverageText([{ start: '2021-02-04' }, { start: '2023-01-01' }]), '自 2021 年 2 月起的卡池、活动及作战排期');
  assert.equal(coverageText([]), '暂无排期数据');
  assert.equal(formatRange(sample), '2021-02-04 16:00 至 2021-02-11 13:59（日本时间）');
  assert.equal(formatRange({ start: '2021-02-04', end: '2021-02-11' }), '2021-02-04 至 2021-02-11（日本时间）');
});

/* ------------------------------ 横条切分 ------------------------------ */

const weekStart = '2026-12-07'; // 周一

test('layoutWeek：整周横条占满七列', () => {
  const item = { kind: 'event', title: '活动', start: '2026-12-07', end: '2026-12-13' };
  const [segment] = layoutWeek([item], weekStart);
  assert.equal(segment.left, 0);
  assert.equal(segment.right, 7);
  assert.equal(segment.row, 0);
  assert.equal(segment.continuesBefore, false);
  assert.equal(segment.continuesAfter, false);
  assert.deepEqual(barGeometry(segment), { left: 0, width: 100 });
  assert.equal(isShortBar(segment), false);
});

test('layoutWeek：跨周条目在每周各得一段', () => {
  const item = { kind: 'frr', title: '爬塔', start: '2026-12-03', end: '2026-12-16' };
  const first = layoutWeek([item], '2026-11-30');
  assert.equal(first.length, 1);
  assert.equal(first[0].left, 3); // 周四
  assert.equal(first[0].right, 7);
  assert.equal(first[0].continuesAfter, true);
  assert.equal(first[0].continuesBefore, false);

  const second = layoutWeek([item], weekStart);
  assert.equal(second[0].left, 0);
  assert.equal(second[0].right, 7); // 这一周被整周占满
  assert.equal(second[0].continuesBefore, true);
  assert.equal(second[0].continuesAfter, true);

  const third = layoutWeek([item], '2026-12-14');
  assert.equal(third[0].left, 0);
  assert.equal(third[0].right, 3);
  assert.equal(third[0].continuesAfter, false);
});

test('layoutWeek：单日条目只占一列', () => {
  const [segment] = layoutWeek([{ kind: 'raid', title: '总力战', start: '2026-12-09', end: '2026-12-09' }], weekStart);
  assert.equal(segment.left, 2);
  assert.equal(segment.right, 3);
  assert.equal(isShortBar(segment), true);
  assert.deepEqual(barGeometry(segment), { left: (2 * 100) / 7, width: 100 / 7 });
});

test('layoutWeek：重叠条目纵向堆叠，互不遮挡', () => {
  const items = [
    { kind: 'banner', title: '卡池 A', start: '2026-12-07', end: '2026-12-10' },
    { kind: 'banner', title: '卡池 B', start: '2026-12-09', end: '2026-12-13' },
    { kind: 'banner', title: '卡池 C', start: '2026-12-11', end: '2026-12-12' },
  ];
  const segments = layoutWeek(items, weekStart);
  assert.equal(segments.length, 3);
  assert.deepEqual(segments.map((segment) => segment.row), [0, 1, 0]); // C 与 A 不重叠，复用第 0 行
  assert.equal(weekRowCount(segments), 2);
  // 不重叠的两条可以复用同一行
  const packed = layoutWeek(
    [
      { kind: 'banner', title: 'A', start: '2026-12-07', end: '2026-12-08' },
      { kind: 'banner', title: 'B', start: '2026-12-10', end: '2026-12-11' },
    ],
    weekStart,
  );
  assert.deepEqual(packed.map((segment) => segment.row), [0, 0]);
  assert.equal(weekRowCount(packed), 1);
});

test('layoutWeek：完全不在这一周的条目被忽略', () => {
  const segments = layoutWeek([{ kind: 'event', title: 'x', start: '2026-11-01', end: '2026-11-05' }], weekStart);
  assert.deepEqual(segments, []);
  assert.equal(weekRowCount(segments), 0);
});

test('weekItems 只取与本周相交且已启用类别的条目', () => {
  const entries = [
    { kind: 'banner', title: 'a', start: '2026-12-01', end: '2026-12-08' },
    { kind: 'raid', title: 'b', start: '2026-12-08', end: '2026-12-09' },
    { kind: 'event', title: 'c', start: '2026-12-20', end: '2026-12-25' },
  ];
  const items = weekItems(entries, weekStart, new Set(['banner', 'raid']));
  assert.deepEqual(items.map((entry) => entry.title), ['a', 'b']);
});

/* ------------------------------ 搜索 ------------------------------ */

const searchable = [
  {
    kind: 'banner',
    title: '星野、白子',
    titleEn: 'Pick-Up: Hoshino, Shiroko',
    start: '2021-02-04',
    end: '2021-02-11',
    season: null,
    students: [
      { id: 10005, name: '星野' },
      { id: 10010, name: '白子' },
    ],
  },
  {
    kind: 'raid',
    title: '霍德',
    titleEn: 'HOD',
    start: '2026-12-02',
    end: '2026-12-09',
    season: 95,
    armors: [{ type: 'HeavyArmor', difficulty: 'Lunatic' }],
  },
  {
    kind: 'grand',
    title: '格兹',
    titleEn: 'Goz',
    start: '2026-11-18',
    end: '2026-11-25',
    season: 39,
    armors: [
      { type: 'HeavyArmor', difficulty: 'Torment' },
      { type: 'Unarmed', difficulty: 'Insane' },
    ],
  },
  {
    kind: 'frr',
    title: '获刻玛',
    titleEn: 'Chokmah',
    start: '2026-11-26',
    end: '2026-12-23',
    season: 33,
    armors: [{ type: 'ElasticArmor' }],
  },
];

test('normalizeText 与 tokenize', () => {
  assert.equal(normalizeText('Pick-Up: HOD!'), 'pickuphod');
  assert.equal(normalizeText('Ｓ８９'), 's89');
  assert.equal(normalizeText(null), '');
  assert.deepEqual(tokenize('  HOD   S89 '), ['hod', 's89']);
  assert.deepEqual(tokenize('   '), []);
});

test('搜索：学生名、首领名、英文名', () => {
  assert.deepEqual(searchEntries(searchable, '星野').map((entry) => entry.title), ['星野、白子']);
  assert.deepEqual(searchEntries(searchable, 'shiroko').map((entry) => entry.title), ['星野、白子']);
  assert.deepEqual(searchEntries(searchable, '霍德').map((entry) => entry.title), ['霍德']);
  assert.deepEqual(searchEntries(searchable, 'goz').map((entry) => entry.title), ['格兹']);
});

test('搜索：护甲（含别名与难度）', () => {
  assert.deepEqual(searchEntries(searchable, '重装甲').map((entry) => entry.title), ['霍德', '格兹']);
  assert.deepEqual(searchEntries(searchable, '蓝甲').map((entry) => entry.title), ['格兹']);
  assert.deepEqual(searchEntries(searchable, '弹力装甲').map((entry) => entry.title), ['获刻玛']);
  assert.deepEqual(searchEntries(searchable, 'Lunatic').map((entry) => entry.title), ['霍德']);
});

test('搜索：赛季号 S95 / 95 / 第95期', () => {
  assert.deepEqual(searchEntries(searchable, 'S95').map((entry) => entry.title), ['霍德']);
  assert.deepEqual(searchEntries(searchable, 's39').map((entry) => entry.title), ['格兹']);
  assert.deepEqual(searchEntries(searchable, '33').map((entry) => entry.title), ['获刻玛']);
  assert.deepEqual(searchEntries(searchable, '第95期').map((entry) => entry.title), ['霍德']);
});

test('搜索：多关键词需全部命中，结果按开始时间倒序', () => {
  assert.deepEqual(searchEntries(searchable, '重装甲 Torment').map((entry) => entry.title), ['格兹']);
  assert.deepEqual(searchEntries(searchable, '重装甲 霍德').map((entry) => entry.title), ['霍德']);
  assert.deepEqual(searchEntries(searchable, '重装甲 不存在'), []);
  const all = searchEntries(searchable, '装甲');
  assert.deepEqual(all.map((entry) => entry.start), ['2026-12-02', '2026-11-26', '2026-11-18']);
});

test('搜索：类别别名与空查询', () => {
  assert.deepEqual(searchEntries(searchable, '爬塔').map((entry) => entry.title), ['获刻玛']);
  assert.deepEqual(searchEntries(searchable, '   '), []);
  assert.equal(searchEntries(searchable, '装甲', 1).length, 1);
});

test('entrySearchText 覆盖标题、类别与赛季', () => {
  const text = entrySearchText(searchable[1]);
  assert.ok(text.includes('霍德'));
  assert.ok(text.includes('hod'));
  assert.ok(text.includes('总力战'));
  assert.ok(text.includes('s95'));
});

/* ------------------------------ 搜索历史 ------------------------------ */

test('sanitizeHistory 过滤非法记录并去重', () => {
  const raw = [
    { kind: 'banner', title: 'a', start: '2026-01-01', end: '2026-01-02' },
    { kind: 'banner', title: 'a', start: '2026-01-01', end: '2026-01-02' },
    { kind: 'nope', title: 'b', start: '2026-01-01', end: '2026-01-02' },
    { kind: 'raid', title: 'c', start: '乱码', end: '2026-01-02' },
    null,
    'x',
  ];
  const history = sanitizeHistory(raw);
  assert.equal(history.length, 1);
  assert.equal(history[0].title, 'a');
});

test('sanitizeHistory 支持字符串输入与条数上限', () => {
  const raw = JSON.stringify(
    Array.from({ length: 12 }, (_, index) => ({
      kind: 'event',
      title: `e${index}`,
      start: '2026-01-01',
      end: '2026-01-02',
    })),
  );
  assert.equal(sanitizeHistory(raw).length, HISTORY_LIMIT);
  assert.deepEqual(sanitizeHistory('{不是 JSON'), []);
  assert.deepEqual(sanitizeHistory(undefined), []);
});

test('pushHistory 最新在前、去重并截断', () => {
  const first = { kind: 'banner', title: 'a', start: '2026-01-01', end: '2026-01-02', season: null };
  const second = { kind: 'raid', title: 'b', start: '2026-01-03', end: '2026-01-04', season: 5 };
  let history = pushHistory([], first);
  history = pushHistory(history, second);
  assert.deepEqual(history.map((item) => item.title), ['b', 'a']);
  assert.equal(history[0].season, 5);
  history = pushHistory(history, first);
  assert.deepEqual(history.map((item) => item.title), ['a', 'b']);
  const many = Array.from({ length: 20 }, (_, index) => ({
    kind: 'event',
    title: `e${index}`,
    start: '2026-01-01',
    end: '2026-01-02',
    season: null,
  }));
  assert.equal(pushHistory([], many[0], 3).length, 1);
  let limited = [];
  for (const entry of many) limited = pushHistory(limited, entry, 3);
  assert.equal(limited.length, 3);
  assert.equal(limited[0].title, 'e19');
});

test('类别清单与泳道定义完整', () => {
  assert.deepEqual(KINDS, ['banner', 'event', 'raid', 'grand', 'frr']);
});

/* ------------------------------------------------------------------ */
/* 类别图标                                                            */
/* ------------------------------------------------------------------ */

function fakeDocument() {
  const create = (tag) => ({
    tag,
    attributes: {},
    children: [],
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
  });
  return { createElementNS: (_ns, tag) => create(tag) };
}

test('每个类别都有图标路径', () => {
  assert.deepEqual(Object.keys(KIND_ICON_PATHS).sort(), [...KINDS].sort());
  for (const kind of KINDS) {
    const paths = KIND_ICON_PATHS[kind];
    assert.ok(Array.isArray(paths) && paths.length > 0, `${kind} 缺少图标`);
    for (const data of paths) {
      assert.match(data, /^M/, `${kind} 的图标路径应以 M 开头：${data}`);
    }
  }
});

test('createKindIcon 生成无障碍的 svg 节点', () => {
  const document = fakeDocument();
  for (const kind of KINDS) {
    const svg = createKindIcon(document, kind);
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.attributes.viewBox, ICON_VIEW_BOX);
    assert.equal(svg.attributes.class, 'kind-icon');
    assert.equal(svg.attributes['aria-hidden'], 'true');
    assert.equal(svg.children.length, KIND_ICON_PATHS[kind].length);
    for (const child of svg.children) {
      assert.equal(child.tag, 'path');
      assert.ok(child.attributes.d);
    }
  }
  assert.equal(createKindIcon(document, 'unknown'), null);
});

test('横条、筛选、搜索与详情都带类别图标', async () => {
  const source = await readFile(new URL('../calendar/app.mjs', import.meta.url), 'utf8');
  const uses = source.match(/createKindIcon\(/g) || [];
  assert.ok(uses.length >= 4, `图标只出现在 ${uses.length} 处，横条/筛选/搜索/详情都应带上`);
});

test('月历预筛使用 monthSpan 的 first/last 边界', async () => {
  const span = monthSpan('2026-04');
  assert.ok(span.first && span.last);
  const hit = entriesOverlapping(
    [{ kind: 'event', title: '测试活动', start: '2026-04-10', end: '2026-04-20' }],
    span.first,
    span.last,
  );
  assert.equal(hit.length, 1);
  const source = await readFile(new URL('../calendar/app.mjs', import.meta.url), 'utf8');
  assert.match(source, /entriesOverlapping\([^)]*span\.first,\s*span\.last\)/);
});
