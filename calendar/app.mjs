// 日服日历的 DOM 绑定层：读取 data/calendar.json，渲染月历、搜索与详情。
// 纯逻辑都在 core.mjs 里，这里只负责把状态画到页面上。

import {
  ARMOR_LABELS,
  HISTORY_KEY,
  KINDS,
  KIND_LABELS,
  LANES,
  WEEKDAYS,
  addMonths,
  barGeometry,
  clampMonth,
  coverageText,
  entriesOverlapping,
  entryKey,
  formatJstStamp,
  formatRange,
  isMonthString,
  isShortBar,
  layoutWeek,
  monthGrid,
  monthOf,
  monthRange,
  monthSpan,
  monthTitle,
  normalizeEntries,
  pushHistory,
  sanitizeHistory,
  searchEntries,
  todayJst,
  weekItems,
  weekRowCount,
} from './core.mjs';

import { createKindIcon } from './icons.mjs';
import { readJson } from '../assets/data.mjs';
import { readStorageText, writeStorageJson } from '../assets/storage.mjs';

const DATA_BASE = new URL('../data/', import.meta.url);

// 泳道内每行横条占用的高度（横条 28px + 间距）。
const LANE_ROW_HEIGHT = 33;

const $ = (id) => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const state = {
  entries: [],
  entryByKey: new Map(),
  updated: '',
  min: '',
  max: '',
  month: '',
  enabled: new Set(KINDS),
  highlighted: '',
};

let recent = [];
let searchMatches = [];
let searchResultsOpen = false;

/* ------------------------------------------------------------------ */
/* 状态行                                                              */
/* ------------------------------------------------------------------ */

function setStatus(text, kind = 'info') {
  const node = $('status');
  node.textContent = text;
  if (kind === 'error') node.dataset.state = 'error';
  else delete node.dataset.state;
}

/* ------------------------------------------------------------------ */
/* 详情弹窗                                                            */
/* ------------------------------------------------------------------ */

function armorBadges(armors) {
  if (!armors || !armors.length) return null;
  const list = el('span');
  list.className = 'armor-list';
  for (const armor of armors) {
    const badge = el('span', (ARMOR_LABELS[armor.type] || armor.type) + (armor.difficulty ? ` ${armor.difficulty}` : ''));
    badge.className = `armor-badge ${armor.type}`;
    list.append(badge);
  }
  return list;
}

function showDetail(entry) {
  const kind = $('detailKind');
  kind.replaceChildren(createKindIcon(document, entry.kind), document.createTextNode(KIND_LABELS[entry.kind] + (entry.predicted ? ' · 预测' : '')));
  kind.className = `detail-kind ${entry.kind}`;

  $('detailTitle').textContent = entry.title;
  $('detailTime').textContent = formatRange(entry);

  const meta = $('detailMeta');
  meta.replaceChildren();
  if (entry.season !== null && entry.season !== undefined) {
    meta.append(el('span', `第 ${entry.season} 期`, 'detail-chip'));
  }
  const badges = armorBadges(entry.armors);
  if (badges) meta.append(badges);
  if ((entry.kind === 'raid' || entry.kind === 'grand' || entry.kind === 'frr') && !entry.armors?.length) {
    meta.append(el('span', '护甲和难度待更新', 'detail-chip muted'));
  }
  if (entry.predicted) {
    meta.append(el('span', '尚未官宣，仅为预测', 'detail-chip muted'));
  }

  const names = $('detailNames');
  names.replaceChildren(...(entry.students || []).map((student) => el('li', student.name)));
  names.hidden = !(entry.students && entry.students.length);

  const source = $('detailSource');
  source.href = entry.source;
  $('detail').showModal();
}

/* ------------------------------------------------------------------ */
/* 月历渲染                                                            */
/* ------------------------------------------------------------------ */

