"""日服日历流水线的纯函数与端到端契约。"""

import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import calendar_jp as cal


# --------------------------------------------------------------------------- #
# 解析
# --------------------------------------------------------------------------- #


def test_parse_tsv_skips_comments_and_blank_lines():
    header, rows = cal.parse_tsv("# 注释\n\nTrack\tTitle\npickup\tA\n")
    assert header == ["Track", "Title"]
    assert rows == [["pickup", "A"]]


def test_parse_tsv_requires_header():
    with pytest.raises(cal.PipelineError):
        cal.parse_tsv("# 只有注释\n")


def test_parse_schedule_enforces_min_rows():
    text = "Track\tTitle\tStart\tEnd\tPrediction\tDetails\npickup\tA\tx\ty\tno\t\n"
    assert len(cal.parse_schedule(text, min_rows=1)) == 1
    with pytest.raises(cal.PipelineError):
        cal.parse_schedule(text, min_rows=5)


def test_parse_tsv_missing_column_fails():
    with pytest.raises(cal.PipelineError) as error:
        cal.parse_catalog("Id\tBoss\nR1\tBinah\n", min_rows=1)
    assert "缺少列" in str(error.value)


def test_parse_details_handles_spaces_and_junk():
    assert cal.parse_details("students=A(100); armor=LightArmor ; junk") == {
        "students": "A(100)",
        "armor": "LightArmor",
    }


def test_parse_students_keeps_name_with_parentheses():
    assert cal.parse_students("Koharu(Swimsuit)(100),Haruna(200),Haruna(200)") == [
        ("Koharu(Swimsuit)", 100),
        ("Haruna", 200),
    ]


def test_parse_armor_pairs_optional_difficulty():
    assert cal.parse_armor_pairs("LightArmor:Insane,HeavyArmor") == [
        {"type": "LightArmor", "difficulty": "Insane"},
        {"type": "HeavyArmor"},
    ]


def test_parse_int_and_kind_of():
    assert cal.parse_int(" 42 ") == 42
    assert cal.parse_int(None) is None
    assert cal.kind_of("eraid") == "grand"
    assert cal.kind_of("patch") is None


# --------------------------------------------------------------------------- #
# 时间换算
# --------------------------------------------------------------------------- #


def test_parse_utc_requires_timezone():
    assert cal.parse_utc("2024-01-01T15:30:00Z").hour == 15
    with pytest.raises(cal.PipelineError):
        cal.parse_utc("2024-01-01T15:30:00")


def test_jst_conversion_crosses_midnight():
    moment = cal.parse_utc("2024-01-01T15:30:00Z")
    assert cal.jst_date(moment) == "2024-01-02"
    assert cal.jst_minute(moment) == "2024-01-02 00:30"


def test_clean_raid_title_drops_terrain_suffix():
    assert cal.clean_raid_title("Chesed_Outdoor") == "Chesed"
    assert cal.clean_raid_title(" Binah ") == "Binah"


# --------------------------------------------------------------------------- #
# 条目构建
# --------------------------------------------------------------------------- #


def lookups(**overrides) -> cal.Lookups:
    base = cal.Lookups(
        students={100: "小春"},
        event_names={1: "活动一"},
    )
    for key, value in overrides.items():
        setattr(base, key, value)
    return base


def row(track: str, title: str, start: str, end: str, details: str = "", prediction: str = "no") -> dict:
    return {
        "Track": track,
        "Title": title,
        "Start": start,
        "End": end,
        "Prediction": prediction,
        "Details": details,
    }


def test_banner_uses_localized_student_names():
    entry = cal.build_entry(
        row("pickup", "Haruna", "2024-01-01T03:00:00Z", "2024-01-08T03:00:00Z", "students=Haruna(100)"),
        lookups(),
        cal.Counter(),
    )
    assert entry["kind"] == "banner"
    assert entry["students"] == [{"id": 100, "name": "小春"}]
    assert entry["title"] == "小春"
    assert entry["start"] == "2024-01-01"
    assert entry["from"] == "2024-01-01 12:00"


def test_banner_without_localized_name_falls_back_to_feed_name():
    stats = cal.Counter()
    entry = cal.build_entry(
        row("pickup", "Aris", "2024-01-01T03:00:00Z", "2024-01-08T03:00:00Z", "students=Aris(999)"),
        lookups(),
        stats,
    )
    assert entry["students"] == [{"id": 999, "name": "Aris"}]
    assert stats["unmatched_students"] == 1


def test_event_matches_localization_and_source():
    entry = cal.build_entry(
        row("event", "Whatever", "2024-01-01T03:00:00Z", "2024-01-15T03:00:00Z", "eventId=1"),
        lookups(),
        cal.Counter(),
    )
    assert entry["title"] == "活动一"
    assert entry["source"] == cal.EVENT_PAGE.format(id=1)


