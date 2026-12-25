"""语音检索（规格 09 §9.6，16 R14）：合成索引，数值例子逐条。"""

from __future__ import annotations

import math

import numpy as np
import pytest

from ottosmasher.algo import rhythm as rh
from ottosmasher.algo import speech_search as ss
from ottosmasher.algo import stretch as st
from ottosmasher.core.errors import CoreError

SR = 16000


def row(sample_id: str, specs: list[dict], *, pauses: list[tuple[float, float]] = (), cells: list[int] | None = None,
        window: tuple[float, float] | None = None, segments: list[tuple[int, int]] | None = None) -> ss.SampleIndex:
    """``specs``：每块 {onset, end, 以及可选属性}；``segments``：[(first, stop)] 语段（块序号）。"""
    blocks = [rh.Block(s["onset"], s["end"], s.get("vowel", "a"), (i,), s.get("strength", 0.5)) for i, s in enumerate(specs)]
    ps = [rh.Pause(a, b) for a, b in pauses]
    pseg = rh.pause_segments(blocks, ps)
    win = window or (blocks[0].onset - 0.05, blocks[-1].end + 0.05)
    dur = rh.durations(blocks, ps, win)
    cl = cells if cells is not None else rh.quantize_raw(dur, pseg).cells
    attrs = []
    for s in specs:
        attrs.append(ss.BlockAttr(
            onset=s["onset"], end=s["end"], lead=s.get("lead", s["onset"]), vowel=s.get("vowel", "a"), consonants=tuple(s.get("consonants", ())),
            midi=s.get("midi", 60.0), spread=s.get("spread", 10.0), coverage=s.get("coverage", 1.0), trend=s.get("trend", 0.0),
            rel_pitch=s.get("rel_pitch", 0.0), rel_loud=s.get("rel_loud", 0.0), strength=s.get("strength", 0.5),
            sustain=s.get("sustain", s["end"]), character=s.get("character"), pseg=0, seg=-1,
        ))
    for a, p in zip(attrs, pseg):
        a.pseg = p
    plans = [ss.PlanData(-1, 0, len(blocks), st.Plan(blocks, dur, list(cl), ps, [], win, SR))]
    gaps = []
    if segments:
        cuts = []
        for k, (f, t) in enumerate(segments):
            for i in range(f, t):
                attrs[i].seg = k
            sb = blocks[f:t]
            sw = (sb[0].onset - 0.02, sb[-1].end + 0.02)
            sp = [p for p in ps if p.end > sw[0] and p.start < sw[1]]
            sd = rh.durations(sb, sp, sw)
            sc = rh.quantize_raw(sd, [0] * len(sb)).cells
            plans.append(ss.PlanData(k, f, t, st.Plan(sb, sd, list(sc), sp, [], sw, SR)))
            if k:
                mid = (blocks[f - 1].end + blocks[f].onset) / 2
                cuts.append(rh.Cut(f, "auto", mid, mid))
                gaps.append(blocks[f].onset - blocks[f - 1].end)
        plans[0] = ss.PlanData(-1, 0, len(blocks), st.Plan(blocks, dur, list(cl), ps, cuts, win, SR))
    return ss.SampleIndex(sample_id, attrs, plans, gaps)


def chain(midis: list[float | None], d: float = 0.2, **kw) -> list[dict]:
    return [{"onset": i * d, "end": i * d + d * 0.9, "midi": m, "coverage": None if m is None else 1.0, **kw} for i, m in enumerate(midis)]


def Q(blocks: list[dict], **kw) -> ss.SpeechQuery:
    return ss.parse_query({"blocks": blocks, **kw})


def hits(rows: list[ss.SampleIndex], q: ss.SpeechQuery, bpm: float | None = None) -> list[tuple[str, int]]:
    out = ss.search(rows, q, bpm)
    return [(rows[h.sample].sample_id, h.first) for h in out.hits]


C, E, G = 0, 4, 7


# ---------------------------------------------------------------- R14.1 邻接


def test_ceg_adjacent_ordered_octave_free():
    q = Q([{"pitch": C}, {"pitch": E}, {"pitch": G}])
    r = row("s", chain([60, 64, 79, 72, 76, 67]))
    assert hits([r], q) == [("s", 0), ("s", 3)]
    r = row("s", chain([60, 64, 79, 72, 61, 76, 67]))  # 中间插入 61
    assert hits([r], q) == [("s", 0)]
    r = row("s", chain([60, 64, None]))  # 末块音高未知
    assert hits([r], q) == []


