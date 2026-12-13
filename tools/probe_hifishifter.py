"""Generate disposable S0 recordings and REAPERMedia payloads, without touching the clipboard.

Run with tools/uv run python tools/probe_hifishifter.py. Timings are WAV-local,
in frames at 48 kHz. The probe never reads a workspace or modifies user audio.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from uuid import uuid4

import numpy as np

from ottosmasher.domain import reaper
from ottosmasher.media import wavfile

RATE = 48000
# Lead and sustained tone lengths in milliseconds, tone frequency in Hz.
CASES = ((40, 560, 220), (80, 440, 330), (120, 320, 440))


def recording(lead: int, tail: int, hz: int) -> np.ndarray:
    # Quiet deterministic "consonant", then a distinct tone. Short fades avoid clicks.
    noise = np.random.default_rng(hz).uniform(-0.045, 0.045, lead)
    tone = 0.24 * np.sin(2 * np.pi * hz * np.arange(tail) / RATE)
    sound = np.concatenate((noise, tone))
    sound[:240] *= np.linspace(0, 1, 240)
    sound[-240:] *= np.linspace(1, 0, 240)
    return sound.astype(np.float32)[:, None]


def takes(items: list[reaper.Item], *, markers: bool) -> bytes:
    # One item, three takes. Keep the normal Otto batch handoff entirely separate.
    lines = []
    for i, item in enumerate(items):
        block = reaper.item_lines(item)
        if i:
            lines.append("TAKE")
            start = next(j for j, line in enumerate(block) if line.startswith("NAME "))
            block = block[start:]
        lines.extend(line for line in block[:-1] if markers or not line.startswith("SM "))
    return ("\0".join([*lines, ">"]) + "\0\0").encode()


def generate(folder: Path) -> None:
    folder = folder.resolve()
    folder.mkdir(parents=True, exist_ok=False)
    onset = max(lead for lead, _, _ in CASES) * RATE // 1000
    length = onset + max(tail for _, tail, _ in CASES) * RATE // 1000
    aligned = []
    manifest = []
    for lead_ms, tail_ms, hz in CASES:
        lead, tail = lead_ms * RATE // 1000, tail_ms * RATE // 1000
        name = f"ka-{lead_ms}-{hz}"
        pcm = recording(lead, tail, hz)
        left = onset - lead
        padded = np.zeros((length, 1), np.float32)
        padded[left:left + len(pcm)] = pcm
        for suffix, data, snap in (("", pcm, lead), ("-aligned", padded, onset)):
            path = folder / f"{name}{suffix}.wav"
            wavfile.save_wav24(path, data, RATE)
            item = reaper.Item(0, snap / RATE, len(data) / RATE, 0.5, path.stem,
                               reaper.onset_markers([snap], len(data), RATE), str(path))
            if suffix:
                aligned.append(item)
            else:
                (folder / f"{name}.bin").write_bytes(reaper.clipboard([item]).encode())
                (folder / f"{name}-clean.bin").write_bytes(takes([item], markers=False))
        manifest.append(dict(name=name, hz=hz, onsetFrame=lead, frames=len(pcm), padLeft=left,
                             padRight=length-left-len(pcm)))
    for markers in (True, False):
        path = folder / ("takes-marked.bin" if markers else "takes.bin")
        path.write_bytes(takes(aligned, markers=markers))
    (folder / "expected.json").write_text(json.dumps(dict(rate=RATE, alignedOnsetFrame=onset,
        alignedFrames=length, clips=manifest), indent=2) + "\n", encoding="utf-8")


def verify(folder: Path) -> None:
    """Check complete exported audio, not just the project's clip metadata.

    See docs/history/hifishifter-s0.md for the timeline and export names.
    """
    expected = json.loads((folder / "expected.json").read_text(encoding="utf-8"))
    rate = expected["rate"]
    clips = expected["clips"]
    onset = expected["alignedOnsetFrame"]
    length = expected["alignedFrames"]
    originals = []
    aligned = []
    for clip in clips:
        pcm, sr = wavfile.load_wav24(folder / (clip["name"] + ".wav"))
        if sr != rate or len(pcm) != clip["frames"]:
            raise ValueError(clip["name"])
        left = onset - clip["onsetFrame"]
        originals.append(pcm)
        aligned.append(np.pad(pcm, ((left, length - left - len(pcm)), (0, 0))))

    def check(label: str, start: int, reference: np.ndarray) -> None:
        data, sr = wavfile.load_wav_f32(folder / f"{label}.wav")
        if sr != rate or data.shape[1] != 2:
            raise ValueError(f"{label}: expected stereo at {rate} Hz")
        segment = data[start:start + len(reference)]
        np.testing.assert_array_equal(segment, np.repeat(reference, 2, axis=1), err_msg=label)
        print(f"{label} @ {start}: {len(reference)} identical frames per channel")

    for label, reference in zip("ABC", aligned, strict=True):
        check(label, 4 * rate, originals[1])
        check(label, 5 * rate, reference)
    check("drag", 0, originals[0])
    check("snap", 3 * rate - onset, aligned[1])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", type=Path, metavar="DIRECTORY")
    args = parser.parse_args()
    if args.verify:
        verify(args.verify)
    else:
        output = Path(__file__).resolve().parents[1] / ".cache" / "s0" / uuid4().hex[:8]
        generate(output)
        print(output)