def test_rerun_event_falls_back_to_base_event_id():
    entry = cal.build_entry(
        row("event", "Whatever", "2024-01-01T03:00:00Z", "2024-01-15T03:00:00Z", "eventId=10001;rerun=1"),
        lookups(),
        cal.Counter(),
    )
    assert entry["title"] == "活动一"


def test_grand_assault_keeps_every_armor():
    entry = cal.build_entry(
        row("eraid", "Binah", "2024-01-01T03:00:00Z", "2024-01-08T03:00:00Z", "bosses=LightArmor:Insane,HeavyArmor:Torment"),
        lookups(),
        cal.Counter(),
    )
    assert entry["kind"] == "grand"
    assert entry["armors"] == [
        {"type": "LightArmor", "difficulty": "Insane"},
        {"type": "HeavyArmor", "difficulty": "Torment"},
    ]


def test_unknown_track_is_ignored():
    assert cal.build_entry(
        row("patch", "维护", "2024-01-01T03:00:00Z", "2024-01-01T06:00:00Z"),
        lookups(),
        cal.Counter(),
    ) is None


def test_end_before_start_fails():
    with pytest.raises(cal.PipelineError):
        cal.build_entry(
            row("pickup", "A", "2024-01-08T03:00:00Z", "2024-01-01T03:00:00Z", "students=A(100)"),
            lookups(),
            cal.Counter(),
        )


def test_build_entries_deduplicates_and_sorts():
    rows = [
        row("event", "B", "2024-02-01T03:00:00Z", "2024-02-02T03:00:00Z", "eventId=1"),
        row("event", "B", "2024-02-01T03:00:00Z", "2024-02-02T03:00:00Z", "eventId=1"),
        row("pickup", "A", "2024-01-01T03:00:00Z", "2024-01-02T03:00:00Z", "students=A(100)"),
    ]
    entries, stats = cal.build_entries(rows, lookups())
    assert [entry["kind"] for entry in entries] == ["banner", "event"]
    assert stats["duplicates"] == 1


# --------------------------------------------------------------------------- #
# 校验门槛
# --------------------------------------------------------------------------- #


def valid_entry(**overrides) -> dict:
    entry = {
        "kind": "event",
        "title": "活动",
        "start": "2024-01-01",
        "end": "2024-01-02",
        "from": "2024-01-01 12:00",
        "until": "2024-01-02 12:00",
        "source": "https://schaledb.com/event/1",
        "predicted": False,
    }
    entry.update(overrides)
    return entry


@pytest.mark.parametrize(
    ("entry", "message"),
    [
        (valid_entry(kind="patch"), "未知类别"),
        (valid_entry(title=""), "标题为空"),
        (valid_entry(start="2024-02-30"), "非法日期"),
        (valid_entry(start="2024-01-05", end="2024-01-01"), "开始晚于结束"),
        (valid_entry(**{"from": "2024/01/01"}), "非法时间"),
        (valid_entry(source="ftp://x"), "来源链接非法"),
        (valid_entry(predicted="yes"), "predicted"),
        (valid_entry(kind="banner"), "卡池缺少学生"),
        (valid_entry(kind="raid", armors=None), "缺少护甲字段"),
    ],
)
def test_validate_entries_rejects_bad_data(entry, message):
    with pytest.raises(cal.PipelineError) as error:
        cal.validate_entries([entry], min_entries=1, kind_minimums={})
    assert message in str(error.value)


def test_validate_entries_rejects_duplicates():
    with pytest.raises(cal.PipelineError) as error:
        cal.validate_entries([valid_entry(), valid_entry()], min_entries=1, kind_minimums={})
    assert "重复条目" in str(error.value)


# --------------------------------------------------------------------------- #
# 端到端：跑一遍 run()，验证快照与状态文件
# --------------------------------------------------------------------------- #


