// 出场率查询页面：读取 data/ 下的快照，渲染学生一览、登场场次与分段详情。
import {
  BR_LABEL,
  BR_NOTE,
  BR_SHORT,
  STAR_NAMES,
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
  normalizeRefs,
  orderedBands,
  percent,
  searchStudents,
  seasonOf,
  sortStudents,
  visibleEntries,
} from './core.mjs';
import { readJson } from '../assets/data.mjs';
import { formatBeijingTime } from '../assets/time.mjs';
import { readStorageText, writeStorageText } from '../assets/storage.mjs';

const DATA = new URL('../data/', import.meta.url);

const RECRUIT_CLASS = {
  常驻: 'r-perm',
  限定: 'r-limit',
  活动赠送: 'r-event',
  FES限定: 'r-fes',
};

const state = {
  index: null,
  avatars: null,
  status: null,
  recruit: new Map(),
  query: '',
  sid: null,
  raidKey: null,
  onlyOne: false,
  lowUse: false,
  sortBy: null,
  loading: false,
  students: [],
  studentById: new Map(),
  entries: new Map(),
};

const $ = (selector) => document.querySelector(selector);

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char]);
}

function element(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html != null) node.innerHTML = html;
  return node;
}

function loadJson(path, options = false) {
  const normalized = typeof options === 'boolean'
    ? { bust: options, swr: !options }
    : options;
  return readJson(DATA, path, normalized);
}

const inflightEntries = new Map();

async function loadEntries(sid, bust = false) {
  const id = Number(sid);
  if (!bust && state.entries.has(id)) return state.entries.get(id);
  if (!bust && inflightEntries.has(id)) return inflightEntries.get(id);
  const promise = loadJson(`usage/${id}.json`, {
    bust,
    swr: !bust,
    onUpdate: (fresh) => {
      const nextEntries = fresh?.entries ?? [];
      state.entries.set(id, nextEntries);
      if (state.sid === id) rerenderEntries();
    },
  }).then((payload) => {
    const entries = payload?.entries ?? [];
    state.entries.set(id, entries);
    return entries;
  }).finally(() => {
    if (inflightEntries.get(id) === promise) inflightEntries.delete(id);
  });
  if (!bust) inflightEntries.set(id, promise);
  return promise;
}

function prefetchEntries(sid) {
  const id = Number(sid);
  if (!Number.isFinite(id) || state.entries.has(id) || inflightEntries.has(id)) return;
  loadEntries(id, false).catch(() => {});
}

function battles() {
  return state.index?.battles ?? {};
}

function battleOf(key) {
  return battles()[key] ?? null;
}

function studentOf(sid) {
  return state.studentById.get(Number(sid)) ?? null;
}

function currentEntries() {
  return state.sid == null ? [] : state.entries.get(state.sid) ?? [];
}

function filterOptions() {
  return { lowUse: state.lowUse, onlyOne: state.onlyOne, sortBy: state.sortBy };
}

/* ---------- 头像雪碧图 ---------- */

function initAvatars() {
  if (!state.avatars) return;
  const style = document.documentElement.style;
  style.setProperty('--sprite', `url(${state.avatars.src})`);
  style.setProperty('--cols', String(state.avatars.cols));
}

function avatarHtml(id, className, size) {
  const avatars = state.avatars;
  const position = avatars?.idx?.[String(id)];
  if (position === undefined) {
    return `<div class="${className} av av-none" style="--s:${size}px">?</div>`;
  }
  const column = position % avatars.cols;
  const row = Math.floor(position / avatars.cols);
  return `<div class="${className} av" style="--s:${size}px;--c:${column};--r:${row}"></div>`;
}

/* ---------- 顶栏 ---------- */

function renderHeader() {
  const index = state.index;
  $('#db-date').textContent = `数据更新至 ${formatDate(index.latestDate)}`;
  const counts = blockCounts(index.battles);
  const effective = counts.blocks ? counts.total + counts.grand : index.raidCount;
  const count = $('#db-count');
  count.textContent = `${index.raidCount} 期 · ${effective} 个场次 · 生成于 ${formatBeijingTime(index.generated)}`;
  count.title = `总力战 ${counts.total} 场 + 大决战 ${counts.grand} 期（大决战每期多个护甲只计 1 次，原始共 ${counts.blocks} 个护甲场次）`;
}

function stamp(value) {
  return value ? formatBeijingTime(value) : '暂无记录';
}

