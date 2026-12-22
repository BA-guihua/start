"""数据流水线共用组件：抓取、缓存、原子写盘与状态文件。

三条流水线（日服日历 / 好感规划 / 出场率）原先各写了一份抓取、缓存、写盘与
status 落盘逻辑，细节还不一致（重试次数、退避、临时文件策略）。这里统一成一套：

- `fetch`：固定 UA、可配超时与重试，失败抛 `PipelineError`。
- `fetch_cached`：把响应落到指定缓存文件，命中即读本地。
- `fetch_json` / `fetch_text`：在 `fetch` 上做解码，解析失败同样转成 `PipelineError`。
- `write_json`：同目录临时文件 + `os.replace`，避免留下半截文件。
- `read_status` / `make_status` / `write_status`：统一 `data/*-status.json` 的字段。

约定（与设计文档 3.3 一致）：任何失败都不要覆盖上一份快照，只写 status；
status 固定包含 `attempted`、`last_success`、`ok`、`error`、`counts` 五个字段。
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence
from urllib import error as urlerror
from urllib import request

USER_AGENT = "ba-nav-sync/1.0 (static site data pipeline; python-urllib)"
DEFAULT_TIMEOUT = 90
DEFAULT_RETRIES = 3
DEFAULT_BACKOFF = 1.5


class PipelineError(RuntimeError):
    """流水线无法继续时抛出：调用方据此保留旧快照并写失败状态。"""


# --------------------------------------------------------------------------- #
# 时间
# --------------------------------------------------------------------------- #


def now_iso() -> str:
    """当前 UTC 时间，形如 `2026-01-01T00:00:00Z`（status 文件统一用它）。"""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# --------------------------------------------------------------------------- #
# 下载
# --------------------------------------------------------------------------- #


def fetch(
    url: str,
    *,
    timeout: int = DEFAULT_TIMEOUT,
    retries: int = DEFAULT_RETRIES,
    backoff: float = DEFAULT_BACKOFF,
    user_agent: str = USER_AGENT,
    accept: str = "*/*",
) -> bytes:
    """下载 URL，失败重试；所有重试都失败时抛 `PipelineError`。"""
    last: Exception | None = None
    attempts = max(1, retries)
    for attempt in range(attempts):
        try:
            req = request.Request(url, headers={"User-Agent": user_agent, "Accept": accept})
            with request.urlopen(req, timeout=timeout) as response:  # noqa: S310 - 固定 https 上游
                return response.read()
        except (urlerror.URLError, TimeoutError, OSError) as error:  # noqa: PERF203 - 需要重试
            last = error
            if attempt + 1 < attempts and backoff > 0:
                time.sleep(backoff * (attempt + 1))
    raise PipelineError(f"下载失败：{url}（{last}）")


def fetch_text(url: str, **kwargs: Any) -> str:
    return fetch(url, **kwargs).decode("utf-8")


def _loads_json(raw: bytes, url: str) -> Any:
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PipelineError(f"JSON 解析失败：{url}（{error}）") from error


def fetch_json(url: str, **kwargs: Any) -> Any:
    return _loads_json(fetch(url, **kwargs), url)


def fetch_cached(url: str, target: Path, *, use_cache: bool, **kwargs: Any) -> bytes:
    """命中缓存直接读本地，否则下载并按需原子写回缓存。"""
    if use_cache and target.exists():
        return target.read_bytes()
    payload = fetch(url, **kwargs)
    if use_cache:
        write_bytes_atomic(target, payload)
    return payload


def fetch_cached_json(url: str, target: Path, *, use_cache: bool, **kwargs: Any) -> Any:
    return _loads_json(fetch_cached(url, target, use_cache=use_cache, **kwargs), url)


# --------------------------------------------------------------------------- #
# 落盘
# --------------------------------------------------------------------------- #


def dump_json(payload: Any) -> bytes:
    """站点统一使用的紧凑 JSON（不转义中文，行尾补换行）。"""
    return (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")


def write_bytes_atomic(path: Path, data: bytes) -> None:
    """原子写入二进制文件：同目录临时文件写完后 `os.replace` 替换目标。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("wb", delete=False, dir=path.parent)
    try:
        handle.write(data)
        handle.close()
        os.replace(handle.name, path)
    except BaseException:
        handle.close()
        Path(handle.name).unlink(missing_ok=True)
        raise


def write_json(path: Path, payload: Any) -> None:
    """原子写入 JSON：同目录临时文件写完后 `os.replace` 替换目标。"""
    write_bytes_atomic(path, dump_json(payload))


def read_json(path: Path, default: Any = None) -> Any:
    """读 JSON；文件缺失或损坏时返回 default，不抛错。"""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


# --------------------------------------------------------------------------- #
# 状态文件
# --------------------------------------------------------------------------- #


def make_status(
    *,
    attempted: str,
    ok: bool,
    error: str | None,
    last_success: str | None,
    counts: Mapping[str, int],
) -> dict[str, Any]:
    return {
        "attempted": attempted,
        "last_success": last_success,
        "ok": ok,
        "error": error,
        "counts": {str(key): int(value) for key, value in counts.items()},
    }


def read_status(path: Path) -> dict[str, Any]:
    """读上一份 status；缺失或损坏时返回空字典。"""
    payload = read_json(path, {})
    return payload if isinstance(payload, dict) else {}


def write_status(path: Path, status: Mapping[str, Any]) -> None:
    write_json(path, dict(status))


def status_last_success(status: Mapping[str, Any]) -> str | None:
    value = status.get("last_success")
    return value if isinstance(value, str) and value else None


def status_counts(status: Mapping[str, Any]) -> dict[str, int]:
    counts = status.get("counts")
    return dict(counts) if isinstance(counts, Mapping) else {}


def pick_jp_raid_block(blocks: Sequence[Any]) -> Mapping[str, Any]:
    """从 SchaleDB 的 RaidSeasons 中选取日服块（最早开服、首期开始时间最小）。"""
    best: tuple[int, Mapping[str, Any]] | None = None
    for block in blocks:
        if not isinstance(block, Mapping):
            continue
        starts = [
            season.get("Start")
            for season in block.get("Seasons") or []
            if isinstance(season, Mapping) and isinstance(season.get("Start"), (int, float))
        ]
        if not starts:
            continue
        candidate = (int(min(starts)), block)
        if best is None or candidate[0] < best[0]:
            best = candidate
    return best[1] if best else {}


def run_pipeline_with_status(
    status_path: Path,
    action: Callable[[str], Mapping[str, int]],
    *,
    error_formatter: Callable[[Exception], str] = str,
) -> int:
    """执行流水线主体并统一落盘 status（失败时保留上次成功时间与计数）。"""
    attempted = now_iso()
    previous = read_status(status_path)
    try:
        counts = dict(action(attempted))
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
                error=error_formatter(error),
                last_success=status_last_success(previous),
                counts=status_counts(previous),
            ),
        )
        print(f"失败：{error}", file=sys.stderr)
        return 1
