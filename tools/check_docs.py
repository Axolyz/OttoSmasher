"""Check the maintenance handbook's inline links, heading anchors and reachability."""
from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
ENTRY = "docs/README.md"
TOPICS = ("features", "architecture", "development", "learning")
ENTRY_POINTS = (
    "README.md", "README.en.md", "README.ja.md", "AGENTS.md", "CLAUDE.md",
    ".agents/skills/docs-audit/SKILL.md",
)
# Inline links are the handbook convention. Ignore fenced examples and code spans.
LINK = re.compile(r"\[[^\]\n]*\]\(([^)\s]+)\)")
HEADING = re.compile(r"^#{1,6}\s+(.+?)\s*#*\s*$")
LEGACY = {"docs/ARCHITECTURE.md", "docs/DECISIONS.md", "docs/DEVELOPMENT.md"}


def prose(path: Path):
    fence = ""
    for line_no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if marker:
            if not fence:
                fence = marker[1]
            elif marker[1].startswith(fence):
                fence = ""
            continue
        if not fence:
            yield line_no, line


def anchors(path: Path) -> set[str]:
    names = set()
    for _, line in prose(path):
        if match := HEADING.match(line):
            title = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", match[1])
            base = re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-")
            name, i = base, 0
            while name in names:
                i += 1
                name = f"{base}-{i}"
            names.add(name)
    return names


def check(root: Path) -> list[str]:
    root = root.resolve()
    docs = root / "docs"
    pages = {p for topic in TOPICS for p in (docs / topic).rglob("*.md")}
    pages.update({root / ENTRY, docs / "product.md"})
    entrances = {root / name for name in ENTRY_POINTS}
    edges = {p: set() for p in pages}
    errors = []
    for page in sorted(pages | entrances | {docs / "ROADMAP.md"}):
        if not page.is_file():
            errors.append(f"missing page: {page.relative_to(root)}")
            continue
        links_to_entry = False
        for n, line in prose(page):
            for href in LINK.findall(re.sub(r"(`+).*?\1", "code", line)):
                link = urlsplit(href)
                if link.scheme or link.netloc:
                    continue
                label = f"{page.relative_to(root)}:{n} {href}"
                target = (page.parent / unquote(link.path)).resolve() if link.path else page
                if not target.is_relative_to(root):
                    errors.append(f"outside repository: {label}")
                    continue
                if target == root / ENTRY:
                    links_to_entry = True
                rel = target.relative_to(root).as_posix()
                archived = rel in LEGACY or rel.startswith("docs/spec/")
                research = rel.startswith("docs/history/") and page in pages
                if (archived or research) and "追溯" not in line:
                    errors.append(f"history link needs explicit 追溯 label: {label}")
                if not target.exists():
                    errors.append(f"broken link: {label}")
                elif link.fragment and target.suffix == ".md" and unquote(link.fragment) not in anchors(target):
                    errors.append(f"unknown heading: {label}")
                if page in pages and target in pages:
                    edges[page].add(target)
        if page in entrances and not links_to_entry:
            errors.append(f"missing handbook link: {page.relative_to(root)} -> {ENTRY}")
    seen = set()
    todo = [root / ENTRY]
    while todo:
        node = todo.pop()
        if node not in seen:
            seen.add(node)
            todo.extend(edges[node])
    errors.extend(f"unreachable: {p.relative_to(root)}" for p in sorted(pages - seen))
    return errors


if __name__ == "__main__":
    issues = check(ROOT)
    if issues:
        print(*issues, sep="\n", file=sys.stderr)
        sys.exit(1)
    print("Maintenance handbook links and navigation OK")
