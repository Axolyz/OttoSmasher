"""Japanese voice-library keys and grid. Keys are phone sequences, with > marking a transition."""

from __future__ import annotations

import re

from .errors import CoreError

VOWELS = ("a", "i", "u", "e", "o")
ROWS = {
    "k": "k.i k.u k.e k.o", "g": "g.i g.u g.e g.o",
    "s": "sh.i s.u s.e s.o", "z": "j.i z.u z.e z.o",
    "t": "ch.i ts.u t.e t.o", "d": "- - d.e d.o",
    "n": "n.i n.u n.e n.o", "h": "h.i f.u h.e h.o",
    "b": "b.i b.u b.e b.o", "p": "p.i p.u p.e p.o",
    "m": "m.i m.u m.e m.o", "y": "- y.u - y.o",
    "r": "r.i r.u r.e r.o", "w": "- - - -",
}
EXTRAS = ("N", "cl", "sh", "ch", "ts", "f", "j",
          *(f"{c}.y.{v}" for c in ("k", "g", "n", "h", "b", "p", "m", "r") for v in ("a", "u", "o")),
          *(f"{c}.{v}" for c in ("sh", "ch", "j") for v in ("a", "u", "o")), "ts.a", "ts.i", "ts.e", "ts.o")
PALATALS = {f"{c}y": (c, "y") for c in ("k", "g", "n", "h", "b", "p", "m", "r")}
PAUSE = {"pau", "sil", "sp", "br", "breath", "spn", "ap", "asp", ""}


def grid() -> dict:
    return {"vowels": list(VOWELS), "rows": [
        {"head": c, "cells": [f"{c}.a", *(p if p != "-" else None for p in tail.split())]}
        for c, tail in ROWS.items()
    ], "extras": list(EXTRAS)}


def all_pronunciations() -> list[str]:
    return [*VOWELS, *(p for row in grid()["rows"] for p in [row["head"], *row["cells"]] if p), *EXTRAS]


def normalize(phone: str) -> tuple[str, ...]:
    if phone == "N":
        return ("N",)
    label = phone.lower()
    return PALATALS.get(label, ("cl" if label == "q" else label,))


def split(key: str) -> tuple[tuple[str, ...], str | None]:
    if not re.fullmatch(r"(?:[aiueo]>)?[a-zA-Z]{1,12}(?:\.[a-zA-Z]{1,12}){0,3}", key):
        raise CoreError("voice-library-invalid", reason="entry")
    front, arrow, tail = key.partition(">")
    return tuple(phone for part in (tail if arrow else front).split(".") for phone in normalize(part)), front if arrow else None
