// 日服日历的纯函数模块：日期换算、月历网格、横条切分、搜索与历史。
// 这里不碰 DOM、不读 localStorage，方便用 node:test 直接导入测试。

export const KINDS = ['banner', 'event', 'raid', 'grand', 'frr'];

export const KIND_LABELS = {
  banner: '卡池',
  event: '活动',
  raid: '总力战',
  grand: '大决战',
  frr: '制约解除作战',
};

// 搜索别名：玩家常用的叫法。
export const KIND_ALIASES = {
  banner: '招募 抽卡 UP ピックアップ 募集 卡池',
  event: '活动 イベント 复刻 剧情',
  raid: '总力战 总力 総力戦 团本',
  grand: '大决战 大决 大決戦 团本',
  frr: '制约解除作战 制约解除 制約解除決戦 爬塔',
};

export const ARMOR_LABELS = {
  LightArmor: '轻装甲',
  HeavyArmor: '重装甲',
  Unarmed: '特殊装甲',
  ElasticArmor: '弹力装甲',
  Normal: '普通装甲',
};

export const ARMOR_ALIASES = {
  LightArmor: '轻装甲 轻装 红甲',
  HeavyArmor: '重装甲 重装 黄甲',
  Unarmed: '特殊装甲 特殊 蓝甲',
  ElasticArmor: '弹力装甲 弹力 紫甲',
  Normal: '普通装甲 普通',
};

// 月历泳道：同类排期排在同一行，避免互相遮挡。
export const LANES = [
  { key: 'banner', kinds: ['banner'], label: '卡池' },
  { key: 'event', kinds: ['event'], label: '活动' },
  { key: 'raid', kinds: ['raid', 'grand'], label: '总力／大决战' },
  { key: 'frr', kinds: ['frr'], label: '制约解除作战' },
];

export const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export const DAY_MS = 86400000;
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const HISTORY_KEY = 'ba-nav.calendar.history.v1';
export const HISTORY_LIMIT = 8;
export const SEARCH_LIMIT = 60;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const pad = (value) => String(value).padStart(2, '0');

/* ------------------------------------------------------------------ */
/* 日期与时间（全部按日本时间 JST 展示）                                */
/* ------------------------------------------------------------------ */

