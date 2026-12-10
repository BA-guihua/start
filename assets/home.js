const list = document.querySelector('#quickLinks');

try {
  const response = await fetch(new URL('../data/links.json', import.meta.url));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const links = await response.json();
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
} catch {
  list.textContent = '链接清单读取失败，请刷新重试。';
}
