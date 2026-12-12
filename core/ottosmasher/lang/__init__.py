"""采样语言的插拔点（规格 08 §8.9、04 §4.9；ARCHITECTURE §8）。

语言是数据属性（采样、字幕、对齐文本、测量输入都记语言，默认 ``ja``）；分析、检索、命名按语言取这里登记的实现。
本轮只登记日语；中文、英文的前端与对齐模型由所有者另行定型。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..core.errors import CoreError
from ..domain.phonemes import canonical_result

JAPANESE = "ja"
DEFAULT_LANGUAGE = JAPANESE


@dataclass(frozen=True)
class AlignmentRuntime:
    """一个任务只开一次。前端结果由本语言解释，输出音素使用窗口所在音轨的局部秒。"""

    analyze: Callable[[str], Any]
    align_item: Callable[[dict[str, Any], Any, Path], dict[str, Any]]
    sessions: list[Any]
    pauses: frozenset[str]

    def align(self, item: dict[str, Any], front: Any, cache: Path) -> dict[str, Any]:
        return canonical_result(self.align_item(item, front, cache), self.pauses)


@dataclass(frozen=True)
class LanguageProfile:
    code: str
    normalize: Callable[[str], str]  # 规范化（停顿标点 → 停顿、其余标点符号去掉；位置对照见各语言前端）
    analyze: Callable[..., Any]  # (文本, g2p, versions) -> FrontendResult
    split_syllables: Callable[[str], list[str]]  # mora / 音节切分
    core_phonemes: frozenset[str]  # 音块核心（也是 mora 的核）
    aligner: str  # 对齐模型的身份（写进测量）
    alignment_versions: Callable[[Path, Path, Path, str | None], dict[str, Any]]
    open_alignment: Callable[[dict[str, Any], Any], AlignmentRuntime]
    effective_labels: frozenset[str]
    onset_strengths: Callable[..., list[float | None]]


def _ja() -> LanguageProfile:
    from ..algo import speech
    from ..models import domino
    from .ja import alignment, frontend

    return LanguageProfile(
        code=JAPANESE, normalize=frontend.normalize, analyze=frontend.analyze, split_syllables=frontend.split_mora,
        core_phonemes=frontend.CORE, aligner=domino.DECODER_VERSION, alignment_versions=alignment.versions,
        open_alignment=alignment.open_alignment, effective_labels=frozenset(speech.EFFECTIVE_LABELS),
        onset_strengths=speech.onset_strengths,
    )


_FACTORIES: dict[str, Callable[[], LanguageProfile]] = {JAPANESE: _ja}
_cache: dict[str, LanguageProfile] = {}


def get(code: str | None) -> LanguageProfile:
    code = code or DEFAULT_LANGUAGE
    if code not in _cache:
        factory = _FACTORIES.get(code)
        if factory is None:
            raise CoreError("language-unsupported", language=code)
        _cache[code] = factory()
    return _cache[code]


def open_alignment(params: dict[str, Any], device: Any) -> AlignmentRuntime:
    """按冻结的分析语言选实现，不读取当前 UI 语言、字幕文件或采样标签。"""
    return get(params["versions"].get("language", JAPANESE)).open_alignment(params, device)
