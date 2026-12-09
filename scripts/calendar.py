"""日服日历数据流水线。

数据来源：
- Yuzu Trends 排期 feed（TSV）：`https://yuzutrends.app/txt/en/schedule/jp.txt`
- Yuzu Trends 赛季目录（TSV）：`https://yuzutrends.app/txt/raids/jp.txt`
- SchaleDB 中文资料：`https://schaledb.com/data/cn/*.min.json`
  （另可选读取 `en/raids.min.json` 补英文首领名，用于把尚未收录赛季的作战对到中文名）

产物：
- `data/calendar.json`：{"updated": ISO8601 UTC, "entries": [...]}
- `data/calendar-status.json`：{"attempted", "last_success", "ok", "error", "counts"}

约定：
- 先在临时目录生成并校验，通过后原子替换 `data/` 下的文件。
- 任何一步失败都保留上一份快照，只把 status 写成 ok=false + error，并以非 0 退出码结束。
- 所有时间按日本时间（JST，UTC+9）换算。
"""

from __future__ import annotations

import os
import sys

# 本文件与标准库 calendar 同名：作为脚本运行时自身目录排在 sys.path 首位，
# 会遮蔽标准库（urllib / email 等会间接 import calendar）。先把自身目录移出去。
_SELF_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path[:] = [item for item in sys.path if os.path.abspath(item or os.curdir) != _SELF_DIR]

import json
import re
import shutil
import tempfile
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Sequence
from urllib import error as urlerror
from urllib import request

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
CALENDAR_FILE = "calendar.json"
STATUS_FILE = "calendar-status.json"
TMP_PREFIX = ".tmp-calendar-"

USER_AGENT = "ba-nav-calendar-sync/1.0 (static site data pipeline; python-urllib)"
TIMEOUT = 30
RETRIES = 2

SCHEDULE_URL = "https://yuzutrends.app/txt/en/schedule/jp.txt"
RAIDS_URL = "https://yuzutrends.app/txt/raids/jp.txt"
SCHALEDB_URL = "https://schaledb.com/data/{lang}/{name}.min.json"
DASHBOARD_URL = "https://yuzutrends.app/dashboard/jp"
RAID_PAGE = "https://schaledb.com/raid/{id}"
EVENT_PAGE = "https://schaledb.com/event/{id}"

# 上游 Track -> 日历类别；其余 track 一律忽略。
KIND_MAP = {
    "pickup": "banner",
    "event": "event",
    "raid": "raid",
    "eraid": "grand",
    "multifloor": "frr",
}
KINDS = tuple(KIND_MAP.values())
KIND_ORDER = {kind: index for index, kind in enumerate(KINDS)}

SCHEDULE_COLUMNS = ("Track", "Title", "Start", "End", "Prediction", "Details")
CATALOG_COLUMNS = ("Id", "Boss", "Armor", "Location", "Date")

# 校验门槛（上游结构变化时让流水线失败，而不是产出半截数据）。
MIN_SCHEDULE_ROWS = 500
MIN_CATALOG_ROWS = 50
MIN_ENTRIES = 100
KIND_MINIMUMS = {"banner": 50, "event": 30, "raid": 30, "grand": 10, "frr": 10}

JST = timezone(timedelta(hours=9))
UTC = timezone.utc

ISO_MOMENT_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$"
)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MINUTE_RE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$")
STUDENT_RE = re.compile(r"(?P<name>[^,]+?)\((?P<id>\d+)(?P<flags>[^)]*)\)")
TERRAIN_SUFFIX_RE = re.compile(r"_(Indoor|Outdoor|Street)$", re.IGNORECASE)


class PipelineError(RuntimeError):
    """流水线失败：保留旧快照，只写失败状态。"""


# ---------------------------------------------------------------------------
# 时间换算
# ---------------------------------------------------------------------------


def parse_utc(value: str) -> datetime:
    """解析上游的 ISO 8601 时间（必须带时区），返回 UTC 感知时间。"""
    text = str(value).strip()
    if not ISO_MOMENT_RE.match(text):
        raise PipelineError(f"非法时间：{value!r}")
    try:
        moment = datetime.fromisoformat(text)
    except ValueError as exc:  # pragma: no cover - 正则已挡住绝大多数情况
        raise PipelineError(f"非法时间：{value!r}") from exc
    if moment.tzinfo is None:
        raise PipelineError(f"时间缺少时区：{value!r}")
    return moment.astimezone(UTC)


