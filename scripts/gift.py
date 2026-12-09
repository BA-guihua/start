#!/usr/bin/env python3
"""好感规划流水线：抓取 SchaleDB 的学生与礼物数据，产出好感规划页需要的数据。

用法（在仓库根目录）：

    python scripts/gift.py
    python scripts/gift.py --no-cache

产物：

    data/gift-students.json   学生名单（按实装顺序）与偏好标签
    data/gift-items.json      礼物清单（基础好感、稀有度、图标、标签）
    data/bond-levels.json     好感等级累计经验表（0–100 级）
    data/gift-templates.json  礼物图标识别模板（16×12×3 采样，base64）
    data/gift-status.json     同步状态

识别模板：参考站的模板直接取自游戏内截图，本项目改为把 SchaleDB 的礼物图标按
scripts/gift_card_model.json 标定的缩放与偏移合成到礼物格背景上，再按
gift/scan.mjs 的采样点取样，因此模板可以随礼物数据一起重新生成。
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CACHE = ROOT / ".cache" / "gift"
MODEL = Path(__file__).resolve().parent / "gift_card_model.json"

SCHALEDB = "https://schaledb.com/data/"
STUDENTS_URL = SCHALEDB + "cn/students.min.json"
ITEMS_URL = SCHALEDB + "cn/items.min.json"
CONFIG_URL = SCHALEDB + "config.min.json"
ICON_URL = "https://schaledb.com/images/item/icon/{icon}.webp"

# 初音未来的拍立得：联动纪念道具，参考站同样不纳入规划。
EXCLUDED_ITEMS = {5998}

# 好感等级累计经验表：levels[n] 表示升到 n 级所需的累计好感经验，共 101 项。
BOND_LEVELS = [
    0, 0, 15, 45, 75, 110, 145, 180, 220, 260, 300, 360, 450, 555, 675, 815, 975, 1155, 1360,
    1590, 1845, 2130, 2445, 2790, 3165, 3575, 4020, 4500, 5020, 5580, 6180, 6825, 7515, 8250,
    9030, 9860, 10740, 11670, 12655, 13695, 14790, 15945, 17160, 18435, 19770, 21170, 22635,
    24165, 25765, 27435, 29175, 30990, 32880, 34845, 36885, 39005, 41205, 43485, 45850, 48300,
    50835, 53460, 56175, 58980, 61875, 64865, 67950, 71130, 74410, 77790, 81270, 84855, 88545,
    92340, 96240, 100250, 104370, 108600, 112945, 117405, 121980, 126675, 131490, 136425,
    141480, 146660, 151965, 157395, 162955, 168645, 174465, 180420, 186510, 192735, 199095,
    205595, 212235, 219015, 225940, 233010, 240225,
]
BOND_SOURCE = "https://ba-guihua.github.io/gift/levels.json"

SAMPLE_COLUMNS = 16
SAMPLE_ROWS = 12
SAMPLE_POINTS = [
    ((column + 0.5) * 6, (row + 0.5) * 7)
    for row in range(SAMPLE_ROWS)
    for column in range(SAMPLE_COLUMNS)
]
TEMPLATE_BYTES = SAMPLE_COLUMNS * SAMPLE_ROWS * 3


class PipelineError(RuntimeError):
    """流水线无法继续时抛出。"""


# --------------------------------------------------------------------------- #
# 下载与缓存
# --------------------------------------------------------------------------- #


def fetch(url: str, timeout: int = 90, retries: int = 3) -> bytes:
    last: Exception | None = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "ba-nav-gift/1.0"})
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError, OSError) as error:  # noqa: PERF203 - 需要重试
            last = error
            time.sleep(1.5 * (attempt + 1))
    raise PipelineError(f"下载失败：{url}（{last}）")


def fetch_cached(url: str, name: str, use_cache: bool) -> bytes:
    target = CACHE / name
    if use_cache and target.exists():
        return target.read_bytes()
    payload = fetch(url)
    if use_cache:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)
    return payload


def fetch_json(url: str, name: str, use_cache: bool) -> Any:
    return json.loads(fetch_cached(url, name, use_cache).decode("utf-8"))


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False, dir=path.parent, newline="\n")
    try:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write("\n")
        handle.close()
        os.replace(handle.name, path)
    except BaseException:
        handle.close()
        Path(handle.name).unlink(missing_ok=True)
        raise


# --------------------------------------------------------------------------- #
# 数据整理
# --------------------------------------------------------------------------- #


def build_students(raw: Mapping[str, Any], common_tags: Sequence[str]) -> list[dict[str, Any]]:
    students = []
    for entry in raw.values():
        released = entry.get("IsReleased") or []
        if not released or not released[0]:
            continue
        family = str(entry.get("FamilyName") or "").strip()
        path = str(entry.get("PathName") or "").strip()
        students.append(
            {
                "id": int(entry["Id"]),
                "name": str(entry["Name"]),
                "search": f"{family} {path}".strip(),
                "tags": list(entry.get("FavorItemTags") or [])
                + list(entry.get("FavorItemUniqueTags") or [])
                + list(common_tags),
                "order": int(entry.get("DefaultOrder") or 0),
            }
        )
    students.sort(key=lambda student: student["order"])
    return students


def build_items(raw: Mapping[str, Any]) -> list[dict[str, Any]]:
    items = []
    for entry in raw.values():
        if entry.get("Category") != "Favor" or not (entry.get("ExpValue") or 0) > 0:
            continue
        if int(entry["Id"]) in EXCLUDED_ITEMS:
            continue
        items.append(
            {
                "id": int(entry["Id"]),
                "name": str(entry["Name"]),
                "base": int(entry["ExpValue"]),
                "rarity": str(entry["Rarity"]),
                "icon": str(entry["Icon"]),
                "tags": list(entry.get("Tags") or []),
            }
        )
    items.sort(key=lambda item: item["id"])
    return items


def bilinear(pixels: Any, width: int, height: int, x: float, y: float) -> tuple[float, float, float, float]:
    if x < 0 or y < 0 or x > width - 1 or y > height - 1:
        return (0.0, 0.0, 0.0, 0.0)
    left = int(x)
    top = int(y)
    fx = x - left
    fy = y - top

    def at(column: int, row: int) -> Sequence[int]:
        return pixels[min(max(column, 0), width - 1), min(max(row, 0), height - 1)]

    near = at(left, top)
    right = at(left + 1, top)
    below = at(left, top + 1)
    corner = at(left + 1, top + 1)
    return tuple(  # type: ignore[return-value]
        (near[channel] * (1 - fx) + right[channel] * fx) * (1 - fy)
        + (below[channel] * (1 - fx) + corner[channel] * fx) * fy
        for channel in range(4)
    )


def sample_template(icon: Any, transform: Mapping[str, float], background: Sequence[Sequence[int]]) -> bytes:
    width, height = icon.size
    pixels = icon.load()
    scale = float(transform["scale"])
    offset_x = float(transform["offsetX"])
    offset_y = float(transform["offsetY"])
    out = bytearray()
    for index, (dx, dy) in enumerate(SAMPLE_POINTS):
        red, green, blue, alpha = bilinear(pixels, width, height, (dx - offset_x) / scale, (dy - offset_y) / scale)
        weight = alpha / 255
        base = background[index]
        out += bytes(
            (
                round(red * weight + base[0] * (1 - weight)),
                round(green * weight + base[1] * (1 - weight)),
                round(blue * weight + base[2] * (1 - weight)),
            )
        )
    return bytes(out)


def build_templates(items: Sequence[Mapping[str, Any]], model: Mapping[str, Any], use_cache: bool) -> dict[str, str]:
    from PIL import Image

    templates: dict[str, str] = {}
    for item in items:
        raw = fetch_cached(ICON_URL.format(icon=item["icon"]), f"icons/{item['icon']}.webp", use_cache)
        icon = Image.open(io.BytesIO(raw)).convert("RGBA")
        rarity = item["rarity"]
        if rarity not in model["transform"]:
            raise PipelineError(f"缺少 {rarity} 稀有度的礼物格参数")
        template = sample_template(icon, model["transform"][rarity], model["background"][rarity])
        templates[str(item["id"])] = base64.b64encode(template).decode("ascii")
    return templates


def validate(students: Sequence[Any], items: Sequence[Any], templates: Mapping[str, str]) -> None:
    if len(students) < 200:
        raise PipelineError(f"学生数不足：{len(students)}")
    if len(items) < 30:
        raise PipelineError(f"礼物数不足：{len(items)}")
    if len(BOND_LEVELS) != 101 or any(
        BOND_LEVELS[index] > BOND_LEVELS[index + 1] for index in range(len(BOND_LEVELS) - 1)
    ):
        raise PipelineError("好感经验表必须是 101 项且单调不减")
    if len(templates) != len(items):
        raise PipelineError(f"识别模板数与礼物数不一致：{len(templates)} / {len(items)}")
    lengths = {len(base64.b64decode(value)) for value in templates.values()} if templates else set()
    if lengths != {TEMPLATE_BYTES}:
        raise PipelineError(f"识别模板长度不一致：{sorted(lengths)}")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="同步好感规划数据")
    parser.add_argument("--no-cache", action="store_true", help="忽略本地下载缓存")
    arguments = parser.parse_args(argv)
    use_cache = not arguments.no_cache

    attempted = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    status_path = DATA / "gift-status.json"
    try:
        model = json.loads(MODEL.read_text(encoding="utf-8"))
        raw_students = fetch_json(STUDENTS_URL, "cn_students.min.json", use_cache)
        raw_items = fetch_json(ITEMS_URL, "cn_items.min.json", use_cache)
        config = fetch_json(CONFIG_URL, "config.min.json", use_cache)

        students = build_students(raw_students, config.get("CommonFavorItemTags") or [])
        items = build_items(raw_items)
        templates = build_templates(items, model, use_cache)
        validate(students, items, templates)

        write_json(
            DATA / "gift-students.json",
            {"generated": attempted, "source": STUDENTS_URL, "students": students},
        )
        write_json(
            DATA / "gift-items.json",
            {"generated": attempted, "source": ITEMS_URL, "items": items},
        )
        write_json(
            DATA / "bond-levels.json",
            {"generated": attempted, "source": BOND_SOURCE, "levels": BOND_LEVELS},
        )
        write_json(DATA / "gift-templates.json", templates)

        counts = {"students": len(students), "items": len(items), "templates": len(templates)}
        write_json(
            status_path,
            {
                "attempted": attempted,
                "last_success": attempted,
                "ok": True,
                "error": None,
                "counts": counts,
            },
        )
        print(f"完成：{counts}")
        return 0
    except Exception as error:  # noqa: BLE001 - 失败要写进状态文件
        previous: dict[str, Any] = {}
        if status_path.exists():
            try:
                previous = json.loads(status_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                previous = {}
        write_json(
            status_path,
            {
                "attempted": attempted,
                "last_success": previous.get("last_success"),
                "ok": False,
                "error": str(error),
                "counts": previous.get("counts") or {},
            },
        )
        print(f"失败：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
