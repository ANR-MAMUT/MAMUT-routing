"""Per-BKS schedules and arc costs published next to instance pages.

``timeline.<Objective>.json`` holds the per-stop schedule of a BKS. It is built
here at publish time in exact rational arithmetic on the binary64 operands, and
each event time is then stored as its nearest binary64 value
(``mamut_routing_tools.timeline.build_static_timeline``), so the browser never
has to re-implement the checker:

- VRPTW (``clock: "checker"``): the instance's own arc costs with the checker's
  waiting and service rules. A classic family carries its matrix in the instance
  file, and a collection instance on the ``fastest`` metric resolves its
  distances sidecar. This is the schedule the checker validates.
- CVRP of a geographic collection (``clock: "free_flow_fastest"``): a
  capacity-only instance has no time, so the base's ``fastest`` matrix (free-flow
  seconds) clocks the routes, borrowed from the fastest sibling when the BKS is on
  the shortest or Euclidean metric. It only feeds the workbench animation.

Time-dependent BKS get no timeline file because their pages already carry the
checker-derived ``td_schedules``, which the client converts. A collection
instance whose ``fastest`` distances sidecar is not shipped (Mamut2026 above
n = 1000) gets no timeline, and the client falls back to constant-speed timing.

``arc-costs.<Objective>.json`` holds the cost of every arc a BKS traverses, in the
instance's own metric and as stored by the instance. It lets the record page
label an arc without downloading the whole distances sidecar. Only collection
instances get one, since a classic instance file already embeds its matrix.
"""

from __future__ import annotations

import math
import warnings
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict

from mamut_routing_lib.artifacts import is_collection_instance, load_benchmark_instance, resolve_arc_costs
from mamut_routing_lib.enums import ObjectiveFunction
from mamut_routing_lib.models import ArcCostsEuclidean
from mamut_routing_tools.timeline import TimelineError, build_static_timeline

TimelineClock = Literal["checker", "free_flow_fastest"]


class RouteTimelineRoute(BaseModel):
    model_config = ConfigDict(extra="forbid")

    departure: float
    return_arrival: float
    #: ``[node, arrival, service_start, departure]`` per visited customer.
    stops: list[tuple[int, float, float, float]]


class RouteTimelinePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload_kind: Literal["route_timeline"] = "route_timeline"
    schema_version: Literal[1] = 1
    objective_function: ObjectiveFunction
    route_path: str
    clock: TimelineClock
    #: The metric whose arc costs clock the routes. None for a classic family,
    #: whose instance has a single embedded matrix and no metric variants.
    clock_metric: Literal["fastest"] | None = "fastest"
    #: Seconds for the geographic collections. None for a classic family, whose
    #: times are in the unit of its instance file.
    time_unit: Literal["s"] | None = "s"
    start_rule: Literal["depot_at_zero", "depot_opening"]
    routes: list[RouteTimelineRoute]


class RouteArcCostsPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload_kind: Literal["route_arc_costs"] = "route_arc_costs"
    schema_version: Literal[1] = 1
    objective_function: ObjectiveFunction
    route_path: str
    #: The instance's own metric (``euclidean``, ``shortest``, ``fastest``).
    metric: str
    #: Per route, the cost of each traversed arc in route order, from the depot
    #: to the first customer, between consecutive customers and back to the depot.
    routes: list[list[float]]


def route_timeline_filename(objective_function: ObjectiveFunction) -> str:
    return f"timeline.{objective_function.value}.json"


def route_arc_costs_filename(objective_function: ObjectiveFunction) -> str:
    return f"arc-costs.{objective_function.value}.json"


#: Hydrated matrices by instance path. Resolution groups are per base, so a
#: worker holds the matrices the variants of one base share. site_payloads clears
#: the memo between groups.
_ARC_COSTS_MEMO: dict[Path, list[list[float]] | None] = {}


def clear_route_timeline_memo() -> None:
    _ARC_COSTS_MEMO.clear()


def _collection_arc_costs(instance, instance_path: Path) -> list[list[float]] | None:
    """The sha-verified matrix of a collection instance, or None when it is not shipped."""
    key = instance_path.resolve()
    if key not in _ARC_COSTS_MEMO:
        try:
            _ARC_COSTS_MEMO[key] = resolve_arc_costs(instance, instance_path)
        except (OSError, ValueError):
            # Not shipped (large Mamut2026 tiers) or not a collection instance.
            _ARC_COSTS_MEMO[key] = None
    return _ARC_COSTS_MEMO[key]