def to_jst(moment: datetime) -> datetime:
    return moment.astimezone(JST)


def jst_date(moment: datetime) -> str:
    return to_jst(moment).strftime("%Y-%m-%d")


def jst_minute(moment: datetime) -> str:
    return to_jst(moment).strftime("%Y-%m-%d %H:%M")


def now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def epoch_to_utc(epoch: int | float) -> datetime:
    return datetime.fromtimestamp(float(epoch), UTC)


# ---------------------------------------------------------------------------
# TSV 解析
# ---------------------------------------------------------------------------


def parse_tsv(text: str) -> tuple[list[str], list[list[str]]]:
    """解析带注释的 TSV：注释行以 # 开头，首个非注释行是表头。"""
    header: list[str] | None = None
    rows: list[list[str]] = []
    for raw in str(text).splitlines():
        line = raw.rstrip("\r")
        if not line.strip():
            continue
        if line.lstrip().startswith("#"):
            continue
        fields = line.split("\t")
        if header is None:
            header = [item.strip() for item in fields]
            continue
        rows.append(fields)
    if header is None:
        raise PipelineError("TSV 缺少表头")
    return header, rows


def _rows_to_dicts(
    header: Sequence[str],
    rows: Iterable[Sequence[str]],
    columns: Sequence[str],
    source: str,
) -> list[dict[str, str]]:
    missing = [name for name in columns if name not in header]
    if missing:
        raise PipelineError(f"{source} 缺少列：{'、'.join(missing)}")
    index = {name: header.index(name) for name in columns}
    parsed: list[dict[str, str]] = []
    for fields in rows:
        padded = list(fields) + [""] * max(0, len(header) - len(fields))
        parsed.append({name: padded[position].strip() for name, position in index.items()})
    return parsed


def parse_schedule(text: str, *, min_rows: int = MIN_SCHEDULE_ROWS) -> list[dict[str, str]]:
    """解析排期 feed，返回 {Track, Title, Start, End, Prediction, Details} 字典列表。"""
    header, rows = parse_tsv(text)
    if len(rows) < min_rows:
        raise PipelineError(f"排期行数不足：{len(rows)} < {min_rows}")
    return _rows_to_dicts(header, rows, SCHEDULE_COLUMNS, "排期 feed")


def parse_catalog(text: str, *, min_rows: int = MIN_CATALOG_ROWS) -> list[dict[str, str]]:
    """解析赛季目录，返回 {Id, Boss, Armor, Location, Date} 字典列表。"""
    header, rows = parse_tsv(text)
    if len(rows) < min_rows:
        raise PipelineError(f"赛季目录行数不足：{len(rows)} < {min_rows}")
    return _rows_to_dicts(header, rows, CATALOG_COLUMNS, "赛季目录")


def parse_details(text: str) -> dict[str, str]:
    """解析 Details 列：`key=value; key=value`。"""
    details: dict[str, str] = {}
    for chunk in str(text or "").split(";"):
        chunk = chunk.strip()
        if not chunk or "=" not in chunk:
            continue
        key, _, value = chunk.partition("=")
        details[key.strip()] = value.strip()
    return details


def parse_students(value: str) -> list[tuple[str, int]]:
    """解析 `students=` 值：`Name(Id,flag),Name(Id)`，名字本身可能带括号。"""
    found: list[tuple[str, int]] = []
    seen: set[int] = set()
    for match in STUDENT_RE.finditer(str(value or "")):
        name = match.group("name").strip()
        student_id = int(match.group("id"))
        if not name or student_id in seen:
            continue
        seen.add(student_id)
        found.append((name, student_id))
    return found


def parse_armor_pairs(value: str) -> list[dict[str, str]]:
    """解析 `bosses=Armor:Difficulty,Armor:Difficulty`。"""
    armors: list[dict[str, str]] = []
    for chunk in str(value or "").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        armor, _, difficulty = chunk.partition(":")
        armor = armor.strip()
        if not armor:
            continue
        item = {"type": armor}
        difficulty = difficulty.strip()
        if difficulty:
            item["difficulty"] = difficulty
        armors.append(item)
    return armors


