"""File operations for delivery, measurements and replaceable caches."""

from __future__ import annotations

import logging
import os
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import BinaryIO

log = logging.getLogger(__name__)


@contextmanager
def cache_writer(target: Path) -> Iterator[BinaryIO]:
    """Each writer owns a temporary file. Publish only after a successful flush and close."""
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=target.parent, suffix=".tmp", delete_on_close=False) as tmp:
        yield tmp
        tmp.close()  # Windows cannot rename an open temporary file.
        os.replace(tmp.name, target)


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
