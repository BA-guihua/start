// 就业统计工作簿填充：输入模板 xlsx 字节与统计结果，输出 xlsx 字节。
// 纯字符串 + JSZip 实现，不依赖 DOM，因此可在 Node 里直接测试。
//
// 只改写模板中必要的 Open XML 部件，样式、列宽、打印设置等全部沿用模板。

import {
  ARMOR_COLORS,
  battleLabel,
  markText,
} from './statistics.mjs';

/** 与 scripts/usage_excel_template.py 中的常量保持一致。 */
export const LAYOUT = {
  blockRows: 25,
  panelStart: 6,
  panelWidth: 5,
  listStartRow: 11,
  listRows: 12,
  noteRow: 22,
  rankFirstRow: 3,
  rankLastColumn: 19,
  lastColumn: 26,
};

export const MAIN_SHEET = '正表';
export const RANK_SHEET = '排名';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * 招募类型 chip：字体色与填充色，取自参考工作簿。
 * 未登记的类型沿用模板里的「常驻」样式。
 */
export const RECRUIT_CHIPS = {
  常驻: { font: 'FF2972F4', fill: { pattern: 'solid', fg: 'FFE5EFFF' } },
  限定: { font: 'FF000000', fill: { pattern: 'solid', fg: 'FFFFE9E8' } },
  活动赠送: { font: 'FF319B62', fill: { pattern: 'solid', fg: 'FFEAFAF1' } },
  FES限定: { font: 'FFFF00DC', fill: { pattern: 'gray0625', fg: 'FFFF93EF', bg: 'FFFFEBFC' } },
};

/** 排名表 C 列的简写。 */
export const RECRUIT_SHORT = {
  常驻: '常驻',
  限定: '限定',
  活动赠送: '赠送',
  FES限定: 'FES',
};

const RANK_COLORS = ['FF000000', 'FFFF00E6', 'FFFF0000', 'FFF88825', 'FF277C4F'];
const RANK_HIGHLIGHT = {
  1: { fontColor: 'FF9A5C10', fill: { pattern: 'solid', fg: 'FFFFF1CC' } },
  2: { fontColor: 'FF1B4B8A', fill: { pattern: 'solid', fg: 'FFEAF4FF' } },
  3: { fontColor: 'FF1B4B8A', fill: { pattern: 'solid', fg: 'FFEAF4FF' } },
};
const RANK_PLAIN = 'FF33517A';
const RANK_EMPTY = 'FFC3D2E2';
const BAR_COLOR = 'FF00C29C';
const NOTE_AUTHOR = '就业统计生成器';

/** 数据条扩展（Excel 2010+）所需的名字空间与固定 URI，取自参考工作簿。 */
const X14_NS = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const XM_NS = 'http://schemas.microsoft.com/office/excel/2006/main';
const X14_EXT_URI = '{78C0D931-6437-407d-A8EE-F0AAD7539E65}';
const DATA_BAR_EXT_URI = '{B025F937-C7B1-47D3-B67F-A62EFF666E3E}';
/** 单个 dataValidation 的 sqref 属性长度上限，超出就拆成多条。 */
const SQREF_LIMIT = 3000;

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

export function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

export function columnLetter(index) {
  let n = index;
  let letters = '';
  while (n > 0) {
    const rest = (n - 1) % 26;
    letters = String.fromCharCode(65 + rest) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

export function columnIndex(letters) {
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return index;
}

function openTagOf(element) {
  return /^<[A-Za-z0-9:_-]+\b[^>]*>/.exec(element)[0];
}

/** 解析开始标签的属性，保持原有顺序。 */
function parseAttributes(openTag) {
  const pairs = [];
  const pattern = /([^\s=/]+)\s*=\s*"([^"]*)"/g;
  let match;
  while ((match = pattern.exec(openTag))) pairs.push([match[1], match[2]]);
  return pairs;
}

function attributeMap(openTag) {
  return Object.fromEntries(parseAttributes(openTag));
}

function formatAttributes(pairs) {
  return pairs.map(([name, value]) => `${name}="${value}"`).join(' ');
}

