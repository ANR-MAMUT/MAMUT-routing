"""The workbench's instance loading and its two pickers, run under node.

workbench.js is an ES module that needs a browser, so these tests lift single functions out of it (as test_workbench_assets does) and run them against stubs."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

WORKBENCH_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "workbench.js"

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _source() -> str:
    return WORKBENCH_JS.read_text(encoding="utf-8")


def _extract(name: str) -> str:
    found = re.search(rf"^(?:async )?function {name}\(.*?^\}}", _source(), re.S | re.M)
    assert found, f"{name} not found in workbench.js"
    return found.group(0)


def _run(script: str) -> None:
    """Run a script that ends by writing "done", because a promise that never settles also exits with 0."""
    completed = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip().endswith("done"), completed.stdout


LOAD_HARNESS = r"""
const assert = require("node:assert/strict");
// One controllable promise per fetched URL, so a test decides when, and in which order, each one settles.
const gates = new Map();
function gate(key) {
  if (!gates.has(key)) {
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    gates.set(key, { promise, resolve, reject });
  }
  return gates.get(key);
}
const page = (route) => ({
  payload_kind: "instance_page", route_path: route, title: route,
  artifact_links: { vrp_json_path: `${route}/vrp.json` },
  bks_entries: [{ objective_function: "Cost", artifact_path: `${route}/bks.json` }],
  summary: { family: "F", place_slug: `city-${route}` },
});
const answerPage = (route) => gate(`page:${route}`).resolve(page(route));
const answerArtifacts = (route) => {
  gate(`${route}/vrp.json`).resolve({ name: route, coordinates: [[0, 0]] });
  gate(`${route}/bks.json`).resolve({ routes: [[1]] });
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function main() {
  const console = { error() {}, warn() {} };
  const benchmarkObjectiveSelect = { value: "" };
  const benchmarkStatus = { textContent: "" };
  const state = {
    instanceRoute: null, objectiveFunction: null,
    benchmark: { payload: null, routes: [] },
    benchmarkCatalog: { selectedGroupKey: null, filters: { city: "" } },
  };
  const log = [];
  const fetchWorkbenchPayloadForRoute = (route) => gate(`page:${route}`).promise;
  const fetchJson = (href) => gate(href).promise;
  const artifactHref = (path) => path;
  const withPlanarDisplayFrame = (value) => value;
  const projectEnuInstanceCoordinates = (value) => value;
  const fetchGeometryMetaMemo = async () => null;
  const fetchRouteGeometryMetaMemo = async () => null;
  const benchmarkCatalogGroupKey = (payload) => payload.summary.family;
  const benchmarkCity = (payload) => payload.summary.place_slug;
  const normalizeRoute = (route) => route;
  const requestVisualFit = () => {};
  const resetRouteViewDefaults = () => {};
  const updateBenchmarkContextUi = () => {
    benchmarkStatus.textContent = state.benchmark.payload ? state.benchmark.payload.title : "Choose a city";
  };
  const syncWorkbenchUrl = () => log.push(`url ${state.instanceRoute}`);
  const autoRenderBenchmarkRoadGeometry = async () => {};
  const renderVisualState = () => log.push(`render ${state.benchmark.payload?.title ?? null}`);
  const showToast = (message) => log.push(`toast ${message}`);
  __TICKET__
  __LOADER__
  const load = (route) => loadBenchmarkInstance(route, null, { quiet: true });
  const shown = () => ({ payload: state.benchmark.payload?.title ?? null, route: state.instanceRoute, status: benchmarkStatus.textContent, city: state.benchmarkCatalog.filters.city });
  __BODY__
  process.stdout.write("done\n");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
"""


def _load_script(body: str) -> str:
    ticket = re.search(r"^let benchmarkLoadTicket = 0;$", _source(), re.M)
    return (
        LOAD_HARNESS.replace("__TICKET__", ticket.group(0) if ticket else "")
        .replace("__LOADER__", _extract("loadBenchmarkInstance"))
        .replace("__BODY__", body)
    )


@node
def test_a_superseded_instance_never_reaches_the_map() -> None:
    """Click A, then B. When A's fetches answer last, B stays on the map, in the status and in the lists."""
    _run(_load_script("""
  const first = load("A");
  const second = load("B");
  answerPage("B"); answerArtifacts("B");
  const secondApplied = await second;
  const afterB = log.length;
  assert.deepEqual(shown(), { payload: "B", route: "B", status: "B", city: "city-B" });
  answerPage("A"); answerArtifacts("A");
  const firstApplied = await first;
  assert.deepEqual(shown(), { payload: "B", route: "B", status: "B", city: "city-B" });
  assert.deepEqual(log.slice(afterB), []);
  // The caller learns which pick won, and skips its own follow-up for the stale one.
  assert.deepEqual([firstApplied, secondApplied], [false, true]);

  // A's page arrives before B is picked, its instance file only after B is shown.
  const third = load("C");
  answerPage("C");
  await settle();
  const fourth = load("D");
  answerPage("D"); answerArtifacts("D");
  await fourth;
  const afterD = log.length;
  answerArtifacts("C");
  const thirdApplied = await third;
  assert.deepEqual(shown(), { payload: "D", route: "D", status: "D", city: "city-D" });
  assert.deepEqual(log.slice(afterD), []);
  assert.equal(thirdApplied, false);
"""))


@node
def test_clearing_the_selection_cancels_a_pending_instance() -> None:
    """A scope change clears the map with loadBenchmarkInstance(null), and a request still in flight must not refill it."""
    _run(_load_script("""
  const pending = load("A");
  await loadBenchmarkInstance(null, null, { quiet: true });
  answerPage("A"); answerArtifacts("A");
  const applied = await pending;
  assert.deepEqual(shown(), { payload: null, route: null, status: "Choose a city", city: "" });
  assert.equal(applied, false);
"""))


@node
def test_a_superseded_failure_says_nothing_and_a_current_one_is_reported() -> None:
    _run(_load_script("""
  const failing = load("A");
  const second = load("B");
  answerPage("B"); answerArtifacts("B");
  await second;
  const afterB = log.length;
  gate("page:A").reject(new Error("A is gone"));
  await failing;
  assert.deepEqual(shown(), { payload: "B", route: "B", status: "B", city: "city-B" });
  assert.deepEqual(log.slice(afterB), []);

  // The latest request failing is still reported.
  const lone = load("C");
  gate("page:C").reject(new Error("C is gone"));
  const loneApplied = await lone;
  assert.equal(benchmarkStatus.textContent, "C is gone");
  assert.deepEqual(log.slice(afterB), ["toast Benchmark load error: C is gone"]);
  assert.equal(loneApplied, false);
"""))


OPTION_STUBS = r"""
const assert = require("node:assert/strict");
const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const placeLabel = (slug) => String(slug).split("_").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
const options = (html) => [...html.matchAll(/<button ([^>]*)>/g)].map(([, attrs]) => Object.fromEntries(
  [...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])));
"""


@node
def test_the_city_listbox_has_one_tab_stop_on_the_selected_city() -> None:
    _run(OPTION_STUBS + _extract("benchmarkCityOptionsHtml") + r"""
const counts = new Map([["hong_kong", 2], ["lyon", 5], ["paris", 1]]);
const cities = [...counts.keys()];
const chosen = options(benchmarkCityOptionsHtml(cities, counts, "lyon"));
assert.deepEqual(chosen.map((option) => [option["data-city"], option.role, option["aria-selected"], option.tabindex]), [
  ["hong_kong", "option", "false", "-1"],
  ["lyon", "option", "true", "0"],
  ["paris", "option", "false", "-1"],
]);
// No city chosen yet, the list is still reachable with Tab, through its first city.
const none = options(benchmarkCityOptionsHtml(cities, counts, ""));
assert.deepEqual(none.map((option) => [option["aria-selected"], option.tabindex]), [["false", "0"], ["false", "-1"], ["false", "-1"]]);
console.log("done");
""")


@node
def test_arrow_keys_move_through_the_city_listbox() -> None:
    _run(r"""
const assert = require("node:assert/strict");
const document = { activeElement: null };
const option = (city) => {
  const attrs = { role: "option", tabindex: "-1", "aria-selected": city === "lyon" ? "true" : "false" };
  return { city, attrs, setAttribute(key, value) { attrs[key] = String(value); }, getAttribute: (key) => attrs[key] ?? null,
           focus() { document.activeElement = this; } };
};
const cities = ["hong_kong", "lyon", "paris", "rome"].map(option);
const listbox = { querySelectorAll: (selector) => (selector === '[role="option"]' ? cities : []) };
""" + _extract("moveListboxFocus") + r"""
cities[1].attrs.tabindex = "0";
cities[1].focus();
const steps = [];
for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "ArrowUp", "End", "a"]) {
  const handled = moveListboxFocus(listbox, key);
  steps.push([key, handled, document.activeElement.city, cities.filter((entry) => entry.attrs.tabindex === "0").map((entry) => entry.city)]);
}
assert.deepEqual(steps, [
  ["ArrowDown", true, "paris", ["paris"]],
  ["ArrowDown", true, "rome", ["rome"]],
  ["ArrowDown", true, "rome", ["rome"]],          // the last city stays put
  ["ArrowUp", true, "paris", ["paris"]],
  ["Home", true, "hong_kong", ["hong_kong"]],
  ["ArrowUp", true, "hong_kong", ["hong_kong"]],
  ["End", true, "rome", ["rome"]],
  ["a", false, "rome", ["rome"]],                // other keys are left to the browser
]);
// Moving is not choosing. Enter or Space (the button's own click) chooses.
assert.deepEqual(cities.map((entry) => entry.attrs["aria-selected"]), ["false", "true", "false", "false"]);
console.log("done");
""")


@node
def test_a_rerendered_list_gives_the_focus_back_to_the_same_item() -> None:
    """Picking an instance re-renders the list, and the focus must come back to the picked button, not to the page."""
    _run(r"""
const assert = require("node:assert/strict");
const body = { name: "body" };
const search = { name: "search" };
const document = { activeElement: body };
const element = (route) => ({ route, getAttribute: (key) => (key === "data-instance-route" ? route : null), focus(options) { document.activeElement = this; this.focusOptions = options; } });
const list = {
  children: [],
  set innerHTML(html) {
    // Replacing the markup drops the focus, as in a browser.
    if (this.children.includes(document.activeElement)) document.activeElement = body;
    this.children = [...html.matchAll(/data-instance-route="([^"]*)"/g)].map(([, route]) => element(route));
  },
  contains(node) { return this.children.includes(node); },
  querySelectorAll(selector) { return selector === "[data-instance-route]" ? this.children : []; },
};
""" + _extract("replaceKeepingFocus") + r"""
const html = (routes) => routes.map((route) => `<button data-instance-route="${route}"></button>`).join("");
replaceKeepingFocus(list, "data-instance-route", html(["/a/", "/b/"]));
assert.equal(document.activeElement, body);
list.children[1].focus();
const before = document.activeElement;
replaceKeepingFocus(list, "data-instance-route", html(["/a/", "/b/", "/c/"]));
assert.notEqual(document.activeElement, before);
assert.equal(document.activeElement.route, "/b/");
assert.equal(document.activeElement, list.children[1]);
assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
// Focus elsewhere (the search box) is not pulled into the list.
search.focus = () => { document.activeElement = search; };
search.focus();
replaceKeepingFocus(list, "data-instance-route", html(["/a/", "/b/"]));
assert.equal(document.activeElement, search);
console.log("done");
""")


def test_the_pickers_are_wired_to_the_keyboard_helpers() -> None:
    source = _source()
    render = _extract("renderBenchmarkCatalogOptions")
    assert 'replaceKeepingFocus(benchmarkCityList, "data-city", benchmarkCityOptionsHtml(' in render
    assert 'replaceKeepingFocus(benchmarkInstanceList, "data-instance-route",' in render
    assert "benchmarkCityList.innerHTML" not in render and "benchmarkInstanceList.innerHTML = benchmarkInstanceGroups" not in render
    assert re.search(r'benchmarkCityList\.addEventListener\("keydown", \(event\) => \{\n\s+if \(moveListboxFocus\(benchmarkCityList, event\.key\)\) event\.preventDefault\(\);', source)
    # A pick that a later one superseded does not go on to re-render the panel.
    assert 'if (await loadBenchmarkInstance(button.dataset.instanceRoute, null, { fitMap: true })) setActiveTab("visualize");' in source


@node
def test_an_animation_requested_for_a_former_solution_is_not_opened() -> None:
    """Animate, then pick another instance while the timeline loads. The former routes must not be handed to deck.gl, which would draw them over the new instance until the late check closed them."""
    _run(r"""
const assert = require("node:assert/strict");
let answerTimeline;
const opened = [];
const window = {
  MamutTrips: { openAnimation: async (map, host, options) => { opened.push(options.routeLines); return { close() {}, setView() {} }; } },
  MamutMap: { thinRouteLines: (ranked) => ({ routeLines: ranked }) },
  MamutNocturne: { routeColors: () => ["#000000"] },
};
const map = {};
const tripsBarEl = {};
const DECK_SRC = "deck.js";
const TRIPS_VERTEX_BUDGET = 500000;
const state = { animation: null, animationLoading: false, focusedRoute: null, mapData: { key: ["A"], geometry: { ranked: ["routes of A"] } } };
const renders = [];
const syncAnimateButton = () => {};
const renderVisualState = () => renders.push(state.animationLoading);
const closeRouteAnimation = () => { state.animation = null; };
const toasts = [];
const showToast = (message) => toasts.push(message);
const currentVisualState = () => ({ routes: [], instanceData: {} });
const visibleRouteIndices = () => new Set();
const routeClockLabelsForCurrentView = () => ({});
const bindSpeedDisclosure = () => {};
const routeTimelineForCurrentView = () => new Promise((resolve) => { answerTimeline = resolve; });
""" + _extract("sameMapGeometryKey") + "\n" + _extract("toggleRouteAnimation") + r"""
(async () => {
  const pending = toggleRouteAnimation();
  assert.equal(state.animationLoading, true);
  state.mapData = { key: ["B"], geometry: { ranked: ["routes of B"] } };   // another instance is shown
  answerTimeline(null);
  await pending;
  assert.deepEqual(opened, []);
  assert.equal(state.animation, null);
  assert.equal(state.animationLoading, false);                             // the new instance can be animated
  // With an unchanged solution, the animation opens on its routes.
  const current = toggleRouteAnimation();
  answerTimeline(null);
  await current;
  assert.deepEqual(opened, [["routes of B"]]);
  assert.notEqual(state.animation, null);
  assert.deepEqual(toasts, []);
  console.log("done");
})().catch((error) => { console.error(error); process.exitCode = 1; });
""")

@node
def test_changing_render_mode_reopens_playback_for_the_same_solution() -> None:
    _run(r"""
const assert = require("node:assert/strict");
const visual = { instanceData: {}, meta: {}, bksData: {}, routes: [] };
const state = { mapData: {}, routeView: { renderMode: "cached_road" } };
const currentVisualState = () => visual;
const cachedRoadRenderingAvailable = () => true;
const buildVisualGeometry = () => ({ routeLines: [] });
const MAP_ROUTE_POINT_BUDGET = 100;
const window = { MamutMap: { rankRouteLines: () => [], thinRouteLines: () => ({ routeLines: [] }) } };
const animationPlaying = () => true;
const closeRouteAnimation = () => {};
let opened = 0;
const toggleRouteAnimation = () => opened++;
const setTimeout = (callback) => callback();
""" + _extract("mapGeometryKey") + _extract("sameMapGeometryKey") + _extract("currentMapGeometry") + r"""
currentMapGeometry();
state.routeView.renderMode = "straight_line";
currentMapGeometry();
assert.equal(opened, 1);
visual.bksData = {};
currentMapGeometry();
assert.equal(opened, 1);
console.log("done");
""")