# ---------------------------------------------------------------- R14.2


def test_octave_consonants_pause_and_edge_basis():
    r = row("s", chain([60, 72]))
    assert hits([r], Q([{"pitch": C, "octave": 4}])) == [("s", 0)]
    assert hits([r], Q([{"pitch": C, "octave": 5}])) == [("s", 1)]
    k = row("s", [{"onset": 0.0, "end": 0.2, "consonants": ["k"]}, {"onset": 0.3, "end": 0.5, "consonants": []},
                  {"onset": 0.6, "end": 0.8, "consonants": ["k", "y"]}])
    assert hits([k], Q([{"consonants": ["k"]}])) == [("s", 0)]
    assert hits([k], Q([{"consonants": []}])) == [("s", 1)]
    assert hits([k], Q([{"consonants": ["k", "y"]}])) == [("s", 2)]
    # 停顿把两块分在不同停顿段：默认不跨停顿；允许跨停顿 + 最大间隔 0.1 也不行（间隔 0.5）
    p = row("s", [{"onset": 0.0, "end": 0.2}, {"onset": 0.7, "end": 0.9}], pauses=[(0.25, 0.65)])
    two = [{"vowel": "a"}, {"vowel": "a"}]
    assert hits([p], Q(two)) == []
    assert hits([p], Q(two, cross=True)) == [("s", 0)]
    assert hits([p], Q(two, cross=True, maxGap=0.1)) == []
    # 首尾依据：停顿段（第二块是停顿段的第一块 → 句首）/ 整个采样（只有采样第一块）
    assert hits([p], Q([{"vowel": "a"}], edge="head")) == [("s", 0), ("s", 1)]
    assert hits([p], Q([{"vowel": "a"}], edge="head", edgeBasis="sample")) == [("s", 0)]
    assert hits([p], Q([{"vowel": "a"}], edge="tail", edgeBasis="sample")) == [("s", 1)]


def test_max_gap_definition():
    r = row("s", [{"onset": 1.0, "end": 1.5}, {"onset": 2.0, "end": 2.3}])  # 结束 1.5、下一锚点 2.0 → 0.5
    two = [{}, {}]
    assert hits([r], Q(two, cross=True, maxGap=0.4)) == []
    assert hits([r], Q(two, cross=True, maxGap=0.5)) == [("s", 0)]


# ---------------------------------------------------------------- R14.4–R14.5


def test_tolerance_coverage_duration_unknowns():
    r = row("s", chain([60.49]))  # 偏 49 音分
    assert hits([r], Q([{"pitch": C, "pitchTolerance": 48}])) == []
    assert hits([r], Q([{"pitch": C, "pitchTolerance": 50}])) == [("s", 0)]
    cov = row("s", [{"onset": 0, "end": 0.2, "midi": 60, "coverage": 0.49}])
    assert hits([cov], Q([{"pitch": C}])) == []
    assert hits([cov], Q([{"pitch": C, "coverageMin": 0.4}])) == [("s", 0)]
    # 覆盖率没有帧 = 未知，不是 0：下限 0 也不通过
    unk = row("s", [{"onset": 0, "end": 0.2, "midi": 60, "coverage": None}])
    assert hits([unk], Q([{"pitch": C, "coverageMin": 0.0}])) == []
    # 只在给了音高或波动条件时生效
    assert hits([unk], Q([{"vowel": "a"}])) == [("s", 0)]
    # 时值默认按有效持续：min(结束, 持续终点) − 起音
    d = row("s", [{"onset": 0.0, "end": 0.5, "sustain": 0.3}])
    assert hits([d], Q([{"duration": [0.4, None]}])) == []
    assert hits([d], Q([{"duration": [0.4, None], "durationMode": "span"}])) == [("s", 0)]
    nos = row("s", [{"onset": 0.0, "end": 0.5, "sustain": None}])
    assert hits([nos], Q([{"duration": [None, 1.0]}])) == []  # 持续未知时上限也不通过
    st0 = row("s", [{"onset": 0.0, "end": 0.5, "strength": None}])
    assert hits([st0], Q([{"strengthMin": 0.0}])) == []  # 强度未知时 ≥0 也不命中


