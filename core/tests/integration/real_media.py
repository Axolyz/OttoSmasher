"""Paths for opt-in media tests. A mounted episode can be used in place."""
import os
from pathlib import Path

COMPARE = Path(os.environ.get("OTTO_REAL_OUT") or Path(__file__).resolve().parents[3] / ".cache" / "compare")


def yy1_episode(fixtures: str | Path) -> Path:
    if path := os.environ.get("OTTO_YY1_EPISODE"):
        return Path(path).absolute()
    return Path(fixtures) / "episodes" / "YY1-01" / "[VCB-Studio] Yuru Yuri [01][Ma10p_1080p][x265_flac].mkv"
