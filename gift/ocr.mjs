// 礼物背包截图离线识别控制器：管理 Tesseract Worker、特征模板缓存与整图扫描流程。

import { findGiftRows, readGiftQuantity } from './scan.mjs';

let worker = null;
let cachedTemplates = null;

async function getWorker(vendorBase) {
  if (worker) return worker;
  if (!globalThis.Tesseract) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('tesseract.min.js', vendorBase).href;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
  worker = await globalThis.Tesseract.createWorker('eng', 1, {
    workerPath: new URL('worker.min.js', vendorBase).href,
    corePath: new URL('core', vendorBase).href,
    langPath: new URL('lang', vendorBase).href,
    gzip: true,
  });
  await worker.setParameters({ tessedit_char_whitelist: 'xX0123456789', tessedit_pageseg_mode: '7' });
  return worker;
}

async function getTemplates(readTemplates) {
  if (cachedTemplates) return cachedTemplates;
  const raw = await readTemplates();
  cachedTemplates = Object.entries(raw)
    .map(([id, value]) => [id, Uint8Array.from(atob(value), (char) => char.charCodeAt(0))]);
  return cachedTemplates;
}

/**
 * 识别背包截图中的礼物种类与数量。
 * 返回 { status: 'no-cells' | 'no-counts' | 'ok', cellCount, pending }。
 */
export async function scanInventoryScreenshot({
  screenshot,
  vendorBase,
  readTemplates,
  onProgress,
}) {
  let source;
  try {
    source = await createImageBitmap(screenshot);
    const frame = document.createElement('canvas');
    frame.width = source.width;
    frame.height = source.height;
    const frameCtx = frame.getContext('2d', { willReadFrequently: true });
    frameCtx.drawImage(source, 0, 0);

    const templates = await getTemplates(readTemplates);
    const pixels = frameCtx.getImageData(0, 0, frame.width, frame.height);
    const rows = findGiftRows(pixels.data, pixels.width, pixels.height, templates);
    const cells = rows.flatMap((row) => row.cells.map((cell) => ({ ...cell, y: row.y })));
    if (!cells.length) {
      return { status: 'no-cells', cellCount: 0, pending: new Map() };
    }

    const engine = await getWorker(vendorBase);
    const pending = new Map();
    const conflicts = new Set();
    const crop = document.createElement('canvas');
    const cropCtx = crop.getContext('2d');
    for (const [index, cell] of cells.entries()) {
      onProgress?.(index + 1, cells.length);
      const count = await readGiftQuantity(pixels, cell, async (data, width, height) => {
        crop.width = width;
        crop.height = height;
        cropCtx.putImageData(new ImageData(data, width, height), 0, 0);
        return (await engine.recognize(crop)).data;
      });
      if (count === null) continue;
      if (pending.has(cell.id) && pending.get(cell.id) !== count) conflicts.add(cell.id);
      pending.set(cell.id, count);
    }
    for (const id of conflicts) pending.delete(id);
    if (!pending.size) {
      return { status: 'no-counts', cellCount: cells.length, pending };
    }
    return { status: 'ok', cellCount: cells.length, pending };
  } finally {
    source?.close();
  }
}
