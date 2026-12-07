"""The solution view of an instance record can be explored.

The drawing of a BKS was a fixed picture with a native tooltip naming a node. It
is now a view that zooms and pans, describes the node or arc pointed at (demand,
load still on board, time window, arrival, arc cost) and, for an instance with
time windows, comes with a Gantt chart of its routes. The pure parts -- the view
arithmetic, the load and schedule models, the descriptions, the chart -- are
extracted from the asset and run under node.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

SITE_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "site.js"
FUNCTIONS = (
    "escapeHtml", "minOf", "maxOf", "clampViewerView", "zoomViewerView", "formatViewerNumber", "routeLoadProfile",
    "scheduleFromTdSchedules", "scheduleFromTimeline", "earliestStartSchedule", "buildViewerContext", "viewerWindowText",
    "describeViewerNode", "describeViewerArc", "renderViewerFeature", "niceTicks", "renderRouteGantt",
    "arcCostLookup", "createArcCostSource", "resolveViewerSchedule",
    "viewerNodeScale", "viewerStepSequence", "stepViewerSelection",
)
PRELUDE = (
    "const VIEWER_WIDTH = 860; const VIEWER_HEIGHT = 520; const VIEWER_MAX_ZOOM = 16;"
    "const PALETTE = Array.from({ length: 20 }, (_, index) => `var(--route-${index})`);"
)

# Depot 0 and four customers on a line; node 4 is left out of the solution.
INSTANCE = {
    "depot": 0,
    "vehicle_capacity": 50,
    "coordinates": [[0, 0], [10, 0], [20, 0], [0, 7.5], [5, 5]],
    "demands": [0, 10, 25, 7, 3],
    "time_windows": [[0, 500], [0, 100], [60, 200], [0, 300], [0, 400]],
    "service_times": [0, 5, 5, 2, 1],
    "arc_costs": [[0, 10, 20, 7.5, 7], [10, 0, 10, 12.5, 7], [20, 10, 0, 21.36, 15.8], [7.5, 12.5, 21.36, 0, 5.6],
                  [7, 7, 15.8, 5.6, 0]],
}
ROUTES = [[1, 2], [3]]
CONTEXT = (
    f"const instance = {json.dumps(INSTANCE)}; const routes = {json.dumps(ROUTES)};"
    "const schedule = earliestStartSchedule(routes, instance.arc_costs, instance.time_windows, instance.service_times, 0);"
    "const context = buildViewerContext({ instance, routes, schedule, arcCost: (a, b) => instance.arc_costs[a][b] });"
)

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _run(expression: str, setup: str = ""):
    source = SITE_JS.read_text(encoding="utf-8")
    parts = [PRELUDE]
    for name in FUNCTIONS:
        found = re.search(rf"^(?:async )?function {name}\(.*?^\}}", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    # The expression may be a promise, so the asynchronous parts are awaited like the page awaits them.
    script = "\n".join(parts) + f"\n{setup}\nPromise.resolve({expression}).then((value) => console.log(JSON.stringify(value)));"
    result = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(result.stdout)


@node
def test_the_view_never_leaves_the_drawing_and_keeps_its_shape() -> None:
    whole = {"x": 0, "y": 0, "w": 860, "h": 520}
    assert _run('clampViewerView({ x: -40, y: 900, w: 5000 })') == whole
    # Zooming in by two around a point keeps that point where it is on screen.
    view = _run('zoomViewerView({ x: 0, y: 0, w: 860, h: 520 }, 2, 215, 130)')
    assert view == {"x": 107.5, "y": 65, "w": 430, "h": 260}
    assert (215 - view["x"]) / view["w"] == 215 / 860 and (130 - view["y"]) / view["h"] == 130 / 520
    # A view pushed past an edge slides back inside; zoom stops at 16x and at the whole drawing.
    assert _run('clampViewerView({ x: 700, y: 400, w: 430 })') == {"x": 430, "y": 260, "w": 430, "h": 260}
    assert _run('zoomViewerView({ x: 0, y: 0, w: 860, h: 520 }, 1000, 0, 0).w') == 860 / 16
    assert _run('zoomViewerView({ x: 100, y: 100, w: 430, h: 260 }, 0.01, 300, 200)') == whole


@node
def test_the_load_on_board_falls_by_each_demand_served() -> None:
    assert _run(f'routeLoadProfile([1, 2], {json.dumps(INSTANCE["demands"])})') == {"total": 35, "afterStop": [25, 0]}
    assert _run('routeLoadProfile([1, 2], undefined)') == {"total": 0, "afterStop": [0, 0]}


@node
def test_a_classic_schedule_starts_at_the_depot_opening_and_waits_for_windows() -> None:
    schedule = _run("schedule", CONTEXT)
    # Route 1: reach 1 at 10, serve 5; reach 2 at 25, wait for its window at 60, serve 5; back at 85.
    assert schedule[0] == {"departure": 0, "returnArrival": 85, "stops": [
        {"node": 1, "arrival": 10, "start": 10, "departure": 15}, {"node": 2, "arrival": 25, "start": 60, "departure": 65}]}
    assert schedule[1] == {"departure": 0, "returnArrival": 17, "stops": [{"node": 3, "arrival": 7.5, "start": 7.5, "departure": 9.5}]}
    # No arc costs in the file (a collection instance), or a hole in them: no schedule rather than a wrong one.
    assert _run("earliestStartSchedule([[1]], undefined, [[0, 9]], [0, 0])") is None
    assert _run("earliestStartSchedule([[1]], [[0, null], [1, 0]], [[0, 9], [0, 9]], [0, 0])") is None


@node
def test_published_schedules_are_read_into_the_same_shape() -> None:
    td = [{"departure_time": 3, "duration": 40, "return_arrival": 43,
           "stops": [{"node": 4, "arrival": 10, "wait": 2, "service_start": 12, "departure": 20}]}]
    assert _run(f"scheduleFromTdSchedules({json.dumps(td)})") == [
        {"departure": 3, "returnArrival": 43, "stops": [{"node": 4, "arrival": 10, "start": 12, "departure": 20}]}]
    assert _run("[scheduleFromTdSchedules(undefined), scheduleFromTdSchedules([]), scheduleFromTimeline({})]") == [None, None, None]
    timeline = {"routes": [{"departure": 0, "return_arrival": 99.5, "stops": [[7, 11.5, 30, 45]]}]}
    assert _run(f"scheduleFromTimeline({json.dumps(timeline)})") == [
        {"departure": 0, "returnArrival": 99.5, "stops": [{"node": 7, "arrival": 11.5, "start": 30, "departure": 45}]}]


@node
def test_a_customer_is_described_with_its_load_window_and_times() -> None:
    assert _run("describeViewerNode(2, context)", CONTEXT) == {"title": "Customer 2", "rows": [
        ["Route", "Route 1 · stop 2 of 2"], ["Demand", "25"], ["Load after this stop", "0 of 35 still on board"],
        ["Route load", "35 of capacity 50"], ["Time window", "[60, 200]"], ["Service time", "5"],
        ["Arrival", "25"], ["Waiting", "35"], ["Departure", "65"], ["Coordinates", "20, 0"]]}
    # A stop served on arrival has no waiting line.
    assert ["Waiting", "35"] not in _run("describeViewerNode(1, context).rows", CONTEXT)
    assert _run("describeViewerNode(0, context)", CONTEXT) == {"title": "Depot · node 0", "rows": [
        ["Routes", "2"], ["Vehicle capacity", "50"], ["Opening window", "[0, 500]"], ["Coordinates", "0, 0"]]}
    unvisited = _run("describeViewerNode(4, context)", CONTEXT)
    assert unvisited["rows"][:2] == [["Route", "Not visited by this solution"], ["Demand", "3"]]
    # Without time windows or a schedule (CVRP) the time lines are simply absent.
    plain = _run("describeViewerNode(1, buildViewerContext({ instance: { depot: 0, demands: instance.demands, vehicle_capacity: 50 }, routes }))", CONTEXT)
    assert plain["rows"] == [["Route", "Route 1 · stop 1 of 2"], ["Demand", "10"], ["Load after this stop", "25 of 35 still on board"],
                             ["Route load", "35 of capacity 50"]]


@node
def test_an_arc_is_described_with_its_cost_load_and_times() -> None:
    assert _run("describeViewerArc(0, 0, context)", CONTEXT) == {"title": "Arc depot → 1", "from": 0, "to": 1, "rows": [
        ["Route", "Route 1 · leg 1 of 3"], ["Arc cost", "10"], ["Load on board", "35 of 35"], ["Leaves depot", "0"], ["Reaches 1", "10"]]}
    back = _run("describeViewerArc(0, 2, context)", CONTEXT)
    assert back["title"] == "Arc 2 → depot" and back["rows"][2:] == [["Load on board", "0 of 35"], ["Leaves 2", "65"], ["Reaches depot", "85"]]
    assert _run("[describeViewerArc(0, 3, context), describeViewerArc(5, 0, context)]", CONTEXT) == [None, None]
    # Hovering rounds the cost; the pinned details print it as stored.
    rounded = "describeViewerArc(0, 0, buildViewerContext({ instance, routes, arcCost: () => 12.3456789 })"
    assert _run(f"[{rounded}).rows[1][1], {rounded}, {{ exact: true }}).rows[1][1]]", CONTEXT) == ["12.346", "12.3456789"]
    # A cost that is not known yet says why; a time-dependent arc gives its travel time at the solution's departure.
    loading = _run('describeViewerArc(0, 1, buildViewerContext({ instance, routes, arcCostNote: "Loading the distance matrix" })).rows[1]', CONTEXT)
    assert loading == ["Arc cost", "Loading the distance matrix"]
    # The note is read when the arc is described, not when the context is built: a load
    # that fails afterwards must not leave "Loading" on screen.
    later = (
        'let note = "Loading"; const late = buildViewerContext({ instance, routes, arcCostNote: () => note });'
        ' const first = describeViewerArc(0, 1, late).rows[1][1]; note = "Could not be loaded";'
    )
    assert _run("[first, describeViewerArc(0, 1, late).rows[1][1]]", CONTEXT + later) == ["Loading", "Could not be loaded"]
    assert _run("describeViewerArc(0, 1, buildViewerContext({ instance, routes, schedule, timeDependent: true })).rows[1]", CONTEXT) == [
        "Travel time", "10 at this departure"]
    # The pinned details give the difference of the two stored times to 6 decimals, where hovering keeps 2.
    late = (
        "const tdSchedule = [{ departure: 0, stops: [{ arrival: 10.25, departure: 20.5 }, { arrival: 30.623456789, departure: 40 }], returnArrival: 50 }];"
        " const tdContext = buildViewerContext({ instance, routes, schedule: tdSchedule, timeDependent: true });"
    )
    assert _run("[describeViewerArc(0, 1, tdContext).rows[1][1], describeViewerArc(0, 1, tdContext, { exact: true }).rows[1][1]]", CONTEXT + late) == [
        "10.12 at this departure", "10.123457 at this departure"]
    assert _run("describeViewerArc(0, 1, buildViewerContext({ instance, routes, timeDependent: true })).rows[1]", CONTEXT) == [
        "Travel time", "Depends on the departure time"]


@node
def test_axis_ticks_are_round_and_about_as_many_as_asked() -> None:
    assert _run("niceTicks(0, 1236)") == [0, 200, 400, 600, 800, 1000, 1200]
    assert _run("niceTicks(0, 4300)") == [0, 1000, 2000, 3000, 4000]
    assert _run("niceTicks(130, 172)") == [130, 140, 150, 160, 170]
    assert _run("niceTicks(0, 0.6)") == [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]
    assert _run("niceTicks(7, 7)") == [7]


@node
def test_the_gantt_chart_has_a_row_per_visible_route_in_its_colour() -> None:
    chart = _run("renderRouteGantt(schedule)", CONTEXT)
    assert chart.count('<g class="gantt-row">') == 2 and ">R1</text>" in chart and ">R2</text>" in chart
    assert chart.count('class="gantt-stop"') == 3 and chart.count('class="gantt-wait"') == 1
    # Each stop says which node, route and position it is, so the chart and the drawing select the same thing.
    assert 'data-node="2" data-gantt-route="0" data-gantt-stop="1"' in chart
    assert chart.count("fill:var(--route-0)") == 3 and chart.count("fill:var(--route-1)") == 1
    # The time axis runs from the first departure to the last return over the plot width.
    assert 'data-gantt-start="0" data-gantt-span="85" data-gantt-left="44" data-gantt-plot="802"' in chart
    assert '<line class="gantt-travel" x1="44" x2="846"' in chart
    # A hidden route leaves the chart and the others keep their own colour and name.
    hidden = _run("renderRouteGantt(schedule, new Set([0]))", CONTEXT)
    assert hidden.count('<g class="gantt-row">') == 1 and ">R2</text>" in hidden and "var(--route-0)" not in hidden
    assert _run("[renderRouteGantt(schedule, new Set([0, 1])), renderRouteGantt(null)]", CONTEXT) == ["", ""]


def test_only_the_record_page_gets_the_interactive_drawing() -> None:
    source = SITE_JS.read_text(encoding="utf-8")
    preview = re.search(r"^function renderPreviewSvg\(.*?^\}", source, re.S | re.M).group(0)
    # Thumbnails keep the plain picture with native tooltips; the record page opts in.
    assert 'const interactive = options.interactive === true;' in preview
    assert "<title>${escapeHtml(nodeTitle)}</title>" in preview
    assert preview.count("data-viewer>") == 1 and "data-download-svg" in preview and 'data-view-zoom="reset"' in preview
    assert source.count("interactive: true") == 1
    # The saved file must stand on its own: no stylesheet variable survives in it.
    download = re.search(r"^function serializeSvgForDownload\(.*?^\}", source, re.S | re.M).group(0)
    assert "getComputedStyle" in download and "http://www.w3.org/2000/svg" in download


def test_the_view_does_not_pan_without_a_button_held() -> None:
    source = SITE_JS.read_text(encoding="utf-8")
    viewer = re.search(r"^function setupInstanceViewer\(.*?^\}", source, re.S | re.M).group(0)
    move = viewer[viewer.index('svg.addEventListener("pointermove"'):]
    move = move[:move.index("const endDrag")]
    # A press released outside the drawing is never reported: the next move must end it, not pan.
    assert "if (!(event.buttons & 1)) {" in move and move.index("event.buttons & 1") < move.index("drag.moved = true")
    # Only the click that ends a pan is ignored, and only for a moment.
    assert "viewer.pannedAt = drag.moved ? performance.now() : 0;" in viewer
    assert "if (pannedAt && performance.now() - pannedAt < 400) return;" in viewer and "justPanned" not in viewer
    # The record page passes the cost note as a function, and the table is not measured on scroll.
    assert "arcCostNote: () => arcCosts.note," in source
    fit = source[source.index("function queueAsideFit(event)"):source.index('window.addEventListener("scroll", queueAsideFit')]
    assert 'if (event?.type === "resize") tableFitWanted = true;' in fit and "if (tableFitWanted) {" in fit


# A collection instance as its page loads it, with no matrix in the file.
SLIM = (
    'const slim = { depot: 0, coordinates: [[0, 0], [3, 4], [6, 8]], demands: [0, 4, 4],'
    ' arc_costs_source: { model: "distances-sidecar" } };'
    'const fetched = [];'
    'const published = { payload_kind: "route_arc_costs", metric: "fastest", routes: [[120.5, 130.75, 240.25]] };'
    'const fetchArcCosts = async (path) => { fetched.push(path); return published; };'
)


@node
def test_arc_costs_of_a_collection_bks_come_from_its_own_small_file() -> None:
    result = _run(
        """(async () => {
          let refreshed = 0;
          const source = createArcCostSource({ instance: slim, entry: { arc_costs_path: "/x/arc-costs.MonoCost.json" },
            routes: [[1, 2]], timeDependent: false, fetchArcCosts, onChange: () => { refreshed += 1; } });
          const before = { cost: source.get(0, 1), note: source.note, canLoad: typeof source.load === "function" };
          const load = source.load;
          await load();
          return { before, fetched, refreshed, loadAgain: source.load,
            costs: [source.get(0, 1), source.get(1, 2), source.get(2, 0)], reverse: source.get(1, 0), note: source.note };
        })()""",
        SLIM,
    )
    assert result["before"] == {"cost": None, "note": "Loading the arc costs…", "canLoad": True}
    # One request, for the file of this BKS, never the distances matrix.
    assert result["fetched"] == ["/x/arc-costs.MonoCost.json"]
    assert result["costs"] == [120.5, 130.75, 240.25]
    assert result["refreshed"] == 1 and result["loadAgain"] is None
    # An arc the solution does not use is not in the file, and is not guessed.
    assert result["reverse"] is None and result["note"] == "Not an arc of this solution"


@node
def test_an_arc_costs_file_that_does_not_match_the_routes_is_refused() -> None:
    assert _run("arcCostLookup({ routes: [[1, 2]] }, [[1, 2]], 0)") is None
    assert _run("arcCostLookup({ routes: [[1, 2, 3]] }, [[1, 2], [3]], 0)") is None
    assert _run('arcCostLookup({ routes: [[1, "2", 3]] }, [[1, 2]], 0)') is None
    result = _run(
        """(async () => {
          const source = createArcCostSource({ instance: slim, entry: { arc_costs_path: "/x/a.json" },
            routes: [[1], [2]], timeDependent: false, fetchArcCosts });
          const warn = console.warn; console.warn = () => {};
          await source.load();
          console.warn = warn;
          return { cost: source.get(0, 1), note: source.note };
        })()""",
        SLIM,
    )
    assert result == {"cost": None, "note": "The arc costs could not be loaded"}


@node
def test_arc_costs_need_no_request_when_the_instance_embeds_its_matrix_or_publishes_none() -> None:
    embedded = _run(
        """(() => { const source = createArcCostSource({ instance, entry: { arc_costs_path: "/x/a.json" }, routes,
          timeDependent: false, fetchArcCosts: () => { throw new Error("no request expected"); } });
          return { cost: source.get(2, 3), load: source.load }; })()""",
        CONTEXT,
    )
    assert embedded == {"cost": 21.36, "load": None}
    unpublished = _run(
        'createArcCostSource({ instance: slim, entry: {}, routes: [[1, 2]], timeDependent: false })', SLIM
    )
    assert unpublished["note"] == "Not published with this instance" and unpublished["load"] is None
    time_dependent = _run(
        'createArcCostSource({ instance: slim, entry: { arc_costs_path: "/x/a.json" }, routes: [[1, 2]], timeDependent: true })', SLIM
    )
    assert time_dependent["note"] == "" and time_dependent["load"] is None


# Arc costs whose binary64 sum drifts, since 0.1 + 0.2 + 0.3 is 0.6000000000000001 in
# binary64, while the exact sum of the three stored values is nearest to 0.6.
DRIFT = (
    'const drift = { depot: 0, time_windows: [[0, 100], [0, 100], [0, 100]], service_times: [0, 0, 0],'
    ' arc_costs: [[0, 0.1, 0.9], [0.1, 0, 0.2], [0.3, 0.2, 0]] };'
    'const bks = { routes: [[1, 2]] };'
    'const timeline = { time_unit: null, routes: [{ departure: 0, return_arrival: 0.6,'
    ' stops: [[1, 0.1, 0.1, 0.1], [2, 0.30000000000000004, 0.30000000000000004, 0.30000000000000004]] }] };'
)


@node
def test_a_published_schedule_is_shown_as_published_and_never_recomputed() -> None:
    result = _run(
        """resolveViewerSchedule({ timeline_path: "/x/timeline.MonoCost.json", timeline_clock: "checker" }, drift, bks, false,
          async (path) => ({ ...timeline, requested: path }))""",
        DRIFT,
    )
    assert result["source"] == "checker" and result["unit"] == ""
    assert result["routes"][0]["returnArrival"] == 0.6
    # The same additions in binary64 land on the next representable number.
    assert _run("earliestStartSchedule(bks.routes, drift.arc_costs, drift.time_windows, drift.service_times, 0)[0].returnArrival", DRIFT) == 0.6000000000000001
    seconds = _run(
        """resolveViewerSchedule({ timeline_path: "/x/t.json", timeline_clock: "checker" }, drift, bks, false,
          async () => ({ ...timeline, time_unit: "s" }))""",
        DRIFT,
    )
    assert seconds["unit"] == "seconds"


@node
def test_the_browser_schedule_is_only_a_fallback_and_says_it_is_approximate() -> None:
    missing = _run("resolveViewerSchedule({}, drift, bks, false, async () => { throw new Error('no request expected'); })", DRIFT)
    assert missing["source"] == "computed"
    failed = _run(
        """(async () => { const warn = console.warn; console.warn = () => {};
          const result = await resolveViewerSchedule({ timeline_path: "/x/t.json", timeline_clock: "checker" }, drift, bks, false,
            async () => { throw new Error("404"); });
          console.warn = warn; return result; })()""",
        DRIFT,
    )
    assert failed["source"] == "computed"
    # A free-flow clock is the workbench animation's, not the checker's schedule.
    borrowed = _run(
        """resolveViewerSchedule({ timeline_path: "/x/t.json", timeline_clock: "free_flow_fastest" }, drift, bks, false,
          async () => { throw new Error("no request expected"); })""",
        DRIFT,
    )
    assert borrowed["source"] == "computed"
    source = SITE_JS.read_text(encoding="utf-8")
    notes = re.search(r"const GANTT_SOURCE_NOTES = \{.*?\};", source, re.S).group(0)
    computed = re.search(r'computed: "([^"]*)"', notes).group(1)
    assert "approximate" in computed and "binary64" in computed
    checker = re.search(r'checker: "([^"]*)"', notes).group(1)
    assert "exact rational arithmetic" in checker


@node
def test_a_time_dependent_record_uses_its_stored_schedule() -> None:
    result = _run(
        """resolveViewerSchedule({ td_schedules: [{ departure_time: 5, return_arrival: 40,
          stops: [{ node: 1, arrival: 12, wait: 0, service_start: 12, departure: 20 }] }] }, drift, bks, true,
          async () => { throw new Error("no request expected"); })""",
        DRIFT,
    )
    assert result["source"] == "td" and result["routes"][0]["stops"][0]["arrival"] == 12


@node
def test_a_marker_keeps_its_size_on_a_narrow_screen_and_under_zoom() -> None:
    # Drawn at its full width, so the scale is the fraction of the drawing in view.
    assert _run("[viewerNodeScale(860, 860), viewerNodeScale(430, 860), viewerNodeScale(860, 1200)]") == [1, 0.5, 1]
    # On a 360 px phone the drawing is shown 2.39 times smaller, and the marker is drawn that much larger.
    phone = _run("viewerNodeScale(860, 360)")
    assert abs(phone - 860 / 360) < 1e-12
    # Radius 4 in drawing units, times the scale, times the screen ratio, i.e. 4 px on screen again.
    assert abs(4 * phone * (360 / 860) - 4) < 1e-12
    # Capped, so that the markers of a dense instance do not merge on a very narrow screen.
    assert _run("viewerNodeScale(860, 200)") == 3
    # A drawing that is not laid out yet has no width to go by.
    assert _run("[viewerNodeScale(860, 0), viewerNodeScale(430, NaN)]") == [1, 0.5]


@node
def test_the_keyboard_steps_through_the_arcs_and_stops_of_the_visible_routes() -> None:
    sequence = _run("viewerStepSequence([[1, 2], [3]])")
    assert sequence == [
        {"kind": "arc", "route": 0, "leg": 0}, {"kind": "node", "node": 1}, {"kind": "arc", "route": 0, "leg": 1},
        {"kind": "node", "node": 2}, {"kind": "arc", "route": 0, "leg": 2},
        {"kind": "arc", "route": 1, "leg": 0}, {"kind": "node", "node": 3}, {"kind": "arc", "route": 1, "leg": 1},
    ]
    # A route hidden by the display options is skipped.
    assert _run("viewerStepSequence([[1, 2], [3]], new Set([0])).map((feature) => feature.kind + (feature.node ?? feature.leg))") == ["arc0", "node3", "arc1"]
    setup = "const sequence = viewerStepSequence([[1, 2], [3]]);"
    # From nothing, the first feature going forward, the last going back.
    assert _run("stepViewerSelection(sequence, null, 1)", setup) == sequence[0]
    assert _run("stepViewerSelection(sequence, null, -1)", setup) == sequence[-1]
    assert _run('stepViewerSelection(sequence, { kind: "node", node: 1 }, 1)', setup) == sequence[2]
    assert _run('stepViewerSelection(sequence, { kind: "arc", route: 0, leg: 2 }, 1)', setup) == sequence[5]
    # It wraps at both ends.
    assert _run('stepViewerSelection(sequence, { kind: "arc", route: 1, leg: 1 }, 1)', setup) == sequence[0]
    assert _run('stepViewerSelection(sequence, { kind: "arc", route: 0, leg: 0 }, -1)', setup) == sequence[-1]
    # A selection that is no longer on a visible route starts over. Nothing to step through gives nothing.
    assert _run('stepViewerSelection(sequence, { kind: "node", node: 4 }, 1)', setup) == sequence[0]
    assert _run("stepViewerSelection([], null, 1)") is None


@node
def test_the_drawing_is_wired_for_the_keyboard_and_for_fingers() -> None:
    source = SITE_JS.read_text(encoding="utf-8")
    css = SITE_JS.with_name("site.css").read_text(encoding="utf-8")
    # The keys reach the stepping, and the details they fill are announced.
    assert 'stepSelection(["n", "N", "."].includes(event.key) ? 1 : -1)' in source
    assert 'data-viewer-details aria-live="polite"' in source
    assert "N and P step through the stops and arcs" in source
    # A marker carries a wider target that only a coarse pointer can hit, and it is never styled as the marker.
    assert 'class="node-hit"' in source
    rule = re.search(r"\.viewer-interactive \.node-hit \{([^}]*)\}", css).group(1)
    assert "pointer-events: none" in rule
    coarse = re.search(r"@media \(pointer: coarse\) \{\s*\.viewer-interactive \.node-hit \{([^}]*)\}", css).group(1)
    assert "pointer-events: all" in coarse
    assert ".viewer-node.viewer-selected > :not(.node-hit)" in css and ".viewer-node.viewer-selected > *" not in css
    # The wide target does not follow the drawing into a downloaded file.
    assert 'element.matches(".arc-hit, .node-hit, .gantt-hit, [data-gantt-window]")' in source


@node
def test_pinned_details_give_the_times_as_published_and_hovering_rounds() -> None:
    setup = CONTEXT + (
        "const td = buildViewerContext({ instance, routes, timeDependent: true, schedule: ["
        "{ departure: 0.123456789, returnArrival: 99.87654321, stops: ["
        "{ node: 1, arrival: 10.123456789, start: 12.5, departure: 17.25 }, { node: 2, arrival: 30.000000001, start: 30.000000001, departure: 35.5 }] },"
        "{ departure: 0, returnArrival: 20, stops: [{ node: 3, arrival: 7.5, start: 7.5, departure: 9.5 }] }] });"
    )
    hover = dict(_run("describeViewerNode(1, td).rows", setup))
    pinned = dict(_run("describeViewerNode(1, td, { exact: true }).rows", setup))
    assert hover["Arrival"] == "10.12" and pinned["Arrival"] == "10.123456789"
    # The waiting time is a difference taken in the browser. The published value is the start of service.
    assert "Service start" not in hover and pinned["Service start"] == "12.5"
    assert pinned["Departure"] == "17.25"
    arc_hover = dict(_run("describeViewerArc(0, 1, td).rows", setup))
    arc_pinned = dict(_run("describeViewerArc(0, 1, td, { exact: true }).rows", setup))
    assert arc_hover["Reaches 2"] == "30" and arc_pinned["Reaches 2"] == "30.000000001"
    assert arc_pinned["Leaves 1"] == "17.25"


def _css_rule(css: str, selector: str) -> str:
    return re.search(rf"{re.escape(selector)}\s*\{{([^}}]*)\}}", css).group(1)


def _token(tokens: str, theme: str, name: str) -> tuple[int, int, int]:
    block = re.search(r':root \{(.*?)\n\}' if theme == "light" else r'\[data-theme="dark"\] \{(.*?)\n\}', tokens, re.S).group(1)
    value = re.search(rf"--{name}: #([0-9a-f]{{6}});", block).group(1)
    return tuple(int(value[index:index + 2], 16) for index in (0, 2, 4))


def _luminance(colour: tuple[float, float, float]) -> float:
    def channel(value: float) -> float:
        value /= 255
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

    red, green, blue = map(channel, colour)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def test_gantt_labels_are_readable_on_the_drawing_background_in_both_themes() -> None:
    css = SITE_JS.with_name("site.css").read_text(encoding="utf-8")
    tokens = SITE_JS.with_name("nocturne-tokens.css").read_text(encoding="utf-8")
    fill = re.search(r"fill: ([^;]+);", _css_rule(css, ".gantt-label,\n.gantt-tick")).group(1)
    mix = re.fullmatch(r"color-mix\(in srgb, var\(--(\w+)\) (\d+)%, var\(--(\w+)\)\)", fill)
    assert mix, f"unexpected label colour: {fill}"
    foreground, share, background = mix.group(1), int(mix.group(2)) / 100, mix.group(3)
    assert background == "svg"
    for theme in ("light", "dark"):
        ink, ground = _token(tokens, theme, foreground), _token(tokens, theme, background)
        text = tuple(round(a * share + b * (1 - share)) for a, b in zip(ink, ground, strict=True))
        lighter, darker = sorted((_luminance(text), _luminance(ground)), reverse=True)
        assert (lighter + 0.05) / (darker + 0.05) >= 4.5, theme


def test_the_gantt_chart_scrolls_instead_of_shrinking_its_labels() -> None:
    source = SITE_JS.read_text(encoding="utf-8")
    css = SITE_JS.with_name("site.css").read_text(encoding="utf-8")
    # Drawn 860 units wide with 11-unit labels, so at its natural width a label is 11 px.
    assert "min-width: 860px" in _css_rule(css, ".route-gantt") and "font-size: 11px" in _css_rule(css, ".gantt-label,\n.gantt-tick")
    assert "overflow-x: auto" in _css_rule(css, ".gantt-scroll")
    # The scroller is reachable by keyboard and the tooltip stays outside it, so it is not clipped.
    assert re.search(r'<div class="gantt-scroll" tabindex="0"[^>]*>\$\{chart\}</div><div class="viewer-tooltip"', source)
