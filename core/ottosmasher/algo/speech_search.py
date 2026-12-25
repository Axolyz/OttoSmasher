"""语音检索（统一音块检索，规格 09 §9.6，16 R14）【基线算法】。纯函数 + numpy，不做 IO、不跑模型、不读波形。

时钟：音块、停顿、持续终点都是资产局部秒（与采样同一时钟）；拍 = 查询的拍；卡拍映射的目标端是卡拍输出的帧。

输入是每个采样的检索索引 ``SampleIndex``（逐块属性 + 整句与各语段的卡拍方案输入），由 Core 从节奏分析与测量构建（不推理）。

1. **先邻接，后过滤**：在每个采样里枚举连续 n 块的窗口；不跨停顿时窗口内都属于同一停顿段；最大间隔 = 下一块起音 − 上一块结束；
   首尾（依据停顿段或整个采样）；逐块条件（缺失一律不命中），中间夹一个不合格的块整个窗口不合格。——全部是数组运算。
2. 在整句和语段分别以占格、休止格匹配目标骨架。通过后精确贴合查询起音，用最终映射
   核对命中区（首块前导辅音至末块结束）的速度、持续和形变。见 DECISIONS §6。
3. 逐块分加节奏代价，同窗口只留最优方案，按采样最佳命中排序。
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from ..core.errors import CoreError
from . import rhythm as rh
from . import stretch as st

ALGO_VERSION = "speech-search-1"

STRATEGIES = ("free", "strict", "rank")
EDGES = ("any", "head", "tail", "both")
EDGE_BASES = ("pause", "sample")
SCOPES = ("both", "sentence", "segment")
DURATION_MODES = ("effective", "span")
TRENDS = ("up", "down")
REL_PITCHES = ("high", "low")
VOWEL_SET = ("a", "i", "u", "e", "o")
MAX_QUERY_BLOCKS = 64
PITCH_TOL_RANGE = (0.0, 600.0)
# DECISIONS §7，170 BPM 联合对照。偏差用比例，界面以百分数显示。
MAX_DEVIATION_DEFAULT = 0.30
MEAN_DEVIATION_DEFAULT = 0.15
RHYTHM_WEIGHT_DEFAULT = 1.0
DEFORM_WEIGHT = 0.5
REST_WEIGHT = 0.003
REST_COMBOS_MAX = 128
REST_RANGE_MIN = 32
SPEED_RANGE_DEFAULT = (0.8, 1.25)
SPEED_PREF_DEFAULT = 0.4
SUSTAIN_TAIL = 0.005
ACTIVE_PERCENTILE = 85
ACTIVE_RATIO = 0.0064
ACTIVE_FLOOR = 1e-10


# ---------------------------------------------------------------- 索引（每采样）


@dataclass
class BlockAttr:
    onset: float  # 有效开始（起音）
    end: float  # 有效结束
    lead: float  # 前导辅音开始（没有 = 起音）
    vowel: str | None
    consonants: tuple[str, ...]
    midi: float | None
    spread: float | None  # 音分
    coverage: float | None
    trend: float | None  # 半音
    rel_pitch: float | None
    rel_loud: float | None
    strength: float | None
    sustain: float | None  # 持续终点（秒）
    character: str | None
    pseg: int  # 停顿段
    seg: int  # 语段（没有语段 = -1）


@dataclass
class PlanData:
    """一个节奏范围（整句 scope = -1，或第 k 个语段）的卡拍方案输入。块序号是采样内的。"""

    scope: int
    first: int
    stop: int
    plan: st.Plan


@dataclass
class SampleIndex:
    sample_id: str
    blocks: list[BlockAttr]
    plans: list[PlanData]  # 整句在前，然后各语段
    gaps: list[float] = field(default_factory=list)  # 语段之间的源间隙（秒），段间休止调整用


def sustain_end(block: rh.Block, pauses: Sequence[rh.Pause], times: np.ndarray, energy: np.ndarray, measured: np.ndarray,
                threshold: float | None, manual: bool) -> float | None:
    """持续终点（09 §9.6.3）：从块结束开始，块内有停顿就截在第一个停顿开始，再截到块内最后一个活跃帧 + 5 ms；没有活跃帧为未知；人工版本取块结束。
    ``threshold`` = max(1e-10, 整个采样能量 P85 × 0.0064)，``None`` = 采样没有能量测量（未知）。"""
    if manual:
        return block.end
    if threshold is None:
        return None
    end = block.end
    inside = [p.start for p in pauses if block.onset < p.start < block.end]
    if inside:
        end = min(end, min(inside))
    inb = (times >= block.onset) & (times < block.end) & measured
    act = inb & (energy > threshold)
    if not act.any():
        return None
    last = float(times[np.flatnonzero(act)[-1]])
    return min(end, last + SUSTAIN_TAIL)


def active_threshold(energy: np.ndarray, measured: np.ndarray) -> float | None:
    e = energy[measured]
    if not len(e):
        return None
    return max(ACTIVE_FLOOR, float(np.percentile(e, ACTIVE_PERCENTILE)) * ACTIVE_RATIO)


def segment_plan(
    blocks: Sequence[rh.Block], pauses: Sequence[rh.Pause], pseg: Sequence[int], sg: rh.Segment, manual_cells: dict[int, int], penalty: float, sr: int
) -> st.Plan | None:
    """语段的卡拍方案输入：语段窗口里的块单独算时值、单独量化（人工占格按语段内序号套用）；量化不了返回 None。"""
    sb = list(blocks[sg.first : sg.stop])
    sw = (sg.start, sg.end)
    sp = [p for p in pauses if p.end > sw[0] and p.start < sw[1]]
    sd = rh.durations(sb, sp, sw)
    local_seg = [pseg[k] - pseg[sg.first] for k in range(sg.first, sg.stop)]
    man = {k - sg.first: v for k, v in manual_cells.items() if sg.first <= k < sg.stop}
    try:
        sc = rh.quantize_raw(sd, local_seg, man, penalty).cells
    except CoreError:
        return None
    return None if sc is None else st.Plan(sb, sd, list(sc), sp, [], sw, sr)


@dataclass(frozen=True, kw_only=True)
class IndexAnalysis:
    plan: st.Plan
    phones: Sequence[rh.Phone]
    pseg: Sequence[int]
    segments: Sequence[rh.Segment]
    manual_cells: dict[int, int]
    penalty: float


def build_index(
    sample_id: str,
    analysis: IndexAnalysis,
    *,
    attrs: Sequence[dict[str, Any]],
    sustain: Sequence[float | None],
    characters: Sequence[str | None],
) -> SampleIndex:
    """一个采样的检索索引：逐块属性 + 整句方案输入 + 各语段方案输入（语段的块单独量化：durations + quantize_raw）。"""
    plan = analysis.plan
    blocks, segments = plan.blocks, analysis.segments
    seg_of = [-1] * len(blocks)
    for sg in segments:
        for k in range(sg.first, sg.stop):
            seg_of[k] = sg.index
    out_blocks = []
    for k, b in enumerate(blocks):
        a = attrs[k]
        out_blocks.append(BlockAttr(
            onset=b.onset, end=b.end, lead=rh.leading_consonant_start(analysis.phones, b), vowel=b.vowel, consonants=tuple(a["consonants"]),
            midi=a["midi"], spread=a["spreadCents"], coverage=a["coverage"], trend=a["trend"], rel_pitch=a["relPitch"], rel_loud=a["relLoudness"],
            strength=b.strength, sustain=sustain[k], character=characters[k], pseg=analysis.pseg[k], seg=seg_of[k],
        ))
    plans = [PlanData(-1, 0, len(blocks), plan)]
    gaps = []
    for sg in segments:
        sp = segment_plan(blocks, plan.pauses, analysis.pseg, sg, analysis.manual_cells, analysis.penalty, plan.sr)
        if sp is not None:
            plans.append(PlanData(sg.index, sg.first, sg.stop, sp))
        if sg.index > 0:
            gaps.append(blocks[sg.first].onset - blocks[sg.first - 1].end)
    return SampleIndex(sample_id, out_blocks, plans, gaps)


INDEX_VERSION = 1
_NUM_COLS = ("onset", "end", "lead", "midi", "spread", "coverage", "trend", "rel_pitch", "rel_loud", "strength", "sustain")


def to_wire(idx: SampleIndex, members: Sequence[Sequence[int]]) -> dict[str, Any]:
    """落库格式（msgpack）：块属性按列存；方案输入只存不能便宜重算的（时值、方案由块 + 停顿 + 窗口现算）。"""
    sent = idx.plans[0].plan
    b = idx.blocks
    return {
        "v": INDEX_VERSION,
        "id": idx.sample_id,
        "b": {
            **{k: [getattr(x, k) for x in b] for k in _NUM_COLS},
            "pseg": [x.pseg for x in b], "seg": [x.seg for x in b], "vowel": [x.vowel for x in b],
            "cons": [list(x.consonants) for x in b], "char": [x.character for x in b], "members": [list(m) for m in members],
            "bstrength": [blk.strength for blk in sent.blocks],
        },
        "pauses": [[p.start, p.end] for p in sent.pauses],
        "cuts": [[c.k, c.kind, c.left_end, c.right_start] for c in sent.cuts],
        "window": list(sent.window),
        "sr": sent.sr,
        "cells": list(sent.cells),
        "segs": [[p.scope, p.first, p.stop, p.plan.window[0], p.plan.window[1], list(p.plan.cells)] for p in idx.plans[1:]],
    }


def from_wire(w: dict[str, Any]) -> SampleIndex:
    b = w["b"]
    n = len(b["onset"])
    attrs = [
        BlockAttr(
            onset=b["onset"][i], end=b["end"][i], lead=b["lead"][i], vowel=b["vowel"][i], consonants=tuple(b["cons"][i]), midi=b["midi"][i],
            spread=b["spread"][i], coverage=b["coverage"][i], trend=b["trend"][i], rel_pitch=b["rel_pitch"][i], rel_loud=b["rel_loud"][i],
            strength=b["strength"][i], sustain=b["sustain"][i], character=b["char"][i], pseg=b["pseg"][i], seg=b["seg"][i],
        )
        for i in range(n)
    ]
    blocks = [rh.Block(b["onset"][i], b["end"][i], b["vowel"][i], tuple(b["members"][i]), b["bstrength"][i]) for i in range(n)]
    pauses = [rh.Pause(p[0], p[1]) for p in w["pauses"]]
    cuts = [rh.Cut(c[0], c[1], c[2], c[3]) for c in w["cuts"]]
    window = (w["window"][0], w["window"][1])
    sr = int(w["sr"])
    plans = [PlanData(-1, 0, n, st.Plan(blocks, rh.durations(blocks, pauses, window), list(w["cells"]), pauses, cuts, window, sr))]
    gaps = []
    for scope, first, stop, a, e, cells in w["segs"]:
        sb = blocks[first:stop]
        sw = (a, e)
        sp = [p for p in pauses if p.end > sw[0] and p.start < sw[1]]
        plans.append(PlanData(scope, first, stop, st.Plan(sb, rh.durations(sb, sp, sw), list(cells), sp, [], sw, sr)))
        if scope > 0:
            gaps.append(blocks[first].onset - blocks[first - 1].end)
    return SampleIndex(w["id"], attrs, plans, gaps)


class Batch:
    """一批采样的索引：列（向量化条件用）一次建好；完整的 ``SampleIndex`` 只在要算证据或报告命中时才按需展开。"""

    def __init__(self, sample_ids: list[str], cols: "_Cols", wires: list[dict[str, Any]] | None = None, rows: list[SampleIndex] | None = None) -> None:
        self.sample_ids = sample_ids
        self.cols = cols
        self._wires = wires
        self._rows: dict[int, SampleIndex] = dict(enumerate(rows)) if rows is not None else {}

    def __len__(self) -> int:
        return len(self.sample_ids)

    @classmethod
    def of_rows(cls, rows: Sequence[SampleIndex]) -> "Batch":
        return cls([r.sample_id for r in rows], columns(rows), rows=list(rows))

    @classmethod
    def of_wires(cls, wires: list[dict[str, Any]]) -> "Batch":
        sample, local, num, pseg = [], [], {k: [] for k in _NUM_COLS}, []  # type: ignore[var-annotated]
        vowel: list[str | None] = []
        cons: list[tuple[str, ...]] = []
        char: list[str | None] = []
        for i, w in enumerate(wires):
            b = w["b"]
            n = len(b["onset"])
            sample.extend([i] * n)
            local.extend(range(n))
            for k in _NUM_COLS:
                num[k].extend(b[k])
            pseg.extend(b["pseg"])
            vowel.extend(b["vowel"])
            cons.extend(tuple(x) for x in b["cons"])
            char.extend(b["char"])
        f = lambda k: np.array([math.nan if x is None else x for x in num[k]], dtype=np.float64)  # noqa: E731
        cols = _Cols(
            sample=np.array(sample, dtype=np.int64), local=np.array(local, dtype=np.int64), onset=f("onset"), end=f("end"), midi=f("midi"),
            spread=f("spread"), coverage=f("coverage"), trend=f("trend"), rel_pitch=f("rel_pitch"), rel_loud=f("rel_loud"), strength=f("strength"),
            sustain=f("sustain"), pseg=np.array(pseg, dtype=np.int64), vowel=vowel, consonants=cons, character=char,
        )
        return cls([w["id"] for w in wires], cols, wires=wires)

    def row(self, i: int) -> SampleIndex:
        r = self._rows.get(i)
        if r is None:
            assert self._wires is not None
            r = self._rows[i] = from_wire(self._wires[i])
        return r


# ---------------------------------------------------------------- 查询


@dataclass(frozen=True)
class BlockCond:
    note: tuple[float, float] | None = None  # 节奏策略：[起拍, 止拍)
    pitch: int | None = None  # 音级 0–11
    octave: int | None = None
    pitch_tol: float = 50.0  # 音分
    spread_max: float | None = None  # 音分
    coverage_min: float = 0.5
    vowel: str | None = None
    consonants: tuple[str, ...] | None = None  # None = 任意；() = 无前导辅音
    duration: tuple[float | None, float | None] | None = None  # 秒
    duration_mode: str = "effective"
    character: str | None = None
    trend: str | None = None
    trend_thr: float = 1.0
    rel_pitch: str | None = None
    rel_thr: float = 2.0
    loud_min: float | None = None
    strength_min: float | None = None
    beats: tuple[float | None, float | None] | None = None  # 时值（拍）
    sustain: bool = False  # 声音必须持续到块尾


@dataclass(frozen=True)
class SpeechQuery:
    blocks: tuple[BlockCond, ...]
    strategy: str = "free"
    edge: str = "any"
    edge_basis: str = "pause"
    cross: bool = False
    max_gap: float | None = None
    scope: str = "both"
    max_error: float = MAX_DEVIATION_DEFAULT
    mean_error: float = MEAN_DEVIATION_DEFAULT
    rhythm_weight: float = RHYTHM_WEIGHT_DEFAULT
    deform_weight: float = DEFORM_WEIGHT
    speed_pref: float = SPEED_PREF_DEFAULT
    speed_range: tuple[float, float] | None = None
    rest_adjust: bool = False
    length: float | None = None  # 查询长度（拍）


def _num(v: object, field_: str, lo: float | None = None, hi: float | None = None) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
        raise CoreError("speech-query-invalid", field=field_, block=None, reason="not-a-number")
    x = float(v)
    if (lo is not None and x < lo - 1e-12) or (hi is not None and x > hi + 1e-12):
        raise CoreError("speech-query-invalid", field=field_, block=None, reason="out-of-range")
    return x


def _range(v: object, field_: str, lo: float = 0.0) -> tuple[float | None, float | None] | None:
    if v is None:
        return None
    if not isinstance(v, (list, tuple)) or len(v) != 2:
        raise CoreError("speech-query-invalid", field=field_, block=None, reason="not-a-range")
    a = None if v[0] is None else _num(v[0], field_, lo)
    b = None if v[1] is None else _num(v[1], field_, lo)
    if a is None and b is None:
        return None
    if a is not None and b is not None and a > b:
        raise CoreError("speech-query-invalid", field=field_, block=None, reason="range-inverted")
    return (a, b)


_COND_KEYS = {
    "note", "pitch", "octave", "pitchTolerance", "spreadMax", "coverageMin", "vowel", "consonants", "duration", "durationMode",
    "character", "trend", "trendThreshold", "relPitch", "relPitchThreshold", "loudnessMin", "strengthMin", "beats", "sustain",
}
_QUERY_KEYS = {"blocks", "strategy", "edge", "edgeBasis", "cross", "maxGap", "scope", "maxDeviation", "meanDeviation", "rhythmWeight", "deformWeight", "speedPreference", "speedRange", "restAdjust", "length"}


def parse_query(raw: object) -> SpeechQuery:
    """界面/脚本的查询 → ``SpeechQuery``；未知字段、越界、音块重叠都报错（就地提示由界面按错误参数定位）。"""
    if not isinstance(raw, dict):
        raise CoreError("speech-query-invalid", field="query", block=None, reason="not-an-object")
    unknown = set(raw) - _QUERY_KEYS
    if unknown:
        raise CoreError("speech-query-invalid", field=sorted(unknown)[0], block=None, reason="unknown-field")
    strategy = raw.get("strategy", "free")
    if strategy not in STRATEGIES:
        raise CoreError("speech-query-invalid", field="strategy", block=None, reason="bad-value")
    items = raw.get("blocks")
    if not isinstance(items, list) or not items:
        raise CoreError("speech-query-invalid", field="blocks", block=None, reason="empty")
    if len(items) > MAX_QUERY_BLOCKS:
        raise CoreError("speech-query-invalid", field="blocks", block=None, reason="too-many-blocks")
    blocks = []
    for i, it in enumerate(items, start=1):
        try:
            blocks.append(_parse_cond(it, strategy != "free"))
        except CoreError as e:
            e.args_["block"] = i
            raise
    edge = raw.get("edge", "any")
    basis = raw.get("edgeBasis", "pause")
    scope = raw.get("scope", "both")
    if edge not in EDGES:
        raise CoreError("speech-query-invalid", field="edge", block=None, reason="bad-value")
    if basis not in EDGE_BASES:
        raise CoreError("speech-query-invalid", field="edgeBasis", block=None, reason="bad-value")
    if scope not in SCOPES:
        raise CoreError("speech-query-invalid", field="scope", block=None, reason="bad-value")
    cross = raw.get("cross", False)
    if not isinstance(cross, bool):
        raise CoreError("speech-query-invalid", field="cross", block=None, reason="bad-value")
    max_gap = None if raw.get("maxGap") is None else _num(raw["maxGap"], "maxGap", 0.0)
    length = None if raw.get("length") is None else _num(raw["length"], "length", 0.0)

    def bounded(key: str, default: float, upper: float) -> float:
        return default if raw.get(key) is None else _num(raw[key], key, 0.0, upper)

    # DECISIONS §7：界面按推荐值的倍率调节，查询和结果始终保存独立的实际系数。
    def weight(key: str, default: float) -> float:
        return bounded(key, default, 4 * default)

    sr = raw.get("speedRange")
    speed_range = None
    if sr is not None:
        r = _range(sr, "speedRange", 1e-6)
        if r is None or r[0] is None or r[1] is None:
            raise CoreError("speech-query-invalid", field="speedRange", block=None, reason="not-a-range")
        speed_range = (r[0], r[1])
    rest = raw.get("restAdjust", False)
    if not isinstance(rest, bool):
        raise CoreError("speech-query-invalid", field="restAdjust", block=None, reason="bad-value")
    q = SpeechQuery(tuple(blocks), strategy, edge, basis, cross, max_gap, scope,
                    max_error=bounded("maxDeviation", MAX_DEVIATION_DEFAULT, 1), mean_error=bounded("meanDeviation", MEAN_DEVIATION_DEFAULT, 1),
                    rhythm_weight=weight("rhythmWeight", RHYTHM_WEIGHT_DEFAULT), deform_weight=weight("deformWeight", DEFORM_WEIGHT),
                    speed_pref=weight("speedPreference", SPEED_PREF_DEFAULT), speed_range=speed_range, rest_adjust=rest, length=length)
    if strategy != "free":
        prev = None
        for i, b in enumerate(q.blocks, start=1):
            assert b.note is not None
            a, e = b.note
            if not e > a or a < 0 or (length is not None and e > length + 1e-9):
                raise CoreError("speech-query-invalid", field="note", block=i, reason="note-bounds")
            if prev is not None:
                if a < prev[1] - 1e-9:
                    raise CoreError("speech-query-invalid", field="note", block=i, reason="note-overlap")
                if a <= prev[0] + 1e-12:
                    raise CoreError("speech-query-invalid", field="note", block=i, reason="onsets-too-close")
            prev = (a, e)
    return q


def _parse_cond(it: object, rhythm: bool) -> BlockCond:
    if not isinstance(it, dict):
        raise CoreError("speech-query-invalid", field="block", block=None, reason="not-an-object")
    unknown = set(it) - _COND_KEYS
    if unknown:
        raise CoreError("speech-query-invalid", field=sorted(unknown)[0], block=None, reason="unknown-field")
    kw: dict[str, Any] = {}
    if rhythm:
        n = _range(it.get("note"), "note")
        if n is None or n[0] is None or n[1] is None:
            raise CoreError("speech-query-invalid", field="note", block=None, reason="note-bounds")
        kw["note"] = (n[0], n[1])
    pitch = it.get("pitch")
    octave = it.get("octave")
    if pitch is not None:
        if isinstance(pitch, bool) or not isinstance(pitch, int) or not 0 <= pitch <= 11:
            raise CoreError("speech-query-invalid", field="pitch", block=None, reason="bad-value")
        kw["pitch"] = pitch
    if octave is not None:
        if pitch is None:
            raise CoreError("speech-query-invalid", field="octave", block=None, reason="octave-without-pitch")
        if isinstance(octave, bool) or not isinstance(octave, int) or not -1 <= octave <= 9:
            raise CoreError("speech-query-invalid", field="octave", block=None, reason="bad-value")
        kw["octave"] = octave
    if it.get("pitchTolerance") is not None:
        kw["pitch_tol"] = _num(it["pitchTolerance"], "pitchTolerance", *PITCH_TOL_RANGE)
    if it.get("spreadMax") is not None:
        kw["spread_max"] = _num(it["spreadMax"], "spreadMax", 0.0)
    if it.get("coverageMin") is not None:
        kw["coverage_min"] = _num(it["coverageMin"], "coverageMin", 0.0, 1.0)
    v = it.get("vowel")
    if v is not None:
        if v not in VOWEL_SET:
            raise CoreError("speech-query-invalid", field="vowel", block=None, reason="bad-value")
        kw["vowel"] = v
    c = it.get("consonants")
    if c is not None:
        if not isinstance(c, list) or any(not isinstance(x, str) or not x for x in c):
            raise CoreError("speech-query-invalid", field="consonants", block=None, reason="bad-value")
        kw["consonants"] = tuple(c)
    kw["duration"] = _range(it.get("duration"), "duration")
    dm = it.get("durationMode", "effective")
    if dm not in DURATION_MODES:
        raise CoreError("speech-query-invalid", field="durationMode", block=None, reason="bad-value")
    kw["duration_mode"] = dm
    ch = it.get("character")
    if ch is not None:
        if not isinstance(ch, str) or not ch:
            raise CoreError("speech-query-invalid", field="character", block=None, reason="bad-value")
        kw["character"] = ch
    tr = it.get("trend")
    if tr is not None:
        if tr not in TRENDS:
            raise CoreError("speech-query-invalid", field="trend", block=None, reason="bad-value")
        kw["trend"] = tr
    if it.get("trendThreshold") is not None:
        kw["trend_thr"] = _num(it["trendThreshold"], "trendThreshold", 0.0)
    rp = it.get("relPitch")
    if rp is not None:
        if rp not in REL_PITCHES:
            raise CoreError("speech-query-invalid", field="relPitch", block=None, reason="bad-value")
        kw["rel_pitch"] = rp
    if it.get("relPitchThreshold") is not None:
        kw["rel_thr"] = _num(it["relPitchThreshold"], "relPitchThreshold", 0.0)
    if it.get("loudnessMin") is not None:
        kw["loud_min"] = _num(it["loudnessMin"], "loudnessMin")
    if it.get("strengthMin") is not None:
        kw["strength_min"] = _num(it["strengthMin"], "strengthMin", 0.0, 1.0)
    if rhythm:
        kw["beats"] = _range(it.get("beats"), "beats")
        s = it.get("sustain", False)
        if not isinstance(s, bool):
            raise CoreError("speech-query-invalid", field="sustain", block=None, reason="bad-value")
        kw["sustain"] = s
    return BlockCond(**kw)


# ---------------------------------------------------------------- 逐块条件（向量化）


@dataclass
class _Cols:
    """一批采样的块属性列（拼接）。"""

    sample: np.ndarray  # 每块属于第几个采样
    local: np.ndarray  # 采样内的块序号
    onset: np.ndarray
    end: np.ndarray
    midi: np.ndarray  # NaN = 未知
    spread: np.ndarray
    coverage: np.ndarray
    trend: np.ndarray
    rel_pitch: np.ndarray
    rel_loud: np.ndarray
    strength: np.ndarray
    sustain: np.ndarray
    pseg: np.ndarray
    vowel: list[str | None]
    consonants: list[tuple[str, ...]]
    character: list[str | None]


def _f(x: float | None) -> float:
    return math.nan if x is None else float(x)


def columns(rows: Sequence[SampleIndex]) -> _Cols:
    bl = [(i, k, b) for i, r in enumerate(rows) for k, b in enumerate(r.blocks)]
    arr = lambda g: np.array([g(b) for _, _, b in bl], dtype=np.float64)  # noqa: E731
    return _Cols(
        sample=np.array([i for i, _, _ in bl], dtype=np.int64),
        local=np.array([k for _, k, _ in bl], dtype=np.int64),
        onset=arr(lambda b: b.onset), end=arr(lambda b: b.end), midi=arr(lambda b: _f(b.midi)), spread=arr(lambda b: _f(b.spread)),
        coverage=arr(lambda b: _f(b.coverage)), trend=arr(lambda b: _f(b.trend)), rel_pitch=arr(lambda b: _f(b.rel_pitch)),
        rel_loud=arr(lambda b: _f(b.rel_loud)), strength=arr(lambda b: _f(b.strength)), sustain=arr(lambda b: _f(b.sustain)),
        pseg=np.array([b.pseg for _, _, b in bl], dtype=np.int64),
        vowel=[b.vowel for _, _, b in bl], consonants=[b.consonants for _, _, b in bl], character=[b.character for _, _, b in bl],
    )


def pitch_deviation(midi: np.ndarray, pitch: int, octave: int | None) -> np.ndarray:
    """音分：给了八度 = 与 音级 + 12 × (八度 + 1) 的绝对差；只给音级 = 圆周距离 ((x − 音级 + 6) mod 12 − 6)。"""
    if octave is not None:
        return np.abs(midi - (pitch + 12 * (octave + 1))) * 100.0
    return np.abs(np.mod(midi - pitch + 6.0, 12.0) - 6.0) * 100.0


def block_match(c: _Cols, cond: BlockCond) -> tuple[np.ndarray, np.ndarray]:
    """（合格, 逐块分）。未知（NaN）在任何比较里都是 False（P7）。"""
    with np.errstate(invalid="ignore"):
        ok = np.ones(len(c.onset), dtype=bool)
        score = np.zeros(len(c.onset))
        if cond.pitch is not None:
            dev = pitch_deviation(c.midi, cond.pitch, cond.octave)
            ok &= dev <= cond.pitch_tol + 1e-9
            score += np.nan_to_num(dev) / max(1.0, cond.pitch_tol)
        if cond.spread_max is not None:
            ok &= c.spread <= cond.spread_max + 1e-9
            score += np.nan_to_num(c.spread) / max(1.0, cond.spread_max)
        if cond.pitch is not None or cond.spread_max is not None:
            ok &= c.coverage >= cond.coverage_min - 1e-12
        if cond.vowel is not None:
            ok &= np.array([v == cond.vowel for v in c.vowel], dtype=bool)
        if cond.consonants is not None:
            ok &= np.array([x == cond.consonants for x in c.consonants], dtype=bool)
        if cond.duration is not None:
            if cond.duration_mode == "effective":
                d = np.maximum(0.0, np.minimum(c.end, c.sustain) - c.onset)  # 持续未知 → NaN → 不通过
            else:
                d = c.end - c.onset
            lo, hi = cond.duration
            if lo is not None:
                ok &= d >= lo - 1e-9
            if hi is not None:
                ok &= d <= hi + 1e-9
        if cond.character is not None:
            ok &= np.array([x == cond.character for x in c.character], dtype=bool)
        if cond.trend is not None:
            ok &= (c.trend >= cond.trend_thr - 1e-9) if cond.trend == "up" else (c.trend <= -cond.trend_thr + 1e-9)
        if cond.rel_pitch is not None:
            ok &= (c.rel_pitch >= cond.rel_thr - 1e-9) if cond.rel_pitch == "high" else (c.rel_pitch <= -cond.rel_thr + 1e-9)
        if cond.loud_min is not None:
            ok &= c.rel_loud >= cond.loud_min - 1e-9
        if cond.strength_min is not None:
            ok &= c.strength >= cond.strength_min - 1e-12
        if cond.sustain:
            ok &= np.isfinite(c.sustain)  # 要求持续但持续未知 → 不命中（R14.7）
    return ok, score


def windows(c: _Cols, q: SpeechQuery) -> tuple[np.ndarray, np.ndarray]:
    """合格窗口的首块（拼接序号）与逐块分之和。"""
    n = len(q.blocks)
    N = len(c.onset)
    if N < n:
        return np.zeros(0, dtype=np.int64), np.zeros(0)
    W = N - n + 1
    ok = np.ones(W, dtype=bool)
    score = np.zeros(W)
    same = c.sample[n - 1 :] == c.sample[:W]  # 同一采样（采样内连续）
    ok &= same
    for j, cond in enumerate(q.blocks):
        m, s = block_match(c, cond)
        ok &= m[j : j + W]
        score += s[j : j + W]
    if not q.cross:
        ok &= c.pseg[n - 1 :] == c.pseg[:W]
    if q.max_gap is not None and n > 1:
        gap = c.onset[1:] - c.end[:-1]  # 下一块起音 − 上一块结束
        bad = gap > q.max_gap + 1e-9
        P = np.zeros(len(bad) + 1, dtype=np.int64)
        np.cumsum(bad, out=P[1:])
        ok &= (P[np.arange(W) + n - 1] - P[np.arange(W)]) == 0
    if q.edge != "any":
        first = np.ones(N, dtype=bool)
        first[1:] = c.sample[1:] != c.sample[:-1]
        last = np.ones(N, dtype=bool)
        last[:-1] = c.sample[1:] != c.sample[:-1]
        if q.edge_basis == "pause":
            first[1:] |= c.pseg[1:] != c.pseg[:-1]
            last[:-1] |= c.pseg[1:] != c.pseg[:-1]
        if q.edge in ("head", "both"):
            ok &= first[:W]
        if q.edge in ("tail", "both"):
            ok &= last[n - 1 :]
    idx = np.flatnonzero(ok)
    return idx, score[idx]


# ---------------------------------------------------------------- 节奏证据


@dataclass(frozen=True, kw_only=True)
class Evidence:
    strict: bool
    cost: float
    error: float  # 平均起音误差（拍；归一化形状下是查询拍）
    speed: float
    density: float
    bpm: float
    plan: str
    scope: int  # -1 整句 / 语段号
    shift: float  # 拍
    deform: float
    rests: tuple[int, ...] = ()  # 段间休止调整后的格数（窗口内的连接；没调整为空）
    changed: int = 0
    offsets: tuple[float, ...] = ()
    max_error: float = 0.0
    mean_error: float = 0.0


def _rest_options(row: SampleIndex, p: PlanData, i0: int, gaps: list[float], rests: list[int], enabled: bool):
    """规格 09 §9.6.6。先试原休止，每次改动后重新推导密度。键为方案内的左块序号。"""
    yield {}, 0
    if not enabled or p.scope >= 0:
        return
    joints = [j for j in range(len(gaps)) if row.blocks[i0+j].seg != row.blocks[i0+j+1].seg]
    if not joints:
        return
    cells = p.plan.cells
    fixed = [j for j in range(len(gaps)) if j not in joints] or list(range(len(gaps)))
    estimate = sum(cells[i0+j] + rests[i0+j] for j in fixed) / sum(gaps[j] for j in fixed)
    combos = [()]
    for j in joints:
        d = rests[i0+j]
        limit = max(REST_RANGE_MIN, d)
        need = round(gaps[j] * estimate - cells[i0+j])
        values = [d]
        choices = range(1, limit+1) if len(joints) == 1 else [need, need-1, need+1, d-1, d+1, d-2, d+2]
        for v in choices:
            v = max(1, min(limit, v))
            if v not in values:
                values.append(v)
            if len(values) >= REST_COMBOS_MAX:
                break
        combos = [c + (v,) for c in combos for v in values][:REST_COMBOS_MAX]
    for combo in combos[1:]:
        override = {i0+j: v for j, v in zip(joints, combo)}
        yield override, sum(abs(v - rests[k]) for k, v in override.items())


def _mapped(plan: st.Plan, density: float, bpm: float | None, rests: dict[int, int],
            target: tuple[int, tuple[float, ...]], interval: tuple[float, float]) -> st.Scheme | None:
    """不解码音频。留空时在允许区间内求命中窗口最接近原速的 BPM。"""
    def make(tempo: float) -> st.Scheme:
        return st.scheme(plan, density, tempo, rests, target=target, interval=interval)

    if bpm is not None:
        return make(bpm)
    lo, hi = st.BPM_RANGE
    tempo = st.ORIGINAL_PROBE_BPM
    best = None
    for _ in range(st.BISECT_MAX):
        try:
            s = make(tempo)
        except CoreError as e:
            if e.code == "rhythm-output-too-long":
                lo = tempo
            elif e.code == "rhythm-map-not-monotonic":
                hi = tempo
            else:
                raise
        else:
            if not 0 < s.speed < math.inf:
                return None
            if best is None or abs(s.speed - 1) < abs(best.speed - 1):
                best = s
            if abs(s.speed - 1) <= st.SPEED_EPS:
                break
            if s.speed < 1:
                lo = tempo
            else:
                hi = tempo
            # 先按速度比例逼近，再用二分克服保护核心和停顿引起的非线性。
            guess = min(hi, max(lo, tempo / s.speed))
            if abs(guess - tempo) > 1e-4 and (lo < guess < hi or best is s):
                tempo = guess
                continue
        if hi - lo < 1e-6:
            break
        tempo = (lo + hi) / 2
    return best


def _deform(m: st.TimeMap, interval: tuple[float, float], speed: float) -> float:
    """命中范围内，比较局部伸缩与窗口平均伸缩。停顿不计，等速伸缩无额外代价。"""
    a, b = ((t - m.w0) * m.sr for t in interval)
    total = weight = 0.0
    for piece in m.pieces:
        if piece.kind not in ("bridge", "edge"):
            continue
        span = min(piece.sb, b) - max(piece.sa, a)
        if span > 0 and piece.tb > piece.ta:
            total += span * abs(math.log((piece.tb - piece.ta) / (piece.sb - piece.sa) * speed))
            weight += span
    return total / weight if weight else 0.0


def evidence_for_window(row: SampleIndex, i0: int, q: SpeechQuery, bpm: float | None) -> Evidence | None:
    notes = [b.note for b in q.blocks if b.note is not None]
    n = len(notes)
    offsets = tuple(a - notes[0][0] for a, _ in notes)
    gaps = [b - a for a, b in zip(offsets, offsets[1:])]
    interval = (row.blocks[i0].lead, row.blocks[i0+n-1].end)
    best = None
    for p in row.plans:
        if not (p.first <= i0 and i0+n <= p.stop):
            continue
        if (p.scope < 0 and q.scope == "segment") or (p.scope >= 0 and q.scope == "sentence"):
            continue
        plan, start = p.plan, i0 - p.first
        base = rh.target_beats(plan.cells, plan.dur, 1.0)
        for rests, changed in _rest_options(row, p, i0, gaps, base.rest_cells, q.rest_adjust):
            cells = [plan.cells[k] + rests.get(k, base.rest_cells[k]) for k in range(start, start+n-1)]
            if gaps:
                density = sum(cells) / offsets[-1]
                errors = [abs(c / density - gap) / gap for c, gap in zip(cells, gaps)]
            else:
                density = plan.cells[start] / (notes[0][1] - notes[0][0])
                errors = [0.0]
            worst, mean = max(errors), sum(errors) / len(errors)
            strict = worst <= 1e-9
            if not strict and (q.strategy == "strict" or worst > q.max_error + 1e-9 or mean > q.mean_error + 1e-9):
                continue
            # 连续窗口的所有起音都将精确落位。唯一可能侵入音符的是末块之后的起音。
            last = start + n - 1
            if last+1 < len(plan.cells) and (plan.cells[last] + base.rest_cells[last]) / density < notes[-1][1] - notes[-1][0] - 1e-9:
                continue
            try:
                s = _mapped(plan, density, bpm, rests, (start, offsets), interval)
            except CoreError as e:
                if e.code in ("rhythm-map-not-monotonic", "rhythm-output-too-long"):
                    continue
                raise
            if s is None or not 0 < s.speed < math.inf:
                continue
            if q.speed_range and not q.speed_range[0]-1e-9 <= s.speed <= q.speed_range[1]+1e-9:
                continue
            if not _durations_fit(row, i0, q, notes, s):
                continue
            deform = _deform(s.map, interval, s.speed)
            mean = 0.0 if strict else mean
            cost = (q.rhythm_weight * mean + q.speed_pref * abs(math.log2(s.speed)) +
                    q.deform_weight * deform + REST_WEIGHT * changed)
            pos = error = 0.0
            for j, c in enumerate(cells):
                pos += c / density
                error += abs(pos - offsets[j+1]) / n
            ev = Evidence(
                strict=strict, cost=cost, error=error, speed=s.speed, density=density, bpm=s.bpm,
                plan="target", scope=p.scope, shift=notes[0][0] - s.beats.onsets[start],
                deform=deform, rests=tuple(rests.values()), changed=changed, offsets=offsets,
                max_error=0.0 if strict else worst, mean_error=mean,
            )
            if best is None or round(cost, 10) < round(best.cost, 10):
                best = ev
    return best


def _durations_fit(row: SampleIndex, i0: int, q: SpeechQuery, notes: list[tuple[float, float]], s: st.Scheme) -> bool:
    m = s.map
    for j, cond in enumerate(q.blocks):
        if not (cond.beats or cond.sustain):
            continue
        block = row.blocks[i0+j]
        onset = m.to_target((block.onset - m.w0) * m.sr)
        def duration(t: float) -> float:
            return (m.to_target((t - m.w0) * m.sr) - onset) / (m.sr * m.beat_seconds)
        if cond.beats:
            lo, hi = cond.beats
            d = duration(block.end)
            if (lo is not None and d < lo-1e-9) or (hi is not None and d > hi+1e-9):
                return False
        if cond.sustain and (block.sustain is None or duration(block.sustain) < notes[j][1] - notes[j][0] - 1 / (m.sr * m.beat_seconds)):
            return False
    return True


# ---------------------------------------------------------------- 检索


@dataclass(frozen=True)
class SpeechHit:
    sample: int  # 输入 ``rows`` 的序号
    first: int  # 采样内首块
    count: int
    start: float  # 命中区（资产局部秒）：首块前导辅音开始
    end: float  # 末块结束
    score: float
    block_score: float
    evidence: Evidence | None


@dataclass
class SpeechOutcome:
    hits: list[SpeechHit]  # 已排序：按（最佳分数, 采样）分组，采样内按（分数, 起点）
    windows: int = 0
    no_evidence: int = 0
    cancelled: bool = False


def search(rows: "Batch | Sequence[SampleIndex]", q: SpeechQuery, bpm: float | None,
           cancel: Callable[[], bool] | None = None) -> SpeechOutcome:
    batch = rows if isinstance(rows, Batch) else Batch.of_rows(rows)
    c = batch.cols
    idx, bscore = windows(c, q)
    n = len(q.blocks)
    hits: list[SpeechHit] = []
    no_ev = 0
    for w, (g, s) in enumerate(zip(idx, bscore)):
        if cancel is not None and w % 256 == 0 and cancel():
            return SpeechOutcome([], len(idx), no_ev, cancelled=True)
        si = int(c.sample[g])
        i0 = int(c.local[g])
        row = batch.row(si)
        ev = None
        if q.strategy != "free":
            ev = evidence_for_window(row, i0, q, bpm)
            if ev is None:
                no_ev += 1
                continue
        total = float(s) + (ev.cost if ev is not None else 0.0)
        b0, b1 = row.blocks[i0], row.blocks[i0 + n - 1]
        hits.append(SpeechHit(si, i0, n, b0.lead, b1.end, total, float(s), ev))
    return SpeechOutcome(order_hits(hits, batch.sample_ids), len(idx), no_ev)


def order_hits(hits: list[SpeechHit], sample_ids: Sequence[str]) -> list[SpeechHit]:
    by: dict[int, list[SpeechHit]] = {}
    for h in hits:
        by.setdefault(h.sample, []).append(h)
    groups = []
    for si, hs in by.items():
        hs.sort(key=lambda h: (round(h.score, 10), h.start, h.first))
        groups.append((round(hs[0].score, 10), sample_ids[si], hs))
    groups.sort(key=lambda g: (g[0], g[1]))
    return [h for _, _, hs in groups for h in hs]
