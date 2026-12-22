// 表情包 Canvas 2D 渲染器（仅运行在浏览器环境）
//
// 支持三种底图来源：
// 1. 用户自定义上传的空白气泡底图（优先）
// 2. 内置 Q 版空白气泡底图（meme/assets/bases/manifest.json 登记的学生）
// 3. 通用手绘气泡兜底模板（自动绘制手绘粗黑边纯白气泡 + 爱心 + 官方立绘/本地头像，保证 100% 可导出无跨域污染）

import {
  computeBubbleLayout,
  detectBubbleInteriorMask,
  getStudentGiftLayers,
} from './core.mjs';

const ASSETS_BASE = new URL('assets/', import.meta.url);
const DATA_BASE = new URL('../data/', import.meta.url);
const SCHALE_PORTRAIT_TPL = 'https://schaledb.com/images/student/portrait/{id}.webp';

const imageCache = new Map();

function loadImage(src, { crossOrigin = null } = {}) {
  const cacheable = !String(src).startsWith('blob:');
  const cacheKey = `${crossOrigin || ''}|${src}`;
  if (cacheable && imageCache.has(cacheKey)) return imageCache.get(cacheKey);
  const promise = new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => {
      if (cacheable) imageCache.delete(cacheKey);
      reject(new Error(`加载图片失败：${src}`));
    };
    img.src = src;
  });
  if (cacheable) imageCache.set(cacheKey, promise);
  return promise;
}

async function tryLoadExternalPortrait(studentId) {
  const url = SCHALE_PORTRAIT_TPL.replace('{id}', String(studentId));
  try {
    return await loadImage(url, { crossOrigin: 'anonymous' });
  } catch {
    return null;
  }
}

function drawFitted(ctx, img, cx, cy, maxW, maxH) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.min(maxW / iw, maxH / ih);
  const dw = Math.max(1, Math.round(iw * scale));
  const dh = Math.max(1, Math.round(ih * scale));
  ctx.drawImage(img, Math.round(cx - dw / 2), Math.round(cy - dh / 2), dw, dh);
}

