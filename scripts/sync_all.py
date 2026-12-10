"""依次运行各数据流水线。

约定：
- 每个流水线是 scripts/<name>.py，负责抓取、校验并写入 data/ 下的快照与 status 文件。
- 文件名带 `calendar_jp.py` 是为了避免遮蔽标准库 `calendar`（脚本目录会进 sys.path）。
- 任一流水线失败（退出码非 0）时整体失败，由调用方决定是否提交已成功的部分。
- 清单里的脚本缺失视为失败：宁可在 CI 里报错，也不要静默跳过一条流水线。

用法：
    python scripts/sync_all.py                    # 全部流水线
    python scripts/sync_all.py --only usage.py    # 只跑一条
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path
from typing import Sequence

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
PIPELINES = ["calendar_jp.py", "gift.py", "usage.py"]


def run_pipeline(name: str) -> bool:
    """运行一条流水线，返回是否成功。"""
    script = SCRIPTS / name
    if not script.exists():
        print(f"缺少流水线脚本：{script}")
        return False
    print(f"运行流水线：{name}")
    result = subprocess.run([sys.executable, str(script)], cwd=ROOT)
    return result.returncode == 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="依次运行数据流水线")
    parser.add_argument(
        "--only",
        action="append",
        choices=PIPELINES,
        default=[],
        help="只运行指定流水线（可重复）",
    )
    arguments = parser.parse_args(argv)
    selected = arguments.only or PIPELINES

    failures = [name for name in selected if not run_pipeline(name)]
    if failures:
        print("失败的流水线：" + "、".join(failures))
        return 1
    print("全部流水线完成")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
