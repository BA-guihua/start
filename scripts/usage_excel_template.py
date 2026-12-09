#!/usr/bin/env python
"""确定性地生成 usage/excel/template.xlsx。

模板只包含「正表」的 1 个学生区块（20 行 × 25 列）与「排名」的 1 行数据样板，
浏览器端用 JSZip 克隆这些样板行并回填数据（见 usage/excel/workbook.mjs）。

用法：
    python scripts/usage_excel_template.py [输出路径]

重复运行产物字节一致（固定文档属性 + 固定 zip 时间戳）。
"""

from __future__ import annotations

import shutil
import sys
import zipfile
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "usage" / "excel" / "template.xlsx"

# —— 与 usage/excel/workbook.mjs 的 LAYOUT 保持一致 ——
BLOCK_ROWS = 20          # 每个学生占用的行数
FIRST_COLUMN = 1         # A
LAST_COLUMN = 25         # Y
PANEL_START = 6          # F：第一个分段面板的起始列
PANEL_WIDTH = 5          # 每个分段面板占 5 列
LIST_START_ROW = 6       # 正表左侧就业列表起始行（区块内）
LIST_ROWS = 12           # 就业列表可见行数
NOTE_ROW = 18            # 溢出提示所在行（区块内）
RANK_SHEET_HEADER_ROW = 10
RANK_SHEET_FIRST_ROW = 11
RANK_LAST_COLUMN = 19    # S

FONT_NAME = "Microsoft YaHei"
INK = "FF172C46"
MUTED = "FF536A84"
ACCENT = "FF17699C"
LINE = "FFD9E6F4"
STRONG_LINE = "FF9DB9D4"
HEADER_FILL = "FFEAF2FA"
NOTE_FILL = "FFFFF8E7"

THIN = Side(style="thin", color=LINE)
SEPARATOR = Side(style="medium", color=STRONG_LINE)
GRID = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
BOTTOM_ONLY = Border(bottom=SEPARATOR)

RATE_FORMAT = "0.0%"
COUNT_FORMAT = "0"
RANK_FORMAT = "@"

BRACKET_TITLES = ["一档 · 前 20,000 名", "Lunatic 难度", "前 1,000 名", "前 100 名"]
BRACKET_SHORT = ["一档", "Lunatic", "前1000", "前100"]
METRIC_LABELS = ["出场次数", "平均使用率", "最高使用率", "最高使用率场次", "最高自出率", "最高自出场次"]
RANK_HEADERS = ["次数名次", "平均名次", "最高名次", "自出名次"]


def panel_left(index: int) -> int:
    return PANEL_START + index * PANEL_WIDTH


def style_cell(cell, *, font=None, fill=None, border=GRID, align=None, number_format=None):
    if font is not None:
        cell.font = font
    if fill is not None:
        cell.fill = fill
    if border is not None:
        cell.border = border
    if align is not None:
        cell.alignment = align
    if number_format is not None:
        cell.number_format = number_format


