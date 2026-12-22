"""collect_refs 的口径测试：只借不用（a）与不带该学生（w）的最高排名。"""

import duckdb
import pytest

import usage

RANK_SQL = "select crunid, rank as rk from complete_runs"


@pytest.fixture()
def connection():
    conn = duckdb.connect()
    conn.execute("create table students (sid integer, runid integer, slot integer, assist boolean)")
    conn.execute("create table runs (runid integer, crunid integer)")
    conn.execute("create table complete_runs (crunid integer, rank integer)")
    conn.executemany(
        "insert into students values (?, ?, ?, ?)",
        [
            # c1（第 1 名）：只借 100
            (100, 11, 1, True),
            (200, 11, 2, False),
            (300, 11, 3, False),
            # c2（第 2 名）：自出 100
            (100, 21, 1, False),
            (200, 21, 2, False),
            # c3（第 3 名）：借过也自出过 100，不算「只借不用」
            (100, 31, 1, True),
            (100, 32, 1, False),
            (200, 32, 2, False),
            # c4（第 4 名）：完全没有 100，共 4 支队伍
            (200, 41, 1, False),
            (300, 41, 2, False),
            (300, 42, 1, False),
            (200, 42, 2, False),
            (200, 43, 1, False),
            (300, 43, 2, False),
            (300, 44, 1, False),
            # c5（第 5 名）：assist 缺失按自出算
            (100, 51, 1, None),
        ],
    )
    conn.executemany(
        "insert into runs values (?, ?)",
        [(11, 1), (21, 2), (31, 3), (32, 3), (41, 4), (42, 4), (43, 4), (44, 4), (51, 5)],
    )
    conn.executemany(
        "insert into complete_runs values (?, ?)",
        [(1, 1), (2, 2), (3, 3), (4, 4), (5, 5)],
    )
    try:
        yield conn
    finally:
        conn.close()


def test_只借不用要求全程没有自出(connection):
    refs = usage.collect_refs(connection, "students", "runs", RANK_SQL)

    assert refs[100]["a"] == {"r": 1, "t": [[100, 200, 300]]}
    # c3 借过但也自出过，c5 的 assist 缺失按自出算，都不该出现在 a 里
    assert refs[100]["a"]["r"] == 1


def test_不带该学生取没有任何队伍含该学生的最高名次(connection):
    refs = usage.collect_refs(connection, "students", "runs", RANK_SQL)

    # 100：只有 c4 完全没带，且只取前 3 支队伍（按 runid 升序）
    assert refs[100]["w"]["r"] == 4
    assert refs[100]["w"]["t"] == [[200, 300], [300, 200], [200, 300]]
    # 300：c2 没带，排名第 2
    assert refs[300]["w"] == {"r": 2, "t": [[100, 200]]}


def test_所有玩家都带过该学生时没有_w(connection):
    # 让 c5 也带上 200：此时每个玩家都有 200
    connection.execute("insert into students values (200, 51, 2, false)")
    refs = usage.collect_refs(connection, "students", "runs", RANK_SQL)

    # 没人只借不用，也没有「不带 200」的玩家：整个学生都不出现在结果里
    assert 200 not in refs


def test_只借不用缺席时仍然给出_w(connection):
    refs = usage.collect_refs(connection, "students", "runs", RANK_SQL)

    # 200 没人借过，所以没有 a；只有 c5 没带 200
    assert "a" not in refs[200]
    assert refs[200]["w"] == {"r": 5, "t": [[100]]}


def test_没有队伍记录的玩家不参与排名(connection):
    connection.execute("insert into complete_runs values (9, 0)")
    refs = usage.collect_refs(connection, "students", "runs", RANK_SQL)

    assert refs[100]["w"]["r"] == 4