def test_other_conditions_and_block_score():
    r = row("s", [{"onset": 0, "end": 0.2, "midi": 60.3, "spread": 50, "trend": 1.2, "rel_pitch": -2.5, "rel_loud": 3.0, "character": "character:A"}])
    assert hits([r], Q([{"trend": "up"}])) == [("s", 0)]
    assert hits([r], Q([{"trend": "down"}])) == []
    assert hits([r], Q([{"relPitch": "low"}])) == [("s", 0)]
    assert hits([r], Q([{"relPitch": "low", "relPitchThreshold": 3}])) == []
    assert hits([r], Q([{"loudnessMin": 2}])) == [("s", 0)]
    assert hits([r], Q([{"character": "character:A"}])) == [("s", 0)]
    assert hits([r], Q([{"character": "character:B"}])) == []
    out = ss.search([r], Q([{"pitch": C, "spreadMax": 100}]), None)
    # 逐块分 = |偏差| / max(1, 容差) + 波动 / max(1, 上限) = 30/50 + 50/100
    assert out.hits[0].score == pytest.approx(0.6 + 0.5)


def test_query_validation():
    bad = [
        {"blocks": []},
        {"blocks": [{"octave": 4}]},  # 只填八度不填音名
        {"blocks": [{"pitch": 12}]},
        {"blocks": [{"foo": 1}]},
        {"blocks": [{}], "bar": 1},
        {"blocks": [{"note": [0, 0.5]}, {"note": [0.4, 1.0]}], "strategy": "strict"},  # 重叠
        {"blocks": [{"note": [0, 0.5]}, {"note": [0.5, 1.0]}], "strategy": "strict", "meanDeviation": 1.25},
        {"blocks": [{"note": [0.5, 0.5]}], "strategy": "rank"},
        {"blocks": [{"note": [0, 5]}], "strategy": "rank", "length": 4},
    ]
    for b in bad:
        with pytest.raises(CoreError) as e:
            ss.parse_query(b)
        assert e.value.code == "speech-query-invalid", b


# ---------------------------------------------------------------- R14.6 持续终点


def test_sustain_end_rules():
    blk = rh.Block(0.1, 0.6, "a", (0,), None)
    times = (np.arange(80) * 160 + 80) / 16000.0
    energy = np.full(80, 1e-3)
    energy[30:40] = 1e-9  # 无声帧缺口：不是停顿，不截断持续
    energy[55:] = 1e-9
    meas = np.ones(80, dtype=bool)
    thr = ss.active_threshold(energy, meas)
    assert ss.sustain_end(blk, [], times, energy, meas, thr, manual=False) == pytest.approx(times[54] + 0.005)
    # 显式停顿截断
    assert ss.sustain_end(blk, [rh.Pause(0.3, 0.45)], times, energy, meas, thr, manual=False) == pytest.approx(0.3)
    # 人工版本取块结束；没有活跃帧为未知
    assert ss.sustain_end(blk, [], times, energy, meas, thr, manual=True) == 0.6
    assert ss.sustain_end(blk, [], times, np.full(80, 1e-12), meas, ss.active_threshold(np.full(80, 1e-12), meas), manual=False) is None


# ---------------------------------------------------------------- R14.7 无 BPM：归一化形状


def x_xx(t0: float = 0.0, beat: float = 0.25) -> list[dict]:
    """x-xx：起音在第 0、2、3 个半拍（beat = 半拍秒数）。"""
    return [{"onset": t0 + k * beat, "end": t0 + k * beat + beat * 0.8} for k in (0, 2, 3)]


XXX_QUERY = [{"note": [0, 0.5]}, {"note": [1.0, 1.5]}, {"note": [1.5, 2.0]}]


