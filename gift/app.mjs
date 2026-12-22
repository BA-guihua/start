import { plan, planWithoutInventory } from './planner.mjs';
import { findGiftRows, readGiftQuantity } from './scan.mjs';
import { readJson } from '../assets/data.mjs';

const $ = (id) => document.getElementById(id);
const DATA = new URL('../data/', import.meta.url);
const VENDOR = new URL('vendor/tesseract/', import.meta.url);
const STORAGE_KEY = 'ba-bond-planner-v1';
const MAX_TARGETS = 20;
const AVATAR_URL = 'https://schaledb.com/images/student/icon/';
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

let state = { ...DEFAULT_STATE, targets: [], inventory: {} };
try {
  state = sanitizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));
} catch {
  /* 本地存储不可用时按默认值运行 */
}

let students = new Map();
let gifts = [];
let levels = [];
let exportPlan = null;
let renderInventory = () => {};
let worker = null;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

function save() {
  exportPlan = null;
  $('export').disabled = true;
  $('exportStatus').textContent = '';
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 隐私模式下写入失败不影响本次计算 */
  }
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
  return gift.rarity === 'SSR' && gift.id !== 5999;
}

function giftIcon(gift, forExport = false) {
  if (!gift.icon) return null;
  const image = document.createElement('img');
  image.className = 'gift-icon';
  image.alt = '';
  if (forExport) image.crossOrigin = 'anonymous';
  else image.loading = 'lazy';
  image.src = `${GIFT_ICON_URL}${encodeURIComponent(gift.icon)}.webp`;
  image.onerror = () => image.remove();
  return image;
}

function avatar(student, forExport = false) {
  const image = document.createElement('img');
  image.className = 'avatar';
  image.alt = '';
  if (forExport) {
    image.crossOrigin = 'anonymous';
  } else {
    image.loading = 'lazy';
    image.onerror = () => {
      const fallback = element('span', student.name[0]);
      fallback.className = 'avatar';
      fallback.setAttribute('aria-hidden', 'true');
      image.replaceWith(fallback);
    };
  }
  image.src = `${AVATAR_URL}${student.id}.webp`;
  return image;
}

function beijingTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** 好感数据只随同步变化，读取时固定穿透缓存，避免拿到上次的礼物库存口径。 */
function readData(name) {
  return readJson(DATA, name, { bust: true });
}

