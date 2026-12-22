"""用 openpyxl 复检浏览器端同一套模型生成的就业统计工作簿。

工作簿由 tests/fixtures/usage-excel/generate.mjs 用夹具数据 + 仓库里的模板生成，
这里独立按夹具手工推算期望值，校验 25 行区块、关键单元格、留空、类型色、
名次色与数据条。
"""

from __future__ import annotations

import re
import shutil
import subprocess
import warnings
import zipfile
from pathlib import Path

import openpyxl
import pytest
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[1]
GENERATOR = ROOT / "tests" / "fixtures" / "usage-excel" / "generate.mjs"

BLOCK_ROWS = 25
PANEL_START = 6
PANEL_WIDTH = 5
LIST_START_ROW = 11
LIST_ROWS = 12
NOTE_ROW = 22
RANK_FIRST_ROW = 3

RANK_COLORS = {
    1: "FFFF00E6",
    2: "FFFF0000",
    3: "FFF88825",
    4: "FF277C4F",
}
RANK_HIGHLIGHT = {
    1: ("FF9A5C10", "FFFFF1CC"),
    2: ("FF1B4B8A", "FFEAF4FF"),
    3: ("FF1B4B8A", "FFEAF4FF"),
}
RANK_PLAIN = "FF33517A"
RANK_EMPTY = "FFC3D2E2"
BAR_COLOR = "FF00C29C"

CHIPS = {
    "常驻": ("FF2972F4", "FFE5EFFF"),
    "限定": ("FF000000", "FFFFE9E8"),
    "活动赠送": ("FF319B62", "FFEAFAF1"),
    "FES限定": ("FFFF00DC", "FFFF93EF"),
}


