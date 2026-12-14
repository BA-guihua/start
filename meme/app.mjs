// 表情包生成页面控制器
//
// 结构按可扩展子项目清单组织：
// - 顶部标题区
// - 子项目列表（目前内置子项目 1：学生好感礼物图；后续新增子项目只需追加模块）
// - 所有子项目下方统一的结果展示区（支持一键复制图片与导出 PNG）

import { readJson } from '../assets/data.mjs';
import { filterStudents, outputFilename } from './core.mjs';
import { renderGiftCard } from './renderer.mjs';

const DATA_BASE = new URL('../data/', import.meta.url);
const ASSETS_BASE = new URL('assets/', import.meta.url);

const elements = {
  comboTrigger: document.getElementById('studentTrigger'),
  comboAvatar: document.getElementById('selectedAvatar'),
  comboName: document.getElementById('selectedName'),
  comboTag: document.getElementById('selectedTag'),
  comboMenu: document.getElementById('studentMenu'),
  comboSearch: document.getElementById('studentSearch'),
  comboList: document.getElementById('studentList'),
  baseUpload: document.getElementById('customBaseInput'),
  baseClear: document.getElementById('clearBaseBtn'),
  baseHint: document.getElementById('baseHint'),
  generateBtn: document.getElementById('generateBtn'),
  previewThumb: document.getElementById('previewThumb'),
  status: document.getElementById('status'),
  outputSection: document.getElementById('outputSection'),
  outputTitle: document.getElementById('outputTitle'),
  outputMeta: document.getElementById('outputMeta'),
  outputImg: document.getElementById('outputImg'),
  copyBtn: document.getElementById('copyBtn'),
  downloadBtn: document.getElementById('downloadBtn'),
  copyFeedback: document.getElementById('copyFeedback'),
};

const state = {
  students: [],
  items: [],
  avatarsMeta: null,
  builtInBases: {},
  selectedStudent: null,
  filtered: [],
  activeIndex: 0,
  menuOpen: false,
  customBaseUrl: null,
  customBaseName: '',
  lastBlob: null,
  lastObjectUrl: null,
  lastFilename: '',
  generating: false,
};

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.dataset.state = isError ? 'error' : '';
}

function applyAvatarStyle(el, studentId, sizePx) {
  const meta = state.avatarsMeta;
  const idx = meta?.idx?.[String(studentId)];
  if (idx == null) {
    el.style.backgroundImage = 'none';
    el.classList.add('is-empty');
    return;
  }
  const cols = meta.cols;
  const rows = Math.ceil(Object.keys(meta.idx).length / cols);
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  el.classList.remove('is-empty');
  el.style.backgroundImage = `url("${new URL('usage-avatars.webp', DATA_BASE).href}")`;
  el.style.backgroundSize = `${cols * sizePx}px ${rows * sizePx}px`;
  el.style.backgroundPosition = `${-col * sizePx}px ${-row * sizePx}px`;
}

function updateSelectedDisplay() {
  const student = state.selectedStudent;
  if (!student) {
    elements.comboName.textContent = '请选择学生';
    elements.comboTag.hidden = true;
    elements.comboAvatar.style.backgroundImage = 'none';
    return;
  }

  elements.comboName.textContent = student.name;
  applyAvatarStyle(elements.comboAvatar, student.id, 30);

  const hasBuiltIn = Boolean(state.builtInBases[String(student.id)]);
  if (state.customBaseUrl) {
    elements.comboTag.textContent = '自定义底图';
    elements.comboTag.dataset.kind = 'custom';
    elements.comboTag.hidden = false;
  } else if (hasBuiltIn) {
    elements.comboTag.textContent = 'Q版底图';
    elements.comboTag.dataset.kind = 'builtin';
    elements.comboTag.hidden = false;
  } else {
    elements.comboTag.textContent = '通用气泡';
    elements.comboTag.dataset.kind = 'fallback';
    elements.comboTag.hidden = false;
  }

  updateBaseHint();
}

function updateBaseHint() {
  const student = state.selectedStudent;
  if (state.customBaseUrl) {
    elements.baseHint.textContent = `已加载自定义底图：${state.customBaseName}`;
    elements.baseClear.hidden = false;
    return;
  }
  elements.baseClear.hidden = true;
  if (!student) {
    elements.baseHint.textContent = '可选上传自定义空白气泡底图（PNG/JPG/WebP）';
    return;
  }
  if (state.builtInBases[String(student.id)]) {
    elements.baseHint.textContent = '已内置该学生的 Q 版空白气泡底图，也可上传自定义底图覆盖';
  } else {
    elements.baseHint.textContent = '将自动使用通用手绘气泡模板，也可上传自定义 Q 版底图';
  }
}