async function loadStatus() {
  try {
    const status = await readData('gift-status.json');
    $('synced').textContent = status.last_success ? `同步于 ${beijingTime(status.last_success)}` : '尚未同步';
    $('datum-sub').textContent = status.ok
      ? `${status.counts.students} 名学生 · ${status.counts.items} 种礼物`
      : `上次同步失败：${status.error || '未知原因'}`;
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
  const available = [...students.values()]
    .reverse()
    .filter((student) => normalize(`${student.name} ${student.search}`).includes(query)
      && !state.targets.some((target) => target.id === student.id));
  panel.replaceChildren(...available.map((student) => {
    const button = actionButton(student.name, () => {
      state.targets.push({ id: student.id, level: 1, progress: 0 });
      $('student').value = '';
      $('student').focus();
      save();
      renderTargets();
      panel.hidden = true;
    });
    button.prepend(avatar(student));
    button.disabled = state.targets.length >= MAX_TARGETS;
    return button;
  }));
  if (!available.length) panel.textContent = '没有匹配的学生。';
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
    identity.append(avatar(student), element('strong', student.name));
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
  const ordered = [...gifts].sort((a, b) => Number(isPurple(a)) - Number(isPurple(b)));
  $('inventory').replaceChildren(...ordered
    .filter((gift) => normalize(gift.name).includes(query))
    .map((gift) => {
      const label = element('label');
      label.className = isPurple(gift) ? 'gift-purple' : 'gift-gold';
      const name = element('span', gift.name);
      name.className = 'gift-name';
      const icon = giftIcon(gift);
      if (icon) name.prepend(icon);
      label.append(name, numberField(state.inventory[gift.id] || 0, 0, 999999, (value) => {
        state.inventory[gift.id] = value;
      }));
      return label;
    }));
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
    title.prepend(avatar(row.student));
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
  const { rows, summary, cap, wide, strategy, noInventory, unused, unusedTitle, emptyUnused } = current;
  const blocks = rows.map((row, index) => ({
    student: row.student,
    title: `${index + 1}. ${row.student.name}   ${levelText(row)}`,
    description: progressText(row),
    items: row.used,
    empty: '本次未分配礼物',
  }));
  blocks.push({ title: unusedTitle, items: unused, empty: emptyUnused });

  $('export').disabled = true;
  $('exportStatus').textContent = '正在生成图片…';
  try {
    const usedGifts = new Map(blocks.flatMap((block) => block.items.map(({ gift }) => [gift.id, gift])));
    const icons = new Map();
    const portraits = new Map();
    const load = async (image, destination, id) => {
      if (!image) return;
      try {
        await image.decode();
        destination.set(id, image);
      } catch {
        /* 图标跨域不可读时退回文字 */
      }
    };
    const pending = [
      ...[...usedGifts.values()].map((gift) => load(giftIcon(gift, true), icons, gift.id)),
      ...rows.map(({ student }) => load(avatar(student, true), portraits, student.id)),
    ];
    let timer;
    await Promise.race([
      Promise.all(pending),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 3500);
      }),
    ]);
    clearTimeout(timer);
    if (exportPlan !== current) return;

    const canvas = document.createElement('canvas');
    const width = 960;
    const pad = 44;
    const columns = 3;
    const gap = 8;
    const cardHeight = 42;
    const inset = 18;
    const cardWidth = (width - 2 * (pad + inset) - (columns - 1) * gap) / columns;
    const heights = blocks.map((block) => (block.items.length
      ? 96 + Math.ceil(block.items.length / columns) * (cardHeight + gap)
      : 114));
    canvas.width = width;
    canvas.height = 180 + heights.reduce((sum, height) => sum + height + 12, 0);
    const ctx = canvas.getContext('2d');
    const write = (text, x, y, size, color, bold = false, maxWidth = width - x - pad) => {
      ctx.font = `${bold ? '700 ' : '400 '}${size}px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif`;
      ctx.fillStyle = color;
      ctx.fillText(text, x, y, maxWidth);
    };
    const box = (x, y, w, h, radius, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, radius);
      ctx.fill();
    };

    ctx.fillStyle = '#eaf2fc';
    ctx.fillRect(0, 0, width, canvas.height);
    write('蔚蓝档案 · 礼物分配方案', pad, 61, 38, '#182f4f', true);
    write(summary, pad, 97, 22, '#306fae');
    write(
      `${cap} 级封顶 · ${wide ? (strategy === 'global' ? '全局提升' : '优先提升') : '金礼 60，紫礼 240'}${noInventory ? ' · 按礼物种类推荐' : ''}`,
      pad, 128, 20, '#526d89',
    );
    let y = 151;
    blocks.forEach((block, index) => {
      box(pad, y, width - pad * 2, heights[index], 13, '#fff');
      const x = pad + inset;
      if (block.student) {
        const portrait = portraits.get(block.student.id);
        if (portrait) {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(x, y + 10, 32, 32, 7);
          ctx.clip();
          ctx.drawImage(portrait, x, y + 10, 32, 32);
          ctx.restore();
        } else {
          box(x, y + 10, 32, 32, 7, '#e2edf8');
          write(block.student.name[0], x + 7, y + 33, 18, '#526d89', true);
        }
      }
      write(block.title, x + (block.student ? 42 : 0), y + 33, 24, '#182f4f', true);
      if (block.description) write(block.description, pad + inset, y + 61, 18, '#526d89');
      if (!block.items.length) write(block.empty, pad + inset, y + (block.description ? 91 : 66), 16, '#526d89');
      block.items.forEach(({ gift, n, exp }, position) => {
        const itemX = pad + inset + (position % columns) * (cardWidth + gap);
        const top = y + 77 + Math.floor(position / columns) * (cardHeight + gap);
        box(itemX, top, cardWidth, cardHeight, 7, isPurple(gift) ? '#f0e9fa' : '#fff0dc');
        const icon = icons.get(gift.id);
        if (icon) ctx.drawImage(icon, itemX + 7, top + 6, 30, 30);
        const offset = icon ? 43 : 10;
        const meta = giftMeta({ n, exp });
        ctx.font = '700 16px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
        const metaWidth = meta ? ctx.measureText(meta).width : 0;
        write(gift.name.replace(/\s+/g, ' '), itemX + offset, top + 27, 16, '#182f4f', true,
          cardWidth - offset - 9 - (meta ? metaWidth + 7 : 0));
        if (meta) write(meta, itemX + cardWidth - 9 - metaWidth, top + 27, 16, '#526d89', true, metaWidth + 1);
      });
      y += heights[index] + 12;
    });

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (exportPlan !== current) return;
    if (!blob) throw Error('PNG unavailable');
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = '礼物分配方案.png';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    $('exportStatus').textContent = '已生成 PNG 下载。';
  } catch {
    if (exportPlan === current) $('exportStatus').textContent = '无法导出图片。';
  } finally {
    if (exportPlan === current) $('export').disabled = false;
  }
}