@pytest.fixture(scope="session")
def workbook_paths(tmp_path_factory):
    node = shutil.which("node")
    if node is None:
        pytest.skip("需要 Node.js 才能生成工作簿")
    target = tmp_path_factory.mktemp("usage-excel")
    result = subprocess.run(
        [node, str(GENERATOR), str(target)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if result.returncode != 0:
        raise AssertionError(f"生成工作簿失败：\n{result.stdout}\n{result.stderr}")
    paths = {}
    for name in ("default", "with-rules"):
        path = target / f"{name}.xlsx"
        assert path.exists(), f"缺少 {name}.xlsx"
        paths[name] = path
    return paths


@pytest.fixture(scope="session")
def workbooks(workbook_paths):
    with warnings.catch_warnings():
        # openpyxl 不认识 x14 数据条扩展，读入时会丢弃并打警告；断言不依赖它。
        warnings.simplefilter("ignore", UserWarning)
        loaded = {name: openpyxl.load_workbook(path) for name, path in workbook_paths.items()}
    try:
        yield loaded
    finally:
        for wb in loaded.values():
            wb.close()


def sheet_xml(path: Path, code_name: str) -> str:
    """按 codeName 取工作表部件的原始 XML（openpyxl 会丢掉不认识的扩展）。"""
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            if not re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name):
                continue
            raw = archive.read(name).decode("utf-8")
            if f'codeName="{code_name}"' in raw:
                return raw
    raise AssertionError(f"找不到 codeName={code_name} 的工作表部件")


def block_start(index: int) -> int:
    """第 index 个学生（0 起）在正表里的首行。"""
    return index * BLOCK_ROWS + 1


def panel_columns(bracket: int) -> tuple[str, str]:
    """返回某分段面板的（标签 / 比率值列, 名次 / 场次列）字母。"""
    left = PANEL_START + bracket * PANEL_WIDTH
    return get_column_letter(left), get_column_letter(left + 4)


def cell(ws, column: str, row: int):
    return ws[f"{column}{row}"]


def metrics(ws, index: int, bracket: int) -> tuple:
    """读出某学生某分段的（次数, 平均, 最高, 自出, 四个名次）。"""
    label, rank = panel_columns(bracket)
    start = block_start(index)

    def get(column: str, offset: int):
        return cell(ws, column, start + offset - 1).value

    return (
        get(rank, 4),
        get(label, 8),
        get(label, 10),
        get(label, 12),
        get(label, 6),
        get(rank, 7),
        get(rank, 9),
        get(rank, 11),
    )


def employment_rows(ws, index: int) -> list[list]:
    start = block_start(index)
    return [
        [ws.cell(row=start + offset - 1, column=column).value for column in range(1, 6)]
        for offset in range(LIST_START_ROW, LIST_START_ROW + LIST_ROWS)
    ]


def data_bars(ws) -> dict[str, str]:
    bars = {}
    for ranges, rules in ws.conditional_formatting._cf_rules.items():
        for rule in rules:
            assert rule.type == "dataBar"
            bars[str(ranges.sqref)] = rule.dataBar.color.rgb
    return bars


# —— 结构 ——


def test_workbook_has_two_sheets(workbooks):
    assert workbooks["default"].sheetnames == ["正表", "排名"]


def test_sheet_extents(workbooks):
    main = workbooks["default"]["正表"]
    rank = workbooks["default"]["排名"]
    assert main.dimensions == "A1:Z125"
    assert main.max_column == 26, "Z 列是装饰列"
    assert rank.dimensions == "A1:S7"
    assert rank.auto_filter.ref == "A2:S7"
    assert not rank.print_area


def test_template_labels_are_preserved(workbooks):
    main = workbooks["default"]["正表"]
    assert main["A1"].value == "✔"
    assert main["E1"].value == " ▍▍▍▍"
    assert main["A9"].value == "2021/11/17实装"
    assert main["A10"].value == "输出"
    for bracket, title in enumerate(["Ⅰ 一档", "Ⅱ Lunatic", "Ⅲ 前1000名", "Ⅳ 前100名"]):
        label, _ = panel_columns(bracket)
        assert cell(main, label, 3).value == title
    for bracket, count_label in enumerate(
        ["一档出场次数", "Lunatic攻略次数", "前1000名出场次数", "前100名出场次数"]
    ):
        label, _ = panel_columns(bracket)
        assert cell(main, label, 4).value == count_label
        assert cell(main, label, 7).value == "出场当期平均使用率"
        assert cell(main, label, 13).value == "最佳时刻"
    assert main["F9"].value == "最高一档使用率"
    assert main["F11"].value == "最高一档自出率"
    assert main["G14"].value == "一档使用率"
    assert main["I14"].value == "自出占比"
    assert [main.cell(row=15, column=column).value for column in range(6, 11)] == [
        "未开专", "S1", "S2", "S3", "S4",
    ]


def test_recruit_chips(workbooks):
    main = workbooks["default"]["正表"]
    for index, chip in enumerate(["常驻", "限定", "活动赠送", "FES限定", "常驻"]):
        start = block_start(index)
        target = main[f"A{start + 1}"]
        assert target.value == chip
        font, fill = CHIPS[chip]
        assert target.font.color.rgb == font
        assert target.fill.fgColor.rgb == fill
        # 学生名跟随类型底色，但字体保持默认黑。
        name_cell = main[f"E{start + 1}"]
        assert name_cell.fill.fgColor.rgb == fill


# —— 统计口径 ——


def test_first_student_metrics(workbooks):
    ws = workbooks["default"]["正表"]
    # 一档：20% 的 S4 与 19% 的 S6 不计入；S3 的两种护甲合计为一次。
    assert metrics(ws, 0, 0) == (4, 0.332, 0.5, 0.3, "#2/5", "#3/4", "#3/4", "#1/4")
    # Lunatic 只出场一期：平均值留空，次数仍写 1。
    assert metrics(ws, 0, 1) == (1, None, 0.3, 0.06, "#1/1", None, "#2/2", "#2/2")
    assert metrics(ws, 0, 2) == (2, 0.23, 0.25, 0.15, "#1/1", "#2/2", "#2/2", "#1/2")
    assert metrics(ws, 0, 3) == (2, 0.285, 0.35, 0.1, "#1/1", "#3/3", "#3/3", "#3/3")


def test_single_period_average_is_blank(workbooks):
    ws = workbooks["default"]["正表"]
    # 铃美只在 S2 的一档出场过一次。
    assert metrics(ws, 2, 0) == (1, None, 0.25, 0.1, "#5/5", None, "#4/4", "#4/4")
    # 其余分段完全没有数据：次数写 0，名次留空，也没有「最佳时刻」标题。
    for bracket in (1, 2, 3):
        assert metrics(ws, 2, bracket) == (0, None, None, None, None, None, None, None)
        label, _ = panel_columns(bracket)
        assert cell(ws, label, block_start(2) + 12).value is None


def test_over_capacity_usage(workbooks):
    ws = workbooks["default"]["正表"]
    assert metrics(ws, 3, 0) == (2, 1.05, 1.2, 0.3, "#3/5", "#1/4", "#1/4", "#1/4")
    assert metrics(ws, 3, 3) == (2, 0.825, 1.05, 0.2, "#1/1", "#1/3", "#1/3", "#1/3")


def test_many_periods_student(workbooks):
    ws = workbooks["default"]["正表"]
    assert metrics(ws, 4, 0) == (13, 0.25, 0.25, 0.1, "#1/5", "#4/4", "#4/4", "#4/4")
    assert metrics(ws, 4, 1) == (0, None, None, None, None, None, None, None)


def test_employment_list_and_marks(workbooks):
    ws = workbooks["default"]["正表"]
    rows = employment_rows(ws, 0)
    assert rows[0] == ["✔", None, "✔", "✔", "S1野外气垫船"]
    assert rows[1] == ["✔", None, "✔", None, "S2室内主教"]
    # 同一期的两种护甲只占一行，并回填两种护甲色块。
    assert rows[2] == ["✔", None, None, "✔", "▍▍S3室内黑影"]
    assert rows[3] == [None, "✔", None, None, "S4野外鸡"]
    assert rows[4] == ["✔", None, None, None, "▍S5室内黑白"]
    assert all(value is None for row in rows[5:] for value in row)


def test_overflow_goes_to_comment(workbooks):
    ws = workbooks["default"]["正表"]
    # 日奈 13 期：前 12 期占满列表，第 13 期只进批注。
    start = block_start(4)
    assert ws.cell(row=start + LIST_START_ROW - 1 + LIST_ROWS - 1, column=5).value == "S12室内霍德"
    note = ws[f"A{start + NOTE_ROW - 1}"]
    # 列表用满 12 行时那一行是数据，只挂批注、不再写溢出提示文本。
    assert note.value in ("✔", None)
    assert "S13野外切赛德" in note.comment.text
    # 满 12 行的块不再合并第 12 行的提示格。
    merges = {str(item) for item in ws.merged_cells.ranges}
    assert f"A{start + NOTE_ROW - 1}:E{start + NOTE_ROW - 1}" not in merges
    # 爱露只有 5 期，保留合并但不写提示。
    assert "A22:E22" in merges
    assert ws["A22"].value is None


def test_detail_blocks(workbooks):
    ws = workbooks["default"]["正表"]
    assert ws["F14"].value == "S1野外气垫船"
    assert ws["G14"].value == "一档使用率"
    assert ws["H14"].value == 0.5
    assert ws["I14"].value == "自出占比"
    assert ws["J14"].value == 0.25
    assert [ws.cell(row=16, column=column).value for column in range(6, 11)] == [
        0.1, 0.2, 0.3, 0.25, 0.15,
    ]
    assert ws["F17"].value == "S3黄室内黑影"
    assert ws["H17"].value == 0.4
    assert ws["F20"].value == "S2室内主教"


def test_empty_detail_bands_are_cleared(workbooks):
    ws = workbooks["default"]["正表"]
    # 铃美一档只有一条明细：第 2、3 条连标签行一起清空。
    start = block_start(2)
    for offset in (17, 18, 19, 20, 21, 22):
        row = start + offset - 1
        assert all(ws.cell(row=row, column=column).value is None for column in range(6, 11)), offset


# —— 排名表 ——


def test_ranking_sheet(workbooks):
    rank = workbooks["default"]["排名"]
    assert [rank.cell(row=1, column=column).value for column in (1, 4, 8, 12, 16)] == [
        "学生", "Ⅰ 一档", "Ⅱ Lunatic", "Ⅲ 前1000 名", "Ⅳ 前100 名",
    ]
    assert [rank.cell(row=2, column=column).value for column in range(2, 8)] == [
        "角色", "类型", "出场次数", "平均使用率", "最高使用率", "最高自出率",
    ]
    assert [rank.cell(row=3, column=column).value for column in range(1, 20)] == [
        1, "爱露", "常驻", 2, 3, 3, 1, 1, "—", 2, 2, 1, 2, 2, 1, 1, 3, 3, 3,
    ]
    # 完全没参评的分段：次数名次留空，其余写「—」。
    assert [rank.cell(row=5, column=column).value for column in range(1, 20)] == [
        3, "铃美", "赠送", 5, "—", 4, 4, None, "—", "—", "—",
        None, "—", "—", "—", None, "—", "—", "—",
    ]
    assert [rank.cell(row=7, column=column).value for column in range(1, 8)] == [
        5, "日奈", "常驻", 1, 4, 4, 4,
    ]


def test_rank_sheet_highlight(workbooks):
    rank = workbooks["default"]["排名"]
    # 名次 1 → 金色；2/3 → 蓝色；其余 → 深灰；「—」→ 浅灰。
    target = rank.cell(row=7, column=4)
    font, fill = RANK_HIGHLIGHT[1]
    assert target.value == 1
    assert target.font.color.rgb == font
    assert target.fill.fgColor.rgb == fill
    assert rank["D3"].font.color.rgb == RANK_HIGHLIGHT[2][0]
    assert rank["D3"].fill.fgColor.rgb == RANK_HIGHLIGHT[2][1]
    assert rank["D5"].font.color.rgb == RANK_PLAIN
    assert rank["D5"].fill.fgColor.rgb in (None, "00000000")
    assert rank["E5"].font.color.rgb == RANK_EMPTY


def test_rank_sheet_type_colors(workbooks):
    rank = workbooks["default"]["排名"]
    for row, chip in ((3, "常驻"), (4, "限定"), (5, "活动赠送"), (6, "FES限定"), (7, "常驻")):
        _, fill = CHIPS[chip]
        assert rank.cell(row=row, column=2).fill.fgColor.rgb == fill
        assert rank.cell(row=row, column=3).fill.fgColor.rgb == fill


# —— 样式 ——


def test_rank_font_colors_in_main(workbooks):
    ws = workbooks["default"]["正表"]
    for index, offset, rank in [
        (0, 6, 2),   # 次数名次
        (0, 7, 3),   # 平均名次
        (0, 9, 3),   # 最高名次
        (0, 11, 1),  # 自出名次
        (4, 6, 1),   # 日奈一档次数名次
    ]:
        label, rank_column = panel_columns(0)
        column = label if offset == 6 else rank_column
        target = cell(ws, column, block_start(index) + offset - 1)
        assert str(target.value).startswith(f"#{rank}/")
        assert target.font.color.rgb == RANK_COLORS[rank]
    # 名次 5 及以上回到默认深色。
    assert cell(ws, "F", block_start(2) + 5).value == "#5/5"
    assert cell(ws, "F", block_start(2) + 5).font.color.rgb == "FF000000"


def test_data_bars_uniform(workbooks):
    ws = workbooks["default"]["正表"]
    bars = data_bars(ws)
    assert len(bars) == 148
    assert set(bars.values()) == {BAR_COLOR}
    assert bars["F8"] == BAR_COLOR
    # 明细表头的使用率格不再画数据条。
    assert "H14" not in bars


# —— Excel 2010 扩展与数据验证 ——


def test_data_bars_carry_x14_extension(workbook_paths):
    main = sheet_xml(workbook_paths["default"], "正表")
    rule_ids = re.findall(r'<cfRule type="dataBar"[^>]*>.*?<x14:id>([^<]+)</x14:id>', main, re.S)
    ext_ids = re.findall(r'<x14:cfRule type="dataBar" id="([^"]+)"', main)
    assert len(rule_ids) == 148
    assert ext_ids == rule_ids, "扩展定义要与老式规则一一对应"
    assert len(set(rule_ids)) == len(rule_ids), "GUID 不能重复"
    # 实心数据条靠 gradient="0"。
    assert len(re.findall(r'<x14:dataBar\b[^>]*gradient="0"', main)) == 148
    # 扩展必须挂在工作表末尾，extLst 是最后一个子元素。
    assert "<extLst><ext uri=\"{78C0D931-6437-407d-A8EE-F0AAD7539E65}\"" in main
    assert main.rstrip().endswith("</extLst></worksheet>")
    assert main.index("<conditionalFormatting sqref") < main.index("<dataValidations")
    assert main.index("<phoneticPr") < main.index("<conditionalFormatting sqref")


def test_rate_cells_have_decimal_validation(workbooks):
    ws = workbooks["default"]["正表"]
    validations = ws.data_validations.dataValidation
    assert validations, "比率格应带 0–100 数据验证"

    refs = set()
    for validation in validations:
        assert validation.type == "decimal"
        assert validation.errorStyle == "information", "填错只提示，不拦输入"
        assert validation.allowBlank
        assert (validation.formula1, validation.formula2) == ("0", "100")
        assert str(validation.sqref)
        refs |= set(str(validation.sqref).split())

    # 平均 / 最高 / 自出三格；Lunatic 只出场一期时平均值留空，不该登记。
    for ref in ("F8", "F10", "F12", "K10", "P8", "U12"):
        assert ref in refs, f"缺少 {ref}"
    assert "K8" not in refs
    # 明细占比整行覆盖四个面板。
    for row in (16, 19, 22):
        assert f"F{row}:Y{row}" in refs, f"缺少 F{row}:Y{row}"
    # 单格验证都落在真正写了比率的单元格上。
    for ref in refs:
        if ":" in ref:
            continue
        assert isinstance(ws[ref].value, float), f"{ref} 不是比率格"


# —— 特殊规则 ——


def test_rules_bring_in_low_usage_battle(workbooks):
    ws = workbooks["with-rules"]["正表"]
    # 爱露 S6（Elastic）前 1000 名使用率 18%，由规则纳入。
    assert metrics(ws, 0, 2) == (3, 0.213333, 0.25, 0.15, "#1/2", "#2/2", "#2/2", "#1/2")
    assert employment_rows(ws, 0)[5] == [None, None, "✔", None, "▍S6野外格兹"]


def test_rules_can_disable_mark_and_count(workbooks):
    ws = workbooks["with-rules"]["正表"]
    # 霞 S1 一档：不打勾、不计次，只计入平均（仅剩一期时平均值仍留空）。
    assert metrics(ws, 1, 0) == (1, None, 0.6, 0.25, "#4/4", None, "#2/4", "#3/4")
    assert employment_rows(ws, 1)[0] == [None, None, "✔", "✔", "S1野外气垫船"]
