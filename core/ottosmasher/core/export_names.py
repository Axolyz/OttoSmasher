"""Display fields never participate in OT1 identity."""

from ..domain import filename, naming
from ..domain.mapping import Mapping
from . import units
from .json_codec import loads
from .samples import source_display_name


def seconds(value):
    return f"{value:.3f}".rstrip("0").rstrip(".") or "0"


def selection(name, start, end, full, fragment):
    if not full or (abs(start-full[0]) < 0.0001 and abs(end-full[1]) < 0.0001):
        return name
    if fragment:
        return fragment if fragment == name else fragment + "__" + name
    return f"{name}_{seconds(max(0, start-full[0]))}-{seconds(end-full[0])}s"


def describe(conn, asset, context, mapping: Mapping, *, content: str, processing: str,
             track: str, version: str) -> tuple[filename.ExportNameParts, str]:
    start, end = mapping.source_start, mapping.source_end
    src = asset["source_id"]
    row = conn.execute("SELECT work,episode,path FROM source WHERE id=?", (src,)).fetchone()
    source = source_display_name(*row) if row else ""
    segments = conn.execute(
        'SELECT id, start, "end", text, speakers, speakers_withheld, speaker_edited FROM text_segment '
        'WHERE source_id=? AND deleted=0 AND start<? AND "end">? ORDER BY start', (src, end, start)).fetchall()
    people = {person for s in segments if not s["speakers_withheld"] or s["speaker_edited"]
              for person in loads(s["speakers"]) if person}
    person = next(iter(people)) if len(people) == 1 else ""
    if context.get("name"):
        fragment = ""
        if len(segments) == 1 and units.voiced(asset):
            seg = segments[0]
            uid = units.linked_id(conn, seg["id"], units.base_of(asset))
            run = units.usable_run(conn, uid, seg)
            if run:
                data = loads(run["result"]) or {}
                selected = naming.partial_fragment(data.get("phones") or [], data.get("words") or [],
                                                   data.get("morae") or [], start, end)
                if selected:
                    fragment = seg["text"] if selected[1] else selected[0]
        full = context.get("sampleRange")
        if full:
            base = Mapping.of(asset["mapping"])
            bounds = [base.to_local(min(base.source_end, max(base.source_start, t))) for t in full]
            content = selection(context["name"], base.to_local(start), base.to_local(end), bounds, fragment)
        else:
            content = context["name"]
    if processing.startswith(track + "-"):
        track = ""
    # Both endpoints already use the source clock even if a caller supplies a fallback label.
    return filename.ExportNameParts(content, track, source, src, start, end, version, processing), person
