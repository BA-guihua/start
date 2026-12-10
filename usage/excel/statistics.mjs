// 就业统计：统计口径与特殊场次规则。全部为纯函数，不依赖 DOM。
//
// 输入的数据契约（由 usage 流水线产出）：
//   data/usage-catalog.json  { generated, snapshot, students[], battles[] }
//   data/usage-compact.json  { generated, students: { id: [{ k, br: [{ b, u, o, p, d, s }] }] } }
//   data/usage-full/{year}.json { year, students: { id: [...] } }
//
// 分段顺序、阈值与日期格式和查询页共用一份定义（usage/core.mjs），
// 否则 Excel 与页面会各自漂移。

import { BRACKETS, THRESHOLD, formatDate } from '../core.mjs';

export { BRACKETS, THRESHOLD, formatDate };

export const BRACKET_LABELS = {
  '1-20000名': '一档 · 前 20,000 名',
  'Lunatic难度': 'Lunatic 难度',
  '1-1000名': '前 1,000 名',
  '1-100名': '前 100 名',
};

export const BRACKET_SHORT = ['一档', 'Lunatic', '前1000名', '前100名'];

export const BRACKET_RATE_LABELS = ['一档使用率', 'Lunatic使用率', '前1000使用率', '前100名使用率'];

export const BUILD_LABELS = ['未开专', 'S1', 'S2', 'S3', 'S4'];

export const ARMOR_CHARS = { Light: '红', Heavy: '黄', Special: '蓝', Elastic: '紫' };

export const ARMOR_COLORS = {
  Light: 'FFFF0000',
  Heavy: 'FFFFC000',
  Special: 'FF0070C0',
  Elastic: 'FF7030A0',
};

const TERRAIN_NAMES = {
  Indoor: '室内',
  Outdoor: '野外',
  Street: '街区',
  市街: '街区',
  室外: '野外',
  室内: '室内',
  野外: '野外',
  街区: '街区',
};

/** 场次 + 分段的复合键。 */
export function entryKey(battleKey, bracket) {
  return JSON.stringify([String(battleKey), bracket]);
}

/** 规则的去重键：学生 + 场次 + 分段。 */
export function ruleKey(rule) {
  return [rule.student, rule.battle, rule.bracket].join('|');
}

export function formatBeijingTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} `
    + `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

/** 场次展示名：赛季 +（护甲）+ 地形 + 标题。 */
export function battleLabel(battle, { armor = false } = {}) {
  if (!battle) return '';
  const terrain = TERRAIN_NAMES[battle.terrain] ?? battle.terrain ?? '';
  const armorChar = armor ? (ARMOR_CHARS[battle.armor] ?? '') : '';
  return `${battle.season ?? ''}${armorChar}${terrain}${battle.title ?? ''}`;
}

