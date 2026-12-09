// 就业统计工作簿填充：输入模板 xlsx 字节与统计结果，输出 xlsx 字节。
// 纯字符串 + JSZip 实现，不依赖 DOM，因此可在 Node 里直接测试。
//
// 只改写模板中必要的 Open XML 部件，样式、列宽、打印设置等全部沿用模板。

import {
  ARMOR_COLORS,
  BRACKET_RATE_LABELS,
  BRACKET_SHORT,
  BUILD_LABELS,
  battleLabel,
  markText,
} from './statistics.mjs';

/** 与 scripts/usage_excel_template.py 中的常量保持一致。 */
export const LAYOUT = {
  blockRows: 20,
  panelStart: 6,
  panelWidth: 5,
  listStartRow: 6,
  listRows: 12,
  noteRow: 18,
  rankHeaderRow: 10,
  rankFirstRow: 11,
  rankLastColumn: 19,
  lastColumn: 25,
};

export const MAIN_SHEET = '正表';
export const RANK_SHEET = '排名';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const RANK_COLORS = ['FF000000', 'FFFF00F0', 'FFFF0000', 'FFFF6F00', 'FF184E32'];
const BAR_COLOR = 'FF638EC6';
const OVER_COLOR = 'FFFF0000';
const NOTE_AUTHOR = '就业统计生成器';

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
  const runs = value.runs.map((run) => (run.color
    ? `<r><rPr><color rgb="${run.color}"/></rPr><t xml:space="preserve">${escapeXml(run.text)}</t></r>`
    : `<r><t xml:space="preserve">${escapeXml(run.text)}</t></r>`)).join('');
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

/** 为「名次」单元格按名次追加专属字体色。 */
function createStyleEditor(stylesXml) {
  const fontsBlock = /<fonts\b[^>]*>[\s\S]*?<\/fonts>/.exec(stylesXml);
  const xfsBlock = /<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/.exec(stylesXml);
  if (!fontsBlock || !xfsBlock) throw Error('Excel 模板样式表损坏。');

  const fonts = splitElements(fontsBlock[0], 'font');
  const xfs = splitElements(xfsBlock[0], 'xf');
  const addedFonts = [];
  const addedXfs = [];
  const cache = new Map();

  function styleFor(baseStyleId, rgb) {
    const key = `${baseStyleId}:${rgb}`;
    if (cache.has(key)) return cache.get(key);
    const baseXf = xfs[Number(baseStyleId) || 0] ?? xfs[0];
    const baseFontId = Number(attributeMap(openTagOf(baseXf)).fontId ?? 0);
    const baseFont = fonts[baseFontId] ?? fonts[0];
    const fontIndex = fonts.length + addedFonts.length;
    addedFonts.push(withFontColor(baseFont, rgb));
    const xfIndex = xfs.length + addedXfs.length;
    addedXfs.push(withFontId(baseXf, fontIndex));
    cache.set(key, xfIndex);
    return xfIndex;
  }

  function serialize() {
    const fontsXml = `<fonts count="${fonts.length + addedFonts.length}">${fonts.join('')}${addedFonts.join('')}</fonts>`;
    const xfsXml = `<cellXfs count="${xfs.length + addedXfs.length}">${xfs.join('')}${addedXfs.join('')}</cellXfs>`;
    return stylesXml
      .replace(fontsBlock[0], () => fontsXml)
      .replace(xfsBlock[0], () => xfsXml);
  }

  return { styleFor, serialize };
}

function insertAfterMergeCells(sheetXml, fragment) {
  if (!fragment) return sheetXml;
  const anchor = sheetXml.indexOf('</mergeCells>');
  if (anchor >= 0) {
    const at = anchor + '</mergeCells>'.length;
    return sheetXml.slice(0, at) + fragment + sheetXml.slice(at);
  }
  const fallback = sheetXml.indexOf('</sheetData>');
  if (fallback < 0) throw Error('Excel 模板工作表结构损坏。');
  const at = fallback + '</sheetData>'.length;
  return sheetXml.slice(0, at) + fragment + sheetXml.slice(at);
}

function replaceDimension(sheetXml, ref) {
  const replaced = sheetXml.replace(/<dimension\b[^>]*\/>/, () => `<dimension ref="${ref}"/>`);
  if (replaced === sheetXml && !/<dimension\b/.test(sheetXml)) {
    return sheetXml.replace('<sheetFormatPr', () => `<dimension ref="${ref}"/><sheetFormatPr`);
  }
  return replaced;
}

