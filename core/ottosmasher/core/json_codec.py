"""JSON text shared by Core database readers and writers."""

from typing import Any

import msgspec

_json_enc = msgspec.json.Encoder()
_json_dec = msgspec.json.Decoder()


def dumps(v: Any) -> str:
    return _json_enc.encode(v).decode()


def loads(s: str | None) -> Any:
    return None if s is None else _json_dec.decode(s)
