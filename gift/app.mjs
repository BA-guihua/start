import { UNIVERSAL_GIFT, plan, planWithoutInventory } from './planner.mjs';
import { exportPlanPng } from './export.mjs';
import { scanInventoryScreenshot } from './ocr.mjs';
import { readJson } from '../assets/data.mjs';
import { createAvatarSheet } from '../assets/avatar.mjs';
import { formatBeijingTime } from '../assets/time.mjs';
import { readStorageJson, writeStorageJson } from '../assets/storage.mjs';

const $ = (id) => document.getElementById(id);
const DATA = new URL('../data/', import.meta.url);
const VENDOR = new URL('vendor/tesseract/', import.meta.url);
const LOCAL_GIFT_ICON_BASE = new URL('../meme/assets/gifts/', import.meta.url);
const STORAGE_KEY = 'ba-bond-planner-v1';
const MAX_TARGETS = 20;
const MAX_IDLE_MATCHES = 80;
const GIFT_ICON_URL = 'https://schaledb.com/images/item/icon/';

const DEFAULT_STATE = { targets: [], inventory: {}, cap: true, wide: false, strategy: 'priority', noInventory: false };

function sanitizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_STATE, targets: [], inventory: {} };
  const targets = Array.isArray(raw.targets)
    ? raw.targets.filter((target) => target && typeof target === 'object' && Number.isFinite(Number(target.id)))
    : [];
  const inventory = raw.inventory && typeof raw.inventory === 'object' && !Array.isArray(raw.inventory)
    ? { ...raw.inventory }
    : {};
  const strategy = raw.strategy === 'even' || raw.strategy === 'max' ? raw.strategy : 'priority';
  return {
    targets,
    inventory,
    cap: typeof raw.cap === 'boolean' ? raw.cap : DEFAULT_STATE.cap,
    wide: typeof raw.wide === 'boolean' ? raw.wide : DEFAULT_STATE.wide,
    strategy,
    noInventory: typeof raw.noInventory === 'boolean' ? raw.noInventory : DEFAULT_STATE.noInventory,
  };
}

let state = sanitizeState(readStorageJson(STORAGE_KEY));

let students = new Map();
let studentsNewestFirst = [];
let gifts = [];
let orderedGifts = [];
let levels = [];
let avatarSheet = null;
let avatarTileSize = 64;
let exportPlan = null;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

function save() {
  exportPlan = null;
  $('export').disabled = true;
  $('exportStatus').textContent = '';
  writeStorageJson(STORAGE_KEY, state);
  $('result').textContent = '点击生成分配方案，查看当前设置的结果。';
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, Math.floor(Number(value) || 0)));
}

function numberField(value, min, max, onChange) {
  const field = document.createElement('input');
  field.type = 'number';
  field.min = min;
  field.max = max;
  field.value = value;
  field.onchange = () => {
    field.value = clampNumber(field.value, min, max);
    onChange(Number(field.value));
    save();
  };
  return field;
}

function actionButton(text, action, label = text) {
  const button = element('button', text);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.onclick = action;
  return button;
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[\s()]/g, '');
}

function isPurple(gift) {
  return gift.rarity === 'SSR' && gift.id !== UNIVERSAL_GIFT;
}

function giftIcon(gift, forExport = false) {
  if (!gift.icon) return null;
  const image = document.createElement('img');
  image.className = 'gift-icon';
  image.alt = '';
  if (!forExport) {
    image.loading = 'lazy';
    image.decoding = 'async';
  }
  const encoded = `${encodeURIComponent(gift.icon)}.webp`;
  let triedRemote = false;
  image.onerror = () => {
    if (triedRemote) {
      image.remove();
      return;
    }
    triedRemote = true;
    if (forExport) image.crossOrigin = 'anonymous';
    image.src = `${GIFT_ICON_URL}${encoded}`;
  };
  image.src = new URL(encoded, LOCAL_GIFT_ICON_BASE).href;
  return image;
}

