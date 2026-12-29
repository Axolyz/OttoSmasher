"""S4（规格 16）：YY1-01 becruily 人声轨上的三个拉平参考（「歳納京子！」G♯5、E5、D4），都用“仅元音 + 段内自动”。
流程：还原 S4 对照时的对齐窗口 → 整句采样做语音分析 → 局部采样借用覆盖它的测量 → 拉平。
只核对 S4 写明的数值（原始 MIDI 79.5 ± 0.15，G5 或 G♯5 都可以），其余如实记录。成品默认写到 .cache/compare/s4/ 供本地对比听感。
需要 OTTO_FIXTURES 与 dev-workspace/Models；真实素材不进仓库。"""

from __future__ import annotations

import json
import os
import shutil
import time
from pathlib import Path

import pytest

from real_media import COMPARE, yy1_episode
from test_core_process import CoreProc

FIXTURES = os.environ.get("OTTO_FIXTURES")
MODELS = Path(os.environ.get("OTTO_DEV_MODELS", Path(__file__).resolve().parents[3] / "dev-workspace" / "Models"))
OUT = COMPARE / "s4"
pytestmark = pytest.mark.skipif(not FIXTURES or not (MODELS / "flatten").exists(), reason="needs OTTO_FIXTURES and dev models")

# (参考名, 整句台词区间与对齐文本, 参考成品的外选区)
CASES = [
    ("Gs5", (1302.264, 1303.899, "としのうきょうこ！"), (1303.272, 1303.899)),
    ("E5", (1057.753, 1059.821, "よろしくおねがいします！"), (1058.804, 1059.303)),
    ("D4", (212.375, 216.145, "そういえば あかりのいえにはいるのもひさしぶりだな"), (212.425, 212.845)),
]


def wait(c, jid, timeout=600):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        j = next(x for x in c.call("jobs.list")["r"] if x["id"] == jid)
        if j["status"] not in ("queued", "running"):
            return j
        time.sleep(0.5)
    raise AssertionError("timeout")


def test_s4_flatten_references(tmp_path):
    root = tmp_path / "ws"
    root.mkdir()
    (root / "Models").symlink_to(MODELS)
    ep = yy1_episode(FIXTURES)
    c = CoreProc(root)
    try:
        # S4 数值来自 0420ac18，两侧各扩 0.65 秒。2026-12-21 起新库默认不扩，末尾元音的边界会不同。
        settings = c.call("edits.apply", batch={"ops": [
            {"entity": "setting", "id": key, "version": 0, "fields": {"value": 0.65}}
            for key in ("analysis.tolerance_before", "analysis.tolerance_after")
        ]})
        assert settings["ok"], settings
        sid = c.call("sources.add", paths=[str(ep)])["r"][0]["sourceId"]
        vox = c.call("dev.registerStem", sourceId=sid, path=str(Path(FIXTURES) / "stems" / "YY1-01" / "becruily_deux_Vocals.mp3"))["r"]["assetId"]
        lines, subs = [], []
        for _, (a, b, text), (fa, fb) in CASES:
            s = c.call("samples.create", assetId=vox, start=a, end=b, name=text, nature="speech")["r"]
            r = c.call("segments.add", sourceId=sid, start=a, end=b, text=text)  # 手输台词 = 在文本层加一段（所有者 2026-10-09）
            assert r["ok"], r
            lines.append(s["id"])
            subs.append(c.call("samples.create", assetId=vox, start=fa, end=fb, name=text, nature="speech")["r"]["id"])
        job = c.call("speech.submit", entry="samples", ids=lines)["r"]
        assert wait(c, job["id"])["status"] == "succeeded"
        assert {r["status"] for r in c.call("speech.results", jobId=job["id"])["r"]} == {"ok"}

        OUT.mkdir(parents=True, exist_ok=True)
        report = {}
        for (name, _, (fa, fb)), sub in zip(CASES, subs, strict=True):
            op = c.call("flatten.open", assetId=vox, start=fa, end=fb, entry="single", sampleId=sub)["r"]
            assert op["alignment"] is not None  # 局部采样读覆盖它的那句的音素（音素属于原素材时间线）
            fj = c.call("flatten.submit", token=op["token"], name=op["name"], sampleId=sub, options={"range": "vowels", "target": "auto"})["r"]
            j = wait(c, fj["id"])
            assert j["status"] == "succeeded", (j, c.call("flatten.results", jobId=fj["id"])["r"])
            pid = c.call("flatten.results", jobId=fj["id"])["r"][0]["productId"]
            p = c.call("samples.get", id=pid)["r"]
            a = c.call("assets.get", id=p["asset_id"])["r"]
            # 拉平成品读得到那句的音素（所有者 2026-10-12：音素属于原素材时间线）；「返回原素材」换到它拉平前的人声轨
            pv = c.call("speech.sample", id=pid)["r"]
            assert pv["head"] is not None and pv["head"]["result"]["phones"] and p["back_asset_id"] == vox
            prod = a["production"]
            report[name] = {
                "target": prod["target"]["name"], "originalMidi": round(prod["target"]["originalMidi"], 4),
                "intervals": prod["intervals"], "tags": [t["tag"] for t in p["tags"] if t["tag"].startswith("pitch:")], "nature": p["nature"],
            }
            src = next((root / "Library").rglob(f"{a['id']}.mp3"))
            shutil.copy(src, OUT / f"new_{name}_{prod['target']['name'].replace(chr(0x266F), 's')}.mp3")
            assert p["nature"] == "pitched" and p["name"] == op["name"]
            assert report[name]["tags"] == [f"pitch:{prod['target']['name']}"]
        (OUT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
        # The reference files stay in the fixture directory. Only export new renders.
        for ref in ("flatten_Gs5.mp3", "flatten_E5.mp3", "flatten_D4.mp3"):
            assert (Path(FIXTURES) / "reference" / "YY1-01_flatten" / ref).is_file()
        # S4 写明的唯一数值：「歳納京子！」原始音高约 MIDI 79.5 ± 0.15，G5 或 G♯5 都可接受
        g = report["Gs5"]
        assert abs(g["originalMidi"] - 79.5) <= 0.15, report
        assert g["target"] in ("G5", "G♯5"), report
    finally:
        c.p.stdin.close()
        c.p.wait(timeout=30)