def parse_int(value: Any) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def normalize(text: Any) -> str:
    """用于名称匹配：NFKC + 小写 + 去掉非字母数字与汉字。"""
    folded = unicodedata.normalize("NFKC", str(text or "")).casefold()
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", folded)


def kind_of(track: str) -> str | None:
    return KIND_MAP.get(str(track).strip())


def is_predicted(value: str) -> bool:
    return str(value or "").strip().lower() == "yes"


# ---------------------------------------------------------------------------
# SchaleDB 索引
# ---------------------------------------------------------------------------


@dataclass
class Lookups:
    students: dict[int, str] = field(default_factory=dict)
    event_names: dict[int, str] = field(default_factory=dict)
    event_open: dict[int, int] = field(default_factory=dict)
    raid_seasons: dict[str, dict[int, int]] = field(default_factory=dict)
    raid_displays: dict[str, dict[int, int]] = field(default_factory=dict)
    raid_names: dict[int, str] = field(default_factory=dict)
    raid_aliases: dict[int, tuple[str, ...]] = field(default_factory=dict)
    multifloor: tuple[dict[str, Any], ...] = ()
    catalog: dict[str, dict[str, str]] = field(default_factory=dict)


def index_students(payload: Any) -> dict[int, str]:
    names: dict[int, str] = {}
    if not isinstance(payload, Mapping):
        return names
    for key, value in payload.items():
        if not isinstance(value, Mapping):
            continue
        student_id = parse_int(value.get("Id", key))
        name = str(value.get("Name") or "").strip()
        if student_id is None or not name:
            continue
        names[student_id] = name
    return names


def index_event_names(payload: Any) -> dict[int, str]:
    names: dict[int, str] = {}
    if not isinstance(payload, Mapping):
        return names
    raw = payload.get("EventName")
    if not isinstance(raw, Mapping):
        return names
    for key, value in raw.items():
        event_id = parse_int(key)
        name = str(value or "").strip()
        if event_id is None or not name:
            continue
        names[event_id] = name
    return names


def index_event_open(payload: Any) -> dict[int, int]:
    """活动日服首开时间（epoch 秒），用于交叉校验。"""
    opened: dict[int, int] = {}
    if not isinstance(payload, Mapping):
        return opened
    for item in payload.get("Events") or []:
        if not isinstance(item, Mapping):
            continue
        event_id = parse_int(item.get("Id"))
        original = item.get("Original")
        moment = original.get("EventOpenJp") if isinstance(original, Mapping) else None
        if event_id is None or not isinstance(moment, (int, float)):
            continue
        opened[event_id] = int(moment)
    return opened


def _pick_jp_block(blocks: Sequence[Any]) -> Mapping[str, Any]:
    """日服是最早开服的区服：取最早一期的开始时间最小的那个赛季块。"""
    best: tuple[int, Mapping[str, Any]] | None = None
    for block in blocks:
        if not isinstance(block, Mapping):
            continue
        starts = [
            season.get("Start")
            for season in block.get("Seasons") or []
            if isinstance(season, Mapping) and isinstance(season.get("Start"), (int, float))
        ]
        if not starts:
            continue
        candidate = (int(min(starts)), block)
        if best is None or candidate[0] < best[0]:
            best = candidate
    return best[1] if best else {}


def _index_seasons(seasons: Iterable[Any]) -> tuple[dict[int, int], dict[int, int]]:
    by_start: dict[int, int] = {}
    by_display: dict[int, int] = {}
    for season in seasons:
        if not isinstance(season, Mapping):
            continue
        raid_id = season.get("RaidId")
        start = season.get("Start")
        if not isinstance(raid_id, int) or not isinstance(start, (int, float)):
            continue
        by_start[int(start)] = raid_id
        display = season.get("SeasonDisplay")
        if isinstance(display, int):
            by_display[display] = raid_id
    return by_start, by_display


