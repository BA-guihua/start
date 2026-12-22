// 表情包生成核心纯逻辑（不依赖 DOM，便于 Node 单元测试）
//
// 包含：
// 1. 子项目注册表（便于后续持续扩展子项目 2、3…）
// 2. 学生搜索与别名匹配（支持中文名、倒装别名如「魔法玲纱」、姓氏/英文名、学生 ID）
// 3. 三层好感礼物计算（规则与 gift/planner.mjs 及 gift-card-generator 完全对齐）
// 4. 空白气泡泛洪识别与自适应单/多行图标排版算法

import { giftExp } from '../gift/planner.mjs';

export const PROJECTS = [
  {
    id: 'gift-card',
    index: 1,
    title: '学生好感礼物图',
    subtitle: '自动按三层偏好（😍 / 😆 / 🙂）合成气泡礼物一图流',
    preview: 'assets/preview-gift-card.jpg',
    status: 'ready',
  },
];

/** 归一化搜索词，忽略全半角括号与常见分隔符。 */
export function normalizeQuery(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[（）()\s_\-·・]/g, '');
}

/** 为学生构建中文名、括号倒装别名（如「玲纱（魔法）」->「魔法玲纱」）、姓氏与英文名检索串。 */
export function buildStudentAliases(student) {
  const name = String(student?.name ?? '');
  const search = String(student?.search ?? '');
  const id = String(student?.id ?? '');
  const aliases = [name, id];

  const paren = /^(.+?)[（(](.+?)[）)]$/.exec(name);
  if (paren) {
    const [, base, tag] = paren;
    aliases.push(`${tag}${base}`, `${base}${tag}`);
  }

  for (const part of search.split(/\s+/)) {
    if (!part) continue;
    aliases.push(part);
    if (name) aliases.push(`${part}${name}`);
  }
  return aliases.map(normalizeQuery).filter(Boolean);
}

const studentAliasCache = new WeakMap();

function cachedStudentAliases(student) {
  if (!student || typeof student !== 'object') return buildStudentAliases(student);
  let aliases = studentAliasCache.get(student);
  if (!aliases) {
    aliases = buildStudentAliases(student);
    studentAliasCache.set(student, aliases);
  }
  return aliases;
}

/**
 * 按关键词过滤并排序学生列表：
 * - 空搜索时：有内置 Q 版底图的学生排在最前，其余按实装顺序倒序（新学生靠前）
 * - 有搜索词时：精确命中 > 前缀命中 > 包含命中，同档优先有内置底图，再按实装倒序
 */
export function filterStudents(students, query, builtInBases = {}) {
  const qn = normalizeQuery(query);
  const hasBase = (s) => Boolean(builtInBases[String(s.id)]);

  if (!qn) {
    return [...students].sort((a, b) => {
      const ba = hasBase(a) ? 1 : 0;
      const bb = hasBase(b) ? 1 : 0;
      if (ba !== bb) return bb - ba;
      return (Number(b.order) || 0) - (Number(a.order) || 0);
    });
  }

  const scored = [];
  for (const student of students) {
    const aliases = cachedStudentAliases(student);
    let rank = 0;
    for (const alias of aliases) {
      if (alias === qn) {
        rank = Math.max(rank, 3);
      } else if (alias.startsWith(qn)) {
        rank = Math.max(rank, 2);
      } else if (alias.includes(qn)) {
        rank = Math.max(rank, 1);
      }
    }
    if (rank > 0) scored.push({ student, rank });
  }

  scored.sort((a, b) => (
    b.rank - a.rank
    || (hasBase(b.student) ? 1 : 0) - (hasBase(a.student) ? 1 : 0)
    || (Number(b.student.order) || 0) - (Number(a.student.order) || 0)
  ));
  return scored.map((item) => item.student);
}