def test_shape_without_bpm():
    r = row("s", x_xx())
    q = Q(XXX_QUERY, strategy="strict")
    out = ss.search([r], q, None)
    assert [(h.first, h.evidence.strict) for h in out.hits] == [(0, True)]
    flat = row("f", [{"onset": k * 0.25, "end": k * 0.25 + 0.2} for k in range(3)])  # 等距：形状不对
    assert ss.search([flat], q, None).hits == []
    rank = ss.search([flat], Q(XXX_QUERY, strategy="rank"), None)
    assert not rank.hits
    assert out.hits[0].evidence.speed == pytest.approx(1, abs=.001)
    assert 20 <= out.hits[0].evidence.bpm <= 400
    # 要求持续但持续未知 → 不命中
    nos = row("n", [dict(b, sustain=None) for b in x_xx()])
    assert ss.search([nos], Q([dict(XXX_QUERY[0], sustain=True)] + XXX_QUERY[1:], strategy="rank"), None).hits == []
    assert ss.search([nos], Q(XXX_QUERY, strategy="rank"), None).hits


# ---------------------------------------------------------------- DECISIONS §6 目标密度


def even_row(sid: str, n: int, d: float) -> ss.SampleIndex:
    return row(sid, [{"onset": i * d, "end": i * d + d * 0.8} for i in range(n)], cells=[1] * n, window=(0.0, n * d + 0.001))


def test_single_and_pair_density_and_window_speed():
    r = even_row("s", 3, .45)
    one = [{"note": [0, .25]}]
    ev = ss.search([r], Q(one, strategy="rank"), 120).hits[0].evidence
    assert ev.density == 4 and ev.speed > 2
    assert not ss.search([r], Q(one, strategy="rank", speedRange=[.8, 1.25]), 120).hits
    r = row("x", chain([60, 61, 62, 63]), cells=[3, 3, 3, 20])
    q = Q([{"note": [0, .25]}, {"note": [.5, .75]}], strategy="strict", edge="head")
    ev = ss.search([r], q, 120).hits[0].evidence
    s = st.scheme(r.plans[0].plan, ev.density, 120)
    assert ev.density == 6
    assert ev.speed == pytest.approx(st.speech_speed(s.map, [], (0, r.blocks[1].end)))
    assert abs(s.speed - ev.speed) > .25


def test_balanced_rank_defaults_and_override():
    notes = [{"note": [i / 2, (i + 1) / 2]} for i in range(7)]
    q = Q(notes, strategy="rank")
    assert q == ss.SpeechQuery(q.blocks, strategy="rank")
    assert (q.max_error, q.mean_error, q.rhythm_weight, q.speed_pref, q.deform_weight) == (.30, .15, 1, .4, .5)
    # Both limits are inclusive. The old gates still work when requested explicitly.
    specs = chain([60] * 7, d=.18)
    at_limit = row("a", specs, cells=[26, 23, 14, 17, 20, 20, 20])
    over_max = row("b", specs, cells=[27, 17, 18, 18, 20, 20, 20])
    over_mean = row("c", specs, cells=[24, 16, 24, 16, 24, 16, 20])
    found = ss.search([at_limit, over_max, over_mean], q, 170).hits
    assert [h.sample for h in found] == [0]
    ev = found[0].evidence
    assert (ev.max_error, ev.mean_error) == pytest.approx((.30, .15))
    assert ev.cost == pytest.approx(.15 + .4 * abs(math.log2(ev.speed)) + .5 * ev.deform)
    boosted = Q(notes, strategy="rank", rhythmWeight=4, speedPreference=1.6, deformWeight=2)
    assert ss.search([at_limit], boosted, 170).hits[0].evidence.cost == pytest.approx(4 * ev.cost)
    isolated = Q(notes, strategy="rank", rhythmWeight=2, speedPreference=0, deformWeight=0)
    assert ss.search([at_limit], isolated, 170).hits[0].evidence.cost == pytest.approx(.30)
    assert not ss.search([at_limit], Q(notes, strategy="rank", maxDeviation=.20, meanDeviation=.10), 170).hits
    assert not ss.search([at_limit], Q(notes, strategy="strict"), 170).hits


@pytest.mark.parametrize("key,limit", [
    ("rhythmWeight", 4), ("speedPreference", 1.6), ("deformWeight", 2),
    ("meanDeviation", 1), ("maxDeviation", 1),
])
def test_weight_and_deviation_limits(key, limit):
    for value in [-.001, limit + .001]:
        with pytest.raises(CoreError) as exc:
            Q([{"note": [0, 1]}], strategy="rank", **{key: value})
        assert exc.value.args_["field"] == key


