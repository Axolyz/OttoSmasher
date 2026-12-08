"""Exercise all four handoffs using synthetic audio and the real job worker."""

import csv
import json
import shutil
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

import numpy as np
import pytest
from scipy.io import wavfile

from ottosmasher.core import assets
from ottosmasher.core.errors import CoreError
from ottosmasher.core.sources import SourceService
from ottosmasher.core.voicebank_exports import VoicebankExportService
from ottosmasher.jobs.voicebank_export import JOB_KIND, RATE, export_issues, publish, run_job
from ottosmasher.media import peaks

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not on PATH")


@pytest.fixture
def params(tmp_path):
    source = tmp_path / "日语角色.wav"
    signal = np.rint(np.sin(np.arange(96_000) / 40.0) * 12_000).astype(np.int16)
    signal[12001:14400] = 0
    signal[43200:48000] = np.random.default_rng(42).integers(-1800, 1800, 4800, dtype=np.int16)
    signal[48000:50404] = 0
    wavfile.write(source, 48_000, np.stack((signal, signal), axis=1))
    stat = source.stat()
    audio = {
        "ref": {"path": str(source), "ordinal": 0, "sample_rate": 48_000, "channels": 2,
                "codec": "pcm_s16le", "format_name": "wav"},
        "snapshot": {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns},
        "a": 12001, "b": 50404, "assetStart": 12001 / 48_000, "assetEnd": 50404 / 48_000,
        "mapping": [[0.0, 1.0], [38403 / 48_000, 1.8]],
    }
    items = [
        {
            "id": f"item-{n}", "sampleId": f"sample-{n}", "sourceId": f"episode-{n}",
            "assetId": str(n), "start": audio["assetStart"], "end": audio["assetEnd"],
            "sourceRange": [1.0, 1.8], "audio": audio, "speaker": "結衣",
            "text": "か", "phones": [
                {"label": "k", "start": .3, "end": .4}, {"label": "a", "start": .4, "end": .9},
                {"label": "br", "start": .9, "end": 1.0},
            ],
            "registerId": "low" if n == 1 else "high", "alias": "か",
            "oto": {"offset": 20, "consonant": 200, "cutoff": -700, "preutter": 80, "overlap": 15},
        }
        for n in range(1, 4)
    ]
    return {
        "name": "結衣", "cache": str(tmp_path / "cache"), "items": items,
        "projectId": "demo", "version": 1, "scope": {"sourceId": "test-source"}, "partial": False,
        "registers": [
            {"id": "low", "captureMidi": 57, "minMidi": 24, "maxMidi": 59},
            {"id": "high", "captureMidi": 64, "minMidi": 60, "maxMidi": 96},
        ],
    }


def _run(params, tmp_path, target):
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    ctx = SimpleNamespace(job_dir=job_dir, progress=lambda *_: None, emit=lambda _: None)
    result = run_job({**params, "target": target}, ctx)
    output = tmp_path / "output"
    assert not output.exists()
    publish(job_dir, output, result)
    assert result == {"path": str(output), "target": target, "count": len(params["items"])}
    assert not (job_dir / "voicebank").exists()
    return output


def test_utau_registers_oto_and_zip(params, tmp_path):
    params["items"].pop()
    out = _run(params, tmp_path, "utau")
    assert "name=結衣" in (out / "character.txt").read_text(encoding="utf-8")
    table = (out / "prefix.map").read_text()
    assert "B3\t\t_A3\n" in table
    assert "C4\t\t_E4\n" in table
    oto = (out / "E4" / "oto.ini").read_text(encoding="utf-8")
    assert oto == "clip_000002.wav=か_E4,20.000,200.000,-700.000,80.000,15.000\n"
    with ZipFile(out / "voicebank.zip") as archive:
        assert archive.testzip() is None
        assert any(name.endswith("/E4/oto.ini") for name in archive.namelist())
        assert not any(name.endswith("voicebank.zip") for name in archive.namelist())


def test_gpt_relative_per_role_manifest(params, tmp_path):
    params["items"][2] = {**params["items"][2], "speaker": "京子"}
    out = _run(params, tmp_path, "gpt-sovits")
    lists = sorted(out.glob("*/annotation.list"))
    assert len(lists) == 2
    names = set()
    for annotation in lists:
        for line in annotation.read_text(encoding="utf-8").splitlines():
            path, speaker, lang, text = line.split("|")
            assert not Path(path).is_absolute()
            assert (annotation.parent / path).is_file()
            assert (speaker, lang, text) == (annotation.parent.name, "ja", "か")
            names.add(Path(path).name)
    assert len(names) == 3


def test_svc_dataset_raw_pcm_and_dynamics(params, tmp_path):
    out = _run(params, tmp_path, "so-vits-svc")
    waves = sorted((out / "dataset_raw").glob("*/*.wav"))
    assert len(waves) == 3
    rate, pcm = wavfile.read(waves[0])
    assert rate == RATE and pcm.dtype == np.int16 and pcm.ndim == 1
    assert len(pcm) == round(38403 * RATE / 48_000)
    assert np.max(np.abs(pcm)) < 13000
    assert not list((out / "dataset_raw").rglob("*.json"))