/**
 * 计算学生的三层偏好礼物（与 generate_gift_card.py 完全一致）：
 * - layer1 (😍): +240 紫礼（SSR）与 +80 金礼（SR）
 * - layer2 (😆): +180 紫礼（SSR，按 ID 升序）在前，+60 金礼（SR，按 ID 升序）在后
 * - layer3 (🙂): +40 金礼（SR，按 ID 升序）
 * 过滤掉 id >= 5900 的花束等通用道具。
 */
export function getStudentGiftLayers(student, items) {
  const layer1 = [];
  const layer2Ssr = [];
  const layer2Sr = [];
  const layer3 = [];

  for (const item of items) {
    if (!item || Number(item.id) >= 5900) continue;
    const exp = giftExp(student, item);
    if (item.rarity === 'SSR') {
      if (exp >= 240) layer1.push(item);
      else if (exp === 180) layer2Ssr.push(item);
    } else if (item.rarity === 'SR') {
      if (exp >= 80) layer1.push(item);
      else if (exp === 60) layer2Sr.push(item);
      else if (exp === 40) layer3.push(item);
    }
  }

  const byId = (a, b) => Number(a.id) - Number(b.id);
  layer1.sort(byId);
  layer2Ssr.sort(byId);
  layer2Sr.sort(byId);
  layer3.sort(byId);

  return [layer1, [...layer2Ssr, ...layer2Sr], layer3];
}

/**
 * 从气泡常见中心种子点做非递归泛洪填充，识别底图纯白气泡内轮廓（R/G/B > 235）。
 * 返回长度为 width * height 的 Uint8Array（1 表示气泡内部）。
 */
export function detectBubbleInteriorMask(rgba, width, height) {
  const total = width * height;
  const isWhite = (idx) => {
    const p = idx * 4;
    return rgba[p] > 235 && rgba[p + 1] > 235 && rgba[p + 2] > 235;
  };

  const seeds = [
    [0.20, 0.35],
    [0.18, 0.45],
    [0.15, 0.30],
    [0.25, 0.50],
  ];
  let seed = -1;
  for (const [syPct, sxPct] of seeds) {
    const sy = Math.floor(height * syPct);
    const sx = Math.floor(width * sxPct);
    const idx = sy * width + sx;
    if (sy >= 0 && sy < height && sx >= 0 && sx < width && isWhite(idx)) {
      seed = idx;
      break;
    }
  }
  if (seed < 0) {
    throw new Error('未能识别底图中的空白气泡区域，请确认气泡内部为纯白色。');
  }

  const visited = new Uint8Array(total);
  const stack = new Int32Array(total);
  let top = 0;
  visited[seed] = 1;
  stack[top++] = seed;

  while (top > 0) {
    const cur = stack[--top];
    const x = cur % width;
    const y = (cur - x) / width;

    if (y + 1 < height) {
      const n = cur + width;
      if (!visited[n] && isWhite(n)) {
        visited[n] = 1;
        stack[top++] = n;
      }
    }
    if (y - 1 >= 0) {
      const n = cur - width;
      if (!visited[n] && isWhite(n)) {
        visited[n] = 1;
        stack[top++] = n;
      }
    }
    if (x + 1 < width) {
      const n = cur + 1;
      if (!visited[n] && isWhite(n)) {
        visited[n] = 1;
        stack[top++] = n;
      }
    }
    if (x - 1 >= 0) {
      const n = cur - 1;
      if (!visited[n] && isWhite(n)) {
        visited[n] = 1;
        stack[top++] = n;
      }
    }
  }

  return visited;
}

/** 计算纵坐标区间 [yCenter - halfH, yCenter + halfH] 在气泡内的安全水平范围 [left, right]。 */
export function rowSafeXRange(mask, width, height, yCenter, halfH, margin = 24) {
  const y0 = Math.max(0, Math.round(yCenter - halfH));
  const y1 = Math.min(height - 1, Math.round(yCenter + halfH));
  let leftMax = 0;
  let rightMin = width - 1;

  for (let y = y0; y <= y1; y += 1) {
    const rowOff = y * width;
    let left = -1;
    for (let x = 0; x < width; x += 1) {
      if (mask[rowOff + x]) {
        left = x;
        break;
      }
    }
    if (left < 0) continue;
    let right = left;
    for (let x = width - 1; x >= left; x -= 1) {
      if (mask[rowOff + x]) {
        right = x;
        break;
      }
    }
    if (left > leftMax) leftMax = left;
    if (right < rightMin) rightMin = right;
  }
  return [leftMax + margin, rightMin - margin];
}