function avatar(student, size = 36) {
  const node = document.createElement('span');
  node.className = 'avatar';
  node.setAttribute('aria-hidden', 'true');
  if (size !== 36) {
    node.style.width = `${size}px`;
    node.style.height = `${size}px`;
  }
  if (!avatarSheet?.applySprite(node, student.id, size, { autoHeight: true })) {
    node.textContent = student.name[0] || '?';
  }
  return node;
}

function beijingTime(iso) {
  return formatBeijingTime(iso, { separator: '/', fallback: '—' });
}

/** 默认走 SWR 持久缓存秒开，后台静默校验同步更新。 */
function readData(name, { bust = false, onUpdate } = {}) {
  return readJson(DATA, name, { bust, swr: !bust, onUpdate });
}

function applyStatus(status) {
  if (!status || typeof status !== 'object') return;
  $('synced').textContent = status.last_success ? `同步于 ${beijingTime(status.last_success)}` : '尚未同步';
  $('datum-sub').textContent = status.ok
    ? `${status.counts.students} 名学生 · ${status.counts.items} 种礼物`
    : `上次同步失败：${status.error || '未知原因'}`;
}

async function loadStatus() {
  try {
    const status = await readData('gift-status.json', { onUpdate: applyStatus });
    applyStatus(status);
  } catch {
    $('synced').textContent = '状态未知';
    $('datum-sub').textContent = '未能读取同步状态';
  }
}

function syncSettings() {
  $('strategy').value = state.strategy;
  $('noInventory').checked = state.noInventory;
  $('noInventoryHint').hidden = !state.noInventory;
  for (const id of ['ocrPanel', 'giftLabel', 'gift', 'inventory']) $(id).hidden = state.noInventory;
  const rule = !state.wide
    ? '仅使用高喜好礼物时，两种提升方式结果相同。'
    : state.strategy === 'global'
      ? '所有学生先按顺序分配高喜好礼物（金礼 60、紫礼 240），再按顺序分配较低档礼物。'
      : '每名学生先按顺序分配所有允许档位，再轮到下一名。';
  $('strategyHint').textContent = `${rule} 关闭 50 级封顶后按 100 级计算。`;
}

function renderMatches() {
  const panel = $('matches');
  const box = document.querySelector('.student-search');
  panel.hidden = !box.contains(document.activeElement);
  if (panel.hidden) return;
  const query = normalize($('student').value);
  const selectedIds = new Set(state.targets.map((target) => target.id));
  const atLimit = state.targets.length >= MAX_TARGETS;
  const maxShown = query ? Infinity : MAX_IDLE_MATCHES;
  const fragment = document.createDocumentFragment();
  let matched = 0;
  let truncated = false;
  for (const { student, searchText } of studentsNewestFirst) {
    if (selectedIds.has(student.id) || (query && !searchText.includes(query))) continue;
    if (matched >= maxShown) {
      truncated = true;
      break;
    }
    matched += 1;
    const button = actionButton(student.name, () => {
      state.targets.push({ id: student.id, level: 1, progress: 0 });
      $('student').value = '';
      $('student').focus();
      save();
      renderTargets();
      panel.hidden = true;
    });
    button.prepend(avatar(student, 36));
    button.disabled = atLimit;
    fragment.append(button);
  }
  if (!matched) {
    panel.textContent = '没有匹配的学生。';
    return;
  }
  if (truncated) {
    const hint = element('div', `仅显示前 ${MAX_IDLE_MATCHES} 名，输入姓名继续筛选`);
    hint.className = 'matches-more';
    fragment.append(hint);
  }
  panel.replaceChildren(fragment);
}