function buildBar(segment) {
  const { item } = segment;
  const button = el('button');
  button.type = 'button';
  const key = entryKey(item);
  button.dataset.key = key;
  button.className = `bar ${item.kind}`;
  if (isShortBar(segment)) button.classList.add('short');
  if (item.predicted) button.classList.add('predicted');
  if (state.highlighted === key) button.classList.add('highlighted');

  const { left, width } = barGeometry(segment);
  button.style.left = `${left}%`;
  button.style.width = `${width}%`;
  button.style.top = `${segment.row * LANE_ROW_HEIGHT + 2}px`;
  if (segment.continuesBefore) button.classList.add('from-before');
  if (segment.continuesAfter) button.classList.add('to-after');

  const label = `${KIND_LABELS[item.kind]} · ${item.title}`;
  button.setAttribute('aria-label', label + (item.predicted ? '（预测）' : ''));
  button.title = `${label} · ${item.start} 至 ${item.end}`;

  const name = el('span', item.title);
  name.className = 'bar-name';
  button.append(createKindIcon(document, item.kind), name);

  const badges = armorBadges(item.armors);
  if (badges) button.append(badges);
  if (item.predicted) {
    const flag = el('span', '预测', 'bar-flag');
    button.append(flag);
  }

  return button;
}

function renderGrid() {
  const grid = $('grid');
  const today = todayJst();
  const fragment = document.createDocumentFragment();
  const span = monthSpan(state.month);
  const monthEntries = entriesOverlapping(state.entries, span.first, span.last);

  const head = el('div', null, 'weekdays');
  head.append(el('span', '类别'), ...WEEKDAYS.map((day) => el('span', `周${day}`)));
  fragment.append(head);

  let selected = null;
  for (const week of monthGrid(state.month)) {
    const weekNode = el('div', null, 'week');
    const heights = [];

    week.forEach((date, index) => {
      const suffix = `${monthOf(date) === state.month ? '' : ' out'}${date === today ? ' today' : ''}`;
      const column = String(index + 2);

      const cell = el('div', null, `cell${suffix}`);
      cell.style.gridColumn = column;

      const day = el('time', String(Number(date.slice(8))), `day${suffix}`);
      day.dateTime = date;
      day.style.gridColumn = column;
      day.style.gridRow = '1';

      weekNode.append(cell, day);
    });

    LANES.forEach((lane, laneIndex) => {
      const row = String(laneIndex + 2);
      const label = el('span', lane.label, 'lane-label');
      label.style.gridRow = row;

      const track = el('div', null, 'lane');
      track.style.gridRow = row;
      track.setAttribute('aria-label', lane.label);

      const kinds = new Set(lane.kinds.filter((kind) => state.enabled.has(kind)));
      const segments = kinds.size ? layoutWeek(weekItems(monthEntries, week[0], kinds), week[0]) : [];
      for (const segment of segments) {
        const bar = buildBar(segment);
        if (bar.classList.contains('highlighted')) selected = bar;
        track.append(bar);
      }
      heights.push(Math.max(1, weekRowCount(segments)) * LANE_ROW_HEIGHT);
      weekNode.append(label, track);
    });

    weekNode.style.gridTemplateRows = `34px ${heights.map((height) => `${height}px`).join(' ')}`;
    fragment.append(weekNode);
  }

  grid.replaceChildren(fragment);
  return selected;
}

function render() {
  const range = monthRange(state.entries);
  const today = todayJst();
  state.min = range ? range.min : monthOf(today);
  state.max = range ? range.max : monthOf(today);
  state.month = clampMonth(state.month || monthOf(today), state.min, state.max);

  if (location.hash.slice(1) !== state.month) {
    history.replaceState(null, '', `#${state.month}`);
  }

  const monthInput = $('month');
  monthInput.min = state.min;
  monthInput.max = state.max;
  monthInput.value = state.month;

  $('monthTitle').textContent = monthTitle(state.month);
  $('prev').disabled = state.month <= state.min;
  $('next').disabled = state.month >= state.max;

  const selected = renderGrid();
  if (searchResultsOpen) paintResults();
  return selected;
}

/* ------------------------------------------------------------------ */
/* 类别筛选                                                            */
/* ------------------------------------------------------------------ */

const filterButtons = new Map();

function buildFilters() {
  const wrap = $('filters');
  for (const kind of KINDS) {
    const button = el('button');
    button.type = 'button';
    button.className = `filter ${kind}`;
    button.append(createKindIcon(document, kind), document.createTextNode(KIND_LABELS[kind]));
    button.setAttribute('aria-pressed', 'true');
    button.addEventListener('click', () => {
      if (state.enabled.has(kind)) state.enabled.delete(kind);
      else state.enabled.add(kind);
      button.setAttribute('aria-pressed', String(state.enabled.has(kind)));
      render();
    });
    filterButtons.set(kind, button);
    wrap.append(button);
  }
}

