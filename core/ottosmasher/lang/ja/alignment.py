"""日语分析用的模型、辞典和音素规则。这里不读资料库，也不决定音素归属。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ...core.errors import CoreError
from ...models import domino, registry
from .. import AlignmentRuntime
from . import dictionary, frontend, openjtalk


def versions(models: Path, support: Path, dictionaries: Path, compiled: str | None) -> dict[str, Any]:
    _, sha = registry.locate(domino.MODEL_ID, domino.MODEL_FILE, models, support)
    return {
        "dictionary": dictionary.version_of(compiled),
        "dictionaryPath": str(dictionaries / compiled) if compiled else None,
        "frontend": f"{frontend.FRONTEND_VERSION}+{openjtalk.TSQYOMI_VERSION}+pyopenjtalk-plus {openjtalk.PYOPENJTALK_VERSION}",
        "model": {"id": domino.MODEL_ID, "sha256": sha, "decoder": domino.DECODER_VERSION},
    }


def open_alignment(params: dict[str, Any], device: Any) -> AlignmentRuntime:
    from ...jobs.speech import align_item
    from ...models.onnx import create_session
    from .runtime import JaRuntime

    models, support = Path(params["models_dir"]), Path(params["support_dir"])
    d = params["dictionary"]
    rt = JaRuntime(models, support, device, Path(d["path"]) if d.get("path") else None, d["version"])
    path, sha = registry.locate(domino.MODEL_ID, domino.MODEL_FILE, models, support)
    expected = params["versions"]["model"]["sha256"]
    if sha != expected:
        raise CoreError("model-sha-mismatch", model=domino.MODEL_ID, path=str(path), expected=expected, got=sha)
    aligner = domino.Aligner(create_session(domino.MODEL_ID, path, sha, device))

    def align(item: dict[str, Any], front: Any, cache: Path) -> dict[str, Any]:
        return align_item(item, lambda _: front, aligner, cache=cache)

    return AlignmentRuntime(rt.analyze, align, [rt.session, aligner.session], frozenset({"pau"}))