function renderTargets() {
  $('count').textContent = `${state.targets.length} / ${MAX_TARGETS}`;
  $('targets').replaceChildren(...state.targets.map((target, index) => {
    const student = students.get(target.id);
    const row = element('li');
    row.className = 'target';

    const actions = element('div');
    actions.className = 'actions';
    const move = (direction) => {
      const other = index + direction;
      [state.targets[index], state.targets[other]] = [state.targets[other], state.targets[index]];
      save();
      renderTargets();
    };
    const up = actionButton('↑', () => move(-1), `上移 ${student.name}`);
    up.disabled = index === 0;
    const down = actionButton('↓', () => move(1), `下移 ${student.name}`);
    down.disabled = index === state.targets.length - 1;
    actions.append(up, down, actionButton('×', () => {
      state.targets.splice(index, 1);
      save();
      renderTargets();
    }, `移除 ${student.name}`));

    const maxProgress = (level) => (level === 100 ? 0 : levels[level + 1] - levels[level] - 1);
    const progressField = numberField(target.progress, 0, maxProgress(target.level), (value) => {
      target.progress = value;
    });
    const rank = element('label', '等级 ');
    rank.append(numberField(target.level, 1, 100, (value) => {
      target.level = value;
      target.progress = Math.min(target.progress, maxProgress(value));
      progressField.max = maxProgress(value);
      progressField.value = target.progress;
    }));
    const progress = element('label', '本级经验 ');
    progress.append(progressField);

    const identity = element('div');
    identity.className = 'target-identity';
    identity.append(avatar(student, 27), element('strong', student.name));
    const fields = element('div');
    fields.className = 'target-fields';
    fields.append(rank, progress);

    row.append(identity, fields, actions);
    return row;
  }));
  renderMatches();
}

function renderInventoryList() {
  const query = normalize($('gift').value);
  const fragment = document.createDocumentFragment();
  for (const { gift, searchName, purple } of orderedGifts) {
    if (query && !searchName.includes(query)) continue;
    const label = element('label');
    label.className = purple ? 'gift-purple' : 'gift-gold';
    const name = element('span', gift.name);
    name.className = 'gift-name';
    const icon = giftIcon(gift);
    if (icon) name.prepend(icon);
    label.append(name, numberField(state.inventory[gift.id] || 0, 0, 999999, (value) => {
      state.inventory[gift.id] = value;
    }));
    fragment.append(label);
  }
  $('inventory').replaceChildren(fragment);
}

function levelText(row) {
  return `Lv. ${row.level}${row.final == null ? '' : ` → Lv. ${row.final}`}`;
}

function progressText(row) {
  if (row.xp == null) return row.used.length ? `推荐 ${row.used.length} 种礼物` : '没有推荐礼物';
  return `获得 ${row.xp} 好感 · 本级经验 ${row.progress}${row.waste ? ` · 封顶溢出 ${row.waste}` : ''}`;
}

function giftMeta({ n, exp }) {
  if (exp == null) return n == null ? '' : `×${n}`;
  return `${n == null ? '' : `×${n} · `}+${exp}`;
}

function giftList(items, emptyText) {
  if (!items.length) return element('p', emptyText);
  const list = element('ul');
  list.className = 'result-gifts';
  for (const item of items) {
    const card = element('li');
    card.className = isPurple(item.gift) ? 'gift-purple' : 'gift-gold';
    const icon = giftIcon(item.gift);
    if (icon) card.append(icon);
    const detail = element('div');
    detail.className = 'result-gift-detail';
    const name = item.gift.name.replace(/\s+/g, ' ');
    detail.append(element('b', name));
    const meta = giftMeta(item);
    if (meta) detail.append(element('span', meta));
    card.title = `${name}${item.exp == null ? '' : ` · 单件 ${item.exp} 好感`}${item.n == null ? '' : ` · ${item.n} 件`}`;
    card.append(detail);
    list.append(card);
  }
  return list;
}