def build_main_sheet(ws) -> None:
    ws.title = "正表"
    ws.sheet_view.showGridLines = False

    widths = {1: 6, 2: 6, 3: 6, 4: 6, 5: 26}
    for index in range(4):
        left = panel_left(index)
        widths[left] = 13
        widths[left + 1] = 9
        widths[left + 2] = 9
        widths[left + 3] = 11
        widths[left + 4] = 9
    for column, width in widths.items():
        ws.column_dimensions[get_column_letter(column)].width = width

    heights = {1: 24, 8: 6, 18: 18, 19: 6, 20: 8}
    for row in range(1, BLOCK_ROWS + 1):
        ws.row_dimensions[row].height = heights.get(row, 17 if row <= 7 else 15)

    base_font = Font(name=FONT_NAME, size=10, color=INK)
    small_font = Font(name=FONT_NAME, size=9, color=MUTED)
    bold_font = Font(name=FONT_NAME, size=10, bold=True, color=INK)
    title_font = Font(name=FONT_NAME, size=13, bold=True, color=INK)
    panel_font = Font(name=FONT_NAME, size=10, bold=True, color="FFFFFFFF")
    mark_font = Font(name=FONT_NAME, size=10, bold=True, color=ACCENT)

    center = Alignment(horizontal="center", vertical="center")
    left = Alignment(horizontal="left", vertical="center")
    right = Alignment(horizontal="right", vertical="center")

    # 先给整块铺默认样式，再逐格覆盖。
    for row in range(1, BLOCK_ROWS + 1):
        for column in range(FIRST_COLUMN, LAST_COLUMN + 1):
            cell = ws.cell(row=row, column=column)
            border = GRID if row not in (8, 19) else Border()
            if row == 20:
                border = BOTTOM_ONLY
            style_cell(
                cell,
                font=base_font,
                border=border,
                align=center if row != 20 else Alignment(vertical="center"),
            )

    # —— 左侧：身份与就业列表 ——
    style_cell(ws["A1"], font=title_font, align=left, fill=PatternFill("solid", fgColor=HEADER_FILL))
    for row, label in ((2, "类型"), (3, "实装日"), (4, "定位")):
        style_cell(ws.cell(row=row, column=1), font=small_font, align=left)
        style_cell(ws.cell(row=row, column=3), font=base_font, align=left)
    for column in range(1, 5):
        style_cell(ws.cell(row=5, column=column), font=small_font, fill=PatternFill("solid", fgColor=HEADER_FILL))
    ws.cell(row=5, column=1, value=BRACKET_SHORT[0])
    ws.cell(row=5, column=2, value=BRACKET_SHORT[1])
    ws.cell(row=5, column=3, value=BRACKET_SHORT[2])
    ws.cell(row=5, column=4, value=BRACKET_SHORT[3])
    style_cell(ws.cell(row=5, column=5), font=small_font, align=left, fill=PatternFill("solid", fgColor=HEADER_FILL))
    ws.cell(row=5, column=5, value="赛季")

    for row in range(LIST_START_ROW, LIST_START_ROW + LIST_ROWS):
        for column in range(1, 5):
            style_cell(ws.cell(row=row, column=column), font=mark_font)
        style_cell(ws.cell(row=row, column=5), font=small_font, align=left)

    style_cell(ws.cell(row=NOTE_ROW, column=1), font=small_font, align=left,
               fill=PatternFill("solid", fgColor=NOTE_FILL))

    # —— 右侧：四个分段面板 ——
    for index in range(4):
        left_column = panel_left(index)
        label_column = left_column
        value_column = left_column + 3
        rank_column = left_column + 4

        style_cell(ws.cell(row=1, column=label_column), font=panel_font,
                   fill=PatternFill("solid", fgColor=ACCENT))
        ws.cell(row=1, column=label_column, value=BRACKET_TITLES[index])

        for row, label in ((2, METRIC_LABELS[0]), (3, METRIC_LABELS[1]), (4, METRIC_LABELS[2]),
                           (6, METRIC_LABELS[4])):
            style_cell(ws.cell(row=row, column=label_column), font=small_font, align=left)
            ws.cell(row=row, column=label_column, value=label)

        style_cell(ws.cell(row=2, column=value_column), font=bold_font, number_format=COUNT_FORMAT)
        style_cell(ws.cell(row=3, column=value_column), font=bold_font, align=right, number_format=RATE_FORMAT)
        style_cell(ws.cell(row=4, column=value_column), font=bold_font, align=right, number_format=RATE_FORMAT)
        style_cell(ws.cell(row=6, column=value_column), font=bold_font, align=right, number_format=RATE_FORMAT)

        for row in (2, 3, 4, 6):
            style_cell(ws.cell(row=row, column=rank_column), font=bold_font, number_format=RANK_FORMAT)

        for row, label in ((5, METRIC_LABELS[3]), (7, METRIC_LABELS[5])):
            style_cell(ws.cell(row=row, column=label_column), font=small_font, align=left)
            ws.cell(row=row, column=label_column, value=label)

        # 三个明细块：赛季 / 使用率 / 开专分布
        for block in range(3):
            top = 9 + block * 3
            style_cell(ws.cell(row=top, column=left_column), font=small_font, align=left)
            style_cell(ws.cell(row=top, column=left_column + 1), font=small_font)
            style_cell(ws.cell(row=top, column=left_column + 2), font=bold_font, align=right,
                       number_format=RATE_FORMAT)
            style_cell(ws.cell(row=top, column=left_column + 3), font=small_font)
            style_cell(ws.cell(row=top, column=left_column + 4), font=bold_font, align=right,
                       number_format=RATE_FORMAT)
            for offset in range(5):
                style_cell(ws.cell(row=top + 1, column=left_column + offset), font=small_font,
                           fill=PatternFill("solid", fgColor=HEADER_FILL))
                style_cell(ws.cell(row=top + 2, column=left_column + offset), font=base_font,
                           align=right, number_format=RATE_FORMAT)

    # —— 合并单元格（每块一份，浏览器端按学生整体平移） ——
    merges = ["A1:E1", "A2:B2", "C2:E2", "A3:B3", "C3:E3", "A4:B4", "C4:E4", f"A{NOTE_ROW}:E{NOTE_ROW}"]
    for index in range(4):
        left_letter = get_column_letter(panel_left(index))
        label_end = get_column_letter(panel_left(index) + 2)
        panel_end = get_column_letter(panel_left(index) + 4)
        merges.append(f"{left_letter}1:{panel_end}1")
        for row in (2, 3, 4, 6):
            merges.append(f"{left_letter}{row}:{label_end}{row}")
        for row in (5, 7):
            merges.append(f"{left_letter}{row}:{panel_end}{row}")
    for reference in merges:
        ws.merge_cells(reference)

    # 溢出提示写在批注里；模板自带一条批注，保证 comments / vml 部件存在。
    ws.cell(row=NOTE_ROW, column=1).comment = Comment("模板批注，生成时会被覆盖。", "就业统计生成器")

    ws.page_setup.orientation = "landscape"
    ws.print_options.horizontalCentered = True


