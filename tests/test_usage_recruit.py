"""招募类型解析测试：TSV 表头、注释行、异常值与缺失列。"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import usage

HEADER = "# Yuzu Trends - Students\n# format: v1\n"
COLUMNS = "Id\tName\tSchool\tRecruit\tDetail\n"


def feed(monkeypatch, text: str) -> None:
    monkeypatch.setattr(usage, "fetch_cached", lambda url, name, use_cache: text.encode("utf-8"))


def test_parses_known_types(monkeypatch):
    feed(monkeypatch, HEADER + COLUMNS
         + "10000\tAru\tGehenna\tArchive\t/x\n"
         + "10001\tEimi\tMillennium\tPermanent\t/x\n"
         + "10002\tHaruna\tGehenna\tLimited\t/x\n"
         + "10003\tHina\tGehenna\tEvent\t/x\n"
         + "10004\tIori\tGehenna\tFes\t/x\n")
    mapping = usage.load_recruit(use_cache=False)
    # Archive 是并入常驻池的复刻，与 Permanent 同归「常驻」。
    assert mapping == {
        10000: "常驻",
        10001: "常驻",
        10002: "限定",
        10003: "活动赠送",
        10004: "FES限定",
    }


def test_skips_comment_lines_and_broken_rows(monkeypatch):
    feed(monkeypatch, COLUMNS
         + "# 这一行是注释\n"
         + "10000\tAru\tGehenna\tLimited\t/x\n"
         + "not-a-number\tBroken\tGehenna\tLimited\t/x\n"
         + "10001\tShort\tGehenna\n"
         + "10002\tHina\tGehenna\tUnknown\t/x\n")
    mapping = usage.load_recruit(use_cache=False)
    # 非数字 ID、字段不足、未知类型都不进表。
    assert mapping == {10000: "限定"}


def test_missing_column_degrades_to_empty(monkeypatch, capsys):
    feed(monkeypatch, COLUMNS.replace("\tRecruit", ""))
    assert usage.load_recruit(use_cache=False) == {}
    assert "缺少 Id/Recruit 列" in capsys.readouterr().err


def test_extra_columns_after_recruit(monkeypatch):
    feed(monkeypatch, "Id\tRecruit\tExtra\n10000\tEvent\tx\n10001\tFes\ty\n")
    assert usage.load_recruit(use_cache=False) == {10000: "活动赠送", 10001: "FES限定"}


def test_empty_source(monkeypatch):
    feed(monkeypatch, "")
    assert usage.load_recruit(use_cache=False) == {}


def test_catalog_carries_recruit(monkeypatch, tmp_path):
    monkeypatch.setattr(usage, "DATA", tmp_path)
    usage.write_catalog(
        generated="2026-01-01T00:00:00Z",
        snapshot={"raidCount": 1},
        roster=[
            {"id": 10000, "name": "爱露", "en": "Aru", "order": 0, "type": "爆发", "role": "输出"},
            {"id": 10001, "name": "艾米", "en": "Eimi", "order": 1, "type": "爆发", "role": "坦克"},
        ],
        released={10000: "2021-03-18"},
        recruit={10000: "常驻"},
        battles=[],
    )
    payload = usage.json.loads((tmp_path / "usage-catalog.json").read_text(encoding="utf-8"))
    students = {student["id"]: student for student in payload["students"]}
    assert students[10000]["recruit"] == "常驻"
    # 数据源没有收录的学生留空，不影响快照结构。
    assert students[10001]["recruit"] == ""


@pytest.mark.parametrize("raw", ["", "# only comments\n"])
def test_blank_input_is_empty(monkeypatch, raw):
    feed(monkeypatch, raw)
    assert usage.load_recruit(use_cache=False) == {}
