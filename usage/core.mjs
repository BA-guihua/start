// 出场率查询的纯函数模块：口径、筛选、排序与文案。
// 不碰 DOM、不读 localStorage，方便用 node:test 直接导入测试。

export const THRESHOLD = 20;

export const BRACKETS = ['1-20000名', 'Lunatic难度', '1-1000名', '1-100名'];

export const BR_LABEL = {
  '1-20000名': '1-20000 名',
  'Lunatic难度': 'Lunatic 难度',
  '1-1000名': '1-1000 名',
  '1-100名': '1-100 名',
};

export const BR_SHORT = {
  '1-20000名': '1-20000',
  'Lunatic难度': 'Lunatic',
  '1-1000名': '1-1000',
  '1-100名': '1-100',
};

export const BR_NOTE = {
  '1-20000名': '总分前 20000 名',
  'Lunatic难度': '仅 Lunatic 通关',
  '1-1000名': '前 1000 名',
  '1-100名': '前 100 名',
};

export const STAR_NAMES = ['未开专', 'S1', 'S2', 'S3', 'S4'];

export const ARMOR_LABELS = {
  Light: '轻装甲',
  Heavy: '重装甲',
  Special: '特殊装甲',
  Elastic: '弹力装甲',
};

export function formatDate(value) {
  const text = String(value ?? '');
  return /^\d{8}$/.test(text) ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}` : text;
}

export function percent(value, digits = 2) {
  return `${Number(value ?? 0).toFixed(digits)}%`;
}

export function battleTypeLabel(battle) {
  return battle?.type === 'GA' ? '大决战' : '总力战';
}

/** 大决战的 S 编号显示成 G，和总力战区分开。 */
export function seasonOf(battle) {
  const season = String(battle?.season ?? '');
  return battle?.type === 'GA' && /^S\d+$/.test(season) ? `G${season.slice(1)}` : season;
}

export function armorLabel(armor) {
  return ARMOR_LABELS[armor] ?? armor ?? '';
}

export function bandOf(entry, bracket) {
  return entry?.br?.find((band) => band.b === bracket) ?? null;
}

/** 按固定顺序（一档 → Lunatic → 前 1000 → 前 100）排列分段。 */
export function orderedBands(entry) {
  return [...(entry?.br ?? [])].sort((a, b) => BRACKETS.indexOf(a.b) - BRACKETS.indexOf(b.b));
}

export function bestBand(entry) {
  const bands = entry?.br ?? [];
  if (!bands.length) return null;
  return bands.reduce((best, band) => (band.u > best.u ? band : best), bands[0]);
}

export function hasQualified(entry) {
  return (entry?.br ?? []).some((band) => band.u > THRESHOLD);
}

/**
 * 场次列表的筛选与排序。
 * - 默认只保留任一分段使用率 > 20% 的场次；lowUse 打开后全部保留。
 * - onlyOne 只保留「1-20000 名 > 20%」的场次。
 * - sortBy 只改顺序，不筛行。
 */
export function visibleEntries(entries, { lowUse = false, onlyOne = false, sortBy = null } = {}) {
  let list = [...(entries ?? [])];
  if (!lowUse) list = list.filter(hasQualified);
  if (onlyOne) {
    list = list.filter((entry) => {
      const band = bandOf(entry, '1-20000名');
      return Boolean(band) && band.u > THRESHOLD;
    });
  }
  if (sortBy) {
    const value = (entry) => bandOf(entry, sortBy)?.u ?? -1;
    list.sort((a, b) => value(b) - value(a));
  }
  return list;
}

/** 计数按「期」去重：同一期大决战的多个护甲只算 1 期。 */
export function countPeriods(entries, battles) {
  return new Set((entries ?? []).map((entry) => battles?.[entry.k]?.db ?? entry.k)).size;
}

/** 某分段的达标统计：期数、达标场次数与平均使用率。 */
export function bracketSummary(entries, bracket, battles) {
  const periods = new Set();
  const values = [];
  for (const entry of entries ?? []) {
    const band = bandOf(entry, bracket);
    if (!band || !(band.u > THRESHOLD)) continue;
    periods.add(battles?.[entry.k]?.db ?? entry.k);
    values.push(band.u);
  }
  if (!values.length) return null;
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  return { periods: periods.size, blocks: values.length, average };
}

/** 学生一览：按平均出场率降序，其次达标场次数，再按目录顺序。 */
export function sortStudents(students) {
  return [...(students ?? [])]
    .map((student, index) => ({ student, index }))
    .sort((a, b) => (b.student.avg - a.student.avg)
      || (b.student.n - a.student.n)
      || (a.index - b.index))
    .map((item) => item.student);
}

/** 搜索：姓名、英文名或学生 ID。 */
export function searchStudents(students, query) {
  const text = String(query ?? '').trim().toLowerCase();
  if (!text) return [...(students ?? [])];
  return (students ?? []).filter((student) => `${student.name ?? ''} ${student.en ?? ''} ${student.id}`
    .toLowerCase()
    .includes(text));
}

/** 顶栏的期数说明：大决战同一期的多个护甲只计 1 次。 */
export function blockCounts(battles) {
  const all = Object.values(battles ?? {});
  const total = all.filter((battle) => battle.type !== 'GA').length;
  const grand = new Set(all.filter((battle) => battle.type === 'GA').map((battle) => battle.db)).size;
  return { total, grand, blocks: all.length };
}

/**
 * 场次里的最高排名参考：a = 只借不用，w = 不带该学生。
 * 数据来自流水线（scripts/usage.py 的 collect_refs），这里只做校验与规整：
 * 排名必须是正整数，队伍最多 3 支、每支成员都是学生 ID。坏数据一律丢弃。
 */
export function normalizeRefs(entry) {
  const refs = entry?.e;
  const pick = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const rank = Number(raw.r);
    if (!Number.isInteger(rank) || rank <= 0) return null;
    const teams = (Array.isArray(raw.t) ? raw.t : [])
      .map((team) => (Array.isArray(team) ? team.map(Number).filter(Number.isInteger) : []))
      .filter((team) => team.length)
      .slice(0, 3);
    return { rank, teams };
  };
  return { a: pick(refs?.a), w: pick(refs?.w) };
}

/** 排名展示：#12,345。 */
export function formatRank(rank) {
  return `#${Number(rank).toLocaleString('en-US')}`;
}
