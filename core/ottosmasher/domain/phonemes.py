"""音素的时间运算。调用方给同一时钟上的区间与标注，归属 ID 只用来报告冲突。"""

from __future__ import annotations

from typing import Any

EPS = 1e-6


def canonical_result(result: dict[str, Any], pauses: frozenset[str]) -> dict[str, Any]:
    """语言适配器的输出统一到内部停顿标签 pau。无音拍的音素保留空索引，不能把音节当成音拍。"""
    phones = []
    for phone in result["phones"]:
        p = {"mora": None, "word": None, **phone}
        if p["label"] in pauses and p["label"] != "pau":
            p.setdefault("orig", p["label"])
            p["label"] = "pau"
        phones.append(p)
    return {"morae": [], "words": [], "frontend": {}, **result, "phones": phones}


def _span(phones: list[dict[str, Any]]) -> tuple[float, float] | None:
    sp = [p for p in phones if p["label"] != "pau"]
    return (float(sp[0]["start"]), float(sp[-1]["end"])) if sp else None


def span_of(result: dict[str, Any] | None) -> tuple[float, float] | None:
    """一次成功结果的音素跨度（首个到末个非停顿音素）。"""
    return _span(result["phones"]) if result and result.get("phones") else None


def clip(phones: list[dict[str, Any]], start: float, end: float) -> list[dict[str, Any]]:
    """裁到 [start, end)；被裁掉一部分的非停顿音素标 ``clipped``（◐）。"""
    out = []
    for p in phones:
        if not (p["end"] > start and p["start"] < end):
            continue
        a, b = max(float(p["start"]), start), min(float(p["end"]), end)
        q = p | {"start": a, "end": b}
        if p["label"] != "pau" and (a > float(p["start"]) + EPS or b < float(p["end"]) - EPS):
            q["clipped"] = True
        out.append(q)
    return out


def merge(units: list[dict[str, Any]], start: float, end: float) -> dict[str, Any]:
    """几段（各自的可用分析：``result`` 里有 phones / morae / words）合成一个结果，音素裁到 [start, end)。

    每个输入带 ``unitId``、``ordinal``（段在文本层里的序号）。按首个非停顿音素排序；两段的非停顿音素在范围内正长度交叠 →
    ``{"conflict": {a, b, start, end, units}}``（a、b 是序号，start–end 是交叠区间的读取方本轨局部秒；不自动裁决）。
    每段去掉首尾停顿，段间空隙补一个停顿；第一段前、最后一段后的停顿保留。mora、词的序号按段依次平移；每个音素记下来自第几个输入（``seg``）。
    """
    parts = []
    for i, u in enumerate(units):
        phones = list(u["result"]["phones"])
        sp = _span(phones)
        if sp is None:
            continue
        parts.append((sp, i, u, phones))
    parts.sort(key=lambda x: (x[0][0], x[0][1]))
    speech = [clip([p for p in ph if p["label"] != "pau"], start, end) for _, _, _, ph in parts]
    for i in range(len(parts)):
        for j in range(i + 1, len(parts)):
            for x in speech[i]:
                for y in speech[j]:
                    a, b = max(x["start"], y["start"]), min(x["end"], y["end"])
                    if b - a > EPS:
                        ua, ub = parts[i][2], parts[j][2]
                        oa, ob = sorted((ua.get("ordinal") or 0, ub.get("ordinal") or 0))
                        return {"conflict": {"a": oa, "b": ob, "start": round(float(a), 6), "end": round(float(b), 6), "units": [ua["unitId"], ub["unitId"]]}}
    phones: list[dict[str, Any]] = []
    morae: list[str] = []
    words: list[Any] = []
    syllables: list[dict[str, Any]] = []
    for k, (sp, idx, u, ph) in enumerate(parts):
        res = u["result"]
        mo, wo = len(morae), len(words)
        lo = 0 if k == 0 else next(n for n, p in enumerate(ph) if p["label"] != "pau")
        hi = len(ph) if k == len(parts) - 1 else max(n for n, p in enumerate(ph) if p["label"] != "pau") + 1
        if k > 0 and phones and sp[0] > phones[-1]["end"] + EPS:
            phones.append({"label": "pau", "start": phones[-1]["end"], "end": sp[0], "mora": None, "word": None, "seg": idx})
        for p in ph[lo:hi]:
            q = dict(p)
            if q.get("mora") is not None:
                q["mora"] = int(q["mora"]) + mo
            if q.get("syllable") is not None:
                q["syllable"] = int(q["syllable"]) + len(syllables)
            if q.get("word") is not None:
                q["word"] = int(q["word"]) + wo
            q["seg"] = idx
            phones.append(q)
        morae += list(res.get("morae") or [])
        syllables.extend(res.get("syllables") or [])
        words += [w | {"moraStart": int(w["moraStart"]) + mo} if w.get("moraStart") is not None else w for w in res.get("words") or []]
    out_phones = clip(phones, start, end)
    merged = dict(parts[0][2]["result"]) if len(parts) == 1 else {"frontend": {}}
    if syllables:
        merged["syllables"] = syllables
    return merged | {"phones": out_phones, "morae": morae, "words": words}


def partial(span: tuple[float, float] | None, start: float, end: float) -> bool:
    return span is not None and (span[0] < start - EPS or span[1] > end + EPS)
