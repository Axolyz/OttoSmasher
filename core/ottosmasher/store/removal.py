"""User file removal. Only restore a pending transaction, never replay a deletion."""
from __future__ import annotations

import ctypes as ct
import logging
import os
import shutil
import sqlite3
import stat
import sys
import uuid
from contextlib import contextmanager
from pathlib import Path

from ..core.errors import CoreError
from .db import transaction

log = logging.getLogger(__name__)


def _mac_trash(path: Path) -> None:
    # NSFileManager.trashItemAtURL never falls back to unlink.
    ct.CDLL("/System/Library/Frameworks/Foundation.framework/Foundation")
    objc = ct.CDLL("/usr/lib/libobjc.A.dylib")
    ptr = ct.c_void_p
    objc.objc_getClass.restype = objc.sel_registerName.restype = ptr
    def send(obj, selector, *args, result=ptr):
        fn = ct.CFUNCTYPE(result, ptr, ptr, *([ptr] * len(args)))(("objc_msgSend", objc))
        return fn(obj, objc.sel_registerName(selector), *args)

    pool = send(objc.objc_getClass(b"NSAutoreleasePool"), b"new")
    try:
        manager = send(objc.objc_getClass(b"NSFileManager"), b"defaultManager")
        url = send(objc.objc_getClass(b"NSURL"), b"fileURLWithFileSystemRepresentation:isDirectory:relativeToURL:",
                   ct.c_char_p(os.fsencode(path)), False, None)
        if not url or not send(manager, b"trashItemAtURL:resultingItemURL:error:", url, None, None, result=ct.c_bool):
            raise OSError("NSFileManager refused trash")
    finally:
        send(pool, b"drain", result=None)


def _win_trash(path: Path) -> None:
    # IFileOperation with FOFX_RECYCLEONDELETE, not the legacy silent-delete fallback.
    ole = ct.OleDLL("ole32")
    shell = ct.OleDLL("shell32")
    ptr = ct.c_void_p
    operation, item = ptr(), ptr()
    def guid(s):
        return ct.create_string_buffer(uuid.UUID(s).bytes_le)
    def invoke(obj, index, *args):
        address = ct.cast(obj, ct.POINTER(ct.POINTER(ptr)))[0][index]
        fn = ct.WINFUNCTYPE(ct.c_long, ptr, *([ptr] * len(args)))(address)
        if fn(obj, *args) < 0:
            raise OSError("IFileOperation failed")
    ole.CoInitializeEx(None, 2)
    try:
        ole.CoCreateInstance(guid("3ad05575-8857-4850-9277-11b85bdb8e09"), None, 1,
                             guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), ct.byref(operation))
        shell.SHCreateItemFromParsingName(ct.c_wchar_p(str(path)), None,
                                          guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), ct.byref(item))
        invoke(operation, 5, 0x00080000 | 0x00100000 | 0x0400 | 0x0010 | 0x0004 | 0x0040)
        invoke(operation, 18, item, None)
        invoke(operation, 21)
        aborted = ct.c_int()
        invoke(operation, 22, ct.byref(aborted))
        if aborted.value:
            raise OSError("recycle aborted")
    finally:
        for obj in (item, operation):
            if obj:
                invoke(obj, 2)
        ole.CoUninitialize()


def trash(path: Path) -> None:
    if sys.platform == "darwin":
        _mac_trash(path)
    elif sys.platform == "win32":
        _win_trash(path)
    else:
        raise OSError("trash unavailable")


def checked(root: Path, path: Path) -> Path:
    root = root.absolute()
    path = path.absolute()
    if not path.is_relative_to(root) or ".." in path.parts or path == root:
        raise CoreError("storage-selection")
    p = path
    while True:
        if p.is_symlink() or p.is_junction():
            raise CoreError("storage-selection")
        if p == root:
            break
        p = p.parent
    return path


def identity(path: Path) -> tuple[int, ...]:
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode):
        raise CoreError("storage-selection")
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def dispose(root: Path, path: Path, permanent: bool) -> None:
    p = checked(root, path)
    try:
        if not stat.S_ISREG(p.lstat().st_mode):
            raise CoreError("storage-selection")
        if permanent:
            p.unlink()
        else:
            trash(p)
        if os.path.lexists(p):
            raise OSError("file still present")
    except OSError as exc:
        raise CoreError("storage-remove", path=str(p)) from exc


def _finish(conn, root, key):
    folder = checked(root, root / "Data" / (".remove-" + key))
    if folder.exists():
        shutil.rmtree(folder)
    conn.execute("DELETE FROM removal_guard WHERE id=?", (key,))


def recover(conn, root: Path):
    """Crash before COMMIT leaves a guard and rollback links. Never overwrite a new file."""
    root = root.absolute()
    for key, owner in conn.execute("SELECT id,root FROM removal_guard").fetchall():
        if str(root) != owner or uuid.UUID(key).hex != key:
            raise CoreError("storage-remove", path=owner)
        folder = checked(root, root / "Data" / (".remove-" + key))
        for copy in folder.rglob("*"):
            checked(folder, copy)
            if copy.is_dir():
                continue
            if not stat.S_ISREG(copy.lstat().st_mode):
                raise CoreError("storage-selection")
            rel = copy.relative_to(folder)
            if rel.parts[0] not in ("Library", "Data"):
                raise CoreError("storage-selection")
            dest = checked(root, root / rel)
            if dest.exists():
                if not dest.samefile(copy):
                    raise CoreError("storage-remove", path=str(dest))
            else:
                dest.parent.mkdir(exist_ok=True, parents=True)
                os.link(copy, dest)
        _finish(conn, root, key)


@contextmanager
def removal(conn: sqlite3.Connection, root: Path, permanent: bool):
    """Link originals before touching files. SQL rollback and file rollback share one guard."""
    root = root.absolute()
    key = uuid.uuid4().hex
    folder = checked(root, root / "Data" / (".remove-" + key))
    conn.execute("INSERT INTO removal_guard VALUES (?,?)", (key, str(root)))
    def remove(paths, *, expected=None):
        copies = {}
        for p in dict.fromkeys(paths):
            src = checked(root, p)
            if expected is not None and identity(src) != expected[src]:
                raise CoreError("storage-selection")
            if not src.exists():
                continue
            if not src.is_file():
                raise CoreError("storage-selection")
            dst = folder / src.relative_to(root)
            dst.parent.mkdir(parents=True, exist_ok=True)
            os.link(src, dst, follow_symlinks=False)
            copies[src] = dst
        for src, dst in copies.items():
            # Creating a hard link changes ctime. All other identity fields must still match.
            if not dst.samefile(src) or (expected is not None and identity(src)[:-1] != expected[src][:-1]):
                raise CoreError("storage-selection")
            dispose(root, src, permanent)

    try:
        with transaction(conn):
            yield remove
            conn.execute("DELETE FROM removal_guard WHERE id=?", (key,))
    except BaseException as exc:
        if conn.in_transaction:
            conn.rollback()
        recover(conn, root)
        if isinstance(exc, OSError):
            raise CoreError("storage-remove", path=str(exc.filename or root)) from exc
        raise
    if folder.exists():
        try:
            shutil.rmtree(folder)
        except OSError:
            log.exception("Committed removal left rollback links at %s", folder)
