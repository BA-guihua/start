"""好感规划流水线：数据整理、校验门槛与采样插值。"""

import base64
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import gift


# --------------------------------------------------------------------------- #
# 学生与礼物整理
# --------------------------------------------------------------------------- #


def student_payload() -> dict:
    return {
        "200": {
            "Id": 200,
            "Name": "小春",
            "FamilyName": "下江",
            "PathName": "Koharu",
            "IsReleased": [True],
            "FavorItemTags": ["花"],
            "FavorItemUniqueTags": ["书"],
            "DefaultOrder": 2,
        },
        "100": {
            "Id": 100,
            "Name": "爱露",
            "FamilyName": "陆八魔",
            "PathName": "Aru",
            "IsReleased": [True],
            "FavorItemTags": [],
            "FavorItemUniqueTags": [],
            "DefaultOrder": 1,
        },
        "300": {
            "Id": 300,
            "Name": "未实装",
            "FamilyName": "未",
            "PathName": "Locked",
            "IsReleased": [],
            "FavorItemTags": [],
            "FavorItemUniqueTags": [],
            "DefaultOrder": 0,
        },
    }


def test_build_students_filters_unreleased_and_sorts_by_order():
    students = gift.build_students(student_payload(), ["通用"])
    assert [student["name"] for student in students] == ["爱露", "小春"]
    assert students[1]["search"] == "下江 Koharu"
    assert students[1]["tags"] == ["花", "书", "通用"]
    assert students[0]["tags"] == ["通用"]


def test_build_items_filters_category_and_excluded_ids():
    payload = {
        "1": {"Id": 1, "Name": "花束", "Category": "Favor", "ExpValue": 240, "Rarity": "SSR", "Icon": "a", "Tags": []},
        "2": {"Id": 2, "Name": "巧克力", "Category": "Favor", "ExpValue": 60, "Rarity": "SR", "Icon": "b", "Tags": ["甜"]},
        "3": {"Id": 3, "Name": "强化石", "Category": "Material", "ExpValue": 0, "Rarity": "SR", "Icon": "c"},
        "4": {"Id": 4, "Name": "零经验礼物", "Category": "Favor", "ExpValue": 0, "Rarity": "SR", "Icon": "d"},
        "5998": {"Id": 5998, "Name": "拍立得", "Category": "Favor", "ExpValue": 60, "Rarity": "SR", "Icon": "e"},
    }
    items = gift.build_items(payload)
    assert [item["id"] for item in items] == [1, 2]
    assert items[0]["base"] == 240


# --------------------------------------------------------------------------- #
# 校验门槛
# --------------------------------------------------------------------------- #


def make_validate_inputs(count_students: int = 200, count_items: int = 30):
    students = [{"id": index, "name": f"学生 {index}"} for index in range(count_students)]
    items = [{"id": index, "name": f"礼物 {index}"} for index in range(count_items)]
    payload = base64.b64encode(b"\x00" * gift.TEMPLATE_BYTES).decode("ascii")
    templates = {str(item["id"]): payload for item in items}
    return students, items, templates


def test_validate_accepts_threshold_values():
    students, items, templates = make_validate_inputs()
    gift.validate(students, items, templates)


@pytest.mark.parametrize("count", [0, 199])
def test_validate_rejects_too_few_students(count):
    students, items, templates = make_validate_inputs(count_students=count)
    with pytest.raises(gift.PipelineError) as error:
        gift.validate(students, items, templates)
    assert "学生数不足" in str(error.value)


def test_validate_rejects_too_few_items():
    students, items, _ = make_validate_inputs(count_items=10)
    templates = {str(item["id"]): "x" for item in items}
    with pytest.raises(gift.PipelineError) as error:
        gift.validate(students, items, templates)
    assert "礼物数不足" in str(error.value)


def test_validate_rejects_broken_bond_table(monkeypatch):
    students, items, templates = make_validate_inputs()
    monkeypatch.setattr(gift, "BOND_LEVELS", [0, 10, 5])
    with pytest.raises(gift.PipelineError) as error:
        gift.validate(students, items, templates)
    assert "好感经验表" in str(error.value)


def test_validate_rejects_template_count_mismatch():
    students, items, templates = make_validate_inputs()
    templates.pop("0")
    with pytest.raises(gift.PipelineError) as error:
        gift.validate(students, items, templates)
    assert "模板数与礼物数不一致" in str(error.value)


def test_validate_rejects_wrong_template_size():
    students, items, templates = make_validate_inputs()
    templates["0"] = base64.b64encode(b"\x00" * 10).decode("ascii")
    with pytest.raises(gift.PipelineError) as error:
        gift.validate(students, items, templates)
    assert "模板长度不一致" in str(error.value)


# --------------------------------------------------------------------------- #
# 采样
# --------------------------------------------------------------------------- #


class Pixels:
    """模拟 PIL.Image.load()：支持 pixels[x, y] 取像素。"""

    def __init__(self, rows):
        self.rows = rows

    def __getitem__(self, key):
        x, y = key
        return self.rows[y][x]


def test_bilinear_interpolates_and_clamps():
    pixels = Pixels(
        [
            [(0, 0, 0, 255), (255, 0, 0, 255)],
            [(0, 255, 0, 255), (0, 0, 255, 255)],
        ]
    )
    red, green, blue, alpha = gift.bilinear(pixels, 2, 2, 0.5, 0.5)
    assert (red, green, blue, alpha) == (63.75, 63.75, 63.75, 255)
    assert gift.bilinear(pixels, 2, 2, -0.1, 0.5) == (0.0, 0.0, 0.0, 0.0)
    assert gift.bilinear(pixels, 2, 2, 0.5, 5) == (0.0, 0.0, 0.0, 0.0)
