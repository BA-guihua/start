// 礼物截图识别：先用图标模板定位礼物格，再裁剪右下角数量交给 OCR。
//
// 两套布局对应两种常见截图：1920 宽的完整窗口截图，以及 773 宽的背包局部截图。
// 礼物格按 5 列排布，图标区域从格顶下方 9 像素开始，采样 16×12 个点做模板比对。

const GRID_COLUMNS = 16;
const GRID_ROWS = 12;
const SAMPLE_STEP_X = 6;
const SAMPLE_STEP_Y = 7;
const ICON_OFFSET_Y = 9;
const CELL_WIDTH = 147;
const CELL_TEXT_OFFSET_X = 27;
const COLUMNS = 5;
const MATCH_THRESHOLD = 28;
const ROW_SPACING = 105;
const LAYOUTS = [
  { width: 1920, originX: 1056, top: 0.233, bottom: 0.827 },
  { width: 773, originX: 43, top: 0, bottom: 1 },
];

const SAMPLE_OFFSETS = Array.from({ length: GRID_COLUMNS * GRID_ROWS }, (_, index) => [
  ((index % GRID_COLUMNS) + 0.5) * SAMPLE_STEP_X,
  ICON_OFFSET_Y + (Math.floor(index / GRID_COLUMNS) + 0.5) * SAMPLE_STEP_Y,
]);

function matchRows(pixels, width, templates, layout) {
  const { scale, origin, top, bottom } = layout;
  const sample = new Uint8Array(GRID_COLUMNS * GRID_ROWS * 3);
  const candidates = [];
  const step = Math.max(1, Math.round(scale * 2));
  for (let y = Math.round(top); y <= bottom - 121 * scale; y += step) {
    const cells = [];
    let score = 0;
    for (let column = 0; column < COLUMNS; column += 1) {
      for (const [index, [dx, dy]] of SAMPLE_OFFSETS.entries()) {
        const at = (Math.floor(y + dy * scale) * width + Math.floor(origin + (column * CELL_WIDTH + dx) * scale)) * 4;
        sample[index * 3] = pixels[at];
        sample[index * 3 + 1] = pixels[at + 1];
        sample[index * 3 + 2] = pixels[at + 2];
      }
      let best = Infinity;
      let id = 0;
      for (const [key, reference] of templates) {
        let error = 0;
        for (let k = 0; k < sample.length; k += 1) {
          error += Math.abs(sample[k] - reference[k]);
          if (error >= best) break;
        }
        if (error < best) {
          best = error;
          id = Number(key);
        }
      }
      const distance = best / sample.length;
      score += Math.min(distance, 45);
      if (distance <= MATCH_THRESHOLD) {
        cells.push({ id, distance, scale, x: origin + (CELL_TEXT_OFFSET_X + column * CELL_WIDTH) * scale });
      }
    }
    if (cells.length >= 2) candidates.push({ y, score, cells });
  }
  const chosen = [];
  for (const row of candidates.sort((a, b) => a.score - b.score)) {
    if (!chosen.some((other) => Math.abs(row.y - other.y) < ROW_SPACING * scale)) chosen.push(row);
  }
  return chosen.sort((a, b) => a.y - b.y);
}

function quality(rows) {
  let total = 0;
  for (const row of rows) for (const cell of row.cells) total += MATCH_THRESHOLD - cell.distance;
  return total;
}

/** 在整张截图里找出所有礼物格；templates 为 [礼物ID, Uint8Array] 数组。 */
export function findGiftRows(pixels, width, height, templates) {
  const results = LAYOUTS.map((definition) => {
    const scale = width / definition.width;
    const layout = {
      scale,
      origin: definition.originX * scale,
      top: height * definition.top,
      bottom: height * definition.bottom,
    };
    return matchRows(pixels, width, templates, layout);
  });
  return results.sort((a, b) => quality(b) - quality(a))[0];
}

function isDark(method, r, g, b) {
  if (method === 1) return Math.max(r, g, b) < 145;
  return r < 120 && g < 138 && b < 155;
}

/**
 * 读取一格右下角的数量。三种裁剪/二值化方案各识别一次，
 * 带 x 前缀且出现两次的结果直接采用，否则要求唯一的高置信度结果。
 * recognize(data, width, height) 需返回 { text, confidence }。
 */
export async function readGiftQuantity(frame, cell, recognize) {
  const votes = new Map();
  for (const method of [0, 1, 2]) {
    const cropWidth = method === 0 ? 70 : 64;
    const cropHeight = 25;
    const left = cell.x + (78 - cropWidth) * cell.scale;
    const top = cell.y + 94 * cell.scale;
    const outputWidth = cropWidth * 4 + 40;
    const outputHeight = cropHeight * 4 + 40;
    const pixels = new Uint8ClampedArray(outputWidth * outputHeight * 4).fill(255);
    const maxX = Math.max(0, frame.width - 1);
    const maxY = Math.max(0, frame.height - 1);
    for (let y = 0; y < cropHeight * 4; y += 1) {
      const sy = Math.max(0, Math.min(maxY, Math.floor(top + (y >> 2) * cell.scale)));
      for (let x = 0; x < cropWidth * 4; x += 1) {
        const sx = Math.max(0, Math.min(maxX, Math.floor(left + (x >> 2) * cell.scale)));
        const source = (sy * frame.width + sx) * 4;
        const target = ((y + 20) * outputWidth + x + 20) * 4;
        const r = frame.data[source];
        const g = frame.data[source + 1];
        const b = frame.data[source + 2];
        if (method === 0) {
          pixels[target] = r;
          pixels[target + 1] = g;
          pixels[target + 2] = b;
          continue;
        }
        if (isDark(method, r, g, b)) pixels.fill(0, target, target + 3);
      }
    }
    const { text, confidence } = await recognize(pixels, outputWidth, outputHeight);
    const match = text.trim().match(/^([xX×]\s*)?(\d{1,6})$/);
    if (!match) continue;
    const count = Number(match[2]);
    const record = votes.get(count) || { votes: 0, prefix: false, confidence: 0 };
    record.votes += 1;
    record.prefix ||= Boolean(match[1]);
    record.confidence = Math.max(record.confidence, confidence);
    votes.set(count, record);
    if (record.votes >= 2 && record.prefix) return count;
  }
  const strong = [...votes].filter(([, record]) => record.prefix && record.confidence >= 85);
  return strong.length === 1 && votes.size === 1 ? strong[0][0] : null;
}
