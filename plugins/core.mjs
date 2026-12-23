// 插件下载页纯函数逻辑（无 DOM 依赖，便于 Node 单元测试）

const SHA256_RE = /^[0-9a-f]{64}$/i;

export function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '未知大小';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function shortHash(sha256, head = 12) {
  if (typeof sha256 !== 'string' || !sha256.trim()) return '';
  const clean = sha256.trim().toLowerCase();
  if (clean.length <= head) return clean;
  return `${clean.slice(0, head)}…`;
}

function isHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isValidPlugin(item) {
  if (!item || typeof item !== 'object') return false;
  const requiredStrings = ['id', 'name', 'version', 'fileName'];
  for (const key of requiredStrings) {
    if (typeof item[key] !== 'string' || !item[key].trim()) return false;
  }
  if (!isHttpsUrl(item.downloadUrl)) return false;
  if (!Number.isFinite(Number(item.sizeBytes)) || Number(item.sizeBytes) <= 0) return false;
  if (typeof item.sha256 !== 'string' || !SHA256_RE.test(item.sha256.trim())) return false;
  if (!Array.isArray(item.highlights) || item.highlights.length === 0) return false;
  if (!Array.isArray(item.usageSteps) || item.usageSteps.length === 0) return false;
  return true;
}