function drawHeart(ctx, cx, cy, size, rotateRad, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotateRad);
  ctx.fillStyle = color;
  ctx.beginPath();
  const s = size;
  ctx.moveTo(0, s * 0.35);
  ctx.bezierCurveTo(-s * 0.65, -s * 0.15, -s * 0.65, -s * 0.78, 0, -s * 0.32);
  ctx.bezierCurveTo(s * 0.65, -s * 0.78, s * 0.65, -s * 0.15, 0, s * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** 绘制通用手绘气泡底图（1024×1024），并在右下方绘制角色立绘或本地头像卡片。 */
async function drawFallbackBase(ctx, width, height, student, avatarsMeta) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // 1. 尝试绘制右下方角色立绘（优先在线 CORS 安全立绘，离线或受限时自动回退到本地头像卡）
  const portrait = await tryLoadExternalPortrait(student.id);
  if (portrait) {
    const pw = portrait.naturalWidth;
    const ph = portrait.naturalHeight;
    // SchaleDB 立绘为全身竖图（高宽比约 2:1），放大后取上半身贴合右下区域更醒目
    const targetH = height * 1.18;
    const scale = targetH / ph;
    const dw = pw * scale;
    const dh = ph * scale;
    const dx = width * 0.62 - dw / 2;
    const dy = height * 0.40;
    ctx.save();
    ctx.drawImage(portrait, dx, dy, dw, dh);
    ctx.restore();
  } else if (avatarsMeta?.idx?.[String(student.id)] != null) {
    const sheet = await loadImage(new URL('usage-avatars.webp', DATA_BASE).href);
    const tileIdx = avatarsMeta.idx[String(student.id)];
    const cols = avatarsMeta.cols;
    const tileSize = avatarsMeta.size;
    const sx = (tileIdx % cols) * tileSize;
    const sy = Math.floor(tileIdx / cols) * tileSize;

    // 圆形柔边徽章框，避免 64px 头像放大失真
    const cx = width * 0.63;
    const cy = height * 0.71;
    const radius = width * 0.18;

    ctx.save();
    ctx.fillStyle = '#edf5fe';
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#2d2422';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sheet, sx, sy, tileSize, tileSize, cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();
  }

  // 2. 左下角标志性双粉红小爱心（与 style_ref 呼应）
  drawHeart(ctx, width * 0.145, height * 0.695, width * 0.095, -0.22, '#ff7d93');
  drawHeart(ctx, width * 0.215, height * 0.755, width * 0.062, -0.08, '#ff94a7');

  // 3. 右下角学生铭牌小胶囊（清晰标注角色名）
  const label = String(student?.name ?? '');
  if (label) {
    ctx.save();
    ctx.font = '700 32px "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif';
    const textW = ctx.measureText(label).width;
    const padX = 28;
    const pillW = Math.min(width * 0.44, textW + padX * 2);
    const pillH = 56;
    const px = width * 0.14;
    const py = height * 0.875;
    ctx.fillStyle = '#ffffffeb';
    ctx.strokeStyle = '#2d2422';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.roundRect(px, py, pillW, pillH, 28);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#241d1c';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px + pillW / 2, py + pillH / 2 + 1, pillW - 24);
    ctx.restore();
  }

  // 4. 手绘感粗黑边纯白大气泡（位于画面上方，留出底部宽腹空间与指向人物的尖角）
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#241d1c';
  ctx.lineWidth = Math.round(width * 0.012);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const w = width;
  const h = height;
  ctx.beginPath();
  // 从左边缘偏下起笔，沿右上、右下包出饱满气泡，在底部约 32% 处向下伸出尖角
  ctx.moveTo(-w * 0.02, h * 0.36);
  ctx.bezierCurveTo(-w * 0.03, h * 0.06, w * 0.06, -h * 0.02, w * 0.44, -h * 0.02);
  ctx.bezierCurveTo(w * 0.85, -h * 0.02, w * 0.96, h * 0.07, w * 0.955, h * 0.24);
  ctx.bezierCurveTo(w * 0.95, h * 0.42, w * 0.72, h * 0.455, w * 0.39, h * 0.455);
  // 气泡指向尖角
  ctx.quadraticCurveTo(w * 0.36, h * 0.50, w * 0.395, h * 0.545);
  ctx.quadraticCurveTo(w * 0.30, h * 0.515, w * 0.285, h * 0.455);
  ctx.bezierCurveTo(w * 0.08, h * 0.46, -w * 0.01, h * 0.43, -w * 0.02, h * 0.36);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * 合成学生好感礼物图到 Canvas 并返回 { canvas, blob, layers, mode }。
 */
export async function renderGiftCard({
  student,
  items,
  builtInBases = {},
  customBaseUrl = null,
  avatarsMeta = null,
}) {
  const layers = getStudentGiftLayers(student, items);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let mode = 'fallback';

  if (customBaseUrl) {
    const baseImg = await loadImage(customBaseUrl);
    canvas.width = baseImg.naturalWidth || baseImg.width;
    canvas.height = baseImg.naturalHeight || baseImg.height;
    ctx.drawImage(baseImg, 0, 0);
    mode = 'custom';
  } else if (builtInBases[String(student.id)]) {
    const baseHref = new URL(`bases/${builtInBases[String(student.id)]}`, ASSETS_BASE).href;
    const baseImg = await loadImage(baseHref);
    canvas.width = baseImg.naturalWidth || baseImg.width;
    canvas.height = baseImg.naturalHeight || baseImg.height;
    ctx.drawImage(baseImg, 0, 0);
    mode = 'builtin';
  } else {
    canvas.width = 1024;
    canvas.height = 1024;
    await drawFallbackBase(ctx, canvas.width, canvas.height, student, avatarsMeta);
    mode = 'fallback';
  }

  // 1. 泛洪识别纯白气泡内廓并计算三层排版
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const mask = detectBubbleInteriorMask(imageData.data, canvas.width, canvas.height);
  const layout = computeBubbleLayout(
    mask,
    canvas.width,
    canvas.height,
    layers.map((layer) => layer.length),
  );

  // 2. 并行加载三组表情、三组等号与该学生命中的所有礼物图标
  const uniqueIcons = [...new Set(layers.flat().map((g) => g.icon).filter(Boolean))];
  const [faces, eqs, giftEntries] = await Promise.all([
    Promise.all([1, 2, 3].map((i) => loadImage(new URL(`face_row${i}.png`, ASSETS_BASE).href))),
    Promise.all([1, 2, 3].map((i) => loadImage(new URL(`eq_row${i}.png`, ASSETS_BASE).href))),
    Promise.all(
      uniqueIcons.map(async (icon) => [
        icon,
        await loadImage(new URL(`gifts/${icon}.webp`, ASSETS_BASE).href),
      ]),
    ),
  ]);
  const giftImgMap = new Map(giftEntries);

  // 3. 依次贴上表情、等号和礼物图标
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  for (let rowIdx = 0; rowIdx < 3; rowIdx += 1) {
    const rowPlan = layout.rows[rowIdx];
    drawFitted(ctx, faces[rowIdx], layout.faceCx, rowPlan.yc, layout.faceSize, layout.faceSize);
    drawFitted(ctx, eqs[rowIdx], layout.eqCx, rowPlan.yc, layout.eqW, layout.eqH);

    const gifts = layers[rowIdx];
    for (let i = 0; i < gifts.length; i += 1) {
      const slot = rowPlan.slots[i];
      const img = giftImgMap.get(gifts[i].icon);
      if (slot && img) {
        drawFitted(ctx, img, slot.cx, slot.cy, slot.maxW, slot.maxH);
      }
    }
  }

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('导出 PNG 图像失败'));
    }, 'image/png');
  });

  return { canvas, blob, layers, mode };
}