def test_balanced_rank_can_prefer_a_near_speed_match_without_weakening_strict():
    notes = [{"note": [i / 2, (i + 1) / 2]} for i in range(4)]
    exact = row("exact", chain([60] * 4, .24), cells=[10] * 4)
    near = row("near", chain([60] * 4, 30 / 170), cells=[9, 11, 10, 10])
    rows = [exact, near]
    old = Q(notes, strategy="rank", speedPreference=.1, deformWeight=.03)
    assert hits(rows, old, 170) == [("exact", 0), ("near", 0)]
    assert hits(rows, Q(notes, strategy="rank"), 170) == [("near", 0), ("exact", 0)]
    assert hits(rows, Q(notes, strategy="strict"), 170) == [("exact", 0)]


def test_strict_shift_fit_and_bpm_scaling():
    # 180 BPM：半拍 = 1/6 秒；x-xx 正好落拍
    beat = 60 / 180 / 2
    r = row("s", x_xx(beat=beat), cells=[2, 1, 1], window=(0.0, 4 * beat))
    q = Q(XXX_QUERY, strategy="strict", edge="tail")
    out = ss.search([r], q, 180.0)
    assert len(out.hits) == 1
    ev = out.hits[0].evidence
    assert ev.strict and ev.error == pytest.approx(0.0, abs=0.02) and ev.plan == "target"
    # 完全拟合也计入形变与速度代价（R14.11）
    assert ev.cost >= ev.error
    assert ev.cost == pytest.approx(ev.error + ss.DEFORM_WEIGHT * ev.deform + ss.SPEED_PREF_DEFAULT * abs(math.log2(ev.speed)))
    # BPM 只缩放秒数不改密度：同一节奏型在 90 BPM 下秒数加倍、密度不变
    r2 = row("t", x_xx(beat=2 * beat), cells=[2, 1, 1], window=(0.0, 8 * beat))
    ev2 = ss.search([r2], q, 90.0).hits[0].evidence
    assert ev2.density == ev.density and ev2.speed == pytest.approx(ev.speed, rel=1e-3)
    # 纯函数：再算一次结果相同
    assert ss.search([r], q, 180.0).hits == out.hits


def test_strict_note_blocks_half_open_and_no_extra_onsets():
    beat = 0.25  # 120 BPM 的半拍
    # 第一块音符 [0, 0.5) 拍里多出一个起音 → 必须满足节奏不命中
    extra = row("e", [{"onset": 0.0, "end": 0.1}, {"onset": 0.125, "end": 0.2}, {"onset": 2 * beat, "end": 2.8 * beat}, {"onset": 3 * beat, "end": 3.8 * beat}],
                cells=[1, 3, 2, 2], window=(0.0, 4 * beat))
    q = Q(XXX_QUERY, strategy="strict")
    got = [h.first for h in ss.search([extra], q, 120.0).hits]
    assert 0 not in got
    # 必需音块固定对应：窗口 1–3 的形状对不上就不命中，不会跳到别处（R14.9）
    assert all(h.evidence.strict for h in ss.search([extra], q, 120.0).hits)


@pytest.mark.parametrize("cells,allowed", [([13,9,9,9,10,10], False), ([8,12]*3, False), ([8,12,10,10,10,10], True)])
def test_dual_gate_and_exact_targets(cells, allowed):
    r = row("x", chain([60]*7), cells=cells+[10])
    notes = [{"note": [i/2, (i+1)/2]} for i in range(7)]
    assert not ss.search([r], Q(notes, strategy="strict"), 120).hits
    got = ss.search([r], Q(notes, strategy="rank", maxDeviation=.20, meanDeviation=.10), 120).hits
    assert bool(got) == allowed
    if got:
        ev = got[0].evidence
        assert not ev.strict and ev.max_error == pytest.approx(.2)
        assert ev.mean_error == pytest.approx(.4/6)
        plan = st.scheme(r.plans[0].plan, ev.density, ev.bpm, target=(0, ev.offsets))
        assert plan.map.onsets[:-1] == [plan.map.onsets[0] + i*4000 for i in range(7)]
    unrestricted = Q(notes, strategy="rank", maxDeviation=.31, meanDeviation=.21, speedPreference=0, rhythmWeight=0, deformWeight=0)
    assert ss.search([r], unrestricted, 120).hits[0].score == 0


