"""Workbench animation timelines published next to collection instance pages."""

from __future__ import annotations

import json
from fractions import Fraction
from pathlib import Path

import pytest

from mamut_routing_lib.artifacts import load_benchmark_instance, resolve_arc_costs
from mamut_routing_lib.checker import compute_solution_cost
from mamut_routing_lib.enums import ObjectiveFunction
from mamut_routing_lib.json_utils import save_json_to_file
from mamut_routing_lib.models import BenchmarkBKS, BenchmarkInstanceCVRP, BenchmarkInstanceVRPTW
from mamut_routing_lib.sidecars import CollectionMarker, save_collection_marker
from mamut_routing_publish.route_timeline import (
    RouteArcCostsPayload,
    RouteTimelinePayload,
    build_route_arc_costs,
    build_route_timeline,
    clear_route_timeline_memo,
)
from mamut_routing_publish.site_payloads import generate_site_payloads
from test_site_payloads import _COLLECTION_BASE, _COLLECTION_CITY, build_collection_fixture


def _bks(path: Path, routes: list[list[int]], cost: float) -> None:
    save_json_to_file(
        BenchmarkBKS(
            instance_name=path.name.split(".bks.")[0],
            routes=routes,
            cost=cost,
            objective_function=ObjectiveFunction.MONO_COST,
            metadata={"authors": "fixture"},
        ).model_dump(mode="json"),
        path,
    )


def _page(payload_root: Path, problem: str, metric: str, base: str) -> dict:
    page = payload_root / "benchmarks" / problem / "poryos2026" / metric / _COLLECTION_CITY / "n=2" / base / "index.json"
    return json.loads(page.read_text(encoding="utf-8"))


def _timeline(site_output: Path, entry: dict) -> dict:
    path = site_output / "site-payloads" / entry["timeline_path"].strip("/")
    payload = json.loads(path.read_text(encoding="utf-8"))
    RouteTimelinePayload.model_validate(payload)
    return payload


