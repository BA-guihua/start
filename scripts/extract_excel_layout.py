#!/usr/bin/env python
"""从参考工作簿抽取块级样式表，生成 scripts/usage_excel_layout.json。

用法：
    python scripts/extract_excel_layout.py <参考工作簿.xlsx> [输出路径]

只抽样式、合并与尺寸，不抽任何学生数据与文本；文本由
usage_excel_template.py 按固定标签写入，学生数据由浏览器端回填。

参考工作簿是人工维护的（块步长 25 行、共 45 块），本脚本取前两块：
第 1 块作为「有数据」样板、第 36 块作为「无数据」样板。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "scripts" / "usage_excel_layout.json"

BLOCK_ROWS = 25          # 每个学生占用的行数
LAST_COLUMN = 26         # Z：装饰列
DATA_BLOCK = 0           # 参考工作簿里第一个有数据块
NODATA_BLOCK = 36        # 第一个无数据块
RANK_LAST_COLUMN = 19    # S


def rgb(color) -> str | None:
    if color is None or color.type != "rgb":
        return None
    return color.rgb


def side(value) -> list[str] | None:
    if value is None or value.style is None:
        return None
    return [value.style, rgb(value.color)]


def style_of(cell) -> dict:
    font = cell.font
    fill = cell.fill
    border = cell.border
    align = cell.alignment
    return {
        "font": {
            "name": font.name,
            "size": font.size,
            "bold": bool(font.bold),
            "italic": bool(font.italic),
            "color": rgb(font.color),
        },
        "fill": {
            "pattern": fill.patternType,
            "fg": rgb(fill.fgColor) if fill.patternType else None,
            "bg": rgb(fill.bgColor) if fill.patternType else None,
        },
        "border": {
            "l": side(border.left),
            "r": side(border.right),
            "t": side(border.top),
            "b": side(border.bottom),
        },
        "align": {
            "h": align.horizontal,
            "v": align.vertical,
            "wrap": bool(align.wrap_text),
        },
        "nf": cell.number_format,
    }


def main_block(ws, block: int) -> dict:
    """抽取一个 25 行区块的样式表：cells / styles / merges / heights。"""
    base = block * BLOCK_ROWS + 1
    styles: list[dict] = []
    index: dict[str, int] = {}
    cells: dict[str, int] = {}
    heights: dict[str, float] = {}
    for row in range(base, base + BLOCK_ROWS):
        height = ws.row_dimensions[row].height
        if height is not None:
            heights[str(row - base + 1)] = float(height)
        for column in range(1, LAST_COLUMN + 1):
            cell = ws.cell(row=row, column=column)
            key = json.dumps(style_of(cell), sort_keys=True, ensure_ascii=False)
            if key not in index:
                index[key] = len(styles)
                styles.append(style_of(cell))
            cells[f"{get_column_letter(column)}{row - base + 1}"] = index[key]
    shift_rows = []
    for ref in sorted(str(item) for item in ws.merged_cells.ranges):
        if not (base <= int("".join(ch for ch in ref.split(":")[0] if ch.isdigit())) <= base + BLOCK_ROWS - 1):
            continue
        head, tail = ref.split(":")
        head_row = int("".join(ch for ch in head if ch.isdigit())) - base + 1
        tail_row = int("".join(ch for ch in tail if ch.isdigit())) - base + 1
        head_col = "".join(ch for ch in head if ch.isalpha())
        tail_col = "".join(ch for ch in tail if ch.isalpha())
        shift_rows.append(f"{head_col}{head_row}:{tail_col}{tail_row}")
    return {"styles": styles, "cells": cells, "merges": shift_rows, "heights": heights}


def rank_block(ws) -> dict:
    """抽取「排名」表：表头两行 + 一行数据样板。"""
    styles: list[dict] = []
    index: dict[str, int] = {}
    cells: dict[str, int] = {}
    heights: dict[str, float] = {}
    texts: dict[str, str] = {}
    widths: dict[str, float] = {}
    for letter, dimension in ws.column_dimensions.items():
        if dimension.width is not None and len(letter) <= 1 and letter <= get_column_letter(RANK_LAST_COLUMN):
            widths[letter] = float(dimension.width)
    for row in range(1, 4):
        height = ws.row_dimensions[row].height
        if height is not None:
            heights[str(row)] = float(height)
        for column in range(1, RANK_LAST_COLUMN + 1):
            cell = ws.cell(row=row, column=column)
            key = json.dumps(style_of(cell), sort_keys=True, ensure_ascii=False)
            if key not in index:
                index[key] = len(styles)
                styles.append(style_of(cell))
            ref = f"{get_column_letter(column)}{row}"
            cells[ref] = index[key]
            # 第 3 行是数据样板，样式要留、文本不能进模板（那是真实学生数据）。
            if row <= 2 and cell.value not in (None, ""):
                texts[ref] = str(cell.value)
    merges = [str(item) for item in sorted(str(item) for item in ws.merged_cells.ranges) if int("".join(ch for ch in str(item).split(":")[0] if ch.isdigit())) <= 3]
    return {
        "styles": styles,
        "cells": cells,
        "merges": merges,
        "texts": texts,
        "widths": widths,
        "heights": heights,
    }


def extract(source: Path) -> dict:
    workbook = load_workbook(source, data_only=False)
    main = workbook["正表"]
    rank = workbook["排名"]
    return {
        "blockRows": BLOCK_ROWS,
        "lastColumn": LAST_COLUMN,
        "data": main_block(main, DATA_BLOCK),
        "nodata": main_block(main, NODATA_BLOCK),
        "rank": rank_block(rank),
    }


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("用法：python scripts/extract_excel_layout.py <参考工作簿.xlsx> [输出路径]", file=sys.stderr)
        return 2
    source = Path(argv[1])
    output = Path(argv[2]) if len(argv) > 2 else DEFAULT_OUTPUT
    layout = extract(source)
    output.write_text(json.dumps(layout, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"已生成 {output}")
    print(
        "  有数据块：{cells} 格 / {styles} 种样式 / {merges} 个合并".format(
            cells=len(layout["data"]["cells"]),
            styles=len(layout["data"]["styles"]),
            merges=len(layout["data"]["merges"]),
        )
    )
    print(
        "  无数据块：{cells} 格 / {styles} 种样式 / {merges} 个合并".format(
            cells=len(layout["nodata"]["cells"]),
            styles=len(layout["nodata"]["styles"]),
            merges=len(layout["nodata"]["merges"]),
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
