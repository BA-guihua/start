"""pipeline_common 的行为契约：重试、缓存、原子写盘与状态字段。"""

import json
import re
from pathlib import Path

import pytest

import pipeline_common as common


# --------------------------------------------------------------------------- #
# 下载与缓存
# --------------------------------------------------------------------------- #


class FakeResponse:
    def __init__(self, payload: bytes):
        self.payload = payload

    def read(self) -> bytes:
        return self.payload

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_fetch_retries_then_succeeds(monkeypatch):
    attempts = []

    def fake_urlopen(request, timeout=None):
        attempts.append(request.full_url)
        if len(attempts) < 3:
            raise OSError("connection reset")
        return FakeResponse(b"ok")

    monkeypatch.setattr(common.request, "urlopen", fake_urlopen)
    assert common.fetch("https://example.com/a", retries=3, backoff=0) == b"ok"
    assert attempts == ["https://example.com/a"] * 3


def test_fetch_raises_pipeline_error_after_all_retries(monkeypatch):
    def fake_urlopen(request, timeout=None):
        raise OSError("boom")

    monkeypatch.setattr(common.request, "urlopen", fake_urlopen)
    with pytest.raises(common.PipelineError) as error:
        common.fetch("https://example.com/a", retries=2, backoff=0)
    assert "下载失败" in str(error.value)
    assert "https://example.com/a" in str(error.value)


def test_fetch_sends_user_agent_and_accept(monkeypatch):
    seen = {}

    def fake_urlopen(request, timeout=None):
        seen.update(request.headers)
        return FakeResponse(b"text")

    monkeypatch.setattr(common.request, "urlopen", fake_urlopen)
    assert common.fetch_text("https://example.com/a", accept="text/plain") == "text"
    assert seen["User-agent"] == common.USER_AGENT
    assert seen["Accept"] == "text/plain"


def test_fetch_json_wraps_decode_error(monkeypatch):
    monkeypatch.setattr(common, "fetch", lambda url, **kwargs: b"{not json")
    with pytest.raises(common.PipelineError) as error:
        common.fetch_json("https://example.com/a")
    assert "JSON 解析失败" in str(error.value)


def test_fetch_cached_reads_cache_without_download(monkeypatch, tmp_path):
    target = tmp_path / "cache" / "a.json"
    target.parent.mkdir(parents=True)
    target.write_bytes(b'{"cached":true}')

    def explode(*args, **kwargs):
        raise AssertionError("命中缓存时不应再下载")

    monkeypatch.setattr(common, "fetch", explode)
    assert common.fetch_cached_json("https://example.com/a", target, use_cache=True) == {"cached": True}


def test_fetch_cached_writes_cache_on_miss(monkeypatch, tmp_path):
    target = tmp_path / "cache" / "nested" / "a.txt"
    monkeypatch.setattr(common, "fetch", lambda url, **kwargs: b"payload")
    assert common.fetch_cached("https://example.com/a", target, use_cache=True) == b"payload"
    assert target.read_bytes() == b"payload"


def test_fetch_cached_leaves_disk_untouched_without_cache(monkeypatch, tmp_path):
    target = tmp_path / "a.txt"
    monkeypatch.setattr(common, "fetch", lambda url, **kwargs: b"payload")
    assert common.fetch_cached("https://example.com/a", target, use_cache=False) == b"payload"
    assert not target.exists()


# --------------------------------------------------------------------------- #
# 写盘
# --------------------------------------------------------------------------- #


def test_write_json_round_trip_and_format(tmp_path):
    path = tmp_path / "nested" / "snapshot.json"
    common.write_json(path, {"名字": "小春", "n": 1})
    text = path.read_text(encoding="utf-8")
    assert text.endswith("\n")
    assert "小春" in text, "中文不应被转义"
    assert json.loads(text) == {"名字": "小春", "n": 1}


def test_write_json_is_atomic_and_cleans_temp_files(tmp_path):
    path = tmp_path / "snapshot.json"
    common.write_json(path, {"v": 1})
    common.write_json(path, {"v": 2})
    assert json.loads(path.read_text(encoding="utf-8")) == {"v": 2}
    assert [item.name for item in tmp_path.iterdir()] == ["snapshot.json"], "不应留下临时文件"


