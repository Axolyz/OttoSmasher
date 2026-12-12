"""音素属于原素材时间线（所有者 2026-10-12【基线变更】，docs/history/QUESTIONS.md「音素回到原素材时间线、去掉父采样」）。

- 一句台词（文本层的段）只有一份当前音素，原素材上的所有音轨都读它；唯一的例外是回导成品（外面改过的声音）：
  它和从它再加工出来的音轨读“段 + 这个回导成品”那一份。键 = ``seg:<段>@<原素材或回导成品>``（measure_head / measure_run 的归属类型 ``asset_text``）。
  版本、当前头、人工修音素时间都挂在这里；在哪条轨上测的只作记录（``measure_run.asset_id``）。
- 测量结果里的时间（音素、有效范围、窗口、目标、跨度）都存**原素材秒**；每条音轨读时按自己的映射换成本轨时间，
  越出这条轨覆盖范围的音素去掉、被裁掉一部分的非停顿音素标 clipped（◐）。
- 只在盖住整句的音轨上测（对齐要整句），所以没有“半句分析”。
- 不含人声的音轨不读音素（所有者 2026-10-12）：含人声 = 开着“人声”角色，或者一个角色都没开、又不是从分离声部来的（原混音以及从它截取 / 拉平 / 回导的）。
  按角色在读取时判断，不存。
- 分析版本保留当时的段内容。当前头可沿用到同文且仍覆盖全部非停顿音素的新区间；其他版本只精确匹配，人工优先，其次最新。
- 采样只读取：读与判定区间正长度交叠的所有段的音素；任何一段没有可用音素 → 节奏不可用并写明缺哪段；
  音素裁到采样范围，被裁掉一部分的非停顿音素标 ◐；两段的非停顿音素在采样范围内交叠 → 冲突（不自动裁决）。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from typing import Any

from ..domain.mapping import FULL_TRACK_TOLERANCE, Mapping
from ..domain.phonemes import EPS, merge as merge, span_of as span_of
from .edits import SEGMENT_MAX, loads
from .errors import CoreError

OWNER = "asset_text"


def unit_id(segment: str, base: str) -> str:
    return f"seg:{segment}@{base}"


def unit_prefix(segment_id: str) -> tuple[str, str]:
    """段下所有归属的索引范围。"""
    return unit_id(segment_id, ""), f"seg:{segment_id}A"


SEGMENT_OWNER_SQL = "r.owner_id >= 'seg:' || {t}.id || '@' AND r.owner_id < 'seg:' || {t}.id || 'A'"


def is_unit(unit: str) -> bool:
    return unit.startswith("seg:") and "@" in unit


def parse(unit: str) -> tuple[str, str]:
    """``seg:<段>@<x>`` → (段, x)；x 是原素材、回导成品，或（界面按采样所在音轨拼的）某条音轨，用 ``normalize`` 换成归属。"""
    if not is_unit(unit):
        raise CoreError("speech-blocked", reason="not-a-unit")
    seg, rest = unit[len("seg:") :].split("@", 1)
    return seg, rest


def base_of(asset: Any) -> str:
    """音轨读哪一份音素：回导来的 = 那个回导成品；其余 = 原素材。"""
    return asset["reimport_id"] or asset["source_id"]


def base_sql(a: str = "a") -> str:
    return f"COALESCE({a}.reimport_id, {a}.source_id)"


def normalize(conn: sqlite3.Connection, unit: str) -> str:
    """把 ``seg:<段>@<音轨>`` 换成 ``seg:<段>@<归属>``；本来就是归属的原样返回。"""
    seg, x = parse(unit)
    r = conn.execute("SELECT source_id, reimport_id FROM sound_asset WHERE id=?", (x,)).fetchone()
    return unit_id(seg, base_of(r)) if r is not None else unit


def voiced(asset: Any) -> bool:
    """含人声：开着“人声”角色；或者一个角色都没开、又不是从分离声部来的（原混音以及从它截取 / 拉平 / 回导的）。"""
    roles = list(asset.get("roles") or [])
    return "vocal" in roles or (not roles and not asset.get("from_separation"))


def voiced_sql(a: str = "a") -> str:
    return (
        f"(EXISTS (SELECT 1 FROM asset_role vr WHERE vr.asset_id = {a}.id AND vr.role = 'vocal' AND vr.state = 'on')"
        f" OR ({a}.from_separation = 0 AND NOT EXISTS (SELECT 1 FROM asset_role vr WHERE vr.asset_id = {a}.id AND vr.state = 'on')))"
    )


def _mapping(mapping: Any) -> Mapping:
    return mapping if isinstance(mapping, Mapping) else Mapping.of(loads(mapping) if isinstance(mapping, str) else mapping)


def seg_target(seg_start: float, seg_end: float, mapping: Any, duration: float) -> tuple[float, float] | None:
    """段在资产上的目标（资产局部秒）：段区间裁到资产覆盖的原片范围再换算；完全在覆盖范围外 → None。"""
    m = _mapping(mapping)
    lo, hi = m.source_start, m.source_end
    if not (seg_end > lo and seg_start < hi):
        return None
    try:
        la, lb = max(0.0, m.to_local(max(seg_start, lo))), min(duration, m.to_local(min(seg_end, hi)))
    except CoreError:
        return None
    return (la, lb) if lb > la else None


def covers(mapping: Any, seg_start: float, seg_end: float) -> bool:
    """音轨盖住整句（容差同默认轨的 20 ms）：只有这样的轨能拿来测这句的音素。"""
    m = _mapping(mapping)
    return m.source_start <= seg_start + FULL_TRACK_TOLERANCE and m.source_end >= seg_end - FULL_TRACK_TOLERANCE


def analysis_track(conn: sqlite3.Connection, source_id: str) -> str | None:
    """原片的分析音轨（采样详情 / 批量 / 原片页「语音分析」的默认、自动准备的整轨 F0）：默认人声轨；没有就是原混音（原片默认音频流的那条）。原片不可用 → None。"""
    row = conn.execute(
        "SELECT (SELECT asset_id FROM default_track WHERE source_id = src.id AND role = 'vocal') AS vox, src.default_audio_stream AS ord"
        " FROM source src WHERE src.id = ? AND src.media_state = 'available'",
        (source_id,),
    ).fetchone()
    if row is None:
        return None
    if row["vox"] is not None:
        return row["vox"]
    r = conn.execute(
        "SELECT id FROM sound_asset WHERE source_id = ? AND origin = 'stream' ORDER BY (stream_ordinal IS ?) DESC, stream_ordinal LIMIT 1",
        (source_id, row["ord"]),
    ).fetchone()
    return r[0] if r else None


def content_matches(run: Any, seg: Any) -> bool:
    return (
        run["seg_text"] is not None
        and run["seg_text"] == seg["text"]
        and run["seg_start"] is not None
        and run["seg_end"] is not None
        and abs(float(run["seg_start"]) - float(seg["start"])) < EPS
        and abs(float(run["seg_end"]) - float(seg["end"])) < EPS
    )


def boundary_fit(run: Any, seg: Any) -> str | None:
    """可否沿用既有标注。只比较原片秒，不修改测量输入，也不表示新增范围已经过检查。"""
    if content_matches(run, seg):
        return "exact"
    if run["seg_text"] is None or run["seg_text"] != seg["text"]:
        return None
    lo, hi = run["span_start"], run["span_end"]
    if lo is None or hi is None or hi <= lo or lo + EPS < seg["start"] or hi > seg["end"] + EPS:
        return None
    if run["seg_start"] is None or run["seg_end"] is None:
        return None
    return "extended" if seg["start"] < run["seg_start"] - EPS or seg["end"] > run["seg_end"] + EPS else "trimmed"


def pick_usable(runs: list[Any], seg: Any, head_run: str | None) -> Any | None:
    """与 _pick_sql 一致。历史版本须精确匹配，避免扩大范围时意外启用旧标注。"""
    fallback = None
    for r in runs:  # created_at、rowid 降序
        if r["status"] != "ok":
            continue
        if r["id"] == head_run and boundary_fit(r, seg):
            return r
        if content_matches(r, seg) and (fallback is None or (r["manual"] and not fallback["manual"])):
            fallback = r
    return fallback


def edit_impact(conn: sqlite3.Connection, sid: str, fields: dict[str, Any]) -> dict[str, Any]:
    """编辑前后各归属实际读取的版本，只取元数据。没有可用版本也返回头版本，供提交时检查。"""
    groups: dict[str, list[sqlite3.Row]] = {}
    versions: dict[str, int] = {}
    for r in conn.execute(
        "SELECT r.owner_id, r.id, r.status, r.manual, r.seg_text, r.seg_start, r.seg_end, r.span_start, r.span_end,"
        " h.run_id, h.version FROM measure_run r LEFT JOIN measure_head h"
        " ON h.owner_id=r.owner_id AND h.owner_type=r.owner_type AND h.kind=r.kind"
        " WHERE r.owner_type=? AND r.kind='alignment' AND r.owner_id>=? AND r.owner_id<? AND r.status='ok'"
        " ORDER BY r.created_at DESC, r.rowid DESC", (OWNER, *unit_prefix(sid)),
    ):
        groups.setdefault(r["owner_id"], []).append(r)
        if r["version"] is not None:
            versions[r["owner_id"]] = r["version"]
    impacts = []
    if groups:
        before = dict(conn.execute('SELECT start, "end", text, deleted FROM text_segment WHERE id=?', (sid,)).fetchone())
        after = before | fields
        for uid, rows in groups.items():
            head = rows[0]["run_id"]
            old = None if before["deleted"] else pick_usable(rows, before, head)
            if old is None:
                continue
            new = None if after["deleted"] else pick_usable(rows, after, head)
            impacts.append({
                "unitId": uid, "runId": old["id"], "manual": bool(old["manual"]),
                "nextRunId": new["id"] if new else None, "boundaryFit": boundary_fit(new, after) if new else None,
            })
    return {"alignmentImpacts": impacts, "alignmentVersions": versions}


def invalidate_editors(conn: sqlite3.Connection, sid: str) -> None:
    """时间或文字变化使已打开的手修草稿过期。保留当前版本指向。"""
    conn.execute(
        "UPDATE measure_head SET version=version+1 WHERE owner_type=? AND kind='alignment' AND owner_id>=? AND owner_id<?",
        (OWNER, *unit_prefix(sid)),
    )


def runs_for(conn: sqlite3.Connection, unit: str) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT * FROM measure_run WHERE owner_type=? AND owner_id=? AND kind='alignment' ORDER BY created_at DESC, rowid DESC",
        (OWNER, unit),
    ).fetchall()


def head_id(conn: sqlite3.Connection, unit: str) -> str | None:
    r = conn.execute("SELECT run_id FROM measure_head WHERE owner_type=? AND owner_id=? AND kind='alignment'", (OWNER, unit)).fetchone()
    return r[0] if r else None


def usable_run(conn: sqlite3.Connection, unit: str, seg: Any) -> sqlite3.Row | None:
    return pick_usable(runs_for(conn, unit), seg, head_id(conn, unit))


# ---------------------------------------------------------------- 时间换算：测量音轨局部秒 → 原素材秒（采纳时）；原素材秒 → 读取方本轨（读取时）


def _shift(res: dict[str, Any], fn: Callable[[float], float]) -> dict[str, Any]:
    phones = []
    for p in res.get("phones") or []:
        q = dict(p) | {"start": round(fn(float(p["start"])), 6), "end": round(fn(float(p["end"])), 6)}
        if p.get("eff") is not None:
            q["eff"] = [round(fn(float(p["eff"][0])), 6), round(fn(float(p["eff"][1])), 6)]
        phones.append(q)
    out = dict(res) | {"phones": phones}
    if res.get("window") is not None:
        out["window"] = [round(fn(float(res["window"][0])), 6), round(fn(float(res["window"][1])), 6)]
    return out


def to_source(res: dict[str, Any], mapping: Any) -> dict[str, Any]:
    """测量结果（测量音轨局部秒）→ 原素材秒。"""
    m = _mapping(mapping)
    return _shift(res, lambda t: m.to_source(min(max(t, 0.0), m.duration)))


def to_reader(phones: list[dict[str, Any]], mapping: Any) -> list[dict[str, Any]]:
    """音素（原素材秒）→ 读取方本轨局部秒：完全在这条轨覆盖范围外的去掉，被裁掉一部分的非停顿音素标 clipped。
    每个输出音素记下它在原结果里的序号（``i``，人工修时间用）。"""
    m = _mapping(mapping)
    lo, hi = m.source_start, m.source_end
    out = []
    for i, p in enumerate(phones):
        s0, s1 = float(p["start"]), float(p["end"])
        if not (s1 > lo + EPS and s0 < hi - EPS) and not (s1 - s0 <= EPS and lo - EPS <= s0 <= hi + EPS):
            continue  # 不在这条轨覆盖的范围里（零长度的停顿在范围内照留）
        a, b = max(s0, lo), min(s1, hi)
        q = dict(p) | {"start": round(m.to_local(a), 6), "end": round(m.to_local(b), 6), "i": i}
        if p.get("eff") is not None:
            e0, e1 = max(float(p["eff"][0]), lo), min(float(p["eff"][1]), hi)
            if e1 > e0:
                q["eff"] = [round(m.to_local(e0), 6), round(m.to_local(e1), 6)]
            else:
                q.pop("eff")
        if p["label"] != "pau" and (a > s0 + EPS or b < s1 - EPS):
            q["clipped"] = True
        out.append(q)
    return out


# ---------------------------------------------------------------- SQL：采样读哪些段（列表状态、检索索引的失效键、固定结果的快照）


def _segs(s: str, a: str, *, full_range: bool = False) -> str:
    start, stop = ("src_start", "src_end") if full_range else ("tag_judge_start", "tag_judge_end")
    return (
        f"t.source_id = {a}.source_id AND t.deleted = 0 AND t.start < {s}.{stop} AND t.\"end\" > {s}.{start}"
        f" AND t.start > {s}.{start} - {SEGMENT_MAX + 1e-6}"
    )


def _runs(a: str, extra: str = "") -> str:
    return (
        f"FROM measure_run r WHERE r.owner_type = 'asset_text' AND r.kind = 'alignment' AND r.owner_id = 'seg:' || t.id || '@' || {base_sql(a)}{extra}"
    )


_HEAD = "(SELECT h.run_id FROM measure_head h WHERE h.owner_type = 'asset_text' AND h.owner_id = r.owner_id AND h.kind = 'alignment')"


def _usable(a: str) -> str:
    return _runs(a, f""" AND r.status = 'ok' AND r.seg_text = t.text AND (
        (abs(r.seg_start - t.start) < {EPS} AND abs(r.seg_end - t."end") < {EPS})
        OR (r.id = {_HEAD} AND r.seg_start IS NOT NULL AND r.seg_end IS NOT NULL
            AND r.span_end > r.span_start AND r.span_start + {EPS} >= t.start AND r.span_end <= t."end" + {EPS}))""")


def _pick_sql(a: str, field: str) -> str:
    return (f"(SELECT {field} {_usable(a)} ORDER BY (r.id = {_HEAD}) DESC,"
            " r.manual DESC, r.created_at DESC, r.rowid DESC LIMIT 1)")


def state_sql(s: str = "s", a: str = "a") -> str:
    """语音分析状态（列表）：novoice（采样所在的轨不含人声）> stale（段改过待重新分析）> incomplete（读到的段有的还没分析）> failed > none
    > partial（◐）/ manual / ok。``a`` = 采样所在资产的别名。
    partial（◐）= 只读到某段的一部分：采样的原素材起止没有盖住读到的某一段。"""
    flags = (
        f"SELECT EXISTS (SELECT 1 {_usable(a)}) AS u,"
        f" EXISTS (SELECT 1 {_runs(a, ' AND r.status = ' + chr(39) + 'ok' + chr(39))}) AS ok,"
        f" EXISTS (SELECT 1 {_runs(a, ' AND r.status = ' + chr(39) + 'failed' + chr(39))}) AS fl,"
        f" {_pick_sql(a, 'r.manual')} AS man,"
        f" ({s}.src_start > t.start + 1e-6 OR {s}.src_end < t.\"end\" - 1e-6) AS part"
        f" FROM text_segment t WHERE {_segs(s, a)}"
    )
    return (
        f"(CASE WHEN NOT {voiced_sql(a)} THEN 'novoice' ELSE (SELECT CASE WHEN COUNT(*) = 0 THEN 'none'"
        " WHEN SUM(u = 0 AND ok = 1) > 0 THEN 'stale'"
        " WHEN SUM(u) = COUNT(*) THEN (CASE WHEN MAX(part) = 1 THEN 'partial' WHEN MAX(man) = 1 THEN 'manual' ELSE 'ok' END)"
        " WHEN SUM(u) > 0 THEN 'incomplete'"
        " WHEN SUM(fl) > 0 THEN 'failed' ELSE 'none' END"
        f" FROM ({flags})) END)"
    )


def reads_sql(s: str = "s", a: str = "a", *, full_range: bool = False) -> str:
    """采样读到的段与各段用的音素版本的签名（检索索引的失效键、固定结果的“分析变了”判断）：
    段的编号、区间、文本、说话人 + 可用版本（没有 = '-'）。没有读到段、或采样所在的轨不含人声 → NULL。"""
    pick = _pick_sql(a, "r.id || ':' || r.manual")
    return (
        f"(CASE WHEN {voiced_sql(a)} THEN (SELECT group_concat(x, ',') FROM (SELECT t.id || '|' || t.start || '|' || t.\"end\" || '|' || t.text || '|' || t.speakers || '|' || COALESCE("
        f"{pick}, '-') AS x FROM text_segment t WHERE {_segs(s, a, full_range=full_range)} ORDER BY t.start, t.\"end\", t.id)) END)"
    )