function dataBarRule(ref, priority, rgb) {
  return `<conditionalFormatting sqref="${ref}"><cfRule type="dataBar" priority="${priority}">`
    + '<dataBar showValue="1" minLength="10" maxLength="90">'
    + '<cfvo type="num" val="0"/><cfvo type="num" val="1"/>'
    + `<color rgb="${rgb}"/></dataBar></cfRule></conditionalFormatting>`;
}

/**
 * 填充「正表」：每个学生克隆模板里的 20 行区块。
 * 返回新的工作表 XML 与需要写入批注的条目。
 */
export function buildMainSheet(sheetXml, students, styles) {
  const sheetData = /<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/.exec(sheetXml);
  if (!sheetData) throw Error('Excel 模板缺少 sheetData。');
  const prototypes = splitElements(sheetData[0], 'row').map(parseRow);
  if (prototypes.length < LAYOUT.blockRows) throw Error('Excel 模板的学生区块不完整。');

  const mergeBlock = /<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/.exec(sheetXml);
  const baseMerges = mergeBlock ? splitElements(mergeBlock[0], 'mergeCell').map((element) => attributeMap(openTagOf(element)).ref) : [];

  const rows = [];
  const merges = [];
  const conditions = [];
  const notes = [];
  let priority = 1;

  students.forEach((student, index) => {
    const start = index * LAYOUT.blockRows + 1;
    const overridesByRow = new Map();
    const overridesFor = (offset) => {
      const row = start + offset - 1;
      if (!overridesByRow.has(row)) overridesByRow.set(row, new Map());
      return overridesByRow.get(row);
    };

    // —— 左侧身份信息 ——
    setCell(overridesFor(1), 1, student.name || null);
    setCell(overridesFor(2), 3, student.type || null);
    setCell(overridesFor(3), 3, student.released ? `${String(student.released).replaceAll('-', '/')}实装` : null);
    setCell(overridesFor(4), 3, student.role || null);

    // —— 左侧就业列表 ——
    const visible = student.raidRows.slice(0, LAYOUT.listRows);
    visible.forEach((record, offset) => {
      const row = overridesFor(LAYOUT.listStartRow + offset);
      record.marks.forEach((hits, bracket) => setCell(row, bracket + 1, hits.length ? '✔' : null));
      const armors = [...new Set(record.marks.flat().filter((armor) => ARMOR_COLORS[armor]))];
      setCell(row, 5, armors.length
        ? { runs: [...armors.map((armor) => ({ color: ARMOR_COLORS[armor], text: '▍' })), { text: battleLabel(record.battle) }] }
        : battleLabel(record.battle));
    });
    const overflow = student.raidRows.slice(LAYOUT.listRows);
    if (overflow.length) {
      setCell(overridesFor(LAYOUT.noteRow), 1, `另有 ${overflow.length} 个就业场次，详见本格批注。`);
      const text = overflow
        .map((record) => `${battleLabel(record.battle)}  ${markText(record.marks)}`)
        .join('\n');
      notes.push({ row: start + LAYOUT.noteRow - 1, text });
    }

    // —— 右侧四个分段面板 ——
    student.panels.forEach((panel, bracket) => {
      const left = LAYOUT.panelStart + bracket * LAYOUT.panelWidth;
      const valueColumn = left + 3;
      const rankColumn = left + 4;
      const [count, average, peak, own] = panel.metrics;

      const bars = [
        [3, valueColumn, average],
        [4, valueColumn, peak],
        [6, valueColumn, own],
      ];
      for (const [offset, column, metric] of bars) {
        if (metric == null) continue;
        const ref = `${columnLetter(column)}${start + offset - 1}`;
        conditions.push(dataBarRule(ref, priority++, metric > 100 ? OVER_COLOR : BAR_COLOR));
      }

      const rankCells = [[2, 0], [3, 1], [4, 2], [6, 3]];
      for (const [offset, metric] of rankCells) {
        const rank = panel.ranks[metric];
        const row = overridesFor(offset);
        if (!rank) {
          setCell(row, rankColumn, null);
          continue;
        }
        const base = prototypes[offset - 1].cells.find((cell) => cell.col === rankColumn)?.s;
        const rgb = RANK_COLORS[rank[0]] ?? RANK_COLORS[0];
        setCell(row, rankColumn, `#${rank[0]}/${rank[1]}`, styles.styleFor(base, rgb));
      }

      setCell(overridesFor(2), valueColumn, count);
      setCell(overridesFor(3), valueColumn, rate(average));
      setCell(overridesFor(4), valueColumn, rate(peak));
      setCell(overridesFor(6), valueColumn, rate(own));
      setCell(overridesFor(5), left, panel.best ? battleLabel(panel.best.battle, { armor: true }) : null);
      setCell(overridesFor(7), left, panel.topOwn ? battleLabel(panel.topOwn.battle, { armor: true }) : null);

      for (let block = 0; block < 3; block += 1) {
        const top = 9 + block * 3;
        const detail = panel.details[block];
        const header = overridesFor(top);
        const labels = overridesFor(top + 1);
        const values = overridesFor(top + 2);

        setCell(header, left, detail ? battleLabel(detail.battle, { armor: true }) : null);
        setCell(header, left + 1, detail ? BRACKET_RATE_LABELS[bracket] : null);
        setCell(header, left + 2, detail ? rate(detail.u) : null);
        setCell(header, left + 3, detail ? '自出占比' : null);
        setCell(header, left + 4, detail ? rate(detail.p) : null);
        BUILD_LABELS.forEach((label, offset) => setCell(labels, left + offset, detail ? label : null));
        (detail?.s ?? []).forEach((percent, offset) => setCell(values, left + offset, detail ? rate(percent) : null));
        for (let offset = (detail?.s ?? []).length; offset < 5; offset += 1) setCell(values, left + offset, null);

        if (detail) {
          const ref = `${columnLetter(left + 2)}${start + top - 1}`;
          conditions.push(dataBarRule(ref, priority++, detail.u > 100 ? OVER_COLOR : BAR_COLOR));
        }
      }
    });

    for (let offset = 1; offset <= LAYOUT.blockRows; offset += 1) {
      const row = start + offset - 1;
      rows.push(renderRow(prototypes[offset - 1], row, overridesByRow.get(row) ?? new Map()));
    }
    for (const ref of baseMerges) {
      merges.push(`<mergeCell ref="${shiftRefs(ref, index * LAYOUT.blockRows)}"/>`);
    }
  });

  let output = sheetXml.replace(sheetData[0], () => `<sheetData>${rows.join('')}</sheetData>`);
  if (mergeBlock) {
    output = output.replace(mergeBlock[0], () => `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>`);
  }
  output = insertAfterMergeCells(output, conditions.join(''));
  output = replaceDimension(output, `A1:${columnLetter(LAYOUT.lastColumn)}${Math.max(students.length * LAYOUT.blockRows, LAYOUT.blockRows)}`);
  return { xml: output, notes };
}