def schedule_text() -> str:
    """构造刚好越过校验门槛的合成排期（60 卡池 + 40 活动 + 40 总力 + 12 大决战 + 12 制约）。"""
    header = "Track\tTitle\tStart\tEnd\tPrediction\tDetails"
    lines = [header]
    base = datetime(2024, 1, 1)

    def stamp(offset: int, hour: int = 3) -> str:
        return (base + timedelta(days=offset)).replace(hour=hour).strftime("%Y-%m-%dT%H:%M:%SZ")

    for index in range(60):
        lines.append(f"pickup\tPickup {index}\t{stamp(index)}\t{stamp(index + 6)}\tno\tstudents=Haruna(100)")
    for index in range(40):
        lines.append(f"event\tEvent {index}\t{stamp(index)}\t{stamp(index + 10)}\tno\teventId=1")
    for index in range(40):
        lines.append(f"raid\tRaid {index}\t{stamp(index)}\t{stamp(index + 6)}\tno\tarmor=LightArmor;season=1")
    for index in range(12):
        lines.append(f"eraid\tGrand {index}\t{stamp(index)}\t{stamp(index + 6)}\tyes\tbosses=LightArmor:Insane")
    for index in range(12):
        lines.append(f"multifloor\tFloor {index}\t{stamp(index)}\t{stamp(index + 20)}\tno\tarmor=ElasticArmor")
    # 上游 feed 里还有大量日历不收录的 track，用来越过的行数下限（MIN_SCHEDULE_ROWS）。
    for index in range(400):
        lines.append(f"patch\tPatch {index}\t{stamp(index)}\t{stamp(index)}\tno\t")
    return "\n".join(lines) + "\n"


def sources() -> dict:
    return {
        "schedule": schedule_text(),
        "raids": "Id\tBoss\tArmor\tLocation\tDate\nR1\tBinah\tLightArmor\tIndoor\t2024-01-01\n" * 60,
        "students": {"100": {"Id": 100, "Name": "小春"}},
        "localization": {"EventName": {"1": "活动一"}},
        "events": {"Events": []},
        "raids_cn": {"Raid": [], "RaidSeasons": [], "MultiFloorRaid": []},
        "raids_en": None,
    }


def test_run_writes_snapshot_and_status(tmp_path, capsys):
    data_dir = tmp_path / "data"
    payload = sources()
    texts = {
        cal.SCHEDULE_URL: payload["schedule"],
        cal.RAIDS_URL: payload["raids"],
    }
    jsons = {
        cal.SCHALEDB_URL.format(lang="cn", name="students"): payload["students"],
        cal.SCHALEDB_URL.format(lang="cn", name="localization"): payload["localization"],
        cal.SCHALEDB_URL.format(lang="cn", name="events"): payload["events"],
        cal.SCHALEDB_URL.format(lang="cn", name="raids"): payload["raids_cn"],
    }

    def fetcher(url: str) -> str:
        if url in texts:
            return texts[url]
        if url in jsons:
            return json.dumps(jsons[url], ensure_ascii=False)
        raise cal.PipelineError(f"英文首领名不可用：{url}")

    assert cal.run(data_dir, fetcher) == 0

    snapshot = json.loads((data_dir / cal.CALENDAR_FILE).read_text(encoding="utf-8"))
    status = json.loads((data_dir / cal.STATUS_FILE).read_text(encoding="utf-8"))
    assert status["ok"] is True
    assert status["error"] is None
    assert status["last_success"] == status["attempted"]
    assert status["counts"]["entries"] == len(snapshot["entries"]) == 164
    assert status["counts"]["banner"] == 60
    assert status["counts"]["event"] == 40
    assert status["counts"]["raid"] == 40
    assert status["counts"]["grand"] == 12
    assert status["counts"]["frr"] == 12
    assert status["counts"]["predicted"] == 12
    assert "calendar pipeline ok" in capsys.readouterr().out
    assert not list(data_dir.glob(f"{cal.TMP_PREFIX}*")), "不应留下临时目录"


def test_run_failure_keeps_previous_snapshot(tmp_path, capsys):
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    previous_entries = [valid_entry()]
    (data_dir / cal.CALENDAR_FILE).write_text(
        json.dumps({"updated": "2024-01-01T00:00:00Z", "entries": previous_entries}),
        encoding="utf-8",
    )
    (data_dir / cal.STATUS_FILE).write_text(
        json.dumps(
            {
                "attempted": "2024-01-01T00:00:00Z",
                "last_success": "2024-01-01T00:00:00Z",
                "ok": True,
                "error": None,
                "counts": {"entries": 1},
            }
        ),
        encoding="utf-8",
    )

    def broken(url: str) -> str:
        raise cal.PipelineError("上游 500")

    assert cal.run(data_dir, broken) == 1

    unchanged = json.loads((data_dir / cal.CALENDAR_FILE).read_text(encoding="utf-8"))
    status = json.loads((data_dir / cal.STATUS_FILE).read_text(encoding="utf-8"))
    assert unchanged["entries"] == previous_entries, "失败时不能覆盖上一份快照"
    assert status["ok"] is False
    assert "上游 500" in status["error"]
    assert status["last_success"] == "2024-01-01T00:00:00Z", "失败时保留上次成功时间"
    assert status["counts"] == {"entries": 1}, "失败时保留上次计数"
    assert "calendar pipeline failed" in capsys.readouterr().err
