"""Final file delivery policy. No implicit replacement of user files."""
from __future__ import annotations

import os
from pathlib import Path

from ..domain.filename import truncate_utf8, utf8_len
from .errors import CoreError


def drag_folder(ws, video=False):
    root = ws.library / "DragOut"
    folder = root / ("Video" if video else "Audio")
    for path in (root, folder):
        if path.is_symlink() or path.is_junction() or (path.exists() and not path.is_dir()):
            raise CoreError("export-exists", path=str(path))
    return folder


def stamp(path):
    st = path.lstat()
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns]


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
