// 就业统计生成器页面：读取赛季目录与压缩快照，按范围与规则生成 Excel。
import {
  BRACKETS,
  BRACKET_LABELS,
  calculateStatistics,
  coverageIssues,
  formatBeijingTime,
  formatDate,
  prepareModel,
  ruleKey,
  studentSearchText,
  undatedStudents,
} from './statistics.mjs';
import { XLSX_MIME, buildWorkbook } from './workbook.mjs';
import { armorLabel } from '../core.mjs';
import { readBytes, readJson as fetchJson } from '../../assets/data.mjs';
import { readStorageJson, writeStorageJson } from '../../assets/storage.mjs';
import { downloadBlob } from '../../assets/download.mjs';
import { createAvatarSheet } from '../../assets/avatar.mjs';

const DATA = new URL('../../data/', import.meta.url);
const PAGE = new URL('../', import.meta.url);
const STORAGE_KEY = 'ba-employment-rules-v1';
const PICKER_TITLES = { first: '选择首位学生', last: '选择末位学生', rule: '选择规则适用学生' };

const $ = (id) => document.getElementById(id);

const choices = {};
let model = null;
let studentById = new Map();
let snapshot = null;
let avatars = null;
let picking = null;
let editingRule = null;
let exporting = false;
let rules = readStoredRules();

function readStoredRules() {
  const stored = readStorageJson(STORAGE_KEY, []);
  return Array.isArray(stored) ? stored : [];
}