/** 取出同级元素（不嵌套），返回原始字符串数组。 */
function splitElements(xml, tag) {
  const pattern = new RegExp(`<${tag}\\b[^>]*\\/>|<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'g');
  return xml.match(pattern) ?? [];
}

function readPart(zip, path) {
  const entry = zip.file(path);
  if (!entry) throw Error(`Excel 模板缺少部件：${path}`);
  return entry.async('string');
}

function resolvePart(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const stack = base.split('/').filter(Boolean);
  for (const piece of target.split('/')) {
    if (!piece || piece === '.') continue;
    if (piece === '..') stack.pop();
    else stack.push(piece);
  }
  return stack.join('/');
}

/** 通过工作簿关系找到「正表」「排名」对应的部件路径。 */
function resolveSheetPaths(bookXml, relsXml) {
  const relations = new Map();
  for (const element of splitElements(relsXml, 'Relationship')) {
    const attrs = attributeMap(openTagOf(element));
    if (attrs.Id && attrs.Target) relations.set(attrs.Id, attrs.Target);
  }
  const paths = new Map();
  for (const element of splitElements(bookXml, 'sheet')) {
    const attrs = attributeMap(openTagOf(element));
    const target = relations.get(attrs['r:id']);
    if (attrs.name && target) paths.set(attrs.name, resolvePart('xl', target));
  }
  return paths;
}

function parseRow(rowXml) {
  const open = openTagOf(rowXml);
  const attrs = parseAttributes(open);
  const cells = [];
  for (const cellXml of splitElements(rowXml, 'c')) {
    const cellAttrs = attributeMap(openTagOf(cellXml));
    const ref = cellAttrs.r ?? '';
    cells.push({
      col: columnIndex(ref.replace(/\d+$/, '')),
      s: cellAttrs.s,
      raw: cellXml,
    });
  }
  return { attrs, cells };
}

/** 保留模板单元格原样，只改行号。 */
function renderRawCell(raw, ref) {
  return raw.replace(/^<c\b[^>]*>/, (tag) => tag.replace(/\sr="[^"]*"/, () => ` r="${ref}"`));
}

function renderCell(ref, styleId, value) {
  const style = styleId == null ? '' : ` s="${styleId}"`;
  if (value == null) return `<c r="${ref}"${style}/>`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return `<c r="${ref}"${style}/>`;
    return `<c r="${ref}"${style} t="n"><v>${value}</v></c>`;
  }
  if (typeof value === 'string') {
    return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  }
  const properties = '<rPr><sz val="10"/><rFont val="Microsoft YaHei"/><family val="2"/><charset val="134"/>';
  const runs = value.runs.map((run) => `<r>${properties}${run.color ? `<color rgb="${run.color}"/>` : ''}</rPr>`
    + `<t xml:space="preserve">${escapeXml(run.text)}</t></r>`).join('');
  return `<c r="${ref}"${style} t="inlineStr"><is>${runs}</is></c>`;
}

/**
 * 按模板行克隆一行。overrides: Map<列号, { value, styleId? }>，
 * value 为 null 表示清空；未覆盖的单元格保留模板原样。
 */
function renderRow(prototype, rowNumber, overrides) {
  const attrs = prototype.attrs.map(([name, value]) => (name === 'r' ? ['r', String(rowNumber)] : [name, value]));
  const cells = new Map();
  for (const cell of prototype.cells) cells.set(cell.col, { ...cell, override: null });
  for (const [col, override] of overrides) {
    const base = cells.get(col) ?? { col, s: undefined, raw: null, override: null };
    cells.set(col, { ...base, override });
  }
  const body = [...cells.keys()].sort((a, b) => a - b).map((col) => {
    const cell = cells.get(col);
    const ref = `${columnLetter(col)}${rowNumber}`;
    if (cell.override) {
      return renderCell(ref, cell.override.styleId ?? cell.s, cell.override.value ?? null);
    }
    if (cell.raw) return renderRawCell(cell.raw, ref);
    return renderCell(ref, cell.s, null);
  }).join('');
  return `<row ${formatAttributes(attrs)}>${body}</row>`;
}

function setCell(overrides, col, value, styleId) {
  overrides.set(col, { value, styleId });
}

function rate(percent) {
  if (percent == null) return null;
  const value = Number((Number(percent) / 100).toFixed(10));
  return Number.isFinite(value) ? value : null;
}

function shiftRefs(refs, shift) {
  return refs.replace(/\d+/g, (row) => Number(row) + shift);
}

function withFontColor(fontXml, rgb) {
  const open = openTagOf(fontXml);
  const selfClosing = open.endsWith('/>');
  let inner = selfClosing ? '' : fontXml.slice(open.length, fontXml.lastIndexOf('</font>'));
  inner = inner.replace(/<color\b[^>]*\/>|<color\b[^>]*>[\s\S]*?<\/color>/g, '');
  const color = `<color rgb="${rgb}"/>`;
  const anchor = /<(name|scheme|family|charset|rFont)\b/.exec(inner);
  inner = anchor ? inner.slice(0, anchor.index) + color + inner.slice(anchor.index) : inner + color;
  return `<font>${inner}</font>`;
}

function withFontId(xfXml, fontId) {
  const open = openTagOf(xfXml);
  const attrs = parseAttributes(open)
    .filter(([name]) => name !== 'fontId' && name !== 'applyFont');
  attrs.push(['fontId', String(fontId)], ['applyFont', '1']);
  const tag = `<xf ${formatAttributes(attrs)}`;
  return open.endsWith('/>') ? `${tag}/>` : `${tag}>${xfXml.slice(open.length)}`;
}

function withFillId(xfXml, fillId) {
  const open = openTagOf(xfXml);
  const attrs = parseAttributes(open)
    .filter(([name]) => name !== 'fillId' && name !== 'applyFill');
  attrs.push(['fillId', String(fillId)], ['applyFill', '1']);
  const tag = `<xf ${formatAttributes(attrs)}`;
  return open.endsWith('/>') ? `${tag}/>` : `${tag}>${xfXml.slice(open.length)}`;
}

function renderFill({ pattern, fg, bg }) {
  return `<fill><patternFill patternType="${pattern}">`
    + (fg ? `<fgColor rgb="${fg}"/>` : '')
    + (bg ? `<bgColor rgb="${bg}"/>` : '')
    + '</patternFill></fill>';
}

/**
 * 样式编辑：模板里没有的「同名样式 + 换字体色 / 换填充」组合按需追加，
 * 共享同一份 cellXfs，避免每个单元格都新增一个 xf。
 */
function createStyleEditor(stylesXml) {
  const fontsBlock = /<fonts\b[^>]*>[\s\S]*?<\/fonts>/.exec(stylesXml);
  const fillsBlock = /<fills\b[^>]*>[\s\S]*?<\/fills>/.exec(stylesXml);
  const xfsBlock = /<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/.exec(stylesXml);
  if (!fontsBlock || !fillsBlock || !xfsBlock) throw Error('Excel 模板样式表损坏。');

  const fonts = splitElements(fontsBlock[0], 'font');
  const fills = splitElements(fillsBlock[0], 'fill');
  const xfs = splitElements(xfsBlock[0], 'xf');
  const addedFonts = [];
  const addedFills = [];
  const addedXfs = [];
  const cache = new Map();

  function build(baseStyleId, { fontColor, fill } = {}) {
    const key = `${baseStyleId}|${fontColor ?? ''}|${fill ? renderFill(fill) : ''}`;
    if (cache.has(key)) return cache.get(key);

    let xf = xfs[Number(baseStyleId) || 0] ?? xfs[0];
    if (fontColor) {
      const baseFontId = Number(attributeMap(openTagOf(xf)).fontId ?? 0);
      const fontIndex = fonts.length + addedFonts.length;
      addedFonts.push(withFontColor(fonts[baseFontId] ?? fonts[0], fontColor));
      xf = withFontId(xf, fontIndex);
    }
    if (fill) {
      const fillIndex = fills.length + addedFills.length;
      addedFills.push(renderFill(fill));
      xf = withFillId(xf, fillIndex);
    }
    const index = xfs.length + addedXfs.length;
    addedXfs.push(xf);
    cache.set(key, index);
    return index;
  }

  /** 只换字体色（名次、护甲色场次名）。 */
  const styleFor = (baseStyleId, rgb) => build(baseStyleId, { fontColor: rgb });

  /** 换字体色与/或填充（类型 chip、排名高亮）。 */
  const styleForCell = (baseStyleId, options = {}) => build(baseStyleId, options);

  function serialize() {
    const fontsXml = `<fonts count="${fonts.length + addedFonts.length}">${fonts.join('')}${addedFonts.join('')}</fonts>`;
    const fillsXml = `<fills count="${fills.length + addedFills.length}">${fills.join('')}${addedFills.join('')}</fills>`;
    const xfsXml = `<cellXfs count="${xfs.length + addedXfs.length}">${xfs.join('')}${addedXfs.join('')}</cellXfs>`;
    return stylesXml
      .replace(fontsBlock[0], () => fontsXml)
      .replace(fillsBlock[0], () => fillsXml)
      .replace(xfsBlock[0], () => xfsXml);
  }

  return { styleFor, styleForCell, serialize };
}

function insertAfterMergeBlocks(sheetXml, fragment) {
  if (!fragment) return sheetXml;
  // 条件格式 / 数据验证要落在 mergeCells 与 phoneticPr 之后、pageMargins 之前。
  for (const anchor of [/<\/phoneticPr>|<phoneticPr\b[^>]*\/>/, /<\/mergeCells>/]) {
    const found = anchor.exec(sheetXml);
    if (!found) continue;
    const at = found.index + found[0].length;
    return sheetXml.slice(0, at) + fragment + sheetXml.slice(at);
  }
  const fallback = sheetXml.indexOf('</sheetData>');
  if (fallback < 0) throw Error('Excel 模板工作表结构损坏。');
  const at = fallback + '</sheetData>'.length;
  return sheetXml.slice(0, at) + fragment + sheetXml.slice(at);
}

/** 数据条扩展统一挂在工作表末尾的 extLst（必须是 worksheet 的最后一个子元素）。 */
function appendExtLst(sheetXml, extensions) {
  if (!extensions.length) return sheetXml;
  const block = `<ext uri="${X14_EXT_URI}" xmlns:x14="${X14_NS}">`
    + `<x14:conditionalFormattings>${extensions.join('')}</x14:conditionalFormattings></ext>`;
  const end = sheetXml.lastIndexOf('</worksheet>');
  if (end < 0) throw Error('Excel 模板工作表结构损坏。');
  const head = sheetXml.slice(0, end);
  // cfRule 里的 extLst 不是根级扩展，只能认「紧邻 </worksheet> 的那个」。
  if (head.trimEnd().endsWith('</extLst>')) {
    const close = head.lastIndexOf('</extLst>');
    return head.slice(0, close) + block + head.slice(close) + sheetXml.slice(end);
  }
  return `${head}<extLst>${block}</extLst>${sheetXml.slice(end)}`;
}

function replaceDimension(sheetXml, ref) {
  const replaced = sheetXml.replace(/<dimension\b[^>]*\/>/, () => `<dimension ref="${ref}"/>`);
  if (replaced === sheetXml && !/<dimension\b/.test(sheetXml)) {
    return sheetXml.replace('<sheetFormatPr', () => `<dimension ref="${ref}"/><sheetFormatPr`);
  }
  return replaced;
}

/** 数据条扩展的 GUID 由序号推出，保证同样输入产出同样字节。 */
function dataBarGuid(index) {
  const tail = index.toString(16).toUpperCase().padStart(12, '0');
  return `{6D0B5C4A-8E3F-4A21-9B7C-${tail}}`;
}

function dataBarRule(ref, priority, id) {
  return `<conditionalFormatting sqref="${ref}"><cfRule type="dataBar" priority="${priority}">`
    + '<dataBar>'
    + '<cfvo type="num" val="0"/><cfvo type="num" val="1"/>'
    + `<color rgb="${BAR_COLOR}"/></dataBar>`
    + `<extLst><ext uri="${DATA_BAR_EXT_URI}" xmlns:x14="${X14_NS}">`
    + `<x14:id>${id}</x14:id></ext></extLst>`
    + '</cfRule></conditionalFormatting>';
}

/** 与上面成对的 Excel 2010+ 定义：少了它新版本 Excel 会退回渐变数据条。 */
function dataBarExtension(id, ref) {
  return `<x14:conditionalFormatting xmlns:xm="${XM_NS}">`
    + `<x14:cfRule type="dataBar" id="${id}">`
    + '<x14:dataBar gradient="0" negativeBarColorSameAsPositive="1">'
    + '<x14:cfvo type="num"><xm:f>0</xm:f></x14:cfvo>'
    + '<x14:cfvo type="num"><xm:f>1</xm:f></x14:cfvo>'
    + '<x14:axisColor auto="1"/>'
    + '</x14:dataBar></x14:cfRule>'
    + `<xm:sqref>${ref}</xm:sqref></x14:conditionalFormatting>`;
}

/**
 * 百分比格限制在 0–100。errorStyle=information 表示只提示、不拦输入，
 * 与参考工作簿一致；sqref 超长时拆成多条 dataValidation。
 */
function buildValidations(refs) {
  if (!refs.length) return '';
  const chunks = [];
  let current = '';
  for (const ref of refs) {
    if (current && current.length + ref.length + 1 > SQREF_LIMIT) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current} ${ref}` : ref;
  }
  if (current) chunks.push(current);
  const body = chunks.map((sqref) => '<dataValidation type="decimal" errorStyle="information"'
    + ' allowBlank="1" showInputMessage="1" showErrorMessage="1"'
    + ` sqref="${sqref}"><formula1>0</formula1><formula2>100</formula2></dataValidation>`);
  return `<dataValidations count="${chunks.length}">${body.join('')}</dataValidations>`;
}

