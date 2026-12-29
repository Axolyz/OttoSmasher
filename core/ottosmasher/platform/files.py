"""File operations shared by final delivery and library measurements."""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

log = logging.getLogger(__name__)


def publish_new(src: Path, target: Path) -> None:
    """Atomically fail if another writer creates target after the conflict check."""
    if os.name == "nt":
        os.rename(src, target)
    elif sys.platform == "darwin":
        # sys/stdio.h RENAME_EXCL also works on volumes without hard links.
        import ctypes
        rename = ctypes.CDLL(None, use_errno=True).renamex_np
        rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
        if rename(os.fsencode(src), os.fsencode(target), 0x4):
            err = ctypes.get_errno()
            raise OSError(err, os.strerror(err), str(target))
    else:
        os.link(src, target)


def stamp(path: Path) -> list[int]:
    st = path.lstat()
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns]


def discard_unchanged(path: Path, identity: list[int]) -> None:
    try:
        if stamp(path) == identity:
            path.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        log.exception("Could not clean up %s", path)