async function getWorker() {
  if (worker) return worker;
  if (!globalThis.Tesseract) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('tesseract.min.js', VENDOR).href;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
  worker = await globalThis.Tesseract.createWorker('eng', 1, {
    workerPath: new URL('worker.min.js', VENDOR).href,
    corePath: new URL('core', VENDOR).href,
    langPath: new URL('lang', VENDOR).href,
    gzip: true,
  });
  await worker.setParameters({ tessedit_char_whitelist: 'xX0123456789', tessedit_pageseg_mode: '7' });
  return worker;
}

async function scanScreenshot() {
  const file = $('file');
  const screenshot = file.files[0];
  if (!screenshot) return;
  const scan = $('scan');
  scan.disabled = true;
  file.disabled = true;
  $('ocrStatus').textContent = '正在查找截图中的礼物格…';
  let source;
  try {
    source = await createImageBitmap(screenshot);
    const frame = document.createElement('canvas');
    frame.width = source.width;
    frame.height = source.height;
    const frameCtx = frame.getContext('2d', { willReadFrequently: true });
    frameCtx.drawImage(source, 0, 0);

    const response = await fetch(new URL('gift-templates.json', DATA), { cache: 'no-store' });
    if (!response.ok) throw Error('模板读取失败');
    const templates = Object.entries(await response.json())
      .map(([id, value]) => [id, Uint8Array.from(atob(value), (char) => char.charCodeAt(0))]);

    const pixels = frameCtx.getImageData(0, 0, frame.width, frame.height);
    const rows = findGiftRows(pixels.data, pixels.width, pixels.height, templates);
    const cells = rows.flatMap((row) => row.cells.map((cell) => ({ ...cell, y: row.y })));
    if (!cells.length) {
      $('ocrStatus').textContent = '没有找到匹配的完整礼物格。请使用完整截图，或保留右侧五列礼物。';
      return;
    }

    const engine = await getWorker();
    const pending = new Map();
    const conflicts = new Set();
    const crop = document.createElement('canvas');
    const cropCtx = crop.getContext('2d');
    for (const [index, cell] of cells.entries()) {
      $('ocrStatus').textContent = `正在读取数量（${index + 1} / ${cells.length}）…`;
      const count = await readGiftQuantity(pixels, cell, async (data, width, height) => {
        crop.width = width;
        crop.height = height;
        cropCtx.putImageData(new ImageData(data, width, height), 0, 0);
        return (await engine.recognize(crop)).data;
      });
      if (count === null) continue;
      if (pending.has(cell.id) && pending.get(cell.id) !== count) conflicts.add(cell.id);
      pending.set(cell.id, count);
    }
    for (const id of conflicts) pending.delete(id);
    if (!pending.size) {
      $('ocrStatus').textContent = '找到了礼物格，但没有读到可用的数量。请换一张清晰截图。';
      return;
    }
    if (state.noInventory) return;
    for (const [id, count] of pending) state.inventory[id] = count;
    save();
    renderInventory();
    $('ocrStatus').textContent = `已更新 ${pending.size} 种礼物。${cells.length > pending.size ? ` 有 ${cells.length - pending.size} 格未写入。` : ''}`;
  } catch {
    $('ocrStatus').textContent = '整图识别失败。请确认截图可正常读取，再重试。';
  } finally {
    source?.close();
    scan.disabled = false;
    file.disabled = false;
  }
}

async function init() {
  const [rosterData, itemData, levelData] = await Promise.all([
    readData('gift-students.json'),
    readData('gift-items.json'),
    readData('bond-levels.json'),
  ]);
  loadStatus();
  students = new Map(rosterData.students.map((student) => [student.id, student]));
  gifts = itemData.items;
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

  renderInventory = renderInventoryList;
  renderTargets();
  renderInventory();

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
