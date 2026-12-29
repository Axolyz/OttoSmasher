from pathlib import Path

from check_docs import ENTRY_POINTS, check


def handbook(root: Path):
    for name in (*ENTRY_POINTS, "docs/ROADMAP.md", "docs/README.md", "docs/product.md", "docs/features/example.md"):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        body = "# 章节\n"
        if name in ENTRY_POINTS:
            prefix = "../" * (len(Path(name).parts) - 1)
            body += f"[开发导航]({prefix}docs/README.md)\n"
        path.write_text(body, encoding="utf-8")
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


def test_learning_lesson_must_be_linked_and_point_to_real_files(tmp_path):
    entry = handbook(tmp_path)
    lesson = tmp_path / "docs/learning/01-overview/startup.md"
    lesson.parent.mkdir(parents=True)
    lesson.write_text("[demo](startup.html)", encoding="utf-8")
    assert {error.split(":")[0] for error in check(tmp_path)} == {"unreachable", "broken link"}
    lesson.with_suffix(".html").write_text("<title>Startup</title>", encoding="utf-8")
    with entry.open("a", encoding="utf-8") as f:
        f.write("[lesson](learning/01-overview/startup.md)\n")
    assert check(tmp_path) == []


def test_history_is_for_provenance(tmp_path):
    entry = handbook(tmp_path)
    old = tmp_path / "docs/DECISIONS.md"
    old.write_text("# 旧决定", encoding="utf-8")
    with entry.open("a", encoding="utf-8") as f:
        f.write("[依据](DECISIONS.md)\n[追溯](DECISIONS.md#旧决定)\n")
    assert len(check(tmp_path)) == 1
    assert "history link" in check(tmp_path)[0]


def test_public_and_agent_entrances(tmp_path):
    handbook(tmp_path)
    (tmp_path / "README.md").write_text("`[导航](docs/README.md)`", encoding="utf-8")
    (tmp_path / "README.en.md").write_text("[Setup](docs/README.md#missing)", encoding="utf-8")
    (tmp_path / "README.ja.md").write_text("[開発](docs/product.md)", encoding="utf-8")
    (tmp_path / "AGENTS.md").write_text("[rules](CLAUDE.md)", encoding="utf-8")
    assert set(check(tmp_path)) == {
        "missing handbook link: README.md -> docs/README.md",
        "unknown heading: README.en.md:1 docs/README.md#missing",
        "missing handbook link: README.ja.md -> docs/README.md",
        "missing handbook link: AGENTS.md -> docs/README.md",
    }
