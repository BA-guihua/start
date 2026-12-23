import { readJson } from '../assets/data.mjs';
import { formatSize, isValidPlugin, shortHash } from './core.mjs';

const DATA = new URL('../data/', import.meta.url);
const listEl = document.getElementById('pluginList');
const statusEl = document.getElementById('status');
const releaseLinkEl = document.getElementById('releaseLink');

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function setStatus(message, state = '') {
  statusEl.textContent = message;
  if (state) statusEl.dataset.state = state;
  else delete statusEl.dataset.state;
}

async function copyText(text, feedbackEl, buttonEl) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
    await navigator.clipboard.writeText(text);
    feedbackEl.textContent = '已复制 SHA-256 校验值';
    feedbackEl.dataset.state = 'ok';
    const orig = buttonEl.textContent;
    buttonEl.textContent = '已复制';
    setTimeout(() => {
      buttonEl.textContent = orig;
    }, 1500);
  } catch {
    feedbackEl.textContent = '当前环境不支持自动复制，请手动选中上方校验值复制。';
    feedbackEl.dataset.state = 'warn';
  }
}

function buildPluginCard(plugin) {
  const card = createEl('article', 'plugin-card panel');
  card.dataset.pluginId = plugin.id;
  if (plugin.accent) card.style.setProperty('--plugin-accent', plugin.accent);
  if (plugin.tint) card.style.setProperty('--plugin-tint', plugin.tint);

  // 顶部：徽章 + 标题区 + 下载动作
  const head = createEl('div', 'plugin-head');

  const badge = createEl('div', 'plugin-badge', plugin.badge || '件');
  badge.setAttribute('aria-hidden', 'true');

  const heading = createEl('div', 'plugin-heading');
  const titleRow = createEl('div', 'plugin-title-row');
  titleRow.append(createEl('h2', 'plugin-name', plugin.name));
  titleRow.append(createEl('span', 'version-pill', plugin.version));
  heading.append(titleRow);
  if (plugin.subtitle) {
    heading.append(createEl('p', 'plugin-subtitle', plugin.subtitle));
  }

  const actions = createEl('div', 'plugin-actions');
  const downloadBtn = createEl('a', 'btn btn-primary download-btn');
  downloadBtn.href = plugin.downloadUrl;
  downloadBtn.rel = 'noopener noreferrer';
  downloadBtn.setAttribute('aria-label', `下载 ${plugin.name} ${plugin.version}`);
  downloadBtn.append(
    createEl('span', 'download-label', '下载压缩包'),
    createEl('span', 'download-size', formatSize(plugin.sizeBytes)),
  );
  actions.append(downloadBtn);
  actions.append(createEl('span', 'file-hint', plugin.fileName));

  head.append(badge, heading, actions);

  // 环境与文件信息标签
  const meta = createEl('div', 'plugin-meta');
  if (plugin.platform) meta.append(createEl('span', 'meta-tag', plugin.platform));
  if (plugin.environment) meta.append(createEl('span', 'meta-tag', plugin.environment));
  meta.append(createEl('span', 'meta-tag meta-hash', `SHA-256: ${shortHash(plugin.sha256)}`));

  // 简介
  const summary = createEl('p', 'plugin-summary', plugin.summary || '');

  // 核心特性
  const highlights = createEl('ul', 'plugin-highlights');
  for (const item of plugin.highlights) {
    highlights.append(createEl('li', '', item));
  }

  // 折叠详情：使用说明 + 注意事项 + SHA-256 校验
  const details = createEl('details', 'plugin-details');
  const detailsSummary = createEl('summary', '', '查看使用说明与 SHA-256 校验');
  details.append(detailsSummary);

  const body = createEl('div', 'details-body');

  const stepsTitle = createEl('h3', '', '使用步骤');
  const stepsList = createEl('ol', 'usage-steps');
  for (const step of plugin.usageSteps) {
    stepsList.append(createEl('li', '', step));
  }
  body.append(stepsTitle, stepsList);

  if (Array.isArray(plugin.notes) && plugin.notes.length > 0) {
    body.append(createEl('h3', '', '注意事项'));
    const notesList = createEl('ul', 'plugin-notes');
    for (const note of plugin.notes) {
      notesList.append(createEl('li', '', note));
    }
    body.append(notesList);
  }

  const hashBox = createEl('div', 'hash-box');
  hashBox.append(createEl('span', 'hash-label', 'SHA-256 校验值'));
  const hashRow = createEl('div', 'hash-row');
  const hashCode = createEl('code', 'hash-code', plugin.sha256);
  const copyBtn = createEl('button', 'btn copy-hash-btn', '复制校验值');
  copyBtn.type = 'button';
  const copyFeedback = createEl('span', 'copy-feedback');
  copyFeedback.setAttribute('aria-live', 'polite');
  copyBtn.addEventListener('click', () => copyText(plugin.sha256, copyFeedback, copyBtn));
  hashRow.append(hashCode, copyBtn);
  hashBox.append(hashRow, copyFeedback);
  body.append(hashBox);

  details.append(body);

  card.append(head, meta, summary, highlights, details);
  return card;
}

function renderManifest(manifest) {
  if (manifest?.releaseUrl && releaseLinkEl) {
    releaseLinkEl.href = manifest.releaseUrl;
  }
  const items = Array.isArray(manifest?.plugins) ? manifest.plugins.filter(isValidPlugin) : [];
  if (items.length === 0) {
    listEl.replaceChildren();
    setStatus('暂时没有可显示的插件条目。', 'error');
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const plugin of items) {
    fragment.append(buildPluginCard(plugin));
  }
  listEl.replaceChildren(fragment);

  const metaParts = [`共 ${items.length} 款实用小工具`];
  if (manifest.releaseTag) metaParts.push(`Release: ${manifest.releaseTag}`);
  if (manifest.updatedAt) metaParts.push(`更新于 ${manifest.updatedAt}`);
  setStatus(metaParts.join(' · '));
}

try {
  const manifest = await readJson(DATA, 'plugins.json', {
    swr: true,
    onUpdate: (fresh) => {
      if (fresh && Array.isArray(fresh.plugins)) renderManifest(fresh);
    },
  });
  renderManifest(manifest);
} catch {
  setStatus('插件清单读取失败，请刷新重试。', 'error');
}