function enableKind(kind) {
  state.enabled.add(kind);
  filterButtons.get(kind)?.setAttribute('aria-pressed', 'true');
}

/* ------------------------------------------------------------------ */
/* 搜索                                                                */
/* ------------------------------------------------------------------ */

function scheduleButton(entry, withArmor) {
  const button = el('button');
  button.type = 'button';
  button.className = 'search-hit';

  const kind = el('span');
  kind.className = `search-kind ${entry.kind}`;
  kind.append(createKindIcon(document, entry.kind), document.createTextNode(KIND_LABELS[entry.kind]));

  const title = el('strong', entry.title);
  title.className = 'search-title';

  const dates = el('span', `${entry.season === null || entry.season === undefined ? '' : `S${entry.season} · `}${entry.start} 至 ${entry.end}${entry.predicted ? ' · 预测' : ''}`);
  dates.className = 'search-dates';

  button.append(kind, title, dates);
  if (withArmor) {
    const badges = armorBadges(entry.armors);
    if (badges) button.append(badges);
  }
  return button;
}

function jumpTo(entry) {
  state.highlighted = entryKey(entry);
  state.month = monthOf(entry.start);
  enableKind(entry.kind);
  const bar = render();
  if (bar) {
    bar.focus({ preventScroll: true });
    bar.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  showDetail(entry);
}

function paintResults() {
  const box = $('searchResults');
  const query = $('scheduleSearch').value;
  searchMatches = searchEntries(state.entries, query);
  box.replaceChildren(
    ...searchMatches.map((entry, index) => {
      const button = scheduleButton(entry, true);
      button.dataset.index = String(index);
      if (state.highlighted === entryKey(entry)) button.setAttribute('aria-current', 'true');
      return button;
    }),
  );
  if (!searchMatches.length) {
    const empty = el('p', query.trim() ? '没有找到匹配的排期。' : '输入学生、首领、护甲或赛季号开始搜索。');
    empty.setAttribute('role', 'status');
    box.append(empty);
  }
}

function showResults() {
  searchResultsOpen = true;
  $('searchResults').hidden = false;
  paintResults();
}

function hideResults() {
  searchResultsOpen = false;
  $('searchResults').hidden = true;
}

/* ------------------------------------------------------------------ */
/* 搜索历史                                                            */
/* ------------------------------------------------------------------ */

function loadHistory() {
  recent = sanitizeHistory(readStorageText(HISTORY_KEY));
}

function saveHistory() {
  writeStorageJson(HISTORY_KEY, recent);
  paintHistory();
}

function remember(entry) {
  recent = pushHistory(recent, entry);
  saveHistory();
}

function paintHistory() {
  const box = $('searchHistory');
  $('clearHistory').hidden = !recent.length;
  if (!recent.length) {
    box.replaceChildren(el('p', '点选的排期会显示在这里。'));
    return;
  }
  box.replaceChildren(
    ...recent.map((item, index) => {
      const button = scheduleButton(item, false);
      button.dataset.index = String(index);
      return button;
    }),
  );
}

/* ------------------------------------------------------------------ */
/* 读取数据                                                            */
/* ------------------------------------------------------------------ */

let latestSync = null;

async function readSyncStatus(bust = false) {
  try {
    const data = await readJson(DATA_BASE, 'calendar-status.json', {
      bust,
      swr: !bust,
      onUpdate: (fresh) => {
        if (!fresh || typeof fresh !== 'object') return;
        latestSync = fresh;
        if (state.entries.length) {
          setStatus(describeSnapshot(latestSync), latestSync.ok === false ? 'error' : 'info');
        }
      },
    });
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function describeSnapshot(sync) {
  const parts = [];
  const stamp = formatJstStamp(state.updated);
  parts.push(stamp ? `数据快照 ${stamp}（日本时间）` : '数据快照时间未知');
  parts.push(`共 ${state.entries.length} 条排期`);
  if (sync && sync.ok === false) {
    parts.push(`最近一次同步失败（${sync.error || '原因未知'}），当前显示上一份快照`);
  }
  return parts.join(' · ');
}

function applyCalendarData(payload, sync) {
  const entries = normalizeEntries(payload);
  if (!entries.length) throw new Error('排期数据为空');
  state.entries = entries;
  state.entryByKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
  state.updated = typeof payload.updated === 'string' ? payload.updated : '';
  $('coverage').textContent = coverageText(entries);
  render();
  setStatus(describeSnapshot(sync), sync && sync.ok === false ? 'error' : 'info');
}

async function load({ bust = false } = {}) {
  const button = $('refresh');
  if (button.disabled) return;
  button.disabled = true;
  setStatus('正在读取排期…');
  try {
    const [payload, sync] = await Promise.all([
      readJson(DATA_BASE, 'calendar.json', {
        bust,
        swr: !bust,
        onUpdate: (fresh) => {
          try {
            applyCalendarData(fresh, latestSync);
          } catch {
            // 后台更新数据异常时保留当前视图。
          }
        },
      }),
      readSyncStatus(bust),
    ]);
    latestSync = sync;
    applyCalendarData(payload, sync);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (state.entries.length) {
      setStatus(`刷新失败（${message}），继续显示上次读取的排期。`, 'error');
    } else {
      setStatus(`暂时无法读取排期（${message}），请稍后重试。`, 'error');
    }
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 事件绑定                                                            */
/* ------------------------------------------------------------------ */

function bind() {
  const search = $('scheduleSearch');
  const results = $('searchResults');

  search.addEventListener('input', showResults);
  search.addEventListener('focus', showResults);
  search.addEventListener('click', showResults);

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (event.target !== search && !results.contains(event.target)) hideResults();
    },
    true,
  );

  $('searchWrap').addEventListener('keydown', (event) => {
    if (results.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      search.focus();
      hideResults();
      return;
    }
    const choices = [...results.querySelectorAll('button')];
    if (!choices.length) return;
    const index = choices.indexOf(document.activeElement);
    if (event.key === 'Enter' && event.target === search) {
      event.preventDefault();
      choices[0].click();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      choices[Math.max(0, Math.min(index + step, choices.length - 1))].focus();
    }
  });

  $('grid').addEventListener('click', (event) => {
    const button = event.target.closest('button.bar[data-key]');
    if (!button) return;
    const entry = state.entryByKey.get(button.dataset.key);
    if (entry) showDetail(entry);
  });

  results.addEventListener('click', (event) => {
    const button = event.target.closest('button.search-hit[data-index]');
    if (!button) return;
    const entry = searchMatches[Number(button.dataset.index)];
    if (!entry) return;
    remember(entry);
    state.highlighted = entryKey(entry);
    for (const other of results.querySelectorAll('[aria-current]')) other.removeAttribute('aria-current');
    button.setAttribute('aria-current', 'true');
    jumpTo(entry);
  });

  $('searchHistory').addEventListener('click', (event) => {
    const button = event.target.closest('button.search-hit[data-index]');
    if (!button) return;
    const item = recent[Number(button.dataset.index)];
    if (!item) return;
    hideResults();
    const match =
      state.entryByKey.get(entryKey(item)) ||
      state.entries.find((entry) => entry.kind === item.kind && entry.start === item.start && entry.title === item.title);
    jumpTo(match || { ...item, season: item.season ?? null, predicted: false, students: [], armors: [], source: 'https://yuzutrends.app/dashboard/jp' });
  });

  $('clearHistory').addEventListener('click', () => {
    recent = [];
    saveHistory();
  });

  $('prev').addEventListener('click', () => {
    state.month = addMonths(state.month, -1);
    render();
  });
  $('next').addEventListener('click', () => {
    state.month = addMonths(state.month, 1);
    render();
  });
  $('today').addEventListener('click', () => {
    state.month = monthOf(todayJst());
    render();
  });
  $('month').addEventListener('change', (event) => {
    const value = event.target.value;
    if (isMonthString(value)) {
      state.month = value;
      render();
    }
  });

  $('refresh').addEventListener('click', () => load({ bust: true }));
  $('detail').addEventListener('click', (event) => {
    if (event.target === $('detail')) $('detail').close();
  });
}

function init() {
  buildFilters();
  loadHistory();
  paintHistory();
  bind();

  const hash = location.hash.slice(1);
  state.month = isMonthString(hash) ? hash : monthOf(todayJst());
  render();
  load();
}

init();