def test_collection_bks_pages_link_checker_faithful_timelines(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    collection = build_collection_fixture(repo)
    # A BKS on the euclidean sibling (no time of its own) and one on the VRPTW variant.
    euclidean_dir = collection / "CVRP" / "euclidean" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE
    _bks(euclidean_dir / f"{_COLLECTION_BASE}.bks.MonoCost.json", [[1, 2]], 20.0)
    vrptw_dir = collection / "VRPTW" / "fastest" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE
    _bks(vrptw_dir / f"{_COLLECTION_BASE}.bks.MonoCost.json", [[1, 2]], 491.5)

    site_output = repo / "dist"
    generate_site_payloads(repo, source_commit="fixture123", site_output_dir=site_output)
    payload_root = site_output / "site-payloads"

    # CVRP on its own fastest metric: free-flow seconds, no waiting, no service.
    cvrp_entry = _page(payload_root, "cvrp", "fastest", _COLLECTION_BASE)["bks_entries"][0]
    route_path = f"/benchmarks/cvrp/poryos2026/fastest/{_COLLECTION_CITY}/n=2/{_COLLECTION_BASE}/"
    assert cvrp_entry["timeline_path"] == f"{route_path}timeline.MonoCost.json"
    assert cvrp_entry["timeline_clock"] == "free_flow_fastest"
    cvrp = _timeline(site_output, cvrp_entry)
    assert cvrp["start_rule"] == "depot_at_zero"
    assert cvrp["route_path"] == route_path and cvrp["clock_metric"] == "fastest"
    assert cvrp["routes"] == [
        {"departure": 0.0, "return_arrival": 491.5, "stops": [[1, 120.5, 120.5, 120.5], [2, 251.25, 251.25, 251.25]]}
    ]

    # The euclidean BKS borrows the base's fastest clock: same stops, same times.
    euclidean_entry = _page(payload_root, "cvrp", "euclidean", _COLLECTION_BASE)["bks_entries"][0]
    assert euclidean_entry["timeline_clock"] == "free_flow_fastest"
    assert _timeline(site_output, euclidean_entry)["routes"] == cvrp["routes"]

    # VRPTW: the checker's schedule, with service times.
    vrptw_entry = _page(payload_root, "vrptw", "fastest", _COLLECTION_BASE)["bks_entries"][0]
    assert vrptw_entry["timeline_clock"] == "checker"
    assert _timeline(site_output, vrptw_entry)["start_rule"] == "depot_opening"
    assert _timeline(site_output, vrptw_entry)["routes"] == [
        {"departure": 0.0, "return_arrival": 511.5, "stops": [[1, 120.5, 120.5, 130.5], [2, 261.25, 261.25, 271.25]]}
    ]


def test_no_timeline_without_a_shipped_fastest_matrix(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    collection = build_collection_fixture(repo)
    euclidean_path = collection / "CVRP" / "euclidean" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE / f"{_COLLECTION_BASE}.vrp.json"
    instance = load_benchmark_instance(euclidean_path)
    # The fastest sibling is gone (as for Mamut2026 tiers above n = 1000).
    (collection / "CVRP" / "fastest" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE / f"{_COLLECTION_BASE}.vrp.json").unlink()
    clear_route_timeline_memo()
    assert build_route_timeline(instance, euclidean_path, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/") is None


def _classic_vrptw(**overrides) -> BenchmarkInstanceVRPTW:
    fields = dict(
        instance_name="C101",
        instance_origin="Solomon1987",
        benchmark_name="Sintef2008",
        num_customers=3,
        num_vehicles=2,
        vehicle_capacity=10,
        coordinates=[(0, 0), (1, 1), (2, 2), (3, 3)],
        demands=[0, 1, 2, 3],
        service_times=[0, 0, 0, 0],
        time_windows=[(0, 100), (0, 100), (0, 100), (0, 100)],
        depot=0,
        # Costs that binary64 cannot hold exactly. Adding them one by one in
        # binary64 drifts from the exact sum of the stored operands.
        arc_costs=[[0, 0.1, 0.9, 0.3], [0.1, 0, 0.2, 0.7], [0.9, 0.2, 0, 0.3], [0.3, 0.7, 0.3, 0]],
    )
    fields.update(overrides)
    return BenchmarkInstanceVRPTW(**fields)


def test_classic_vrptw_timeline_is_the_exact_schedule_of_the_embedded_matrix(tmp_path: Path) -> None:
    instance = _classic_vrptw()
    timeline = build_route_timeline(instance, tmp_path / "C101.vrp.json", [[1, 2, 3]], ObjectiveFunction.MONO_COST, "/x/")
    assert timeline is not None
    assert timeline.clock == "checker" and timeline.start_rule == "depot_opening"
    # A classic family has one embedded matrix and its own time unit.
    assert timeline.clock_metric is None and timeline.time_unit is None

    exact = [Fraction(0.1), Fraction(0.1) + Fraction(0.2), Fraction(0.1) + Fraction(0.2) + Fraction(0.3)]
    route = timeline.routes[0]
    assert [stop[1] for stop in route.stops] == [float(value) for value in exact]
    back = exact[-1] + Fraction(0.3)
    assert route.return_arrival == float(back)
    # Without waiting or service the tour lasts exactly what the checker prices it.
    assert back == compute_solution_cost(instance, [[1, 2, 3]], backend="python")
    # The point of publishing it is that the same additions in binary64 give another number.
    assert 0.1 + 0.2 + 0.3 + 0.3 != float(back)


def test_classic_vrptw_timeline_waits_and_serves_like_the_checker(tmp_path: Path) -> None:
    instance = _classic_vrptw(service_times=[0, 10, 10, 10], time_windows=[(0, 100), (5, 100), (0, 100), (0, 100)])
    timeline = build_route_timeline(instance, tmp_path / "C101.vrp.json", [[1, 2], [3]], ObjectiveFunction.MONO_COST, "/x/")
    first, second = timeline.routes
    assert first.stops[0] == (1, 0.1, 5.0, 15.0)
    assert first.stops[1] == (2, float(15 + Fraction(0.2)), float(15 + Fraction(0.2)), float(25 + Fraction(0.2)))
    assert first.return_arrival == float(25 + Fraction(0.2) + Fraction(0.9))
    assert second.stops == [(3, 0.3, 0.3, 10.3)]


def test_classic_cvrp_has_no_clock(tmp_path: Path) -> None:
    instance = BenchmarkInstanceCVRP(
        instance_name="X-n3-k1",
        instance_origin="OsmCvrpGen",
        benchmark_name="Sintef2008",
        num_customers=2,
        vehicle_capacity=10,
        coordinates=[(0, 0), (1, 1), (2, 2)],
        demands=[0, 1, 2],
        depot=0,
        arc_costs=[[0, 1, 2], [1, 0, 3], [2, 3, 0]],
    )
    path = tmp_path / "X-n3-k1.vrp.json"
    assert build_route_timeline(instance, path, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/") is None
    # Its matrix is in the instance file the page already loads.
    assert build_route_arc_costs(instance, path, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/") is None


def test_classic_vrptw_page_links_its_timeline_and_no_arc_costs_file(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    root = repo / "benchmarks" / "Sintef2008"
    save_collection_marker(CollectionMarker(family="Sintef2008", layout_version=2), root)
    instance_path = root / "VRPTW" / "n=3" / "C101.vrp.json"
    save_json_to_file(_classic_vrptw().model_dump(mode="json"), instance_path)
    _bks(instance_path.with_name("C101.bks.MonoCost.json"), [[1, 2, 3]], 0.9)

    site_output = repo / "dist"
    generate_site_payloads(repo, source_commit="fixture123", site_output_dir=site_output)
    page = json.loads((site_output / "site-payloads" / "benchmarks" / "vrptw" / "sintef2008" / "n=3" / "C101" / "index.json").read_text(encoding="utf-8"))
    entry = page["bks_entries"][0]
    assert entry["timeline_clock"] == "checker"
    assert entry["timeline_path"] == f"{page['route_path']}timeline.MonoCost.json"
    assert entry["arc_costs_path"] is None
    timeline = _timeline(site_output, entry)
    assert timeline["time_unit"] is None and timeline["clock_metric"] is None
    assert timeline["routes"][0]["return_arrival"] == float(Fraction(0.1) + Fraction(0.2) + Fraction(0.3) + Fraction(0.3))


def _arc_costs(site_output: Path, entry: dict) -> dict:
    path = site_output / "site-payloads" / entry["arc_costs_path"].strip("/")
    payload = json.loads(path.read_text(encoding="utf-8"))
    RouteArcCostsPayload.model_validate(payload)
    return payload


def test_collection_bks_pages_link_the_costs_of_their_traversed_arcs(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    collection = build_collection_fixture(repo)
    euclidean_dir = collection / "CVRP" / "euclidean" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE
    _bks(euclidean_dir / f"{_COLLECTION_BASE}.bks.MonoCost.json", [[2], [1]], 20.0)

    site_output = repo / "dist"
    generate_site_payloads(repo, source_commit="fixture123", site_output_dir=site_output)
    payload_root = site_output / "site-payloads"

    # A distances sidecar gives the stored values of the arcs of the route, depot to depot.
    fastest_entry = _page(payload_root, "cvrp", "fastest", _COLLECTION_BASE)["bks_entries"][0]
    route_path = f"/benchmarks/cvrp/poryos2026/fastest/{_COLLECTION_CITY}/n=2/{_COLLECTION_BASE}/"
    assert fastest_entry["arc_costs_path"] == f"{route_path}arc-costs.MonoCost.json"
    fastest = _arc_costs(site_output, fastest_entry)
    assert fastest["metric"] == "fastest" and fastest["route_path"] == route_path
    assert fastest["routes"] == [[120.5, 130.75, 240.25]]

    # Euclidean costs follow the instance's own metric, not the fastest matrix that clocks its animation.
    euclidean_entry = _page(payload_root, "cvrp", "euclidean", _COLLECTION_BASE)["bks_entries"][0]
    euclidean = _arc_costs(site_output, euclidean_entry)
    assert euclidean["metric"] == "euclidean"
    euclidean_path = euclidean_dir / f"{_COLLECTION_BASE}.vrp.json"
    matrix = resolve_arc_costs(load_benchmark_instance(euclidean_path), euclidean_path)
    assert euclidean["routes"] == [[matrix[0][2], matrix[2][0]], [matrix[0][1], matrix[1][0]]]


def test_euclidean_arc_costs_round_like_the_library_on_a_tie(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    collection = build_collection_fixture(repo)
    euclidean_path = collection / "CVRP" / "euclidean" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE / f"{_COLLECTION_BASE}.vrp.json"
    payload = json.loads(euclidean_path.read_text(encoding="utf-8"))
    # 0.0625 and 0.1875 are exact in binary64 and halfway between two 3-decimal
    # values. The library rounds such a tie to the even digit (0.062, 0.188).
    payload["coordinates"] = [[0.0, 0.0], [0.0625, 0.0], [0.0, 0.1875]]
    save_json_to_file(payload, euclidean_path)
    instance = load_benchmark_instance(euclidean_path)
    matrix = resolve_arc_costs(instance, euclidean_path)
    assert (matrix[0][1], matrix[0][2]) == (0.062, 0.188)
    arc_costs = build_route_arc_costs(instance, euclidean_path, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/")
    assert arc_costs.routes == [[matrix[0][1], matrix[1][2], matrix[2][0]]]


def test_no_arc_costs_file_without_a_shipped_matrix(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    collection = build_collection_fixture(repo)
    fastest_path = collection / "CVRP" / "fastest" / _COLLECTION_CITY / "n=2" / _COLLECTION_BASE / f"{_COLLECTION_BASE}.vrp.json"
    instance = load_benchmark_instance(fastest_path)
    # The distances sidecar is not shipped (as for Mamut2026 tiers above n = 1000).
    (collection / instance.arc_costs_source.distances.path).unlink()
    clear_route_timeline_memo()
    assert build_route_arc_costs(instance, fastest_path, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/") is None


def test_invalid_shipped_matrix_is_reported(tmp_path: Path) -> None:
    collection = build_collection_fixture(tmp_path / "repo")
    relative = Path(_COLLECTION_CITY) / "n=2" / _COLLECTION_BASE / f"{_COLLECTION_BASE}.vrp.json"
    fastest = collection / "CVRP" / "fastest" / relative
    payload = json.loads(fastest.read_text(encoding="utf-8"))
    payload["arc_costs_source"]["distances"]["sha256"] = "0" * 64
    save_json_to_file(payload, fastest)
    euclidean = collection / "CVRP" / "euclidean" / relative
    clear_route_timeline_memo()
    with pytest.raises(ValueError, match="sha256 mismatch"):
        build_route_timeline(load_benchmark_instance(euclidean), euclidean, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/")
    with pytest.raises(ValueError, match="sha256 mismatch"):
        build_route_arc_costs(load_benchmark_instance(fastest), fastest, [[1, 2]], ObjectiveFunction.MONO_COST, "/x/")
