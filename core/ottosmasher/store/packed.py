"""Schema 30: lossless JSON payloads. SQL predicates use otto_text before JSON functions."""
import sqlite3
import zlib

PREFIX = b"\x00OttoJSON\x01"


def pack(value):
    if not isinstance(value, str) or len(value) < 86:
        return value
    raw = value.encode()
    if len(raw) < 256:
        return value
    encoded = PREFIX + zlib.compress(raw, 1)
    return encoded if len(encoded) < len(raw) else value


def unpack(value):
    if isinstance(value, bytes) and value.startswith(PREFIX):
        return zlib.decompress(value[len(PREFIX):]).decode()
    return value


def _row(cursor, values):
    if any(type(v) is bytes and v.startswith(PREFIX) for v in values):
        values = tuple(map(unpack, values))
    return sqlite3.Row(cursor, values)


def install(conn):
    conn.row_factory = _row
    conn.create_function("otto_pack", 1, pack, deterministic=True)
    conn.create_function("otto_text", 1, unpack, deterministic=True)