/** 按各子行可用宽度切分 n 个物品，最大化统一图标槽宽（支持 1/2/3 行）。 */
export function splitItemsByWidth(n, widths, gapX = 6) {
  const k = widths.length;
  if (k <= 1 || n <= 1) return [n];

  let bestCounts = null;
  let bestSlot = -1;

  if (k === 2) {
    for (let c1 = 1; c1 < n; c1 += 1) {
      const c2 = n - c1;
      const slot = Math.min(
        (widths[0] - gapX * (c1 - 1)) / c1,
        (widths[1] - gapX * (c2 - 1)) / c2,
      );
      if (slot > bestSlot) {
        bestSlot = slot;
        bestCounts = [c1, c2];
      }
    }
    return bestCounts ?? [n];
  }

  if (n < 3) return [n];
  for (let c1 = 1; c1 < n - 1; c1 += 1) {
    for (let c2 = 1; c2 < n - c1; c2 += 1) {
      const c3 = n - c1 - c2;
      const slot = Math.min(
        (widths[0] - gapX * (c1 - 1)) / c1,
        (widths[1] - gapX * (c2 - 1)) / c2,
        (widths[2] - gapX * (c3 - 1)) / c3,
      );
      if (slot > bestSlot) {
        bestSlot = slot;
        bestCounts = [c1, c2, c3];
      }
    }
  }
  return bestCounts ?? [n];
}

function resolveBandMetrics(scale, bubbleBottom, l3Heavy) {
  if (!l3Heavy) {
    return {
      rowBandsY: [
        [Math.round(14 * scale), Math.round(134 * scale)],
        [Math.round(142 * scale), Math.round(262 * scale)],
        [Math.round(270 * scale), Math.round(390 * scale)],
      ],
      faceSize: Math.round(120 * scale),
      eqW: Math.round(56 * scale),
      eqH: Math.round(42 * scale),
      defaultSlotW: Math.round(146 * scale),
      defaultSlotH: Math.round(126 * scale),
    };
  }
  const topPad = Math.round(10 * scale);
  const r1H = Math.round(102 * scale);
  const r2H = Math.round(102 * scale);
  const gapY = Math.round(6 * scale);
  const r1Y0 = topPad;
  const r1Y1 = topPad + r1H;
  const r2Y0 = r1Y1 + gapY;
  const r2Y1 = r2Y0 + r2H;
  const r3Y0 = r2Y1 + gapY;
  const r3Y1 = Math.min(Math.round(396 * scale), bubbleBottom - Math.round(26 * scale));
  return {
    rowBandsY: [
      [r1Y0, r1Y1],
      [r2Y0, r2Y1],
      [r3Y0, Math.max(r3Y0 + Math.round(60 * scale), r3Y1)],
    ],
    faceSize: Math.round(102 * scale),
    eqW: Math.round(50 * scale),
    eqH: Math.round(38 * scale),
    defaultSlotW: Math.round(122 * scale),
    defaultSlotH: Math.round(102 * scale),
  };
}

