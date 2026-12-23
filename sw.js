/* 蔚蓝档案小工具合集 · 分层持久化缓存 Service Worker
 *
 * 目的：突破 GitHub Pages 默认 Cache-Control: max-age=600（10 分钟）上限，
 * 让头图、礼物图标、离线 OCR 库、页面外壳与头像雪碧图在隔数小时/数天后仍能秒开，
 * 同时保持 3 天一次的数据同步与手动「刷新」按钮正常工作。
 *
 * 分层策略：
 * - static（Cache-First）：长期不变的图片/图标/离线第三方库/模板（命中即 0 网络请求）
 * - shell（Stale-While-Revalidate）：HTML/CSS/JS/MJS 与 data/usage-avatars.webp
 *   （先秒开本地缓存，后台静默按 ETag 校验增量更新）
 * - bypass（不拦截）：data/*.json（交由 assets/data.mjs 的 ba-nav-data-v1 独立管理）、
 *   带 ?t= 或 cache: 'no-store' 的手动刷新、sw.js 本身、跨源与非 GET 请求。
 */

const STATIC_CACHE = 'ba-nav-static-v1';
const SHELL_CACHE = 'ba-nav-shell-v1';
const MANAGED_PREFIX = /^ba-nav-(static|shell)-/;

const PRECACHE_PATHS = [
  '',
  'index.html',
  'assets/base.css',
  'assets/home.css',
  'assets/nav.js',
  'assets/data.mjs',
  'assets/hero.jpg',
  'assets/hero.svg',
];

const STATIC_EXT_RE = /\.(?:jpe?g|png|webp|svg|ico|wasm|gz|woff2?|xlsx)$/i;
const SHELL_EXT_RE = /\.(?:html|css|m?js)$/i;

function getScopeUrl(scopeHref) {
  const base = scopeHref || (self.registration && self.registration.scope) || self.location.href;
  return new URL('./', base);
}

function classifyRequest(request, scopeHref) {
  if (!request || request.method !== 'GET') return 'bypass';

  let scopeUrl;
  let url;
  try {
    scopeUrl = getScopeUrl(scopeHref);
    url = new URL(request.url);
  } catch {
    return 'bypass';
  }

  if (url.origin !== scopeUrl.origin) return 'bypass';
  if (!url.pathname.startsWith(scopeUrl.pathname)) return 'bypass';
  if (url.searchParams.has('t') || request.cache === 'no-store') return 'bypass';

  const relPath = url.pathname.slice(scopeUrl.pathname.length);
  if (relPath === 'sw.js') return 'bypass';
  if (relPath.startsWith('data/') && relPath.endsWith('.json')) return 'bypass';

  if (relPath !== 'data/usage-avatars.webp') {
    if (relPath.startsWith('gift/vendor/') || relPath.startsWith('usage/excel/vendor/')) {
      return 'static';
    }
    if (STATIC_EXT_RE.test(relPath)) return 'static';
  }

  if (
    request.mode === 'navigate'
    || relPath === ''
    || relPath.endsWith('/')
    || SHELL_EXT_RE.test(relPath)
    || relPath === 'data/usage-avatars.webp'
  ) {
    return 'shell';
  }

  return 'bypass';
}

function isCacheableResponse(response) {
  return Boolean(response && response.status === 200 && response.type === 'basic');
}

function hasSameValidator(prev, next) {
  if (!prev || !next || !prev.headers || !next.headers) return false;
  const prevEtag = prev.headers.get('etag');
  const nextEtag = next.headers.get('etag');
  if (prevEtag && nextEtag) return prevEtag === nextEtag;

  const prevModified = prev.headers.get('last-modified');
  const nextModified = next.headers.get('last-modified');
  const prevLen = prev.headers.get('content-length');
  const nextLen = next.headers.get('content-length');
  if (prevModified && nextModified && prevLen && nextLen) {
    return prevModified === nextModified && prevLen === nextLen;
  }
  return false;
}

async function handleStaticRequest(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    await cache.put(request, response.clone());
  }
  return response;
}

async function revalidateShell(cache, request, cached) {
  try {
    const response = await fetch(request);
    if (!isCacheableResponse(response)) return;
    if (cached && hasSameValidator(cached, response)) return;
    await cache.put(request, response.clone());
  } catch {
    // 后台静默校验失败时保留现有缓存视图。
  }
}

async function handleShellRequest(request, event) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    const task = revalidateShell(cache, request, cached);
    if (event && typeof event.waitUntil === 'function') event.waitUntil(task);
    return cached;
  }

  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    await cache.put(request, response.clone());
  }
  return response;
}

async function precacheCore() {
  const scopeUrl = getScopeUrl();
  const [staticCache, shellCache] = await Promise.all([
    caches.open(STATIC_CACHE),
    caches.open(SHELL_CACHE),
  ]);

  await Promise.allSettled(
    PRECACHE_PATHS.map(async (relPath) => {
      const targetUrl = new URL(relPath, scopeUrl).href;
      const req = new Request(targetUrl, {
        method: 'GET',
        cache: 'default',
      });
      const response = await fetch(req);
      if (!isCacheableResponse(response)) return;
      const bucket = classifyRequest(req, scopeUrl.href) === 'static' ? staticCache : shellCache;
      await bucket.put(targetUrl, response.clone());
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheCore().then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => MANAGED_PREFIX.test(key) && key !== STATIC_CACHE && key !== SHELL_CACHE)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const strategy = classifyRequest(event.request);
  if (strategy === 'static') {
    event.respondWith(handleStaticRequest(event.request));
  } else if (strategy === 'shell') {
    event.respondWith(handleShellRequest(event.request, event));
  }
});