def index_raid_seasons(payload: Any) -> tuple[dict[str, dict[int, int]], dict[str, dict[int, int]]]:
    block = _pick_jp_block((payload or {}).get("RaidSeasons") or []) if isinstance(payload, Mapping) else {}
    raid_start, raid_display = _index_seasons(block.get("Seasons") or [])
    grand_start, grand_display = _index_seasons(block.get("EliminateSeasons") or [])
    return (
        {"raid": raid_start, "grand": grand_start},
        {"raid": raid_display, "grand": grand_display},
    )


def _alias_set(*values: Any) -> tuple[str, ...]:
    aliases = {normalize(value) for value in values}
    return tuple(sorted(alias for alias in aliases if alias))


def index_raids(cn_payload: Any, en_payload: Any = None) -> tuple[dict[int, str], dict[int, tuple[str, ...]]]:
    names: dict[int, str] = {}
    aliases: dict[int, tuple[str, ...]] = {}
    if not isinstance(cn_payload, Mapping):
        return names, aliases
    english: dict[int, Mapping[str, Any]] = {}
    if isinstance(en_payload, Mapping):
        for item in en_payload.get("Raid") or []:
            if isinstance(item, Mapping) and isinstance(item.get("Id"), int):
                english[item["Id"]] = item
    for item in cn_payload.get("Raid") or []:
        if not isinstance(item, Mapping) or not isinstance(item.get("Id"), int):
            continue
        raid_id = item["Id"]
        name = str(item.get("Name") or "").strip()
        if name:
            names[raid_id] = name
        twin = english.get(raid_id, {})
        aliases[raid_id] = _alias_set(
            item.get("DevName"),
            item.get("PathName"),
            twin.get("Name") if isinstance(twin, Mapping) else None,
            twin.get("DevName") if isinstance(twin, Mapping) else None,
            twin.get("PathName") if isinstance(twin, Mapping) else None,
        )
    return names, aliases


def index_multifloor(cn_payload: Any, en_payload: Any = None) -> tuple[dict[str, Any], ...]:
    entries: list[dict[str, Any]] = []
    if not isinstance(cn_payload, Mapping):
        return ()
    english: dict[int, Mapping[str, Any]] = {}
    if isinstance(en_payload, Mapping):
        for item in en_payload.get("MultiFloorRaid") or []:
            if isinstance(item, Mapping) and isinstance(item.get("Id"), int):
                english[item["Id"]] = item
    for item in cn_payload.get("MultiFloorRaid") or []:
        if not isinstance(item, Mapping) or not isinstance(item.get("Id"), int):
            continue
        path = str(item.get("PathName") or "")
        twin = english.get(item["Id"], {})
        entries.append(
            {
                "id": item["Id"],
                "name": str(item.get("Name") or "").strip(),
                "armor": str(item.get("ArmorType") or "").strip(),
                "aliases": _alias_set(
                    path.split("_")[0],
                    item.get("DevName"),
                    twin.get("Name") if isinstance(twin, Mapping) else None,
                    twin.get("PathName", "").split("_")[0] if isinstance(twin, Mapping) else None,
                ),
            }
        )
    return tuple(entries)


def index_catalog(rows: Iterable[Mapping[str, str]]) -> dict[str, dict[str, str]]:
    return {str(row.get("Id") or "").strip(): dict(row) for row in rows if row.get("Id")}


def build_lookups(
    *,
    students: Any = None,
    localization: Any = None,
    events: Any = None,
    raids: Any = None,
    raids_en: Any = None,
    catalog_rows: Iterable[Mapping[str, str]] = (),
) -> Lookups:
    raid_seasons, raid_displays = index_raid_seasons(raids)
    raid_names, raid_aliases = index_raids(raids, raids_en)
    return Lookups(
        students=index_students(students),
        event_names=index_event_names(localization),
        event_open=index_event_open(events),
        raid_seasons=raid_seasons,
        raid_displays=raid_displays,
        raid_names=raid_names,
        raid_aliases=raid_aliases,
        multifloor=index_multifloor(raids, raids_en),
        catalog=index_catalog(catalog_rows),
    )


# ---------------------------------------------------------------------------
# 名称匹配
# ---------------------------------------------------------------------------


