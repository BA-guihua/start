import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BRACKETS,
  THRESHOLD,
  armorLabel,
  bandOf,
  battleTypeLabel,
  bestBand,
  blockCounts,
  bracketSummary,
  countPeriods,
  formatDate,
  formatRank,
  hasQualified,
  normalizeRefs,
  orderedBands,
  percent,
  searchStudents,
  seasonOf,
  sortStudents,
  visibleEntries,
} from '../usage/core.mjs';

const BATTLES = {
  'JP/20261104.db|': { k: 'JP/20261104.db|', db: 'JP/20261104.db', type: 'TA', season: 'S94', date: 20261104, armor: '', terrain: '室内' },
  'JP/20261118.db|Heavy': { k: 'JP/20261118.db|Heavy', db: 'JP/20261118.db', type: 'GA', season: 'S95', date: 20261118, armor: 'Heavy', terrain: '野外' },
  'JP/20261118.db|Light': { k: 'JP/20261118.db|Light', db: 'JP/20261118.db', type: 'GA', season: 'S95', date: 20261118, armor: 'Light', terrain: '野外' },
};

function band(bracket, usage, own = usage) {
  return { b: bracket, u: usage, o: own, p: 100, n: 10, nu: 10, no: 10, ns: 0, d: 1000, dn: 1000, s: [100, 0, 0, 0, 0] };
}

const ENTRIES = [
  { k: 'JP/20261104.db|', br: [band('1-20000名', 30), band('1-1000名', 12), band('1-100名', 0)] },
  { k: 'JP/20261118.db|Heavy', br: [band('1-20000名', 25), band('Lunatic难度', 40)] },
  { k: 'JP/20261118.db|Light', br: [band('1-20000名', 5), band('1-1000名', 22)] },
];

test('日期与百分比文案', () => {
  assert.equal(formatDate(20261104), '2026-11-04');
  assert.equal(formatDate(''), '');
  assert.equal(formatDate('未知'), '未知');
  assert.equal(percent(26.1), '26.10%');
  assert.equal(percent(0), '0.00%');
});

test('场次文案区分总力战与大决战', () => {
  assert.equal(battleTypeLabel(BATTLES['JP/20261104.db|']), '总力战');
  assert.equal(battleTypeLabel(BATTLES['JP/20261118.db|Heavy']), '大决战');
  assert.equal(seasonOf(BATTLES['JP/20261104.db|']), 'S94');
  assert.equal(seasonOf(BATTLES['JP/20261118.db|Heavy']), 'G95');
  assert.equal(armorLabel('Elastic'), '弹力装甲');
  assert.equal(armorLabel(''), '');
});

test('分段读取与排序', () => {
  const entry = { k: 'x', br: [band('1-100名', 1), band('1-20000名', 25), band('Lunatic难度', 3)] };
  assert.equal(bandOf(entry, 'Lunatic难度').u, 3);
  assert.equal(bandOf(entry, '1-1000名'), null);
  assert.deepEqual(orderedBands(entry).map((item) => item.b), ['1-20000名', 'Lunatic难度', '1-100名']);
  assert.equal(bestBand(entry).b, '1-20000名');
  assert.equal(bestBand({ k: 'x', br: [] }), null);
  assert.equal(hasQualified(entry), true);
  assert.equal(hasQualified({ k: 'x', br: [band('1-20000名', THRESHOLD)] }), false);
});

test('默认只保留任一分段超过 20% 的场次', () => {
  assert.deepEqual(visibleEntries(ENTRIES).map((entry) => entry.k), [
    'JP/20261104.db|',
    'JP/20261118.db|Heavy',
    'JP/20261118.db|Light',
  ]);
  assert.equal(visibleEntries([{ k: 'x', br: [band('1-20000名', 20)] }]).length, 0);
});

test('顶分低使用率展示保留全部场次', () => {
  const list = visibleEntries(ENTRIES, { lowUse: true });
  assert.equal(list.length, 3);
  assert.equal(visibleEntries([{ k: 'x', br: [band('1-100名', 3)] }], { lowUse: true }).length, 1);
});