function firstRowOf(ref) {
  return Number(/\d+/.exec(ref)[0]);
}

/** 把模板里的块内合并引用搬到目标块的绝对行。 */
function shiftRefTo(ref, fromRow, start) {
  return ref.replace(/\d+/g, (value) => String(Number(value) - fromRow + start));
}

/** 就业列表 E 列要按「红→黄→蓝→紫」排列的护甲色块。 */
function armorOrder(record) {
  const present = new Set(record.marks.flat());
  return ['Light', 'Heavy', 'Special', 'Elastic'].filter((armor) => present.has(armor) && ARMOR_COLORS[armor]);
}

/**
 * 填充「正表」：有出场记录的学生克隆有数据区块，完全没有记录的学生克隆无数据区块。
 * 返回新的工作表 XML 与需要写入批注的条目。
 */
export function buildMainSheet(sheetXml, students, styles) {
  const sheetData = /<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/.exec(sheetXml);
  if (!sheetData) throw Error('Excel 模板缺少 sheetData。');
  const prototypes = splitElements(sheetData[0], 'row').map(parseRow);
  if (prototypes.length < LAYOUT.blockRows * 2) throw Error('Excel 模板缺少有数据 / 无数据区块。');
  const dataProto = prototypes.slice(0, LAYOUT.blockRows);
  const nodataProto = prototypes.slice(LAYOUT.blockRows, LAYOUT.blockRows * 2);

  const mergeBlock = /<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/.exec(sheetXml);
  const templateMerges = mergeBlock
    ? splitElements(mergeBlock[0], 'mergeCell').map((element) => attributeMap(openTagOf(element)).ref)
    : [];
  const dataMerges = templateMerges.filter((ref) => firstRowOf(ref) <= LAYOUT.blockRows);
  const nodataMerges = templateMerges.filter((ref) => firstRowOf(ref) > LAYOUT.blockRows);

  const rows = [];
  const merges = [];
  const conditions = [];
  const extensions = [];
  const rateRefs = [];
  const notes = [];
  let priority = 1;

  // 数据条要同时写老式 cfRule 和 x14 扩展，两边的 GUID 必须成对。
  const addBar = (ref) => {
    const id = dataBarGuid(extensions.length + 1);
    conditions.push(dataBarRule(ref, priority, id));
    extensions.push(dataBarExtension(id, ref));
    priority += 1;
  };
  // 单独的比率格顺带登记 0–100 数据验证。
  const addRate = (ref) => {
    addBar(ref);
    rateRefs.push(ref);
  };

  const styleOfCell = (prototype, offset, column) => prototype[offset - 1]?.cells
    .find((cell) => cell.col === column)?.s;

  students.forEach((student, index) => {
    const start = index * LAYOUT.blockRows + 1;
    const empty = !student.raidRows.length && student.panels.every((panel) => !panel.metrics[0]);
    const proto = empty ? nodataProto : dataProto;
    const base = empty ? LAYOUT.blockRows + 1 : 1;
    const blockMerges = empty ? nodataMerges : dataMerges;

    const overridesByRow = new Map();
    const overridesFor = (offset) => {
      const row = start + offset - 1;
      if (!overridesByRow.has(row)) overridesByRow.set(row, new Map());
      return overridesByRow.get(row);
    };
    const styleFor = (offset, column, options) => styles
      .styleForCell(styleOfCell(proto, offset, column), options);

    // —— 身份区：类型 chip、学生名、实装日、定位 ——
    const chip = RECRUIT_CHIPS[student.recruit];
    setCell(
      overridesFor(2),
      1,
      student.recruit || null,
      chip ? styleFor(2, 1, { fontColor: chip.font, fill: chip.fill }) : undefined,
    );
    setCell(
      overridesFor(2),
      5,
      student.name || null,
      chip ? styleFor(2, 5, { fill: chip.fill }) : undefined,
    );
    setCell(overridesFor(9), 1,
      student.released ? `${String(student.released).replaceAll('-', '/')}实装` : null);
    setCell(overridesFor(10), 1, student.role || null);

    // —— 左侧就业列表（区块内第 11–22 行） ——
    const visible = student.raidRows.slice(0, LAYOUT.listRows);
    visible.forEach((record, offset) => {
      const row = overridesFor(LAYOUT.listStartRow + offset);
      record.marks.forEach((hits, bracket) => setCell(row, bracket + 1, hits.length ? '✔' : null));
      const armors = armorOrder(record);
      const label = battleLabel(record.battle);
      setCell(row, 5, armors.length
        ? { runs: [...armors.map((armor) => ({ color: ARMOR_COLORS[armor], text: '▍' })), { text: label }] }
        : label);
    });
    const overflow = student.raidRows.slice(LAYOUT.listRows);
    if (overflow.length) {
      notes.push({
        row: start + LAYOUT.noteRow - 1,
        text: overflow.map((record) => `${battleLabel(record.battle)}  ${markText(record.marks)}`).join('\n'),
      });
    }

    if (!empty) {
      student.panels.forEach((panel, bracket) => {
        const left = LAYOUT.panelStart + bracket * LAYOUT.panelWidth;
        const rankColumn = left + 4;
        const [count, average, peak, own] = panel.metrics;

        const rankAt = (offset, column, metric) => {
          const rank = panel.ranks[metric];
          const row = overridesFor(offset);
          if (!rank) {
            setCell(row, column, null);
            return;
          }
          setCell(row, column, `#${rank[0]}/${rank[1]}`,
            styles.styleFor(styleOfCell(proto, offset, column), RANK_COLORS[rank[0]] ?? RANK_COLORS[0]));
        };

        // 四组指标：值在面板左列，名次在 left+4。
        setCell(overridesFor(4), rankColumn, count ?? 0);
        rankAt(6, left, 0);
        rankAt(7, rankColumn, 1);
        rankAt(9, rankColumn, 2);
        rankAt(11, rankColumn, 3);

        for (const [offset, metric] of [[8, average], [10, peak], [12, own]]) {
          const value = rate(metric);
          setCell(overridesFor(offset), left, value);
          if (value == null) continue;
          addRate(`${columnLetter(left)}${start + offset - 1}`);
        }

        const bestArmor = panel.best && ARMOR_COLORS[panel.best.battle.armor];
        setCell(overridesFor(10), rankColumn,
          panel.best ? battleLabel(panel.best.battle, { armor: true }) : null,
          bestArmor ? styleFor(10, rankColumn, { fontColor: bestArmor }) : undefined);
        const ownArmor = panel.topOwn && ARMOR_COLORS[panel.topOwn.battle.armor];
        setCell(overridesFor(12), rankColumn,
          panel.topOwn ? battleLabel(panel.topOwn.battle, { armor: true }) : null,
          ownArmor ? styleFor(12, rankColumn, { fontColor: ownArmor }) : undefined);

        // 没有出场记录时「最佳时刻」没有内容，清掉模板标签。
        if (!count) setCell(overridesFor(13), left, null);

        // —— 三条明细节（第 14–22 行）：场次名 / 比率值 / 五个练度占比 ——
        for (let band = 0; band < 3; band += 1) {
          const top = 14 + band * 3;
          const detail = panel.details?.[band] ?? null;
          const header = overridesFor(top);
          const labels = overridesFor(top + 1);
          const values = overridesFor(top + 2);

          // 没有明细的槽位整条留白：连标签行一起清掉，避免出现「只有表头没有数」。
          if (!detail) {
            for (let offset = 0; offset < 5; offset += 1) {
              setCell(header, left + offset, null);
              setCell(labels, left + offset, null);
              setCell(values, left + offset, null);
            }
            continue;
          }

          const armor = ARMOR_COLORS[detail.battle.armor];
          setCell(header, left,
            battleLabel(detail.battle, { armor: true }),
            armor ? styleFor(top, left, { fontColor: armor }) : undefined);
          setCell(header, left + 2, rate(detail.u));
          setCell(header, left + 4, rate(detail.p));
          const valuesRow = start + top + 1;
          for (let offset = 0; offset < 5; offset += 1) {
            const value = rate(detail.s?.[offset]);
            setCell(values, left + offset, value);
            if (value == null) continue;
            addBar(`${columnLetter(left + offset)}${valuesRow}`);
          }
          // 明细占比整行限制在 0–100：一次覆盖四个面板，重复引用由 Set 去掉。
          const first = columnLetter(LAYOUT.panelStart);
          const last = columnLetter(LAYOUT.panelStart + 4 * LAYOUT.panelWidth - 1);
          rateRefs.push(`${first}${valuesRow}:${last}${valuesRow}`);
        }
      });
    }

    for (let offset = 1; offset <= LAYOUT.blockRows; offset += 1) {
      const row = start + offset - 1;
      rows.push(renderRow(proto[offset - 1], row, overridesByRow.get(row) ?? new Map()));
    }
    const full = visible.length >= LAYOUT.listRows;
    for (const ref of blockMerges) {
      // 列表用满 12 行时，那一行是数据，不能再被溢出提示格合并。
      if (full && ref.startsWith(`A${LAYOUT.noteRow}:`)) continue;
      merges.push(`<mergeCell ref="${shiftRefTo(ref, base, start)}"/>`);
    }
  });

  let output = sheetXml.replace(sheetData[0], () => `<sheetData>${rows.join('')}</sheetData>`);
  if (mergeBlock) {
    output = output.replace(mergeBlock[0], () => `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>`);
  }
  output = insertAfterMergeBlocks(
    output,
    conditions.join('') + buildValidations([...new Set(rateRefs)]),
  );
  output = appendExtLst(output, extensions);
  output = replaceDimension(output, `A1:${columnLetter(LAYOUT.lastColumn)}${Math.max(students.length * LAYOUT.blockRows, LAYOUT.blockRows)}`);
  return { xml: output, notes };
}