function showSync(upstreamError) {
  const status = state.status ?? {};
  const issues = [upstreamError, status.ok === false ? status.error : null].filter(Boolean);
  $('#sync-checked').textContent = status.last_success
    ? `上次成功检查 ${formatBeijingTime(status.last_success)}`
    : '尚未成功同步';
  const bar = $('#sync-status');
  bar.hidden = !issues.length;
  if (!issues.length) bar.open = false;
  $('#sync-summary').textContent = '更新未完成 · 历史数据仍可查询';
  $('#sync-times').textContent = `最近更新尝试 ${stamp(status.attempted)} · 上次全部成功 ${stamp(status.last_success)}（北京时间）`;
  $('#sync-issues').replaceChildren(...issues.map((issue) => {
    const item = document.createElement('li');
    item.textContent = issue;
    return item;
  }));
}

/* ---------- 学生一览 ---------- */

function indexData() {
  const withRecords = (state.index.students ?? []).filter((student) => student.total > 0);
  state.students = sortStudents(withRecords);
  state.studentById = new Map(state.students.map((student) => [Number(student.id), student]));
}

function renderStudents() {
  const box = $('#student-list');
  const list = searchStudents(state.students, state.query);
  $('#stu-total').textContent = `${list.length} / ${state.students.length}`;
  box.replaceChildren();
  if (!list.length) {
    box.append(element('div', 'hint', '没有匹配的学生'));
    return;
  }
  const fragment = document.createDocumentFragment();
  let active = null;
  for (const student of list) {
    const button = element('button', `stu${Number(student.id) === state.sid ? ' active' : ''}`);
    button.type = 'button';
    button.dataset.id = String(student.id);
    const name = element('span', 'nm', escapeHtml(student.name));
    const count = element('span', `cnt${student.n ? '' : ' zero'}`, student.n ? `${student.avg.toFixed(2)}%` : '—');
    count.title = student.n
      ? `${student.n} 个场次 1-20000 名出场率 > 20%，平均 ${student.avg.toFixed(2)}%`
      : '没有 1-20000 名出场率 > 20% 的场次';
    button.innerHTML = avatarHtml(student.id, 'stu-av', 32);
    button.append(name, count);
    fragment.append(button);
    if (Number(student.id) === state.sid) active = button;
  }
  box.append(fragment);
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function syncActiveStudent({ scroll = false } = {}) {
  const sid = state.sid == null ? '' : String(state.sid);
  let active = null;
  for (const node of $('#student-list').querySelectorAll('.stu')) {
    const isActive = node.dataset.id === sid;
    node.classList.toggle('active', isActive);
    if (isActive) active = node;
  }
  if (scroll && active) active.scrollIntoView({ block: 'nearest' });
}

function recruitChip(id) {
  const recruit = state.recruit.get(Number(id));
  if (!recruit) return '';
  const className = RECRUIT_CLASS[recruit] ?? 'r-perm';
  return `<span class="recruit ${className}">${escapeHtml(recruit)}</span>`;
}

/* ---------- 登场场次 ---------- */

function renderRaids() {
  const box = $('#raid-list');
  const label = $('#raid-label');
  box.replaceChildren();
  if (state.sid == null) {
    label.textContent = '登场场次';
    box.append(element('div', 'hint', '选一名学生后，这里会列出他的场次'));
    return;
  }
  if (state.loading) {
    label.textContent = '登场场次';
    box.append(element('div', 'hint', '正在读取该学生的场次…'));
    return;
  }

  const list = visibleEntries(currentEntries(), filterOptions());
  let counted = list;
  if (state.sortBy) {
    const qualified = list.filter((entry) => {
      const band = bandOf(entry, state.sortBy);
      return Boolean(band) && band.u > THRESHOLD;
    });
    if (qualified.length) counted = qualified;
  }
  label.textContent = `登场场次 · ${countPeriods(counted, battles())}`;
  label.title = `同一期大决战的不同护甲只计 1 期${state.sortBy ? '；已按当前排序分段的 > 20% 统计' : ''}`;

  if (!list.length) {
    box.append(element('div', 'hint', state.onlyOne
      ? '该学生没有「1-20000 名 > 20%」的场次<br>（关掉「仅看一档」可查看其他分段达标的场次）'
      : '该学生没有任一分段 > 20% 的场次<br>（点「顶分低使用率展示」可查看百名内零星使用的场次）'));
    return;
  }

  const keyBracket = state.sortBy || '1-20000名';
  const pool = list.map((entry) => bandOf(entry, keyBracket)).filter(Boolean);
  const maxUsage = pool.length ? Math.max(...pool.map((band) => band.u)) : -1;
  const maxOwn = pool.length ? Math.max(...pool.map((band) => band.o)) : -1;

  const fragment = document.createDocumentFragment();
  for (const entry of list) {
    const battle = battleOf(entry.k) ?? {};
    const band20 = bandOf(entry, '1-20000名');
    const band = bandOf(entry, keyBracket);
    const best = bestBand(entry);
    const hit = Boolean(band) && band.u > THRESHOLD;
    const isMaxUsage = Boolean(band) && maxUsage > 0 && band.u === maxUsage;
    const isMaxOwn = Boolean(band) && maxOwn > 0 && band.o === maxOwn;

    const button = element('button', `raid${entry.k === state.raidKey ? ' active' : ''}${isMaxUsage || isMaxOwn ? ' best' : ''}`);
    button.type = 'button';
    button.dataset.k = entry.k;

    const tag = element('span', `tag${battle.type === 'GA' ? ' ga' : ''}`, battleTypeLabel(battle));
    const main = element('span', 'raid-main');
    const armor = battle.armor
      ? `<span style="color:#a4611c">${escapeHtml(armorLabel(battle.armor))}</span> · `
      : '';
    main.innerHTML = `<span class="raid-title"><b>${escapeHtml(seasonOf(battle))}</b> ${escapeHtml(battle.title ?? '')}</span>`
      + `<span class="raid-sub">${armor}${escapeHtml(battle.terrain ?? '')} · ${formatDate(battle.date)}</span>`;

    const value = element('span', `raid-val${hit ? '' : ' low'}`);
    if (state.sortBy && band) {
      value.innerHTML = `<em>${escapeHtml(BR_SHORT[keyBracket] ?? '')}</em>${percent(band.u)}`;
      value.title = `${BR_LABEL[keyBracket]} 使用率`;
    } else if (band20 && band20.u > 0) {
      value.textContent = percent(band20.u);
    } else if (best) {
      value.textContent = `${BR_LABEL[best.b]} ${percent(best.u)}`;
      value.title = `1-20000 名未达 20%，这是最高分段（${BR_LABEL[best.b]}）的表现`;
    } else {
      value.textContent = '—';
    }

    const right = element('span', 'raid-right');
    right.append(value);
    if (isMaxUsage || isMaxOwn) {
      const chips = element('span', 'best-chips');
      if (isMaxUsage) chips.append(element('i', 'best-chip', '最高使用率'));
      if (isMaxOwn) chips.append(element('i', 'best-chip own', '最高自出率'));
      right.append(chips);
    }

    button.append(tag, main, right);
    fragment.append(button);
  }
  box.append(fragment);
}

/* ---------- 详情 ---------- */

function emptyDetail() {
  return `<div class="empty-state">
    <div class="empty-art"><div class="ring"></div><div class="dot"></div></div>
    <h2>从左侧选一名学生</h2>
    <p>选中学生后，会列出该学生在 <b>1-20000 名</b> 出场率超过 20% 的全部总力战 / 大决战（大决战按单护甲拆开）。<br>再点任意一场，右侧显示该场次四个分段的使用率、自出占比与开专分布。</p>
  </div>`;
}

function cardHtml(band, index) {
  const zero = !band.n;
  const bar = zero
    ? ''
    : band.s.map((value, position) => (value > 0
      ? `<i class="p${position}" style="width:${value}%" title="${STAR_NAMES[position]} ${value}%"></i>`
      : '')).join('');
  const legend = STAR_NAMES.map((name, position) => `<div><em>${name}</em><span>${zero ? '—' : `${(band.s[position] || 0).toFixed(2)}%`}</span></div>`).join('');
  const foot = zero
    ? '该分段没有出场记录'
    : `自出 ${band.no.toLocaleString()} · 借取 ${band.ns.toLocaleString()} / ${band.d.toLocaleString()} 名有队伍记录者`
      + (band.dn && band.dn > band.d ? `（分段共 ${band.dn.toLocaleString()} 人）` : '');
  return `<article class="card a${index}">
    <div class="card-head">
      <span class="br-name">${escapeHtml(BR_LABEL[band.b] ?? band.b)}</span>
      <span class="br-note">${escapeHtml(BR_NOTE[band.b] ?? '')}</span>
    </div>
    <div class="kpis">
      <div class="kpi"><b>${zero ? '—' : percent(band.u)}</b><small>总使用率</small></div>
      <div class="kpi"><b>${zero ? '—' : percent(band.p)}</b><small>自出占比</small></div>
      <div class="kpi wide">
        <small>分段内自出率</small>
        <b>${zero ? '—' : percent(band.o)}</b>
      </div>
    </div>
    <div class="star-title"><span>开专情况</span><span>${zero ? '无样本' : `合计 ${band.s.reduce((sum, value) => sum + (value || 0), 0).toFixed(2)}%`}</span></div>
    <div class="bar">${bar || '<i style="width:100%;background:#eef2f7"></i>'}</div>
    <div class="legend">${legend}</div>
    <div class="card-foot"><span>${foot}</span></div>
  </article>`;
}

function teamsHtml(teams, meId) {
  if (!teams.length) return '<div class="ref-none">无</div>';
  return teams.map((team, index) => `<div class="team">
    <span class="tlabel">第 ${index + 1} 队</span>
    <div class="trow">${team.map((id) => {
      const student = studentOf(id);
      const name = student ? student.name : `#${id}`;
      return `<span class="tav-wrap${id === meId ? ' me' : ''}" title="${escapeHtml(name)}">${avatarHtml(id, 'tav', 44)}</span>`;
    }).join('')}</div>
  </div>`).join('');
}

function refsHtml(entry, student, battle) {
  const { a, w } = normalizeRefs(entry);
  const scope = battle.armor ? `<div class="ref-scope">当前护甲 · ${escapeHtml(armorLabel(battle.armor))}</div>` : '';
  return `<div class="refs">
    <div class="ref-card">
      <div class="ref-head"><span>只借不用 · 最高排名</span><strong class="ref-rank">${a ? formatRank(a.rank) : '无'}</strong></div>
      ${scope}
      ${a ? teamsHtml(a.teams, student.id) : '<div class="ref-none">无</div>'}
    </div>
    <div class="ref-card">
      <div class="ref-head"><span>不带 ${escapeHtml(student.name)} · 最高排名</span><strong class="ref-rank">${w ? formatRank(w.rank) : '无'}</strong></div>
      ${scope}
      ${w ? teamsHtml(w.teams, -1) : '<div class="ref-none">无</div>'}
    </div>
  </div>`;
}

function renderDetail(precomputedList = null) {
  const box = $('#detail');
  const student = state.sid == null ? null : studentOf(state.sid);
  const entries = state.sid != null ? currentEntries() : [];
  const entry = state.sid != null && state.raidKey
    ? entries.find((item) => item.k === state.raidKey)
    : null;

  if (!student) {
    box.innerHTML = emptyDetail();
    return;
  }
  if (!entry) {
    box.innerHTML = `<div class="empty-state">
      ${avatarHtml(student.id, 'big-avatar', 84).replace('style="', 'style="margin:0 auto 18px;display:block;')}
      <h2>${escapeHtml(student.name)} 没有达标场次</h2>
      <p>在全部 ${state.index.raidCount} 期统计中，这名学生没有任一分段的出场率超过 20%。</p>
    </div>`;
    return;
  }

  const battle = battleOf(entry.k) ?? {};
  const bands = orderedBands(entry);
  const band20 = bands.find((band) => band.b === '1-20000名');
  const maxUsage = Math.max(100, ...bands.map((band) => band.u));
  const chips = [
    `<span class="chip">${battleTypeLabel(battle)} ${escapeHtml(seasonOf(battle))}</span>`,
    battle.armor ? `<span class="chip">${escapeHtml(armorLabel(battle.armor))}</span>` : '',
    `<span class="chip">${escapeHtml(battle.terrain ?? '')}</span>`,
    `<span class="chip">${formatDate(battle.date)}</span>`,
    band20 ? `<span class="chip hl">1-20000 名 ${percent(band20.u)}</span>` : '',
  ].filter(Boolean).join('');

  let stat = '';
  if (state.sortBy) {
    const list = precomputedList ?? visibleEntries(entries, filterOptions());
    const summary = bracketSummary(list, state.sortBy, battles());
    if (summary) {
      const name = state.sortBy === 'Lunatic难度' ? 'Lunatic' : BR_LABEL[state.sortBy];
      const tip = summary.blocks > summary.periods
        ? `${summary.blocks} 个护甲场次达标，同一期大决战的多个护甲合并为 1 期；平均值仍按这 ${summary.blocks} 个场次计算`
        : '每期 1 个场次';
      stat = `<div class="dh-stat" title="${escapeHtml(tip)}"><small>${escapeHtml(name)} · ${summary.periods} 期 &gt; 20%</small><b>${percent(summary.average)}</b></div>`;
    }
  }

  box.innerHTML = `<div class="detail-body">
    <div class="detail-head">
      ${avatarHtml(student.id, 'big-avatar', 62)}
      <div class="dh-text">
        <div class="dh-name"><h2>${escapeHtml(student.name)}</h2>${recruitChip(student.id)}<small>#${student.id}</small></div>
        <div class="dh-raid">${battleTypeLabel(battle)} <b>${escapeHtml(battle.title ?? '')}</b> · ${escapeHtml(battle.terrain ?? '')} · ${formatDate(battle.date)}</div>
        <div class="chips">${chips}</div>
      </div>
      ${stat}
    </div>
    <div class="cards">${bands.map(cardHtml).join('')}</div>

    ${refsHtml(entry, student, battle)}

    <div class="compare">
      <div class="compare-head">分段出场率对比（同一场次内）</div>
      ${bands.map((band, index) => `<div class="crow">
        <span class="cl">${escapeHtml(BR_LABEL[band.b] ?? band.b)}</span>
        <div class="ct"><i class="g${index}" style="width:${Math.max(0, Math.min(100, (band.u / maxUsage) * 100))}%"></i></div>
        <span class="cv">${band.n ? percent(band.u) : '—'}</span>
      </div>`).join('')}
    </div>
    <div class="detail-note">
      总使用率 =（自出人次 + 借取人次）÷ 该分段「有队伍记录」的玩家数（没抓到队伍的人不计入分母）。同一名玩家既自出过、又借过这名学生会被算两次，所以可以超过 100%。
      自出占比 = 自出人数 ÷ 使用该学生的总人数（去重），即「用她的人里有多少是自己出的」；分段内自出率 = 自出人次 ÷ 同一分母。
      大决战三个护甲彼此完全独立。1-20000 名这一档取的是「三甲总分前 20000 名」的玩家、再看其中各甲的队伍；1-1000 / 1-100 仍然是「该护甲自己的前 1000 / 100 名」。
      未开专 = 3★ / 4★ / 5★ 未解锁专武；S1~S4 = 5★ 且专武等级 1~4。数据：Plana Stats。
    </div>
  </div>`;
}

/* ---------- 交互 ---------- */

function persist() {
  if (state.sid != null) writeStorageText('ba-usage-sid', state.sid);
  if (state.raidKey) writeStorageText('ba-usage-raid', state.raidKey);
}

let selectSeq = 0;

async function selectStudent(sid, preferredKey = null, { scroll = false } = {}) {
  const id = Number(sid);
  if (!state.studentById.has(id)) return;
  const seq = ++selectSeq;
  state.sid = id;
  state.loading = true;
  syncActiveStudent({ scroll });
  renderRaids();
  try {
    await loadEntries(id);
  } catch (error) {
    state.entries.set(id, []);
    if (seq === selectSeq) {
      toast(`<span class="warn">读取学生数据失败：${escapeHtml(error.message)}</span>`, 5000);
    }
  } finally {
    if (seq === selectSeq) state.loading = false;
  }
  if (seq !== selectSeq) return;
  const list = visibleEntries(currentEntries(), filterOptions());
  state.raidKey = preferredKey && list.some((entry) => entry.k === preferredKey)
    ? preferredKey
    : (list[0]?.k ?? null);
  renderRaids();
  renderDetail(list);
  persist();
}

function selectRaid(key) {
  state.raidKey = key;
  document.querySelectorAll('.raid').forEach((node) => node.classList.toggle('active', node.dataset.k === key));
  renderDetail();
  persist();
}

function rerenderEntries() {
  const list = visibleEntries(currentEntries(), filterOptions());
  if (!list.some((entry) => entry.k === state.raidKey)) state.raidKey = list[0]?.k ?? null;
  renderRaids();
  renderDetail(list);
}

let toastTimer = null;

function toast(html, duration = 5200) {
  const node = $('#toast');
  node.innerHTML = html;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), duration);
}

function applyCatalog(catalog) {
  state.recruit = new Map((catalog?.students ?? [])
    .filter((student) => student.recruit)
    .map((student) => [Number(student.id), student.recruit]));
  if (state.sid != null && state.raidKey != null) renderDetail();
}

async function readSnapshot(bust) {
  const options = (onUpdate) => ({ bust, swr: !bust, onUpdate });
  const [index, avatars, status] = await Promise.all([
    loadJson('usage-index.json', options((fresh) => {
      state.index = fresh;
      indexData();
      renderHeader();
      renderStudents();
      if (state.sid != null) rerenderEntries();
    })),
    loadJson('usage-avatars.json', options((fresh) => {
      state.avatars = fresh;
      initAvatars();
      renderStudents();
      if (state.sid != null) renderDetail();
    })).catch(() => null),
    loadJson('usage-status.json', options((fresh) => {
      state.status = fresh;
      showSync();
    })).catch(() => null),
  ]);
  state.index = index;
  state.avatars = avatars;
  state.status = status;

  // 招募类型只在详情徽标里用到，后台非阻塞拉取以显著缩短首屏等待。
  loadJson('usage-catalog.json', options((fresh) => applyCatalog(fresh)))
    .then((catalog) => applyCatalog(catalog))
    .catch(() => null);
}

async function refresh() {
  const button = $('#refresh-btn');
  if (button.disabled) return;
  button.disabled = true;
  button.classList.add('busy');
  toast('正在读取站点最新快照…', 60000);
  try {
    const before = state.index?.generated;
    await readSnapshot(true);
    state.entries.clear();
    indexData();
    initAvatars();
    renderHeader();
    showSync();
    if (state.sid != null) await loadEntries(state.sid, true);
    renderStudents();
    rerenderEntries();
    const after = state.index.generated;
    const date = formatDate(state.index.latestDate);
    toast(after !== before
      ? `<span class="ok">✓ 已载入新数据</span>　生成于 ${formatBeijingTime(after)}（更新至 ${date}）`
      : `已载入站点快照，数据更新至 <b>${date}</b>（生成于 ${formatBeijingTime(after)}）。`);
  } catch (error) {
    showSync(error.message);
    toast(`<span class="warn">刷新失败：${escapeHtml(error.message)}</span>`, 5000);
  } finally {
    button.disabled = false;
    button.classList.remove('busy');
  }
}

async function boot() {
  try {
    await readSnapshot(false);
  } catch (error) {
    $('#db-date').textContent = '数据载入失败';
    $('#db-count').textContent = error.message;
    return;
  }
  indexData();
  initAvatars();
  renderHeader();
  showSync();
  renderStudents();
  renderRaids();
  renderDetail();

  $('#search').addEventListener('input', (event) => {
    state.query = event.target.value;
    $('#search-clear').hidden = !state.query;
    renderStudents();
  });
  $('#search-clear').addEventListener('click', () => {
    $('#search').value = '';
    state.query = '';
    $('#search-clear').hidden = true;
    renderStudents();
    $('#search').focus();
  });
  $('#only-one').addEventListener('change', (event) => {
    state.onlyOne = event.target.checked;
    rerenderEntries();
  });
  $('#low-use').addEventListener('click', () => {
    state.lowUse = !state.lowUse;
    $('#low-use').classList.toggle('on', state.lowUse);
    rerenderEntries();
  });
  document.querySelectorAll('.sort-btn').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.sort;
      state.sortBy = state.sortBy === key ? null : key;
      document.querySelectorAll('.sort-btn').forEach((other) => other.classList.toggle('on', other.dataset.sort === state.sortBy));
      rerenderEntries();
    });
  });
  const studentList = $('#student-list');
  let hoverTimer = null;
  studentList.addEventListener('click', (event) => {
    const button = event.target.closest('button.stu[data-id]');
    if (button) selectStudent(button.dataset.id);
  });
  studentList.addEventListener('mouseover', (event) => {
    const button = event.target.closest('button.stu[data-id]');
    if (!button) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => prefetchEntries(button.dataset.id), 70);
  });
  studentList.addEventListener('mouseleave', () => clearTimeout(hoverTimer));
  studentList.addEventListener('focusin', (event) => {
    const button = event.target.closest('button.stu[data-id]');
    if (button) prefetchEntries(button.dataset.id);
  });
  $('#raid-list').addEventListener('click', (event) => {
    const button = event.target.closest('button.raid[data-k]');
    if (button) selectRaid(button.dataset.k);
  });
  $('#refresh-btn').addEventListener('click', refresh);
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    const active = document.activeElement;
    if (active === $('#search') || active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' || active?.isContentEditable) return;
    event.preventDefault();
    $('#search').focus();
  });

  const savedId = Number(readStorageText('ba-usage-sid')) || null;
  const savedKey = readStorageText('ba-usage-raid');
  if (savedId && state.studentById.has(savedId)) await selectStudent(savedId, savedKey, { scroll: true });
}

boot();
