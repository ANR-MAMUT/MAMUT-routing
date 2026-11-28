"""Problem rows, family rows and the instance heading say what they stand for.

A problem class was a card with an acronym and three counts, which said nothing
of how the four classes differ; a family was a card with a name and a count, so two families could
not be told apart, or compared, without opening both; an instance page had no
heading at all. The renderers are extracted from the asset and run under node.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SITE_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "site.js"
CONSTANTS = ("PROBLEM_TYPE_NAMES", "PROBLEM_TYPE_FEATURES")
FUNCTIONS = (
    "escapeHtml",
    "badge",
    "formatCost",
    "displayedCost",
    "binary64CostLabel",
    "renderMarkdownInline",
    "placeLabel",
    "countLine",
    "customerRangeText",
    "minOf",
    "maxOf",
    "logScalePosition",
    "renderCustomerRange",
    "featureCell",
    "renderProblemRows",
    "compareCatalogText",
    "renderFamilyMatrix",
    "catalogGeometryValue",
    "publicCatalogValue",
    "catalogOverview",
    "formatSnapshotDate",
    "renderBenchmarksHeader",
    "renderFamilyRows",
    "renderProblemHeader",
    "renderCard",
    "renderSubrouteList",
    "renderRecordHeader",
)
STUBS = "const routeHref = (path) => `/route${path}`;\nconst PUBLIC_PROBLEM_ORDER = [\"CVRP\", \"VRPTW\", \"TDVRPTW\", \"TDVRP\"];\n"

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _run(expression: str):
    source = SITE_JS.read_text(encoding="utf-8")
    parts = [STUBS]
    for name in CONSTANTS:
        found = re.search(rf"^const {name} = \{{.*?^\}};", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    for name in FUNCTIONS:
        found = re.search(rf"^function {name}\(.*?^\}}", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    script = "\n".join(parts) + f"\nconsole.log(JSON.stringify({expression}));"
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(result.stdout)


PROBLEMS = [
    {"problem_type": "CVRP", "route_path": "/benchmarks/cvrp/", "family_count": 1, "instance_count": 510,
     "bks_count": 510, "supported_objective_functions": ["MonoCost"]},
    {"problem_type": "TDVRPTW", "route_path": "/benchmarks/tdvrptw/", "family_count": 7, "instance_count": 1556,
     "bks_count": 1550, "supported_objective_functions": ["Duration", "FleetCostDuration"]},
]
MANIFEST = {
    "problems": PROBLEMS,
    "shards": [
        {"problem": "TDVRPTW", "family": "Poryos2026", "count": 360, "path": "benchmarks/tdvrptw/poryos2026/catalog-rows.json"},
        {"problem": "CVRP", "family": "Poryos2026", "count": 180, "path": "benchmarks/cvrp/poryos2026/catalog-rows.json"},
        {"problem": "TDVRPTW", "family": "Blauth2024", "count": 40, "path": "benchmarks/tdvrptw/blauth2024/catalog-rows.json"},
    ],
}


@node
def test_problem_rows_spell_out_the_acronym_and_show_what_each_class_adds() -> None:
    html = _run(f"renderProblemRows({json.dumps(PROBLEMS)})")
    rows = html.split('<div class="listing-row" role="listitem">')[1:]
    assert len(rows) == 2
    assert 'class="listing-table problem-listing with-features"' in html
    assert '<a class="listing-name" href="/route/benchmarks/tdvrptw/">TDVRPTW</a><p class="listing-summary">Time-dependent vehicle routing with time windows</p>' in rows[1]
    # Plain capacitated routing has neither constraint; the time-dependent class with windows has both.
    assert rows[0].count("listing-cell-mark listing-cell-empty") == 2 and "✓" not in rows[0]
    assert rows[1].count('<span class="listing-mark" aria-hidden="true">✓</span>') == 2
    # The words stand in for the column heads: read aloud, and shown when the columns stack.
    assert '<span class="listing-unit"> no time windows</span>' in rows[0]
    assert '<span class="listing-unit"> time-dependent travel times</span>' in rows[1]
    assert '1<span class="listing-unit"> family</span>' in rows[0] and '7<span class="listing-unit"> families</span>' in rows[1]
    assert '1556<span class="listing-unit"> instances</span><div class="listing-note">1550 BKS</div>' in rows[1]
    assert "listing-note" not in rows[0]


@node
def test_problem_rows_drop_the_feature_columns_for_a_class_they_do_not_know() -> None:
    unknown = [{"problem_type": "PDPTW", "route_path": "/benchmarks/pdptw/", "family_count": 1, "instance_count": 3,
                "bks_count": 3, "supported_objective_functions": []}]
    html = _run(f"renderProblemRows({json.dumps(unknown)})")
    assert 'class="listing-table problem-listing"' in html
    assert "Time windows" not in html and "listing-cell-mark" not in html


@node
def test_family_matrix_shows_where_each_family_exists_and_links_every_count() -> None:
    html = _run(f"(() => {{ const o = catalogOverview([], {json.dumps(MANIFEST)}); return [renderFamilyMatrix(o.pairs, o.problems), o.total, o.familyCount]; }})()")
    table, total, family_count = html
    assert (total, family_count) == (580, 2)
    rows = re.findall(r"<tr>(.*?)</tr>", table)
    # Problem classes head the columns, in the catalog's order, each linking to its page.
    assert re.findall(r'<a href="/route/benchmarks/(\w+)/">', rows[0]) == ["cvrp", "tdvrptw"]
    # Families in name order; a family absent from a class shows a dash, not a zero.
    assert rows[1].startswith('<th scope="row">Blauth2024</th><td class="matrix-num matrix-empty">')
    assert '<a href="/route/benchmarks/tdvrptw/blauth2024/" title="Blauth2024 under TDVRPTW: 40 instances">40</a>' in rows[1]
    assert rows[2].startswith('<th scope="row">Poryos2026</th>')
    assert '<a href="/route/benchmarks/cvrp/poryos2026/"' in rows[2] and '<a href="/route/benchmarks/tdvrptw/poryos2026/"' in rows[2]
    assert rows[2].endswith('<td class="matrix-num matrix-total">540</td>')


@node
def test_overview_is_counted_from_the_items_of_a_publication_without_a_manifest() -> None:
    def item(problem: str, family: str, bks: int) -> dict:
        return {"locator": {"problem_type": problem, "benchmark_name": family}, "bks_count": bks}
    items = [item("VRPTW", "Sintef2008", 1), item("VRPTW", "Sintef2008", 0), item("CVRP", "Mamut2026", 1)]
    overview = _run(f"catalogOverview({json.dumps(items)}, null)")
    assert [(p["problem_type"], p["family_count"], p["instance_count"], p["bks_count"]) for p in overview["problems"]] == [
        ("CVRP", 1, 1, 1), ("VRPTW", 1, 2, 1)]
    assert sorted((p["problem"], p["family"], p["count"], p["routePath"]) for p in overview["pairs"]) == [
        ("CVRP", "Mamut2026", 1, "/benchmarks/cvrp/mamut2026/"), ("VRPTW", "Sintef2008", 2, "/benchmarks/vrptw/sintef2008/")]
    assert (overview["total"], overview["familyCount"]) == (3, 2)


@node
def test_index_heading_gives_the_totals_and_a_readable_snapshot_date() -> None:
    snapshot = {"snapshot_id": "2026-11-27-65d1156", "published_at": "2026-11-27T10:38:26+00:00", "source_commit": "65d115686d7d"}
    html = _run(f"renderBenchmarksHeader(catalogOverview([], {json.dumps(MANIFEST)}), {json.dumps(snapshot)})")
    assert '<h1 class="record-title">Benchmarks</h1>' in html
    assert "<span>580 instances ·</span> <span>2 families ·</span> <span>2 problem classes</span>" in html
    assert 'title="Snapshot 2026-11-27-65d1156">Snapshot of 27 November 2026 · commit 65d1156</p>' in html
    assert _run('[formatSnapshotDate("2026-01-01T00:30:00+02:00"), formatSnapshotDate("not a date")]') == ["31 December 2025", "not a date"]


FAMILIES = [
    {"benchmark_name": "Dabia2013", "route_path": "/benchmarks/tdvrptw/dabia2013/", "context_route_path": "/c/",
     "context_summary": "`Dabia2013` is the **classic** family, see [the paper](https://example.org/p).",
     "metric_variants": [], "instance_count": 168, "bks_count": 168, "min_customers": 25, "max_customers": 100,
     "supported_objective_functions": ["Duration"]},
    {"benchmark_name": "Blauth2024", "route_path": "/benchmarks/tdvrptw/blauth2024/", "metric_variants": ["fastest"],
     "instance_count": 40, "bks_count": 38, "min_customers": 10, "max_customers": 2000,
     "supported_objective_functions": ["FleetCostDuration"]},
]


@node
def test_family_rows_put_the_compared_facts_in_columns_on_a_shared_scale() -> None:
    html = _run(f"renderFamilyRows({json.dumps(FAMILIES)})")
    rows = re.findall(r'<div class="listing-row" role="listitem">.*?(?=<div class="listing-row" role="listitem">|$)', html, re.S)
    assert len(rows) == 2
    # The column heads carry the ends of the page's scale: the smallest and largest family size.
    assert '<span class="family-scale-ends"><span>10</span><span>customers, log scale</span><span>2000</span></span>' in html
    head = html[: html.index('<div class="listing-row" role="listitem">')]
    for label in ("<span>Family</span>", '<span class="listing-cell-num">Instances</span>', "<span>Metrics</span>", "<span>Objective</span>"):
        assert label in head
    # The name is the row's one link; the description keeps its own formatting and links.
    assert '<a class="listing-name" href="/route/benchmarks/tdvrptw/dabia2013/">Dabia2013</a>' in rows[0]
    assert '<p class="listing-summary"><code>Dabia2013</code> is the <strong>classic</strong> family, see <a' in rows[0]
    assert rows[0].count('class="listing-name"') == 1
    # 25..100 on a log scale from 10 to 2000 starts 17% in and is 26% wide; the widest family fills the track.
    assert '<i style="left:17.3%;width:26.2%"></i>' in rows[0]
    assert '<i style="left:0.0%;width:100.0%"></i>' in rows[1]
    assert '25 to 100<span class="listing-unit"> customers</span>' in rows[0]
    assert '168<span class="listing-unit"> instances</span></div>' in rows[0]  # no BKS note when every instance has one
    assert '40<span class="listing-unit"> instances</span><div class="listing-note">38 BKS</div>' in rows[1]
    # A metrics column exists because one family has variants; the other shows a dash in it.
    assert html.count('class="listing-table family-listing with-metrics"') == 1
    assert '<span class="badge">fastest</span>' in rows[1] and '<span class="meta-line">—</span>' in rows[0]


@node
def test_family_rows_still_render_a_payload_without_the_new_fields() -> None:
    old = [{"benchmark_name": "Old", "route_path": "/o/", "metric_variants": [], "instance_count": 3, "bks_count": 3,
            "supported_objective_functions": []}]
    html = _run(f"renderFamilyRows({json.dumps(old)})")
    assert "<span>Customers</span>" in html and "range-track" not in html
    assert 'class="listing-table family-listing"' in html and "listing-summary" not in html
    assert '<span class="meta-line">No BKS</span>' in html


@node
def test_log_scale_positions() -> None:
    values = _run("[logScalePosition(10, 10, 1000), logScalePosition(100, 10, 1000), logScalePosition(1000, 10, 1000), "
                  "logScalePosition(5, 10, 1000), logScalePosition(50, 50, 50)]")
    assert [round(value, 6) for value in values] == [0, 0.5, 1, 0, 0]


@node
def test_problem_heading_gives_the_name_in_words_and_the_totals() -> None:
    payload = {"problem_type": "TDVRPTW", "families": FAMILIES, "summary": {"instance_count": 208, "bks_count": 206}}
    html = _run(f"renderProblemHeader({json.dumps(payload)})")
    assert '<h1 class="record-title">TDVRPTW <span class="record-title-gloss">Time-dependent vehicle routing with time windows</span></h1>' in html
    assert "<span>2 families ·</span> <span>208 instances ·</span> <span>206 BKS ·</span> <span>10 to 2000 customers</span>" in html


@node
def test_customer_range_collapses_a_single_size() -> None:
    assert _run("[customerRangeText(10, 1000), customerRangeText(464, 464), customerRangeText(null, null)]") == [
        "10 to 1000 customers", "464 customers", ""]


@node
def test_instance_heading_names_the_record_and_where_it_sits() -> None:
    collection = {"title": "t", "summary": {"display_name": "poryos-hong_kong-n10-hyb", "problem_type": "VRPTW",
                  "benchmark_name": "Poryos2026", "metric_variant": "fastest", "place_slug": "hong_kong", "num_customers": 10}}
    classic = {"title": "C101", "summary": {"display_name": "C101", "problem_type": "TDVRPTW", "benchmark_name": "Dabia2013",
               "metric_variant": None, "place_slug": None, "historical_topology_type": "C", "historical_tw_type": "1",
               "num_customers": 100}}
    first, second = _run(f"[renderRecordHeader({json.dumps(collection)}), renderRecordHeader({json.dumps(classic)})]")
    assert '<h1 class="record-title">poryos-hong_kong-n10-hyb</h1>' in first
    assert '<p class="record-sub">VRPTW · Poryos2026 · fastest · Hong Kong · 10 customers</p>' in first
    assert '<p class="record-sub">TDVRPTW · Dabia2013 · class C1 · 100 customers</p>' in second


@node
def test_full_cost_is_labelled_binary64_only_when_it_differs_from_the_headline() -> None:
    entries = [{"cost": 6709.311000000001, "compact_cost": "6709.31"}, {"cost": 1913, "compact_cost": "1913"},
               {"cost": 191.81, "compact_cost": "191.81"}]
    assert _run(f"{json.dumps(entries)}.map(binary64CostLabel)") == ["Cost (binary64)", "Cost", "Cost"]


@node
def test_sub_listings_are_a_wrap_of_links_that_scrolls_when_long() -> None:
    """A vertical list spent one line of the family column per size or place, up to a hundred of them."""
    sizes = [{"label": f"n={n}", "route_path": f"/benchmarks/vrptw/sintef2008/n={n}/", "instance_count": 56, "bks_count": 56} for n in (25, 50, 100)]
    html = _run(f"renderSubrouteList('Sizes', {json.dumps(sizes)})")
    assert html.startswith('<section class="card"><h2>Sizes</h2><div class="subroute-chips">')
    assert '<a class="selector-chip" href="/route/benchmarks/vrptw/sintef2008/n=50/" title="56 instances · 56 BKS">n=50 <span class="chip-count">56</span></a>' in html
    assert html.count('class="selector-chip"') == 3 and "<li>" not in html
    places = [{"label": f"city{index}", "route_path": f"/p/{index}/", "instance_count": 3, "bks_count": 3} for index in range(13)]
    assert '<div class="subroute-chips scroll">' in _run(f"renderSubrouteList('Places', {json.dumps(places)})")
    assert _run("renderSubrouteList('Subsets', [])") == ""
