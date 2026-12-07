"""The sharded benchmark catalog fetches rows on demand and keeps the reader's place.

The catalog is split in one shard per problem and family so that a visit loads
only what it looks at. Clearing the last scoping filter must not fetch every
shard behind the reader's back, and reloading a result list must neither flash
the overview nor drop the keyboard focus. The scope logic is extracted from the
asset and run under node against a minimal stand-in for the page.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SITE_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "site.js"
FUNCTIONS = ("catalogFilterAction", "loadCatalogScope")
FOCUS = '[data-filter-chip="problem"][data-value="CVRP"]'

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")

# The page as loadCatalogScope sees it, with a stage that answers the selectors
# it uses and recorders in place of the renderer and the network.
PAGE = """
const PUBLIC_CATALOG_FILTER_ORDER = ["problem", "family", "metric", "city", "size", "method", "scenario", "geometry"];
let catalogRequest = 0;
const renders = []; const fetched = []; const focused = []; const events = [];
const resultsElement = {
  attributes: {}, innerHTML: "",
  setAttribute(name, value) { this.attributes[name] = value; events.push(`busy:${value}`); },
  removeAttribute(name) { delete this.attributes[name]; },
  querySelector() { return { addEventListener() {} }; },
};
let inResults = false;
const state = {
  catalogFilters: { problem: "", family: "", search: "", metric: "", city: "", size: "", method: "", scenario: "", geometry: "" },
  stage: { querySelector(selector) {
    if (selector === ".catalog-filter-card") return inResults ? {} : null;
    if (selector === ".catalog-results") return resultsElement;
    return { focus() { focused.push(selector); events.push("focus"); } };
  } },
};
function setStatus() {}
function payloadSidecarHref(path) { return path; }
function renderPublicCatalogExplorer(items, manifest, landing = false) {
  renders.push({ rows: items.length, landing }); events.push(landing ? "overview" : "results");
  if (!landing) inResults = true;
}
let failing = false;
async function fetchBenchmarkCatalogShard(shard) {
  fetched.push(shard.path);
  if (failing) throw new Error("offline");
  return [{ instance_id: shard.path }];
}
async function fetchJsonMemo() { throw new Error("the name index is not needed here"); }
const manifest = { search_path: "names.json", shards: [
  { problem: "CVRP", family: "Poryos2026", path: "cvrp/poryos" }, { problem: "CVRP", family: "Mamut2026", path: "cvrp/mamut" },
  { problem: "VRPTW", family: "Sintef2008", path: "vrptw/sintef" },
] };
"""


def _run(expression: str, setup: str = ""):
    source = SITE_JS.read_text(encoding="utf-8")
    parts = [PAGE]
    for name in FUNCTIONS:
        found = re.search(rf"^(?:async )?function {name}\(.*?^\}}", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    script = "\n".join(parts) + f"\n{setup}\nPromise.resolve({expression}).then((value) => console.log(JSON.stringify(value)));"
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(result.stdout)


@node
def test_clearing_the_last_scope_goes_back_to_the_overview_instead_of_fetching_everything() -> None:
    action = "catalogFilterAction(key, filters, { sharded: true, browsingAll })"

    def decide(key: str, filters: dict, browsing_all: bool = False) -> str:
        return _run(action, f"const key = {json.dumps(key)}; const filters = {json.dumps(filters)}; const browsingAll = {json.dumps(browsing_all)};")

    # Choosing a problem or a family fetches its shards.
    assert decide("problem", {"problem": "CVRP", "family": "", "search": ""}) == "load"
    assert decide("family", {"problem": "", "family": "Poryos2026", "search": ""}) == "load"
    # Un-toggling the only scope leaves nothing to fetch by, so the overview comes back.
    assert decide("problem", {"problem": "", "family": "", "search": ""}) == "overview"
    assert decide("family", {"problem": "", "family": "", "search": "  "}) == "overview"
    # A search still scopes the request, and so does a problem left in place.
    assert decide("problem", {"problem": "", "family": "", "search": "lyon"}) == "load"
    assert decide("family", {"problem": "CVRP", "family": "", "search": ""}) == "load"
    # The whole catalog is fetched only for a reader who asked to browse all of it.
    assert decide("problem", {"problem": "", "family": "", "search": ""}, browsing_all=True) == "load"
    # The other filters work on the rows already on the page.
    assert decide("size", {"problem": "", "family": "", "search": "", "size": "100"}) == "render"
    # Without shards the whole catalog is already in memory.
    assert _run('catalogFilterAction("problem", { problem: "", family: "", search: "" }, { sharded: false, browsingAll: false })') == "render"


@node
def test_only_the_shards_of_the_chosen_scope_are_fetched() -> None:
    result = _run(
        """(async () => { state.catalogFilters.problem = "CVRP"; await loadCatalogScope(manifest); return { fetched, renders }; })()"""
    )
    assert result["fetched"] == ["cvrp/poryos", "cvrp/mamut"]
    # Opened from the overview (a link, a first choice), the overview shows while the rows load.
    assert result["renders"] == [{"rows": 0, "landing": True}, {"rows": 2, "landing": False}]


@node
def test_reloading_a_result_list_keeps_it_on_screen_and_gives_the_focus_back() -> None:
    result = _run(
        f"""(async () => {{ inResults = true; state.catalogFilters.problem = "CVRP";
          await loadCatalogScope(manifest, {json.dumps(FOCUS)});
          return {{ renders, focused, events, busy: resultsElement.attributes["aria-busy"] }}; }})()"""
    )
    # No overview in between. The list is marked busy, replaced, and the toggle that asked is focused again.
    assert result["renders"] == [{"rows": 2, "landing": False}]
    assert result["events"] == ["busy:true", "results", "focus"]
    assert result["focused"] == [FOCUS]


@node
def test_a_superseded_request_neither_redraws_nor_takes_the_focus() -> None:
    result = _run(
        f"""(async () => {{ inResults = true; state.catalogFilters.problem = "CVRP";
          const first = loadCatalogScope(manifest, {json.dumps(FOCUS)});
          state.catalogFilters.problem = "VRPTW";
          const second = loadCatalogScope(manifest, "[second]");
          await Promise.all([first, second]);
          return {{ renders, focused }}; }})()"""
    )
    assert result["renders"] == [{"rows": 1, "landing": False}]
    assert result["focused"] == ["[second]"]


@node
def test_a_failed_reload_offers_a_retry_and_clears_the_busy_mark() -> None:
    result = _run(
        """(async () => { inResults = true; failing = true; state.catalogFilters.problem = "CVRP";
          await loadCatalogScope(manifest, "[x]");
          return { renders, focused, busy: resultsElement.attributes["aria-busy"] ?? null, html: resultsElement.innerHTML }; })()"""
    )
    assert result["renders"] == [] and result["focused"] == [] and result["busy"] is None
    assert "data-catalog-retry" in result["html"]