def match_by_name(title: str, aliases: Mapping[int, tuple[str, ...]]) -> int | None:
    """按英文首领名匹配 SchaleDB 首领：完全相同 > 前缀 > 包含。"""
    norm = normalize(title)
    if not norm:
        return None
    best: tuple[int, int] | None = None
    for raid_id, names in aliases.items():
        for alias in names:
            if len(alias) < 3:
                continue
            if norm == alias:
                score = 1000 + len(alias)
            elif norm.startswith(alias) or alias.startswith(norm):
                score = 100 + len(alias)
            elif alias in norm:
                score = 10 + len(alias)
            else:
                continue
            if best is None or score > best[0]:
                best = (score, raid_id)
    return best[1] if best else None


def match_raid(kind: str, start: datetime, season: int | None, title: str, lookups: Lookups) -> int | None:
    """把总力战 / 大决战条目对到 SchaleDB 首领：开赛时间 > 赛季号 > 首领名。"""
    starts = lookups.raid_seasons.get(kind) or {}
    raid_id = starts.get(int(start.timestamp()))
    if raid_id is not None:
        return raid_id
    if season is not None:
        raid_id = (lookups.raid_displays.get(kind) or {}).get(season)
        if raid_id is not None:
            return raid_id
    return match_by_name(title, lookups.raid_aliases)


def match_multifloor(title: str, armor: str, lookups: Lookups) -> dict[str, Any] | None:
    norm = normalize(title)
    if not norm:
        return None
    best: tuple[int, dict[str, Any]] | None = None
    for entry in lookups.multifloor:
        if armor and entry["armor"] and entry["armor"] != armor:
            continue
        for alias in entry["aliases"]:
            if len(alias) < 3:
                continue
            if norm == alias:
                score = 1000 + len(alias)
            elif norm.startswith(alias) or alias.startswith(norm):
                score = 100 + len(alias)
            elif alias in norm:
                score = 10 + len(alias)
            else:
                continue
            if best is None or score > best[0]:
                best = (score, entry)
    return best[1] if best else None


def match_event(details: Mapping[str, str], lookups: Lookups) -> int | None:
    """活动 ID 直接对应 SchaleDB；复刻条目（rerun=1）回落到原活动 ID。"""
    event_id = parse_int(details.get("eventId"))
    if event_id is None:
        return None
    if event_id in lookups.event_names:
        return event_id
    if details.get("rerun"):
        for candidate in (event_id % 10000, event_id % 1000):
            if candidate in lookups.event_names:
                return candidate
    return None


# ---------------------------------------------------------------------------
# 条目构建
# ---------------------------------------------------------------------------


def clean_raid_title(title: str) -> str:
    """老排期标题带地形后缀（如 Chesed_Outdoor），展示时去掉。"""
    return TERRAIN_SUFFIX_RE.sub("", str(title or "").strip()).strip()


def _armors_for(kind: str, details: Mapping[str, str], season: int | None, lookups: Lookups) -> list[dict[str, str]]:
    if kind == "grand":
        armors = parse_armor_pairs(details.get("bosses", ""))
        if armors:
            return armors
    armor = details.get("armor", "").strip()
    if not armor and season is not None:
        prefix = "E" if kind == "grand" else "R" if kind == "raid" else ""
        catalog = lookups.catalog.get(f"{prefix}{season}") if prefix else None
        if catalog:
            armor = str(catalog.get("Armor") or "").strip()
    if not armor:
        return []
    item = {"type": armor}
    difficulty = details.get("maxDifficulty", "").strip()
    if kind == "raid" and difficulty:
        item["difficulty"] = difficulty
    return [item]


