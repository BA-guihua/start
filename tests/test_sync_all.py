import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import sync_all


def test_pipeline_list_covers_three_features():
    assert sync_all.PIPELINES == ["calendar_jp.py", "gift.py", "usage.py"]


def test_missing_pipeline_fails(capsys, monkeypatch):
    """脚本缺失应当报错，而不是静默跳过一条流水线。"""
    monkeypatch.setattr(sync_all, "PIPELINES", ["does_not_exist.py"])
    assert sync_all.main([]) == 1
    out = capsys.readouterr().out
    assert "缺少流水线脚本" in out
    assert "失败的流水线：does_not_exist.py" in out


def test_only_runs_selected_pipeline(monkeypatch, capsys):
    calls = []

    def fake_run(name):
        calls.append(name)
        return True

    monkeypatch.setattr(sync_all, "run_pipeline", fake_run)
    assert sync_all.main(["--only", "usage.py"]) == 0
    assert calls == ["usage.py"]
    assert "全部流水线完成" in capsys.readouterr().out


def test_runs_all_pipelines_in_order(monkeypatch):
    calls = []
    monkeypatch.setattr(sync_all, "run_pipeline", lambda name: calls.append(name) or True)
    assert sync_all.main([]) == 0
    assert calls == sync_all.PIPELINES


def test_failure_collects_all_remaining(monkeypatch, capsys):
    calls = []

    def fake_run(name):
        calls.append(name)
        return name != "gift.py"

    monkeypatch.setattr(sync_all, "run_pipeline", fake_run)
    assert sync_all.main([]) == 1
    assert calls == sync_all.PIPELINES
    assert "失败的流水线：gift.py" in capsys.readouterr().out


def test_unknown_only_choice_rejected():
    with pytest.raises(SystemExit):
        sync_all.main(["--only", "missing.py"])
