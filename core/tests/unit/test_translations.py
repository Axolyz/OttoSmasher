"""Reference translation import and projection on source seconds (DECISIONS §3)."""

from pathlib import Path

import pytest

from conftest import make_source
from ottosmasher.core import text_layer, text_search, translations
from ottosmasher.core.edits import EditService
from ottosmasher.core.errors import CoreError
from ottosmasher.core.samples import SampleService
from ottosmasher.store.db import connect, bundled_migrations, migrate
from test_tracks import asset


def source(db, root, name="Ep"):
    sid = make_source(db, path=str(root / f"{name}.mkv"))
    db.execute("UPDATE source SET duration=100 WHERE id=?", (sid,))
    directory = root / "Translations"
    directory.mkdir(exist_ok=True)
    return sid, directory / f"{name}.srt"


def cue(a, b, text):
    return f"1\n00:00:{a:06.3f} --> 00:00:{b:06.3f}\n{text}\n\n"


def seg(db, sid, a, b, text):
    EditService(db).apply({"ops": [{"entity": "segment", "op": "create", "fields": {
        "source_id": sid, "start": a, "end": b, "text": text, "origin": "subtitle",
    }}]})


def test_translation_live_overlap_dedup_and_search(db, ws, tmp_path):
    sid, path = source(db, tmp_path)
    # Same wording in two different records. Overlap exactly half and just below.
    path.write_text(cue(10.1, 12.1, "大声说，<i>谢谢</i>！") + cue(9.1, 10.099, "邻句")
                    + cue(9.6, 10.6, "谢谢") + cue(11.5, 11.7, "谢谢"), encoding="utf-8-sig")
    seg(db, sid, 10.1, 11.1, "ありがとう")
    seg(db, sid, 11.1, 12.1, "どうも")
    reader = text_search.Reader(ws.dictionary)
    samples = SampleService(db, reader=reader)
    track = asset(db, sid)
    full = samples.create(track, 10, 13, name="x")["id"]
    tiny = samples.create(track, 10.91, 11, name="y")["id"]
    samples.create(track, 12.1, 13, name="z")
    pv = translations.preview(db, [sid])
    assert pv[0]["count"] == 4 and not pv[0]["manual"]
    assert not samples.ids(text="谢谢")
    translations.apply(db, pv)
    db.execute("DELETE FROM segment_search")
    assert set(SampleService(db).ids(text="谢谢")) == {full, tiny}
    assert text_search.search_layer(db, None, "谢谢", source_ids=[])["total"] == 0
    assert text_search.search_layer(db, None, "谢谢", source_ids=[sid])["total"] == 2
    path.unlink()
    line = "大声说，谢谢！"
    lines = text_layer.list_for_source(db, sid)["segments"]
    assert [r["translations"] for r in lines] == [["谢谢", line], [line, "谢谢"]]
    assert samples.get(full)["translations"] == ["谢谢", line, "谢谢"]
    assert samples.rows([tiny])[0]["translations"] == ["谢谢", line]
    assert set(samples.ids(text="大声 说谢")) == {tiny, full}
    assert not samples.ids(text="邻句")
    for display, search in [(True, True), (False, True), (False, False), (True, False)]:
        for key, state in [("display", display), ("search", search)]:
            db.execute("INSERT OR REPLACE INTO setting(key,value,version,updated_at) VALUES (?,?,1,'now')",
                       ("subtitle.translation_" + key, "true" if state else "false"))
        hits = text_search.search_layer(db, reader, "大声说谢")["hits"]
        assert len(hits) == (2 if search else 0)
        assert all(h["match"] == "translation" and ("translations" in h) == display for h in hits)
        assert samples.list(text="谢谢")["total"] == (2 if search else 0)
        assert ("translations" in samples.get(full)) == display
        assert ("translations" in text_layer.list_for_source(db, sid)["segments"][0]) == display
        assert text_search.search_layer(db, reader, "ありがとう")["total"] == 1
    EditService(db).apply({"ops": [{"entity": "segment", "id": lines[0]["id"], "version": 1,
                                   "fields": {"start": 1.0, "end": 2.0}}]})
    assert "translations" not in samples.get(tiny)
    assert samples.get(full)["translations"] == [line, "谢谢"]


def test_manual_ass_missing_and_remove(db, tmp_path):
    sid, path = source(db, tmp_path)
    path.write_text(cue(1, 2, "自动"), encoding="utf-8")
    manual = tmp_path / "manual.ass"
    manual.write_text("[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,{\\i1}（中文）\\Nline\n", encoding="utf-8")
    pv = translations.preview(db, [sid], {sid: str(manual)})
    assert pv[0]["example"] == "（中文）\nline"
    translations.apply(db, pv)
    assert not text_layer.list_for_source(db, sid)["segments"]
    assert translations.preview(db, [sid])[0]["manual"]
    automatic = translations.preview(db, [sid], {sid: ""})
    assert automatic[0]["example"] == "自动"
    manual.unlink()
    missing = translations.preview(db, [sid])
    assert missing[0]["error"]["code"] == "subtitle-missing"
    assert missing[0]["imported"] == 1
    translations.apply(db, automatic)
    with pytest.raises(CoreError, match="subtitle-preview-stale"):
        translations.apply(db, missing, remove=True)
    assert db.execute("SELECT text FROM translation_cue").fetchone()[0] == "自动"
    translations.apply(db, translations.preview(db, [sid]), remove=True)
    assert path.is_file() and not db.execute("SELECT 1 FROM translation_cue").fetchone()


def test_translation_atomic_import(db, tmp_path):
    a, pa = source(db, tmp_path, "A")
    b, pb = source(db, tmp_path, "B")
    for p in [pa, pb]:
        p.write_text(cue(1, 3, "old"), encoding="utf-8")
    translations.apply(db, translations.preview(db, [a, b]))
    pa.write_text(cue(1, 3, "new"), encoding="utf-8")
    pv = translations.preview(db, [a, b])
    for broken in [cue(1, 3, "changed"), "no timing", "", cue(2, 1, "invalid"), cue(1, 2, "a") + "bad block"]:
        pb.write_text(broken, encoding="utf-8")
        with pytest.raises(CoreError):
            translations.apply(db, pv)
        assert [r[0] for r in db.execute("SELECT text FROM translation_cue")] == ["old", "old"]
    assert translations.preview(db, [b])[0]["error"]["code"] == "subtitle-replace-unreadable"


def test_upgrade_preserves_existing_rows(tmp_path: Path):
    conn = connect(tmp_path / "before.sqlite3")
    try:
        migrate(conn, tmp_path, bundled_migrations()[:27])
        sid, _ = source(conn, tmp_path)
        seg(conn, sid, 1, 2, "元の台詞")
        sample_id = SampleService(conn).insert_checked(asset(conn, sid), 1, 2, name="old")
        before = tuple(conn.execute("SELECT * FROM sample WHERE id=?", (sample_id,)).fetchone())
        report = migrate(conn, tmp_path)
        assert report.backup.is_file()
        assert tuple(conn.execute("SELECT * FROM sample WHERE id=?", (sample_id,)).fetchone()) == before
        assert text_layer.list_for_source(conn, sid)["segments"][0]["text"] == "元の台詞"
        assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    finally:
        conn.close()