def build_entry(row: Mapping[str, str], lookups: Lookups, stats: Counter) -> dict[str, Any] | None:
    kind = kind_of(row.get("Track", ""))
    if kind is None:
        return None
    start = parse_utc(row.get("Start", ""))
    end = parse_utc(row.get("End", ""))
    if end < start:
        raise PipelineError(f"排期结束早于开始：{row.get('Title')!r}")
    details = parse_details(row.get("Details", ""))
    title_en = str(row.get("Title") or "").strip()
    season = parse_int(details.get("season"))

    entry: dict[str, Any] = {
        "kind": kind,
        "title": title_en,
        "titleEn": title_en,
        "start": jst_date(start),
        "end": jst_date(end),
        "from": jst_minute(start),
        "until": jst_minute(end),
        "source": DASHBOARD_URL,
        "predicted": is_predicted(row.get("Prediction", "")),
    }
    if season is not None:
        entry["season"] = season

    if kind == "banner":
        students = []
        for name, student_id in parse_students(details.get("students", "")):
            localized = lookups.students.get(student_id)
            if localized is None:
                stats["unmatched_students"] += 1
            students.append({"id": student_id, "name": localized or name})
        entry["students"] = students
        if students:
            entry["title"] = "、".join(student["name"] for student in students)
        return entry

    if kind == "event":
        event_id = match_event(details, lookups)
        if event_id is None:
            stats["unmatched_events"] += 1
            stats["unmatched_titles"] += 1
            return entry
        entry["title"] = lookups.event_names[event_id]
        entry["source"] = EVENT_PAGE.format(id=event_id)
        opened = lookups.event_open.get(event_id)
        if opened is not None and not details.get("rerun"):
            if jst_date(epoch_to_utc(opened)) != entry["start"]:
                stats["event_date_mismatch"] += 1
        return entry

    entry["armors"] = _armors_for(kind, details, season, lookups)
    if kind == "frr":
        matched = match_multifloor(title_en, details.get("armor", ""), lookups)
        if matched and matched["name"]:
            entry["title"] = matched["name"]
            stats["matched_multifloor"] += 1
        else:
            stats["unmatched_multifloor"] += 1
            stats["unmatched_titles"] += 1
        return entry

    raid_id = match_raid(kind, start, season, title_en, lookups)
    name = lookups.raid_names.get(raid_id) if raid_id is not None else None
    if raid_id is None or not name:
        stats["unmatched_raids"] += 1
        stats["unmatched_titles"] += 1
        entry["title"] = clean_raid_title(title_en) or title_en
        return entry
    entry["title"] = name
    entry["source"] = RAID_PAGE.format(id=raid_id)
    return entry


def entry_key(entry: Mapping[str, Any]) -> tuple[str, str, str, str]:
    return (
        str(entry.get("kind")),
        str(entry.get("start")),
        str(entry.get("end")),
        str(entry.get("title")),
    )


def sort_key(entry: Mapping[str, Any]) -> tuple[str, str, int, str]:
    return (
        str(entry.get("start")),
        str(entry.get("end")),
        KIND_ORDER.get(str(entry.get("kind")), len(KINDS)),
        str(entry.get("title")),
    )


def build_entries(
    rows: Iterable[Mapping[str, str]],
    lookups: Lookups,
) -> tuple[list[dict[str, Any]], Counter]:
    stats: Counter = Counter()
    entries: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for row in rows:
        entry = build_entry(row, lookups, stats)
        if entry is None:
            continue
        key = entry_key(entry)
        if key in entries:
            stats["duplicates"] += 1
            continue
        entries[key] = entry
    ordered = sorted(entries.values(), key=sort_key)
    return ordered, stats


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------


def _is_real_date(value: str) -> bool:
    if not DATE_RE.match(value):
        return False
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        return False
    return True