/**
 * 填充「排名」：保留两行表头，克隆样板行写入名次。
 * 无名次时：出场次数为 0 留空（未参评），其余指标写「—」。
 */
export function buildRankSheet(sheetXml, bookXml, students, styles) {
  const sheetData = /<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/.exec(sheetXml);
  if (!sheetData) throw Error('Excel 模板缺少 sheetData。');
  const rowsXml = splitElements(sheetData[0], 'row');
  const kept = [];
  let prototype = null;
  for (const rowXml of rowsXml) {
    const row = parseRow(rowXml);
    const number = Number(row.attrs.find(([name]) => name === 'r')?.[1]);
    if (number < LAYOUT.rankFirstRow) kept.push(rowXml);
    else if (!prototype) prototype = row;
  }
  if (!prototype) throw Error('Excel 模板的排名表缺少样板行。');

  const styleOfColumn = (column) => prototype.cells.find((cell) => cell.col === column)?.s;
  const rows = [];
  students.forEach((student, index) => {
    const overrides = new Map();
    const chip = RECRUIT_CHIPS[student.recruit];
    setCell(overrides, 1, index + 1);
    setCell(overrides, 2, student.name || null,
      chip ? styles.styleForCell(styleOfColumn(2), { fill: chip.fill }) : undefined);
    setCell(overrides, 3,
      student.recruit ? RECRUIT_SHORT[student.recruit] ?? student.recruit : null,
      chip ? styles.styleForCell(styleOfColumn(3), { fill: chip.fill }) : undefined);

    let column = 4;
    for (const panel of student.panels) {
      for (let metric = 0; metric < 4; metric += 1) {
        const rank = panel.ranks[metric];
        const stylesBase = styleOfColumn(column);
        if (rank) {
          const highlight = RANK_HIGHLIGHT[rank[0]];
          setCell(overrides, column, rank[0],
            highlight ? styles.styleForCell(stylesBase, highlight) : styles.styleFor(stylesBase, RANK_PLAIN));
        } else if (metric === 0 && !panel.metrics[0]) {
          setCell(overrides, column, null);
        } else {
          setCell(overrides, column, '—', styles.styleFor(stylesBase, RANK_EMPTY));
        }
        column += 1;
      }
    }
    rows.push(renderRow(prototype, LAYOUT.rankFirstRow + index, overrides));
  });

  const last = LAYOUT.rankFirstRow + Math.max(students.length, 1) - 1;
  const lastLetter = columnLetter(LAYOUT.rankLastColumn);
  let output = sheetXml.replace(sheetData[0], () => `<sheetData>${kept.join('')}${rows.join('')}</sheetData>`);
  // autoFilter 可能带 sortState 子元素，只能改 ref 属性。
  output = output.replace(/<autoFilter\b[^>]*>/, (tag) => tag.replace(/ref="[^"]*"/, `ref="A2:${lastLetter}${last}"`));
  output = output.replace(/<sortState\b[^>]*>[\s\S]*?<\/sortState>/,
    () => `<sortState ref="A3:${lastLetter}${last}"><sortCondition ref="A2:A${last}"/></sortState>`);
  output = replaceDimension(output, `A1:${lastLetter}${last}`);

  return { xml: output, book: bookXml };
}

export function buildNotes(commentsXml, vmlXml, notes) {
  const authors = `<authors><author>${escapeXml(NOTE_AUTHOR)}</author></authors>`;
  const list = notes.map((note) => `<comment ref="A${note.row}" authorId="0" shapeId="0">`
    + `<text><t xml:space="preserve">${escapeXml(note.text)}</t></text></comment>`).join('');
  const comments = commentsXml
    .replace(/<authors\b[^>]*>[\s\S]*?<\/authors>/, () => authors)
    .replace(/<commentList\b[^>]*>[\s\S]*?<\/commentList>/, () => `<commentList>${list}</commentList>`);

  const shape = /<(?:[A-Za-z0-9]+:)?shape\b[^>]*>[\s\S]*?<\/(?:[A-Za-z0-9]+:)?shape>/.exec(vmlXml);
  if (!notes.length) {
    return { comments, vml: shape ? vmlXml.replace(shape[0], () => '') : vmlXml };
  }
  if (!shape) throw Error('Excel 模板缺少批注形状。');

  const idPattern = /\sid="[^"]*"/;
  const rowPattern = /<([A-Za-z0-9]+:)?Row>\d+<\/([A-Za-z0-9]+:)?Row>/;

  const shapes = notes.map((note, index) => {
    let clone = shape[0];
    if (idPattern.test(clone)) clone = clone.replace(idPattern, () => ` id="_x0000_s${1026 + index}"`);
    clone = clone.replace(rowPattern, (match, openNs = '', closeNs = '') => `<${openNs}Row>${note.row - 1}</${closeNs}Row>`);
    return clone;
  }).join('');

  const vml = vmlXml.replace(shape[0], () => shapes);
  return { comments, vml };
}