def test_diffsinger_alignment_covers_wave_and_holds_out_whole_episode(params, tmp_path):
    params["items"][2]["sourceId"] = params["items"][1]["sourceId"]
    out = _run(params, tmp_path, "diffsinger")
    spec = json.loads((out / "datasets.yaml").read_text())
    [dataset] = spec["datasets"]
    assert dataset["language"] == "ja"
    assert dataset["test_prefixes"] == ["clip_000001"]
    assert (out / spec["dictionaries"]["ja"]).read_text() == "a\ta\nk\tk\n"
    data_folder = out / dataset["raw_data_dir"]
    with (data_folder / "transcriptions.csv").open() as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 3
    for row in rows:
        rate, pcm = wavfile.read(data_folder / "wavs" / (row["name"] + ".wav"))
        assert row["ph_seq"] == "SP k a AP SP"
        assert sum(map(float, row["ph_dur"].split())) == pytest.approx(len(pcm) / rate, abs=1e-8)
        lab = (data_folder / "wavs" / (row["name"] + ".lab")).read_text().splitlines()
        assert int(lab[-1].split()[1]) == round(len(pcm) * 10_000_000 / rate)
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["projectId"] == "demo" and manifest["projectVersion"] == 1
    assert manifest["scope"] == {"sourceId": "test-source"}
    assert [clip["split"] for clip in manifest["items"]] == ["validation", "train", "train"]
    assert manifest["items"][0]["mapping"][-1] == [len(pcm) / rate, 1.8]
    assert manifest["phonemeCoverage"][dataset["speaker"]] == {
        "splitPolicy": "source", "trainClips": 2, "validationClips": 1,
        "trainingPhones": {"SP": 4, "k": 2, "a": 2, "AP": 2},
        "validationPhones": {"SP": 2, "k": 1, "a": 1, "AP": 1}, "missingFromTraining": [],
    }


def test_diffsinger_manual_split_checks_both_splits_across_roles(params, tmp_path):
    first, second, third = params["items"]
    first["validation"] = False
    second["validation"] = None
    third.update(speaker="京子", validation=True)
    out = _run(params, tmp_path, "diffsinger")
    datasets = json.loads((out / "datasets.yaml").read_text())["datasets"]
    assert [d["test_prefixes"] for d in datasets] == [["clip_000003"], []]
    manifest = json.loads((out / "manifest.json").read_text())
    assert [clip["split"] for clip in manifest["items"]] == ["train", "train", "validation"]
    coverage = list(manifest["phonemeCoverage"].values())
    assert [x["splitPolicy"] for x in coverage] == ["manual", "manual"]
    assert [(x["trainClips"], x["validationClips"]) for x in coverage] == [(0, 1), (2, 0)]


def test_diffsinger_automatic_clips_follow_explicit_held_out_source(params, tmp_path):
    first, second, third = params["items"]
    first["validation"] = True
    second.update(sourceId=first["sourceId"], speaker="京子")
    third["validation"] = False
    out = _run(params, tmp_path, "diffsinger")
    manifest = json.loads((out / "manifest.json").read_text())
    assert [clip["split"] for clip in manifest["items"]] == ["validation", "validation", "train"]


@pytest.mark.parametrize(("validation", "reason"), [
    (True, "diffsinger-training-required"),
    (False, "diffsinger-validation-required"),
])
def test_diffsinger_blocks_an_empty_split(params, tmp_path, validation, reason):
    for item in params["items"]:
        item["validation"] = validation
    ctx = SimpleNamespace(job_dir=tmp_path / "job", progress=lambda *_: None)
    with pytest.raises(CoreError) as exc:
        run_job({**params, "target": "diffsinger"}, ctx)
    assert exc.value.args_["reason"] == reason
    assert not ctx.job_dir.exists()


def test_invalid_metadata_does_not_leave_a_package(params, tmp_path):
    params["items"][0]["text"] = "a|b"
    ctx = SimpleNamespace(job_dir=tmp_path / "job", progress=lambda *_: None)
    with pytest.raises(CoreError) as exc:
        run_job({**params, "target": "gpt-sovits"}, ctx)
    assert exc.value.args_ == {"id": "item-1", "reason": "gpt-text"}
    assert not ctx.job_dir.exists()


def test_export_preflight_identifies_each_item_with_invalid_metadata(params):
    params["items"][0]["text"] = "a|b"
    params["items"][1]["text"] = "a\nb"
    params["items"][2]["speaker"] = " "
    assert [issue.args_ for issue in export_issues({**params, "target": "gpt-sovits"})] == [
        {"id": "item-1", "reason": "gpt-text"},
        {"id": "item-2", "reason": "gpt-text"},
        {"id": "item-3", "reason": "speaker-required"},
    ]