export function isDateString(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function isMonthString(value) {
  return typeof value === 'string' && MONTH_RE.test(value);
}

/** 把 YYYY-MM-DD 当作纯日期（UTC 零点）换算成毫秒。 */
export function civilMs(date) {
  return Date.parse(`${date}T00:00:00Z`);
}

export function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * UTC ISO 8601 -> 日本时间。
 * 返回 { date: 'YYYY-MM-DD', time: 'HH:MM' }，跨日会落到正确的 JST 日期。
 * 只接受带时分的时间戳：只有日期的字符串会被当成 UTC 零点，跨时区后容易差一天。
 */
export function utcToJst(iso) {
  if (typeof iso !== 'string' || !TIMESTAMP_RE.test(iso)) throw new TypeError(`非法时间：${iso}`);
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new TypeError(`非法时间：${iso}`);
  const shifted = new Date(ms + JST_OFFSET_MS);
  return {
    date: isoDate(shifted.getTime()),
    time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
  };
}

export function toJstDate(iso) {
  return utcToJst(iso).date;
}

export function toJstDateTime(iso) {
  const { date, time } = utcToJst(iso);
  return `${date} ${time}`;
}

/** 当前日本时间日期，默认取系统时间。 */
export function todayJst(now = new Date()) {
  return toJstDate(now.toISOString());
}

/** 快照时间戳 -> 日本时间可读文本；非法输入返回空串。 */
export function formatJstStamp(iso) {
  if (typeof iso !== 'string' || !TIMESTAMP_RE.test(iso)) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return toJstDateTime(iso);
}

export function addDays(date, delta) {
  return isoDate(civilMs(date) + delta * DAY_MS);
}

export function monthOf(date) {
  return String(date).slice(0, 7);
}

export function addMonths(month, delta) {
  const [year, index] = month.split('-').map(Number);
  const total = year * 12 + (index - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (((total % 12) + 12) % 12) + 1;
  return `${nextYear}-${pad(nextMonth)}`;
}

export function monthTitle(month) {
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;
}

export function clampMonth(month, min, max) {
  if (!isMonthString(month)) return max;
  if (min && month < min) return min;
  if (max && month > max) return max;
  return month;
}

/**
 * 月历网格：周一起始，返回若干周，每周 7 个 YYYY-MM-DD。
 * 首周与末周会包含相邻月份的日期。
 */
export function monthGrid(month) {
  const first = civilMs(`${month}-01`);
  const next = civilMs(`${addMonths(month, 1)}-01`);
  const firstWeek = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS;
  const weeks = Math.ceil((next - firstWeek) / (7 * DAY_MS));
  const grid = [];
  for (let week = 0; week < weeks; week += 1) {
    const days = [];
    for (let day = 0; day < 7; day += 1) {
      days.push(isoDate(firstWeek + (week * 7 + day) * DAY_MS));
    }
    grid.push(days);
  }
  return grid;
}

/** 月历可见范围（首周周一 ~ 末周周日）。 */
export function monthSpan(month) {
  const grid = monthGrid(month);
  return { first: grid[0][0], last: grid[grid.length - 1][6] };
}

/** 数据覆盖的月份范围；没有数据时返回 null。 */
export function monthRange(entries) {
  if (!Array.isArray(entries) || !entries.length) return null;
  let min = entries[0].start;
  let max = entries[0].end;
  for (const entry of entries) {
    if (entry.start < min) min = entry.start;
    if (entry.end > max) max = entry.end;
  }
  return { min: monthOf(min), max: monthOf(max) };
}

/* ------------------------------------------------------------------ */
/* 条目整理                                                            */
/* ------------------------------------------------------------------ */

export function entryKey(entry) {
  return [entry.kind, entry.start, entry.end, entry.title].join('|');
}

const KIND_ORDER = new Map(KINDS.map((kind, index) => [kind, index]));

export function compareEntries(a, b) {
  return (
    a.start.localeCompare(b.start) ||
    a.end.localeCompare(b.end) ||
    (KIND_ORDER.get(a.kind) ?? KINDS.length) - (KIND_ORDER.get(b.kind) ?? KINDS.length) ||
    a.title.localeCompare(b.title)
  );
}

/** 校验并规整单条排期；不合格返回 null。 */
export function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = raw.kind;
  if (!KIND_ORDER.has(kind)) return null;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) return null;
  if (!isDateString(raw.start) || !isDateString(raw.end)) return null;
  if (raw.start > raw.end) return null;

  const entry = {
    kind,
    title,
    titleEn: typeof raw.titleEn === 'string' && raw.titleEn.trim() ? raw.titleEn.trim() : title,
    start: raw.start,
    end: raw.end,
    source: typeof raw.source === 'string' && raw.source ? raw.source : 'https://yuzutrends.app/dashboard/jp',
    predicted: raw.predicted === true,
    season: Number.isInteger(raw.season) ? raw.season : null,
  };
  if (typeof raw.from === 'string' && raw.from) entry.from = raw.from;
  if (typeof raw.until === 'string' && raw.until) entry.until = raw.until;
  if (Array.isArray(raw.students)) {
    entry.students = raw.students
      .filter((student) => student && Number.isInteger(student.id) && typeof student.name === 'string' && student.name)
      .map((student) => ({ id: student.id, name: student.name }));
  }
  if (Array.isArray(raw.armors)) {
    entry.armors = raw.armors
      .filter((armor) => armor && typeof armor.type === 'string' && armor.type)
      .map((armor) => (armor.difficulty ? { type: armor.type, difficulty: armor.difficulty } : { type: armor.type }));
  }
  return entry;
}

