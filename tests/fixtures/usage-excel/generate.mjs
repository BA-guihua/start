// 用夹具数据生成就业统计工作簿，供 Python 侧（openpyxl）复检。
//
//   node tests/fixtures/usage-excel/generate.mjs <输出目录>
//
// 产出 default.xlsx（无特殊规则）与 with-rules.xlsx（带 fixture.mjs 里的规则）。
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { calculateStatistics, prepareModel } from '../../../usage/excel/statistics.mjs';
import { buildWorkbook } from '../../../usage/excel/workbook.mjs';
import { FIRST_ID, LAST_ID, RULES, loadFixture } from './fixture.mjs';

const require = createRequire(import.meta.url);
const JSZip = require('../../../usage/excel/vendor/jszip.min.js');

const root = fileURLToPath(new URL('../../../', import.meta.url));

export async function generate(outputDirectory) {
  const { catalog, compact, loadFull } = await loadFixture();
  const model = prepareModel(catalog);
  const template = await readFile(join(root, 'usage', 'excel', 'template.xlsx'));

  const outputs = {};
  for (const [name, rules] of [['default', []], ['with-rules', RULES]]) {
    const students = await calculateStatistics({
      model,
      snapshot: compact,
      firstId: FIRST_ID,
      lastId: LAST_ID,
      rules,
      loadFull,
    });
    const bytes = await buildWorkbook({ template, students, JSZip });
    const file = join(outputDirectory, `${name}.xlsx`);
    await writeFile(file, bytes);
    outputs[name] = file;
  }
  return outputs;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const target = resolve(process.argv[2] ?? '.');
  await mkdir(target, { recursive: true });
  const outputs = await generate(target);
  for (const file of Object.values(outputs)) console.log(file);
}