@pytest.mark.parametrize("mode", ["strict", "rank"])
def test_next_onset_at_end_only(mode):
    r = even_row("x", 3, .25)
    def passes(end):
        return bool(ss.search([r], Q([{"note":[0, .5]}, {"note":[.5, end]}], strategy=mode, edge="head"), 120).hits)
    assert passes(1) and not passes(1.01)


def test_any_power_of_two_density_in_strict_path():
    # 极短音块：近快密度 ≥ 16 的候选照样参与（K1）
    d = 0.012
    r = row("s", [{"onset": i * d, "end": i * d + d * 0.8} for i in range(3)], cells=[1, 1, 1], window=(0.0, 3 * d + 0.001))
    sv = st.candidates(r.plans[0].plan, 120.0)
    assert sv["near_fast"].density >= 16
    dens = sv["near_fast"].density
    q = Q([{"note": [0, 0.5 / dens * 2]}, {"note": [1 / dens, 1.5 / dens]}, {"note": [2 / dens, 2.5 / dens]}], strategy="strict")
    out = ss.search([r], q, 120.0)
    assert [(h.first, h.evidence.plan, h.evidence.density, h.evidence.strict) for h in out.hits] == [(0, "target", dens, True)]


# ---------------------------------------------------------------- 范围：整句和语段


def test_segment_scope_and_rest_adjust():
    beat = 0.25
    # 两个语段：[0,1] 块 0–1，[2,3] 块 2–3；段间停顿 0.6 秒
    specs = [{"onset": 0.0, "end": 0.2}, {"onset": 0.25, "end": 0.45}, {"onset": 1.1, "end": 1.3}, {"onset": 1.35, "end": 1.55}]
    r = row("s", specs, pauses=[(0.5, 1.05)], segments=[(0, 2), (2, 4)])
    two = [{"note": [0, 0.4]}, {"note": [0.5, 0.9]}]
    seg_only = ss.search([r], Q(two, strategy="rank", scope="segment"), 120.0)
    assert {h.first for h in seg_only.hits} == {0, 2} and all(h.evidence.scope >= 0 for h in seg_only.hits)
    sent = ss.search([r], Q(two, strategy="rank", scope="sentence"), 120.0)
    assert all(h.evidence.scope == -1 for h in sent.hits)
    # 跨语段的窗口（块 1–2）只有整句范围能算；段间休止调整只改段间整数休止
    cross = Q([{"note": [0, 0.4]}, {"note": [1.0, 1.4]}], strategy="rank", scope="sentence", cross=True)
    base = [h for h in ss.search([r], cross, 120.0).hits if h.first == 1]
    adj = [h for h in ss.search([r], Q([{"note": [0, 0.4]}, {"note": [1.0, 1.4]}], strategy="rank", scope="sentence", cross=True, restAdjust=True), 120.0).hits if h.first == 1]
    assert not base and adj  # 原方案的下个起音侵入末块，缩短休止后可用
    if adj[0].evidence.changed:
        assert all(1 <= v <= 32 for v in adj[0].evidence.rests)
        assert adj[0].evidence.cost == pytest.approx(ss.DEFORM_WEIGHT * adj[0].evidence.deform + ss.REST_WEIGHT * adj[0].evidence.changed
                                                     + ss.SPEED_PREF_DEFAULT * abs(math.log2(adj[0].evidence.speed)))


def test_rest_combos_bounded_and_default_first():
    beat = 0.25
    specs = [{"onset": 0.0 + 0.6 * k, "end": 0.2 + 0.6 * k} for k in range(5)]
    pauses = [(0.25 + 0.6 * k, 0.55 + 0.6 * k) for k in range(4)]
    r = row("s", specs, pauses=pauses, segments=[(k, k + 1) for k in range(5)])
    p = r.plans[0]
    rests = rh.target_beats(p.plan.cells, p.plan.dur, 1).rest_cells
    combos = list(ss._rest_options(r, p, 0, [1.0]*4, rests, True))
    assert 1 < len(combos) <= ss.REST_COMBOS_MAX
    assert combos[0] == ({}, 0)


# ---------------------------------------------------------------- 结果顺序


