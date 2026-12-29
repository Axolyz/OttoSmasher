"""素材库目录（规格 12 §12.6、ARCHITECTURE §6；L23 统一）。

``Library/Tracks/<作品 集数> [<id8>]/{Separation, Flatten, Reimport}/``、``Library/Independent/<作品 集数> [<id8>]/``：
每个原片一个可读的目录名，**建立时**按作品与集数（没有就用文件名）取名，之后不随改名移动——按末尾的 ``[<id8>]`` 找回已有的目录。
长期固定的目录名一律英文；原片子目录可以用中日文（Q12）。
"""

from __future__ import annotations

import logging
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from ..domain import filename as fname
from ..store.removal import checked
from ..store.workspace import Workspace, ensure_output, output_failure
from . import delivery
from .errors import CoreError

KINDS = ("Separation", "Flatten", "Reimport")
Publish = Callable[[str | Path, Path], None]
log = logging.getLogger(__name__)


def _discard(path: Path, identity: list[int]) -> None:
    try:
        if delivery.stamp(path) == identity:
            path.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        log.exception("Could not clean up %s", path)


@contextmanager
def publishing(*, copy: bool = False) -> Iterator[Publish]:
    """包在登记事务外。回导保留输入原件，回滚只移除本批发布且身份未变的文件。"""
    made: list[tuple[Path, list[int]]] = []

    def publish(source: str | Path, target: Path) -> None:
        staged = Path(source)
        original = None if copy else delivery.stamp(staged)
        try:
            identity = delivery.publish_file(staged, target, copy=copy)
        except OSError as exc:
            raise output_failure(target.parent) from exc
        made.append((target, identity))
        if original is not None:
            _discard(staged, original)  # 跨卷复制或硬链接时暂存文件仍在。

    try:
        yield publish
    except BaseException:
        for path, identity in made:
            _discard(path, identity)
        raise


def _directory(ws: Workspace, folder: Path) -> Path:
    try:
        checked(ws.library, folder)
    except CoreError as exc:
        raise output_failure(folder) from exc
    return ensure_output(folder)


def source_key(ws: Workspace, conn: sqlite3.Connection, source_id: str, area: str = "Tracks") -> Path:
    """``Library/<area>/<可读名> [<id8>]``（已有就沿用）。"""
    base = ws.library / area
    tag = f"[{source_id[:8]}]"
    if base.is_dir():
        for d in base.iterdir():
            if d.is_dir() and d.name.endswith(tag):
                return d
    r = conn.execute("SELECT work, episode, path FROM source WHERE id = ?", (source_id,)).fetchone()
    readable = " ".join(x for x in ((r["work"] or ""), (r["episode"] or "")) if x).strip() if r else ""
    if not readable and r:
        readable = Path(r["path"]).stem
    readable = fname.truncate_utf8(fname.portable(readable or source_id[:8]), 80).strip(" .") or source_id[:8]
    return base / f"{readable} {tag}"


def track_dir(ws: Workspace, conn: sqlite3.Connection, source_id: str, kind: str) -> Path:
    """原片的库内音轨目录（分离声部 / 拉平成品 / 回导成品）；不存在就建。"""
    assert kind in KINDS
    return _directory(ws, source_key(ws, conn, source_id) / kind)


def independent_dir(ws: Workspace, conn: sqlite3.Connection, source_id: str) -> Path:
    return _directory(ws, source_key(ws, conn, source_id, "Independent"))
