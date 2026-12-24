from pathlib import Path

from check_docs import check


def handbook(root: Path):
    for name in ("AGENTS.md", "CLAUDE.md", ".agents/skills/docs-audit/SKILL.md",
                 "docs/ROADMAP.md", "docs/README.md", "docs/product.md", "docs/features/example.md"):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("# 章节\n", encoding="utf-8")
    entry = root / "docs/README.md"
    entry.write_text("[intro](product.md#章节)\n[topic](features/example.md)\n", encoding="utf-8")
    return entry


def test_links_anchors_examples_and_reachability(tmp_path):
    entry = handbook(tmp_path)
    entry.write_text(entry.read_text() + """
## Read me
## Read me
[duplicate](#read-me-1)
[web](https://example.org)
`[not a link](fake)`
```
[example](missing)
```
""", encoding="utf-8")
    assert check(tmp_path) == []
    entry.write_text("[intro](product.md#不存在)\n[code](../bad.py)\n[out](../../outside)", encoding="utf-8")
    errors = check(tmp_path)
    assert {e.split(":")[0] for e in errors} == {
        "unknown heading", "unreachable", "broken link", "outside repository"
    }


def test_history_is_for_provenance(tmp_path):
    entry = handbook(tmp_path)
    old = tmp_path / "docs/DECISIONS.md"
    old.write_text("# 旧决定", encoding="utf-8")
    with entry.open("a", encoding="utf-8") as f:
        f.write("[依据](DECISIONS.md)\n[追溯](DECISIONS.md#旧决定)\n")
    assert len(check(tmp_path)) == 1
    assert "history link" in check(tmp_path)[0]
