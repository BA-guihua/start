#!/usr/bin/env python
"""确定性地生成 usage/excel/template.xlsx。

模板只带样式与固定标签，不带任何学生数据：

- 「正表」= 1 个有数据区块（第 1–25 行）+ 1 个无数据区块（第 26–50 行）；
- 「排名」= 两行表头 + 1 行数据样板。

浏览器端用 JSZip 克隆这些样板行并回填数据（见 usage/excel/workbook.mjs）。
区块样式表来自 scripts/usage_excel_layout.json，由 extract_excel_layout.py
从参考工作簿抽取而来。

用法：
    python scripts/usage_excel_template.py [输出路径]

重复运行产物字节一致（固定文档属性 + 固定 zip 时间戳）。
"""

from __future__ import annotations

import json
import re
import sys
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import column_index_from_string, get_column_letter
from openpyxl.worksheet.filters import SortCondition, SortState
from openpyxl.worksheet.properties import PageSetupProperties
from openpyxl.worksheet.views import Selection

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "usage" / "excel" / "template.xlsx"
LAYOUT_FILE = Path(__file__).with_name("usage_excel_layout.json")

# —— 与 usage/excel/workbook.mjs 的 LAYOUT 保持一致 ——
BLOCK_ROWS = 25          # 每个学生占用的行数
LAST_COLUMN = 26         # Z：装饰列
PANEL_START = 6          # F：第一个分段面板的起始列
PANEL_WIDTH = 5          # 每个分段面板占 5 列
LIST_START_ROW = 11      # 左侧就业列表起始行（区块内）
LIST_ROWS = 12           # 就业列表可见行数
NOTE_ROW = 22            # 就业列表溢出提示所在行（区块内）
RANK_FIRST_ROW = 3       # 「排名」数据首行
RANK_LAST_COLUMN = 19    # S

MAIN_WIDTHS = {1: 3.33203125, 2: 3.33203125, 3: 3.33203125, 4: 3.33203125, 5: 17.88671875, 26: 13.6640625}
MAIN_MARGINS = {"left": 0.7, "right": 0.7, "top": 0.75, "bottom": 0.75, "header": 0.3, "footer": 0.3}
RANK_MARGINS = {"left": 0.75, "right": 0.75, "top": 1.0, "bottom": 1.0, "header": 0.5, "footer": 0.5}
PHONETIC_PR = '<phoneticPr fontId="68" type="noConversion"/>'
# openpyxl 保存时会把 modified 改成当前时间，这里回填固定值，保证重复生成字节一致。
CORE_MODIFIED = '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:modified>'
NOTE_AUTHOR = "就业统计生成器"

# —— 固定标签（学生数据由浏览器端覆盖） ——
PANEL_TITLES = ["Ⅰ 一档", "Ⅱ Lunatic", "Ⅲ 前1000名", "Ⅳ 前100名"]
COUNT_LABELS = ["一档出场次数", "Lunatic攻略次数", "前1000名出场次数", "前100名出场次数"]
PEAK_LABELS = ["最高一档使用率", "最高Lunatic使用率", "最高前1000名使用率", "最高前100名使用率"]
OWN_LABELS = ["最高一档自出率", "最高Lunatic自出率", "最高前1000名自出率", "最高前100名自出率"]
RATE_LABELS = ["一档使用率", "Lunatic使用率", "前1000使用率", "前100名使用率"]
BUILD_LABELS = ["未开专", "S1", "S2", "S3", "S4"]
AVERAGE_LABEL = "出场当期平均使用率"
BEST_LABEL = "最佳时刻"
SELF_RATE_LABEL = "自出占比"
CHIP_PLACEHOLDER = "常驻"
NAME_PLACEHOLDER = "学生名"
DATE_PLACEHOLDER = "2026/01/01实装"
ROLE_PLACEHOLDER = "定位"
CHECK_MARK = "✔"
DECORATION = " ▍▍▍▍"
NODATA_TITLE = "数据正在收集中……"
NODATA_NOTE = "该学生实装时间太短，可靠的出场数据不足。\n给学生们一些时间来证明自己吧！"


def make_side(value: list[str] | None) -> Side | None:
    if not value:
        return None
    return Side(style=value[0], color=value[1])


def apply_style(cell, style: dict[str, Any]) -> None:
    font = style["font"]
    cell.font = Font(
        name=font["name"],
        size=font["size"],
        bold=font["bold"],
        italic=font["italic"],
        color=font["color"],
    )
    fill = style["fill"]
    if fill["pattern"]:
        cell.fill = PatternFill(patternType=fill["pattern"], fgColor=fill["fg"], bgColor=fill["bg"] or "00000000")
    border = style["border"]
    cell.border = Border(
        left=make_side(border["l"]),
        right=make_side(border["r"]),
        top=make_side(border["t"]),
        bottom=make_side(border["b"]),
    )
    align = style["align"]
    cell.alignment = Alignment(horizontal=align["h"], vertical=align["v"], wrap_text=align["wrap"])
    cell.number_format = style["nf"]


