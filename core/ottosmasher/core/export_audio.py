"""Assemble OT1 metadata from existing measurements. Never schedule analysis."""
from __future__ import annotations

from ..algo import rhythm
from ..domain.mapping import Mapping
from . import units
from .json_codec import loads


def annotations(conn, asset, sid, mapping, rate, frames, speech):
    """Convert annotation positions to final file frames, retaining cropped phone bounds."""
    phones, onsets = [], []
    lo, hi = mapping.source_start, mapping.source_end
    groups = []
    if sid and speech and conn.execute("SELECT 1 FROM active_sample WHERE id=?", (sid,)).fetchone():
        view = speech.sample_view(sid)
        head = view.get("head")
        if head and not view.get("blocked") and head.get("status") == "ok" and head.get("result"):
            row = conn.execute("SELECT rhythm FROM sample WHERE id=?", (sid,)).fetchone()
            manual = rhythm.validate_params(loads(row[0]) if row[0] else {})["manual"]
            splits = manual["splits"] if manual["run"] == head["runId"] else []
            groups.append((head["result"], Mapping.of(asset["mapping"]), splits))
    elif units.voiced(asset):
        for run in units.current(conn, units.base_of(asset), lo, hi):
            groups.append((loads(run["result"]), None, []))

    def frame(t):
        return min(frames, max(0, round(mapping.to_local(min(hi, max(lo, t))) * rate)))

    for result, local, splits in groups:
        def source(t):
            return local.to_source(min(local.duration, max(0, t))) if local else t

        seq = []
        for p in result["phones"]:
            a, b = source(p["start"]), source(p["end"])
            eff = p.get("eff")
            seq.append(rhythm.Phone(p["label"], a, b, p.get("mora"), eff=tuple(map(source, eff)) if eff else None))
            if a < hi and b > lo and frame(b) > frame(a):
                phones.append(dict(label=p["label"], frame=frame(a), end=frame(b), clipped=a < lo))
        morae = result.get("morae") or []
        for block in rhythm.group_blocks(seq, splits):
            if lo <= block.onset < hi and frame(block.onset) < frames:
                m = seq[block.members[0]].mora
                text = morae[m] if isinstance(m, int) and 0 <= m < len(morae) else block.vowel or ""
                onsets.append(dict(label=text, frame=frame(block.onset)))
    return dict(phones=phones, onsets=onsets)