@pytest.mark.parametrize(("missing_sp", "missing_ap", "reason"), [
    (True, True, "diffsinger-silence-and-breath-required"),
    (True, False, "diffsinger-silence-required"),
    (False, True, "diffsinger-breath-required"),
])
def test_diffsinger_requires_breath_and_silence_for_native_binarization(params, tmp_path, missing_sp, missing_ap, reason):
    for item in params["items"]:
        phones = item["phones"]
        if missing_ap:
            phones.pop()
        if missing_sp:
            phones[0]["start"] = item["start"]
            phones[-1]["end"] = item["end"]
    ctx = SimpleNamespace(job_dir=tmp_path / "job", progress=lambda *_: None)
    with pytest.raises(CoreError) as exc:
        run_job({**params, "target": "diffsinger"}, ctx)
    assert exc.value.args_["reason"] == reason
    assert not ctx.job_dir.exists()


def test_cancelled_worker_never_publishes_staged_package(params, db, ws):
    from test_scheduler import Harness

    harness = Harness(db, ws)
    VoicebankExportService(db, ws, harness.s, projects=None)
    # Keep the worker busy after its first stage file so cancellation is observed before adoption.
    params["items"] = params["items"] * 20
    job = harness.s.submit(JOB_KIND, {**params, "target": "so-vits-svc"})
    stage = ws.jobs / job["id"] / "voicebank"
    try:
        harness.pump_until(lambda: any(stage.glob("dataset_raw/*/*.wav")))
        harness.s.cancel(job["id"])
        harness.wait_status(job["id"], "cancelled")
        assert harness.s.summary(job["id"])["result"] is None
        assert not stage.exists()
        assert not (ws.library / "Exports" / "Voicebanks").exists()
    finally:
        harness.cleanup()


def test_retry_keeps_frozen_review_when_project_changes(params, db, ws, monkeypatch):
    from test_scheduler import Harness

    source = params["items"][0]["audio"]["ref"]["path"]
    monkeypatch.setattr(peaks, "_low_priority", lambda: {})
    [added] = SourceService(db, workspace_root=ws.root).add([source])
    source_id = added["sourceId"]
    [asset] = assets.list_for_source(db, source_id)
    clips = [{**item, "assetId": asset["id"], "sourceId": source_id,
              "excluded": False, "stale": False, "approvals": {"gpt-sovits": {"actor": "desktop"}}}
             for item in params["items"]]
    project = {"id": "project", "version": 1, "kind": "corpus", "name": "Test", "registers": [],
               "clips": clips, "scope": {"sourceId": source_id}}
    projects = SimpleNamespace(get=lambda _: project, verify_item=lambda _: None)
    harness = Harness(db, ws)
    service = VoicebankExportService(db, ws, harness.s, projects)
    args = {"id": "project", "version": 1, "target": "gpt-sovits"}
    try:
        preview = service.preview(args)
        assert not preview["blockers"] and preview["count"] == 3
        with pytest.raises(CoreError) as exc:
            service.submit({**args, "token": "wrong"})
        assert exc.value.args_["reason"] == "stale-preview"
        job = service.submit({**args, "token": preview["token"]})
        harness.s.cancel(job["id"])
        harness.wait_status(job["id"], "cancelled")
        assert [row["status"] for row in service.results(job["id"])] == ["queued"] * 3
        project["version"] = 2
        clips[0]["text"] = "revised"
        job = harness.s.retry(job["id"])
        harness.wait_status(job["id"], "succeeded")
        output = Path(harness.s.summary(job["id"])["result"]["path"])
        assert len(list(output.rglob("*.wav"))) == 3
        assert output.parent == ws.library / "Exports" / "Voicebanks"
        manifest = json.loads((output / "manifest.json").read_text())
        assert manifest["projectVersion"] == 1 and manifest["items"][0]["text"] == "か"
        assert [row["status"] for row in service.results(job["id"])] == ["ok"] * 3
    finally:
        harness.cleanup()


def test_failed_export_records_each_clip_without_publishing_partial_pack(params, db, ws):
    from test_scheduler import Harness

    harness = Harness(db, ws)
    service = VoicebankExportService(db, ws, harness.s, projects=None)
    damaged = params["items"][1]
    damaged["audio"] = {**damaged["audio"], "snapshot": {"size": -1, "mtime_ns": 0}}
    job = harness.s.submit(JOB_KIND, {**params, "target": "gpt-sovits"})
    harness.s.add_items(job["id"], [(item["id"], "queued") for item in params["items"]])
    try:
        harness.wait_status(job["id"], "failed")
        rows = service.results(job["id"])
        assert [(row["id"], row["status"]) for row in rows] == [
            ("item-1", "ok"), ("item-2", "failed"), ("item-3", "ok"),
        ]
        assert rows[1]["error"]["code"] == "source-changed"
        assert not (ws.library / "Exports" / "Voicebanks").exists()
        assert not (ws.jobs / job["id"] / "voicebank").exists()
    finally:
        harness.cleanup()
