"""YY1-01 十句实声对照。直接引用人声轨，无需整集视频。"""
import json

from pathlib import Path

from test_real_search import CoreProc, FIXTURES, LINES, MODELS, OUT, pytestmark, search, wait  # noqa: F401


def test_target_rhythm(tmp_path):
    root = tmp_path / "ws"
    root.mkdir()
    (root / "Models").symlink_to(MODELS)
    c = CoreProc(root)
    OUT.mkdir(parents=True, exist_ok=True)
    report = {}
    try:
        src = Path(FIXTURES) / "stems/YY1-01/hyperacev2_vocals.mp3"
        source = c.call("sources.add", paths=[str(src)])["r"][0]
        vox = source["assets"][0]["assetId"]
        ids = []
        for a, b, text in LINES:
            s = c.call("samples.create", assetId=vox, start=a - 0.1, end=b + 0.1, name=text, nature="speech")["r"]
            assert c.call("segments.add", sourceId=source["sourceId"], start=a, end=b, text=text)["ok"]
            ids.append(s["id"])
        for cmd, params in [("speech.submit", dict(entry="samples", ids=ids)), ("search.prepare", dict(mode="speech", scope={}))]:
            assert wait(c, c.call(cmd, **params)["r"]["id"])["status"] == "succeeded"

        for bpm, strategy in [(180, "strict"), (180, "rank"), (None, "rank"), (170, "rank")]:
            assert c.call("rhythm.setBpm", bpm=bpm)["ok"]
            query = dict(blocks=[{"note": [0, 0.5]}, {"note": [1, 1.5]}, {"note": [1.5, 2]}], strategy=strategy, edge="tail")
            if bpm == 170:
                # 实际 2:1 骨架，故意画成 19:11。严格不匹配，相似模式须精确贴回查询。
                query["blocks"][1]["note"] = [0.95, 1.45]
            stats, rows, rid = search(c, "search.speech", query=query, scope={})
            key = f"{strategy}-{bpm}"
            report[key] = dict(stats=stats, hits=[dict(line=ids.index(r["sampleId"])+1, first=h["first"], score=h["score"], **h["evidence"])
                                                   for r in rows for h in r["hits"]])
            assert stats["searched"] == 10 and rows
            if bpm == 170:
                ev = rows[0]["hits"][0]["evidence"]
                assert not ev["strict"] and ev["targetBeats"] == [0, .95, 1.5]
                assert 0 < ev["meanDeviation"] <= .10 and 0 < ev["maxDeviation"] <= .20
            exp = c.call("audio.export", dragOut=True, target=dict(kind="hit", resultId=rid, rank=rows[0]["rank"], index=0, version="stretched"), words={"stretch": "stretch"})
            assert exp["ok"], exp
            report[key]["wav"] = exp["r"]["path"]
    finally:
        (OUT / "target.json").write_text(json.dumps(report, indent=2))
        c.p.stdin.close()
        c.p.wait(timeout=30)