function calculate() {
  if (!state.targets.length) {
    $('result').textContent = '请先添加至少一名学生。';
    return;
  }
  const targets = state.targets.map((target) => ({ ...target, student: students.get(target.id) }));
  const { noInventory, wide, strategy } = state;
  const cap = state.cap ? 50 : 100;
  const { rows, remaining, unassigned } = noInventory
    ? planWithoutInventory(targets, gifts, cap, wide, strategy)
    : plan(targets, gifts, state.inventory, levels, cap, wide, strategy);

  const total = rows.reduce((sum, row) => sum + row.used.reduce((inner, gift) => inner + (gift.n ?? 1), 0), 0);
  const unused = noInventory
    ? unassigned.map((gift) => ({ gift }))
    : gifts.filter((gift) => remaining[gift.id] > 0).map((gift) => ({ gift, n: remaining[gift.id] }));
  const unusedTitle = noInventory ? '未分配礼物' : '未使用礼物';
  const emptyUnused = noInventory ? '所有礼物都已分配推荐对象。' : '没有剩余礼物。';
  const summary = noInventory
    ? `推荐 ${total} 种礼物 · ${unused.length} 种未分配`
    : `使用 ${total} 件 · 剩余 ${unused.reduce((sum, item) => sum + item.n, 0)} 件`;

  exportPlan = { rows, summary, cap, wide, strategy, noInventory, unused, unusedTitle, emptyUnused };
  $('export').disabled = false;
  $('exportStatus').textContent = '';

  const intro = [element('p', summary)];
  if (noInventory) intro.push(element('p', '已列出每种礼物的首选学生。送礼时请留意好感上限。'));
  $('result').replaceChildren(...intro, ...rows.map((row, index) => {
    const block = element('div');
    block.className = 'resultrow';
    const title = element('strong', `${index + 1}. ${row.student.name}`);
    title.prepend(avatar(row.student, 36));
    title.append(element('span', levelText(row)));
    block.append(title, element('p', progressText(row)), giftList(row.used, '本次无需分配或没有符合设置的礼物。'));
    return block;
  }));
  const leftovers = element('div');
  leftovers.className = 'resultrow unused-gifts';
  leftovers.append(element('h3', unusedTitle), giftList(unused, emptyUnused));
  $('result').append(leftovers);
  if (matchMedia('(max-width: 750px)').matches) $('results').scrollIntoView();
}

async function exportPng() {
  const current = exportPlan;
  if (!current) return;
  $('export').disabled = true;
  $('exportStatus').textContent = '正在生成图片…';
  try {
    const exported = await exportPlanPng({
      plan: current,
      isCurrent: () => exportPlan === current,
      giftIcon,
      avatarSheet,
      avatarTileSize,
      isPurple,
      giftMeta,
      levelText,
      progressText,
    });
    if (exported) $('exportStatus').textContent = '已生成 PNG 下载。';
  } catch {
    if (exportPlan === current) $('exportStatus').textContent = '无法导出图片。';
  } finally {
    if (exportPlan === current) $('export').disabled = false;
  }
}

async function scanScreenshot() {
  const file = $('file');
  const screenshot = file.files[0];
  if (!screenshot) return;
  const scan = $('scan');
  scan.disabled = true;
  file.disabled = true;
  $('ocrStatus').textContent = '正在查找截图中的礼物格…';
  try {
    const result = await scanInventoryScreenshot({
      screenshot,
      vendorBase: VENDOR,
      readTemplates: () => readData('gift-templates.json'),
      onProgress: (done, total) => {
        $('ocrStatus').textContent = `正在读取数量（${done} / ${total}）…`;
      },
    });
    if (result.status === 'no-cells') {
      $('ocrStatus').textContent = '没有找到匹配的完整礼物格。请使用完整截图，或保留右侧五列礼物。';
      return;
    }
    if (result.status === 'no-counts') {
      $('ocrStatus').textContent = '找到了礼物格，但没有读到可用的数量。请换一张清晰截图。';
      return;
    }
    if (state.noInventory) return;
    for (const [id, count] of result.pending) state.inventory[id] = count;
    save();
    renderInventoryList();
    $('ocrStatus').textContent = `已更新 ${result.pending.size} 种礼物。${result.cellCount > result.pending.size ? ` 有 ${result.cellCount - result.pending.size} 格未写入。` : ''}`;
  } catch {
    $('ocrStatus').textContent = '整图识别失败。请确认截图可正常读取，再重试。';
  } finally {
    scan.disabled = false;
    file.disabled = false;
  }
}

