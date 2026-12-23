// data/ 快照读取：拼 URL、按需绕过 HTTP 缓存、可选 Cache API SWR 秒开与统一错误文案。
//
// 各页面原先各写一份「fetch + response.ok 判断」，错误文案与缓存策略都不一致
// （有的页永远 no-store，有的页只在点刷新时才穿透缓存）。这里统一成两个函数，
// 纯逻辑、不碰 DOM，可直接在 node:test 里替换 globalThis.fetch / caches 验证。

const CACHE_NAME = 'ba-nav-data-v1';

async function openDataCache(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (typeof globalThis.caches?.open !== 'function') return null;
  try {
    return await globalThis.caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function putJsonCache(cache, key, text) {
  if (!cache) return;
  try {
    const entry = typeof Response === 'function'
      ? new Response(text, { headers: { 'Content-Type': 'application/json; charset=utf-8' } })
      : { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
    await cache.put(key, entry);
  } catch {
    // 配额已满或隐私模式拒绝写入时忽略，不影响本次数据读取。
  }
}

async function parseAndCacheJson(response, cache, cacheKey) {
  if (cache && typeof response.text === 'function') {
    const text = await response.text();
    const data = JSON.parse(text);
    await putJsonCache(cache, cacheKey, text);
    return data;
  }
  return response.json();
}

function revalidateInBackground(url, cache, cacheKey, cachedText, onUpdate) {
  fetch(url)
    .then(async (response) => {
      if (!response.ok || typeof response.text !== 'function') return;
      const freshText = await response.text();
      if (freshText === cachedText) return;
      const freshData = JSON.parse(freshText);
      await putJsonCache(cache, cacheKey, freshText);
      if (typeof onUpdate === 'function') onUpdate(freshData);
    })
    .catch(() => {
      // 后台静默校验失败时保留现有缓存视图，不打扰用户。
    });
}

/**
 * 读 JSON 快照。
 * @param {URL|string} base 数据根路径，如 new URL('../data/', import.meta.url)
 * @param {string} path 相对 base 的路径
 * @param {{bust?: boolean, swr?: boolean, onUpdate?: (data: any) => void}} [options]
 *   - bust 为真时加时间戳并禁用缓存（点「刷新」时用），成功后顺带刷新本地缓存
 *   - swr 为真时优先从 Cache API 秒开返回，并在后台静默校验更新，有新数据时回调 onUpdate
 */
export async function readJson(base, path, { bust = false, swr = false, onUpdate } = {}) {
  const canonicalUrl = new URL(path, base);
  const cacheKey = canonicalUrl.href;

  if (bust) {
    const cache = await openDataCache(canonicalUrl);
    const response = await request(base, path, true);
    return parseAndCacheJson(response, cache, cacheKey);
  }

  if (swr) {
    const cache = await openDataCache(canonicalUrl);
    if (cache) {
      try {
        const cached = await cache.match(cacheKey);
        if (cached && typeof cached.text === 'function') {
          const cachedText = await cached.text();
          const cachedData = JSON.parse(cachedText);
          revalidateInBackground(canonicalUrl, cache, cacheKey, cachedText, onUpdate);
          return cachedData;
        }
      } catch {
        // 缓存读取或解析失败时回退到正常网络请求。
      }
    }
    const response = await request(base, path, false);
    return parseAndCacheJson(response, cache, cacheKey);
  }

  const response = await request(base, path, false);
  return response.json();
}

/** 读二进制资源（Excel 模板、第三方库等）。 */
export async function readBytes(base, path, { bust = false } = {}) {
  const response = await request(base, path, bust);
  return response.arrayBuffer();
}

async function request(base, path, bust) {
  const url = new URL(path, base);
  if (bust) url.searchParams.set('t', String(Date.now()));
  const response = await fetch(url, bust ? { cache: 'no-store' } : undefined);
  if (!response.ok) throw new Error(`读取 ${path} 失败（HTTP ${response.status}）`);
  return response;
}
