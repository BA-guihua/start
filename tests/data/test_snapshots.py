"""数据快照契约测试：同步流水线产出异常时让 CI 失败。"""

import base64
import json
from pathlib import Path

import pytest

DATA = Path(__file__).resolve().parents[2] / "data"


def load(name):
    path = DATA / name
    assert path.exists(), f"缺少数据文件 {name}"
    return json.loads(path.read_text(encoding="utf-8"))


def test_状态文件结构一致():
    for name in ("calendar-status.json", "usage-status.json", "gift-status.json"):
        status = load(name)
        assert set(status) == {"attempted", "last_success", "ok", "error", "counts"}
        assert status["ok"] is True, f"{name} 上次同步失败：{status['error']}"
        assert status["last_success"], f"{name} 缺少成功时间"


def test_日历条目():
    calendar = load("calendar.json")
    entries = calendar["entries"]
    assert calendar["updated"]
    assert len(entries) >= 300
    kinds = {entry["kind"] for entry in entries}
    assert {"banner", "event", "raid"} <= kinds
    for entry in entries:
        assert entry["kind"] and entry["title"]
        assert entry["start"] <= entry["end"], f"日期颠倒：{entry['title']}"
        for student in entry.get("students", []):
            assert isinstance(student["id"], int) and student["name"]


def test_出场率索引与目录一致():
    index = load("usage-index.json")
    catalog = load("usage-catalog.json")
    assert index["server"] == "JP"
    assert len(index["students"]) >= 200
    assert len(index["battles"]) >= 100
    assert index["brackets"]
    assert index["raidCount"] >= 1
    assert len(catalog["students"]) == len(index["students"])
    assert len(catalog["battles"]) == len(index["battles"])
    assert {battle["k"] for battle in catalog["battles"]} == set(index["battles"])
    assert catalog["snapshot"]["latestDate"] == index["latestDate"]
    for student in index["students"]:
        assert isinstance(student["id"], int)
        assert student["name"] and student["en"]
        assert 0 <= student["avg"] < 1000, "出场率不应为负或异常值"


def test_出场率明细与索引对应():
    index = load("usage-index.json")
    compact = load("usage-compact.json")["students"]
    avatars = load("usage-avatars.json")
    ids = {student["id"] for student in index["students"]}
    assert set(compact) <= {str(student_id) for student_id in ids}
    assert set(avatars["idx"]) == {str(student_id) for student_id in ids}
    assert avatars["cols"] * avatars["size"] > 0
    for rows in compact.values():
        for row in rows:
            assert row["k"] in index["battles"]
            assert row["br"]
            for bracket in row["br"]:
                assert bracket["b"] in index["brackets"]
                assert len(bracket["s"]) == 5
                assert 0 <= bracket["u"] < 1000, "出场率不应为负或异常值"


def test_礼物学生与道具():
    students = load("gift-students.json")["students"]
    items = load("gift-items.json")["items"]
    assert len(students) >= 200
    assert len(items) >= 30
    assert len({student["id"] for student in students}) == len(students)
    for student in students:
        assert student["name"] and student["search"]
        assert isinstance(student["tags"], list)
    for item in items:
        assert item["name"] and item["icon"]
        assert item["rarity"] in {"SR", "SSR"}
        assert item["base"] > 0
    item_ids = {item["id"] for item in items}
    assert 5999 in item_ids, "花束必须在数据里"
    assert 5998 not in item_ids, "拍立得不参与规划"


def test_羁绊经验表():
    levels = load("bond-levels.json")["levels"]
    assert len(levels) == 101
    assert levels[0] == 0
    assert all(later >= earlier for earlier, later in zip(levels, levels[1:]))


def test_礼物模板覆盖全部道具():
    items = load("gift-items.json")["items"]
    templates = load("gift-templates.json")
    assert set(templates) == {str(item["id"]) for item in items}
    for gift_id, encoded in templates.items():
        assert len(base64.b64decode(encoded)) == 576, f"模板 {gift_id} 尺寸不对"


@pytest.mark.parametrize("name", ["usage-full", "usage"])
def test_出场率分片目录存在(name):
    assert (DATA / name).is_dir(), f"缺少目录 data/{name}"


def test_出场率最高排名参考():
    index = load("usage-index.json")
    ids = {student["id"] for student in index["students"]}
    files = sorted((DATA / "usage").glob("*.json"))
    assert len(files) >= 200, "缺少学生分片"
    total = 0
    with_refs = 0
    for path in files:
        payload = json.loads(path.read_text(encoding="utf-8"))
        for entry in payload["entries"]:
            total += 1
            refs = entry.get("e")
            if not refs:
                continue
            with_refs += 1
            assert set(refs) <= {"a", "w"}, f"{path.name} 的 e 出现未知键：{sorted(refs)}"
            for kind, ref in refs.items():
                assert isinstance(ref["r"], int) and ref["r"] > 0, f"{path.name} 的 {kind} 排名异常"
                teams = ref["t"]
                assert isinstance(teams, list) and 1 <= len(teams) <= 3, f"{path.name} 的 {kind} 队伍数异常"
                for team in teams:
                    assert team, f"{path.name} 的 {kind} 出现空队伍"
                    for student_id in team:
                        assert student_id in ids, f"{path.name} 的 {kind} 队伍含未知学生 {student_id}"
    assert with_refs > 0, "没有任何场次带最高排名参考"
    assert with_refs / total > 0.5, f"带参考的场次太少：{with_refs}/{total}"


def test_目录带招募类型():
    """招募类型来自第三方表：缺列时流水线会退化，这里拦住「整列空掉」的情况。"""
    catalog = load("usage-catalog.json")
    allowed = {"常驻", "限定", "活动赠送", "FES限定", ""}
    students = catalog["students"]
    for student in students:
        assert "recruit" in student, f"{student['name']} 缺少招募类型字段"
        assert student["recruit"] in allowed, f"{student['name']} 的招募类型异常：{student['recruit']}"
    known = sum(1 for student in students if student["recruit"])
    assert known >= len(students) * 0.9, f"招募类型缺失过多：{known}/{len(students)}"