def build_rank_sheet(ws) -> None:
    ws.title = "排名"
    ws.sheet_view.showGridLines = False
    ws.freeze_panes = f"A{RANK_SHEET_FIRST_ROW}"

    widths = {1: 6, 2: 16, 3: 12}
    for column in range(4, RANK_LAST_COLUMN + 1):
        widths[column] = 9.5
    for column, width in widths.items():
        ws.column_dimensions[get_column_letter(column)].width = width

    ws.row_dimensions[1].height = 26
    ws.row_dimensions[9].height = 20
    ws.row_dimensions[RANK_SHEET_HEADER_ROW].height = 20

    base_font = Font(name=FONT_NAME, size=10, color=INK)
    small_font = Font(name=FONT_NAME, size=9, color=MUTED)
    bold_font = Font(name=FONT_NAME, size=10, bold=True, color=INK)
    title_font = Font(name=FONT_NAME, size=14, bold=True, color=INK)
    panel_font = Font(name=FONT_NAME, size=10, bold=True, color="FFFFFFFF")

    center = Alignment(horizontal="center", vertical="center")
    left = Alignment(horizontal="left", vertical="center")

    last_letter = get_column_letter(RANK_LAST_COLUMN)

    ws.cell(row=1, column=1, value="就业统计 · 排名")
    style_cell(ws.cell(row=1, column=1), font=title_font, align=left)
    ws.merge_cells(f"A1:{last_letter}1")

    notes = [
        "名次格式：名次 / 参评人数；各分段、各指标单独排名，未参评的名次留空。",
        "出场次数：按期去重，同一期大决战的多种护甲只计一次。",
        "平均使用率：同一分段只出场一期时留空。",
        "最高使用率 / 最高自出率：取该分段内的极值。",
    ]
    for offset, text in enumerate(notes):
        row = 2 + offset
        ws.cell(row=row, column=1, value=text)
        style_cell(ws.cell(row=row, column=1), font=small_font, align=left)
        ws.merge_cells(f"A{row}:{last_letter}{row}")

    # 分组表头（分段）
    style_cell(ws.cell(row=9, column=1), font=bold_font, fill=PatternFill("solid", fgColor=HEADER_FILL))
    ws.cell(row=9, column=1, value="学生")
    ws.merge_cells("A9:C9")
    for index, title in enumerate(BRACKET_TITLES):
        column = 4 + index * 4
        style_cell(ws.cell(row=9, column=column), font=panel_font,
                   fill=PatternFill("solid", fgColor=ACCENT))
        ws.cell(row=9, column=column, value=title)
        ws.merge_cells(f"{get_column_letter(column)}9:{get_column_letter(column + 3)}9")

    headers = ["序号", "姓名", "实装日"]
    for _ in range(4):
        headers.extend(RANK_HEADERS)
    for column, text in enumerate(headers, start=1):
        cell = ws.cell(row=RANK_SHEET_HEADER_ROW, column=column, value=text)
        style_cell(cell, font=bold_font, fill=PatternFill("solid", fgColor=HEADER_FILL))

    # 数据样板行
    for column in range(1, RANK_LAST_COLUMN + 1):
        cell = ws.cell(row=RANK_SHEET_FIRST_ROW, column=column)
        style_cell(cell, font=base_font, align=left if column in (2, 3) else center,
                   number_format=COUNT_FORMAT if column >= 4 else None)

    ws.auto_filter.ref = f"A{RANK_SHEET_HEADER_ROW}:{last_letter}{RANK_SHEET_FIRST_ROW}"
    ws.print_area = f"A1:{last_letter}{RANK_SHEET_FIRST_ROW}"
    ws.page_setup.orientation = "landscape"
    ws.print_options.horizontalCentered = True


def normalize_package(source: Path, target: Path) -> None:
    """固定 zip 条目时间戳与顺序，保证重复生成字节一致。"""
    with zipfile.ZipFile(source) as archive:
        items = [(name, archive.read(name)) for name in archive.namelist()]
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in items:
            info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o600 << 16
            archive.writestr(info, data)


def build(output: Path = DEFAULT_OUTPUT) -> Path:
    workbook = Workbook()
    build_main_sheet(workbook.active)
    build_rank_sheet(workbook.create_sheet("排名"))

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
        normalize_package(temporary, output)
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
