"""Every HTML shell the publisher writes is checked for duplicated ids.

The workbench shell once wrote the start tag of ``#benchmarkStatus`` twice on one line. The browser closed the first paragraph at the second one, so the page held two elements with that id and every status or error message went to the empty one."""

from __future__ import annotations

import json
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

from mamut_routing_publish.site_webapp import generate_site_webapp


class _Elements(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.ids: list[str] = []
        self.text_by_id: dict[str, str] = {}
        self._open: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        element_id = dict(attrs).get("id")
        if element_id is not None:
            self.ids.append(element_id)
            self.text_by_id.setdefault(element_id, "")
        self._open.append(element_id or "")

    def handle_endtag(self, tag: str) -> None:
        if self._open:
            self._open.pop()

    def handle_data(self, data: str) -> None:
        if self._open and self._open[-1]:
            self.text_by_id[self._open[-1]] += data


def _parse(path: Path) -> _Elements:
    parser = _Elements()
    parser.feed(path.read_text(encoding="utf-8"))
    return parser


def _build(tmp_path: Path) -> list[Path]:
    # One payload page, so the generic shell is written next to the workbench ones.
    payload = tmp_path / "site-payloads" / "benchmarks" / "index.json"
    payload.parent.mkdir(parents=True)
    payload.write_text(json.dumps({"route_path": "/benchmarks/"}), encoding="utf-8")
    generate_site_webapp(tmp_path, site_output_dir=tmp_path)
    return sorted(tmp_path.rglob("index.html"))


def test_no_generated_shell_repeats_an_id(tmp_path: Path) -> None:
    shells = _build(tmp_path)
    routes = {path.parent.relative_to(tmp_path).as_posix() for path in shells}
    assert {"workbench", "workbench/catalog", "workbench/generate", "history", "benchmarks"} <= routes
    for path in shells:
        repeated = {element_id: count for element_id, count in Counter(_parse(path).ids).items() if count > 1}
        assert repeated == {}, f"{path.relative_to(tmp_path)} repeats ids {repeated}"


def test_the_workbench_status_line_is_one_element_with_its_prompt(tmp_path: Path) -> None:
    for path in _build(tmp_path):
        if path.parent.name not in {"workbench", "catalog", "generate"}:
            continue
        parsed = _parse(path)
        assert parsed.ids.count("benchmarkStatus") == 1
        assert parsed.text_by_id["benchmarkStatus"].strip() == "Choose a city, then one of its instances."