function byOrder(a, b) {
  const orderA = Number.isFinite(Number(a.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER;
  const orderB = Number.isFinite(Number(b.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER;
  return orderA - orderB || Number(a.id) - Number(b.id);
}

/**
 * 整理赛季目录：学生按日服实装顺序排序，场次按日期升序，并建立索引。
 * 不修改入参。
 */
export function prepareModel(catalog) {
  if (!catalog || typeof catalog !== 'object') throw Error('赛季目录格式不正确。');
  if (!Array.isArray(catalog.students)) throw Error('赛季目录缺少学生列表。');
  if (!Array.isArray(catalog.battles)) throw Error('赛季目录缺少场次列表。');

  const students = catalog.students
    .map((student) => ({ ...student, id: Number(student.id) }))
    .sort(byOrder);
  const battles = catalog.battles
    .map((battle) => ({ ...battle }))
    .sort((a, b) => Number(a.date) - Number(b.date) || String(a.k).localeCompare(String(b.k), 'en'));

  const battleByKey = new Map();
  for (const battle of battles) battleByKey.set(String(battle.k), battle);

  const periods = new Set();
  for (const battle of battles) periods.add(String(battle.db));

  const latestOf = (type) => {
    let found = null;
    for (const battle of battles) if (battle.type === type) found = battle;
    return found;
  };

  return {
    generated: catalog.generated ?? '',
    snapshot: catalog.snapshot ?? {},
    students,
    battles,
    battleByKey,
    periodCount: periods.size,
    oldestDate: battles.length ? Number(battles[0].date) : null,
    latestDate: battles.length ? Number(battles[battles.length - 1].date) : null,
    latest: { TA: latestOf('TA'), GA: latestOf('GA') },
  };
}

/** 按实装顺序取首尾闭区间。 */
export function selectRange(model, firstId, lastId) {
  const start = model.students.findIndex((student) => student.id === Number(firstId));
  const end = model.students.findIndex((student) => student.id === Number(lastId));
  if (start < 0 || end < 0 || end < start) throw Error('请选择有效的首尾学生。');
  return model.students.slice(start, end + 1);
}

/** 规则数组清洗：补默认开关、丢弃不完整项、按「学生+场次+分段」去重。 */
export function normalizeRules(rules) {
  if (!Array.isArray(rules)) return [];
  const seen = new Set();
  const result = [];
  for (const rule of rules) {
    if (!rule || rule.student == null || !rule.battle || !BRACKETS.includes(rule.bracket)) continue;
    const item = {
      student: Number(rule.student),
      battle: String(rule.battle),
      bracket: rule.bracket,
      mark: rule.mark !== false,
      count: rule.count !== false,
      average: rule.average !== false,
    };
    const key = ruleKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/** 把某学生的场次记录摊平成「场次 + 分段」条目表。 */
export function buildEntries(records, battleByKey) {
  const entries = new Map();
  for (const record of records ?? []) {
    if (!record || record.k == null) continue;
    const battle = battleByKey.get(String(record.k));
    if (!battle) continue;
    for (const band of record.br ?? []) {
      if (!band || !band.b) continue;
      entries.set(entryKey(record.k, band.b), { ...band, battle });
    }
  }
  return entries;
}

function compareAppearances(a, b) {
  return (Number(b.u) - Number(a.u))
    || (Number(b.battle.date) - Number(a.battle.date))
    || String(a.battle.k).localeCompare(String(b.battle.k), 'en');
}

/** 最高自出率：自出率高者优先，同值取更晚的场次，再按场次键升序。 */
function pickTopOwn(appearances) {
  let top = null;
  for (const entry of appearances) {
    if (!top) {
      top = entry;
      continue;
    }
    const better = (Number(entry.o) - Number(top.o))
      || (Number(entry.battle.date) - Number(top.battle.date))
      || String(top.battle.k).localeCompare(String(entry.battle.k), 'en');
    if (better > 0) top = entry;
  }
  return top;
}

/**
 * 单个学生的统计结果。
 * - 默认只有使用率严格大于 20% 的分段记录参与统计；
 * - 特殊规则（rulesForStudent: entryKey -> rule）可以让不足 20% 的场次参与，
 *   并分别控制正表打勾 / 计入出场次数 / 计入平均使用率；
 * - 同一期大决战的多护甲按 db 去重，只计一次。
 */
export function buildStudent(student, entries, rulesForStudent = new Map()) {
  const marksByPeriod = new Map();

  const panels = BRACKETS.map((bracket, index) => {
    const countedPeriods = new Set();
    const rates = [];
    const appearances = [];

    for (const entry of entries.values()) {
      if (entry.b !== bracket) continue;
      if (!entry.d) continue;
      const rule = rulesForStudent.get(entryKey(entry.battle.k, bracket));
      if (!(Number(entry.u) > THRESHOLD) && !rule) continue;

      const period = String(entry.battle.db);
      if (rule?.mark !== false) {
        let record = marksByPeriod.get(period);
        if (!record) {
          record = { battle: entry.battle, marks: BRACKETS.map(() => new Set()) };
          marksByPeriod.set(period, record);
        }
        record.marks[index].add(entry.battle.armor || '');
      }
      if (rule?.count !== false) countedPeriods.add(period);
      if (rule?.average !== false) rates.push(Number(entry.u));
      if (rule?.count === false && rule?.average === false) continue;

      appearances.push({
        battle: entry.battle,
        u: Number(entry.u),
        o: Number(entry.o),
        p: Number(entry.p),
        s: Array.isArray(entry.s) ? entry.s.map(Number) : [0, 0, 0, 0, 0],
      });
    }

    appearances.sort(compareAppearances);
    const best = appearances[0] ?? null;
    const topOwn = pickTopOwn(appearances);
    // 4 位小数与上游一致（显示仍按 0.00% 两位），避免名次被舍入误差打乱。
    const average = countedPeriods.size > 1 && rates.length
      ? Number((rates.reduce((sum, value) => sum + value, 0) / rates.length).toFixed(4))
      : null;

    return {
      bracket,
      metrics: [
        countedPeriods.size,
        average,
        best ? best.u : null,
        topOwn ? topOwn.o : null,
      ],
      ranks: [null, null, null, null],
      best,
      topOwn,
      details: appearances.slice(0, 3),
    };
  });

  const raidRows = [...marksByPeriod.values()]
    .sort((a, b) => Number(a.battle.date) - Number(b.battle.date)
      || String(a.battle.db).localeCompare(String(b.battle.db), 'en'))
    .map((record) => ({ battle: record.battle, marks: record.marks.map((hits) => [...hits].sort()) }));

  return {
    id: Number(student.id),
    name: student.name ?? '',
    released: student.released ?? '',
    type: student.type ?? '',
    role: student.role ?? '',
    recruit: student.recruit ?? '',
    panels,
    raidRows,
  };
}

/**
 * 各分段、各指标单独排名；空值不参与排名，并列取相同名次。
 * 分母取该列末位名次（并列时小于参评人数），与参考工作簿一致；
 * 出场次数为 0 表示该期未参评，只有大于 0 才进名次池。
 */
export function rankStudents(results) {
  for (let b = 0; b < BRACKETS.length; b += 1) {
    for (let m = 0; m < 4; m += 1) {
      const pool = results
        .map((result) => result.panels[b])
        .filter((panel) => panel.metrics[m] != null && !(m === 0 && panel.metrics[m] === 0));
      const ordered = pool.map((panel) => panel.metrics[m]).sort((x, y) => y - x);
      const firstIndex = new Map();
      let lastRank = 0;
      ordered.forEach((value, index) => {
        if (firstIndex.has(value)) return;
        firstIndex.set(value, index + 1);
        lastRank = index + 1;
      });
      for (const panel of pool) panel.ranks[m] = [firstIndex.get(panel.metrics[m]), lastRank];
    }
  }
  return results;
}

/**
 * 完整的统计流程。loadFull(year) 仅在特殊规则命中压缩快照缺失的场次时调用。
 */
export async function calculateStatistics({ model, snapshot, firstId, lastId, rules, loadFull }) {
  const selected = selectRange(model, firstId, lastId);
  const allRules = normalizeRules(rules);
  const shards = new Map();
  const results = [];

  for (const student of selected) {
    const entries = buildEntries(snapshot?.students?.[String(student.id)], model.battleByKey);
    const applied = new Map();

    for (const rule of allRules) {
      if (rule.student !== student.id) continue;
      const battle = model.battleByKey.get(rule.battle);
      if (!battle) throw Error('特殊规则引用了不可用的赛季或分段。');
      const key = entryKey(battle.k, rule.bracket);
      applied.set(key, rule);
      if (entries.get(key)?.d) continue;

      if (typeof loadFull !== 'function') throw Error('缺少完整明细数据源，无法核实特殊规则。');
      const year = String(battle.date).slice(0, 4);
      if (!shards.has(year)) shards.set(year, Promise.resolve(loadFull(year)));
      const archive = await shards.get(year);
      const record = archive?.students?.[String(student.id)]?.find((item) => String(item.k) === battle.k);
      const band = record?.br?.find((item) => item.b === rule.bracket);
      if (!band?.d) {
        throw Error(`${student.name} · ${battleLabel(battle)} · ${rule.bracket}：没有可核实的出场记录。`);
      }
      entries.set(key, { ...band, battle });
    }

    results.push(buildStudent(student, entries, applied));
  }

  return rankStudents(results);
}

/** 覆盖不足或数据未就绪时的提示。 */
export function coverageIssues(model) {
  if (!model) return ['数据尚未就绪。'];
  const issues = [];
  if (!model.students.length) issues.push('赛季目录中没有学生记录。');
  if (!model.battles.length) issues.push('赛季目录中没有场次记录。');

  const expected = Number(model.snapshot?.raidCount) || 0;
  if (expected && model.periodCount < expected) {
    issues.push(`快照缺少已结算场次：目录仅覆盖 ${model.periodCount} / ${expected} 期。`);
  }
  const latest = Number(model.snapshot?.latestDate) || 0;
  if (latest && model.latestDate && model.latestDate < latest) {
    issues.push(`目录最新一期（${formatDate(model.latestDate)}）早于快照最新期（${formatDate(latest)}）。`);
  }
  return issues;
}

/** 实装日待核实的学生。 */
export function undatedStudents(model) {
  if (!model) return [];
  return model.students.filter((student) => !student.released);
}

/** 搜索弹窗用的匹配文本：姓名、英文名（若目录提供）、学生 ID。 */
export function studentSearchText(student) {
  return `${student.name ?? ''} ${student.en ?? student.nameEn ?? ''} ${student.id}`.toLocaleLowerCase();
}

/** 正表左侧就业列表与批注里使用的分段标记文字。 */
export function markText(marks) {
  const parts = [];
  marks.forEach((hits, index) => {
    if (!hits.length) return;
    const types = hits.map((hit) => ARMOR_CHARS[hit]).filter(Boolean).join('/');
    parts.push(BRACKET_SHORT[index] + (types ? `（${types}）` : ''));
  });
  return parts.join(' / ');
}