function renderDropdownList() {
  const query = elements.comboSearch.value;
  state.filtered = filterStudents(state.students, query, state.builtInBases);
  state.activeIndex = Math.max(0, Math.min(state.activeIndex, state.filtered.length - 1));

  const frag = document.createDocumentFragment();
  if (!state.filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'combo-empty';
    empty.textContent = '没有匹配的学生，试试中文名、别名或 ID';
    frag.append(empty);
    elements.comboList.replaceChildren(frag);
    return;
  }

  for (let i = 0; i < state.filtered.length; i += 1) {
    const student = state.filtered[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'combo-option';
    btn.setAttribute('role', 'option');
    const selected = state.selectedStudent?.id === student.id;
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    if (i === state.activeIndex) btn.classList.add('is-active');

    const av = document.createElement('span');
    av.className = 'option-avatar';
    av.setAttribute('aria-hidden', 'true');
    applyAvatarStyle(av, student.id, 28);

    const name = document.createElement('span');
    name.className = 'option-name';
    name.textContent = student.name;

    const idSpan = document.createElement('span');
    idSpan.className = 'option-id';
    idSpan.textContent = `#${student.id}`;

    btn.append(av, name);
    if (state.builtInBases[String(student.id)]) {
      const badge = document.createElement('span');
      badge.className = 'option-badge';
      badge.textContent = 'Q版底图';
      btn.append(badge);
    }
    btn.append(idSpan);

    btn.addEventListener('click', () => {
      selectStudent(student);
      closeMenu();
    });
    btn.addEventListener('mouseenter', () => {
      state.activeIndex = i;
      syncActiveOption();
    });
    frag.append(btn);
  }

  elements.comboList.replaceChildren(frag);
}

function syncActiveOption() {
  const options = elements.comboList.querySelectorAll('.combo-option');
  options.forEach((el, idx) => {
    el.classList.toggle('is-active', idx === state.activeIndex);
    if (idx === state.activeIndex) {
      el.scrollIntoView({ block: 'nearest' });
    }
  });
}

function openMenu() {
  if (state.menuOpen) return;
  state.menuOpen = true;
  elements.comboMenu.hidden = false;
  elements.comboTrigger.setAttribute('aria-expanded', 'true');
  state.activeIndex = 0;
  renderDropdownList();
  elements.comboSearch.focus();
  elements.comboSearch.select();
}

function closeMenu() {
  if (!state.menuOpen) return;
  state.menuOpen = false;
  elements.comboMenu.hidden = true;
  elements.comboTrigger.setAttribute('aria-expanded', 'false');
}

function selectStudent(student) {
  state.selectedStudent = student;
  updateSelectedDisplay();
}

function clearCustomBase() {
  if (state.customBaseUrl) {
    URL.revokeObjectURL(state.customBaseUrl);
    state.customBaseUrl = null;
    state.customBaseName = '';
  }
  elements.baseUpload.value = '';
  updateSelectedDisplay();
}

async function handleGenerate() {
  if (state.generating || !state.selectedStudent) return;
  state.generating = true;
  elements.generateBtn.disabled = true;
  elements.generateBtn.textContent = '生成中…';
  elements.copyFeedback.textContent = '';
  setStatus(`正在为「${state.selectedStudent.name}」合成好感礼物图…`);

  try {
    const { blob, layers, mode } = await renderGiftCard({
      student: state.selectedStudent,
      items: state.items,
      builtInBases: state.builtInBases,
      customBaseUrl: state.customBaseUrl,
      avatarsMeta: state.avatarsMeta,
    });

    if (state.lastObjectUrl) URL.revokeObjectURL(state.lastObjectUrl);
    state.lastBlob = blob;
    state.lastObjectUrl = URL.createObjectURL(blob);
    state.lastFilename = outputFilename(state.selectedStudent, '礼物图');

    elements.outputImg.src = state.lastObjectUrl;
    elements.outputImg.alt = `${state.selectedStudent.name} 好感礼物图`;
    elements.outputTitle.textContent = `${state.selectedStudent.name} · 好感礼物图`;

    const modeLabel = mode === 'custom'
      ? '自定义底图'
      : (mode === 'builtin' ? '内置 Q 版底图' : '通用手绘气泡模板');
    elements.outputMeta.textContent = `😍 ${layers[0].length} 件 · 😆 ${layers[1].length} 件 · 🙂 ${layers[2].length} 件 ｜ ${modeLabel}`;

    elements.outputSection.hidden = false;
    setStatus(`已生成「${state.selectedStudent.name}」的好感礼物图，可直接复制或导出 PNG。`);
    elements.outputSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error) {
    setStatus(error?.message || '生成失败，请检查底图是否为纯白气泡或重试。', true);
  } finally {
    state.generating = false;
    elements.generateBtn.disabled = false;
    elements.generateBtn.textContent = '生成图片';
  }
}

async function handleCopy() {
  if (!state.lastBlob) return;
  elements.copyFeedback.textContent = '';
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error('当前浏览器不支持直接复制图片，请点击「导出 PNG」或右键图片复制。');
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': state.lastBlob })]);
    elements.copyFeedback.textContent = '已复制到剪贴板！';
    elements.copyFeedback.dataset.state = 'ok';
  } catch (error) {
    elements.copyFeedback.textContent = error?.message || '复制失败，请使用「导出 PNG」或右键复制图片。';
    elements.copyFeedback.dataset.state = 'error';
  }
}

