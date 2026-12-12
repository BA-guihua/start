"""GitHub Actions 工作流联动契约测试。"""

from __future__ import annotations

import re
from pathlib import Path

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"


def read_workflow(filename: str) -> str:
    return (WORKFLOWS / filename).read_text(encoding="utf-8")


def workflow_name(text: str) -> str:
    match = re.search(r"^name:\s*(.+?)\s*$", text, re.MULTILINE)
    assert match is not None, "工作流缺少顶层 name"
    return match.group(1).strip().strip("\"'")


def extract_block(text: str, header_pattern: str) -> str:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if re.match(header_pattern, line):
            indent = len(line) - len(line.lstrip(" "))
            block = [line]
            for following in lines[index + 1 :]:
                if following.strip() and (len(following) - len(following.lstrip(" "))) <= indent:
                    break
                block.append(following)
            return "\n".join(block)
    raise AssertionError(f"未找到区块：{header_pattern}")


def test_sync_workflow_supports_manual_and_scheduled_runs():
    sync_text = read_workflow("sync.yml")
    on_block = extract_block(sync_text, r"^on:\s*$")
    assert "schedule:" in on_block
    assert "workflow_dispatch:" in on_block


def test_pages_workflow_triggers_after_sync_succeeds():
    sync_name = workflow_name(read_workflow("sync.yml"))
    pages_text = read_workflow("pages.yml")

    on_block = extract_block(pages_text, r"^on:\s*$")
    assert "push:" in on_block
    assert "workflow_dispatch:" in on_block

    workflow_run_block = extract_block(on_block, r"^\s+workflow_run:\s*$")
    assert f'workflows: ["{sync_name}"]' in workflow_run_block or f"workflows: ['{sync_name}']" in workflow_run_block
    assert "types: [completed]" in workflow_run_block
    assert "branches: [main]" in workflow_run_block

    test_job = extract_block(pages_text, r"^\s+test:\s*$")
    assert "github.event_name != 'workflow_run'" in test_job
    assert "github.event.workflow_run.conclusion == 'success'" in test_job

    deploy_job = extract_block(pages_text, r"^\s+deploy:\s*$")
    assert "needs: test" in deploy_job