function layoutRowSlots({
  mask, width, height, y0, y1, count, scale, giftStartX, defaultSlotW, defaultSlotH,
}) {
  const yc = Math.floor((y0 + y1) / 2);
  if (count === 0) return { yc, slots: [] };

  const bandH = y1 - y0;
  const maxSubrows = count <= 5 ? 1 : (count <= 18 ? 2 : 3);
  let bestPlan = null;

  for (let numSr = 1; numSr <= maxSubrows; numSr += 1) {
    if (numSr > count) continue;
    const gapX = Math.max(5, Math.round((numSr === 1 ? 14 : 6) * scale));
    const subGapY = numSr > 1 ? Math.round(6 * scale) : 0;
    const maxSubH = (bandH - subGapY * (numSr - 1)) / numSr;
    const candHs = numSr === 1
      ? [maxSubH]
      : [1.0, 0.90, 0.82, 0.74].map((f) => maxSubH * f);

    for (const subH of candHs) {
      const totalH = subH * numSr + subGapY * (numSr - 1);
      const startY = y0 + (bandH - totalH) * (numSr > 1 ? 0.25 : 0.5);
      const subYcs = [];
      const subAvailWs = [];

      for (let i = 0; i < numSr; i += 1) {
        const syc = Math.round(startY + subH * (i + 0.5) + subGapY * i);
        subYcs.push(syc);
        const [, srRight] = rowSafeXRange(mask, width, height, syc, Math.floor(subH * 0.44), Math.round(20 * scale));
        subAvailWs.push(Math.max(80, srRight - giftStartX));
      }

      const counts = splitItemsByWidth(count, subAvailWs, gapX);
      let minW = defaultSlotW;
      for (let i = 0; i < counts.length; i += 1) {
        const c = counts[i];
        const avail = (subAvailWs[i] - gapX * Math.max(0, c - 1)) / c;
        if (avail < minW) minW = avail;
      }
      const maxSlotH = Math.min(defaultSlotH, subH);
      const effSize = Math.min(minW, maxSlotH);

      if (!bestPlan || effSize > bestPlan.effSize) {
        bestPlan = {
          subYcs,
          counts,
          slotW: Math.max(12, Math.floor(minW)),
          slotH: Math.max(12, Math.floor(maxSlotH)),
          gapX,
          effSize,
        };
      }
    }
  }

  const slots = [];
  for (let srI = 0; srI < bestPlan.counts.length; srI += 1) {
    const syc = bestPlan.subYcs[srI];
    let curX = giftStartX;
    for (let j = 0; j < bestPlan.counts[srI]; j += 1) {
      slots.push({
        cx: curX + Math.floor(bestPlan.slotW / 2),
        cy: syc,
        maxW: bestPlan.slotW,
        maxH: bestPlan.slotH,
      });
      curX += bestPlan.slotW + bestPlan.gapX;
    }
  }
  return { yc, slots };
}

/**
 * 依据气泡内廓与三层礼物数量，计算表情、等号及每层每件礼物的精确排版坐标。
 */
export function computeBubbleLayout(mask, width, height, layerCounts) {
  const sampleX = Math.floor(width * 0.40);
  let bubbleBottom = Math.floor(height * 0.44);
  for (let y = height - 1; y >= 0; y -= 1) {
    if (mask[y * width + sampleX]) {
      bubbleBottom = y;
      break;
    }
  }

  const scale = width / 960;
  const faceCx = Math.round(124 * scale);
  const eqCx = Math.round(214 * scale);
  const giftStartX = Math.round(262 * scale);
  const metrics = resolveBandMetrics(scale, bubbleBottom, (layerCounts[2] || 0) > 5);

  const rows = metrics.rowBandsY.map(([y0, y1], rowIdx) => layoutRowSlots({
    mask,
    width,
    height,
    y0,
    y1,
    count: layerCounts[rowIdx] || 0,
    scale,
    giftStartX,
    defaultSlotW: metrics.defaultSlotW,
    defaultSlotH: metrics.defaultSlotH,
  }));

  return {
    faceCx,
    eqCx,
    faceSize: metrics.faceSize,
    eqW: metrics.eqW,
    eqH: metrics.eqH,
    rows,
  };
}

/** 生成安全的导出文件名，如 10140_胡桃_礼物图.png。 */
export function outputFilename(student, suffix = '礼物图') {
  const safeName = String(student?.name ?? 'student').replace(/[\\/:*?"<>|]/g, '_');
  return `${student?.id ?? 'ba'}_${safeName}_${suffix}.png`;
}
