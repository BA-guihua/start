// 礼物分配方案 PNG 导出模块（仅运行在浏览器环境）。

import { canvasToPngBlob, downloadBlob } from '../assets/download.mjs';

/**
 * 将当前分配方案渲染为长图 PNG 并触发下载。
 * 返回 true 表示已触发下载，false 表示导出期间方案已变更而取消。
 */
export async function exportPlanPng({
  plan: current,
  isCurrent,
  giftIcon,
  avatarSheet,
  avatarTileSize = 64,
  isPurple,
  giftMeta,
  levelText,
  progressText,
}) {
  const { rows, summary, cap, wide, strategy, noInventory, unused, unusedTitle, emptyUnused } = current;
  const blocks = rows.map((row, index) => ({
    student: row.student,
    title: `${index + 1}. ${row.student.name}   ${levelText(row)}`,
    description: progressText(row),
    items: row.used,
    empty: '本次未分配礼物',
  }));
  blocks.push({ title: unusedTitle, items: unused, empty: emptyUnused });

  const usedGifts = new Map(blocks.flatMap((block) => block.items.map(({ gift }) => [gift.id, gift])));
  const icons = new Map();
  let sheetImage = null;
  const load = async (image, destination, id) => {
    if (!image) return;
    try {
      await image.decode();
      destination.set(id, image);
    } catch {
      /* 图标跨域不可读时退回文字 */
    }
  };
  const loadSheet = async () => {
    if (!avatarSheet?.url) return;
    const image = new Image();
    image.src = avatarSheet.url;
    try {
      await image.decode();
      sheetImage = image;
    } catch {
      /* 雪碧图加载失败时退回首字头像 */
    }
  };
  const pending = [
    ...[...usedGifts.values()].map((gift) => load(giftIcon(gift, true), icons, gift.id)),
    loadSheet(),
  ];
  let timer;
  await Promise.race([
    Promise.all(pending),
    new Promise((resolve) => {
      timer = setTimeout(resolve, 3500);
    }),
  ]);
  clearTimeout(timer);
  if (!isCurrent()) return false;

  const canvas = document.createElement('canvas');
  const width = 960;
  const pad = 44;
  const columns = 3;
  const gap = 8;
  const cardHeight = 42;
  const inset = 18;
  const cardWidth = (width - 2 * (pad + inset) - (columns - 1) * gap) / columns;
  const heights = blocks.map((block) => (block.items.length
    ? 96 + Math.ceil(block.items.length / columns) * (cardHeight + gap)
    : 114));
  canvas.width = width;
  canvas.height = 180 + heights.reduce((sum, height) => sum + height + 12, 0);
  const ctx = canvas.getContext('2d');
  const write = (text, x, y, size, color, bold = false, maxWidth = width - x - pad) => {
    ctx.font = `${bold ? '700 ' : '400 '}${size}px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif`;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, maxWidth);
  };
  const box = (x, y, w, h, radius, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  };

  ctx.fillStyle = '#eaf2fc';
  ctx.fillRect(0, 0, width, canvas.height);
  write('蔚蓝档案 · 礼物分配方案', pad, 61, 38, '#182f4f', true);
  write(summary, pad, 97, 22, '#306fae');
  write(
    `${cap} 级封顶 · ${wide ? (strategy === 'global' ? '全局提升' : '优先提升') : '金礼 60，紫礼 240'}${noInventory ? ' · 按礼物种类推荐' : ''}`,
    pad, 128, 20, '#526d89',
  );
  let y = 151;
  blocks.forEach((block, index) => {
    box(pad, y, width - pad * 2, heights[index], 13, '#fff');
    const x = pad + inset;
    if (block.student) {
      const hit = sheetImage && avatarSheet?.lookup(block.student.id);
      if (hit) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, y + 10, 32, 32, 7);
        ctx.clip();
        ctx.drawImage(
          sheetImage,
          hit.col * avatarTileSize,
          hit.row * avatarTileSize,
          avatarTileSize,
          avatarTileSize,
          x,
          y + 10,
          32,
          32,
        );
        ctx.restore();
      } else {
        box(x, y + 10, 32, 32, 7, '#e2edf8');
        write(block.student.name[0], x + 7, y + 33, 18, '#526d89', true);
      }
    }
    write(block.title, x + (block.student ? 42 : 0), y + 33, 24, '#182f4f', true);
    if (block.description) write(block.description, pad + inset, y + 61, 18, '#526d89');
    if (!block.items.length) write(block.empty, pad + inset, y + (block.description ? 91 : 66), 16, '#526d89');
    block.items.forEach(({ gift, n, exp }, position) => {
      const itemX = pad + inset + (position % columns) * (cardWidth + gap);
      const top = y + 77 + Math.floor(position / columns) * (cardHeight + gap);
      box(itemX, top, cardWidth, cardHeight, 7, isPurple(gift) ? '#f0e9fa' : '#fff0dc');
      const icon = icons.get(gift.id);
      if (icon) ctx.drawImage(icon, itemX + 7, top + 6, 30, 30);
      const offset = icon ? 43 : 10;
      const meta = giftMeta({ n, exp });
      ctx.font = '700 16px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
      const metaWidth = meta ? ctx.measureText(meta).width : 0;
      write(gift.name.replace(/\s+/g, ' '), itemX + offset, top + 27, 16, '#182f4f', true,
        cardWidth - offset - 9 - (meta ? metaWidth + 7 : 0));
      if (meta) write(meta, itemX + cardWidth - 9 - metaWidth, top + 27, 16, '#526d89', true, metaWidth + 1);
    });
    y += heights[index] + 12;
  });

  const blob = await canvasToPngBlob(canvas, 'PNG unavailable');
  if (!isCurrent()) return false;
  downloadBlob(blob, '礼物分配方案.png');
  return true;
}
