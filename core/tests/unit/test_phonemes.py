"""无模型的语言适配测试。只验证数据约定和时间运算。"""

from dataclasses import replace

import pytest

from ottosmasher import lang
from ottosmasher.core.errors import CoreError
from ottosmasher.domain import phonemes


def test_syllables_and_pauses_do_not_require_morae(monkeypatch, tmp_path):
    def align(item, syllable, cache):
        t = item["start"]
        return {
            "phones": [
                {"label": "sil", "start": t, "end": t + .25},
                {"label": item["label"], "start": t + .25, "end": t + .75, "syllable": 0},
            ],
            "syllables": [syllable],
        }

    runtime = lang.AlignmentRuntime(lambda text: text, align, [], frozenset({"sil"}))
    profile = replace(lang.get("ja"), code="test", open_alignment=lambda params, device: runtime)
    monkeypatch.setitem(lang._cache, "test", profile)
    rt = lang.open_alignment({"versions": {"language": "test"}}, None)
    a = rt.align({"start": 0, "label": "an"}, {"label": "an", "tone": "3"}, tmp_path)
    b = rt.align({"start": 1, "label": "AH"}, {"label": "ah", "stress": "1"}, tmp_path)
    assert a["phones"][0]["orig"] == "sil" and a["phones"][0]["label"] == "pau"
    assert phonemes.span_of(a) == (.25, .75)
    merged = phonemes.merge([{"unitId": "b", "result": b}, {"unitId": "a", "result": a}], .3, 2)
    phones = [p for p in merged["phones"] if p["label"] != "pau"]
    assert merged["morae"] == [] and all(p["mora"] is None for p in phones)
    assert phones[0]["clipped"] and [p["syllable"] for p in phones] == [0, 1]
    assert merged["syllables"] == [{"label": "an", "tone": "3"}, {"label": "ah", "stress": "1"}]


@pytest.mark.parametrize("code", ["en", "zh"])
def test_unregistered_language_never_loads_japanese(code):
    with pytest.raises(CoreError) as exc:
        lang.open_alignment({"versions": {"language": code}}, None)
    assert exc.value.code == "language-unsupported"