test('仅看一档只保留一档达标的场次', () => {
  assert.deepEqual(visibleEntries(ENTRIES, { onlyOne: true }).map((entry) => entry.k), [
    'JP/20261104.db|',
    'JP/20261118.db|Heavy',
  ]);
});

test('排序只改顺序不筛行', () => {
  const list = visibleEntries(ENTRIES, { sortBy: '1-1000名' });
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((entry) => entry.k), [
    'JP/20261118.db|Light',
    'JP/20261104.db|',
    'JP/20261118.db|Heavy',
  ]);
});

test('同一期大决战的多个护甲只计一期', () => {
  assert.equal(countPeriods(ENTRIES, BATTLES), 2);
  assert.equal(countPeriods([], BATTLES), 0);
});

test('分段达标统计按期去重、平均值按场次', () => {
  const summary = bracketSummary(ENTRIES, '1-20000名', BATTLES);
  assert.deepEqual(summary, { periods: 2, blocks: 2, average: 27.5 });
  const single = bracketSummary(ENTRIES, '1-1000名', BATTLES);
  assert.deepEqual(single, { periods: 1, blocks: 1, average: 22 });
  assert.equal(bracketSummary(ENTRIES, '1-100名', BATTLES), null);
});

test('学生按平均出场率排序', () => {
  const students = [
    { id: 1, avg: 10, n: 5 },
    { id: 2, avg: 30, n: 1 },
    { id: 3, avg: 30, n: 4 },
    { id: 4, avg: 0, n: 0 },
  ];
  assert.deepEqual(sortStudents(students).map((student) => student.id), [3, 2, 1, 4]);
  assert.deepEqual(sortStudents(students).map((student) => student.id), [3, 2, 1, 4], '不修改入参');
});

test('搜索支持姓名、英文名与 ID', () => {
  const students = [
    { id: 10000, name: '爱露', en: 'Aru', avg: 1, n: 1 },
    { id: 20000, name: '日奈', en: 'Hina', avg: 1, n: 1 },
  ];
  assert.equal(searchStudents(students, '').length, 2);
  assert.deepEqual(searchStudents(students, '爱').map((student) => student.id), [10000]);
  assert.deepEqual(searchStudents(students, 'hina').map((student) => student.id), [20000]);
  assert.deepEqual(searchStudents(students, '20000').map((student) => student.id), [20000]);
  assert.equal(searchStudents(students, '不存在').length, 0);
});

test('顶栏场次计数', () => {
  assert.deepEqual(blockCounts(BATTLES), { total: 1, grand: 1, blocks: 3 });
  assert.deepEqual(blockCounts({}), { total: 0, grand: 0, blocks: 0 });
  assert.equal(BRACKETS.length, 4);
});

test('最高排名参考：规整合法数据', () => {
  const entry = {
    k: 'JP/20261104.db|',
    br: [],
    e: {
      a: { r: 1234, t: [[10000, 20000, 30000]] },
      w: { r: 98, t: [[20000, 30000], [30000], [10000, 20000, 30000, 40000]] },
    },
  };
  assert.deepEqual(normalizeRefs(entry), {
    a: { rank: 1234, teams: [[10000, 20000, 30000]] },
    w: { rank: 98, teams: [[20000, 30000], [30000], [10000, 20000, 30000, 40000]] },
  });
});

test('最高排名参考：丢弃坏数据', () => {
  assert.deepEqual(normalizeRefs({}), { a: null, w: null });
  assert.deepEqual(normalizeRefs({ e: null }), { a: null, w: null });
  assert.deepEqual(normalizeRefs({ e: { a: { r: 0, t: [] }, w: { r: 'x' } } }), { a: null, w: null });
  assert.deepEqual(normalizeRefs({ e: { a: { r: 5.5, t: [[1]] } } }), { a: null, w: null });
  // 队伍最多保留 3 支，空队伍与非数字成员被丢掉
  assert.deepEqual(
    normalizeRefs({ e: { a: { r: 7, t: [[1], [], [2, 'x'], [3], [4]] } } }),
    { a: { rank: 7, teams: [[1], [2], [3]] }, w: null },
  );
});

test('排名展示带千分位', () => {
  assert.equal(formatRank(1), '#1');
  assert.equal(formatRank(12345), '#12,345');
  assert.equal(formatRank(105577), '#105,577');
});
