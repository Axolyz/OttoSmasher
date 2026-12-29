"""独立音素组（DECISIONS §4）。组在一种声音内容的原片时间线上，文字只是可选来源。
采样和加工读取采用版本的非停顿跨度。文字一致性只用于复查和安排重测。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from ..domain.mapping import FULL_TRACK_TOLERANCE, Mapping
from ..domain.phonemes import EPS, merge as merge, span_of as span_of
from .edits import SEGMENT_MAX
from .json_codec import loads
from .errors import CoreError

OWNER = "asset_text"


def unit_id(segment: str, base: str) -> str:
    """首次从台词创建时使用稳定的去重键，避免并发任务重复建组。此后仅查组表。"""
    return "ph:" + uuid5(NAMESPACE_URL, f"otto/phonemes/{base}/{segment}").hex


def linked_id(conn: sqlite3.Connection, segment: str, base: str) -> str:
    row = conn.execute("SELECT id FROM phoneme_group WHERE seed_segment_id=? AND content_id=?", (segment, base)).fetchone()
    return row[0] if row else unit_id(segment, base)


def register(conn: sqlite3.Connection, uid: str, asset: Any, segment: str | None) -> None:
    conn.execute("INSERT INTO phoneme_group(id,source_id,content_id,seed_segment_id) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING",
                 (uid, asset["source_id"], base_of(asset), segment))
    row = conn.execute("SELECT content_id,seed_segment_id FROM phoneme_group WHERE id=?", (uid,)).fetchone()
    if tuple(row) != (base_of(asset), segment):
        raise CoreError("speech-blocked", reason="other-source")


SEGMENT_OWNER_SQL = "r.owner_id IN (SELECT l.group_id FROM phoneme_group_segment l WHERE l.segment_id={t}.id)"


def inherit_links(conn: sqlite3.Connection, plan: list[dict]) -> None:
    """只沿本批拆合的确定来源传递关联。撤销靠软删除过滤，不改测量快照。"""
    removed = {p["id"] for p in plan if p["entity"] == "segment" and p["diffs"].get("deleted", (None, False))[1]}
    for p in plan:
        if p["entity"] != "segment" or p["op"] != "create":
            continue
        fields = {k: pair[1] for k, pair in p["diffs"].items()}
        provenance = fields.get("provenance")
        parents = provenance.get("from") if isinstance(provenance, dict) else None
        if not isinstance(parents, list):
            continue
        for parent in parents:
            if not isinstance(parent, str) or parent not in removed:
                continue
            conn.execute(
                "INSERT INTO phoneme_group_segment(group_id,segment_id)"
                " SELECT g.id,t.id FROM phoneme_group_segment l JOIN phoneme_group g ON g.id=l.group_id"
                " JOIN text_segment t ON t.id=? AND t.source_id=g.source_id"
                ' WHERE l.segment_id=? AND g.lo<t."end" AND g.hi>t.start'
                " ON CONFLICT DO NOTHING", (p["id"], parent))


def linked_segments(conn: sqlite3.Connection, uid: str) -> list[sqlite3.Row]:
    return conn.execute(
        'SELECT t.* FROM phoneme_group_segment l JOIN text_segment t ON t.id=l.segment_id'
        ' WHERE l.group_id=? AND t.deleted=0 ORDER BY t.start,t."end",t.id', (uid,)).fetchall()


def speakers(rows: list[sqlite3.Row]) -> list[str]:
    """多句共同解释一个组时保留所有参与者，不猜单一说话人。"""
    return list(dict.fromkeys(name for row in rows for name in loads(row["speakers"])))


def active_links(conn: sqlite3.Connection, sid: str, base: str) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT c.uid FROM phoneme_group_segment l JOIN phoneme_current c ON c.uid=l.group_id"
        " WHERE l.segment_id=? AND c.content_id=? AND c.enabled=1 ORDER BY c.lo,c.hi,c.uid",
        (sid, base)).fetchall()


def is_unit(unit: str) -> bool:
    return unit.startswith("ph:") or unit.startswith("seg:") and "@" in unit


def base_of(asset: Any) -> str:
    return asset["content_id"]


def base_sql(a: str = "a") -> str:
    return f"{a}.content_id"


def normalize(conn: sqlite3.Connection, unit: str) -> str:
    """旧客户端仍可传 seg:<段>@<轨道>。迁移后的旧组 ID 优先原样解析。"""
    if not unit.startswith("seg:") or "@" not in unit or conn.execute("SELECT 1 FROM phoneme_group WHERE id=?", (unit,)).fetchone():
        return unit
    sid, key = unit[4:].split("@", 1)
    a = conn.execute("SELECT content_id FROM sound_asset WHERE id=?", (key,)).fetchone()
    return linked_id(conn, sid, a[0] if a else key)


def current(conn: sqlite3.Connection, content: str, start: float, end: float) -> list[sqlite3.Row]:
    """原片秒。与 state_sql / reads_sql 共用同一采用视图，端点相接不算。"""
    return conn.execute(
        "SELECT * FROM phoneme_current WHERE enabled=1 AND content_id=? AND lo<? AND hi>? ORDER BY lo,hi,uid",
        (content, end, start),
    ).fetchall()


def review(run: Any, seg: Any) -> str:
    if seg and not seg["deleted"] and seg["id"] != run["segment_id"]:
        return "linked"
    if run["segment_id"] is None:
        return "independent"
    if seg is None or seg["deleted"]:
        return "detached"
    if run["seg_text"] != seg["text"]:
        return "text"
    return boundary_fit(run, seg) or "timing"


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


def edit_impact(conn: sqlite3.Connection, sid: str, fields: dict[str, Any]) -> dict[str, Any]:
    """台词编辑只影响一致性，不会替换或停用标注。"""
    versions, impacts = {}, []
    seg = dict(conn.execute('SELECT id, start, "end", text, deleted FROM text_segment WHERE id=?', (sid,)).fetchone()) | fields
    for r in conn.execute("SELECT c.* FROM phoneme_current c JOIN phoneme_group_segment l ON c.uid=l.group_id WHERE l.segment_id=? AND c.enabled=1", (sid,)):
        versions[r["uid"]] = r["head_version"]
        impacts.append({"unitId": r["uid"], "runId": r["id"], "manual": bool(r["manual"]),
                        "nextRunId": r["id"], "boundaryFit": None if seg["deleted"] else boundary_fit(r, seg),
                        "review": review(r, seg)})
    return {"alignmentImpacts": impacts, "alignmentVersions": versions}


def runs_for(conn: sqlite3.Connection, unit: str) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT * FROM measure_run WHERE owner_type=? AND owner_id=? AND kind='alignment' ORDER BY created_at DESC, rowid DESC",
        (OWNER, unit),
    ).fetchall()


def usable_run(conn: sqlite3.Connection, unit: str, seg: Any) -> sqlite3.Row | None:
    """台词准备状态，只判断采用的标注能否解释当前台词。"""
    r = conn.execute("SELECT * FROM phoneme_current WHERE uid=? AND enabled=1", (unit,)).fetchone()
    return r if r is not None and boundary_fit(r, seg) else None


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


def max_span_sql(a: str = "a", *, before: str | None = None) -> str:
    """当前内容中最长的启用音素组，原片秒。起点不早于整批判定终点的组不可能被读到。"""
    bound = f" AND lo<{before}" if before is not None else ""
    return f"(SELECT MAX(hi-lo) + {EPS} FROM phoneme_group WHERE enabled=1 AND content_id={base_sql(a)}{bound})"


def _interval(s: str, a: str, full_range: bool = False, *, max_span: str | None = None) -> str:
    lo, hi = ("src_start", "src_end") if full_range else ("tag_judge_start", "tag_judge_end")
    overlap = f"g.enabled=1 AND g.content_id={base_sql(a)} AND g.lo<{s}.{hi} AND g.hi>{s}.{lo}"
    # g.hi > start implies g.lo >= start - max_span. Still apply both strict overlap tests.
    return overlap if max_span is None else f"{overlap} AND g.lo >= {s}.{lo} - {max_span}"


def state_sql(s: str = "s", a: str = "a", *, max_span: str | None = None) -> str:
    """采样状态由实际发音决定。只有完全没有可读标注时才显示台词准备状态。"""
    # SQLite 保持 CROSS JOIN 的顺序。先按原片和时间找段，再按组查历史，避免每个未分析采样扫描全库测量。
    return f"""(CASE WHEN NOT {voiced_sql(a)} THEN 'novoice' ELSE COALESCE(
        (SELECT CASE WHEN COUNT(*)=0 THEN NULL
          WHEN MAX(g.lo<{s}.src_start-{EPS} OR g.hi>{s}.src_end+{EPS}) THEN 'partial'
          WHEN MAX(g.manual) THEN 'manual' ELSE 'ok' END FROM phoneme_current g WHERE {_interval(s, a, max_span=max_span)}),
        (SELECT CASE WHEN MAX(r.status='ok') THEN 'stale' WHEN MAX(r.status='failed') THEN 'failed' ELSE 'none' END
         FROM text_segment t CROSS JOIN phoneme_group_segment l ON l.segment_id=t.id
         CROSS JOIN phoneme_group p ON p.id=l.group_id AND p.content_id={base_sql(a)}
         CROSS JOIN measure_run r ON r.owner_id=p.id AND r.owner_type='asset_text' AND r.kind='alignment'
         WHERE {_segs(s,a)} AND p.enabled=1 AND NOT EXISTS
           (SELECT 1 FROM measure_head h WHERE h.owner_id=p.id AND h.owner_type='asset_text' AND h.kind='alignment'))
        ) END)"""


def has_analysis_sql(s: str = "s", a: str = "a", *, max_span: str | None = None) -> str:
    """等价于列表状态为 ok、manual 或 partial。只需找到一组采用标注，无需判断手修、裁切或未采用的原因。"""
    return f"{voiced_sql(a)} AND EXISTS (SELECT 1 FROM phoneme_current g WHERE {_interval(s, a, max_span=max_span)})"


def reads_sql(s: str = "s", a: str = "a", *, full_range: bool = False,
              voiced: str | None = None, max_span: str | None = None) -> str:
    """索引只依赖实际采用的版本及其说话人，忽略邻句的字幕留白。
    旧组保留原签名的格式，但取测量快照，以免未改变的已选录音因迁移失效。"""
    return f"""(CASE WHEN {voiced or voiced_sql(a)} THEN (SELECT group_concat(x, ',') FROM (
        SELECT (CASE WHEN g.uid LIKE 'seg:%' THEN g.segment_id || '|' || g.seg_start || '|' || g.seg_end || '|' || g.seg_text
                     ELSE g.uid END) || '|' || COALESCE((SELECT group_concat(v.speakers,';') FROM
                     (SELECT speakers FROM phoneme_links WHERE group_id=g.uid ORDER BY start,"end",segment_id) v),'[]') || '|' || g.id || ':' || g.manual AS x
        FROM phoneme_current g
        WHERE {_interval(s, a, full_range, max_span=max_span)} ORDER BY g.lo,g.hi,g.uid)) END)"""