def split_ref(ref: str) -> tuple[int, int]:
    match = re.fullmatch(r"([A-Z]+)(\d+)", ref)
    if not match:
        raise ValueError(f"无法解析单元格：{ref}")
    return int(match.group(2)), column_index_from_string(match.group(1))


def shift_ref(ref: str, offset: int) -> str:
    match = re.fullmatch(r"([A-Z]+\d+):([A-Z]+\d+)", ref)
    if not match:
        raise ValueError(f"无法解析合并区域：{ref}")
    return f"{shift_cell(match.group(1), offset)}:{shift_cell(match.group(2), offset)}"


def shift_cell(ref: str, offset: int) -> str:
    row, column = split_ref(ref)
    return f"{get_column_letter(column)}{row + offset}"


def _put_block_cell(ws, block_row: int, offset: int, column: int, value) -> None:
    ws.cell(row=block_row + offset - 1, column=column).value = value


def _write_identity_placeholders(ws, block_row: int) -> None:
    for offset, column, value in (
        (1, 1, CHECK_MARK),
        (1, 5, DECORATION),
        (2, 1, CHIP_PLACEHOLDER),
        (2, 5, NAME_PLACEHOLDER),
        (9, 1, DATE_PLACEHOLDER),
        (10, 1, ROLE_PLACEHOLDER),
    ):
        _put_block_cell(ws, block_row, offset, column, value)


def write_block_text(ws, block_row: int) -> None:
    """在一条数据区块里写入固定标签；identity 区留给浏览器端覆盖。"""
    _write_identity_placeholders(ws, block_row)
    for index in range(4):
        left = PANEL_START + index * PANEL_WIDTH
        _put_block_cell(ws, block_row, 3, left, PANEL_TITLES[index])
        _put_block_cell(ws, block_row, 4, left, COUNT_LABELS[index])
        _put_block_cell(ws, block_row, 7, left, AVERAGE_LABEL)
        _put_block_cell(ws, block_row, 9, left, PEAK_LABELS[index])
        _put_block_cell(ws, block_row, 11, left, OWN_LABELS[index])
        _put_block_cell(ws, block_row, 13, left, BEST_LABEL)
        for band in range(3):
            top = 14 + band * 3
            _put_block_cell(ws, block_row, top, left + 1, RATE_LABELS[index])
            _put_block_cell(ws, block_row, top, left + 3, SELF_RATE_LABEL)
            for offset, label in enumerate(BUILD_LABELS):
                _put_block_cell(ws, block_row, top + 1, left + offset, label)


def write_nodata_text(ws, block_row: int) -> None:
    """无数据区块：身份区保留，面板区换成占位说明。"""
    _write_identity_placeholders(ws, block_row)
    _put_block_cell(ws, block_row, 3, PANEL_START, NODATA_TITLE)
    _put_block_cell(ws, block_row, 21, PANEL_START, NODATA_NOTE)


def build_main_sheet(ws, layout: dict[str, Any]) -> list[str]:
    ws.title = "正表"
    ws.sheet_properties.tabColor = "FFFF0000"
    ws.sheet_properties.codeName = "正表"
    ws.sheet_view.showGridLines = True
    ws.sheet_format.defaultColWidth = 14.21875
    ws.sheet_format.defaultRowHeight = 18
    ws.sheet_format.customHeight = True

    for column, width in MAIN_WIDTHS.items():
        ws.column_dimensions[get_column_letter(column)].width = width

    merges: list[str] = []
    for index, (key, write_text) in enumerate((("data", write_block_text), ("nodata", write_nodata_text))):
        block = layout[key]
        offset = index * BLOCK_ROWS
        for ref, style_index in block["cells"].items():
            row, column = split_ref(ref)
            apply_style(ws.cell(row=row + offset, column=column), block["styles"][style_index])
        for row, height in block["heights"].items():
            ws.row_dimensions[int(row) + offset].height = height
        write_text(ws, offset + 1)
        merges.extend(shift_ref(ref, offset) for ref in block["merges"])

    # 批注部件必须存在：模板自带一条，生成时由 workbook.mjs 覆盖。
    ws.cell(row=NOTE_ROW, column=1).comment = Comment("模板批注，生成时会被覆盖。", NOTE_AUTHOR)

    for name, value in MAIN_MARGINS.items():
        setattr(ws.page_margins, name, value)
    return merges


