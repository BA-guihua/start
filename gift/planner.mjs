// 好感分配算法：规则与参考站对齐，实现为本项目自写，便于单测覆盖。
//
// 规则摘要：
// - 单件礼物经验 = 基础经验 ×（1 + 命中的偏好标签数，最多 3 个）。
// - 严格档只允许金礼 60、紫礼 240；宽松档额外允许金礼 40、紫礼 180。
// - 严格按目标顺序处理；到达上限时选溢出最小的组合；经验相同优先留给后面的学生、其次件数更少。

export const UNIVERSAL_GIFT = 5999;

export function giftExp(student, gift) {
  if (gift.id === UNIVERSAL_GIFT) return 60;
  let matched = 0;
  for (const tag of gift.tags) if (student.tags.includes(tag)) matched += 1;
  return gift.base * (1 + Math.min(3, matched));
}

export function eligible(gift, exp, wide) {
  if (gift.id === UNIVERSAL_GIFT) return exp === 60;
  const floor = gift.rarity === 'SSR' ? (wide ? 180 : 240) : (wide ? 40 : 60);
  return exp >= floor;
}

function passes(wide, strategy) {
  if (!wide) return ['high'];
  return strategy === 'global' ? ['high', 'low'] : ['all'];
}

function inPass(gift, exp, pass) {
  const high = eligible(gift, exp, false);
  if (pass === 'high') return high;
  if (!eligible(gift, exp, true)) return false;
  return pass === 'all' || !high;
}

/** 不录入数量时：每种礼物只推荐给一名学生，按目标顺序与经验高低分配。 */
export function planWithoutInventory(targets, gifts, cap, wide, strategy) {
  const unassigned = new Set(gifts.map((gift) => gift.id));
  const rows = targets.map(({ student, level }) => ({ student, level, used: [] }));
  for (const pass of passes(wide, strategy)) {
    for (const row of rows) {
      if (row.level >= cap) continue;
      const choices = gifts
        .filter((gift) => unassigned.has(gift.id))
        .map((gift) => ({ gift, exp: giftExp(row.student, gift) }))
        .filter((choice) => inPass(choice.gift, choice.exp, pass))
        .sort((a, b) => b.exp - a.exp);
      for (const choice of choices) {
        unassigned.delete(choice.gift.id);
        row.used.push(choice);
      }
    }
  }
  return { rows, unassigned: gifts.filter((gift) => unassigned.has(gift.id)) };
}

/**
 * 在库存内挑一组礼物：经验按 20 一档做背包，代价 = 件数 + 竞争学生数 × 10000，
 * 因此先保证溢出最小，再保证尽量把礼物留给后面的学生，最后才是件数更少。
 */
function chooseGifts(choices, remaining, need) {
  const limit = Math.ceil(need / 20) + 11;
  const states = new Array(limit + 1).fill(null);
  states[0] = { cost: 0 };
  for (const choice of choices) {
    const step = choice.exp / 20;
    let available = Math.min(remaining[choice.gift.id], Math.floor(limit / step));
    for (let group = 1; available > 0; group *= 2) {
      const take = Math.min(group, available);
      available -= take;
      const gain = step * take;
      for (let total = limit; total >= gain; total -= 1) {
        const previous = states[total - gain];
        if (!previous) continue;
        const cost = previous.cost + take * (1 + choice.competition * 10000);
        if (!states[total] || cost < states[total].cost) {
          states[total] = { cost, previous, gift: choice.gift, exp: choice.exp, take };
        }
      }
    }
  }
  let target = states.findIndex((state, index) => state && index * 20 >= need);
  if (target < 0) target = states.findLastIndex(Boolean);
  const used = new Map();
  for (let entry = states[target]; entry && entry.previous; entry = entry.previous) {
    remaining[entry.gift.id] -= entry.take;
    const known = used.get(entry.gift.id);
    used.set(entry.gift.id, {
      gift: entry.gift,
      exp: entry.exp,
      n: entry.take + (known?.n || 0),
    });
  }
  return { earned: target * 20, used: [...used.values()] };
}

/** 录入数量时：按目标顺序把库存礼物分配出去，尽量让每位学生都贴近上限。 */
export function plan(targets, gifts, inventory, levels, cap, wide, strategy = 'priority') {
  const remaining = { ...inventory };
  const capExp = levels[cap];
  const rows = targets.map(({ student, level, progress }) => {
    const start = levels[level] + progress;
    return { student, level, start, end: start, waste: 0, used: [] };
  });
  const expByRow = rows.map((row) => new Map(gifts.map((gift) => [gift.id, giftExp(row.student, gift)])));
  for (const pass of passes(wide, strategy)) {
    for (const [index, row] of rows.entries()) {
      const need = capExp - row.end;
      if (need <= 0) continue;
      const rowExp = expByRow[index];
      const choices = [];
      for (const gift of gifts) {
        if (!(remaining[gift.id] > 0)) continue;
        const exp = rowExp.get(gift.id);
        if (!inPass(gift, exp, pass)) continue;
        let competition = 0;
        for (let laterIndex = index + 1; laterIndex < rows.length; laterIndex += 1) {
          if (rows[laterIndex].end < capExp && eligible(gift, expByRow[laterIndex].get(gift.id), wide)) {
            competition += 1;
          }
        }
        choices.push({ gift, exp, competition });
      }
      choices.sort((a, b) => a.competition - b.competition || b.exp - a.exp);
      if (!choices.length) continue;
      const { earned, used } = chooseGifts(choices, remaining, need);
      row.end += Math.min(need, earned);
      row.waste += Math.max(0, earned - need);
      row.used.push(...used);
    }
  }
  return {
    rows: rows.map(({ start, end, ...row }) => {
      const final = levels.findLastIndex((xp, index) => index > 0 && xp <= end);
      return { ...row, final, progress: end - levels[final], xp: end - start };
    }),
    remaining,
  };
}
