"""Instance tables give routes and BKS cost columns of their own.

Every row used to carry a chip such as ``HierarchicalVehicleCost · 3 / 191.81``:
the objective name repeated once per instance, the route count unlabelled, and
the costs impossible to read down a column. The renderers are extracted from
the asset and run under node against stubbed link helpers.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SITE_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "site.js"
CONSTANTS = ("TOPOLOGY_LABELS", "TW_TYPE_LABELS", "VARIANT_SORT_ORDER")
FUNCTIONS = (
    "escapeHtml",
    "badge",
    "formatCost",
    "costSpan",
    "displayedCost",
    "isHierarchicalObjective",
    "claimInfo",
    "claimTooltip",
    "formatObjectiveBadge",
    "bksCostLink",
    "codeWithLabel",
    "placeLabel",
    "listedObjectives",
    "bksColumns",
    "instanceActionsCell",
    "renderTableCaption",
    "renderInstanceRows",
    "variantSortKey",
    "instanceGroupKey",
    "renderInstanceGroups",
    "minOf",
    "maxOf",
    "catalogSummaryRows",
)
STUBS = """
const artifactHref = (path) => `/artifact/${path}`;
const routeHref = (path) => `/route${path}`;
const supportsWorkbenchInstance = () => false;
const optimalBadgeIconHtml = () => "<img class=\\"optimal-badge-icon\\" />";
"""

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _item(name: str, entries: list[dict], **extra) -> dict:
    return {
        "display_name": name,
        "instance_id": name,
        "route_path": f"/benchmarks/{name}/",
        "artifact_vrp_json_path": f"benchmarks/{name}.vrp.json",
        "num_customers": 25,
        "locator": {"problem_type": "VRPTW", "benchmark_name": "Sintef2008", "metric_variant": None},
        "objective_availability": entries,
        **extra,
    }


def _bks(objective: str, cost: float, routes: int, **extra) -> dict:
    return {"objective_function": objective, "cost": cost, "compact_cost": f"{cost:.2f}", "num_routes": routes,
            "artifact_path": f"benchmarks/x.bks.{objective}.json", **extra}


def _run(expression: str):
    source = SITE_JS.read_text(encoding="utf-8")
    parts = [STUBS]
    for name in CONSTANTS:
        found = re.search(rf"^const {name} = .*?;$", source, re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    for name in FUNCTIONS:
        found = re.search(rf"^function {name}\(.*?^\}}", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    script = "\n".join(parts) + f"\nconsole.log(JSON.stringify({expression}));"
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(result.stdout)


def _headers(table_html: str) -> list[str]:
    return re.findall(r"<th(?: [^>]*)?>(.*?)</th>", table_html)


@node
def test_single_objective_listing_names_the_objective_once_in_the_caption() -> None:
    items = [
        _item("C101", [_bks("HierarchicalVehicleCost", 191.81, 3)], historical_topology_type="C", historical_tw_type="1"),
        _item("R201", [_bks("HierarchicalVehicleCost", 463.3, 4)], historical_topology_type="R", historical_tw_type="2"),
    ]
    table, caption = _run(f"(() => {{ const items = {json.dumps(items)}; return [renderInstanceRows(items, {{inspector: true}}), renderTableCaption(items, {{inspector: true}})]; }})()")
    assert _headers(table) == ["Instance", "Customers", "Topology", "TW type", "Routes", "BKS cost"]
    assert "HierarchicalVehicleCost" not in re.sub(r"<[^>]+>", "", table)  # the visible text of the rows
    assert caption.count("HierarchicalVehicleCost") == 2  # the badge text and its tooltip
    assert "Click a row to inspect" in caption
    # The Solomon codes keep their letter and gain the word.
    assert "C <span class=\"cell-gloss\">· clustered</span>" in table
    assert "2 <span class=\"cell-gloss\">· long horizon</span>" in table
    # Routes (centred) and cost (right-aligned) sit in cells of their own, the cost linking to the BKS JSON.
    assert '<th class="table-cell-routes">Routes</th><th class="table-cell-num">BKS cost</th>' in table
    assert re.search(r'<td class="table-cell-routes"><div class="bks-line"><span class="badge-cost">3</span></div></td>'
                     r'<td class="table-cell-num"><div class="bks-line"><a class="bks-cost bks-cost-link" href="/artifact/benchmarks/x\.bks\.HierarchicalVehicleCost\.json"', table)
    assert ">191.81</span>" in table


@node
def test_mixed_objectives_get_a_column_and_no_caption_badge() -> None:
    items = [
        _item("a", [_bks("MonoCost", 10.5, 2), _bks("HierarchicalVehicleCost", 12.0, 1)]),
        _item("b", []),
    ]
    table, caption = _run(f"(() => {{ const items = {json.dumps(items)}; return [renderInstanceRows(items), renderTableCaption(items)]; }})()")
    assert _headers(table) == ["Instance", "Customers", "Objective", "Routes", "BKS cost", "Actions"]
    assert table.count('<div class="bks-line">') == 6  # two BKS, three cells each
    assert '<td colspan="3" class="table-cell-num"><span class="meta-line">No BKS</span></td>' in table
    assert caption == ""


@node
def test_listing_across_families_says_which_family_and_drops_family_specific_columns() -> None:
    items = [
        _item("C101", [_bks("MonoCost", 1913, 3)], historical_topology_type="C", historical_tw_type="1",
              locator={"problem_type": "VRPTW", "benchmark_name": "Dimacs2021", "metric_variant": None}),
        _item("mamut-x", [_bks("MonoCost", 5.25, 9)], place_slug="hong_kong",
              locator={"problem_type": "CVRP", "benchmark_name": "Mamut2026", "metric_variant": "euclidean"}),
        _item("mamut-x", [_bks("MonoCost", 7.5, 9)], place_slug="hong_kong",
              locator={"problem_type": "CVRP", "benchmark_name": "Mamut2026", "metric_variant": "fastest"}),
    ]
    table = _run(f"renderInstanceRows({json.dumps(items)})")
    assert _headers(table) == ["Instance", "Family", "Variant", "Customers", "Routes", "BKS cost", "Actions"]
    assert 'Mamut2026 <span class="cell-gloss">· CVRP</span>' in table
    assert "<td>fastest</td>" in table


@node
def test_a_page_of_a_listing_keeps_the_columns_of_the_whole_listing() -> None:
    """The first 100 rows of a four-family listing are one family: they must still say which."""
    dimacs = _item("C101", [_bks("MonoCost", 1913, 3)], historical_topology_type="C", historical_tw_type="1",
                   locator={"problem_type": "VRPTW", "benchmark_name": "Dimacs2021", "metric_variant": None})
    sintef = _item("C101", [_bks("HierarchicalVehicleCost", 191.81, 3)], historical_topology_type="C", historical_tw_type="1",
                   locator={"problem_type": "VRPTW", "benchmark_name": "Sintef2008", "metric_variant": None})
    page, alone = _run(f"(() => {{ const all = {json.dumps([dimacs, sintef])}; return [renderInstanceRows([all[0]], {{scope: all}}), renderInstanceRows([all[0]])]; }})()")
    assert _headers(page) == ["Instance", "Family", "Customers", "Objective", "Routes", "BKS cost", "Actions"]
    assert "<td class=\"table-cell-nowrap\">Dimacs2021</td>" in page
    assert _headers(alone) == ["Instance", "Customers", "Topology", "TW type", "Routes", "BKS cost", "Actions"]


@node
def test_grouped_table_spans_its_column_with_routes_in_the_middle_and_cost_at_the_right() -> None:
    """Variant, routes, cost and nothing after: no spare column keeps the cost away from the right edge."""
    items = [
        _item("m-toronto-n100", [_bks("MonoCost", 40428.64, 8)], place_slug="toronto",
              locator={"problem_type": "CVRP", "benchmark_name": "Mamut2026", "metric_variant": metric})
        for metric in ("shortest", "euclidean")
    ]
    table = _run(f"renderInstanceGroups({json.dumps(items)}, true, {{inspector: true}})")
    assert '<thead><tr><th class="variant-cell">Variant</th><th class="table-cell-routes">Routes</th><th class="table-cell-num">BKS cost</th></tr></thead>' in table
    assert "table-fill" not in table
    # The group heading spans the three columns; each variant row ends with its cost cell.
    assert '<td class="group-header-cell" colspan="3"><span class="group-name">m-toronto-n100</span><span class="group-meta">Toronto · 25 customers</span></td>' in table
    rows = re.findall(r'<tr class="group-sub inspector-row".*?</tr>', table, re.S)  # the row tooltip holds a line break
    assert len(rows) == 2
    assert [re.search(r'variant-cell"><a[^>]*>(\w+)</a>', row).group(1) for row in rows] == ["euclidean", "shortest"]
    for row in rows:
        assert '<td class="table-cell-routes"><div class="bks-line">8</div></td><td class="table-cell-num">' in row
        assert row.endswith("</a></div></td></tr>")


@node
def test_optimality_claim_keeps_its_tooltip_hook_on_the_cost_link() -> None:
    claimed = _bks("MonoCost", 42.0, 2, family_profile="binary64-exact-v1",
                   optimality={"status": "solver-reported-optimal", "target_profile": "binary64-exact-v1"})
    link = _run(f"bksCostLink({json.dumps(claimed)})")
    # setupCatalogClaimTooltips opens the popover of `.bks-cost-link.optimal`.
    assert 'class="bks-cost bks-cost-link optimal"' in link
    assert '<span class="claim-tooltip" popover="manual"' in link
    assert "Solver-reported optimal under binary64-exact-v1." in link
    assert "Open BKS JSON" in link
    source = SITE_JS.read_text(encoding="utf-8")
    assert '.closest?.(".bks-cost-link.optimal")' in source


@node
def test_summary_rows_leave_out_empty_counts_and_give_the_customer_range() -> None:
    classic = {"instance_count": 468, "bks_count": 468, "place_count": 0, "size_bucket_count": 8}
    partial = {"instance_count": 10, "bks_count": 7, "place_count": 5, "size_bucket_count": 0}
    solved = [{"num_customers": n, "bks_count": 1} for n in (100, 25, 1000)]
    unsolved = [{"num_customers": 464, "bks_count": 1}, {"num_customers": 464, "bks_count": 0}]
    rows = _run(f"[catalogSummaryRows({json.dumps(classic)}, {json.dumps(solved)}), catalogSummaryRows({json.dumps(partial)}), "
                f"catalogSummaryRows({json.dumps(partial)}, {json.dumps(unsolved)})]")
    # Two rows say what four did: every instance was checked to have a BKS, and the sizes sit with their range.
    assert rows[0] == [["Instances", "468 · all with a BKS"], ["Customers", "25 to 1000 · 8 size groups"]]
    # Without the instances nothing is claimed about coverage; an instance without a BKS keeps the two counts apart.
    assert rows[1] == [["Instances", 10], ["BKS", 7], ["Places", 5]]
    assert rows[2] == [["Instances", 10], ["BKS", 7], ["Customers", "464"], ["Places", 5]]


@node
def test_place_slugs_read_as_names() -> None:
    assert _run('[placeLabel("hong_kong"), placeLabel("lyon"), placeLabel(null)]') == ["Hong Kong", "Lyon", ""]
