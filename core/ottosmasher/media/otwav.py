"""OT1 extension to the standard PCM24 writer. All positions are output frame offsets."""
from __future__ import annotations

import hashlib
import json
import re
import struct

from ..domain import ot1
from ..domain.mapping import Mapping
from .wavfile import _header, to_int24_bytes

_LIMIT = 8 * 1024 * 1024


def chunk(code: bytes, data: bytes) -> bytes:
    return code + struct.pack("<I", len(data)) + data + b"\0" * (len(data) % 2)


def markers(fields, mode):
    if mode == "off":
        return b""
    items = fields["phones"] if mode == "phones" else fields["onsets"]
    if not items:
        return b""
    cues, labels = [], []
    for i, item in enumerate(items, 1):
        frame = item["frame"]
        cues.append(struct.pack("<II4sIII", i, frame, b"data", 0, 0, frame))
        if mode != "onsets" and item["label"]:
            labels.append(chunk(b"labl", struct.pack("<I", i) + item["label"].encode() + b"\0"))
    return (chunk(b"cue ", struct.pack("<I", len(items)) + b"".join(cues))
            + (chunk(b"LIST", b"adtl" + b"".join(labels)) if labels else b""))


def prepare(pcm, rate, fields, mode):
    frames, channels = pcm.shape
    data = to_int24_bytes(pcm)
    fields = dict(fields, protocol=1, kind="sample" if fields.get("sampleId") else "range",
                  sampleRate=rate, frames=frames, channels=channels)
    cues = markers(fields, mode)
    fields["exportId"] = ot1.version(fields, hashlib.sha256(data).hexdigest(), cues)
    payload = ot1.encode(fields)
    if max(len(payload), len(cues)) > _LIMIT:
        raise ValueError("OT1 metadata too large")
    tail = b"\0" * (len(data) % 2) + chunk(b"OTTO", payload) + cues
    header = _header(frames, channels, rate)
    size = len(header) + len(data) + len(tail) - 8
    if size > 0xffffffff:
        raise ValueError("wav too large")
    return fields, (header[:4] + struct.pack("<I", size) + header[8:], data, tail)


def read(path):
    """Read and verify a local export. Ignore unrelated chunks, bound all allocations."""
    with open(path, "rb") as f:
        header = f.read(12)
        if header[:4] != b"RIFF" or header[8:] != b"WAVE":
            return None
        limit = struct.unpack_from("<I", header, 4)[0] + 8
        if f.seek(0, 2) != limit:
            raise ValueError("bad RIFF size")
        f.seek(12)
        payload = fmt = data = None
        cues = bytearray()
        for _ in range(4096):
            if f.tell() == limit:
                break
            head = f.read(8)
            if len(head) != 8:
                raise ValueError("short chunk")
            code, size = struct.unpack("<4sI", head)
            end = f.tell() + size + size % 2
            if end > limit:
                raise ValueError("truncated chunk")
            if code == b"OTTO":
                if payload is not None or size > _LIMIT:
                    raise ValueError("invalid OT1 chunk")
                payload = f.read(size)
            elif code == b"fmt ":
                if fmt is not None or size < 16:
                    raise ValueError("invalid fmt")
                fmt = f.read(min(40, size))
            elif code == b"data":
                if data is not None:
                    raise ValueError("multiple data chunks")
                data = (f.tell(), size)
            elif code in (b"cue ", b"LIST"):
                if code == b"cue " or (size >= 4 and f.read(4) == b"adtl"):
                    if len(cues) + 8 + size + size % 2 > _LIMIT:
                        raise ValueError("too many cues")
                    f.seek(end-size-size%2)
                    cues.extend(head + f.read(size+size%2))
            f.seek(end)
        else:
            raise ValueError("too many chunks")
        if payload is None:
            return None
        fields = json.loads(payload)
        if not isinstance(fields, dict) or fields.get("protocol") != 1 or not fmt or not data:
            raise ValueError("unsupported OT1")
        tag, ch, rate, _, block, bits = struct.unpack_from("<HHIIHH", fmt)
        if (not ch or not rate or bits != 24 or block != 3*ch or tag not in (1, 65534)
                or (tag == 65534 and fmt[24:26] != b"\x01\0")
                or (ch, rate, data[1]) != (fields["channels"], fields["sampleRate"], block*fields["frames"])):
            raise ValueError("bad OT1 format")
        for key in ("sourceId", "assetId", "sampleId", "segmentId"):
            value = fields.get(key)
            if (value is not None or key in ("sourceId", "assetId")) and not re.fullmatch("[0-9a-f]{32}", value or ""):
                raise ValueError("bad identity")
        if fields.get("kind") != ("sample" if fields.get("sampleId") else "range"):
            raise ValueError("bad OT1 kind")
        for name in ("onsets", "phones"):
            if not isinstance(fields.get(name), list):
                raise ValueError("bad OT1 annotations")
            for mark in fields[name]:
                if (not isinstance(mark, dict) or not isinstance(mark.get("label"), str)
                        or type(mark.get("frame")) is not int or not 0 <= mark["frame"] < fields["frames"]
                        or (name == "phones" and (type(mark.get("end")) is not int
                            or not mark["frame"] < mark["end"] <= fields["frames"]))):
                    raise ValueError("bad OT1 annotation")
        if fields.get("sampleRange") is not None:
            bounds = fields["sampleRange"]
            if (not isinstance(bounds, list) or len(bounds) != 2 or not all(type(v) in (float, int) for v in bounds)
                    or not 0 <= bounds[0] < bounds[1] < float("inf")):
                raise ValueError("bad sample range")
        if (not isinstance(fields["mapping"], list) or not all(isinstance(p, list) and len(p) == 2
                and all(type(v) in (float, int) for v in p) for p in fields["mapping"])):
            raise ValueError("bad OT1 mapping")
        mapping = Mapping.of(fields["mapping"])
        if abs(mapping.duration*rate-fields["frames"]) > 1.001:
            raise ValueError("bad OT1 duration")
        f.seek(data[0])
        digest = hashlib.sha256()
        left = data[1]
        while left:
            buf = f.read(min(1 << 20, left))
            if not buf:
                raise ValueError("short PCM")
            digest.update(buf)
            left -= len(buf)
        if ot1.version(fields, digest.hexdigest(), cues) != fields.get("exportId"):
            raise ValueError("stale OT1 data")
        return fields
