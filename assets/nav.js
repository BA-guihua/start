const root = new URL('../', import.meta.url);

const pages = [
  { path: '', label: '首页' },
  { path: 'calendar/', label: '日服日历' },
  { path: 'gift/', label: '好感规划' },
  { path: 'usage/', label: '出场率查询' },
  { path: 'plugins/', label: '插件下载' },
];

for (const header of document.querySelectorAll('[data-nav]')) {
  const inner = document.createElement('div');
  inner.className = 'site-header-inner';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = root.href;
  const monogram = document.createElement('span');
  monogram.className = 'monogram';
  monogram.textContent = 'BA';
  const title = document.createElement('span');
  title.textContent = '蔚蓝档案 小工具合集';
  brand.append(monogram, title);

  const nav = document.createElement('nav');
  nav.className = 'site-nav';
  nav.setAttribute('aria-label', '站点导航');

  for (const page of pages) {
    const target = new URL(page.path, root);
    const link = document.createElement('a');
    link.href = target.href;
    link.textContent = page.label;
    const current = page.path === ''
      ? location.pathname === target.pathname || location.pathname === `${target.pathname}index.html`
      : location.pathname.startsWith(target.pathname);
    if (current) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }

  inner.append(brand, nav);
  header.replaceChildren(inner);
}