/**
 * 生成工作簿。
 * @param {{template: ArrayBuffer|Uint8Array, students: object[], JSZip: object}} input
 * @returns {Promise<Uint8Array>}
 */
export async function buildWorkbook({ template, students, JSZip }) {
  if (!JSZip?.loadAsync) throw Error('缺少 JSZip，无法生成 Excel。');
  if (!Array.isArray(students)) throw Error('缺少统计结果。');

  const zip = await JSZip.loadAsync(template);
  const bookXml = await readPart(zip, 'xl/workbook.xml');
  const relsXml = await readPart(zip, 'xl/_rels/workbook.xml.rels');
  const paths = resolveSheetPaths(bookXml, relsXml);
  const mainPath = paths.get(MAIN_SHEET);
  const rankPath = paths.get(RANK_SHEET);
  if (!mainPath || !rankPath) throw Error('Excel 模板缺少「正表」或「排名」工作表。');

  const [mainXml, rankXml, stylesXml] = await Promise.all([
    readPart(zip, mainPath),
    readPart(zip, rankPath),
    readPart(zip, 'xl/styles.xml'),
  ]);

  const styles = createStyleEditor(stylesXml);
  const main = buildMainSheet(mainXml, students, styles);
  const rank = buildRankSheet(rankXml, bookXml, students, styles);

  zip.file(mainPath, main.xml);
  zip.file(rankPath, rank.xml);
  zip.file('xl/workbook.xml', rank.book);
  zip.file('xl/styles.xml', styles.serialize());

  const commentPath = Object.keys(zip.files).find((name) => /^xl\/comments\/.*\.xml$/.test(name) || /^xl\/comments\d*\.xml$/.test(name));
  const vmlPath = Object.keys(zip.files).find((name) => /^xl\/drawings\/.*\.vml$/.test(name));
  if (commentPath && vmlPath) {
    const [commentsXml, vmlXml] = await Promise.all([readPart(zip, commentPath), readPart(zip, vmlPath)]);
    const notes = buildNotes(commentsXml, vmlXml, main.notes);
    zip.file(commentPath, notes.comments);
    zip.file(vmlPath, notes.vml);
  }

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: XLSX_MIME });
}
