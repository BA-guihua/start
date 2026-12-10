#!/usr/bin/env python3
"""出场率流水线：抓取 Plana Stats 的日服赛季数据库，产出查询页与 Excel 生成器需要的数据。

用法（在仓库根目录）：

    python scripts/usage.py            # 全量同步
    python scripts/usage.py --limit 3  # 只处理前 3 期，便于调试

产物：

    data/usage-index.json      学生列表 + 场次元数据（查询页首屏）
    data/usage/{学生ID}.json    单个学生的全部场次明细（查询页按需读取）
    data/usage-compact.json    仅保留使用率 > 20% 的记录（Excel 生成器默认口径）
    data/usage-full/{年}.json   全部明细（Excel 特殊规则命中低使用率场次时懒加载）
    data/usage-catalog.json    赛季目录 + 学生实装信息（Excel 生成器选范围用）
    data/usage-avatars.json    学生头像雪碧图索引
    data/usage-avatars.webp    学生头像雪碧图
    data/usage-status.json     同步状态

统计口径与参考站一致：

- 分母 d = 该分段内「有队伍记录」的不同 crunid 数；dn = 分段名义人数。
- 总使用率 u =（自出人次 + 借取人次）÷ d；分段内自出率 o = 自出人次 ÷ d。
- 自出占比 p = 自出人数 ÷ 使用该学生的去重人数。
- 开专分布 s = 各专武等级人次 ÷ 该分段总人次。
- 大决战按护甲拆开：1-20000 名用三甲总分排名，1-1000 / 1-100 用该护甲自身排名
  （排名取自未过滤的 parquet，队伍记录只存在于 .db）。
- 每个场次另附 e：只借不用（a）与不带该学生（w）的最高排名，以及该玩家前 3 支队伍，
  只写进 data/usage/{学生ID}.json，供查询页展示。
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import shutil
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

import duckdb

from pipeline_common import (
    PipelineError,
    fetch_cached as fetch_cached_bytes,
    fetch_cached_json,
    make_status,
    now_iso,
    read_status,
    status_counts,
    status_last_success,
    write_json,
    write_status,
)

try:  # brotli 只有部分赛季文件用到
    import brotli
except ImportError:  # pragma: no cover - 依赖缺失时退化为不支持
    brotli = None

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CACHE = ROOT / ".cache" / "usage"

MANIFEST_URL = "https://d10ckrrtuobdz8.cloudfront.net/v2/manifest.json"
CDN = "https://d10ckrrtuobdz8.cloudfront.net/v2/"
SCHALEDB = "https://schaledb.com/data/"
ICON_URL = "https://schaledb.com/images/student/icon/{id}.webp"
# 招募类型：SchaleDB 不提供，取自 Yuzu Trends 的学生表（TSV）。
RECRUIT_URL = "https://yuzutrends.app/txt/en/students.txt"

BRACKETS = ["1-20000名", "Lunatic难度", "1-1000名", "1-100名"]
THRESHOLD = 20
BUILD_BUCKETS = {
    "one": 0,
    "two": 0,
    "three": 0,
    "four": 0,
    "five": 0,
    "UE30": 1,
    "UE40": 2,
    "UE50": 3,
    "UE60": 4,
}
TERRAIN_CN = {"Indoor": "室内", "Outdoor": "野外", "Street": "街区"}
BULLET_CN = {"Explosion": "爆发", "Piercing": "贯穿", "Mystic": "神秘", "Normal": "振动"}
ROLE_CN = {
    "DamageDealer": "输出",
    "Tank": "坦克",
    "Healer": "治疗",
    "Supporter": "辅助",
    "TacticalSupport": "战术支援",
    "Vehicle": "载具",
}
# Archive 是已并入常驻池的复刻学生，与 Permanent 同归「常驻」。
RECRUIT_CN = {
    "Permanent": "常驻",
    "Archive": "常驻",
    "Limited": "限定",
    "Event": "活动赠送",
    "Fes": "FES限定",
}
AVATAR_SIZE = 64
AVATAR_COLUMNS = 17


class PipelineError(RuntimeError):
    """流水线无法继续时抛出。"""


def round2(value: float) -> float:
    """两位小数，与上游统计口径一致（银行家舍入）。"""
    return round(value, 2)


# --------------------------------------------------------------------------- #
# 下载与缓存（UA、超时、重试与写盘由 pipeline_common 统一）
# --------------------------------------------------------------------------- #


def fetch_cached(url: str, name: str, use_cache: bool) -> bytes:
    return fetch_cached_bytes(url, CACHE / name, use_cache=use_cache)


def fetch_json(url: str, name: str, use_cache: bool) -> Any:
    return fetch_cached_json(url, CACHE / name, use_cache=use_cache)


def decode_database(raw: bytes) -> bytes:
    data = raw
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    elif data[8:12] != b"DUCK" and brotli is not None:
        data = brotli.decompress(data)
    if data[8:12] != b"DUCK":
        raise PipelineError("赛季文件不是 DuckDB 数据库")
    return data


def decode_parquet(raw: bytes) -> bytes:
    data = raw
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    elif data[:4] != b"PAR1" and brotli is not None:
        data = brotli.decompress(data)
    if data[:4] != b"PAR1":
        raise PipelineError("未过滤榜单不是 parquet 文件")
    return data


# --------------------------------------------------------------------------- #
# 上游元数据
# --------------------------------------------------------------------------- #


def normalize(text: Any) -> str:
    return "".join(str(text or "").split()).lower()


def load_roster(use_cache: bool) -> list[dict[str, Any]]:
    payload = fetch_json(f"{SCHALEDB}cn/students.min.json", "schaledb-cn-students.json", use_cache)
    roster = []
    for raw in payload.values():
        if not isinstance(raw, Mapping) or not isinstance(raw.get("Id"), int):
            continue
        roster.append(
            {
                "id": raw["Id"],
                "name": raw.get("Name") or raw.get("DevName") or f"学生 #{raw['Id']}",
                "en": raw.get("DevName") or "",
                "order": raw.get("DefaultOrder") if isinstance(raw.get("DefaultOrder"), int) else 10**6,
                "type": BULLET_CN.get(raw.get("BulletType") or "", raw.get("BulletType") or ""),
                "role": ROLE_CN.get(raw.get("TacticRole") or "", raw.get("TacticRole") or ""),
            }
        )
    roster.sort(key=lambda student: (student["order"], student["id"]))
    return roster


def load_recruit(use_cache: bool) -> dict[int, str]:
    """学生 ID -> 招募类型（常驻 / 限定 / 活动赠送 / FES限定）。

    数据源是第三方 TSV（Yuzu Trends），只用于展示：缺列或整体不可用时返回空表，
    让主流程照常产出快照，表格里该列留空即可。
    """
    text = fetch_cached(RECRUIT_URL, "yuzutrends-students.txt", use_cache).decode("utf-8")
    rows = [line for line in text.splitlines() if line and not line.startswith("#")]
    if not rows:
        return {}
    header = rows[0].split("\t")
    if "Id" not in header or "Recruit" not in header:
        print("招募类型：数据源缺少 Id/Recruit 列，本次留空", file=sys.stderr)
        return {}
    id_at = header.index("Id")
    recruit_at = header.index("Recruit")
    need = max(id_at, recruit_at)
    mapping: dict[int, str] = {}
    for line in rows[1:]:
        fields = line.split("\t")
        if len(fields) <= need or not fields[id_at].strip().isdigit():
            continue
        label = RECRUIT_CN.get(fields[recruit_at].strip(), "")
        if label:
            mapping[int(fields[id_at])] = label
    return mapping


def load_raid_lookup(use_cache: bool) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """返回 (日期 -> 赛季信息, 首领 ID -> 中文名)。"""
    payload = fetch_json(f"{SCHALEDB}cn/raids.min.json", "schaledb-cn-raids.json", use_cache)
    names = {raid["Id"]: raid.get("Name") or "" for raid in payload.get("Raid") or [] if isinstance(raid, Mapping) and isinstance(raid.get("Id"), int)}
    terrains = {
        raid["Id"]: "/".join(TERRAIN_CN.get(item, item) for item in (raid.get("Terrain") or []))
        for raid in payload.get("Raid") or []
        if isinstance(raid, Mapping) and isinstance(raid.get("Id"), int)
    }

    blocks = payload.get("RaidSeasons") or []
    block: Mapping[str, Any] = {}
    earliest: int | None = None
    for candidate in blocks:
        if not isinstance(candidate, Mapping):
            continue
        starts = [
            season.get("Start")
            for season in candidate.get("Seasons") or []
            if isinstance(season, Mapping) and isinstance(season.get("Start"), (int, float))
        ]
        if not starts:
            continue
        if earliest is None or min(starts) < earliest:
            earliest = int(min(starts))
            block = candidate

    def jst_stamp(timestamp: float) -> str:
        return datetime.fromtimestamp(timestamp + 9 * 3600, timezone.utc).strftime("%Y%m%d")

    by_date: dict[str, dict[str, Any]] = {}
    for key, seasons in (("TA", block.get("Seasons") or []), ("GA", block.get("EliminateSeasons") or [])):
        for season in seasons:
            if not isinstance(season, Mapping):
                continue
            raid_id = season.get("RaidId")
            start = season.get("Start")
            if not isinstance(raid_id, int) or not isinstance(start, (int, float)):
                continue
            by_date[f"{key}:{jst_stamp(float(start))}"] = {
                "raidId": raid_id,
                "name": names.get(raid_id) or "",
                "terrain": terrains.get(raid_id) or "",
            }
    return by_date, names


def release_dates() -> dict[int, str]:
    """学生实装日：取 data/calendar.json 里包含该学生的最早卡池开始日。"""
    path = DATA / "calendar.json"
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    dates: dict[int, str] = {}
    for entry in payload.get("entries") or []:
        if not isinstance(entry, Mapping) or entry.get("kind") != "banner":
            continue
        start = entry.get("start")
        if not isinstance(start, str):
            continue
        for student in entry.get("students") or []:
            if isinstance(student, Mapping) and isinstance(student.get("id"), int):
                current = dates.get(student["id"])
                if current is None or start < current:
                    dates[student["id"]] = start
    return dates


# --------------------------------------------------------------------------- #
# 单期统计
# --------------------------------------------------------------------------- #


def sql_path(path: Path) -> str:
    return str(path).replace("\\", "/").replace("'", "''")


def bracket_rows(
    connection: duckdb.DuckDBPyConnection,
    students_table: str,
    runs_table: str,
    join_sql: str,
    where_sql: str,
    params: Sequence[Any],
) -> tuple[dict[int, dict[str, int]], dict[int, list[int]], int]:
    aggregates = connection.execute(
        f"""
        select s.sid,
               count(*) as appearances,
               count(*) filter (where s.assist) as borrow_appearances,
               count(*) filter (where not s.assist) as own_appearances,
               count(distinct r.crunid) as users,
               count(distinct r.crunid) filter (where not s.assist) as own_users,
               count(distinct r.crunid) filter (where s.assist) as borrow_users
        from {students_table} s
        join {runs_table} r on r.runid = s.runid
        {join_sql}
        where {where_sql}
        group by s.sid
        """,
        list(params),
    ).fetchall()

    builds: dict[int, list[int]] = {}
    for sid, build, count in connection.execute(
        f"""
        select s.sid, s.build, count(*)
        from {students_table} s
        join {runs_table} r on r.runid = s.runid
        {join_sql}
        where {where_sql}
        group by s.sid, s.build
        """,
        list(params),
    ).fetchall():
        buckets = builds.setdefault(int(sid), [0, 0, 0, 0, 0])
        buckets[BUILD_BUCKETS.get(str(build), 0)] += int(count)

    denominator = connection.execute(
        f"""
        select count(distinct r.crunid)
        from {runs_table} r
        {join_sql}
        where {where_sql}
        """,
        list(params),
    ).fetchone()[0]

    stats = {
        int(row[0]): {
            "appearances": int(row[1]),
            "borrow_appearances": int(row[2]),
            "own_appearances": int(row[3]),
            "users": int(row[4]),
            "own_users": int(row[5]),
            "borrow_users": int(row[6]),
        }
        for row in aggregates
    }
    return stats, builds, int(denominator)


def build_record(
    bracket: str,
    stats: Mapping[str, int] | None,
    buckets: Sequence[int] | None,
    denominator: int,
    nominal: int,
) -> dict[str, Any]:
    if not stats or not denominator:
        return {
            "b": bracket,
            "u": 0.0,
            "o": 0.0,
            "p": 0.0,
            "n": 0,
            "nu": 0,
            "no": 0,
            "ns": 0,
            "d": 0,
            "dn": 0,
            "s": [0.0, 0.0, 0.0, 0.0, 0.0],
        }
    appearances = stats["appearances"]
    distribution = list(buckets or [0, 0, 0, 0, 0])
    return {
        "b": bracket,
        "u": round2((stats["own_appearances"] + stats["borrow_appearances"]) * 100 / denominator),
        "o": round2(stats["own_appearances"] * 100 / denominator),
        "p": round2(stats["own_users"] * 100 / stats["users"]) if stats["users"] else 0.0,
        "n": stats["own_users"] + stats["borrow_users"],
        "nu": stats["users"],
        "no": stats["own_users"],
        "ns": stats["borrow_users"],
        "d": denominator,
        "dn": nominal,
        "s": [round2(value * 100 / appearances) if appearances else 0.0 for value in distribution],
    }


def collect_refs(
    connection: duckdb.DuckDBPyConnection,
    students_table: str,
    runs_table: str,
    rank_sql: str,
) -> dict[int, dict[str, Any]]:
    """每个学生在这一场的「只借不用」与「不带该学生」最高排名。

    - a（只借不用）：至少借过一次、且任何一场都没自出过该学生的玩家里排名最高的那位。
    - w（不带该学生）：所有队伍里都没出现该学生的玩家里排名最高的那位。
    - t：那位玩家按 runid 升序的前 3 支队伍（不按分段过滤），成员按 slot 排序。

    排名口径与分段统计不同：这里不设分段上限，总力战取 complete_runs.rank，
    大决战取该护甲在未过滤榜单里的名次。
    """
    rows = connection.execute(
        f"""
        with teams as (
            select r.crunid, s.runid, s.sid, coalesce(s.assist, false) as assist
            from {students_table} s
            join {runs_table} r on r.runid = s.runid
        ),
        ranks as ({rank_sql}),
        pool as (
            select t.crunid, k.rk
            from (select distinct crunid from teams) t
            join ranks k on k.crunid = t.crunid
        ),
        player_sid as (
            select crunid,
                   sid,
                   bool_or(assist) as borrowed,
                   bool_or(not assist) as owned
            from teams
            group by crunid, sid
        ),
        best_a as (
            select ps.sid,
                   first(p.rk order by p.rk, ps.crunid) as rk,
                   first(ps.crunid order by p.rk, ps.crunid) as crunid
            from player_sid ps
            join pool p on p.crunid = ps.crunid
            where ps.borrowed and not ps.owned
            group by ps.sid
        ),
        best_w as (
            select s.sid,
                   first(p.rk order by p.rk, p.crunid) as rk,
                   first(p.crunid order by p.rk, p.crunid) as crunid
            from (select distinct sid from teams) s
            cross join pool p
            where not exists (
                select 1 from player_sid ps where ps.crunid = p.crunid and ps.sid = s.sid
            )
            group by s.sid
        ),
        chosen as (
            select 'a' as kind, sid, rk, crunid from best_a
            union all
            select 'w' as kind, sid, rk, crunid from best_w
        ),
        player_runs as (
            select crunid,
                   runid,
                   row_number() over (partition by crunid order by runid) as rn
            from (select distinct crunid, runid from teams)
        ),
        lineups as (
            select c.kind, c.sid, c.rk, pr.runid, s.sid as member, s.slot
            from chosen c
            join player_runs pr on pr.crunid = c.crunid and pr.rn <= 3
            join {students_table} s on s.runid = pr.runid
        )
        select kind, sid, rk, runid, list(member order by slot) as team
        from lineups
        group by kind, sid, rk, runid
        order by kind, sid, runid
        """
    ).fetchall()

    refs: dict[int, dict[str, Any]] = {}
    for kind, sid, rank, _runid, team in rows:
        ref = refs.setdefault(int(sid), {}).setdefault(str(kind), {"r": int(rank), "t": []})
        ref["t"].append([int(member) for member in team])
    return refs


def process_season(
    entry: Mapping[str, Any],
    workdir: Path,
    lookup: Mapping[str, Mapping[str, Any]],
    use_cache: bool,
) -> tuple[list[dict[str, Any]], dict[str, dict[str, list[dict[str, Any]]]], dict[str, dict[int, dict[str, Any]]]]:
    """返回 (场次元数据列表, 场次键 -> 学生 ID -> 分段记录列表, 场次键 -> 学生 ID -> 最高排名参考)。"""
    db_name = str(entry["db"])
    db_file = workdir / "season.db"
    db_file.write_bytes(decode_database(fetch_cached(CDN + db_name, db_name.replace("/", "_"), use_cache)))

    connection = duckdb.connect()
    try:
        connection.execute(f"attach '{sql_path(db_file)}' as db (read_only)")
        is_grand = entry.get("type") == "Grand Assault"
        date = str(entry["date"])
        meta = lookup.get(f"{'GA' if is_grand else 'TA'}:{date}") or {}
        title = meta.get("name") or str(entry.get("label") or "").split(": ")[-1]
        terrain = meta.get("terrain") or TERRAIN_CN.get(str(entry.get("terrain") or ""), str(entry.get("terrain") or ""))

        battles: list[dict[str, Any]] = []
        records: dict[str, dict[str, list[dict[str, Any]]]] = {}
        refs: dict[str, dict[int, dict[str, Any]]] = {}

        if is_grand:
            parquet_name = str(entry.get("unfiltered_runs") or "")
            if not parquet_name:
                raise PipelineError(f"{db_name} 缺少未过滤榜单")
            parquet_file = workdir / "runs.parquet"
            parquet_file.write_bytes(
                decode_parquet(fetch_cached(CDN + parquet_name, parquet_name.replace("/", "_"), use_cache))
            )
            connection.execute(f"create view unfiltered as select * from read_parquet('{sql_path(parquet_file)}')")
            armors = [str(armor) for armor in entry.get("armors") or []]
            difficulties = [str(item) for item in entry.get("difficulty") or []]
            tables = {
                row[0]
                for row in connection.execute(
                    "select table_name from duckdb_tables() where database_name = 'db'"
                ).fetchall()
            }
            for index, armor in enumerate(armors):
                if f"runs_{armor}" not in tables or f"students_{armor}" not in tables:
                    print(f"    警告：{db_name} 缺少 {armor} 护甲的队伍表，跳过", flush=True)
                    continue
                key = f"{db_name}|{armor}"
                ranked = (
                    f"(select crunid, arank from (select crunid, row_number() over "
                    f"(order by {armor}_point desc, rank asc) as arank from unfiltered "
                    f"where {armor}_point is not null) ranked where arank <= 1000)"
                )
                plan = [
                    ("1-20000名", "join db.complete_runs c on c.crunid = r.crunid", "c.rank <= ?", [20000], 20000),
                    ("1-1000名", f"join {ranked} ar on ar.crunid = r.crunid", "ar.arank <= ?", [1000], 1000),
                    ("1-100名", f"join {ranked} ar on ar.crunid = r.crunid", "ar.arank <= ?", [100], 100),
                ]
                students_table = f"db.students_{armor}"
                runs_table = f"db.runs_{armor}"
                battles.append(
                    {
                        "k": key,
                        "db": db_name,
                        "type": "GA",
                        "season": str(entry.get("season") or ""),
                        "date": int(date),
                        "title": title,
                        "armor": armor,
                        "terrain": terrain,
                        "difficulty": difficulties[index] if index < len(difficulties) else "",
                        "brackets": [item[0] for item in plan],
                    }
                )
                records[key] = collect(connection, students_table, runs_table, plan)
                refs[key] = collect_refs(
                    connection,
                    students_table,
                    runs_table,
                    f"select crunid, row_number() over (order by {armor}_point desc, rank asc) as rk "
                    f"from unfiltered where {armor}_point is not null",
                )
        else:
            key = f"{db_name}|"
            plan = [
                ("1-20000名", "join db.complete_runs c on c.crunid = r.crunid", "c.rank <= ?", [20000], 20000),
                ("1-1000名", "join db.complete_runs c on c.crunid = r.crunid", "c.rank <= ?", [1000], 1000),
                ("1-100名", "join db.complete_runs c on c.crunid = r.crunid", "c.rank <= ?", [100], 100),
            ]
            lunatic = connection.execute(
                "select start_rank, end_rank from db.difficulty_stats where difficulty_level = 'Lunatic'"
            ).fetchone()
            if lunatic and isinstance(lunatic[0], int) and isinstance(lunatic[1], int):
                plan.append(
                    (
                        "Lunatic难度",
                        "join db.complete_runs c on c.crunid = r.crunid",
                        "c.rank between ? and ?",
                        [lunatic[0], lunatic[1]],
                        lunatic[1] - lunatic[0] + 1,
                    )
                )
            battles.append(
                {
                    "k": key,
                    "db": db_name,
                    "type": "TA",
                    "season": str(entry.get("season") or ""),
                    "date": int(date),
                    "title": title,
                    "armor": "",
                    "terrain": terrain,
                    "difficulty": str(entry.get("max_difficulty") or ""),
                    "brackets": [item[0] for item in plan],
                }
            )
            records[key] = collect(connection, "db.students", "db.runs", plan)
            refs[key] = collect_refs(
                connection,
                "db.students",
                "db.runs",
                "select crunid, rank as rk from db.complete_runs",
            )
        return battles, records, refs
    finally:
        connection.close()


def collect(
    connection: duckdb.DuckDBPyConnection,
    students_table: str,
    runs_table: str,
    plan: Sequence[tuple[str, str, str, list[Any], int]],
) -> dict[str, list[dict[str, Any]]]:
    per_bracket: list[tuple[str, dict[int, dict[str, int]], dict[int, list[int]], int, int]] = []
    students: set[int] = set()
    for bracket, join_sql, where_sql, params, nominal in plan:
        stats, builds, denominator = bracket_rows(connection, students_table, runs_table, join_sql, where_sql, params)
        if denominator <= 0:
            print(f"    警告：{runs_table} 的 {bracket} 分母为 0", flush=True)
        per_bracket.append((bracket, stats, builds, denominator, nominal))
        students.update(stats)

    result: dict[int, list[dict[str, Any]]] = {}
    for sid in students:
        result[sid] = [
            build_record(bracket, stats.get(sid), builds.get(sid), denominator, nominal)
            for bracket, stats, builds, denominator, nominal in per_bracket
        ]
    return {str(sid): brackets for sid, brackets in result.items()}


# --------------------------------------------------------------------------- #
# 产物
# --------------------------------------------------------------------------- #


def build_avatars(roster: Sequence[Mapping[str, Any]], use_cache: bool) -> dict[str, Any]:
    from PIL import Image

    columns = AVATAR_COLUMNS
    rows = (len(roster) + columns - 1) // columns
    sheet = Image.new("RGBA", (columns * AVATAR_SIZE, rows * AVATAR_SIZE), (0, 0, 0, 0))
    index: dict[str, int] = {}
    for position, student in enumerate(roster):
        try:
            raw = fetch_cached(ICON_URL.format(id=student["id"]), f"icon-{student['id']}.webp", use_cache)
            icon = Image.open(io.BytesIO(raw)).convert("RGBA").resize(
                (AVATAR_SIZE, AVATAR_SIZE), Image.LANCZOS
            )
        except (PipelineError, OSError):
            continue
        sheet.paste(icon, ((position % columns) * AVATAR_SIZE, (position // columns) * AVATAR_SIZE))
        index[str(student["id"])] = position

    target = DATA / "usage-avatars.webp"
    target.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(target, "WEBP", quality=82, method=6)
    return {"src": "../data/usage-avatars.webp", "cols": columns, "size": AVATAR_SIZE, "idx": index}


# --------------------------------------------------------------------------- #
# 整理与落盘
# --------------------------------------------------------------------------- #

TOP_BRACKET = BRACKETS[0]


def load_seasons(use_cache: bool, limit: int = 0) -> list[dict[str, Any]]:
    """读 manifest 里的日服赛季列表，按日期升序；limit 只保留最后 N 期（调试用）。"""
    manifest = fetch_json(MANIFEST_URL, "manifest.json", use_cache)
    seasons = [
        entry
        for entry in manifest["databases"]["JP"]
        if isinstance(entry, Mapping) and entry.get("db")
    ]
    seasons.sort(key=lambda entry: str(entry["date"]))
    return seasons[-limit:] if limit else seasons


def collect_seasons(
    seasons: Sequence[Mapping[str, Any]],
    workdir: Path,
    lookup: Mapping[str, Mapping[str, Any]],
    use_cache: bool,
) -> tuple[
    list[dict[str, Any]],
    dict[str, dict[str, list[dict[str, Any]]]],
    dict[str, dict[str, dict[str, Any]]],
]:
    """逐期统计。

    返回 (场次元数据, 学生 -> 场次 -> 分段记录, 学生 -> 场次 -> 最高排名参考)。
    """
    battles: list[dict[str, Any]] = []
    records: dict[str, dict[str, list[dict[str, Any]]]] = {}
    refs: dict[str, dict[str, dict[str, Any]]] = {}
    for entry in seasons:
        season_battles, season_records, season_refs = process_season(entry, workdir, lookup, use_cache)
        battles.extend(season_battles)
        for key, per_student in season_records.items():
            for sid, brackets in per_student.items():
                records.setdefault(sid, {})[key] = brackets
                ref = season_refs.get(key, {}).get(int(sid))
                if ref:
                    refs.setdefault(sid, {})[key] = ref
        print(f"  {entry['db']} · {len(season_battles)} 个场次 · {len(season_records)} 组记录", flush=True)
    battles.sort(key=lambda battle: (battle["date"], battle["k"]))
    return battles, records, refs


def entries_by_student(
    records: Mapping[str, Mapping[str, Any]],
    battle_by_key: Mapping[str, Mapping[str, Any]],
) -> dict[str, list[dict[str, Any]]]:
    """把「学生 -> 场次 -> 记录」摊平成条目列表，按场次日期倒序（最新在前）。"""
    result: dict[str, list[dict[str, Any]]] = {}
    for sid, per_battle in records.items():
        entries = [{"k": key, "br": per_battle[key]} for key in per_battle]
        entries.sort(key=lambda item: (-battle_by_key[item["k"]]["date"], item["k"]))
        result[sid] = entries
    return result


def ensure_roster(roster: list[dict[str, Any]], records: Mapping[str, Any]) -> list[dict[str, Any]]:
    """统计里出现但 SchaleDB 未收录的学生补成占位条目，并按实装顺序排序。"""
    known = {student["id"] for student in roster}
    for sid in records:
        if int(sid) not in known:
            roster.append(
                {
                    "id": int(sid),
                    "name": f"学生 #{sid}",
                    "en": "",
                    "order": 10**6,
                    "type": "",
                    "role": "",
                }
            )
    roster.sort(key=lambda student: (student["order"], student["id"]))
    return roster


def build_index_students(
    roster: Sequence[Mapping[str, Any]],
    entries: Mapping[str, Sequence[Mapping[str, Any]]],
) -> list[dict[str, Any]]:
    """首屏学生一览：只统计一档 > 20% 的场次，avg 为这些场次的平均使用率。"""
    students = []
    for student in roster:
        rows = entries.get(str(student["id"]), [])
        rates = [
            band["u"]
            for entry in rows
            for band in entry["br"]
            if band["b"] == TOP_BRACKET and band["u"] > THRESHOLD
        ]
        students.append(
            {
                "id": student["id"],
                "name": student["name"],
                "en": student["en"],
                "avg": round(sum(rates) / len(rates), 4) if rates else 0,
                "n": len(rates),
                "total": len(rows),
            }
        )
    return students


def build_compact(entries: Mapping[str, Sequence[Mapping[str, Any]]]) -> dict[str, list[dict[str, Any]]]:
    """Excel 生成器的默认口径：只留使用率 > 阈值的分段，并裁掉查询页用不到的字段。"""
    compact: dict[str, list[dict[str, Any]]] = {}
    for sid, rows in entries.items():
        kept = []
        for entry in rows:
            bands = [band for band in entry["br"] if band["u"] > THRESHOLD]
            if not bands:
                continue
            kept.append(
                {
                    "k": entry["k"],
                    "br": [
                        {key: band[key] for key in ("b", "u", "o", "p", "d", "s")}
                        for band in bands
                    ],
                }
            )
        if kept:
            compact[sid] = kept
    return compact


def group_by_year(
    entries: Mapping[str, Sequence[Mapping[str, Any]]],
    battle_by_key: Mapping[str, Mapping[str, Any]],
) -> dict[str, dict[str, list[dict[str, Any]]]]:
    """Excel 特殊规则要核实低使用率场次时，按年份懒加载完整明细。"""
    years: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for sid, rows in entries.items():
        for entry in rows:
            year = str(battle_by_key[entry["k"]]["date"])[:4]
            years.setdefault(year, {}).setdefault(sid, []).append(entry)
    return years


def write_index(
    *,
    generated: str,
    battles: Sequence[Mapping[str, Any]],
    students: Sequence[Mapping[str, Any]],
    latest_date: int,
) -> dict[str, Any]:
    """写查询页首屏用的索引，并返回写进 catalog 的 snapshot 摘要。"""
    snapshot = {
        "generatedAt": generated,
        "latestDate": latest_date,
        "raidCount": len({battle["db"] for battle in battles}),
        "blockCount": len(battles),
    }
    write_json(
        DATA / "usage-index.json",
        {
            "generated": generated,
            "source": "Plana Stats",
            "server": "JP",
            "latestDate": latest_date,
            "raidCount": snapshot["raidCount"],
            "blockCount": snapshot["blockCount"],
            "brackets": BRACKETS,
            "students": list(students),
            "battles": {battle["k"]: battle for battle in battles},
        },
    )
    return snapshot


def write_student_shards(
    entries: Mapping[str, Sequence[Mapping[str, Any]]],
    refs: Mapping[str, Mapping[str, Mapping[str, Any]]],
) -> None:
    """按学生分片，避免首屏加载几 MB 的单文件。"""
    usage_dir = DATA / "usage"
    if usage_dir.exists():
        shutil.rmtree(usage_dir)
    usage_dir.mkdir(parents=True, exist_ok=True)
    for sid, rows in entries.items():
        student_refs = refs.get(sid, {})
        payload = []
        for entry in rows:
            item = {"k": entry["k"], "br": entry["br"]}
            ref = student_refs.get(entry["k"])
            if ref:
                item["e"] = ref
            payload.append(item)
        write_json(usage_dir / f"{sid}.json", {"id": int(sid), "entries": payload})


def write_full_by_year(years: Mapping[str, Mapping[str, Any]]) -> None:
    full_dir = DATA / "usage-full"
    if full_dir.exists():
        shutil.rmtree(full_dir)
    full_dir.mkdir(parents=True, exist_ok=True)
    for year, students in years.items():
        write_json(full_dir / f"{year}.json", {"year": int(year), "students": students})


def write_catalog(
    *,
    generated: str,
    snapshot: Mapping[str, Any],
    roster: Sequence[Mapping[str, Any]],
    released: Mapping[int, str],
    recruit: Mapping[int, str],
    battles: Sequence[Mapping[str, Any]],
) -> None:
    write_json(
        DATA / "usage-catalog.json",
        {
            "generated": generated,
            "snapshot": dict(snapshot),
            "students": [
                {
                    "id": student["id"],
                    "name": student["name"],
                    "en": student["en"],
                    "order": student["order"],
                    "released": released.get(student["id"], ""),
                    "type": student["type"],
                    "role": student["role"],
                    "recruit": recruit.get(student["id"], ""),
                }
                for student in roster
            ],
            "battles": list(battles),
        },
    )


def sync(use_cache: bool, limit: int = 0, skip_avatars: bool = False) -> dict[str, int]:
    """跑完整条出场率流水线并返回 counts；异常直接抛出，由调用方写失败状态。"""
    seasons = load_seasons(use_cache, limit)
    roster = load_roster(use_cache)
    recruit = load_recruit(use_cache)
    lookup, _ = load_raid_lookup(use_cache)
    released = release_dates()

    with tempfile.TemporaryDirectory(prefix="usage-") as temporary:
        battles, records, refs = collect_seasons(seasons, Path(temporary), lookup, use_cache)

    battle_by_key = {battle["k"]: battle for battle in battles}
    entries = entries_by_student(records, battle_by_key)
    roster = ensure_roster(roster, records)
    students = build_index_students(roster, entries)
    compact = build_compact(entries)
    years = group_by_year(entries, battle_by_key)

    generated = now_iso()
    latest_date = max((battle["date"] for battle in battles), default=0)
    snapshot = write_index(
        generated=generated,
        battles=battles,
        students=students,
        latest_date=latest_date,
    )
    write_student_shards(entries, refs)
    write_json(DATA / "usage-compact.json", {"generated": generated, "students": compact})
    write_full_by_year(years)
    write_catalog(
        generated=generated,
        snapshot=snapshot,
        roster=roster,
        released=released,
        recruit=recruit,
        battles=battles,
    )
    if not skip_avatars:
        write_json(DATA / "usage-avatars.json", build_avatars(roster, use_cache))

    return {
        "seasons": len(seasons),
        "battles": len(battles),
        "students": len(roster),
        "records": sum(len(rows) for rows in entries.values()),
        "compact_records": sum(len(rows) for rows in compact.values()),
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="同步日服出场率数据")
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 期（调试用）")
    parser.add_argument("--no-cache", action="store_true", help="忽略本地下载缓存")
    parser.add_argument("--skip-avatars", action="store_true", help="不重新生成头像雪碧图")
    arguments = parser.parse_args(argv)

    attempted = now_iso()
    status_path = DATA / "usage-status.json"
    previous = read_status(status_path)
    try:
        counts = sync(
            use_cache=not arguments.no_cache,
            limit=arguments.limit,
            skip_avatars=arguments.skip_avatars,
        )
        write_status(
            status_path,
            make_status(attempted=attempted, ok=True, error=None, last_success=attempted, counts=counts),
        )
        print(f"完成：{counts}")
        return 0
    except Exception as error:  # noqa: BLE001 - 失败要写进状态文件
        write_status(
            status_path,
            make_status(
                attempted=attempted,
                ok=False,
                error=str(error),
                last_success=status_last_success(previous),
                counts=status_counts(previous),
            ),
        )
        print(f"失败：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