def validate_entries(
    entries: Sequence[Mapping[str, Any]],
    *,
    min_entries: int = MIN_ENTRIES,
    kind_minimums: Mapping[str, int] | None = None,
) -> None:
    """校验门槛：不满足直接抛错，保留旧快照。"""
    if len(entries) < min_entries:
        raise PipelineError(f"条目数不足：{len(entries)} < {min_entries}")
    minimums = KIND_MINIMUMS if kind_minimums is None else kind_minimums
    counts = Counter(str(entry.get("kind")) for entry in entries)
    for kind, minimum in minimums.items():
        if counts.get(kind, 0) < minimum:
            raise PipelineError(f"类别 {kind} 条目不足：{counts.get(kind, 0)} < {minimum}")

    seen: set[tuple[str, str, str, str]] = set()
    for entry in entries:
        kind = str(entry.get("kind"))
        title = str(entry.get("title") or "").strip()
        start = str(entry.get("start") or "")
        end = str(entry.get("end") or "")
        if kind not in KINDS:
            raise PipelineError(f"未知类别：{kind!r}")
        if not title:
            raise PipelineError(f"条目标题为空：{entry!r}")
        if not _is_real_date(start) or not _is_real_date(end):
            raise PipelineError(f"非法日期：{start!r} ~ {end!r}")
        if start > end:
            raise PipelineError(f"开始晚于结束：{title!r} {start} > {end}")
        for field in ("from", "until"):
            value = entry.get(field)
            if value is not None and not MINUTE_RE.match(str(value)):
                raise PipelineError(f"非法时间：{field}={value!r}")
        if not str(entry.get("source") or "").startswith("https://"):
            raise PipelineError(f"来源链接非法：{entry.get('source')!r}")
        if not isinstance(entry.get("predicted"), bool):
            raise PipelineError(f"predicted 不是布尔值：{entry!r}")
        if kind == "banner":
            students = entry.get("students")
            if not isinstance(students, list) or not students:
                raise PipelineError(f"卡池缺少学生：{title!r}")
            for student in students:
                if not isinstance(student, Mapping) or not isinstance(student.get("id"), int):
                    raise PipelineError(f"学生字段非法：{student!r}")
                if not str(student.get("name") or "").strip():
                    raise PipelineError(f"学生缺名：{student!r}")
        if kind in ("raid", "grand", "frr") and not isinstance(entry.get("armors"), list):
            raise PipelineError(f"作战缺少护甲字段：{title!r}")
        key = entry_key(entry)
        if key in seen:
            raise PipelineError(f"重复条目：{key}")
        seen.add(key)


# ---------------------------------------------------------------------------
# 抓取
# ---------------------------------------------------------------------------


def fetch_text(url: str) -> str:
    last: Exception | None = None
    for _ in range(RETRIES + 1):
        try:
            req = request.Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "text/plain, application/json;q=0.9, */*;q=0.8",
                },
            )
            with request.urlopen(req, timeout=TIMEOUT) as response:  # noqa: S310 - 固定 https 上游
                return response.read().decode("utf-8")
        except (urlerror.URLError, TimeoutError, OSError) as exc:
            last = exc
    raise PipelineError(f"抓取失败 {url}：{last}")


def fetch_json(url: str) -> Any:
    try:
        return json.loads(fetch_text(url))
    except json.JSONDecodeError as exc:
        raise PipelineError(f"JSON 解析失败 {url}：{exc}") from exc


def collect_sources(fetcher: Callable[[str], str] = fetch_text) -> dict[str, Any]:
    """抓取全部上游原始数据（纯文本与已解析 JSON）。"""
    sources: dict[str, Any] = {
        "schedule": fetcher(SCHEDULE_URL),
        "raids": fetcher(RAIDS_URL),
    }
    for key, name in (
        ("students", "students"),
        ("localization", "localization"),
        ("raids_cn", "raids"),
        ("events", "events"),
    ):
        try:
            sources[key] = json.loads(fetcher(SCHALEDB_URL.format(lang="cn", name=name)))
        except json.JSONDecodeError as exc:
            raise PipelineError(f"SchaleDB {name} JSON 解析失败：{exc}") from exc
    # 英文首领名是可选项：拿不到就退化为只按开赛时间 / 赛季号匹配。
    try:
        sources["raids_en"] = json.loads(fetcher(SCHALEDB_URL.format(lang="en", name="raids")))
    except (PipelineError, json.JSONDecodeError):
        sources["raids_en"] = None
    return sources


def build_payload(sources: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, int]]:
    """把上游原始数据变成 calendar.json 的内容与 status.counts。"""
    rows = parse_schedule(sources.get("schedule", ""))
    catalog_rows = parse_catalog(sources.get("raids", ""))
    lookups = build_lookups(
        students=sources.get("students"),
        localization=sources.get("localization"),
        events=sources.get("events"),
        raids=sources.get("raids_cn"),
        raids_en=sources.get("raids_en"),
        catalog_rows=catalog_rows,
    )
    entries, stats = build_entries(rows, lookups)
    validate_entries(entries)

    counts: dict[str, int] = {"entries": len(entries)}
    for kind in KINDS:
        counts[kind] = sum(1 for entry in entries if entry["kind"] == kind)
    counts["predicted"] = sum(1 for entry in entries if entry["predicted"])
    for key in (
        "unmatched_titles",
        "unmatched_students",
        "unmatched_events",
        "unmatched_raids",
        "unmatched_multifloor",
        "matched_multifloor",
        "event_date_mismatch",
        "duplicates",
    ):
        counts[key] = int(stats.get(key, 0))
    counts["schedule_rows"] = len(rows)
    counts["catalog_rows"] = len(catalog_rows)
    return {"updated": now_iso(), "entries": entries}, counts