function handleDownload() {
  if (!state.lastObjectUrl) return;
  const link = document.createElement('a');
  link.href = state.lastObjectUrl;
  link.download = state.lastFilename || 'ba-gift-card.png';
  document.body.append(link);
  link.click();
  link.remove();
}

function bindEvents() {
  elements.comboTrigger.addEventListener('click', () => {
    if (state.menuOpen) closeMenu();
    else openMenu();
  });

  elements.comboSearch.addEventListener('input', () => {
    state.activeIndex = 0;
    renderDropdownList();
  });

  elements.comboSearch.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (state.filtered.length) {
        state.activeIndex = (state.activeIndex + 1) % state.filtered.length;
        syncActiveOption();
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (state.filtered.length) {
        state.activeIndex = (state.activeIndex - 1 + state.filtered.length) % state.filtered.length;
        syncActiveOption();
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = state.filtered[state.activeIndex];
      if (target) {
        selectStudent(target);
        closeMenu();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      elements.comboTrigger.focus();
    }
  });

  document.addEventListener('click', (event) => {
    if (!state.menuOpen) return;
    if (elements.comboTrigger.contains(event.target) || elements.comboMenu.contains(event.target)) return;
    closeMenu();
  });

  elements.baseUpload.addEventListener('change', () => {
    const file = elements.baseUpload.files?.[0];
    if (!file) return;
    if (state.customBaseUrl) URL.revokeObjectURL(state.customBaseUrl);
    state.customBaseUrl = URL.createObjectURL(file);
    state.customBaseName = file.name;
    updateSelectedDisplay();
  });

  elements.baseClear.addEventListener('click', clearCustomBase);
  elements.generateBtn.addEventListener('click', handleGenerate);
  elements.copyBtn.addEventListener('click', handleCopy);
  elements.downloadBtn.addEventListener('click', handleDownload);
}

async function init() {
  bindEvents();
  try {
    const [studentsData, itemsData, avatarsData, manifestData] = await Promise.all([
      readJson(DATA_BASE, 'gift-students.json'),
      readJson(DATA_BASE, 'gift-items.json'),
      readJson(DATA_BASE, 'usage-avatars.json'),
      readJson(ASSETS_BASE, 'bases/manifest.json').catch(() => ({ bases: {} })),
    ]);

    state.students = studentsData.students || [];
    state.items = itemsData.items || [];
    state.avatarsMeta = avatarsData;
    state.builtInBases = manifestData.bases || {};

    // 默认选中胡桃（10140）或第一个内置 Q 版底图学生，方便直接体验
    const defaultStudent = state.students.find((s) => String(s.id) === '10140')
      || state.students.find((s) => state.builtInBases[String(s.id)])
      || state.students[0]
      || null;
    if (defaultStudent) selectStudent(defaultStudent);

    elements.generateBtn.disabled = !defaultStudent;
    const baseCount = Object.keys(state.builtInBases).length;
    setStatus(`已载入 ${state.students.length} 名学生与 ${state.items.length} 件礼物数据（内置 ${baseCount} 张 Q 版专属底图，其余自动使用通用手绘气泡模板）。`);
  } catch (error) {
    setStatus(error?.message || '加载学生数据失败，请刷新页面重试。', true);
  }
}

init();
