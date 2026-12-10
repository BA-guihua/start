// data/ 快照读取：拼 URL、按需绕过 HTTP 缓存、统一错误文案。
//
// 各页面原先各写一份「fetch + response.ok 判断」，错误文案与缓存策略都不一致
// （有的页永远 no-store，有的页只在点刷新时才穿透缓存）。这里统一成两个函数，
// 纯逻辑、不碰 DOM，可直接在 node:test 里替换 globalThis.fetch 验证。

/**
 * 读 JSON 快照。
 * @param {URL|string} base 数据根路径，如 new URL('../data/', import.meta.url)
 * @param {string} path 相对 base 的路径
 * @param {{bust?: boolean}} [options] bust 为真时加时间戳并禁用缓存（点「刷新」时用）
 */
export async function readJson(base, path, { bust = false } = {}) {
  const response = await request(base, path, bust);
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