# ---------------------------------------------------------------------------
# 落盘
# ---------------------------------------------------------------------------


def read_status(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def dump_json(payload: Any) -> bytes:
    return (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def _clear_stale_tmp(data_dir: Path) -> None:
    for item in data_dir.glob(f"{TMP_PREFIX}*"):
        if item.is_dir():
            shutil.rmtree(item, ignore_errors=True)
        else:
            item.unlink(missing_ok=True)


def write_snapshot(data_dir: Path, payload: dict[str, Any], status: dict[str, Any]) -> None:
    """先在临时目录生成并回读校验，通过后原子替换 data/ 下的文件。"""
    data_dir.mkdir(parents=True, exist_ok=True)
    _clear_stale_tmp(data_dir)
    tmp_dir = Path(tempfile.mkdtemp(prefix=TMP_PREFIX, dir=data_dir))
    try:
        calendar_tmp = tmp_dir / CALENDAR_FILE
        status_tmp = tmp_dir / STATUS_FILE
        calendar_tmp.write_bytes(dump_json(payload))
        status_tmp.write_bytes(dump_json(status))
        written = json.loads(calendar_tmp.read_text(encoding="utf-8"))
        if not isinstance(written, dict) or not written.get("entries"):
            raise PipelineError("回读校验失败：生成的快照为空")
        validate_entries(written["entries"])
        os.replace(calendar_tmp, data_dir / CALENDAR_FILE)
        os.replace(status_tmp, data_dir / STATUS_FILE)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def write_status(data_dir: Path, status: dict[str, Any]) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    target = data_dir / STATUS_FILE
    tmp = data_dir / f"{TMP_PREFIX}{STATUS_FILE}"
    tmp.write_bytes(dump_json(status))
    os.replace(tmp, target)


def make_status(
    *,
    attempted: str,
    ok: bool,
    error: str | None,
    last_success: str | None,
    counts: Mapping[str, int],
) -> dict[str, Any]:
    return {
        "attempted": attempted,
        "last_success": last_success,
        "ok": ok,
        "error": error,
        "counts": {str(key): int(value) for key, value in counts.items()},
    }


def run(data_dir: Path = DATA_DIR, fetcher: Callable[[str], str] = fetch_text) -> int:
    attempted = now_iso()
    previous = read_status(data_dir / STATUS_FILE)
    last_success = previous.get("last_success") if isinstance(previous.get("last_success"), str) else None
    try:
        payload, counts = build_payload(collect_sources(fetcher))
        status = make_status(
            attempted=attempted,
            ok=True,
            error=None,
            last_success=attempted,
            counts=counts,
        )
        write_snapshot(data_dir, payload, status)
    except Exception as exc:  # noqa: BLE001 - 任何失败都只更新 status
        previous_counts = previous.get("counts")
        status = make_status(
            attempted=attempted,
            ok=False,
            error=f"{type(exc).__name__}: {exc}",
            last_success=last_success,
            counts=previous_counts if isinstance(previous_counts, dict) else {},
        )
        try:
            write_status(data_dir, status)
        except OSError as write_error:  # pragma: no cover - 磁盘不可写
            print(f"failed to write status: {write_error}", file=sys.stderr)
        print(f"calendar pipeline failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    print(
        "calendar pipeline ok: "
        f"{counts['entries']} entries "
        f"(banner {counts['banner']}, event {counts['event']}, raid {counts['raid']}, "
        f"grand {counts['grand']}, frr {counts['frr']}), "
        f"unmatched titles {counts['unmatched_titles']}"
    )
    return 0


def main() -> int:
    return run(DATA_DIR)


if __name__ == "__main__":
    raise SystemExit(main())