def test_result_order_and_one_hit_per_window():
    a = row("a", chain([60.4, 60.0]))
    b = row("b", chain([60.1]))
    out = ss.search([a, b], Q([{"pitch": C}]), None)
    assert [(a_b.sample, a_b.first) for a_b in out.hits] == [(0, 1), (0, 0), (1, 0)]  # a 的最好分 0 < b 的 0.2；采样内按分数


def test_build_index_from_rhythm_analysis():
    ph = [rh.Phone("k", 0.0, 0.05), rh.Phone("a", 0.05, 0.25), rh.Phone("pau", 0.25, 0.75), rh.Phone("t", 0.75, 0.8), rh.Phone("a", 0.8, 1.0),
          rh.Phone("cl", 1.0, 1.05), rh.Phone("k", 1.05, 1.1), rh.Phone("o", 1.1, 1.3)]
    blocks = rh.group_blocks(ph)
    pauses = [rh.Pause(0.3, 0.7)]
    pseg = rh.pause_segments(blocks, pauses)
    cuts = rh.find_cuts(blocks, pauses, ph)
    window = (0.0, 1.35)
    segs = rh.segments(blocks, cuts, window)
    dur = rh.durations(blocks, pauses, window)
    raw = rh.quantize_raw(dur, pseg)
    attrs = [{"midi": 60.0, "spreadCents": 5.0, "coverage": 1.0, "trend": 0.0, "relPitch": 0.0, "relLoudness": 0.0, "consonants": rh.leading_consonants(ph, b)} for b in blocks]
    analysis = ss.IndexAnalysis(
        plan=st.Plan(blocks, dur, raw.cells, pauses, [c for c in cuts if not c.merged], window, SR),
        phones=ph, pseg=pseg, segments=segs, manual_cells={}, penalty=1.0,
    )
    idx = ss.build_index("s", analysis, attrs=attrs, sustain=[b.end for b in blocks], characters=[None] * 3)
    assert [b.consonants for b in idx.blocks] == [("k",), ("t",), ("k",)]  # 促音 cl 不计入
    assert [b.lead for b in idx.blocks] == [0.0, 0.75, 1.05]
    assert [b.pseg for b in idx.blocks] == [0, 1, 1]
    assert [b.seg for b in idx.blocks] == [0, 1, 1]
    assert [(p.scope, p.first, p.stop) for p in idx.plans] == [(-1, 0, 3), (0, 0, 1), (1, 1, 3)]
    # 检索直接可用
    out = ss.search([idx], Q([{"consonants": ["t"], "vowel": "a"}, {"consonants": ["k"], "vowel": "o"}]), None)
    assert [(h.first, h.start, h.end) for h in out.hits] == [(1, 0.75, 1.3)]


def test_wire_round_trip_gives_same_results():
    import msgspec

    specs = [{"onset": 0.0, "end": 0.2, "midi": 60}, {"onset": 0.25, "end": 0.45, "midi": 64}, {"onset": 1.1, "end": 1.3, "midi": 67},
             {"onset": 1.35, "end": 1.55, "midi": 72, "sustain": None}]
    r = row("s", specs, pauses=[(0.5, 1.05)], segments=[(0, 2), (2, 4)])
    members = [[i] for i in range(4)]
    wire = msgspec.msgpack.decode(msgspec.msgpack.encode(ss.to_wire(r, members)))
    back = ss.from_wire(wire)
    assert back.blocks == r.blocks and back.gaps == pytest.approx(r.gaps)
    assert [(p.scope, p.first, p.stop, list(p.plan.cells), p.plan.window) for p in back.plans] == [(p.scope, p.first, p.stop, list(p.plan.cells), p.plan.window) for p in r.plans]
    for q, bpm in [(Q([{"pitch": C}, {"pitch": E}]), None), (Q([{"note": [0, 0.4]}, {"note": [0.5, 0.9]}], strategy="rank"), 120.0),
                   (Q([{"note": [0, 0.4]}, {"note": [1.0, 1.4]}], strategy="rank", cross=True, restAdjust=True), 150.0)]:
        a = ss.search([r], q, bpm).hits
        b = ss.search(ss.Batch.of_wires([wire]), q, bpm).hits
        assert a == b and a