def build_rank_sheet(ws, layout: dict[str, Any]) -> list[str]:
    ws.title = "排名"
    ws.sheet_properties.tabColor = "FF00B050"
    ws.sheet_properties.codeName = "Sheet1"
    ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    ws.sheet_view.showGridLines = False
    ws.sheet_view.tabSelected = True
    ws.sheet_view.selection = [Selection(activeCell="G13", sqref="G13")]
    ws.sheet_format.defaultColWidth = 9
    ws.sheet_format.defaultRowHeight = 16.5

    block = layout["rank"]
    for column, width in block["widths"].items():
        ws.column_dimensions[column].width = width
    if "D" in block["widths"]:
        for column in range(column_index_from_string("D") + 1, RANK_LAST_COLUMN + 1):
            ws.column_dimensions[get_column_letter(column)].width = block["widths"]["D"]
    for row, height in block["heights"].items():
        ws.row_dimensions[int(row)].height = height

    for ref, style_index in block["cells"].items():
        row, column = split_ref(ref)
        apply_style(ws.cell(row=row, column=column), block["styles"][style_index])
    for ref, text in block["texts"].items():
        row, column = split_ref(ref)
        ws.cell(row=row, column=column).value = text

    last_letter = get_column_letter(RANK_LAST_COLUMN)
    ws.auto_filter.ref = f"A2:{last_letter}{RANK_FIRST_ROW}"
    ws.auto_filter.sortState = SortState(
        ref=f"A3:{last_letter}{RANK_FIRST_ROW}",
        sortCondition=[SortCondition(ref=f"A2:A{RANK_FIRST_ROW}")],
    )
    ws.print_options.horizontalCentered = True
    ws.page_setup.paperSize = 8
    ws.page_setup.orientation = "landscape"
    for name, value in RANK_MARGINS.items():
        setattr(ws.page_margins, name, value)
    return list(block["merges"])


def inject_after_sheet_data(xml: str, fragment: str) -> str:
    """把 fragment 插到 sheetData 之后（autoFilter / sortState 之后）。"""
    anchor = xml.index("</sheetData>") + len("</sheetData>")
    auto_filter = re.search(r"<autoFilter\b.*?</autoFilter>|<autoFilter\b[^>]*/>", xml)
    if auto_filter and auto_filter.start() >= anchor:
        anchor = auto_filter.end()
    return xml[:anchor] + fragment + xml[anchor:]


def merge_fragment(merges: list[str], phonetic: bool = False) -> str:
    body = "".join(f'<mergeCell ref="{ref}"/>' for ref in merges)
    return f'<mergeCells count="{len(merges)}">{body}</mergeCells>' + (PHONETIC_PR if phonetic else "")


def _sheet_part_from_items(items: list[tuple[str, bytes]], code_name: str) -> str:
    marker = f'codeName="{code_name}"'
    for name, data in items:
        if name.startswith("xl/worksheets/sheet") and name.endswith(".xml"):
            if marker in data.decode("utf-8"):
                return name
    raise RuntimeError(f"找不到 codeName={code_name} 的工作表部件")


def normalize_package(source: Path, target: Path, fragments_by_code_name: dict[str, str]) -> None:
    """注入合并区域与拼音设置，并固定 zip 条目时间戳与顺序（单次读包）。"""
    with zipfile.ZipFile(source) as archive:
        items = [(name, archive.read(name)) for name in archive.namelist()]
    fragments = {
        _sheet_part_from_items(items, code_name): fragment
        for code_name, fragment in fragments_by_code_name.items()
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in items:
            if name == "docProps/core.xml":
                data = re.sub(
                    r"<dcterms:modified[^>]*>[^<]*</dcterms:modified>",
                    CORE_MODIFIED,
                    data.decode("utf-8"),
                ).encode("utf-8")
            if name in fragments:
                data = inject_after_sheet_data(data.decode("utf-8"), fragments[name]).encode("utf-8")
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o600 << 16
            archive.writestr(info, data)


def build(output: Path = DEFAULT_OUTPUT) -> Path:
    layout = json.loads(LAYOUT_FILE.read_text(encoding="utf-8"))
    workbook = Workbook()
    main_merges = build_main_sheet(workbook.active, layout)
    rank_merges = build_rank_sheet(workbook.create_sheet("排名"), layout)

    properties = workbook.properties
    properties.title = "就业统计生成器模板"
    properties.creator = "usage_excel_template.py"
    properties.lastModifiedBy = "usage_excel_template.py"
    properties.created = datetime(2026, 1, 1)
    properties.modified = datetime(2026, 1, 1)

    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.stem + ".tmp.xlsx")
    try:
        workbook.save(temporary)
        normalize_package(
            temporary,
            output,
            {
                "正表": merge_fragment(main_merges, phonetic=True),
                "Sheet1": merge_fragment(rank_merges),
            },
        )
    finally:
        if temporary.exists():
            temporary.unlink()
    return output


def main(argv: list[str]) -> int:
    output = Path(argv[1]) if len(argv) > 1 else DEFAULT_OUTPUT
    path = build(output)
    print(f"已生成模板：{path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
