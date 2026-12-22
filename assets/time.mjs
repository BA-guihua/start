// 北京时间（UTC+8）格式化工具，纯逻辑、不依赖 DOM 与运行环境的本地时区。

const BEIJING_OFFSET_MS = 8 * 3600 * 1000;

function pad2(value) {
  return String(value).padStart(2, '0');
}

/**
 * 将 ISO 时间字符串格式化为北京时间（精确到分钟）。
 * @param {string|null|undefined} iso
 * @param {{separator?: string, fallback?: string}} [options]
 */
export function formatBeijingTime(iso, { separator = '-', fallback } = {}) {
  if (!iso) return fallback !== undefined ? fallback : '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return fallback !== undefined ? fallback : String(iso);
  }
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = pad2(shifted.getUTCMonth() + 1);
  const day = pad2(shifted.getUTCDate());
  const hour = pad2(shifted.getUTCHours());
  const minute = pad2(shifted.getUTCMinutes());
  return `${year}${separator}${month}${separator}${day} ${hour}:${minute}`;
}
