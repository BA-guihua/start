import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import sync_all


def test_missing_pipeline_is_skipped(capsys):
    original = sync_all.PIPELINES
    sync_all.PIPELINES = ["does_not_exist.py"]
    try:
        assert sync_all.main() == 0
    finally:
        sync_all.PIPELINES = original
    assert "跳过未实现的流水线：does_not_exist.py" in capsys.readouterr().out


def test_pipeline_list_covers_three_features():
    assert sync_all.PIPELINES == ["calendar.py", "gift.py", "usage.py"]