/** 填充「排名」：保留表头，克隆样板行写入名次。 */
export function buildRankSheet(sheetXml, bookXml, students) {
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

  const rows = [];
  students.forEach((student, index) => {
    const overrides = new Map();
    setCell(overrides, 1, index + 1);
    setCell(overrides, 2, student.name || null);
    setCell(overrides, 3, student.released ? String(student.released).replaceAll('-', '/') : null);
    let column = 4;
    for (const panel of student.panels) {
      for (const rank of panel.ranks) {
        setCell(overrides, column, rank ? rank[0] : null);
        column += 1;
      }
    }
    rows.push(renderRow(prototype, LAYOUT.rankFirstRow + index, overrides));
  });

  const last = LAYOUT.rankHeaderRow + Math.max(students.length, 1);
  const lastLetter = columnLetter(LAYOUT.rankLastColumn);
  let output = sheetXml.replace(sheetData[0], () => `<sheetData>${kept.join('')}${rows.join('')}</sheetData>`);
  output = output.replace(/<autoFilter\b[^>]*\/>/, () => `<autoFilter ref="A${LAYOUT.rankHeaderRow}:${lastLetter}${last}"/>`);
  output = replaceDimension(output, `A1:${lastLetter}${last}`);

  const book = bookXml.replace(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g, (element, attrs, text) => {
    const map = Object.fromEntries(parseAttributes(`<definedName${attrs}>`));
    if (map.name !== '_xlnm.Print_Area' && map.name !== '_xlnm._FilterDatabase') return element;
    const prefix = text.slice(0, text.indexOf('!') + 1);
    const ref = map.name === '_xlnm.Print_Area'
      ? `$A$1:$${lastLetter}$${last}`
      : `$A$${LAYOUT.rankHeaderRow}:$${lastLetter}$${last}`;
    return `<definedName${attrs}>${prefix}${ref}</definedName>`;
  });

  return { xml: output, book };
}

/** 重建批注：备注作者、正文与 VML 形状。 */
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
  const rank = buildRankSheet(rankXml, bookXml, students);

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
