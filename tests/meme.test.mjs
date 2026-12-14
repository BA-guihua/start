import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import {
  PROJECTS,
  buildStudentAliases,
  computeBubbleLayout,
  detectBubbleInteriorMask,
  filterStudents,
  getStudentGiftLayers,
  normalizeQuery,
  outputFilename,
  rowSafeXRange,
  splitItemsByWidth,
} from '../meme/core.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = async (rel) => JSON.parse(await readFile(join(root, rel), 'utf8'));

const [studentsData, itemsData, manifestData, navJs, memeHtml] = await Promise.all([
  readJson('data/gift-students.json'),
  readJson('data/gift-items.json'),
  readJson('meme/assets/bases/manifest.json'),
  readFile(join(root, 'assets/nav.js'), 'utf8'),
  readFile(join(root, 'meme/index.html'), 'utf8'),
]);

const students = studentsData.students;
const items = itemsData.items;
const bases = manifestData.bases;

test('子项目注册表与页面结构、导航、内置底图资源完整', () => {
  assert.ok(PROJECTS.length >= 1);
  assert.equal(PROJECTS[0].id, 'gift-card');
  assert.ok(existsSync(join(root, 'meme', PROJECTS[0].preview)), '缺少子项目 1 效果图');
  assert.match(navJs, /path:\s*'meme\/'/);
  assert.match(memeHtml, /id="studentTrigger"/);
  assert.match(memeHtml, /id="studentSearch"/);
  assert.match(memeHtml, /id="generateBtn"/);
  assert.match(memeHtml, /id="outputSection"/);
  assert.match(memeHtml, /id="copyBtn"/);
  assert.match(memeHtml, /id="downloadBtn"/);

  for (const [sid, file] of Object.entries(bases)) {
    assert.ok(existsSync(join(root, 'meme/assets/bases', file)), `缺少内置底图：${sid} -> ${file}`);
  }
  for (const name of ['face_row1.png', 'face_row2.png', 'face_row3.png', 'eq_row1.png', 'eq_row2.png', 'eq_row3.png']) {
    assert.ok(existsSync(join(root, 'meme/assets', name)), `缺少模板素材：${name}`);
  }
});

test('学生搜索支持中文名、倒装别名、英文名与 ID，空搜索优先置顶内置 Q 版底图学生', () => {
  assert.equal(normalizeQuery('玲纱（魔法）'), '玲纱魔法');

  const topDefault = filterStudents(students, '', bases);
  assert.equal(topDefault.length, students.length);
  const topIds = topDefault.slice(0, Object.keys(bases).length).map((s) => String(s.id));
  for (const sid of Object.keys(bases)) {
    assert.ok(topIds.includes(sid), `默认列表顶部应包含内置底图学生 ${sid}`);
  }

  const byAlias = filterStudents(students, '魔法玲纱', bases);
  assert.equal(byAlias[0]?.id, 20051);

  const byId = filterStudents(students, '10140', bases);
  assert.equal(byId[0]?.name, '胡桃');

  const byEn = filterStudents(students, 'kurumi', bases);
  assert.equal(byEn[0]?.id, 10140);

  const aliases = buildStudentAliases(byAlias[0]);
  assert.ok(aliases.includes('魔法玲纱'));
});

test('三层好感礼物计算与全量礼物图标资源完备', () => {
  const kurumi = students.find((s) => s.id === 10140);
  const [l1, l2, l3] = getStudentGiftLayers(kurumi, items);
  assert.deepEqual(l1.map((g) => g.id), [5112]);
  assert.deepEqual(l2.map((g) => g.id), [5006]);
  assert.deepEqual(l3.map((g) => g.id), [5007, 5012, 5020]);

  const reisaMag = students.find((s) => s.id === 20051);
  const [r1, r2, r3] = getStudentGiftLayers(reisaMag, items);
  assert.equal(r1.length, 1);
  assert.equal(r2.length, 3);
  assert.equal(r3.length, 16);

  // 确认不混入 id >= 5900 的花束，且所有命中的图标都已预置在 meme/assets/gifts/
  const usedIcons = new Set();
  for (const student of students) {
    const layers = getStudentGiftLayers(student, items);
    for (const g of layers.flat()) {
      assert.ok(g.id < 5900, `不应包含通用花束：${g.id}`);
      usedIcons.add(g.icon);
    }
  }
  for (const icon of usedIcons) {
    assert.ok(existsSync(join(root, 'meme/assets/gifts', `${icon}.webp`)), `缺少礼物图标：${icon}.webp`);
  }
});

/** 构造带黑色椭圆气泡外框与纯白内部区域的合成底图 RGBA 缓冲。 */
function makeSyntheticBubble(width = 480, height = 480) {
  const rgba = new Uint8Array(width * height * 4);
  // 背景填充浅灰（非纯白），气泡内部填纯白，边缘留黑线
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const nx = (x - width * 0.45) / (width * 0.46);
      const ny = (y - height * 0.21) / (height * 0.20);
      const d2 = nx * nx + ny * ny;
      if (d2 <= 0.92) {
        rgba[idx] = 255;
        rgba[idx + 1] = 255;
        rgba[idx + 2] = 255;
      } else if (d2 <= 1.04) {
        rgba[idx] = 25;
        rgba[idx + 1] = 20;
        rgba[idx + 2] = 20;
      } else {
        rgba[idx] = 210;
        rgba[idx + 1] = 220;
        rgba[idx + 2] = 230;
      }
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

test('空白气泡泛洪识别与自适应单/多行排版算法正确', () => {
  const w = 480;
  const h = 480;
  const rgba = makeSyntheticBubble(w, h);
  const mask = detectBubbleInteriorMask(rgba, w, h);

  // 中心应在气泡内，角落应在气泡外
  assert.equal(mask[Math.floor(h * 0.20) * w + Math.floor(w * 0.35)], 1);
  assert.equal(mask[(h - 1) * w + (w - 1)], 0);

  const [lx, rx] = rowSafeXRange(mask, w, h, Math.floor(h * 0.20), 10, 10);
  assert.ok(rx > lx + 100);

  // 常规三层（≤5 件/层）
  const normal = computeBubbleLayout(mask, w, h, [1, 1, 3]);
  assert.equal(normal.rows.length, 3);
  assert.equal(normal.rows[0].slots.length, 1);
  assert.equal(normal.rows[2].slots.length, 3);
  // 第三层 3 件排成同一水平行
  assert.equal(normal.rows[2].slots[0].cy, normal.rows[2].slots[2].cy);

  // 多礼物层（16 件，自动折为多子行）
  const heavy = computeBubbleLayout(mask, w, h, [1, 3, 16]);
  assert.equal(heavy.rows[2].slots.length, 16);
  const distinctYs = new Set(heavy.rows[2].slots.map((s) => s.cy));
  assert.ok(distinctYs.size >= 2, '16 件礼物应自动折成多行排版');

  // 无纯白气泡应报错
  const dark = new Uint8Array(w * h * 4);
  assert.throws(() => detectBubbleInteriorMask(dark, w, h), /未能识别底图中的空白气泡区域/);
});

test('splitItemsByWidth 与 outputFilename 边界表现正确', () => {
  assert.deepEqual(splitItemsByWidth(10, [600, 400], 6), [6, 4]);
  assert.deepEqual(splitItemsByWidth(3, [500], 6), [3]);
  assert.equal(outputFilename({ id: 10140, name: '胡桃' }), '10140_胡桃_礼物图.png');
  assert.equal(outputFilename({ id: 10100, name: '白子*恐怖' }), '10100_白子_恐怖_礼物图.png');
});
