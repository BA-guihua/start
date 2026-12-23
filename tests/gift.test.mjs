import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { eligible, giftExp, plan, planWithoutInventory } from '../gift/planner.mjs';
import { findGiftRows, readGiftQuantity } from '../gift/scan.mjs';
import { decodePng } from './helpers/png.mjs';

const student = (id, tags) => ({ id, name: `学生${id}`, tags });
const gift = (id, base, rarity, tags) => ({ id, name: `礼物${id}`, base, rarity, icon: '', tags });

const A = student(1, ['x', 'y', 'z']);
const B = student(2, ['x', 'y']);
const gold20 = gift(5000, 20, 'SR', []);
const gold40 = gift(5001, 20, 'SR', ['x']);
const gold60 = gift(5002, 20, 'SR', ['x', 'y']);
const gold80 = gift(5003, 20, 'SR', ['x', 'y', 'z', 'w']);
const purple180 = gift(5100, 60, 'SSR', ['x', 'y']);
const purple240 = gift(5101, 60, 'SSR', ['x', 'y', 'z']);
const bouquet = gift(5999, 20, 'SSR', []);

// 每级 20 经验的简化经验表，方便手算期望值。
const levels = Array.from({ length: 101 }, (_, index) => index * 20);
const cap = 50;
const capExp = levels[cap];
const endOf = (row) => levels[row.final] + row.progress;

test('单件经验按命中标签数放大，最多算三个标签', () => {
  assert.equal(giftExp(A, gold20), 20);
  assert.equal(giftExp(A, gold40), 40);
  assert.equal(giftExp(A, gold60), 60);
  assert.equal(giftExp(A, gold80), 80, '第四个标签不应继续加成');
  assert.equal(giftExp(B, gold40), 40);
  assert.equal(giftExp(B, gold80), 60, '只命中两个标签');
  assert.equal(giftExp(B, purple240), 180);
});

test('花束固定给 60 经验', () => {
  assert.equal(giftExp(A, bouquet), 60);
  assert.equal(giftExp(student(9, []), bouquet), 60);
});

test('严格档与宽松档的门槛不同', () => {
  assert.equal(eligible(gold40, 40, false), false);
  assert.equal(eligible(gold40, 40, true), true);
  assert.equal(eligible(gold60, 60, false), true);
  assert.equal(eligible(purple180, 180, false), false);
  assert.equal(eligible(purple180, 180, true), true);
  assert.equal(eligible(purple240, 240, false), true);
  assert.equal(eligible(bouquet, 60, true), true);
});

test('不会超过封顶经验，溢出单独记账', () => {
  const inventory = { 5002: 50, 5101: 5 };
  const { rows } = plan([{ student: A, level: 1, progress: 0 }], [gold60, purple240], inventory, levels, cap, false, 'priority');
  const row = rows[0];
  assert.ok(endOf(row) <= capExp, '超过了封顶经验');
  assert.ok(row.final <= cap);
  assert.ok(row.waste >= 0);
  assert.equal(row.xp, endOf(row) - levels[1]);
  const total = row.used.reduce((sum, item) => sum + item.n * item.exp, 0);
  assert.equal(total, row.xp + row.waste);
});

test('关闭封顶后按 100 级计算', () => {
  const { rows } = plan([{ student: A, level: 1, progress: 0 }], [purple240], { 5101: 100 }, levels, 100, false, 'priority');
  assert.equal(rows[0].final, 100);
  assert.equal(rows[0].progress, 0);
  assert.equal(rows[0].waste, 180, '2160 经验里应有 180 溢出');
});

test('到达上限时选择溢出最小的组合', () => {
  // 需要 80 经验：60+60 = 120（溢出 40）优于只送一件 240（溢出 160）。
  const { rows } = plan([{ student: A, level: 46, progress: 0 }], [purple240, gold60], { 5101: 1, 5002: 5 }, levels, cap, false, 'priority');
  assert.equal(capExp - levels[46], 80);
  assert.deepEqual(rows[0].used.map((item) => [item.gift.id, item.n]), [[5002, 2]]);
  assert.equal(rows[0].waste, 40);
});

