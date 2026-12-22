// localStorage 安全读写封装：统一吸收隐私模式、配额溢出或坏 JSON 异常。

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readStorageText(key, fallback = null, storage = defaultStorage()) {
  try {
    const value = storage?.getItem(key);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function writeStorageText(key, value, storage = defaultStorage()) {
  try {
    storage?.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

export function readStorageJson(key, fallback = null, storage = defaultStorage()) {
  const raw = readStorageText(key, null, storage);
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeStorageJson(key, value, storage = defaultStorage()) {
  try {
    storage?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
