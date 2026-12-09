// 就业统计生成器的测试夹具：赛季目录、压缩快照与按年份的完整明细。
import { readFile } from 'node:fs/promises';

const base = new URL('.', import.meta.url);

const FULL_YEARS = ['2024', '2025'];

export async function loadFixture() {
  const catalog = JSON.parse(await readFile(new URL('catalog.json', base), 'utf8'));
  const compact = JSON.parse(await readFile(new URL('compact.json', base), 'utf8'));
  const full = {};
  for (const year of FULL_YEARS) {
    full[year] = JSON.parse(await readFile(new URL(`full/${year}.json`, base), 'utf8'));
  }
  const loadFull = async (year) => {
    if (!full[year]) throw Error(`缺少 ${year} 年的完整明细。`);
    return full[year];
  };
  return { catalog, compact, full, loadFull };
}

/** 夹具里的首位 / 末位学生。 */
export const FIRST_ID = 10000;
export const LAST_ID = 10004;

/**
 * 特殊场次规则夹具：
 * 1. 爱露在 S6（Elastic 护甲）前 1000 名不足 20%，由规则纳入（数据只存在于完整明细）。
 * 2. 霞在 S1 一档不计入次数与打勾，只计入平均使用率。
 */
export const RULES = [
  {
    student: 10000,
    battle: 'JP/20240801.db|Elastic',
    bracket: '1-1000名',
    mark: true,
    count: true,
    average: true,
  },
  {
    student: 10001,
    battle: 'JP/20240301.db|',
    bracket: '1-20000名',
    mark: false,
    count: false,
    average: true,
  },
];
