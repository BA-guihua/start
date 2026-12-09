"""依次运行各数据流水线。

约定：
- 每个流水线是 scripts/<name>.py，负责抓取、校验并写入 data/ 下的快照与 status 文件。
- 尚未实现的流水线直接跳过。
- 任一流水线失败（退出码非 0）时整体失败，由调用方决定是否提交已成功的部分。
"""

import subprocess
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
PIPELINES = ["calendar.py", "gift.py", "usage.py"]


def main() -> int:
    failures = []
    for name in PIPELINES:
        script = SCRIPTS / name
        if not script.exists():
            print(f"跳过未实现的流水线：{name}")
            continue
        print(f"运行流水线：{name}")
        result = subprocess.run([sys.executable, str(script)], cwd=SCRIPTS.parent)
        if result.returncode != 0:
            failures.append(name)
    if failures:
        print("失败的流水线：" + "、".join(failures))
        return 1
    print("全部流水线完成")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
