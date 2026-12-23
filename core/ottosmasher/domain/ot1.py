"""OT1 durable payload identity. Paths, display names and delivery policy stay outside."""
from __future__ import annotations

import hashlib
import json


def encode(fields: dict) -> bytes:
    return json.dumps(fields, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def version(fields: dict, pcm_digest: str, markers: bytes) -> str:
    payload = {k: v for k, v in fields.items() if k != "exportId"}
    return hashlib.sha256(b"OT1\0" + bytes.fromhex(pcm_digest) + hashlib.sha256(markers).digest() + encode(payload)).hexdigest()


def cache_key(export_id: str, filename: str) -> str:
    return hashlib.sha256(encode({"export": export_id, "filename": filename})).hexdigest()
