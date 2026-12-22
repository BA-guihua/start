"""usage.py 核心流水线单元测试：解压校验、赛季物化统计与分片同步。"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import duckdb
import pytest

import usage


def test_decode_database_and_parquet_support_raw_and_gzip():
    fake_db = b"\x00" * 8 + b"DUCK" + b"body"
    assert usage.decode_database(fake_db) == fake_db
    assert usage.decode_database(gzip.compress(fake_db)) == fake_db
    with pytest.raises(usage.PipelineError, match="DuckDB"):
        usage.decode_database(b"not-a-db-at-all")

    fake_pq = b"PAR1" + b"body"
    assert usage.decode_parquet(fake_pq) == fake_pq
    assert usage.decode_parquet(gzip.compress(fake_pq)) == fake_pq
    with pytest.raises(usage.PipelineError, match="parquet"):
        usage.decode_parquet(b"not-parquet")


def test_load_raid_lookup_picks_jp_block_and_maps_jst_dates(monkeypatch):
    payload = {
        "Raid": [
            {"Id": 1, "Name": "比纳", "Terrain": ["Outdoor", "Street"]},
            {"Id": 2, "Name": "球", "Terrain": ["Indoor"]},
        ],
        "RaidSeasons": [
            {"Seasons": [{"RaidId": 2, "Start": 1700000000}]},
            {
                "Seasons": [{"RaidId": 1, "Start": 1610000000}],
                "EliminateSeasons": [{"RaidId": 2, "Start": 1690000000}],
            },
        ],
    }
    monkeypatch.setattr(usage, "fetch_json", lambda url, name, use_cache: payload)
    by_date, names = usage.load_raid_lookup(use_cache=False)
    assert names == {1: "比纳", 2: "球"}
    # 1610000000 UTC = 2021-01-07 06:13:20Z -> JST 20210107
    assert by_date["TA:20210107"] == {"raidId": 1, "name": "比纳", "terrain": "野外/街区"}
    # 1690000000 UTC = 2023-07-22 04:26:40Z -> JST 20230722
    assert by_date["GA:20230722"] == {"raidId": 2, "name": "球", "terrain": "室内"}


def test_release_dates_picks_earliest_banner(monkeypatch, tmp_path):
    monkeypatch.setattr(usage, "DATA", tmp_path)
    assert usage.release_dates() == {}

    (tmp_path / "calendar.json").write_text(
        json.dumps(
            {
                "entries": [
                    {"kind": "event", "start": "2021-01-01", "students": [{"id": 10000}]},
                    {"kind": "banner", "start": "2022-05-01", "students": [{"id": 10000}]},
                    {"kind": "banner", "start": "2021-03-18", "students": [{"id": 10000}, {"id": 10001}]},
                ]
            }
        ),
        encoding="utf-8",
    )
    assert usage.release_dates() == {10000: "2021-03-18", 10001: "2021-03-18"}


def _build_ga_fixtures(tmp_path: Path) -> tuple[bytes, bytes]:
    db_path = tmp_path / "src_ga.db"
    pq_path = tmp_path / "src_ga.parquet"

    conn = duckdb.connect(str(db_path))
    try:
        conn.execute("create table complete_runs (crunid integer, rank integer)")
        conn.execute("create table runs_Light (runid integer, crunid integer)")
        conn.execute(
            "create table students_Light (sid integer, runid integer, slot integer, assist boolean, build varchar)"
        )
        conn.executemany("insert into complete_runs values (?, ?)", [(1, 1), (2, 2)])
        conn.executemany("insert into runs_Light values (?, ?)", [(11, 1), (21, 2)])
        conn.executemany(
            "insert into students_Light values (?, ?, ?, ?, ?)",
            [
                (100, 11, 1, False, "UE50"),
                (200, 11, 2, True, "UE40"),
                (100, 21, 1, False, "five"),
            ],
        )
    finally:
        conn.close()

    pq_conn = duckdb.connect()
    try:
        pq_conn.execute(
            f"copy (select 1 as crunid, 1 as rank, 30000000 as Light_point "
            f"union all select 2 as crunid, 2 as rank, 29000000 as Light_point) "
            f"to '{usage.sql_path(pq_path)}' (format parquet)"
        )
    finally:
        pq_conn.close()

    return db_path.read_bytes(), pq_path.read_bytes()


def test_process_season_grand_assault_materializes_ranks(monkeypatch, tmp_path):
    db_bytes, pq_bytes = _build_ga_fixtures(tmp_path)

    def fake_fetch(url: str, name: str, use_cache: bool) -> bytes:
        if url.endswith("season.db"):
            return db_bytes
        if url.endswith("runs.parquet"):
            return pq_bytes
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(usage, "fetch_cached", fake_fetch)
    workdir = tmp_path / "work"
    workdir.mkdir()
    entry = {
        "db": "season.db",
        "type": "Grand Assault",
        "season": "S20",
        "date": "20260101",
        "label": "GA: Binah",
        "terrain": "Outdoor",
        "unfiltered_runs": "runs.parquet",
        "armors": ["Light", "MissingArmor"],
        "difficulty": ["Torment", "Insane"],
    }
    battles, records, refs = usage.process_season(
        entry,
        workdir,
        lookup={"GA:20260101": {"name": "比纳", "terrain": "野外"}},
        use_cache=False,
    )

    assert len(battles) == 1
    battle = battles[0]
    assert battle["k"] == "season.db|Light"
    assert battle["title"] == "比纳"
    assert battle["brackets"] == ["1-20000名", "1-1000名", "1-100名"]

    s100 = {row["b"]: row for row in records["season.db|Light"]["100"]}
    assert s100["1-20000名"]["u"] == 100.0
    assert s100["1-1000名"]["u"] == 100.0
    assert s100["1-100名"]["u"] == 100.0
    assert s100["1-100名"]["d"] == 2
    # 学生 200：c1 只借不用，c2 没带
    assert refs["season.db|Light"][200]["a"]["r"] == 1
    assert refs["season.db|Light"][200]["w"]["r"] == 2


def test_sync_json_directory_replaces_and_removes_stale_files(tmp_path):
    target = tmp_path / "shards"
    target.mkdir()
    (target / "old.json").write_text('{"stale":true}\n', encoding="utf-8")
    (target / "keep.json").write_text('{"v":1}\n', encoding="utf-8")

    usage._sync_json_directory(target, {"keep.json": {"v": 2}, "new.json": {"v": 3}})

    assert sorted(p.name for p in target.glob("*.json")) == ["keep.json", "new.json"]
    assert json.loads((target / "keep.json").read_text(encoding="utf-8")) == {"v": 2}
    assert json.loads((target / "new.json").read_text(encoding="utf-8")) == {"v": 3}
