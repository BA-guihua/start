import { readJson } from './data.mjs';

const list = document.querySelector('#quickLinks');

function renderLinks(links) {
  list.replaceChildren(...links.map((link) => {
    const anchor = document.createElement('a');
    anchor.href = link.url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.append(Object.assign(document.createElement('strong'), { textContent: link.name }));
    if (link.note) {
      anchor.append(Object.assign(document.createElement('small'), { textContent: link.note }));
    }
    const mark = document.createElement('span');
    mark.textContent = '↗';
    mark.setAttribute('aria-hidden', 'true');
    anchor.append(mark);
    return anchor;
  }));
}

try {
  const links = await readJson(new URL('../data/', import.meta.url), 'links.json', {
    swr: true,
    onUpdate: (fresh) => {
      if (Array.isArray(fresh)) renderLinks(fresh);
    },
  });
  renderLinks(links);
} catch {
  list.textContent = '链接清单读取失败，请刷新重试。';
}
