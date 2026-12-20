"""Reference subtitles (DECISIONS §3). No links to analysis or stored sample fields."""

from __future__ import annotations

import sqlite3
import unicodedata
from pathlib import Path
from typing import Any

from ottosmasher.domain import subtitles
from ottosmasher.store.db import transaction

from . import settings
from .clock import new_id
from .edits import SEGMENT_MAX, ChangeSet
from .errors import CoreError


def _key(stem: str) -> str:
    return unicodedata.normalize("NFC", stem).lower()


def _discover(media: Path, folders: dict[Path, dict[str, Path]]) -> str | None:
    folder = media.parent / "Translations"
    if folder not in folders:
        files: dict[str, Path] = {}
        try:
            for p in sorted(folder.iterdir(), key=lambda f: (f.suffix.lower() != ".srt", f.name)):
                if p.suffix.lower() in (".srt", ".ass") and p.is_file():
                    files.setdefault(_key(p.stem), p)
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise CoreError("subtitle-unreadable", path=str(folder), detail=str(exc)) from None
        folders[folder] = files
    path = folders[folder].get(_key(media.stem))
    return str(path.absolute()) if path else None


def _read(path: str) -> subtitles.ParsedSubtitle:
    suffix = Path(path).suffix.lower()
    if suffix not in (".srt", ".ass"):
        raise CoreError("subtitle-format", format=suffix)
    parsed = subtitles.read(path)
    bad = [str(p["line"]) for p in parsed.problems]
    bad.extend(str(c.line) for c in parsed.cues if not (0 <= c.start < c.end < float("inf")))
    if bad:
        raise CoreError("subtitle-replace-unreadable", n=len(bad), lines=", ".join(bad[:5]))
    parsed.cues = [c for c in parsed.cues if c.text.strip()]
    if not parsed.cues:
        raise CoreError("translation-empty", path=path)
    return parsed


def _source(conn: sqlite3.Connection, sid: str) -> sqlite3.Row:
    row = conn.execute(
        "SELECT s.path AS media, f.path, f.revision, f.manual, "
        "(SELECT count(*) FROM translation_cue WHERE source_id=s.id) AS count "
        "FROM source s LEFT JOIN translation_set f ON f.source_id=s.id WHERE s.id=?", (sid,),
    ).fetchone()
    if not row:
        raise CoreError("source-not-found", id=sid)
    return row


def preview(conn: sqlite3.Connection, source_ids: list[str], paths: dict[str, str] | None = None) -> list[dict[str, Any]]:
    """Resolve automatic associations on demand so a rescan never imports or overwrites data."""
    folders: dict[Path, dict[str, Path]] = {}
    out = []
    for sid in dict.fromkeys(source_ids):
        src = _source(conn, sid)
        row: dict[str, Any] = dict(sourceId=sid, revision=src["revision"], imported=src["count"], importedPath=src["path"])
        try:
            override = paths.get(sid) if paths else None
            manual = bool(override) if override is not None else bool(src["manual"])
            path = (override or src["path"]) if manual else _discover(Path(src["media"]), folders)
            if path:
                path = str(Path(path).absolute())
                row.update(path=path, manual=manual)
                parsed = _read(path)
                row.update(token=parsed.fingerprint, count=len(parsed.cues), example=parsed.cues[0].text)
        except CoreError as exc:
            row["error"] = exc.to_wire()
        out.append(row)
    return out


def apply(conn: sqlite3.Connection, items: list[dict[str, Any]], *, remove: bool = False) -> ChangeSet:
    """Recheck each file and destination revision inside one transaction for the submitted batch."""
    from .text_search import norm

    changes = ChangeSet()
    folders: dict[Path, dict[str, Path]] = {}
    with transaction(conn):
        for item in items:
            sid = item["sourceId"]
            src = _source(conn, sid)
            if src["revision"] != item["revision"] or sid in changes.entities.get("translation", ()):
                raise CoreError("subtitle-preview-stale", id=sid)
            if remove:
                conn.execute("DELETE FROM translation_set WHERE source_id=?", (sid,))
            else:
                path = item["path"]
                if not item["manual"] and path != _discover(Path(src["media"]), folders):
                    raise CoreError("subtitle-preview-stale", id=sid)
                parsed = _read(path)
                if parsed.fingerprint != item["token"]:
                    raise CoreError("subtitle-preview-stale", id=sid)
                conn.execute("DELETE FROM translation_set WHERE source_id=?", (sid,))
                conn.execute("INSERT INTO translation_set(source_id, revision, path, manual) VALUES (?,?,?,?)",
                             (sid, new_id(), path, item["manual"]))
                conn.executemany(
                    'INSERT INTO translation_cue(source_id, ordinal, start, "end", text, norm) VALUES (?,?,?,?,?,?)',
                    ((sid, c.order, c.start, c.end, c.text, norm(c.text)) for c in parsed.cues),
                )
            changes.add("translation", sid)
    return changes


def enabled(conn: sqlite3.Connection, option: str) -> bool:
    return bool(conn.execute("SELECT 1 FROM translation_set LIMIT 1").fetchone()
                and settings.values(conn)[f"subtitle.translation_{option}"])


# Start from sources with imported translations and use the stored normalized cue.
# Both text search paths test the same substring without searching across cue boundaries.
MATCH_SQL = ("SELECT segment_id FROM segment_translation "
             "WHERE source_id IN (SELECT source_id FROM translation_set) AND instr(norm, ?) > 0")


def attach_segments(conn: sqlite3.Connection, rows: list[dict[str, Any]], *, source_id: str | None = None) -> None:
    """A complete transcript or just the returned page of cross-source line hits."""
    by_id = {r["id"]: r for r in rows if r.get("kind", "segment") == "segment"}
    if not by_id or not enabled(conn, "display"):
        return
    if source_id is not None:
        scope, args = "source_id = ?", [source_id]
    else:
        scope, args = f"segment_id IN ({','.join('?' * len(by_id))})", list(by_id)
    for sid, text in conn.execute(
        f"SELECT segment_id, text FROM segment_translation WHERE {scope} ORDER BY start, ordinal", args,
    ):
        by_id[sid].setdefault("translations", []).append(text)


def attach_samples(conn: sqlite3.Connection, rows: list[dict[str, Any]]) -> None:
    """Deduplicate by cue identity across current segments, never by translated text."""
    if not rows or not enabled(conn, "display"):
        return
    by_id = {r["id"]: r for r in rows}
    ids = list(by_id)
    for i in range(0, len(ids), 900):
        batch = ids[i:i + 900]
        for sid, text, _, _ in conn.execute(
            "SELECT DISTINCT s.id, m.text, m.start, m.ordinal FROM sample s JOIN sound_asset a ON a.id=s.asset_id "
            "JOIN segment_translation m ON m.source_id=a.source_id AND m.segment_start<s.tag_judge_end "
            f"AND m.segment_start>s.tag_judge_start-{SEGMENT_MAX + 1e-6} AND m.segment_end>s.tag_judge_start "
            f"WHERE s.id IN ({','.join('?' * len(batch))}) ORDER BY m.start, m.ordinal", batch,
        ):
            by_id[sid].setdefault("translations", []).append(text)