test('经验相同时把礼物留给后面也需要的学生', () => {
  const shared = gift(5004, 20, 'SR', ['x', 'y']); // A 60、B 60
  const onlyA = gift(5005, 20, 'SR', ['x', 'z']); // A 60、B 40（严格档不可用）
  const targets = [
    { student: A, level: 47, progress: 0 },
    { student: B, level: 47, progress: 0 },
  ];
  const { rows } = plan(targets, [shared, onlyA], { 5004: 1, 5005: 1 }, levels, cap, false, 'priority');
  assert.deepEqual(rows[0].used.map((item) => item.gift.id), [5005]);
  assert.deepEqual(rows[1].used.map((item) => item.gift.id), [5004]);
});

test('库存不会被超用，剩余数量正确', () => {
  const inventory = { 5002: 3, 5101: 1 };
  const targets = [
    { student: A, level: 1, progress: 0 },
    { student: B, level: 1, progress: 0 },
  ];
  const { rows, remaining } = plan(targets, [gold60, purple240], inventory, levels, cap, false, 'priority');
  const used = {};
  for (const row of rows) for (const item of row.used) used[item.gift.id] = (used[item.gift.id] || 0) + item.n;
  for (const [id, count] of Object.entries(used)) assert.ok(count <= inventory[id], `礼物 ${id} 超用`);
  assert.deepEqual(remaining, {
    5002: inventory[5002] - (used[5002] || 0),
    5101: inventory[5101] - (used[5101] || 0),
  });
});

test('严格档下两种提升方式结果相同', () => {
  const inventory = { 5101: 2, 5002: 4 };
  const targets = [
    { student: A, level: 1, progress: 0 },
    { student: B, level: 1, progress: 0 },
  ];
  const priority = plan(targets, [purple240, purple180, gold60], { ...inventory }, levels, cap, false, 'priority');
  const global = plan(targets, [purple240, purple180, gold60], { ...inventory }, levels, cap, false, 'global');
  assert.deepEqual(priority.rows, global.rows);
});

test('宽松档下优先提升与全局提升的分配顺序不同', () => {
  const low = student(11, ['x', 'y']); // 该礼物给他 180（宽松档可用）
  const high = student(12, ['x', 'y', 'z']); // 该礼物给他 240（严格档也可用）
  const mixed = gift(5102, 60, 'SSR', ['x', 'y', 'z']);
  const targets = [
    { student: low, level: 1 },
    { student: high, level: 1 },
  ];
  const priority = planWithoutInventory(targets, [mixed], cap, true, 'priority');
  assert.deepEqual(priority.rows[0].used.map((item) => item.gift.id), [5102]);
  assert.deepEqual(priority.rows[1].used, []);

  const global = planWithoutInventory(targets, [mixed], cap, true, 'global');
  assert.deepEqual(global.rows[0].used, []);
  assert.deepEqual(global.rows[1].used.map((item) => item.gift.id), [5102]);

  const strict = planWithoutInventory(targets, [mixed], cap, false, 'priority');
  const strictGlobal = planWithoutInventory(targets, [mixed], cap, false, 'global');
  assert.deepEqual(strict.rows, strictGlobal.rows);
  assert.deepEqual(strict.rows[1].used.map((item) => item.gift.id), [5102]);
});

test('不录入数量时每种礼物只推荐一次，并按目标顺序分配', () => {
  const gifts = [purple240, gold60, gold20];
  const targets = [
    { student: A, level: 1 },
    { student: B, level: 1 },
  ];
  const { rows, unassigned } = planWithoutInventory(targets, gifts, cap, false, 'priority');
  const assigned = rows.flatMap((row) => row.used.map((item) => item.gift.id));
  assert.equal(new Set(assigned).size, assigned.length, '同一礼物被推荐了两次');
  assert.deepEqual(rows[0].used.map((item) => item.gift.id), [5101, 5002]);
  assert.deepEqual(rows[1].used, []);
  assert.deepEqual(unassigned.map((item) => item.id), [5000]);
});

test('已达封顶的学生不再参与分配', () => {
  const { rows } = planWithoutInventory([{ student: A, level: cap }], [gold60], cap, false, 'priority');
  assert.deepEqual(rows[0].used, []);
});

const templates = Object.entries(JSON.parse(await readFile(new URL('../data/gift-templates.json', import.meta.url), 'utf8')))
  .map(([id, value]) => [id, Uint8Array.from(atob(value), (char) => char.charCodeAt(0))]);