async function init() {
  const [rosterData, itemData, levelData, avatarData] = await Promise.all([
    readData('gift-students.json'),
    readData('gift-items.json'),
    readData('bond-levels.json'),
    readData('usage-avatars.json', {
      onUpdate: (fresh) => {
        avatarSheet = createAvatarSheet(fresh, { baseUrl: import.meta.url });
        avatarTileSize = Number(fresh?.size) || 64;
        renderTargets();
      },
    }).catch(() => null),
    loadStatus(),
  ]);
  avatarSheet = createAvatarSheet(avatarData, { baseUrl: import.meta.url });
  avatarTileSize = Number(avatarData?.size) || 64;
  students = new Map(rosterData.students.map((student) => [student.id, student]));
  studentsNewestFirst = [...rosterData.students].reverse().map((student) => ({
    student,
    searchText: normalize(`${student.name} ${student.search}`),
  }));
  gifts = itemData.items;
  orderedGifts = [...gifts]
    .sort((a, b) => Number(isPurple(a)) - Number(isPurple(b)))
    .map((gift) => ({
      gift,
      purple: isPurple(gift),
      searchName: normalize(gift.name),
    }));
  levels = levelData.levels;

  const known = new Set(gifts.map((gift) => gift.id));
  for (const id of Object.keys(state.inventory)) if (!known.has(Number(id))) delete state.inventory[id];
  state.targets = state.targets.filter((target) => students.has(target.id));

  $('status').textContent = `${rosterData.students.length} 名学生 · ${gifts.length} 种礼物 · 数据更新于 ${beijingTime(rosterData.generated)}`;
  $('cap').checked = state.cap;
  $('mode').value = state.wide ? 'wide' : 'strict';
  $('cap').onchange = () => {
    state.cap = $('cap').checked;
    save();
  };
  $('mode').onchange = () => {
    state.wide = $('mode').value === 'wide';
    syncSettings();
    save();
  };
  $('strategy').onchange = () => {
    state.strategy = $('strategy').value;
    syncSettings();
    save();
  };
  $('noInventory').onchange = () => {
    state.noInventory = $('noInventory').checked;
    syncSettings();
    save();
  };
  syncSettings();

  $('student').oninput = renderMatches;
  $('student').onfocus = renderMatches;
  $('student').onclick = renderMatches;
  $('gift').oninput = renderInventoryList;
  const searchBox = document.querySelector('.student-search');
  document.addEventListener('pointerdown', (event) => {
    if (!searchBox.contains(event.target)) $('matches').hidden = true;
  }, true);
  searchBox.onfocusout = (event) => {
    if (!searchBox.contains(event.relatedTarget)) $('matches').hidden = true;
  };
  searchBox.onkeydown = (event) => {
    const panel = $('matches');
    if (event.key === 'Escape') {
      event.preventDefault();
      $('student').focus();
      panel.hidden = true;
      return;
    }
    if (panel.hidden) return;
    const options = [...panel.querySelectorAll('button:not(:disabled)')];
    const index = options.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = index < 0 ? 0 : Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      options[next]?.focus();
    }
    if (event.key === 'Enter' && event.target === $('student')) {
      event.preventDefault();
      options[0]?.click();
    }
  };

  renderTargets();
  renderInventoryList();

  $('calculate').onclick = calculate;
  $('export').onclick = exportPng;
  $('file').onchange = () => {
    $('scan').disabled = !$('file').files[0];
    $('ocrStatus').textContent = $('scan').disabled ? '' : '已选中截图，点击「识别」开始。';
  };
  $('scan').onclick = scanScreenshot;
}

init().catch(() => {
  $('status').textContent = '无法读取礼物数据。请通过部署地址或本地 HTTP 服务打开，再刷新页面。';
});
