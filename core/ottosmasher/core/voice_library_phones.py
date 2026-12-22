"""Japanese voice-library keys and grid. Keys are phone sequences, with > marking a transition."""

from __future__ import annotations

import re

from .errors import CoreError

VOWELS = ("a", "i", "u", "e", "o")
ROWS = ("k", "g", "s", "z", "t", "d", "n", "h", "b", "p", "m", "y", "r", "w")
EXTENDED = ("sh", "ch", "ts", "f", "j", "v", *(f"{c}.y" for c in ("k", "g", "n", "h", "b", "p", "m", "r")))
SPECIAL = ("N", "cl")
PALATALS = {f"{c}y": (c, "y") for c in ("k", "g", "n", "h", "b", "p", "m", "r")}
PAUSE = {"pau", "sil", "sp", "br", "breath", "spn", "ap", "asp", ""}


# DECISIONS §13. Keep old keys readable, including their transition forms.
_REMOVED = {"yi", "wu", *(c + "i" for c in PALATALS)}


def removed_target(key: str) -> bool:
    target = key.rpartition(">")[2]
    return target.lower().replace(".", "") in _REMOVED


def grid(custom=()) -> dict:
    """The rows are consonant sounds and clusters, with gaps at removed combinations."""
    def row(c):
        return {"head": c, "cells": [None if removed_target(f"{c}.{v}") else f"{c}.{v}" for v in VOWELS]}

    extra_rows = list(EXTENDED)
    special = list(SPECIAL)
    for key in custom:
        head, dot, vowel = key.rpartition(".")
        if dot and vowel in VOWELS:
            if head not in ROWS and head not in extra_rows:
                extra_rows.append(head)
            continue
        if key not in VOWELS and key not in ROWS and key not in extra_rows and key not in special:
            special.append(key)
    return {"vowels": list(VOWELS), "rows": [row(c) for c in ROWS],
            "extendedRows": [row(c) for c in extra_rows], "extras": special}


def all_pronunciations() -> list[str]:
    layout = grid()
    return [*VOWELS, *(p for row in [*layout["rows"], *layout["extendedRows"]] for p in [row["head"], *row["cells"]] if p), "N"]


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