test('示例截图能定位到全部金礼格', async () => {
  const image = decodePng(await readFile(new URL('../gift/reference-gold.png', import.meta.url)));
  const rows = findGiftRows(image.data, image.width, image.height, templates);
  assert.deepEqual(rows.map((row) => row.cells.map((cell) => cell.id)), [
    [5000, 5001, 5002, 5003, 5004],
    [5005, 5006, 5007, 5008, 5009],
    [5010, 5011, 5012, 5013, 5014],
  ]);
});

test('示例截图能定位到紫礼格且不误报', async () => {
  const image = decodePng(await readFile(new URL('../gift/reference-purple.png', import.meta.url)));
  const rows = findGiftRows(image.data, image.width, image.height, templates);
  const found = rows.flatMap((row) => row.cells.map((cell) => cell.id));
  assert.ok(found.length >= 8, `只识别到 ${found.length} 格`);
  for (const id of found) assert.ok(id >= 5100 && id <= 5112, `识别出意外礼物 ${id}`);
});

function fakeFrame(width = 200, height = 200) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

const cell = { id: 5000, x: 20, y: 20, scale: 1 };

test('数量识别：两种方案一致且带前缀时直接采用', async () => {
  const answers = ['x60', 'x60', 'x60'];
  let call = 0;
  const count = await readGiftQuantity(fakeFrame(), cell, async () => ({ text: answers[call++], confidence: 70 }));
  assert.equal(count, 60);
  assert.equal(call, 2, '出现两次一致结果后应提前返回');
});

test('数量识别：结果冲突或缺少前缀时放弃', async () => {
  const agree = await readGiftQuantity(fakeFrame(), cell, async () => ({ text: 'x60', confidence: 90 }));
  assert.equal(agree, 60);

  const noPrefix = await readGiftQuantity(fakeFrame(), cell, async () => ({ text: '60', confidence: 95 }));
  assert.equal(noPrefix, null);

  const answers = ['x60', 'x61', 'x62'];
  let call = 0;
  const conflict = await readGiftQuantity(fakeFrame(), cell, async () => ({ text: answers[call++], confidence: 90 }));
  assert.equal(conflict, null);
});

test('数量识别：裁剪尺寸放大四倍并留白', async () => {
  const sizes = [];
  await readGiftQuantity(fakeFrame(), cell, async (data, width, height) => {
    sizes.push([data.length, width, height]);
    return { text: '', confidence: 0 };
  });
  assert.deepEqual(sizes, [
    [(70 * 4 + 40) * (25 * 4 + 40) * 4, 70 * 4 + 40, 25 * 4 + 40],
    [(64 * 4 + 40) * (25 * 4 + 40) * 4, 64 * 4 + 40, 25 * 4 + 40],
    [(64 * 4 + 40) * (25 * 4 + 40) * 4, 64 * 4 + 40, 25 * 4 + 40],
  ]);
});

test('数量识别：贴边格子采样坐标钳制在画布内', async () => {
  const frame = fakeFrame(60, 60);
  const edgeCell = { x: 40, y: 10, scale: 1 };
  let minAlpha = 255;
  const count = await readGiftQuantity(frame, edgeCell, async (pixels) => {
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < minAlpha) minAlpha = pixels[i];
    }
    return { text: 'x12', confidence: 92 };
  });
  assert.equal(count, 12);
  assert.equal(minAlpha, 255);
});

test('离线礼物图标已迁移至 gift/assets/gifts/ 且不再依赖 meme/', async () => {
  const giftApp = await readFile(new URL('../gift/app.mjs', import.meta.url), 'utf8');
  assert.match(giftApp, /new URL\('assets\/gifts\/', import\.meta\.url\)/);
  assert.doesNotMatch(giftApp, /\.\.\/meme\//);

  const giftItems = JSON.parse(await readFile(new URL('../data/gift-items.json', import.meta.url), 'utf8'));
  const icons = [...new Set(giftItems.items.map((item) => item.icon).filter(Boolean))];
  assert.ok(icons.length >= 51, `期望至少 51 个礼物图标，实际 ${icons.length}`);
  for (const icon of icons) {
    const iconUrl = new URL(`../gift/assets/gifts/${icon}.webp`, import.meta.url);
    assert.ok(existsSync(iconUrl), `缺少礼物图标：gift/assets/gifts/${icon}.webp`);
  }
});
