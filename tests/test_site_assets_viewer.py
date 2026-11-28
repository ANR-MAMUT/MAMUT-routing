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
        found = re.search(rf"^function {name}\(.*?^\}}", source, re.S | re.M)
        assert found, f"{name} not found in site.js"
        parts.append(found.group(0))
    script = "\n".join(parts) + f"\n{setup}\nconsole.log(JSON.stringify({expression}));"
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
