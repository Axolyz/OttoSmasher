"""Final file delivery policy. No implicit replacement of user files."""
from __future__ import annotations

import os
import shutil
from pathlib import Path

from ..domain.filename import truncate_utf8, utf8_len
from ..platform.files import publish_new, stamp
from .clock import new_id
from .errors import CoreError


def publish_file(staged: Path, target: Path, guard=None, *, copy: bool = False) -> list[int]:
    """Publish from the target volume and return the identity of our file before the rename."""
    src, tmp = staged, None
    try:
        if copy or staged.stat().st_dev != target.parent.stat().st_dev:
            candidate = target.parent / f".{new_id()}.tmp"
            with staged.open("rb") as source, candidate.open("xb") as output:
                tmp = candidate  # Clean up only the temporary file we created.
                shutil.copyfileobj(source, output)
            src = tmp
        identity = stamp(src)
        if guard is not None:
            if target.is_symlink() or not target.is_file() or stamp(target) != guard:
                raise CoreError("export-modified", path=str(target))
            os.replace(src, target)
        else:
            try:
                publish_new(src, target)
            except FileExistsError:
                raise CoreError("export-exists", path=str(target)) from None
        return identity
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def drag_folder(ws, video=False):
    root = ws.library / "DragOut"
    folder = root / ("Video" if video else "Audio")
    for path in (root, folder):
        if path.is_symlink() or path.is_junction() or (path.exists() and not path.is_dir()):
            raise CoreError("export-exists", path=str(path))
    return folder


def destination(path: Path, policy: str):
    """Return final path and a replacement guard. None path means explicit skip."""
    if os.name == "nt" and max(len(str(path).encode("utf-16-le")), len(str(path.parent / ("."+"0"*32+".tmp")).encode("utf-16-le"))) >= 520:
        raise CoreError("filename-too-long", name=str(path))
    if not os.path.lexists(path):
        return path, None
    if policy == "skip":
        return None, None
    if policy == "replace" and not path.is_symlink() and path.is_file():
        return path, stamp(path)
    if policy == "number":
        head, separator, tail = path.name.rpartition("__OT1-")
        if not separator:
            head, separator, tail = path.stem.rpartition("__")
            tail += path.suffix
        for index in range(2, 100002):
            suffix = f" ({index}){separator}{tail}"
            candidate = path.with_name(truncate_utf8(head, 255-utf8_len(suffix)).rstrip(" .") + suffix)
            if not os.path.lexists(candidate):
                return candidate, None
    raise CoreError("export-exists", path=str(path))
