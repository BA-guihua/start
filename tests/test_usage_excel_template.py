"""模板生成脚本的契约：结构固定、可重复生成、不夹带学生数据。"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import openpyxl
import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "usage_excel_template.py"


@pytest.fixture(scope="module")
def templates(tmp_path_factory):
    target = tmp_path_factory.mktemp("template")
    for name in ("a", "b"):
        result = subprocess.run(
            [sys.executable, "-X", "utf8", str(SCRIPT), str(target / f"{name}.xlsx")],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        if result.returncode != 0:
            raise AssertionError(f"生成模板失败：{result.stdout}\n{result.stderr}")
    return target


@pytest.fixture(scope="module")
def workbook(templates):
    wb = openpyxl.load_workbook(templates / "a.xlsx")
    try:
        yield wb
    finally:
        wb.close()


def test_repeated_runs_are_byte_identical(templates):
    assert (templates / "a.xlsx").read_bytes() == (templates / "b.xlsx").read_bytes()


def test_two_block_structure(workbook):
    assert workbook.sheetnames == ["正表", "排名"]
    main = workbook["正表"]
    assert main.dimensions == "A1:Z50", "一个有数据块 + 一个无数据块"
    assert main.max_column == 26, "Z 是装饰列"
    assert len(main.merged_cells.ranges) == 59 + 10


def test_template_carries_labels_but_no_student(workbook):
    main = workbook["正表"]
    assert main["A1"].value == "✔"
    assert main["A2"].value == "常驻"
    assert main["E2"].value == "学生名", "学生名必须是占位，不能是真实学生"
    assert main["A9"].value == "2026/01/01实装"
    assert main["F3"].value == "Ⅰ 一档"
    assert main["F4"].value == "一档出场次数"
    assert main["F7"].value == "出场当期平均使用率"
    assert main["F9"].value == "最高一档使用率"
    assert main["F11"].value == "最高一档自出率"
    assert main["F13"].value == "最佳时刻"
    assert main["G14"].value == "一档使用率"
    assert main["I14"].value == "自出占比"
    assert [main.cell(row=15, column=column).value for column in range(6, 11)] == [
        "未开专", "S1", "S2", "S3", "S4",
    ]
    # 左边框里的勾选与列表留给浏览器端填，模板不带值。
    assert main["A11"].value is None
    assert main["E11"].value is None


def test_nodata_block_placeholder(workbook):
    main = workbook["正表"]
    assert main["F28"].value == "数据正在收集中……"
    assert main["F46"].value.startswith("该学生实装时间太短")
    assert main["A26"].value == "✔"
    assert main["E27"].value == "学生名"


def test_rank_sheet_has_header_without_sample_data(workbook):
    rank = workbook["排名"]
    assert rank.dimensions == "A1:S3"
    assert rank["A1"].value == "学生"
    assert rank["D1"].value == "Ⅰ 一档"
    assert rank["C2"].value == "类型"
    assert rank["D2"].value == "出场次数"
    assert rank["A3"].value is None, "第 3 行是样式样板，不能带真实数据"
    assert rank.auto_filter.ref == "A2:S3"
