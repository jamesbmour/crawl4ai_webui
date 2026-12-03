"""Read-only analysis of stored pages: site audit, run comparison, RAG chunks.

Every function takes the rows returned by storage.get_page_fields().
"""
from __future__ import annotations

import hashlib
import re
from collections import defaultdict
from typing import Any
from urllib.parse import urlsplit, urlunsplit

THIN_CONTENT_WORDS = 100
LIST_CAP = 100


def _norm(url: str) -> str:
    """Compare URLs without their fragment or a trailing slash."""
    parts = urlsplit(url.strip())
    path = parts.path.rstrip("/") or "/"
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), path, parts.query, ""))


def _ref(page: dict[str, Any]) -> dict[str, Any]:
    return {"url": page["url"], "index": page["index"]}


def _text(page: dict[str, Any]) -> str:
    return (page.get("markdown") or "").strip()


def _groups(pages: list[dict[str, Any]], key) -> list[dict[str, Any]]:
    by_key: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for page in pages:
        value = key(page)
        if value:
            by_key[value].append(_ref(page))
    return [{"key": k, "pages": v} for k, v in by_key.items() if len(v) > 1][:LIST_CAP]


def audit(pages: list[dict[str, Any]]) -> dict[str, Any]:
    """Broken pages (with the pages linking to them), missing metadata,
    duplicate titles and content, and thin pages."""
    referrers: dict[str, set[str]] = defaultdict(set)
    for page in pages:
        for link in page.get("internal_links") or []:
            href = link.get("href") if isinstance(link, dict) else None
            if href and page.get("url") and _norm(href) != _norm(page["url"]):
                referrers[_norm(href)].add(page["url"])

    pages = [p for p in pages if p.get("url")]
    ok = [p for p in pages if p["success"]]
    broken = []
    for page in pages:
        if page["success"]:
            continue
        linked_from = sorted(referrers.get(_norm(page["url"]), ()))
        broken.append({
            **_ref(page),
            "status_code": page.get("status_code"),
            "error": page.get("error_message"),
            "referrers": linked_from[:10],
            "referrer_count": len(linked_from),
        })

    thin = []
    for page in ok:
        words = len(_text(page).split())
        if words < THIN_CONTENT_WORDS:
            thin.append({**_ref(page), "words": words})

    return {
        "pages": len(pages),
        "broken": broken[:LIST_CAP],
        "missing_title": [_ref(p) for p in ok if not (p.get("title") or "").strip()][:LIST_CAP],
        "missing_description": [_ref(p) for p in ok if not (p.get("description") or "").strip()][:LIST_CAP],
        "duplicate_titles": _groups(ok, lambda p: (p.get("title") or "").strip()),
        "duplicate_content": [
            {"key": group["pages"][0]["url"], "pages": group["pages"]}
            for group in _groups(ok, lambda p: _text(p) and hashlib.sha1(_text(p).encode()).hexdigest())
        ],
        "thin_content": thin[:LIST_CAP],
    }


def compare_runs(old: list[dict[str, Any]], new: list[dict[str, Any]]) -> dict[str, Any]:
    """What changed between two runs of the same crawl, matched by URL."""
    before = {_norm(p["url"]): p for p in old if p.get("url")}
    after = {_norm(p["url"]): p for p in new if p.get("url")}
    changed, now_failing, now_ok = [], [], []
    unchanged = 0
    for key, page in after.items():
        prev = before.get(key)
        if prev is None:
            continue
        if prev["success"] and not page["success"]:
            now_failing.append({**_ref(page), "status_code": page.get("status_code")})
        elif page["success"] and not prev["success"]:
            now_ok.append(_ref(page))
        elif _text(prev) != _text(page):
            changed.append({**_ref(page), "delta_chars": len(_text(page)) - len(_text(prev))})
        else:
            unchanged += 1
    return {
        "added": [_ref(p) for k, p in after.items() if k not in before][:LIST_CAP],
        "removed": [_ref(p) for k, p in before.items() if k not in after][:LIST_CAP],
        "changed": changed[:LIST_CAP],
        "now_failing": now_failing[:LIST_CAP],
        "now_ok": now_ok[:LIST_CAP],
        "unchanged": unchanged,
    }


_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


def _split(text: str, max_chars: int) -> list[str]:
    """Pack paragraphs into pieces of at most max_chars."""
    if len(text) <= max_chars:
        return [text]
    pieces: list[str] = []
    current = ""
    for para in re.split(r"\n\s*\n", text):
        while len(para) > max_chars:
            if current:
                pieces.append(current)
                current = ""
            pieces.append(para[:max_chars])
            para = para[max_chars:]
        candidate = f"{current}\n\n{para}" if current else para
        if len(candidate) <= max_chars:
            current = candidate
        else:
            pieces.append(current)
            current = para
    if current.strip():
        pieces.append(current)
    return pieces


def chunk_markdown(markdown: str, max_chars: int = 2000) -> list[tuple[str, str]]:
    """Split markdown at headings into (heading path, text) chunks of at most
    max_chars. A heading with no text of its own stays with the section below it."""
    sections: list[tuple[str, str]] = []
    stack: list[tuple[int, str]] = []
    lines: list[str] = []
    path = ""
    has_body = False
    fence = False

    def flush() -> None:
        text = "\n".join(lines).strip()
        if text:
            sections.extend((path, piece) for piece in _split(text, max_chars))

    for line in markdown.splitlines():
        stripped = line.strip()
        if stripped.startswith(("```", "~~~")):
            fence = not fence
        heading = None if fence else _HEADING.match(line)
        if heading:
            if has_body:
                flush()
                lines, has_body = [], False
            level = len(heading.group(1))
            stack = [(lvl, title) for lvl, title in stack if lvl < level] + [(level, heading.group(2))]
            path = " > ".join(title for _, title in stack)
        elif stripped:
            has_body = True
        lines.append(line)
    flush()
    return sections


if __name__ == "__main__":
    md = "# Guide\n## Install\npip install x\n\n## Use\n```\n# not a heading\n```\n" + "word " * 30
    chunks = chunk_markdown(md, max_chars=60)
    assert chunks[0] == ("Guide > Install", "# Guide\n## Install\npip install x"), chunks[0]
    assert chunks[1][0] == "Guide > Use" and "# not a heading" in chunks[1][1], chunks[1]
    assert all(len(text) <= 60 for _, text in chunks)
    print("ok", len(chunks), "chunks")