def test_write_json_failure_keeps_previous_file(tmp_path, monkeypatch):
    path = tmp_path / "snapshot.json"
    common.write_json(path, {"v": 1})

    def broken(payload):
        raise TypeError("无法序列化")

    monkeypatch.setattr(common, "dump_json", broken)
    with pytest.raises(TypeError):
        common.write_json(path, {"v": 2})
    assert json.loads(path.read_text(encoding="utf-8")) == {"v": 1}
    assert [item.name for item in tmp_path.iterdir()] == ["snapshot.json"]


def test_read_json_returns_default_for_missing_or_corrupt(tmp_path):
    assert common.read_json(tmp_path / "missing.json", "fallback") == "fallback"
    broken = tmp_path / "broken.json"
    broken.write_text("{", encoding="utf-8")
    assert common.read_json(broken, None) is None


# --------------------------------------------------------------------------- #
# 状态文件
# --------------------------------------------------------------------------- #


def test_now_iso_is_utc_second_precision():
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", common.now_iso())


def test_make_status_normalizes_counts():
    status = common.make_status(
        attempted="2026-01-01T00:00:00Z",
        ok=True,
        error=None,
        last_success="2026-01-01T00:00:00Z",
        counts={1: 2.0, "b": 3},
    )
    assert status["counts"] == {"1": 2, "b": 3}
    assert status["ok"] is True and status["error"] is None


def test_status_helpers_tolerate_dirty_values(tmp_path):
    path = tmp_path / "status.json"
    assert common.read_status(path) == {}
    assert common.status_last_success({"last_success": 123}) is None
    assert common.status_counts({"counts": "oops"}) == {}

    path.write_text('{"ok": false, "last_success": "2026-01-01T00:00:00Z"}', encoding="utf-8")
    previous = common.read_status(path)
    assert common.status_last_success(previous) == "2026-01-01T00:00:00Z"


def test_write_status_keeps_fixed_shape(tmp_path):
    path = tmp_path / "status.json"
    status = common.make_status(
        attempted="2026-01-02T00:00:00Z",
        ok=False,
        error="PipelineError: 上游挂掉",
        last_success="2026-01-01T00:00:00Z",
        counts={"entries": 3},
    )
    common.write_status(path, status)
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert set(stored) == {"attempted", "last_success", "ok", "error", "counts"}
    assert stored["error"].startswith("PipelineError")


def test_pipelines_share_pipeline_error_class():
    import calendar_jp
    import gift
    import usage

    assert calendar_jp.PipelineError is common.PipelineError
    assert gift.PipelineError is common.PipelineError
    assert usage.PipelineError is common.PipelineError


def test_pick_jp_raid_block_selects_earliest_season():
    blocks = [
        {"name": "later", "Seasons": [{"Start": 2000}]},
        {"name": "empty", "Seasons": []},
        {"name": "jp", "Seasons": [{"Start": 1000}, {"Start": 1500}]},
    ]
    assert common.pick_jp_raid_block(blocks)["name"] == "jp"
    assert common.pick_jp_raid_block([]) == {}


def test_run_pipeline_with_status_success_and_failure(tmp_path):
    status_path = tmp_path / "status.json"
    code = common.run_pipeline_with_status(status_path, lambda _ts: {"items": 5})
    assert code == 0
    ok_status = json.loads(status_path.read_text(encoding="utf-8"))
    assert ok_status["ok"] is True
    assert ok_status["counts"] == {"items": 5}
    last_ok = ok_status["last_success"]

    def broken(_ts):
        raise common.PipelineError("上游不可达")

    code = common.run_pipeline_with_status(status_path, broken)
    assert code == 1
    fail_status = json.loads(status_path.read_text(encoding="utf-8"))
    assert fail_status["ok"] is False
    assert fail_status["error"] == "上游不可达"
    assert fail_status["last_success"] == last_ok
    assert fail_status["counts"] == {"items": 5}
