"""Filters are controls that suit what they filter.

Every filter was a dropdown, the size among them: one size at a time, picked from
a list of up to a hundred values. The size is now a range with two thumbs that
steps over the sizes that exist, and a filter with a handful of choices is a row
of toggles. The renderers are extracted from the asset and run under node.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SITE_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "site.js"
FUNCTIONS = ("escapeHtml", "parseSizeRange", "sizeRangeMatches", "rangeValueText", "renderRangeFilter", "renderChoiceFilter")

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _run(expression: str):
    source = SITE_JS.read_text(encoding="utf-8")
    parts = ["const CHIP_FILTER_MAX_OPTIONS = 5;"]
    for name in FUNCTIONS:
        found = re.search(rf"^function {name}\(.*?^\}}", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    script = "\n".join(parts) + f"\nconsole.log(JSON.stringify({expression}));"
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(result.stdout)


@node
def test_size_range_reads_a_range_a_single_size_and_ignores_anything_else() -> None:
    assert _run('["25-100", "100", "400-50", "", "n=100", "abc", null].map(parseSizeRange)') == [
        {"low": 25, "high": 100}, {"low": 100, "high": 100}, {"low": 50, "high": 400}, None, None, None, None]
    assert _run('[["25-100", 25], ["25-100", 100], ["25-100", 101], ["100", 100], ["100", 99], ["", 7], ["junk", 7]]'
                '.map(([text, count]) => sizeRangeMatches(text, count))') == [True, True, False, True, False, True, True]


@node
def test_range_slider_steps_over_the_sizes_that_exist() -> None:
    sizes = [100, 25, 50, 1000, 25, 200, 400]
    html = _run(f'renderRangeFilter({{ key: "size", label: "Customers", values: {json.dumps(sizes)}, selected: "" }})')
    assert 'data-range-filter="size" data-range-values="25,50,100,200,400,1000"' in html
    # Two thumbs over six stops, at the ends when nothing is selected; the label gives the full extent.
    assert 'min="0" max="5" step="1" value="0" data-range-low' in html and 'min="0" max="5" step="1" value="5" data-range-high' in html
    assert "<output data-range-output>25 to 1000</output>" in html
    assert 'style="left:0.00%;right:0.00%"' in html
    # A selected range puts the thumbs on the first and last existing size inside it.
    chosen = _run(f'renderRangeFilter({{ key: "size", label: "Customers", values: {json.dumps(sizes)}, selected: "60-450" }})')
    assert 'value="2" data-range-low' in chosen and 'value="4" data-range-high' in chosen
    assert "<output data-range-output>60 to 450</output>" in chosen
    assert 'style="left:40.00%;right:20.00%"' in chosen
    # One size offers no range to choose.
    assert _run('renderRangeFilter({ key: "size", label: "Customers", values: [100, 100], selected: "" })') == ""
    # A range that is applied stays in sight, as a chip that removes it: it still
    # filters the list, and a control that vanished left no way to see why.
    applied = _run('renderRangeFilter({ key: "size", label: "Customers", values: [464], selected: "400-500" })')
    assert 'class="selector-chip active" data-filter-chip="size" data-value="400-500" aria-pressed="true"' in applied
    assert ">400 to 500 <" in applied and "data-range-filter" not in applied


@node
def test_a_few_choices_are_toggles_and_many_stay_a_select() -> None:
    few = [{"value": "C", "label": "C · clustered", "count": 151}, {"value": "R", "label": "R · random", "count": 169}]
    chips = _run(f'renderChoiceFilter({{ key: "topology", label: "Topology", options: {json.dumps(few)}, selected: "R", selectAttribute: "data-collection-filter" }})')
    assert chips.count('data-filter-chip="topology"') == 3 and "<select" not in chips
    assert 'class="selector-chip" data-filter-chip="topology" data-value="" aria-pressed="false">All</button>' in chips
    assert 'class="selector-chip active" data-filter-chip="topology" data-value="R" aria-pressed="true">R · random <span class="chip-count">169</span></button>' in chips
    many = [{"value": f"city{index}", "label": f"City {index}", "count": 3} for index in range(6)]
    select = _run(f'renderChoiceFilter({{ key: "city", label: "City", options: {json.dumps(many)}, selected: "city2", selectAttribute: "data-public-filter" }})')
    assert '<select data-public-filter="city"><option value="">All</option>' in select and "data-filter-chip" not in select
    assert '<option value="city2" selected>City 2 (3)</option>' in select


@node
def test_a_filter_that_cannot_narrow_is_not_offered_unless_it_must_have_a_value() -> None:
    one = [{"value": "MonoCost", "label": "MonoCost", "count": 330}]
    call = lambda extra: _run(f'renderChoiceFilter({{ key: "k", label: "L", options: {json.dumps(one)}, selectAttribute: "data-x", {extra} }})')
    assert call('selected: ""') == ""
    assert "data-filter-chip" in call('selected: "MonoCost"')        # a single value a link has selected stays visible
    scope = call('selected: "MonoCost", keepWhenSingle: true, withAll: false')
    assert scope.count("data-filter-chip") == 1 and ">All<" not in scope   # the workbench's problem and family
    assert _run('renderChoiceFilter({ key: "k", label: "L", options: [], selected: "", selectAttribute: "data-x", keepWhenSingle: true })') == ""


@node
def test_the_size_slider_announces_sizes_and_has_thumbs_large_enough_to_grab() -> None:
    html = _run('renderRangeFilter({ key: "size", label: "Customers", values: [25, 50, 100, 200], selected: "50-100" })')
    # The numeric value of a thumb is a stop index. What is read out is the size it stands on.
    assert 'data-range-low aria-label="Customers: fewest" aria-valuetext="50 customers"' in html
    assert 'data-range-high aria-label="Customers: most" aria-valuetext="100 customers"' in html
    assert 'data-range-label="Customers"' in html
    source = SITE_JS.read_text(encoding="utf-8")
    # Moving a thumb updates what is read out.
    assert 'low.setAttribute("aria-valuetext", rangeValueText(sizes[lowIndex], label));' in source
    assert 'high.setAttribute("aria-valuetext", rangeValueText(sizes[highIndex], label));' in source
    css = SITE_JS.with_name("site.css").read_text(encoding="utf-8")
    # 24 px with the border, in both engines, the smallest target WCAG 2.2 accepts.
    for engine in ("-webkit-slider-thumb", "-moz-range-thumb"):
        thumb = re.search(rf"::{engine} \{{([^}}]*)\}}", css).group(1)
        assert "width: 24px" in thumb and "height: 24px" in thumb and "box-sizing: border-box" in thumb, engine