/** 规整整份快照：过滤坏数据、去重、按开始时间排序。 */
export function normalizeEntries(payload) {
  const list = payload && Array.isArray(payload.entries) ? payload.entries : [];
  const seen = new Set();
  const entries = [];
  for (const raw of list) {
    const entry = normalizeEntry(raw);
    if (!entry) continue;
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries.sort(compareEntries);
}

export function filterByKinds(entries, enabled) {
  const allow = enabled instanceof Set ? enabled : new Set(enabled);
  return entries.filter((entry) => allow.has(entry.kind));
}

/** 与 [from, to] 闭区间有交集的条目。 */
export function entriesOverlapping(entries, from, to) {
  return entries.filter((entry) => entry.start <= to && entry.end >= from);
}

export function coverageText(entries) {
  if (!Array.isArray(entries) || !entries.length) return '暂无排期数据';
  let min = entries[0].start;
  for (const entry of entries) {
    if (entry.start < min) min = entry.start;
  }
  return `自 ${min.slice(0, 4)} 年 ${Number(min.slice(5, 7))} 月起的卡池、活动及作战排期`;
}

/** 详情里的起止时间：有精确时间显示时分，否则只显示日期。 */
export function formatRange(entry) {
  const from = entry.from || entry.start;
  const until = entry.until || entry.end;
  return `${from} 至 ${until}（日本时间）`;
}

/* ------------------------------------------------------------------ */
/* 横条切分                                                            */
/* ------------------------------------------------------------------ */

/** 某一周需要绘制的条目：与这一周有交集且类别已启用。 */
export function weekItems(entries, weekStart, enabled) {
  const weekEnd = addDays(weekStart, 6);
  return entriesOverlapping(filterByKinds(entries, enabled), weekStart, weekEnd);
}

/**
 * 把条目切分成一周内的横条片段（按天粒度）。
 * 同一泳道里时间重叠的条目会纵向堆叠（row 从 0 开始）；
 * 跨周 / 跨月的条目在相邻两周各得一段，并用 continuesBefore / continuesAfter 标记。
 * 返回 [{ item, row, left, right, startColumn, endColumn, continuesBefore, continuesAfter }]，
 * 其中 left / right 以“列”为单位（0~7）。
 */
export function layoutWeek(items, weekStart) {
  const weekEnd = addDays(weekStart, 6);
  const startMs = civilMs(weekStart);
  const rows = [];
  const segments = [];

  for (const item of [...items].sort(compareEntries)) {
    const from = item.start < weekStart ? weekStart : item.start;
    const to = item.end > weekEnd ? weekEnd : item.end;
    if (from > to) continue;

    let row = rows.findIndex((occupants) => occupants.every((other) => to < other.from || from > other.to));
    if (row === -1) {
      rows.push([{ from, to }]);
      row = rows.length - 1;
    } else {
      rows[row].push({ from, to });
    }

    const startColumn = Math.round((civilMs(from) - startMs) / DAY_MS);
    const endColumn = Math.round((civilMs(to) - startMs) / DAY_MS);
    segments.push({
      item,
      row,
      left: startColumn,
      right: endColumn + 1,
      startColumn,
      endColumn,
      continuesBefore: item.start < weekStart,
      continuesAfter: item.end > weekEnd,
    });
  }
  return segments;
}

/** 这一周的某个泳道需要几行（没有条目时为 0）。 */
export function weekRowCount(segments) {
  return segments.reduce((max, segment) => Math.max(max, segment.row + 1), 0);
}

/** 片段 -> 泳道内的百分比定位。 */
export function barGeometry(segment) {
  return {
    left: (segment.left * 100) / 7,
    width: ((segment.right - segment.left) * 100) / 7,
  };
}

/** 横条是否窄到放不下护甲与预测标记（只占一天）。 */
export function isShortBar(segment) {
  return segment.right - segment.left <= 1;
}

/* ------------------------------------------------------------------ */
/* 搜索                                                                */
/* ------------------------------------------------------------------ */

export function normalizeText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function tokenize(query) {
  return String(query ?? '')
    .trim()
    .split(/\s+/)
    .map(normalizeText)
    .filter(Boolean);
}

function armorSearchText(armor) {
  const type = armor.type;
  return [type, ARMOR_LABELS[type], ARMOR_ALIASES[type], armor.difficulty].filter(Boolean).join(' ');
}

const searchTextCache = new WeakMap();

/** 一条排期参与搜索的全部文本（已归一化）。 */
export function entrySearchText(entry) {
  if (entry && typeof entry === 'object' && searchTextCache.has(entry)) {
    return searchTextCache.get(entry);
  }
  const fields = [
    entry.title,
    entry.titleEn,
    KIND_LABELS[entry.kind],
    KIND_ALIASES[entry.kind],
    entry.season === null ? '' : `s${entry.season} 第${entry.season}期`,
    entry.start,
    entry.end,
    ...(entry.students || []).map((student) => student.name),
    ...(entry.armors || []).map(armorSearchText),
  ];
  const text = normalizeText(fields.filter(Boolean).join(' '));
  if (entry && typeof entry === 'object') searchTextCache.set(entry, text);
  return text;
}

/**
 * 搜索排期：多个关键词需全部命中；`S89` / `89` 这类按赛季号匹配。
 * 结果按开始时间倒序（最新在前）。
 */
export function searchEntries(entries, query, limit = SEARCH_LIMIT) {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  const matched = entries.filter((entry) => {
    const text = entrySearchText(entry);
    return tokens.every((token) => {
      const seasonToken = /^(?:s|第)?(\d{1,3})(?:期)?$/.exec(token);
      if (seasonToken && entry.season !== null && Number(seasonToken[1]) === entry.season) return true;
      return text.includes(token);
    });
  });
  return matched.sort((a, b) => b.start.localeCompare(a.start) || compareEntries(a, b)).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 搜索历史（localStorage 读写留给 app.mjs）                            */
/* ------------------------------------------------------------------ */

export function historyItem(entry) {
  const item = { kind: entry.kind, title: entry.title, start: entry.start, end: entry.end };
  if (entry.season !== null && entry.season !== undefined) item.season = entry.season;
  return item;
}

/** 从 localStorage 读到的原始值里挑出合法记录。 */
export function sanitizeHistory(raw, limit = HISTORY_LIMIT) {
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (!KIND_ORDER.has(item.kind)) continue;
    if (typeof item.title !== 'string' || !item.title) continue;
    if (!isDateString(item.start) || !isDateString(item.end)) continue;
    const clean = { kind: item.kind, title: item.title, start: item.start, end: item.end };
    if (Number.isInteger(item.season)) clean.season = item.season;
    const key = entryKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= limit) break;
  }
  return result;
}

/** 最近点选过的排期，最新的排在最前。 */
export function pushHistory(list, entry, limit = HISTORY_LIMIT) {
  const item = historyItem(entry);
  const key = entryKey(item);
  return [item, ...(Array.isArray(list) ? list : []).filter((previous) => entryKey(previous) !== key)].slice(0, limit);
}