function saveRules() {
  writeStorageJson(STORAGE_KEY, rules);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function studentBy(id) {
  return studentById.get(Number(id)) ?? null;
}

function battleBy(key) {
  return model?.battleByKey.get(String(key)) ?? null;
}

function battleOption(battle) {
  const armor = battle.armor ? `（${armorLabel(battle.armor)}）` : '';
  return `${battle.season} · ${battle.title}${armor} · ${formatDate(battle.date)}`;
}

function message(text, failed = false) {
  $('feedback').textContent = text;
  $('feedback').classList.toggle('error', failed);
}

function avatar(student) {
  const icon = element('span', 'avatar', student.name.slice(0, 1));
  if (avatars?.applySprite(icon, student.id, 34, { autoHeight: true })) {
    icon.textContent = '';
  }
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

function studentContents(target, student, detail) {
  const text = element('span', 'student-text');
  text.append(element('b', null, student.name));
  if (detail) text.append(element('small', null, detail));
  target.append(avatar(student), text);
}

function releaseText(student) {
  return student.released || '实装日期未核实';
}

function selectionRange() {
  if (!model) return null;
  const first = model.students.indexOf(choices.first);
  const last = model.students.indexOf(choices.last);
  if (first < 0 || last < 0 || last < first) return null;
  return model.students.slice(first, last + 1);
}

function updateSelection() {
  for (const button of document.querySelectorAll('[data-pick]')) {
    const student = choices[button.dataset.pick];
    button.replaceChildren();
    if (student) studentContents(button, student, releaseText(student));
    else button.textContent = '搜索学生';
    button.disabled = !model;
  }

  const selected = selectionRange();
  const count = selected?.length ?? 0;
  $('selection-count').textContent = `${count} 名学生`;
  $('roster-panel').hidden = !count;
  const rosterFrag = document.createDocumentFragment();
  for (const student of selected ?? []) {
    const chip = element('span', 'chip');
    studentContents(chip, student);
    rosterFrag.append(chip);
  }
  $('roster').replaceChildren(rosterFrag);

  const issues = model ? coverageIssues(model) : ['数据尚未就绪。'];
  $('export').disabled = !count || exporting || issues.length > 0;
  if (choices.first && choices.last && !selected) {
    message('首位学生的实装顺序须早于或等于末位。', true);
  }
}

function populatePicker() {
  const query = $('search').value.trim().toLocaleLowerCase();
  const found = model.students.filter((student) => studentSearchText(student).includes(query));
  if (!found.length) {
    $('results').replaceChildren(element('p', null, '没有符合条件的学生'));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const student of found) {
    const button = element('button', 'result');
    button.type = 'button';
    button.dataset.id = String(student.id);
    studentContents(button, student, `${releaseText(student)} · ${student.id}`);
    frag.append(button);
  }
  $('results').replaceChildren(frag);
}

function renderBrackets() {
  const battle = battleBy($('season').value);
  const before = $('bracket').value;
  $('bracket').replaceChildren();
  for (const bracket of BRACKETS) {
    if (battle?.brackets && !battle.brackets.includes(bracket)) continue;
    $('bracket').add(new Option(BRACKET_LABELS[bracket] ?? bracket, bracket));
  }
  if ([...$('bracket').options].some((option) => option.value === before)) $('bracket').value = before;
}

function renderRules() {
  $('rules-count').textContent = `${rules.length} 条规则`;
  const frag = document.createDocumentFragment();
  for (const rule of rules) {
    const student = studentBy(rule.student);
    const battle = battleBy(rule.battle);
    if (!student || !battle) continue;
    const row = element('div', 'rule-row');
    const actions = ['打勾', '计次', '计入平均']
      .filter((_, index) => [rule.mark, rule.count, rule.average][index] !== false);
    studentContents(row, student, `${battleOption(battle)} · ${BRACKET_LABELS[rule.bracket] ?? rule.bracket} · ${actions.join('、')}`);

    const edit = element('button', 'edit-rule', '编辑');
    edit.type = 'button';
    edit.setAttribute('aria-label', `编辑 ${student.name} ${battleOption(battle)}`);
    edit.addEventListener('click', () => editRule(rule));

    const remove = element('button', null, '移除');
    remove.type = 'button';
    remove.setAttribute('aria-label', `移除 ${student.name} ${battleOption(battle)}`);
    remove.addEventListener('click', () => {
      if (editingRule === ruleKey(rule)) endEdit();
      rules = rules.filter((item) => ruleKey(item) !== ruleKey(rule));
      saveRules();
      renderRules();
    });

    row.append(edit, remove);
    frag.append(row);
  }
  $('rule-list').replaceChildren(frag);
}

function editRule(rule) {
  editingRule = ruleKey(rule);
  choices.rule = studentBy(rule.student);
  $('season').value = rule.battle;
  renderBrackets();
  $('bracket').value = rule.bracket;
  $('rule-mark').checked = rule.mark !== false;
  $('rule-count').checked = rule.count !== false;
  $('rule-average').checked = rule.average !== false;
  $('rule-error').textContent = '';
  $('save-rule').textContent = '保存修改';
  $('cancel-rule').hidden = false;
  updateSelection();
  $('rule-form').scrollIntoView({ block: 'nearest' });
  $('rule-mark').focus({ preventScroll: true });
}

function endEdit() {
  editingRule = null;
  $('save-rule').textContent = '添加规则';
  $('cancel-rule').hidden = true;
  $('rule-error').textContent = '';
  for (const id of ['rule-mark', 'rule-count', 'rule-average']) $(id).checked = true;
}

function handleRuleSubmit(event) {
  event.preventDefault();
  if (!choices.rule) {
    $('rule-error').textContent = '请先选择学生。';
    return;
  }
  const rule = {
    student: choices.rule.id,
    battle: $('season').value,
    bracket: $('bracket').value,
    mark: $('rule-mark').checked,
    count: $('rule-count').checked,
    average: $('rule-average').checked,
  };
  if (!rule.mark && !rule.count && !rule.average) {
    $('rule-error').textContent = '请至少勾选一项处理方式。';
    return;
  }
  if (editingRule && editingRule !== ruleKey(rule) && rules.some((item) => ruleKey(item) === ruleKey(rule))) {
    $('rule-error').textContent = '这个学生在该场次和分段已有一条规则。';
    return;
  }
  $('rule-error').textContent = '';
  rules = rules.filter((item) => ruleKey(item) !== ruleKey(rule) && ruleKey(item) !== editingRule);
  rules.push(rule);
  saveRules();
  endEdit();
  renderRules();
}

/** 默认走 SWR 持久缓存秒开，仅点击「重新读取数据」时才穿透缓存。 */
function readJson(path, { bust = false, swr = !bust, onUpdate } = {}) {
  return fetchJson(DATA, path, { bust, swr, onUpdate });
}

let loadedCatalog = null;
let loadedCompact = null;
let loadedAvatars = null;

function applyLoadedSnapshot(catalog, compact, avatarIndex) {
  if (!catalog || !compact) return false;
  if (catalog.snapshot?.generatedAt !== compact.generated) {
    throw Error('站点正在发布新版数据，请稍后重新读取。');
  }
  loadedCatalog = catalog;
  loadedCompact = compact;
  loadedAvatars = avatarIndex;
  model = prepareModel(catalog);
  studentById = new Map(model.students.map((student) => [Number(student.id), student]));
  snapshot = compact;
  avatars = createAvatarSheet(avatarIndex, { baseUrl: PAGE });
  message('');

  for (const key of Object.keys(choices)) choices[key] = studentBy(choices[key]?.id);

  $('synced').textContent = formatBeijingTime(model.generated) || '暂无同步记录';
  $('snapshot').textContent = formatBeijingTime(model.snapshot?.generatedAt) || '—';
  $('coverage').textContent = `共 ${model.snapshot?.raidCount ?? 0} 期 · 始于 ${formatDate(model.oldestDate)}`;
  for (const [kind, id] of [['TA', 'ta'], ['GA', 'ga']]) {
    const battle = model.latest[kind];
    $(id).textContent = battle ? `${battle.season} · ${battle.title}` : '—';
    $(`${id}-date`).textContent = battle ? formatDate(battle.date) : '';
  }

  const issues = coverageIssues(model);
  $('coverage-warning').hidden = !issues.length;
  $('coverage-warning').textContent = issues.join(' ');

  const undated = undatedStudents(model);
  $('release-warning').hidden = !undated.length;
  $('release-warning').textContent = undated.length
    ? `${undated.length} 名学生的实装日待核实，暂按图鉴顺序定位：${undated.map((student) => student.name).join('、')}`
    : '';

  const select = $('season');
  const before = select.value;
  select.replaceChildren();
  for (const battle of model.battles) select.add(new Option(battleOption(battle), battle.k));
  if (battleBy(before)) select.value = before;
  renderBrackets();
  renderRules();
  updateSelection();
  return true;
}

function tryApplyBackgroundUpdate() {
  if (!loadedCatalog || !loadedCompact) return;
  if (loadedCatalog.snapshot?.generatedAt !== loadedCompact.generated) return;
  try {
    applyLoadedSnapshot(loadedCatalog, loadedCompact, loadedAvatars);
  } catch {
    // 后台更新失败时保留当前可用视图。
  }
}

async function load({ bust = false } = {}) {
  $('reload').disabled = true;
  try {
    const [catalog, compact, avatarIndex] = await Promise.all([
      readJson('usage-catalog.json', {
        bust,
        onUpdate: (fresh) => {
          loadedCatalog = fresh;
          tryApplyBackgroundUpdate();
        },
      }),
      readJson('usage-compact.json', {
        bust,
        onUpdate: (fresh) => {
          loadedCompact = fresh;
          tryApplyBackgroundUpdate();
        },
      }),
      readJson('usage-avatars.json', {
        bust,
        onUpdate: (fresh) => {
          loadedAvatars = fresh;
          avatars = createAvatarSheet(fresh, { baseUrl: PAGE });
          updateSelection();
          renderRules();
        },
      }).catch(() => null),
    ]);
    applyLoadedSnapshot(catalog, compact, avatarIndex);
  } catch (error) {
    model = null;
    studentById = new Map();
    snapshot = null;
    message(`读取失败：${error.message}`, true);
    updateSelection();
  } finally {
    $('reload').disabled = false;
  }
}

async function handleExport() {
  if (exporting) return;
  const first = choices.first;
  const last = choices.last;
  if (!first || !last) return;
  exporting = true;
  updateSelection();
  message('正在读取赛季数据并生成 Excel…');
  try {
    const students = await calculateStatistics({
      model,
      snapshot,
      firstId: first.id,
      lastId: last.id,
      rules,
      loadFull: (year) => readJson(`usage-full/${year}.json`),
    });
    const template = await readBytes(import.meta.url, 'template.xlsx');
    const bytes = await buildWorkbook({ template, students, JSZip: globalThis.JSZip });
    downloadBlob(new Blob([bytes], { type: XLSX_MIME }), `就业统计_${first.name}至${last.name}.xlsx`, { revokeAfterMs: 5000 });
    message('已生成 Excel。');
  } catch (error) {
    message(`导出失败：${error.message}`, true);
  } finally {
    exporting = false;
    updateSelection();
  }
}

function bindEvents() {
  for (const button of document.querySelectorAll('[data-pick]')) {
    button.addEventListener('click', () => {
      if (!model) return;
      picking = button.dataset.pick;
      $('picker-title').textContent = PICKER_TITLES[picking] ?? '选择学生';
      $('search').value = '';
      populatePicker();
      $('picker').showModal();
      $('search').focus();
    });
  }

  $('results').addEventListener('click', (event) => {
    const button = event.target.closest('button.result[data-id]');
    if (!button) return;
    const student = studentBy(button.dataset.id);
    if (!student) return;
    choices[picking] = student;
    $('picker').close();
    message('');
    updateSelection();
  });

  $('picker').addEventListener('click', (event) => {
    if (event.target === $('picker')) $('picker').close();
  });
  $('close-picker').addEventListener('click', () => $('picker').close());
  $('search').addEventListener('input', populatePicker);
  $('season').addEventListener('change', renderBrackets);
  $('cancel-rule').addEventListener('click', endEdit);
  $('rule-form').addEventListener('submit', handleRuleSubmit);
  $('reload').addEventListener('click', () => load({ bust: true }));
  $('export').addEventListener('click', handleExport);
}

bindEvents();
updateSelection();
load();