def _fastest_sibling_path(instance_path: Path, metric: str) -> Path | None:
    """The same base's ``fastest`` instance: the metric directory swapped."""
    parts = list(instance_path.parts)
    for index in range(len(parts) - 1, -1, -1):
        if parts[index] == metric:
            candidate = Path(*parts[:index], "fastest", *parts[index + 1 :])
            return candidate if candidate.is_file() else None
    return None


def fastest_arc_costs(instance, instance_path: Path) -> list[list[float]] | None:
    """The base's free-flow ``fastest`` matrix, sha-verified, or None when not shipped."""
    metric = getattr(getattr(instance, "metric_variant", None), "value", None)
    if metric is None:
        return None
    if metric == "fastest":
        return _collection_arc_costs(instance, instance_path)
    fastest_path = _fastest_sibling_path(instance_path, metric)
    if fastest_path is None:
        return None
    key = fastest_path.resolve()
    if key not in _ARC_COSTS_MEMO:
        try:
            return _collection_arc_costs(load_benchmark_instance(fastest_path), fastest_path)
        except (OSError, ValueError):
            _ARC_COSTS_MEMO[key] = None
    return _ARC_COSTS_MEMO[key]


def build_route_timeline(
    instance,
    instance_path: Path,
    routes: list[list[int]],
    objective_function: ObjectiveFunction,
    route_path: str,
) -> RouteTimelinePayload | None:
    time_windows = getattr(instance, "time_windows", None)
    if is_collection_instance(instance):
        arc_costs = fastest_arc_costs(instance, instance_path)
        checker_clock = time_windows is not None and instance.metric_variant.value == "fastest"
        clock_metric, time_unit = "fastest", "s"
    else:
        # In a classic family the embedded matrix is the checker's operand. Without
        # time windows the instance has no clock at all.
        arc_costs = getattr(instance, "arc_costs", None) if time_windows is not None else None
        checker_clock = True
        clock_metric, time_unit = None, None
    if arc_costs is None:
        return None
    try:
        timeline = build_static_timeline(
            routes,
            arc_costs,
            depot=instance.depot,
            time_windows=time_windows,
            service_times=getattr(instance, "service_times", None),
        )
    except TimelineError as error:
        warnings.warn(f"No route timeline for {instance_path} ({objective_function.value}): {error}", stacklevel=2)
        return None
    return RouteTimelinePayload(
        objective_function=objective_function,
        route_path=route_path,
        clock="checker" if checker_clock else "free_flow_fastest",
        clock_metric=clock_metric,
        time_unit=time_unit,
        start_rule=timeline["start_rule"],
        routes=timeline["routes"],
    )


def _traversed_arcs(routes: list[list[int]], depot: int):
    for route in routes:
        stops = [depot, *route, depot]
        yield list(zip(stops, stops[1:], strict=False))


def build_route_arc_costs(
    instance,
    instance_path: Path,
    routes: list[list[int]],
    objective_function: ObjectiveFunction,
    route_path: str,
) -> RouteArcCostsPayload | None:
    """The traversed arc costs of a collection BKS in its own metric, or None when its matrix is not shipped."""
    if not is_collection_instance(instance):
        return None
    source = instance.arc_costs_source
    if isinstance(source, ArcCostsEuclidean):
        # The rule of mamut_routing_lib.artifacts.resolve_arc_costs, applied to
        # the traversed arcs only, since a 4000-customer matrix has 16 million entries.
        coordinates = instance.coordinates

        def cost(origin: int, destination: int) -> float:
            if origin == destination:
                return 0.0
            (ax, ay), (bx, by) = coordinates[origin], coordinates[destination]
            return round(math.hypot(float(bx) - float(ax), float(by) - float(ay)), source.decimals)
    else:
        matrix = _collection_arc_costs(instance, instance_path)
        if matrix is None:
            return None

        def cost(origin: int, destination: int) -> float:
            return matrix[origin][destination]

    return RouteArcCostsPayload(
        objective_function=objective_function,
        route_path=route_path,
        metric=instance.metric_variant.value,
        routes=[[cost(origin, destination) for origin, destination in arcs] for arcs in _traversed_arcs(routes, instance.depot)],
    )
