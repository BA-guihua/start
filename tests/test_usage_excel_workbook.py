"""用 openpyxl 复检浏览器端同一套模型生成的就业统计工作簿。

工作簿由 tests/fixtures/usage-excel/generate.mjs 用夹具数据 + 仓库里的模板生成，
这里独立按夹具手工推算期望值，校验工作表、关键单元格、留空、字体色与数据条。
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import openpyxl
import pytest

ROOT = Path(__file__).resolve().parents[1]
GENERATOR = ROOT / "tests" / "fixtures" / "usage-excel" / "generate.mjs"

BLOCK_ROWS = 20
PANEL_START = 6
PANEL_WIDTH = 5
RANK_COLORS = {
    1: "FFFF00F0",
    2: "FFFF0000",
    3: "FFFF6F00",
    4: "FF184E32",
}
DEFAULT_BAR = "FF638EC6"
RED_BAR = "FFFF0000"


@pytest.fixture(scope="session")
def workbooks(tmp_path_factory):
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
    books = {}
    for name in ("default", "with-rules"):
        path = target / f"{name}.xlsx"
        assert path.exists(), f"缺少 {name}.xlsx"
        books[name] = openpyxl.load_workbook(path)
    return books


def block_start(index: int) -> int:
    """第 index 个学生（0 起）在正表里的首行。"""
    return index * BLOCK_ROWS + 1


def panel_columns(bracket: int) -> tuple[str, str, str]:
    """返回某分段面板的（标签列, 数值列, 名次列）字母。"""
    left = PANEL_START + bracket * PANEL_WIDTH
    return (
        openpyxl.utils.get_column_letter(left),
        openpyxl.utils.get_column_letter(left + 3),
        openpyxl.utils.get_column_letter(left + 4),
    )


def cell(ws, column: str, row: int):
    return ws[f"{column}{row}"]


def metrics(ws, index: int, bracket: int) -> tuple:
    """读出某学生某分段的（次数, 平均, 最高, 自出, 四个名次）。"""
    _, value, rank = panel_columns(bracket)
    start = block_start(index)
    values = [cell(ws, value, start + offset).value for offset in (1, 2, 3, 5)]
    ranks = [cell(ws, rank, start + offset).value for offset in (1, 2, 3, 5)]
    return (*values, *ranks)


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
    assert main.dimensions == "A1:Y100"
    assert main.max_column == 25
    assert rank.dimensions == "A1:S15"
    assert rank.auto_filter.ref == "A10:S15"
    area = rank.print_area
    if isinstance(area, (list, tuple)):
        area = area[0]
    assert area.replace("'", "") == "排名!$A$1:$S$15"


def test_template_labels_are_preserved(workbooks):
    main = workbooks["default"]["正表"]
    for index in range(5):
        start = block_start(index)
        assert main[f"A{start}"].value in {"爱露", "霞", "铃美", "日和", "日奈"}
        assert main[f"A{start + 4}"].value == "一档"
        assert main[f"E{start + 4}"].value == "赛季"
        for bracket, title in enumerate(["一档 · 前 20,000 名", "Lunatic 难度", "前 1,000 名", "前 100 名"]):
            label, _, _ = panel_columns(bracket)
            assert cell(main, label, start).value == title
            assert cell(main, label, start + 1).value == "出场次数"
            assert cell(main, label, start + 2).value == "平均使用率"
            assert cell(main, label, start + 3).value == "最高使用率"
            assert cell(main, label, start + 5).value == "最高自出率"


# —— 统计口径 ——


def test_first_student_metrics(workbooks):
    ws = workbooks["default"]["正表"]
    assert ws["A1"].value == "爱露"
    assert ws["C3"].value == "2021/11/17实装"

    # 一档：20% 的 S4 与 19% 的 S6 不计入；S3 的两种护甲合计为一次。
    assert metrics(ws, 0, 0) == (4, 0.332, 0.5, 0.3, "#2/5", "#3/4", "#3/5", "#1/5")
    # Lunatic 只出场一期：平均值与名次留空。
    assert metrics(ws, 0, 1) == (1, None, 0.3, 0.06, "#1/2", None, "#2/2", "#2/2")
    assert metrics(ws, 0, 2) == (2, 0.23, 0.25, 0.15, "#1/2", "#2/2", "#2/2", "#1/2")
    assert metrics(ws, 0, 3) == (2, 0.285, 0.35, 0.1, "#1/3", "#3/3", "#3/3", "#3/3")


def test_single_period_average_is_blank(workbooks):
    ws = workbooks["default"]["正表"]
    # 铃美只在 S2 的一档出场过一次。
    assert metrics(ws, 2, 0) == (1, None, 0.25, 0.1, "#5/5", None, "#4/5", "#4/5")
    # 其余分段完全没有数据。
    assert metrics(ws, 2, 1) == (None, None, None, None, None, None, None, None)
    assert metrics(ws, 2, 2) == (None, None, None, None, None, None, None, None)
    assert metrics(ws, 2, 3) == (None, None, None, None, None, None, None, None)


def test_over_capacity_usage(workbooks):
    ws = workbooks["default"]["正表"]
    assert metrics(ws, 3, 0) == (2, 1.05, 1.2, 0.3, "#3/5", "#1/4", "#1/5", "#1/5")
    assert metrics(ws, 3, 3) == (2, 0.825, 1.05, 0.2, "#1/3", "#1/3", "#1/3", "#1/3")


def test_many_periods_student(workbooks):
    ws = workbooks["default"]["正表"]
    assert metrics(ws, 4, 0) == (13, 0.25, 0.25, 0.1, "#1/5", "#4/4", "#4/5", "#4/5")
    assert metrics(ws, 4, 1) == (None, None, None, None, None, None, None, None)


def test_employment_list_and_marks(workbooks):
    ws = workbooks["default"]["正表"]
    rows = [[ws.cell(row=row, column=column).value for column in range(1, 6)] for row in range(6, 18)]
    assert rows[0] == ["✔", None, "✔", "✔", "S1野外气垫船"]
    assert rows[1] == ["✔", None, "✔", None, "S2室内主教"]
    # 同一期的两种护甲只占一行，并回填两种护甲色块。
    assert rows[2] == ["✔", None, None, "✔", "▍▍S3室内黑影"]
    assert rows[3] == [None, "✔", None, None, "S4野外鸡"]
    assert rows[4] == ["✔", None, None, None, "▍S5室内黑白"]
    assert all(value is None for row in rows[5:] for value in row)


def test_overflow_goes_to_comment(workbooks):
    ws = workbooks["default"]["正表"]
    start = block_start(4)
    note = ws[f"A{start + 17}"]
    assert note.value == "另有 1 个就业场次，详见本格批注。"
    assert "S13野外切赛德" in note.comment.text
    assert ws[f"E{start + 16}"].value == "S12室内霍德"
    # 其他学生没有溢出，不写批注。
    assert ws["A18"].value is None
    assert ws["A18"].comment is None


def test_detail_blocks(workbooks):
    ws = workbooks["default"]["正表"]
    label, _, _ = panel_columns(0)
    left = openpyxl.utils.column_index_from_string(label)
    top = 9
    assert ws.cell(row=top, column=left).value == "S1野外气垫船"
    assert ws.cell(row=top, column=left + 1).value == "一档使用率"
    assert ws.cell(row=top, column=left + 2).value == 0.5
    assert ws.cell(row=top, column=left + 3).value == "自出占比"
    assert ws.cell(row=top, column=left + 4).value == 0.25
    assert [ws.cell(row=top + 1, column=left + offset).value for offset in range(5)] == ["未开专", "S1", "S2", "S3", "S4"]
    assert [ws.cell(row=top + 2, column=left + offset).value for offset in range(5)] == [0.1, 0.2, 0.3, 0.25, 0.15]
    # 第三个明细块之后为空。
    assert ws.cell(row=top + 6, column=left).value == "S2室内主教"
    assert ws.cell(row=top + 9, column=left).value is None


# —— 排名表 ——


def test_ranking_sheet(workbooks):
    rank = workbooks["default"]["排名"]
    assert [rank.cell(row=10, column=column).value for column in range(1, 8)] == [
        "序号", "姓名", "实装日", "次数名次", "平均名次", "最高名次", "自出名次",
    ]
    assert [rank.cell(row=11, column=column).value for column in range(1, 20)] == [
        1, "爱露", "2021/11/17", 2, 3, 3, 1, 1, None, 2, 2, 1, 2, 2, 1, 1, 3, 3, 3,
    ]
    assert [rank.cell(row=13, column=column).value for column in range(1, 20)] == [
        3, "铃美", "2022/06/22", 5, None, 4, 4, None, None, None, None, None, None, None, None, None, None, None, None,
    ]
    assert [rank.cell(row=15, column=column).value for column in range(1, 20)] == [
        5, "日奈", "2023/01/18", 1, 4, 4, 4, None, None, None, None, None, None, None, None, None, None, None, None,
    ]


# —— 样式 ——


def test_rank_font_colors(workbooks):
    ws = workbooks["default"]["正表"]
    for index, bracket, offset, rank in [
        (0, 0, 5, 1),
        (0, 0, 1, 2),
        (0, 0, 2, 3),
        (2, 0, 3, 4),
        (4, 0, 2, 4),
    ]:
        _, _, rank_column = panel_columns(bracket)
        target = cell(ws, rank_column, block_start(index) + offset)
        assert target.value.startswith(f"#{rank}/")
        assert target.font.color.rgb == RANK_COLORS[rank]
    # 名次 5 及以外保持默认颜色。
    _, _, rank_column = panel_columns(0)
    assert cell(ws, rank_column, block_start(2) + 1).font.color.rgb not in RANK_COLORS.values()


def test_data_bars_turn_red_over_capacity(workbooks):
    ws = workbooks["default"]["正表"]
    bars = data_bars(ws)
    red = sorted(ref for ref, color in bars.items() if color == RED_BAR)
    assert red == ["H69", "I63", "I64", "W69", "X64"]
    assert len(bars) == 56
    assert all(color in (RED_BAR, DEFAULT_BAR) for color in bars.values())
    # 100% 以内保持蓝色。
    assert bars["I3"] == DEFAULT_BAR


def test_rank_sheet_has_no_font_colors(workbooks):
    rank = workbooks["default"]["排名"]
    assert rank["D11"].font.color is None or rank["D11"].font.color.rgb not in RANK_COLORS.values()


# —— 特殊规则 ——


def test_rules_bring_in_low_usage_battle(workbooks):
    ws = workbooks["with-rules"]["正表"]
    # 爱露 S6（Elastic）前 1000 名使用率 18%，由规则纳入。
    assert metrics(ws, 0, 2) == (3, 0.2133, 0.25, 0.15, "#1/2", "#2/2", "#2/2", "#1/2")
    rows = [[ws.cell(row=row, column=column).value for column in range(1, 6)] for row in range(6, 18)]
    assert rows[5] == [None, None, "✔", None, "▍S6野外格兹"]


def test_rules_can_disable_mark_and_count(workbooks):
    ws = workbooks["with-rules"]["正表"]
    # 霞 S1 一档：不打勾、不计次，只计入平均（仅剩一期时平均值仍留空）。
    assert metrics(ws, 1, 0) == (1, None, 0.6, 0.25, "#4/5", None, "#2/5", "#3/5")
    start = block_start(1)
    first_row = [ws.cell(row=start + 5, column=column).value for column in range(1, 6)]
    assert first_row == [None, None, "✔", "✔", "S1野外气垫船"]
