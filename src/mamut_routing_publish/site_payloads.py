"""Site payload generation: the benchmark tree as one JSON document per route.

The website is static and rendered client-side by ``site.js``; this module
produces what it renders. ``generate_site_payloads`` discovers every
benchmark instance (both layouts, via ``mamut_routing_lib.artifacts``),
resolves instances in parallel, and writes one payload per route under
``<site-output>/site-payloads/``: the home preview bundle, the benchmarks
catalog (problem type -> family -> metric variant -> place -> size -> subset
-> instance), family "context" pages built from the family sections of
``site_assets/texts/mamut-routing_benchmark_families.md``, the objectives
page, the project text pages (``site_assets/texts/project_pages``, shared
with the documentation site), and the publication history, whose ledger and
per-snapshot inventories live in the persistent state dir
(``publish_roots``). Payload models are pydantic and versioned by
``SITE_PAYLOAD_SCHEMA_VERSION``.
"""

from __future__ import annotations

from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import replace
from datetime import datetime, timezone
from enum import Enum
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import re
from typing import Any, Literal
import warnings

from pydantic import BaseModel, ConfigDict, Field, model_validator

from mamut_routing_lib.checker import canonical_route_order
from mamut_routing_lib.cvrplib import coordinates_define_arc_costs
from mamut_routing_lib.artifacts import (
    AnyBenchmarkInstance,
    DiscoveredBenchmarkInstance,
    LayoutInfo,
    discover_benchmark_instances,
    is_collection_instance,
    load_bks,
    parse_collection_layout,
)
from mamut_routing_lib.enums import BenchmarkName, MetricVariant, ObjectiveFunction, ProblemType
from mamut_routing_lib.geo import load_instance_geo
from mamut_routing_lib.models import ArcCostsDistancesRef
from mamut_routing_lib.json_utils import load_json_from_file, save_json_to_file
from mamut_routing_lib.sidecars import COLLECTION_MARKER_FILENAME, find_collection_root, load_collection_marker
from mamut_routing_lib.td.artifacts import ATFFormatError, get_atf_path_for_instance, load_instance_atfs
from mamut_routing_lib.td.selected_arcs import load_td_instance_for_routes, route_arcs
from mamut_routing_lib.exact_td import prepare_td

from mamut_routing_publish.atf_cache import DEFAULT_MAX_CUSTOMERS as ATF_CACHE_DEFAULT_MAX_CUSTOMERS
from mamut_routing_publish.atf_cache import ATF_CACHE_RELATIVE, atf_cache_file, atf_cache_path
from mamut_routing_publish.publish_roots import PublishRoots, hardlink_tree, migrate_legacy_state
from mamut_routing_lib.td.fold2 import compute_route_ready_time_function
from mamut_routing_lib.exact_types import STATIC_PROFILE, TD_PROFILE
from mamut_routing_lib.exact_store import read_result_fraction, routes_sha256
from mamut_routing_lib.manifests import file_sha256, manifest_path_for
from mamut_routing_lib import has_structured_metadata

from .catalog_shards import write_catalog_shards
from .progress import ProgressReporter
from .route_geometry import ROUTE_GEOMETRY_CACHE_DIR, route_geometry_ref_for_bks
from .route_timeline import (
    RouteArcCostsPayload,
    RouteTimelinePayload,
    build_route_arc_costs,
    build_route_timeline,
    clear_route_timeline_memo,
    route_arc_costs_filename,
    route_timeline_filename,
)


SITE_PAYLOAD_SCHEMA_VERSION = "2.0.0"
DEFAULT_SITE_OUTPUT_DIR = Path("dist")
DEFAULT_SITE_PAYLOAD_ROOT_DIR = Path("site-payloads")
DEFAULT_FAMILY_CONTEXT_REPORT_PATH = Path(__file__).with_name("site_assets") / "texts" / "mamut-routing_benchmark_families.md"
DEFAULT_PROJECT_PAGES_DIR = Path(__file__).with_name("site_assets") / "texts" / "project_pages"

ViewerRenderMode = Literal["straight_line", "cached_road"]
RoadCacheStatus = Literal["not_applicable", "none", "partial", "complete"]


class SitePayloadKind(str, Enum):
    HOME_PAGE = "home_page"
    SITE_SNAPSHOT = "site_snapshot"
    SITE_HISTORY = "site_history"
    HISTORY_DETAIL = "history_detail"
    PROJECT_PAGE = "project_page"
    PROJECT_TEXT_PAGE = "project_text_page"
    BENCHMARKS_INDEX = "benchmarks_index"
    PROBLEM_INDEX = "problem_index"
    FAMILY_INDEX = "family_index"
    VARIANT_INDEX = "variant_index"
    PLACE_INDEX = "place_index"
    SIZE_INDEX = "size_index"
    SUBSET_INDEX = "subset_index"
    INSTANCE_PAGE = "instance_page"
    OBJECTIVES_PAGE = "objectives_page"
    FAMILY_CONTEXT_PAGE = "family_context_page"
    HOME_PREVIEW_BUNDLE = "home_preview_bundle"


# Seeds that drive the rotating preview card on the home page.
# Tuples: (problem, family, metric_variant_or_None, place_slug_or_None, objective_function).
# Resolved server-side at publish time into HomePreviewSample entries.
#: Home showcase mix: one small Poryos2026 preview per problem type below, then
#: the smallest Mamut2026 bases. CVRP is left to Mamut2026 (a CVRP-only family)
#: so the six cards still cover all four problem types.
HOME_PREVIEW_PORYOS_PROBLEMS: tuple[str, ...] = ("VRPTW", "TDVRP", "TDVRPTW")
HOME_PREVIEW_MAMUT_COUNT = 3
#: Mamut2026 cards alternate between the two road metrics; the Euclidean
#: variant has no road geometry and would render as straight lines.
HOME_PREVIEW_MAMUT_METRICS: tuple[MetricVariant, ...] = (MetricVariant.SHORTEST, MetricVariant.FASTEST)

# Keep the generated-family samples visually and semantically varied. Static
# variants can exercise all three metrics; time-dependent variants use the
# fastest road metric by construction.
HOME_PREVIEW_METRIC_PREFERENCES: dict[str, tuple[MetricVariant, ...]] = {
    "CVRP": (MetricVariant.SHORTEST, MetricVariant.FASTEST, MetricVariant.EUCLIDEAN),
    "VRPTW": (MetricVariant.EUCLIDEAN, MetricVariant.FASTEST, MetricVariant.SHORTEST),
    "TDVRP": (MetricVariant.FASTEST,),
    "TDVRPTW": (MetricVariant.FASTEST,),
}

HOME_PREVIEW_BUNDLE_FILENAME = "home-preview-bundle.json"


class SnapshotRef(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot_id: str
    published_at: str
    source_commit: str
    source_branch: str | None = None


class SitePayloadBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload_kind: SitePayloadKind
    schema_version: str = SITE_PAYLOAD_SCHEMA_VERSION
    generated_at: str
    snapshot: SnapshotRef


class SiteCounts(BaseModel):
    model_config = ConfigDict(extra="forbid")

    problem_count: int
    family_count: int
    variant_count: int
    place_count: int
    size_bucket_count: int
    instance_count: int
    bks_count: int


class RationalValue(BaseModel):
    numerator: str
    denominator: str

    @model_validator(mode="after")
    def _check_canonical(self) -> RationalValue:
        self.as_fraction()
        return self

    def as_fraction(self) -> Fraction:
        return read_result_fraction({"numerator": self.numerator, "denominator": self.denominator})


class PublishedEvaluation(BaseModel):
    profile: str
    authoritative_cost: RationalValue
    display_overflow: bool
    benchmark_revision: str | None = None
    manifest_sha256: str | None = None

    @property
    def identity(self) -> tuple[str, str | None, str | None]:
        return self.profile, self.benchmark_revision, self.manifest_sha256


class RouteWitness(BaseModel):
    duration: RationalValue
    departure_time: RationalValue


class ObjectiveAvailability(BaseModel):
    model_config = ConfigDict(extra="forbid")

    objective_function: ObjectiveFunction
    cost: int | float | None = None
    # The exact cost rounded directly to COMPACT_COST_DECIMALS places (see compact_cost_display).
    compact_cost: str | None = None
    num_routes: int | None = None
    artifact_path: str
    evaluation: PublishedEvaluation | None = None
    family_profile: str
    optimality: dict[str, Any] | None = None


class BreadcrumbItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str
    route_path: str


class FilterOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: str
    label: str
    count: int


class FilterFacet(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    label: str
    options: list[FilterOption]


class BenchmarkLocator(BaseModel):
    model_config = ConfigDict(extra="forbid")

    problem_type: ProblemType
    benchmark_name: BenchmarkName
    metric_variant: MetricVariant | None = None
    place_slug: str | None = None
    size_bucket: str
    instance_identifier: str
    subset: str | None = None


class ProblemSummaryCard(BaseModel):
    model_config = ConfigDict(extra="forbid")

    problem_type: ProblemType
    route_path: str
    benchmark_names: list[BenchmarkName]
    family_count: int
    instance_count: int
    bks_count: int
    supported_objective_functions: list[ObjectiveFunction]


class FamilySummaryCard(BaseModel):
    model_config = ConfigDict(extra="forbid")

    benchmark_name: BenchmarkName
    route_path: str
    context_route_path: str | None = None
    #: First paragraph of the family context, the same text the family page
    #: shows under "Description". It is what tells two family cards apart.
    context_summary: str | None = None
    metric_variants: list[MetricVariant]
    instance_count: int
    bks_count: int
    #: Smallest and largest customer count among the family's instances.
    min_customers: int | None = None
    max_customers: int | None = None
    supported_objective_functions: list[ObjectiveFunction]


class SubrouteEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str
    label: str
    route_path: str
    instance_count: int
    bks_count: int


class ObjectiveExplainer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    objective_function: ObjectiveFunction
    short_label: str
    title: str
    description: str
    interpretation_notes: list[str]
    related_routes: list[SubrouteEntry] = Field(default_factory=list)


class CatalogSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instance_count: int
    bks_count: int
    place_count: int
    size_bucket_count: int
    supported_objective_functions: list[ObjectiveFunction]


class InstanceListItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    locator: BenchmarkLocator
    display_name: str
    instance_id: str
    num_customers: int
    route_path: str
    artifact_vrp_json_path: str
    artifact_distances_path: str | None = None
    artifact_distances_sha256: str | None = None
    place_slug: str | None = None
    sampling_method: str | None = None
    tw_set: str | None = None
    traffic_model: str | None = None
    traffic_intensity: str | None = None
    base_instance: str | None = None
    historical_topology_type: str | None = None
    historical_tw_type: str | None = None
    bks_count: int
    viewer_render_mode: ViewerRenderMode = "straight_line"
    road_cache_status: RoadCacheStatus = "not_applicable"
    objective_availability: list[ObjectiveAvailability]
    # The coordinates reproduce the published costs (cvrplib.coordinates_define_arc_costs):
    # only then does the site offer the coordinates-only EUC_2D / Solomon downloads.
    coordinate_exports: bool = False


class SiteArtifactLinks(BaseModel):
    model_config = ConfigDict(extra="forbid")

    vrp_json_path: str
    vrp_path: str | None = None
    meta_path: str | None = None
    manifest_path: str | None = None
    atf_json_path: str | None = None
    # Collection distances sidecar (.distances-<metric>.json.gz) of a slim
    # instance whose matrix is not embedded: the client-side CVRPLIB .vrp
    # export fetches it (and checks the pinned sha256) to write the matrix.
    distances_path: str | None = None
    distances_sha256: str | None = None
    # Collection (Poryos2026 v2) geo sidecar (.geo.json.gz, indexed road cache);
    # the viewer decodes it client-side where v1 instances fetch meta_path.
    geo_json_path: str | None = None


class TDScheduleStop(BaseModel):
    """One customer visit of a TD route schedule.

    Times are forward point evaluations of the canonical arrival-time
    functions at the checker's earliest optimal depot departure ``t*_r``;
    the authoritative route duration is the checker's ``Δ*_r``.
    """

    model_config = ConfigDict(extra="forbid")

    node: int
    arrival: float
    wait: float
    service_start: float
    departure: float


class TDRouteSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    departure_time: float
    duration: float
    return_arrival: float
    stops: list[TDScheduleStop]


class TDRouteFunctionEntry(BaseModel):
    """Historical td-fold/2 route ready-time function ``δ_r`` of one BKS route.

    ``xs``/``ys`` are the breakpoints of ``δ_r`` over the feasible depot
    departure domain; the duration PWLF is ``δ_r(t) − t`` and the checker's
    optimum is ``(departure_time, duration)``.
    """

    model_config = ConfigDict(extra="forbid")

    departure_time: float
    duration: float
    xs: list[float]
    ys: list[float]


class ExactTDRouteFunctionEntry(TDRouteFunctionEntry):
    """Coordinates rounded from exact knots, with the right limit following each attained jump.

    A jump index identifies the right-limit sample. Distinct exact departures can share a displayed abscissa.
    Durations are projected independently, after subtracting the exact departure.
    """

    durations: list[float]
    jump_indices: list[int]


class TDRouteFunctionsPayload(BaseModel):
    curve_profile: str = "td-fold/2"
    model_config = ConfigDict(extra="forbid")

    payload_kind: Literal["td_route_functions"] = "td_route_functions"
    objective_function: ObjectiveFunction
    route_path: str
    routes: list[ExactTDRouteFunctionEntry | TDRouteFunctionEntry]


class BKSPageEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    objective_function: ObjectiveFunction
    artifact_path: str
    num_routes: int
    cost: int | float | None = None
    # The exact cost rounded directly to COMPACT_COST_DECIMALS places (see compact_cost_display).
    compact_cost: str | None = None
    authors: str | None = None
    source: str | None = None
    method: str | None = None
    validated_num_routes: int | None = None
    license: str | None = None
    license_url: str | None = None
    evaluation: PublishedEvaluation | None = None
    family_profile: str | None = None
    route_evaluations: list[RouteWitness] | None = None
    td_schedules: list[TDRouteSchedule] | None = None
    route_functions_path: str | None = None
    # Per-stop schedule for the workbench animation (route_timeline.py); absent for
    # TD BKS, whose schedule is ``td_schedules`` above.
    timeline_path: str | None = None
    timeline_clock: str | None = None
    # Costs of the traversed arcs in the instance's own metric (route_timeline.py).
    # Absent for classic families, whose instance file embeds the matrix.
    arc_costs_path: str | None = None
    route_geometry_path: str | None = None
    route_geometry_sha256: str | None = None
    route_geometry_bks_sha256: str | None = None
    route_geometry_metric: str | None = None
    # Solver claim of optimality from the BKS metadata (the
    # SolverReportedOptimality model in mamut-routing-lib), passed through
    # verbatim so the site can label the claimed BKS.
    optimality: dict[str, Any] | None = None
    # ``metadata.repriced`` (previous cost, checker, contract, date) when a
    # checker-contract change re-priced the unchanged routes.
    repriced: dict[str, Any] | None = None
    # Fingerprint of the canonical route list, for the history diff only (not
    # published): same routes + different cost = re-priced, not improved.
    routes_sha256: str | None = Field(default=None, exclude=True)


class InstancePageSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str
    problem_type: ProblemType
    benchmark_name: BenchmarkName
    metric_variant: MetricVariant | None = None
    place_slug: str | None = None
    size_bucket: str
    num_customers: int
    historical_topology_type: str | None = None
    historical_tw_type: str | None = None
    num_vehicles: int | None = None
    num_vehicles_lb: int | None = None
    vehicle_capacity: int
    authors: str | None = None
    generated_at: str | None = None
    source_city: str | None = None
    has_geometry_sidecar: bool = False
    viewer_render_mode: ViewerRenderMode = "straight_line"
    road_cache_status: RoadCacheStatus = "not_applicable"
    road_cache_metrics: list[str] = Field(default_factory=list)
    road_cache_entry_count: int = 0
    road_cache_expected_entry_count: int | None = None
    supported_objective_functions: list[ObjectiveFunction]
    subset: str | None = None
    license: str | None = None
    license_url: str | None = None
    instance_provider: str | None = None
    coordinate_exports: bool = False


class BksValue(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evaluation: PublishedEvaluation | None = None

    cost: int | float | None = None
    num_routes: int | None = None
    authors: str | None = None
    method: str | None = None


class FamilyChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    problem_type: ProblemType
    benchmark_name: BenchmarkName
    kind: Literal["added", "removed"]


class InstanceChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instance_id: str
    problem_type: ProblemType
    benchmark_name: BenchmarkName
    metric_variant: MetricVariant | None = None
    place_slug: str | None = None
    num_customers: int
    instance_name: str
    kind: Literal["added", "removed"]


class BksChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instance_id: str
    problem_type: ProblemType
    benchmark_name: BenchmarkName
    metric_variant: MetricVariant | None = None
    place_slug: str | None = None
    num_customers: int
    instance_name: str
    objective_function: ObjectiveFunction
    #: ``repriced``: same routes, cost changed by a checker-contract change.
    kind: Literal["added", "removed", "improved", "regressed", "repriced", "reevaluated"]
    prev: BksValue | None = None
    new: BksValue | None = None
    cost_delta: int | float | None = None
    cost_pct: float | None = None
    routes_delta: int | None = None
    routes_pct: float | None = None


class ChangeCounts(BaseModel):
    model_config = ConfigDict(extra="forbid")

    families_added: int = 0
    families_removed: int = 0
    instances_added: int = 0
    instances_removed: int = 0
    bks_added: int = 0
    bks_removed: int = 0
    bks_improved: int = 0
    bks_regressed: int = 0
    bks_repriced: int = 0
    bks_reevaluated: int = 0


class SnapshotChangeLog(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_initial: bool
    counts: ChangeCounts
    family_changes: list[FamilyChange] = Field(default_factory=list)
    instance_changes: list[InstanceChange] = Field(default_factory=list)
    bks_changes: list[BksChange] = Field(default_factory=list)


class SiteSnapshotManifest(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.SITE_SNAPSHOT] = SitePayloadKind.SITE_SNAPSHOT

    summary: str
    counts: SiteCounts
    benchmark_index_path: str
    history_path: str
    history_detail_path: str


class SiteHistoryEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot: SnapshotRef
    summary: str
    detail_route_path: str
    affected_problem_types: list[ProblemType] = Field(default_factory=list)
    affected_benchmark_names: list[BenchmarkName] = Field(default_factory=list)
    affected_objective_functions: list[ObjectiveFunction] = Field(default_factory=list)
    change_counts: ChangeCounts = Field(default_factory=ChangeCounts)


class SiteHistoryLedger(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.SITE_HISTORY] = SitePayloadKind.SITE_HISTORY

    route_path: str = "/history/"
    current_snapshot_id: str
    entries: list[SiteHistoryEntry]


class HomePagePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.HOME_PAGE] = SitePayloadKind.HOME_PAGE

    route_path: str = "/"
    title: str
    subtitle: str
    hero_summary: str
    latest_publication_summary: str
    counts: SiteCounts
    problems: list[ProblemSummaryCard]
    benchmarks_route_path: str = "/benchmarks/"
    project_route_path: str = "/project/"
    objectives_route_path: str = "/objectives/"
    history_route_path: str = "/history/"
    workbench_route_path: str = "/workbench/"
    home_preview_bundle_href: str | None = None


class HomePreviewSample(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # `instance_payload` mirrors what the workbench would fetch when navigating to
    # the instance route, included verbatim to skip the seven-step catalog walk.
    instance_payload: "InstancePagePayload"
    # `instance_data` is the parsed vrp.json contents (~60 KB) inlined.
    instance_data: dict
    # `selected_entry` mirrors the BKS row the JS picks for this seed.
    selected_entry: BKSPageEntry
    # `selected_bks_data` is the parsed bks.json contents (~4 KB) inlined.
    selected_bks_data: dict
    # geometry_meta is NOT inlined: meta.json sidecars are 3-11 MB per instance.
    # The JS lazy-loads them from `instance_payload.artifact_links.meta_path`
    # when a frame becomes active, falling back to straight-line rendering
    # until the road geometry resolves.


class HomePreviewBundlePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.HOME_PREVIEW_BUNDLE] = SitePayloadKind.HOME_PREVIEW_BUNDLE

    samples: list[HomePreviewSample]


class ProjectFact(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str
    value: str
    href: str | None = None


class ProjectNarrativeBlock(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    body: str
    tags: list[str] = Field(default_factory=list)


class ProjectSubpageCard(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    description: str
    route_path: str


class ProjectPagePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.PROJECT_PAGE] = SitePayloadKind.PROJECT_PAGE

    route_path: str = "/project/"
    title: str
    subtitle: str
    breadcrumbs: list[BreadcrumbItem]
    anr_project_code: str
    anr_project_url: str
    anr_project_title: str
    anr_context: str
    facts: list[ProjectFact]
    research_threads: list[ProjectNarrativeBlock]
    collaboration_note: str
    related_pages: list[ProjectSubpageCard] = Field(default_factory=list)


class ProjectTextPagePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.PROJECT_TEXT_PAGE] = SitePayloadKind.PROJECT_TEXT_PAGE

    route_path: str
    title: str
    subtitle: str
    breadcrumbs: list[BreadcrumbItem]
    markdown: str
    project_route_path: str = "/project/"


class HistoryDetailPayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.HISTORY_DETAIL] = SitePayloadKind.HISTORY_DETAIL

    route_path: str
    title: str
    breadcrumbs: list[BreadcrumbItem]
    summary: str
    counts: SiteCounts
    benchmark_index_path: str
    history_path: str
    affected_problem_types: list[ProblemType] = Field(default_factory=list)
    affected_benchmark_names: list[BenchmarkName] = Field(default_factory=list)
    affected_objective_functions: list[ObjectiveFunction] = Field(default_factory=list)
    change_log: SnapshotChangeLog


class BenchmarksIndexPayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.BENCHMARKS_INDEX] = SitePayloadKind.BENCHMARKS_INDEX

    route_path: str
    breadcrumbs: list[BreadcrumbItem] = Field(default_factory=list)
    problems: list[ProblemSummaryCard]
    items: list[InstanceListItem] = Field(default_factory=list)


class ProblemIndexPayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.PROBLEM_INDEX] = SitePayloadKind.PROBLEM_INDEX

    route_path: str
    title: str
    breadcrumbs: list[BreadcrumbItem]
    problem_type: ProblemType
    summary: CatalogSummary
    families: list[FamilySummaryCard]


class CatalogIndexPayload(SitePayloadBase):
    payload_kind: SitePayloadKind

    route_path: str
    title: str
    description: str | None = None
    context_route_path: str | None = None
    context_summary: str | None = None
    breadcrumbs: list[BreadcrumbItem]
    problem_type: ProblemType
    benchmark_name: BenchmarkName
    metric_variant: MetricVariant | None = None
    place_slug: str | None = None
    size_bucket: str | None = None
    subset: str | None = None
    summary: CatalogSummary
    filter_facets: list[FilterFacet] = Field(default_factory=list)
    variant_routes: list[SubrouteEntry] = Field(default_factory=list)
    place_routes: list[SubrouteEntry] = Field(default_factory=list)
    size_routes: list[SubrouteEntry] = Field(default_factory=list)
    subset_routes: list[SubrouteEntry] = Field(default_factory=list)
    items: list[InstanceListItem] = Field(default_factory=list)


class InstancePagePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.INSTANCE_PAGE] = SitePayloadKind.INSTANCE_PAGE

    route_path: str
    title: str
    breadcrumbs: list[BreadcrumbItem]
    locator: BenchmarkLocator
    summary: InstancePageSummary
    artifact_links: SiteArtifactLinks
    sibling_variant_routes: dict[str, str] = Field(default_factory=dict)
    derived_problem_routes: dict[str, str] = Field(default_factory=dict)
    source_problem_routes: dict[str, str] = Field(default_factory=dict)
    bks_entries: list[BKSPageEntry] = Field(default_factory=list)
    workbench_route_path: str = "/workbench/"


class ObjectivesPagePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.OBJECTIVES_PAGE] = SitePayloadKind.OBJECTIVES_PAGE

    route_path: str
    title: str
    breadcrumbs: list[BreadcrumbItem]
    explainers: list[ObjectiveExplainer]


class FamilyContextPagePayload(SitePayloadBase):
    payload_kind: Literal[SitePayloadKind.FAMILY_CONTEXT_PAGE] = SitePayloadKind.FAMILY_CONTEXT_PAGE

    route_path: str
    title: str
    breadcrumbs: list[BreadcrumbItem]
    problem_type: ProblemType
    benchmark_name: BenchmarkName
    markdown: str
    family_route_path: str
    license_spdx_id: str | None = None
    license_markdown: str | None = None


class SitePayloadGenerationSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot_id: str
    source_commit: str
    published_at: str
    payload_files_written: int
    benchmark_pages_written: int
    instance_pages_written: int
    history_entries: int
    payload_paths: list[str] | None = None


class _ResolvedInstanceSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    num_customers: int
    num_vehicles: int | None = None
    vehicle_capacity: int | float | None = None
    authors: str | None = None
    generated_at: str | None = None
    source_city: str | None = None
    num_vehicles_lb: int | None = None
    subset: str | None = None
    license: str | None = None
    license_url: str | None = None
    instance_provider: str | None = None


class _ResolvedSiteInstance(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True)

    locator: BenchmarkLocator
    display_name: str
    instance_id: str
    route_path: str
    instance_summary: _ResolvedInstanceSummary
    artifact_links: SiteArtifactLinks
    historical_topology_type: str | None = None
    historical_tw_type: str | None = None
    sampling_method: str | None = None
    tw_set: str | None = None
    traffic_model: str | None = None
    traffic_intensity: str | None = None
    base_instance: str | None = None
    has_geometry_sidecar: bool = False
    viewer_render_mode: ViewerRenderMode = "straight_line"
    road_cache_status: RoadCacheStatus = "not_applicable"
    road_cache_metrics: list[str] = Field(default_factory=list)
    road_cache_entry_count: int = 0
    road_cache_expected_entry_count: int | None = None
    sibling_variant_routes: dict[str, str] = Field(default_factory=dict)
    derived_problem_routes: dict[str, str] = Field(default_factory=dict)
    source_problem_routes: dict[str, str] = Field(default_factory=dict)
    bks_entries: list[BKSPageEntry] = Field(default_factory=list)
    td_route_functions: list[TDRouteFunctionsPayload] = Field(default_factory=list)
    route_timelines: list[RouteTimelinePayload] = Field(default_factory=list)
    route_arc_costs: list[RouteArcCostsPayload] = Field(default_factory=list)
    coordinate_exports: bool = False


def _coordinate_exports(instance, problem_type: ProblemType) -> bool:
    """Whether the coordinates-only .vrp exports reproduce this instance (never for TD)."""
    if problem_type not in (ProblemType.CVRP, ProblemType.VRPTW):
        return False
    try:
        return coordinates_define_arc_costs(instance)
    except (TypeError, ValueError):
        return False


def _now_utc_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _normalize_benchmark_name(value: BenchmarkName | str) -> BenchmarkName:
    return value if isinstance(value, BenchmarkName) else BenchmarkName(value)


def _discovered_site_identity(item: DiscoveredBenchmarkInstance) -> tuple[object, ...]:
    """Canonical identity used to collapse retired/current checkout aliases."""
    return (
        item.problem_type,
        _normalize_benchmark_name(item.benchmark_name),
        item.metric_variant,
        item.place_slug,
        item.num_customers,
        item.instance_name,
        item.subset,
    )


def _discovered_instance_preference(
    item: DiscoveredBenchmarkInstance,
    benchmarks_root: Path,
) -> tuple[int, str]:
    """Prefer a collection directory whose name matches its canonical family."""
    try:
        relative_parts = item.instance_path.resolve().relative_to(benchmarks_root.resolve()).parts
    except ValueError:
        relative_parts = ()
    canonical_family = _normalize_benchmark_name(item.benchmark_name).value.casefold()
    canonical_checkout = bool(relative_parts) and relative_parts[0].casefold() == canonical_family
    return (0 if canonical_checkout else 1, item.instance_path.as_posix())


def _deduplicate_discovered_instances(
    items: list[DiscoveredBenchmarkInstance],
    benchmarks_root: Path,
) -> list[DiscoveredBenchmarkInstance]:
    """Return one deterministic source for every logical catalog instance.

    A family rename can leave the retired collection checkout next to its
    replacement (for example ``Mamut2026`` and ``Poryos2026``). Both markers
    intentionally resolve to the current family name, so recursive discovery
    sees the same logical instances twice unless the publisher collapses them.
    """
    selected: dict[tuple[object, ...], DiscoveredBenchmarkInstance] = {}
    for item in items:
        identity = _discovered_site_identity(item)
        current = selected.get(identity)
        if current is None or _discovered_instance_preference(
            item, benchmarks_root
        ) < _discovered_instance_preference(current, benchmarks_root):
            selected[identity] = item
    return sorted(selected.values(), key=lambda item: item.instance_path.as_posix())


def _route_segment(value: str) -> str:
    return value.lower()


def _problem_route_path(problem_type: ProblemType) -> str:
    return f"/benchmarks/{_route_segment(problem_type.value)}/"


def _family_route_path(problem_type: ProblemType, benchmark_name: BenchmarkName) -> str:
    return f"{_problem_route_path(problem_type)}{_route_segment(benchmark_name.value)}/"


def _family_context_route_path(problem_type: ProblemType, benchmark_name: BenchmarkName) -> str:
    return f"{_family_route_path(problem_type, benchmark_name)}context/"


def _subset_route_path(
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    subset: str,
) -> str:
    return f"{_family_route_path(problem_type, benchmark_name)}{_route_segment(subset)}/"


def _variant_route_path(
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    metric_variant: MetricVariant,
) -> str:
    return f"{_family_route_path(problem_type, benchmark_name)}{metric_variant.value}/"


def _place_route_path(
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    metric_variant: MetricVariant,
    place_slug: str,
) -> str:
    return f"{_variant_route_path(problem_type, benchmark_name, metric_variant)}{place_slug}/"


def _size_route_path(
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    size_bucket: str,
    metric_variant: MetricVariant | None = None,
    place_slug: str | None = None,
    subset: str | None = None,
) -> str:
    if metric_variant is not None and place_slug is not None:
        return f"{_place_route_path(problem_type, benchmark_name, metric_variant, place_slug)}{size_bucket}/"
    if subset is not None:
        return f"{_subset_route_path(problem_type, benchmark_name, subset)}{size_bucket}/"
    return f"{_family_route_path(problem_type, benchmark_name)}{size_bucket}/"


def _instance_route_path(
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    instance_identifier: str,
    size_bucket: str,
    metric_variant: MetricVariant | None = None,
    place_slug: str | None = None,
    subset: str | None = None,
) -> str:
    return f"{_size_route_path(problem_type, benchmark_name, size_bucket, metric_variant=metric_variant, place_slug=place_slug, subset=subset)}{instance_identifier}/"


def _route_payload_path(
    site_output_dir: Path,
    route_path: str,
    payload_root_dir: str | Path = DEFAULT_SITE_PAYLOAD_ROOT_DIR,
) -> Path:
    payload_root = Path(payload_root_dir)
    if payload_root.is_absolute():
        raise ValueError(f"Site payload root must be repository-relative, got: {payload_root}")
    if route_path == "/":
        return site_output_dir / payload_root / "index.json"
    return site_output_dir / payload_root / route_path.strip("/") / "index.json"


def _history_detail_route_path(snapshot_id: str) -> str:
    return f"/history/{snapshot_id}/"


def _history_detail_payload_path(
    site_output_dir: Path,
    snapshot_id: str,
    payload_root_dir: str | Path = DEFAULT_SITE_PAYLOAD_ROOT_DIR,
) -> Path:
    return _route_payload_path(site_output_dir, _history_detail_route_path(snapshot_id), payload_root_dir)


def _infer_snapshot_id(published_at: str, source_commit: str) -> str:
    date_part = published_at.split("T", maxsplit=1)[0]
    short_commit = source_commit[:7] if source_commit else "unknown"
    return f"{date_part}-{short_commit}"


def _objective_sort_key(value: ObjectiveFunction) -> tuple[int, str]:
    order = {
        ObjectiveFunction.HIERARCHICAL_VEHICLE_COST: 0,
        ObjectiveFunction.MONO_COST: 1,
        ObjectiveFunction.DURATION: 2,
    }
    return (order.get(value, 99), value.value)


def _metric_variant_sort_key(value: MetricVariant) -> tuple[int, str]:
    order = {
        MetricVariant.FASTEST: 0,
        MetricVariant.SHORTEST: 1,
        MetricVariant.EUCLIDEAN: 2,
    }
    return (order.get(value, 99), value.value)


def _metric_name_sort_key(value: str) -> tuple[int, str]:
    order = {
        MetricVariant.FASTEST.value: 0,
        MetricVariant.SHORTEST.value: 1,
        MetricVariant.EUCLIDEAN.value: 2,
    }
    return (order.get(value, 99), value)


#: "argument not supplied" marker, for parameters whose ``None`` is meaningful.
_UNSET = object()

#: sha256 of the instance and geo files the route-geometry validator re-checks,
#: per build process. Same "inputs are stable for the duration of a build"
#: assumption ``_discover_pending`` already makes with its own scan-wide cache.
_VALIDATION_FILE_SHA256: dict[Path, str] = {}


def _expected_bks_route_edges(meta_payload: dict | None, bks_paths: list[Path] | None) -> set[tuple[int, int]] | None:
    if not isinstance(meta_payload, dict) or not bks_paths:
        return None

    nodes = meta_payload.get("nodes")
    if not isinstance(nodes, list):
        return None
    node_ids = [
        int(node["instance_node_id"])
        for node in nodes
        if isinstance(node, dict) and "instance_node_id" in node
    ]
    if not node_ids:
        return None

    node_offset = 0 if min(node_ids) == 0 else 1
    depot_node_id = int(meta_payload.get("depot_instance_node_id", 0 if node_offset == 0 else 1))
    route_edges: set[tuple[int, int]] = set()
    for bks_path in bks_paths:
        bks_payload = load_json_from_file(bks_path)
        routes = bks_payload.get("routes") if isinstance(bks_payload, dict) else None
        if not isinstance(routes, list):
            continue
        for route in routes:
            if not isinstance(route, list):
                continue
            full_route = [depot_node_id, *[int(stop) + node_offset for stop in route], depot_node_id]
            route_edges.update(zip(full_route, full_route[1:]))

    return route_edges or None


def _expected_bks_route_edge_count(meta_payload: dict | None, bks_paths: list[Path] | None) -> int | None:
    route_edges = _expected_bks_route_edges(meta_payload, bks_paths)
    return len(route_edges) if route_edges is not None else None


def _metric_cache_covers_bks_edges(metric_cache: object, route_edges: set[tuple[int, int]] | None) -> bool | None:
    if route_edges is None:
        return None
    if not isinstance(metric_cache, dict):
        return False
    for from_node, to_node in route_edges:
        direct_key = f"node:{from_node}_{to_node}"
        reverse_key = f"node:{to_node}_{from_node}"
        if direct_key not in metric_cache and reverse_key not in metric_cache:
            return False
    return True


def _expected_road_cache_entry_count(
    instance: AnyBenchmarkInstance,
    meta_payload: dict | None,
    bks_paths: list[Path] | None = None,
    *,
    route_edges: set[tuple[int, int]] | None | object = _UNSET,
) -> int | None:
    # ``route_edges`` lets a caller that already built the edge set hand it over
    # instead of paying for a second pass over every BKS file of the instance.
    # The sentinel keeps "supplied, and it was None" distinct from "not supplied".
    if route_edges is _UNSET:
        route_edge_count = _expected_bks_route_edge_count(meta_payload, bks_paths)
    else:
        route_edge_count = len(route_edges) if route_edges is not None else None
    if route_edge_count is not None:
        return route_edge_count

    node_count: int | None = None
    if isinstance(meta_payload, dict):
        nodes = meta_payload.get("nodes")
        if isinstance(nodes, list):
            node_count = len(nodes)
    if node_count is None:
        coordinates = getattr(instance, "coordinates", None)
        if isinstance(coordinates, list):
            node_count = len(coordinates)
    if node_count is None or node_count < 2:
        return None
    return node_count * (node_count - 1)


def _build_geometry_summary(
    output_repo_dir: Path,
    instance: AnyBenchmarkInstance,
    metric_variant: MetricVariant | None,
    artifact_links: SiteArtifactLinks,
    bks_paths: list[Path] | None = None,
    meta_payload_override: dict | None = None,
) -> dict[str, object]:
    default_summary = {
        "has_geometry_sidecar": False,
        "viewer_render_mode": "straight_line",
        "road_cache_status": "not_applicable",
        "road_cache_metrics": [],
        "road_cache_entry_count": 0,
        "road_cache_expected_entry_count": None,
    }

    if meta_payload_override is not None:
        # Collection instances: the geo sidecar was already loaded and viewed
        # through the meta-payload shape; skip the meta_path plumbing.
        meta_payload = meta_payload_override
    else:
        if artifact_links.meta_path is None:
            if metric_variant in {MetricVariant.FASTEST, MetricVariant.SHORTEST}:
                default_summary["road_cache_status"] = "none"
                default_summary["road_cache_expected_entry_count"] = _expected_road_cache_entry_count(instance, None, bks_paths)
            return default_summary

        meta_path = output_repo_dir / artifact_links.meta_path
        if not meta_path.is_file():
            summary = dict(default_summary)
            if metric_variant in {MetricVariant.FASTEST, MetricVariant.SHORTEST}:
                summary["road_cache_status"] = "none"
                summary["road_cache_expected_entry_count"] = _expected_road_cache_entry_count(instance, None, bks_paths)
            return summary

        meta_payload = load_json_from_file(meta_path)
        if not isinstance(meta_payload, dict):
            return dict(default_summary)

    road_cache = meta_payload.get("road_cache")
    metrics = sorted(
        [str(metric_name) for metric_name in road_cache.keys()] if isinstance(road_cache, dict) else [],
        key=_metric_name_sort_key,
    )
    summary = {
        "has_geometry_sidecar": True,
        "viewer_render_mode": "straight_line",
        "road_cache_status": "not_applicable",
        "road_cache_metrics": metrics,
        "road_cache_entry_count": 0,
        "road_cache_expected_entry_count": None,
    }

    if metric_variant not in {MetricVariant.FASTEST, MetricVariant.SHORTEST}:
        return summary

    metric_name = metric_variant.value if metric_variant is not None else ""
    metric_cache = road_cache.get(metric_name) if isinstance(road_cache, dict) else None
    entry_count = len(metric_cache) if isinstance(metric_cache, dict) else 0
    expected_route_edges = _expected_bks_route_edges(meta_payload, bks_paths)
    expected_entry_count = _expected_road_cache_entry_count(
        instance, meta_payload, bks_paths, route_edges=expected_route_edges
    )
    covers_expected_edges = _metric_cache_covers_bks_edges(metric_cache, expected_route_edges)

    if covers_expected_edges is True or (
        covers_expected_edges is None and expected_entry_count is not None and entry_count >= expected_entry_count > 0
    ):
        status: RoadCacheStatus = "complete"
    elif entry_count > 0:
        status = "partial"
    else:
        status = "none"

    summary["viewer_render_mode"] = "cached_road" if status == "complete" else "straight_line"
    summary["road_cache_status"] = status
    summary["road_cache_entry_count"] = entry_count
    summary["road_cache_expected_entry_count"] = expected_entry_count
    return summary


def derive_historical_taxonomy(instance_identifier: str) -> tuple[str | None, str | None]:
    if instance_identifier.startswith("RC") and len(instance_identifier) >= 3 and instance_identifier[2] in {"1", "2"}:
        return ("RC", instance_identifier[2])
    if instance_identifier.startswith(("R", "C")) and len(instance_identifier) >= 2 and instance_identifier[1] in {"1", "2"}:
        return (instance_identifier[0], instance_identifier[1])
    return (None, None)


def _discover_bks_paths(instance_path: Path) -> list[Path]:
    base_name = instance_path.name.removesuffix(".vrp.json")
    return sorted(instance_path.parent.glob(f"{base_name}.bks.*.json"))


def _site_metric_variant(
    metric_variant: MetricVariant | None,
    place_slug: str | None,
    base_instance_name: str | None,
) -> MetricVariant | None:
    """The metric facet the site files an instance under.

    TD instances of a layout-1 collection (Poryos2026 shape) have no metric
    slot on disk (the time dependence is the metric). The site presents them
    under the fastest facet, which is the metric their pinned road paths
    follow, so catalogs and URLs keep the v1 drill-down. Classic families
    (layout 2) have neither a metric nor a place and keep ``None``.
    """
    if metric_variant is None and place_slug is not None and base_instance_name is not None:
        return MetricVariant.FASTEST
    return metric_variant


def _artifact_path_to_route_path(output_repo_dir: Path, artifact_path_str: str) -> str | None:
    """Site route of the instance file a metadata path names; ``None`` when it names no ``.vrp.json``.

    The path is repo-relative (``benchmarks/<Family>/...``) or relative to the
    benchmarks root (``<Family>/...``). It is parsed with the library's
    collection layout under the ``layout_version`` of the family's marker.
    Without a marker on disk (a family that is not checked out) the version
    follows from the depth of the path, as layout 1 and layout 2 paths never
    have the same number of parts. A path in the problem-type-first layout
    (``<ProblemType>/<Family>/...``, read up to mamut-routing-lib 0.12) or any
    other unsupported shape raises ``ValueError``.
    """
    if not artifact_path_str.endswith(".vrp.json"):
        return None

    relative_path = Path(artifact_path_str)
    if relative_path.parts[:1] == ("benchmarks",):
        relative_path = Path(*relative_path.parts[1:])

    parts = relative_path.parts
    if len(parts) < 2 or parts[0] in {item.value for item in ProblemType}:
        raise ValueError(
            f"Unsupported artifact path for route derivation: {artifact_path_str} "
            "(expected benchmarks/<Family>/<ProblemType>/...)"
        )
    family_root = output_repo_dir / "benchmarks" / parts[0]
    marker_path = family_root / COLLECTION_MARKER_FILENAME
    if marker_path.is_file():
        marker = load_collection_marker(marker_path)
        family, layout_version = marker.family, marker.layout_version
    else:
        family, layout_version = parts[0], (1 if len(parts) == 7 else 2)
    inner_path = Path(*parts[1:])
    layout: LayoutInfo = parse_collection_layout(inner_path, family_root / inner_path, family, layout_version)
    # The same route rule as ``_resolve_instance`` applies to a discovered instance.
    return _instance_route_path(
        layout.problem_type,
        _normalize_benchmark_name(layout.benchmark_name),
        layout.instance_name,
        f"n={layout.num_customers}",
        metric_variant=_site_metric_variant(layout.metric_variant, layout.place_slug, layout.base_instance_name),
        place_slug=layout.place_slug,
        subset=layout.subset,
    )


def _resolve_atf_sidecar(
    output_repo_dir: Path,
    instance_path: Path,
    instance: AnyBenchmarkInstance,
    atf_cache_dir: Path | None = None,
) -> tuple[Path, bool] | None:
    """Candidate ATF sidecar path of a TD instance, or None for non-TD instances.

    Returns ``(path, is_committed)``. Committed-sidecar families (atf-ndcpwlf)
    resolve through the td block's ``atf_path``, relative to the instance file;
    materialized-model families (igp-profile, road-graph) resolve into the
    build-time ATF cache (``atf_cache_dir`` when given, so staging builds
    check the cache they actually materialized; ``<repo>/dist/atf-cache``
    otherwise). The path is not checked for existence: each caller applies
    its own missing-file policy.
    """
    td_block = getattr(instance, "td", None)
    if td_block is None:
        return None
    atf_name = td_block.get("atf_path") if isinstance(td_block, dict) else getattr(td_block, "atf_path", None)
    if atf_name:
        return get_atf_path_for_instance(instance_path, str(atf_name)), True
    if atf_cache_dir is not None:
        return atf_cache_file(atf_cache_dir, str(instance.benchmark_name.value), instance.instance_name), False
    return atf_cache_path(output_repo_dir, str(instance.benchmark_name.value), instance.instance_name), False


#: The one ATF sidecar the current resolution group is working through, keyed
#: by its ``atf_sha256`` pin. A TDVRPTW instance and its TDVRP twin have
#: byte-identical arrival-time functions -- the same pin, and for materialized
#: families literally the same cache file -- so without this each pair parses
#: tens of MB of gzip twice. One entry only, and it is dropped *before* the next
#: load, so peak memory stays at a single ``InstanceATFs`` as it is today.
#: Sharing is safe because the functions are read-only here: ``NDCPWLF`` is
#: immutable by contract and ``compose`` returns new objects.
_TD_ATFS_MEMO: dict[str, object] = {}


def _instance_atf_sha256(instance: AnyBenchmarkInstance) -> str | None:
    td_block = getattr(instance, "td", None)
    if td_block is None:
        return None
    value = (
        td_block.get("atf_sha256")
        if isinstance(td_block, dict)
        else getattr(td_block, "atf_sha256", None)
    )
    return str(value) if value else None


def _load_td_atfs(sidecar_path: Path, atf_sha256: str | None):
    """``load_instance_atfs`` checked against the instance's pin, memoized per pin.

    Returns ``None`` (with a warning) when the sidecar does not hold the
    pinned functions or cannot be read: the page then renders without the
    schedule table, as for an above-cap instance, instead of showing
    durations computed from other functions or failing the whole build.
    """
    if atf_sha256 is not None:
        memoized = _TD_ATFS_MEMO.get(atf_sha256)
        if memoized is not None:
            return memoized
        # Release the previous sidecar before allocating the next one.
        _TD_ATFS_MEMO.clear()
    try:
        atfs = load_instance_atfs(sidecar_path, expected_sha256=atf_sha256)
    except (ATFFormatError, OSError, ValueError) as error:
        warnings.warn(
            f"Ignoring ATF sidecar {sidecar_path}: {error}. The page is built without the BKS schedule table; "
            "rebuild the ATF cache (`mamut-routing-publish site materialize-atf`) or fix the sidecar.",
            stacklevel=2,
        )
        return None
    if atf_sha256 is not None:
        _TD_ATFS_MEMO[atf_sha256] = atfs
    return atfs


def _reset_resolution_memos() -> None:
    """Drop what a pooled worker holds from the group it just finished.

    Mirrors the ``roadgraph_build.clear_caches()`` discipline in the geometry
    materializer: workers outlive tasks, so the per-group caches have to be
    released explicitly or a worker accumulates one sidecar per group it sees.
    """
    _TD_ATFS_MEMO.clear()
    _GEO_META_VIEWS.clear()
    _VALIDATION_FILE_SHA256.clear()
    clear_route_timeline_memo()


def _build_artifact_links(
    output_repo_dir: Path,
    instance_path: Path,
    instance: AnyBenchmarkInstance,
    atf_cache_dir: Path | None = None,
) -> SiteArtifactLinks:
    if has_structured_metadata(instance):
        artifact_paths = instance.metadata.artifact_paths
        return SiteArtifactLinks(
            vrp_json_path=artifact_paths.vrp_json,
            # The committed .vrp is optional (CVRP, n <= 200): only link it when it exists.
            vrp_path=artifact_paths.vrp if (output_repo_dir / artifact_paths.vrp).is_file() else None,
            meta_path=artifact_paths.meta,
            manifest_path=artifact_paths.manifest,
        )

    raw_vrp_path = instance_path.with_suffix("")
    relative_raw_path = (
        raw_vrp_path.relative_to(output_repo_dir).as_posix() if raw_vrp_path.exists() else None
    )
    # TD instances reference their canonical ATF sidecar through the ``td`` block
    # (committed next to the instance file, or under the build-time
    # dist/atf-cache for materialized-model families); the link only exists
    # when the file does.
    atf_json_path: str | None = None
    atf_sidecar = _resolve_atf_sidecar(output_repo_dir, instance_path, instance, atf_cache_dir=atf_cache_dir)
    if atf_sidecar is not None and atf_sidecar[0].is_file():
        sidecar_path, is_committed = atf_sidecar
        if is_committed:
            atf_json_path = sidecar_path.relative_to(output_repo_dir).as_posix()
        else:
            # The served link is always repo-relative dist/atf-cache/..., even
            # when the existence check ran against a staging cache dir.
            atf_json_path = (
                ATF_CACHE_RELATIVE / str(instance.benchmark_name.value) / f"{instance.instance_name}.atf.json.gz"
            ).as_posix()
    # Collection instances (Poryos2026 v2) reference their shared geo sidecar
    # through metadata.sidecars; the link is repo-relative like every other.
    geo_json_path: str | None = None
    sidecars_ref = _collection_sidecars_ref(instance)
    if sidecars_ref is not None:
        geo_ref = sidecars_ref.get("geo")
        geo_relpath = geo_ref.get("path") if isinstance(geo_ref, dict) else None
        if geo_relpath:
            collection_root = find_collection_root(instance_path)
            if collection_root is not None:
                candidate = collection_root / str(geo_relpath)
                if candidate.is_file():
                    geo_json_path = candidate.relative_to(output_repo_dir).as_posix()
    distances_path, distances_sha256 = _distances_sidecar_link(output_repo_dir, instance_path, instance)
    return SiteArtifactLinks(
        vrp_json_path=instance_path.relative_to(output_repo_dir).as_posix(),
        vrp_path=relative_raw_path,
        atf_json_path=atf_json_path,
        geo_json_path=geo_json_path,
        distances_path=distances_path,
        distances_sha256=distances_sha256,
    )


def _distances_sidecar_link(
    output_repo_dir: Path, instance_path: Path, instance: AnyBenchmarkInstance
) -> tuple[str | None, str | None]:
    """Repo-relative path (and pinned sha256) of the distances sidecar a slim
    collection instance references; ``(None, None)`` for embedded matrices,
    euclidean sources, TD instances, or a missing file."""
    source = getattr(instance, "arc_costs_source", None)
    if not isinstance(source, ArcCostsDistancesRef):
        return None, None
    collection_root = find_collection_root(instance_path)
    if collection_root is None:
        return None, None
    candidate = collection_root / source.distances.path
    if not candidate.is_file():
        return None, None
    return candidate.relative_to(output_repo_dir).as_posix(), source.distances.sha256


def _build_related_routes(output_repo_dir: Path, path_map: dict[str, str]) -> dict[str, str]:
    routes: dict[str, str] = {}
    for key, value in path_map.items():
        route_path = _artifact_path_to_route_path(output_repo_dir, value)
        if route_path is not None:
            routes[key] = route_path
    return routes


# ---------------------------------------------------------------------------
# Family-first collections (Poryos2026 v2): slim instances with plain-dict
# metadata, shared sha-pinned sidecars, identity-based cross-links.
# ---------------------------------------------------------------------------

#: Collection data is OSM-derived and published under ODbL 1.0 at the
#: collection root; slim instances carry no per-file license fields.
_COLLECTION_LICENSE = "ODbL-1.0"
_COLLECTION_LICENSE_URL = "https://opendatacommons.org/licenses/odbl/1-0/"

_COLLECTION_TD_SUBINSTANCES = tuple(
    f"{model}-{intensity}" for model in ("bpr", "wave") for intensity in ("light", "moderate", "heavy")
)
_COLLECTION_TW_SETS = ("td-shared", "tight", "spread")


def _collection_sidecars_ref(instance: AnyBenchmarkInstance) -> dict | None:
    metadata = getattr(instance, "metadata", None)
    if isinstance(metadata, dict) and isinstance(metadata.get("sidecars"), dict):
        return metadata["sidecars"]
    return None


#: Geo meta views of the sidecars the current resolution group shares. One geo
#: sidecar backs every variant of its base (3 in Mamut2026, 18 in Poryos2026),
#: and the view is a pure function of the file. Two entries: the group's own
#: sidecar, plus one of slack. Cleared between groups by
#: ``_reset_resolution_memos``.
_GEO_META_VIEWS: dict[str, dict | None] = {}
_GEO_META_VIEW_LIMIT = 2


def _collection_geo_meta_view(collection_root: Path, geo_ref: dict) -> dict | None:
    """Load a collection geo sidecar and view it through the v1 meta-payload
    shape used by the geometry summary (node ids + per-metric key presence;
    polylines are decoded client-side from the sidecar itself)."""
    geo_relpath = geo_ref.get("path") if isinstance(geo_ref, dict) else None
    if not geo_relpath:
        return None
    geo_path = collection_root / str(geo_relpath)
    memo_key = str(geo_path)
    if memo_key in _GEO_META_VIEWS:
        return _GEO_META_VIEWS[memo_key]
    view = _read_collection_geo_meta_view(geo_path)
    if len(_GEO_META_VIEWS) >= _GEO_META_VIEW_LIMIT:
        _GEO_META_VIEWS.pop(next(iter(_GEO_META_VIEWS)))
    _GEO_META_VIEWS[memo_key] = view
    return view


def _read_collection_geo_meta_view(geo_path: Path) -> dict | None:
    if not geo_path.is_file():
        return None
    geo = load_instance_geo(geo_path)
    road_cache: dict[str, dict[str, bool]] = {}
    if geo.road_cache is not None:
        for metric, entries in geo.road_cache.paths.items():
            converted: dict[str, bool] = {}
            for key in entries:
                from_node, _, to_node = key.partition("-")
                converted[f"node:{from_node}_{to_node}"] = True
            road_cache[str(metric)] = converted
    return {
        "nodes": [{"instance_node_id": node.instance_node_id} for node in geo.nodes],
        "depot_instance_node_id": 0,
        "road_cache": road_cache,
    }


#: Existence of the collection cross-link candidates, per build process. Every
#: variant of a base probes the same ~15 paths (18 of them in Poryos2026), and
#: the answer is a property of the tree, not of the instance asking.
_COLLECTION_PATH_EXISTS: dict[str, bool] = {}


def _collection_path_exists(collection_root: Path, relative_path: str) -> bool:
    candidate = collection_root / relative_path
    key = str(candidate)
    exists = _COLLECTION_PATH_EXISTS.get(key)
    if exists is None:
        exists = candidate.is_file()
        _COLLECTION_PATH_EXISTS[key] = exists
    return exists


def _collection_route_if_exists(
    collection_root: Path,
    benchmark_name: BenchmarkName,
    problem_type: ProblemType,
    relative_path: str,
    instance_identifier: str,
    size_bucket: str,
    metric_variant: MetricVariant | None,
    place_slug: str,
) -> str | None:
    if not _collection_path_exists(collection_root, relative_path):
        return None
    return _instance_route_path(
        problem_type,
        benchmark_name,
        instance_identifier,
        size_bucket,
        metric_variant=metric_variant if metric_variant is not None else MetricVariant.FASTEST,
        place_slug=place_slug,
    )


def _collection_related_routes(
    collection_root: Path,
    benchmark_name: BenchmarkName,
    problem_type: ProblemType,
    base: str,
    city: str,
    size_bucket: str,
    *,
    metric_variant: MetricVariant | None = None,
    tw_set: str | None = None,
    subinstance: str | None = None,
) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    """Identity-based cross-links of a collection instance: variants of the
    same base within the problem type (siblings), instances generated from it
    (derived), and the instances it was generated from (sources)."""
    siblings: dict[str, str] = {}
    derived: dict[str, str] = {}
    sources: dict[str, str] = {}
    n_segment = size_bucket

    def cvrp(metric: str) -> str | None:
        return _collection_route_if_exists(
            collection_root, benchmark_name, ProblemType.CVRP,
            f"CVRP/{metric}/{city}/{n_segment}/{base}/{base}.vrp.json",
            base, size_bucket, MetricVariant(metric), city,
        )

    def vrptw(set_name: str) -> str | None:
        name = base if set_name == "td-shared" else f"{base}-tw-{set_name}"
        return _collection_route_if_exists(
            collection_root, benchmark_name, ProblemType.VRPTW,
            f"VRPTW/fastest/{city}/{n_segment}/{base}/{name}.vrp.json",
            name, size_bucket, MetricVariant.FASTEST, city,
        )

    def td(problem: ProblemType, sub: str) -> str | None:
        return _collection_route_if_exists(
            collection_root, benchmark_name, problem,
            f"{problem.value}/{city}/{n_segment}/{base}/{sub}/{base}-{sub}.vrp.json",
            f"{base}-{sub}", size_bucket, MetricVariant.FASTEST, city,
        )

    def put(target: dict[str, str], label: str, route: str | None) -> None:
        if route is not None:
            target[label] = route

    if problem_type is ProblemType.CVRP:
        for metric in ("fastest", "shortest", "euclidean"):
            if metric_variant is not None and metric == metric_variant.value:
                continue
            put(siblings, f"CVRP ({metric})", cvrp(metric))
        if metric_variant is MetricVariant.FASTEST:
            for set_name in _COLLECTION_TW_SETS:
                put(derived, f"VRPTW ({set_name})", vrptw(set_name))
            for sub in _COLLECTION_TD_SUBINSTANCES:
                put(derived, f"TDVRP ({sub})", td(ProblemType.TDVRP, sub))
    elif problem_type is ProblemType.VRPTW:
        for set_name in _COLLECTION_TW_SETS:
            if set_name == (tw_set or "td-shared"):
                continue
            put(siblings, f"VRPTW ({set_name})", vrptw(set_name))
        put(sources, "CVRP (fastest)", cvrp("fastest"))
        if (tw_set or "td-shared") == "td-shared":
            for sub in _COLLECTION_TD_SUBINSTANCES:
                put(derived, f"TDVRPTW ({sub})", td(ProblemType.TDVRPTW, sub))
    elif problem_type in (ProblemType.TDVRP, ProblemType.TDVRPTW):
        for sub in _COLLECTION_TD_SUBINSTANCES:
            if sub == subinstance:
                continue
            put(siblings, f"{problem_type.value} ({sub})", td(problem_type, sub))
        put(sources, "CVRP (fastest)", cvrp("fastest"))
        if problem_type is ProblemType.TDVRPTW:
            put(sources, "VRPTW (td-shared)", vrptw("td-shared"))
        if subinstance is not None:
            twin_problem = ProblemType.TDVRP if problem_type is ProblemType.TDVRPTW else ProblemType.TDVRPTW
            put(derived, f"{twin_problem.value} twin ({subinstance})", td(twin_problem, subinstance))
    return siblings, derived, sources


# Forward point-evaluation of a TD schedule (below) walks the route arc by arc,
# accumulating IEEE-754 rounding at every stop (arrival + wait + service time).
# A route that saturates the planning horizon can therefore present a departure
# time a few ULP past an arc ATF's domain edge -- observed as ``horizon + ~5e-13``
# on horizon-tight instances. The ATF value *at* the boundary is well-defined
# (it is ``ys[-1]``), so a time that overshoots a domain edge by no more than
# this dust tolerance is clamped back onto the edge before evaluation. This keeps
# the per-stop schedule table rendering for such instances, while a genuine
# out-of-domain time (orders of magnitude larger than rounding drift) still
# raises. Display-only: the exact solution checker and the deliberately
# epsilon-free NDCPWLF core are left untouched.
_TD_SCHEDULE_DOMAIN_TOL = 1e-6


def _evaluate_on_domain(fn, x: float) -> float:
    """``fn.evaluate(x)``, absorbing ULP-scale overshoot at either domain edge."""
    hi = fn.max_domain
    lo = fn.min_domain
    if hi < x <= hi + _TD_SCHEDULE_DOMAIN_TOL:
        x = hi
    elif lo - _TD_SCHEDULE_DOMAIN_TOL <= x < lo:
        x = lo
    return fn.evaluate(x)


def _legacy_td_schedules(instance, atfs, routes: list[list[int]]) -> tuple[list[TDRouteSchedule], list[TDRouteFunctionEntry]]:
    """Per-stop schedules + route ready-time functions of a TD BKS, in the BKS's stored route order.

    Each route is dispatched at the checker's earliest optimal depot departure
    ``t*_r`` (and ``duration`` is the checker's ``Δ*_r``, both from the route
    ready-time function ``δ_r`` computed by the checker fold); the per-stop
    times are forward point evaluations of the canonical arrival-time
    functions from that departure.
    """
    depot = instance.depot
    time_windows = getattr(instance, "time_windows", None)
    schedules: list[TDRouteSchedule] = []
    functions: list[TDRouteFunctionEntry] = []
    for route in routes:
        delta = compute_route_ready_time_function(instance, atfs, route)
        if delta.is_empty():
            raise ValueError(f"BKS route {route} is time-infeasible under the canonical checker")
        duration, departure_time = delta.min_shifted_image()
        current = departure_time
        previous = depot
        stops: list[TDScheduleStop] = []
        for vertex in route:
            arrival = _evaluate_on_domain(atfs.arcs[(previous, vertex)], current)
            earliest = float(time_windows[vertex][0]) if time_windows is not None else arrival
            service_start = max(arrival, earliest)
            departure = service_start + float(instance.service_times[vertex])
            stops.append(
                TDScheduleStop(
                    node=vertex,
                    arrival=arrival,
                    wait=service_start - arrival,
                    service_start=service_start,
                    departure=departure,
                )
            )
            current = departure
            previous = vertex
        return_arrival = _evaluate_on_domain(atfs.arcs[(previous, depot)], current)
        schedules.append(
            TDRouteSchedule(
                departure_time=departure_time,
                duration=duration,
                return_arrival=return_arrival,
                stops=stops,
            )
        )
        functions.append(
            TDRouteFunctionEntry(
                departure_time=departure_time,
                duration=duration,
                xs=list(delta.xs),
                ys=list(delta.ys),
            )
        )
    return schedules, functions


def _certified_td_schedules(instance, atfs, routes, witnesses) -> list[TDRouteSchedule]:
    """Replay the ATFs at the stored rational departures. Project only the displayed times."""
    windows = getattr(instance, "time_windows", None)
    schedules = []
    for route, witness in zip(routes, witnesses, strict=True):
        departure = witness.departure_time.as_fraction()
        duration = witness.duration.as_fraction()
        current = departure
        previous = instance.depot
        stops = []
        for vertex in route:
            arrival = atfs.arcs[previous, vertex].evaluate_exact(current)
            start = max(arrival, Fraction(float(windows[vertex][0]))) if windows is not None else arrival
            if windows is not None and start > Fraction(float(windows[vertex][1])):
                raise ValueError(f"stored TD witness misses the window at customer {vertex}")
            current = start + Fraction(float(instance.service_times[vertex]))
            stops.append(TDScheduleStop(
                node=vertex, arrival=float(arrival), wait=float(start - arrival),
                service_start=float(start), departure=float(current),
            ))
            previous = vertex
        returned = atfs.arcs[previous, instance.depot].evaluate_exact(current)
        if returned - departure != duration:
            raise ValueError("stored TD duration disagrees with replay from the stored departure")
        schedules.append(TDRouteSchedule(
            departure_time=float(departure), duration=float(duration), return_arrival=float(returned), stops=stops,
        ))
    return schedules


def _exact_route_function(knots, witness: RouteWitness) -> ExactTDRouteFunctionEntry:
    # Between consecutive knots the duration is affine. At a FIFO jump the lower value is attained.
    optimum = min((k.arrival - k.departure, k.departure) for k in knots)
    if optimum != (witness.duration.as_fraction(), witness.departure_time.as_fraction()):
        raise ValueError("route curve minimum or earliest attaining departure disagrees with the stored TD witness")
    xs, ys, durations, jumps = [], [], [], []
    for knot in knots:
        xs.append(float(knot.departure))
        ys.append(float(knot.arrival))
        durations.append(float(knot.arrival - knot.departure))
        if knot.right_arrival != knot.arrival:
            jumps.append(len(xs))
            xs.append(xs[-1])
            ys.append(float(knot.right_arrival))
            durations.append(float(knot.right_arrival - knot.departure))
    return ExactTDRouteFunctionEntry(
        departure_time=float(optimum[1]), duration=float(optimum[0]),
        xs=xs, ys=ys, durations=durations, jump_indices=jumps,
    )


def _route_functions_filename(payload: TDRouteFunctionsPayload) -> str:
    name = f"route-functions.{payload.objective_function.value}"
    if payload.curve_profile == TD_PROFILE:
        digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
        return f"{name}.{digest}.json"
    return f"{name}.json"


# Objectives whose BKS pages carry per-route TD schedules and route functions.
# The schedule derivation is objective-independent (per-route optimal departure
# and duration); FleetCostDuration only adds a fixed per-route term on top.
TD_SCHEDULE_OBJECTIVES = frozenset(
    {ObjectiveFunction.DURATION, ObjectiveFunction.FLEET_COST_DURATION}
)


def _bks_source_str(value: Any) -> str | None:
    """BKS metadata `source` as display text (imports may store a dict)."""
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, dict):
        parts = [str(value[key]) for key in ("kind", "file", "upstream_commit") if value.get(key)]
        text = " ".join(parts) if parts else ", ".join(f"{k}={value[k]}" for k in sorted(value))
        note = value.get("note")
        return f"{text} ({note})" if note else text
    return str(value)


def _read_bks_evaluation(bks_path, bks, manifest, manifest_digest):
    """Read the exact key and witnesses only after checking their bindings to the published artifacts."""
    standard = bks.metadata.get("standard")
    marked = standard if standard is not None else bks.metadata.get("exact_evaluation")
    evaluation = PublishedEvaluation.model_validate(marked) if marked is not None else None
    if manifest is not None:
        family_profile = manifest["default_profile"]
    else:
        family_profile = TD_PROFILE if bks.objective_function in TD_SCHEDULE_OBJECTIVES else STATIC_PROFILE
    witnesses = None
    display = bks.cost
    if evaluation is not None:
        if (marked["objective"] != bks.objective_function or marked["num_routes"] != len(bks.routes)
                or marked["routes_sha256"] != routes_sha256(bks.routes)):
            raise ValueError(f"{bks_path}: exact result does not bind these routes and objective")
        if standard is not None and (manifest is None or evaluation.benchmark_revision != manifest["benchmark_revision"]
                or evaluation.manifest_sha256 != manifest_digest
                or evaluation.profile != family_profile or manifest["objective"] != marked["objective"]):
            raise ValueError(f"{bks_path}: certified result does not match the adjacent edition manifest")
        display = _binary64_display(evaluation.authoritative_cost.as_fraction())
        if display != bks.cost or (display is None) != evaluation.display_overflow:
            raise ValueError(f"{bks_path}: stored cost display disagrees with the exact objective")
        if evaluation.profile == TD_PROFILE:
            witnesses = [RouteWitness.model_validate(item) for item in marked["route_evaluations"]]
            if len(witnesses) != len(bks.routes):
                raise ValueError(f"{bks_path}: expected one TD witness per route")
    return evaluation, family_profile, witnesses, display


def _build_bks_entries(
    output_repo_dir: Path,
    instance_path: Path,
    bks_paths: list[Path] | None = None,
    *,
    td_instance=None,
    td_atfs=None,
    route_path: str | None = None,
    route_geometry_cache_dir: Path | None = None,
    timeline_instance=None,
    arc_costs_instance=None,
) -> tuple[list[BKSPageEntry], list[TDRouteFunctionsPayload], list[RouteTimelinePayload], list[RouteArcCostsPayload]]:
    entries: list[BKSPageEntry] = []
    function_payloads: list[TDRouteFunctionsPayload] = []
    timeline_payloads: list[RouteTimelinePayload] = []
    arc_costs_payloads: list[RouteArcCostsPayload] = []
    adjacent = manifest_path_for(instance_path)
    manifest_bytes = adjacent.read_bytes() if adjacent.is_file() else None
    manifest = json.loads(manifest_bytes) if manifest_bytes is not None else None
    if manifest is not None:
        if file_sha256(instance_path) != manifest["instance"]["sha256"]:
            raise ValueError(f"{instance_path}: descriptor disagrees with its edition manifest")
        manifest_digest = hashlib.sha256(manifest_bytes).hexdigest()
    else:
        manifest_digest = None
    for bks_path in (bks_paths if bks_paths is not None else _discover_bks_paths(instance_path)):
        bks = load_bks(bks_path)
        license_value = bks.metadata.get("license") if isinstance(bks.metadata, dict) else None
        license_url_value = bks.metadata.get("license_url") if isinstance(bks.metadata, dict) else None
        optimality_value = bks.metadata.get("optimality") if isinstance(bks.metadata, dict) else None
        repriced_value = bks.metadata.get("repriced") if isinstance(bks.metadata, dict) else None
        evaluation, family_profile, witnesses, display = _read_bks_evaluation(bks_path, bks, manifest, manifest_digest)
        td_schedules = None
        route_functions_path = None
        route_geometry_path = None
        route_geometry_sha256 = None
        route_geometry_bks_sha256 = None
        route_geometry_metric = None
        # Without the hash cache the instance file and the shared geo sidecar are
        # re-read and re-hashed once per BKS of the instance; the sidecar is up to
        # 8 MB and is shared by every variant of its base.
        route_geometry = route_geometry_ref_for_bks(
            output_repo_dir,
            bks_path,
            file_hash_cache=_VALIDATION_FILE_SHA256,
            cache_dir=route_geometry_cache_dir,
        )
        if route_geometry is not None:
            geometry_path = route_geometry.path
            # The served link is always the canonical dist/route-geometry-cache
            # path, even when the existence check ran against a staging cache.
            route_geometry_path = (ROUTE_GEOMETRY_CACHE_DIR / geometry_path.parent.name / geometry_path.name).as_posix()
            # Already computed while validating the entry: the same file, the
            # same digest, one read instead of two.
            route_geometry_sha256 = route_geometry.payload_sha256
            route_geometry_bks_sha256 = route_geometry.bks_sha256
            route_geometry_metric = route_geometry.metric
        if td_instance is not None and bks.objective_function in TD_SCHEDULE_OBJECTIVES:
            function_entries = None
            if witnesses is not None:
                if td_atfs is None:
                    # The generated model has no complete ATF cache. Check its source sidecar pins and derive just the used arcs.
                    try:
                        selected_atfs = load_td_instance_for_routes(instance_path, bks.routes, verify_sidecar_sha256=True).atfs
                    except FileNotFoundError as exc:
                        warnings.warn(f"TD route curves unavailable for {bks_path}: {exc}", stacklevel=2)
                        selected_atfs = None
                else:
                    # Preparing the checker snapshots its operands. Copy only the BKS arcs from the verified whole graph.
                    selected_atfs = replace(td_atfs, arcs={arc: td_atfs.arcs[arc] for arc in route_arcs(bks.routes)})
                if selected_atfs is not None:
                    td_schedules = _certified_td_schedules(td_instance, selected_atfs, bks.routes, witnesses)
                    if route_path is not None:
                        prepared = prepare_td(td_instance, selected_atfs)
                        function_entries = [
                            _exact_route_function(prepared.route_curve(route), witness)
                            for route, witness in zip(bks.routes, witnesses, strict=True)
                        ]
            elif td_atfs is not None and isinstance(repriced_value, dict) and repriced_value.get("contract") == "td-fold/2":
                try:
                    td_schedules, function_entries = _legacy_td_schedules(td_instance, td_atfs, bks.routes)
                except Exception as exc:
                    warnings.warn(f"Unable to derive historical TD schedule or curve for {bks_path}: {exc}", stacklevel=2)
            if route_path is not None and function_entries is not None:
                payload = TDRouteFunctionsPayload(
                    curve_profile=TD_PROFILE if witnesses is not None else "td-fold/2",
                    objective_function=bks.objective_function, route_path=route_path, routes=function_entries,
                )
                route_functions_path = f"{route_path}{_route_functions_filename(payload)}"
                function_payloads.append(payload)
        timeline_path = None
        timeline_clock = None
        if timeline_instance is not None and route_path is not None:
            timeline = build_route_timeline(timeline_instance, instance_path, bks.routes, bks.objective_function, route_path)
            if timeline is not None:
                timeline_path = f"{route_path}{route_timeline_filename(bks.objective_function)}"
                timeline_clock = timeline.clock
                timeline_payloads.append(timeline)
        arc_costs_path = None
        if arc_costs_instance is not None and route_path is not None:
            arc_costs = build_route_arc_costs(arc_costs_instance, instance_path, bks.routes, bks.objective_function, route_path)
            if arc_costs is not None:
                arc_costs_path = f"{route_path}{route_arc_costs_filename(bks.objective_function)}"
                arc_costs_payloads.append(arc_costs)
        entries.append(
            BKSPageEntry(
                objective_function=bks.objective_function,
                artifact_path=bks_path.relative_to(output_repo_dir).as_posix(),
                num_routes=bks.num_routes,
                cost=display,
                compact_cost=compact_cost_display(evaluation),
                evaluation=evaluation,
                family_profile=family_profile,
                route_evaluations=witnesses,
                authors=bks.metadata.get("authors"),
                source=_bks_source_str(bks.metadata.get("source")),
                method=bks.metadata.get("method"),
                validated_num_routes=bks.metadata.get("validated_num_routes"),
                license=license_value,
                license_url=license_url_value,
                td_schedules=td_schedules,
                route_functions_path=route_functions_path,
                timeline_path=timeline_path,
                timeline_clock=timeline_clock,
                arc_costs_path=arc_costs_path,
                route_geometry_path=route_geometry_path,
                route_geometry_sha256=route_geometry_sha256,
                route_geometry_bks_sha256=route_geometry_bks_sha256,
                route_geometry_metric=route_geometry_metric,
                optimality=optimality_value,
                repriced=repriced_value if isinstance(repriced_value, dict) else None,
                routes_sha256=routes_fingerprint(bks.routes),
            )
        )
    return (
        sorted(entries, key=lambda entry: _objective_sort_key(entry.objective_function)),
        function_payloads,
        timeline_payloads,
        arc_costs_payloads,
    )


def _resolve_instance(
    output_repo_dir: Path,
    discovered_item,
    atf_cache_dir: Path | None = None,
    route_geometry_cache_dir: Path | None = None,
) -> _ResolvedSiteInstance:
    instance = discovered_item.load()
    problem_type = discovered_item.problem_type
    benchmark_name = _normalize_benchmark_name(discovered_item.benchmark_name)
    # The size bucket is path-derived (catalogue facet), not the per-instance
    # ``num_customers``. For historical/Poryos2026 the two are identical; for
    # Ortec2022 they intentionally diverge (bucket=200, instance=212) so the
    # site groups instances by bucket while the JSON preserves the exact value.
    bucket_n = discovered_item.num_customers if discovered_item.num_customers is not None else instance.num_customers
    size_bucket = f"n={bucket_n}"
    instance_identifier = instance.instance_name
    subset_segment = getattr(discovered_item, "subset", None)
    # Every family is a marker-rooted collection, but only the layout-1 ones
    # (Poryos2026 shape: place, size, base instance) get the collection
    # treatment below: identity-based cross-links, shared geo sidecar, ODbL
    # default licence. Classic families (layout 2) have no base instance and
    # keep the plain-instance path, as they did in the problem-type-first layout.
    collection_root = (
        find_collection_root(discovered_item.instance_path)
        if getattr(discovered_item, "base_instance_name", None) is not None
        else None
    )
    is_collection = collection_root is not None
    effective_metric_variant = (
        _site_metric_variant(discovered_item.metric_variant, discovered_item.place_slug, discovered_item.base_instance_name)
        if is_collection
        else discovered_item.metric_variant
    )
    route_path = _instance_route_path(
        problem_type,
        benchmark_name,
        instance_identifier,
        size_bucket,
        metric_variant=effective_metric_variant,
        place_slug=discovered_item.place_slug,
        subset=subset_segment,
    )
    topology_type, tw_type = (None, None)
    if effective_metric_variant is None:
        topology_type, tw_type = derive_historical_taxonomy(instance_identifier)

    sibling_variant_routes: dict[str, str] = {}
    derived_problem_routes: dict[str, str] = {}
    source_problem_routes: dict[str, str] = {}
    authors = None
    generated_instance_at = None
    source_city = None
    num_vehicles_lb = None
    license_value: str | None = None
    license_url_value: str | None = None
    instance_provider_value: str | None = None
    sampling_method: str | None = None
    tw_set: str | None = None
    traffic_model: str | None = None
    traffic_intensity: str | None = None
    base_instance: str | None = getattr(discovered_item, "base_instance_name", None)
    if has_structured_metadata(instance):
        authors = instance.metadata.authors
        generated_instance_at = instance.metadata.generated_at
        source_city = instance.metadata.source_city
        num_vehicles_lb = instance.metadata.num_vehicles_lb
        license_value = instance.metadata.license
        license_url_value = instance.metadata.license_url
        sibling_variant_routes = _build_related_routes(output_repo_dir, instance.metadata.sibling_variant_paths)
        derived_problem_routes = _build_related_routes(output_repo_dir, instance.metadata.derived_problem_paths)
        source_problem_routes = _build_related_routes(output_repo_dir, instance.metadata.source_problem_paths)
    elif isinstance(getattr(instance, "metadata", None), dict):
        meta_dict = instance.metadata
        authors = meta_dict.get("authors")
        generated_instance_at = meta_dict.get("generated_at")
        source_city = meta_dict.get("source_city") or meta_dict.get("city")
        num_vehicles_lb = meta_dict.get("num_vehicles_lb")
        license_value = meta_dict.get("license")
        license_url_value = meta_dict.get("license_url")
        instance_provider_value = meta_dict.get("instance_provider")
        if is_collection:
            license_value = license_value or _COLLECTION_LICENSE
            license_url_value = license_url_value or _COLLECTION_LICENSE_URL
            sampling_method = meta_dict.get("method")
            raw_tw_set = meta_dict.get("tw_set")
            tw_set = raw_tw_set.get("name") if isinstance(raw_tw_set, dict) else raw_tw_set
            base_instance = meta_dict.get("base_instance_name") or base_instance
            traffic = meta_dict.get("traffic")
            if isinstance(traffic, dict):
                traffic_model = traffic.get("model")
                traffic_intensity = traffic.get("intensity")
    if (
        is_collection
        # Explicit metadata links win: before every family became a collection,
        # an instance carrying structured metadata was never inside one.
        and not has_structured_metadata(instance)
        and discovered_item.place_slug is not None
        and discovered_item.base_instance_name is not None
    ):
        sibling_variant_routes, derived_problem_routes, source_problem_routes = _collection_related_routes(
            collection_root,
            benchmark_name,
            problem_type,
            discovered_item.base_instance_name,
            discovered_item.place_slug,
            size_bucket,
            metric_variant=discovered_item.metric_variant,
            tw_set=getattr(discovered_item, "tw_set", None),
            subinstance=discovered_item.subinstance,
        )
    subset_value = getattr(discovered_item, "subset", None)
    # ``subset`` is path-derived (5-part layout). Fall back to metadata for
    # tooling that constructs ``_ResolvedSiteInstance`` outside path discovery.
    if subset_value is None and isinstance(getattr(instance, "metadata", None), dict):
        subset_value = instance.metadata.get("subset")

    artifact_links = _build_artifact_links(output_repo_dir, discovered_item.instance_path, instance, atf_cache_dir=atf_cache_dir)
    bks_paths = _discover_bks_paths(discovered_item.instance_path)
    geo_meta_view: dict | None = None
    if is_collection:
        sidecars_ref = _collection_sidecars_ref(instance)
        geo_ref = sidecars_ref.get("geo") if sidecars_ref is not None else None
        if isinstance(geo_ref, dict):
            geo_meta_view = _collection_geo_meta_view(collection_root, geo_ref)
    geometry_summary = _build_geometry_summary(
        output_repo_dir,
        instance,
        effective_metric_variant,
        artifact_links,
        bks_paths,
        meta_payload_override=geo_meta_view,
    )
    td_atfs = None
    derive_route_arcs = False
    atf_sidecar = (
        _resolve_atf_sidecar(output_repo_dir, discovered_item.instance_path, instance, atf_cache_dir=atf_cache_dir)
        if bks_paths
        else None
    )
    if atf_sidecar is not None:
        # The sidecar is checked against the instance's atf_sha256 pin on
        # load; a mismatch drops the schedule table, not the page.
        sidecar_path, is_committed = atf_sidecar
        if is_committed:
            # Hybrid-hosted tiers (Blauth2024 n=1000/2000) commit the instance
            # and BKS but not the oversized sidecar: render without schedule
            # tables and without the sidecar link, like above-cap materialized
            # models.
            if sidecar_path.is_file():
                td_atfs = _load_td_atfs(sidecar_path, _instance_atf_sha256(instance))
                if td_atfs is None:
                    artifact_links = artifact_links.model_copy(update={"atf_json_path": None})
        elif sidecar_path.is_file():
            # Materialized td models (igp-profile, road-graph): use the
            # build-time cache when materialized (above the size cap the page
            # renders without schedule tables).
            td_atfs = _load_td_atfs(sidecar_path, _instance_atf_sha256(instance))
            if td_atfs is None:
                # The viewer would fetch the same wrong functions.
                artifact_links = artifact_links.model_copy(update={"atf_json_path": None})
        else:
            derive_route_arcs = True
            if int(instance.num_customers or 0) <= ATF_CACHE_DEFAULT_MAX_CUSTOMERS:
                warnings.warn(
                    f"No materialized ATF sidecar for {instance.benchmark_name.value}/{instance.instance_name}: "
                    "the arc-click viewer requires the complete ATF cache. "
                    "Run `mamut-routing-publish site materialize-atf` to enable it.",
                    stacklevel=2,
                )
    # A static schedule is published for the geographic collections (the workbench
    # animates them) and for the classic families with time windows (the record
    # page charts them). TD pages carry td_schedules.
    is_static = problem_type in (ProblemType.CVRP, ProblemType.VRPTW)
    is_slim = is_static and is_collection_instance(instance)
    publishes_timeline = is_static and (
        (is_slim and discovered_item.place_slug is not None)
        or (not is_slim and problem_type == ProblemType.VRPTW)
    )
    bks_entries, td_route_functions, route_timelines, route_arc_costs = _build_bks_entries(
        output_repo_dir,
        discovered_item.instance_path,
        bks_paths,
        td_instance=instance if td_atfs is not None or derive_route_arcs else None,
        td_atfs=td_atfs,
        route_path=route_path,
        route_geometry_cache_dir=route_geometry_cache_dir,
        timeline_instance=instance if publishes_timeline else None,
        arc_costs_instance=instance if is_slim else None,
    )
    route_geometry_entries = [entry for entry in bks_entries if entry.route_geometry_path is not None]
    if route_geometry_entries:
        geometry_summary["viewer_render_mode"] = "cached_road" if len(route_geometry_entries) == len(bks_entries) else "mixed"
        geometry_summary["road_cache_status"] = "complete" if len(route_geometry_entries) == len(bks_entries) else "partial"
        geometry_summary["road_cache_metrics"] = sorted(
            set(geometry_summary["road_cache_metrics"])
            | {entry.route_geometry_metric for entry in route_geometry_entries if entry.route_geometry_metric}
        )
        if geometry_summary["road_cache_status"] == "complete" and geometry_summary["road_cache_expected_entry_count"] is not None:
            geometry_summary["road_cache_entry_count"] = geometry_summary["road_cache_expected_entry_count"]

    return _ResolvedSiteInstance(
        coordinate_exports=_coordinate_exports(instance, problem_type),
        locator=BenchmarkLocator(
            problem_type=problem_type,
            benchmark_name=benchmark_name,
            metric_variant=effective_metric_variant,
            place_slug=discovered_item.place_slug,
            size_bucket=size_bucket,
            instance_identifier=instance_identifier,
            subset=subset_segment,
        ),
        display_name=instance_identifier,
        instance_id=discovered_item.instance_id,
        route_path=route_path,
        instance_summary=_ResolvedInstanceSummary(
            num_customers=instance.num_customers,
            num_vehicles=getattr(instance, "num_vehicles", None),
            vehicle_capacity=getattr(instance, "vehicle_capacity", None),
            authors=authors,
            generated_at=generated_instance_at,
            source_city=source_city,
            num_vehicles_lb=num_vehicles_lb,
            subset=subset_value,
            license=license_value,
            license_url=license_url_value,
            instance_provider=instance_provider_value,
        ),
        artifact_links=artifact_links,
        historical_topology_type=topology_type,
        historical_tw_type=tw_type,
        sampling_method=sampling_method,
        tw_set=tw_set,
        traffic_model=traffic_model,
        traffic_intensity=traffic_intensity,
        base_instance=base_instance,
        has_geometry_sidecar=bool(geometry_summary["has_geometry_sidecar"]),
        viewer_render_mode=geometry_summary["viewer_render_mode"],
        road_cache_status=geometry_summary["road_cache_status"],
        road_cache_metrics=list(geometry_summary["road_cache_metrics"]),
        road_cache_entry_count=int(geometry_summary["road_cache_entry_count"]),
        road_cache_expected_entry_count=geometry_summary["road_cache_expected_entry_count"],
        sibling_variant_routes=sibling_variant_routes,
        derived_problem_routes=derived_problem_routes,
        source_problem_routes=source_problem_routes,
        bks_entries=bks_entries,
        td_route_functions=td_route_functions,
        route_timelines=route_timelines,
        route_arc_costs=route_arc_costs,
    )


def _objective_availability(entries: list[BKSPageEntry]) -> list[ObjectiveAvailability]:
    by_objective: dict[ObjectiveFunction, BKSPageEntry] = {}
    for entry in entries:
        if entry.objective_function in by_objective:
            raise ValueError(
                f"Multiple BKS entries for objective {entry.objective_function} on the same instance: "
                "this violates the one-BKS-per-(instance, objective) invariant."
            )
        by_objective[entry.objective_function] = entry

    availability: list[ObjectiveAvailability] = []
    for objective in sorted(by_objective, key=_objective_sort_key):
        entry = by_objective[objective]
        num_routes = entry.validated_num_routes if entry.validated_num_routes is not None else entry.num_routes
        availability.append(
            ObjectiveAvailability(
                objective_function=objective,
                cost=entry.cost,
                compact_cost=entry.compact_cost,
                num_routes=num_routes,
                artifact_path=entry.artifact_path,
                evaluation=entry.evaluation,
                family_profile=entry.family_profile or (TD_PROFILE if objective in TD_SCHEDULE_OBJECTIVES else STATIC_PROFILE),
                optimality=({key: entry.optimality[key] for key in ("status", "target_profile")
                             if key in entry.optimality} if entry.optimality is not None else None),
            )
        )
    return availability


def _build_instance_list_item(resolved: _ResolvedSiteInstance) -> InstanceListItem:
    return InstanceListItem(
        locator=resolved.locator,
        display_name=resolved.display_name,
        instance_id=resolved.instance_id,
        num_customers=resolved.instance_summary.num_customers,
        route_path=resolved.route_path,
        artifact_vrp_json_path=resolved.artifact_links.vrp_json_path,
        artifact_distances_path=resolved.artifact_links.distances_path,
        artifact_distances_sha256=resolved.artifact_links.distances_sha256,
        place_slug=resolved.locator.place_slug,
        sampling_method=resolved.sampling_method,
        tw_set=resolved.tw_set,
        traffic_model=resolved.traffic_model,
        traffic_intensity=resolved.traffic_intensity,
        base_instance=resolved.base_instance,
        historical_topology_type=resolved.historical_topology_type,
        historical_tw_type=resolved.historical_tw_type,
        bks_count=len(resolved.bks_entries),
        viewer_render_mode=resolved.viewer_render_mode,
        road_cache_status=resolved.road_cache_status,
        objective_availability=_objective_availability(resolved.bks_entries),
        coordinate_exports=resolved.coordinate_exports,
    )


def _build_catalog_summary(items: list[_ResolvedSiteInstance]) -> CatalogSummary:
    place_count = len({item.locator.place_slug for item in items if item.locator.place_slug})
    size_bucket_count = len({item.locator.size_bucket for item in items})
    supported_objectives = sorted(
        {entry.objective_function for item in items for entry in item.bks_entries},
        key=_objective_sort_key,
    )
    return CatalogSummary(
        instance_count=len(items),
        bks_count=sum(len(item.bks_entries) for item in items),
        place_count=place_count,
        size_bucket_count=size_bucket_count,
        supported_objective_functions=supported_objectives,
    )


def _build_filter_facets(items: list[_ResolvedSiteInstance]) -> list[FilterFacet]:
    facets: list[FilterFacet] = []

    size_counts = Counter(item.locator.size_bucket for item in items)
    if size_counts:
        facets.append(
            FilterFacet(
                key="size_bucket",
                label="Size",
                options=[
                    FilterOption(value=size_bucket, label=size_bucket, count=count)
                    for size_bucket, count in sorted(size_counts.items())
                ],
            )
        )

    topology_counts = Counter(item.historical_topology_type for item in items if item.historical_topology_type)
    if topology_counts:
        facets.append(
            FilterFacet(
                key="historical_topology_type",
                label="Topology Type",
                options=[
                    FilterOption(value=topology_type, label=topology_type, count=count)
                    for topology_type, count in sorted(topology_counts.items())
                ],
            )
        )

    tw_counts = Counter(item.historical_tw_type for item in items if item.historical_tw_type)
    if tw_counts:
        facets.append(
            FilterFacet(
                key="historical_tw_type",
                label="TW Type",
                options=[
                    FilterOption(value=tw_type, label=tw_type, count=count)
                    for tw_type, count in sorted(tw_counts.items())
                ],
            )
        )

    place_counts = Counter(item.locator.place_slug for item in items if item.locator.place_slug)
    if place_counts:
        facets.append(
            FilterFacet(
                key="place_slug",
                label="Place",
                options=[
                    FilterOption(value=place_slug, label=place_slug.title(), count=count)
                    for place_slug, count in sorted(place_counts.items())
                ],
            )
        )

    objective_counts = Counter(
        entry.objective_function.value
        for item in items
        for entry in item.bks_entries
    )
    if objective_counts:
        facets.append(
            FilterFacet(
                key="objective_function",
                label="Objective",
                options=[
                    FilterOption(value=objective, label=objective, count=count)
                    for objective, count in sorted(objective_counts.items())
                ],
            )
        )

    has_bks_counts = Counter("yes" if item.bks_entries else "no" for item in items)
    facets.append(
        FilterFacet(
            key="has_bks",
            label="BKS Availability",
            options=[
                FilterOption(value=value, label=value.title(), count=count)
                for value, count in sorted(has_bks_counts.items())
            ],
        )
    )

    return facets


def _build_breadcrumbs(*pairs: tuple[str, str]) -> list[BreadcrumbItem]:
    return [BreadcrumbItem(label=label, route_path=route_path) for label, route_path in pairs]


_FAMILY_CONTEXT_HEADING_RE = re.compile(r"^###\s+`(?P<benchmark>[^`]+)`\s+\((?P<problem>[^)]+)\)\s*$")


class _ProjectPageSource(BaseModel):
    model_config = ConfigDict(frozen=True)

    slug: str
    source: str

    @property
    def route_path(self) -> str:
        return f"/project/{self.slug}/"


PROJECT_PAGE_SOURCES = [
    _ProjectPageSource(slug="legal-mentions", source="legal_mentions.md"),
    _ProjectPageSource(slug="partners", source="partners.md"),
    _ProjectPageSource(slug="authors", source="AUTHORS.md"),
    _ProjectPageSource(slug="citing", source="citing.md"),
    _ProjectPageSource(slug="glossary", source="glossary.md"),
    _ProjectPageSource(slug="faq", source="faq.md"),
    _ProjectPageSource(slug="related-projects", source="related_projects.md"),
    _ProjectPageSource(slug="funding", source="funding.md"),
]


class _ProjectPageDocument(BaseModel):
    model_config = ConfigDict(frozen=True)

    route_path: str
    title: str
    subtitle: str
    markdown: str


class _FamilyContextSection(BaseModel):
    model_config = ConfigDict(frozen=True)

    title: str
    markdown: str


class _FamilyLicenseSection(BaseModel):
    model_config = ConfigDict(frozen=True)

    spdx_id: str | None = None
    markdown: str | None = None


def _resolve_family_context_report_path(output_repo_dir: Path, report_path: str | Path | None = None) -> Path:
    if report_path is not None:
        candidate = Path(report_path)
        return candidate if candidate.is_absolute() else output_repo_dir / candidate
    return DEFAULT_FAMILY_CONTEXT_REPORT_PATH


def _load_family_context_sections(
    output_repo_dir: Path,
    report_path: str | Path | None = None,
) -> dict[tuple[ProblemType, BenchmarkName], _FamilyContextSection]:
    path = _resolve_family_context_report_path(output_repo_dir, report_path)
    if not path.is_file():
        return {}

    sections: dict[tuple[ProblemType, BenchmarkName], _FamilyContextSection] = {}
    active_key: tuple[ProblemType, BenchmarkName] | None = None
    active_title: str | None = None
    active_lines: list[str] = []

    def flush() -> None:
        nonlocal active_key, active_title, active_lines
        if active_key is not None and active_title is not None:
            markdown = "\n".join(active_lines).strip()
            if markdown:
                sections[active_key] = _FamilyContextSection(title=active_title, markdown=markdown)
        active_key = None
        active_title = None
        active_lines = []

    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("### "):
            flush()
            match = _FAMILY_CONTEXT_HEADING_RE.match(line)
            if match is None:
                continue
            try:
                problem_type = ProblemType(match.group("problem"))
                benchmark_name = BenchmarkName(match.group("benchmark"))
            except ValueError:
                continue
            active_key = (problem_type, benchmark_name)
            active_title = f"{benchmark_name.value} ({problem_type.value})"
            continue
        if active_key is not None:
            active_lines.append(line)

    flush()
    return sections


# Public names for the documentation generator (``docs_pages``), which
# renders one page per family from the same sections the website uses.
FamilyContextSection = _FamilyContextSection
load_family_context_sections = _load_family_context_sections


def _context_summary_from_markdown(markdown: str) -> str:
    paragraphs = [paragraph.strip() for paragraph in re.split(r"\n\s*\n", markdown) if paragraph.strip()]
    if not paragraphs:
        return ""
    return re.sub(r"\s+", " ", paragraphs[0])


_SPDX_LICENSE_RE = re.compile(r"^SPDX-License-Identifier:\s*(?P<id>\S+)\s*$")
_STANDALONE_URL_RE = re.compile(r"^https?://\S+$")


def _license_file_path(output_repo_dir: Path, problem_type: ProblemType, benchmark_name: BenchmarkName) -> Path:
    # Every family is a collection: one LICENSE at benchmarks/<Benchmark>/ covers
    # every problem-type layer stored as benchmarks/<Benchmark>/<PT>/.
    return output_repo_dir / "benchmarks" / benchmark_name.value / "LICENSE"


def _markdown_link_for_url(url: str) -> str:
    return f"[{url}]({url})"


def _load_family_license_section(
    output_repo_dir: Path,
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
) -> _FamilyLicenseSection:
    path = _license_file_path(output_repo_dir, problem_type, benchmark_name)
    if not path.is_file():
        return _FamilyLicenseSection()

    lines = path.read_text(encoding="utf-8").splitlines()
    spdx_id: str | None = None
    if lines:
        match = _SPDX_LICENSE_RE.match(lines[0].strip())
        if match is not None:
            spdx_id = match.group("id")
            lines = lines[1:]

    while lines and not lines[0].strip():
        lines = lines[1:]
    while lines and not lines[-1].strip():
        lines = lines[:-1]

    markdown_lines = []
    for line in lines:
        stripped = line.strip()
        markdown_lines.append(_markdown_link_for_url(stripped) if _STANDALONE_URL_RE.match(stripped) else line.rstrip())
    markdown = "\n".join(markdown_lines).strip() or None
    if spdx_id is None and markdown is None:
        return _FamilyLicenseSection()
    return _FamilyLicenseSection(spdx_id=spdx_id, markdown=markdown)


def _write_payload(
    site_output_dir: Path,
    route_path: str,
    payload: BaseModel,
    payload_root_dir: str | Path = DEFAULT_SITE_PAYLOAD_ROOT_DIR,
) -> Path:
    payload_path = _route_payload_path(site_output_dir, route_path, payload_root_dir)
    save_json_to_file(payload.model_dump(mode="json"), payload_path)
    return payload_path


def _make_subroute_entries(
    grouped_items: dict[str, list[_ResolvedSiteInstance]],
    route_builder,
) -> list[SubrouteEntry]:
    entries: list[SubrouteEntry] = []
    for key, items in sorted(grouped_items.items()):
        entries.append(
            SubrouteEntry(
                key=key,
                label=key,
                route_path=route_builder(key),
                instance_count=len(items),
                bks_count=sum(len(item.bks_entries) for item in items),
            )
        )
    return entries


def _build_instance_page_payload(
    resolved: _ResolvedSiteInstance,
    generated_at: str,
    snapshot: SnapshotRef,
) -> InstancePagePayload:
    supported_objectives = [entry.objective_function for entry in resolved.bks_entries]

    breadcrumbs = _build_breadcrumbs(
        ("benchmarks", "/benchmarks/"),
        (resolved.locator.problem_type.value, _problem_route_path(resolved.locator.problem_type)),
        (
            resolved.locator.benchmark_name.value,
            _family_route_path(resolved.locator.problem_type, resolved.locator.benchmark_name),
        ),
    )
    if resolved.locator.metric_variant is not None:
        breadcrumbs.append(
            BreadcrumbItem(
                label=resolved.locator.metric_variant.value,
                route_path=_variant_route_path(
                    resolved.locator.problem_type,
                    resolved.locator.benchmark_name,
                    resolved.locator.metric_variant,
                ),
            )
        )
    if resolved.locator.place_slug is not None and resolved.locator.metric_variant is not None:
        breadcrumbs.append(
            BreadcrumbItem(
                label=resolved.locator.place_slug,
                route_path=_place_route_path(
                    resolved.locator.problem_type,
                    resolved.locator.benchmark_name,
                    resolved.locator.metric_variant,
                    resolved.locator.place_slug,
                ),
            )
        )
    if resolved.locator.subset is not None:
        breadcrumbs.append(
            BreadcrumbItem(
                label=resolved.locator.subset,
                route_path=_subset_route_path(
                    resolved.locator.problem_type,
                    resolved.locator.benchmark_name,
                    resolved.locator.subset,
                ),
            )
        )
    breadcrumbs.append(
        BreadcrumbItem(
            label=resolved.locator.size_bucket,
            route_path=_size_route_path(
                resolved.locator.problem_type,
                resolved.locator.benchmark_name,
                resolved.locator.size_bucket,
                metric_variant=resolved.locator.metric_variant,
                place_slug=resolved.locator.place_slug,
                subset=resolved.locator.subset,
            ),
        )
    )
    breadcrumbs.append(BreadcrumbItem(label=resolved.display_name, route_path=resolved.route_path))

    return InstancePagePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path=resolved.route_path,
        title=resolved.display_name,
        breadcrumbs=breadcrumbs,
        locator=resolved.locator,
        summary=InstancePageSummary(
            display_name=resolved.display_name,
            problem_type=resolved.locator.problem_type,
            benchmark_name=resolved.locator.benchmark_name,
            metric_variant=resolved.locator.metric_variant,
            place_slug=resolved.locator.place_slug,
            size_bucket=resolved.locator.size_bucket,
            num_customers=resolved.instance_summary.num_customers,
            historical_topology_type=resolved.historical_topology_type,
            historical_tw_type=resolved.historical_tw_type,
            num_vehicles=resolved.instance_summary.num_vehicles,
            num_vehicles_lb=resolved.instance_summary.num_vehicles_lb,
            vehicle_capacity=resolved.instance_summary.vehicle_capacity,
            authors=resolved.instance_summary.authors,
            generated_at=resolved.instance_summary.generated_at,
            source_city=resolved.instance_summary.source_city,
            has_geometry_sidecar=resolved.has_geometry_sidecar,
            viewer_render_mode=resolved.viewer_render_mode,
            road_cache_status=resolved.road_cache_status,
            road_cache_metrics=resolved.road_cache_metrics,
            road_cache_entry_count=resolved.road_cache_entry_count,
            road_cache_expected_entry_count=resolved.road_cache_expected_entry_count,
            supported_objective_functions=supported_objectives,
            subset=resolved.instance_summary.subset,
            license=resolved.instance_summary.license,
            license_url=resolved.instance_summary.license_url,
            instance_provider=resolved.instance_summary.instance_provider,
            coordinate_exports=resolved.coordinate_exports,
        ),
        artifact_links=resolved.artifact_links,
        sibling_variant_routes=resolved.sibling_variant_routes,
        derived_problem_routes=resolved.derived_problem_routes,
        source_problem_routes=resolved.source_problem_routes,
        bks_entries=resolved.bks_entries,
    )


_PROBLEM_TYPE_ORDER = {ProblemType.CVRP: 0, ProblemType.VRPTW: 1, ProblemType.TDVRPTW: 2, ProblemType.TDVRP: 3}

# Historical/curated families first, workbench-generated families last
# (Poryos2026 after Lera2026: newest and least established closes the list).
_BENCHMARK_NAME_ORDER = {
    BenchmarkName.SINTEF_2008: 0,
    BenchmarkName.DIMACS_2021: 1,
    BenchmarkName.ORTEC_2022: 2,
    BenchmarkName.DABIA_2013: 3,
    BenchmarkName.ARI_2018: 4,
    BenchmarkName.VU_2020: 5,
    BenchmarkName.RIFKI_2020: 6,
    BenchmarkName.LERA_2026: 7,
    BenchmarkName.PORYOS_2026: 8,
    BenchmarkName.MAMUT_2026: 9,
}


def _problem_type_sort_key(value: ProblemType) -> tuple[int, str]:
    return (_PROBLEM_TYPE_ORDER.get(value, 99), value.value)


def _benchmark_name_sort_key(value: BenchmarkName) -> tuple[int, str]:
    return (_BENCHMARK_NAME_ORDER.get(value, 99), value.value)


def _sorted_problem_types(items: list[_ResolvedSiteInstance]) -> list[ProblemType]:
    return sorted({item.locator.problem_type for item in items}, key=_problem_type_sort_key)


def _sorted_benchmark_names(items: list[_ResolvedSiteInstance]) -> list[BenchmarkName]:
    return sorted({item.locator.benchmark_name for item in items}, key=_benchmark_name_sort_key)


def _build_root_benchmarks_index(
    items: list[_ResolvedSiteInstance],
    generated_at: str,
    snapshot: SnapshotRef,
) -> BenchmarksIndexPayload:
    problem_cards: list[ProblemSummaryCard] = []
    for problem_type in _sorted_problem_types(items):
        problem_items = [item for item in items if item.locator.problem_type == problem_type]
        benchmark_names = _sorted_benchmark_names(problem_items)
        objectives = sorted(
            {entry.objective_function for item in problem_items for entry in item.bks_entries},
            key=_objective_sort_key,
        )
        problem_cards.append(
            ProblemSummaryCard(
                problem_type=problem_type,
                route_path=_problem_route_path(problem_type),
                benchmark_names=benchmark_names,
                family_count=len(benchmark_names),
                instance_count=len(problem_items),
                bks_count=sum(len(item.bks_entries) for item in problem_items),
                supported_objective_functions=objectives,
            )
        )

    return BenchmarksIndexPayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path="/benchmarks/",
        breadcrumbs=_build_breadcrumbs(("benchmarks", "/benchmarks/")),
        problems=problem_cards,
        items=[
            _build_instance_list_item(item)
            for item in sorted(items, key=lambda current: (
                current.locator.problem_type.value,
                current.locator.benchmark_name.value,
                current.locator.place_slug or "",
                current.instance_summary.num_customers,
                current.display_name,
            ))
        ],
    )


def _build_home_page_payload(
    site_counts: SiteCounts,
    root_payload: BenchmarksIndexPayload,
    generated_at: str,
    snapshot: SnapshotRef,
    history_summary: str,
    home_preview_bundle_href: str | None = None,
) -> HomePagePayload:
    return HomePagePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        title="MAMUT-routing",
        subtitle="Benchmark distribution, provenance, and routing workbench.",
        hero_summary=(
            "An open, curated collection of vehicle-routing benchmarks: classical CVRP and VRPTW families alongside new time-dependent ones, with validated best-known solutions, explicit objective contracts, and interactive instance visualization."
        ),
        latest_publication_summary=history_summary,
        counts=site_counts,
        problems=root_payload.problems,
        home_preview_bundle_href=home_preview_bundle_href,
    )


def _home_preview_metric_rank(problem: str, metric_variant: MetricVariant | None) -> int:
    preferences = HOME_PREVIEW_METRIC_PREFERENCES.get(problem, ())
    if metric_variant is None:
        return len(preferences)
    try:
        return preferences.index(metric_variant)
    except ValueError:
        return len(preferences)


def _select_home_preview_mamut_matches(
    resolved_items: list[_ResolvedSiteInstance],
) -> list[tuple[_ResolvedSiteInstance, BKSPageEntry]]:
    """Pick the smallest Mamut2026 bases for the home showcase.

    A base is a (city, size) pair; every base is published under each metric
    variant. The bases are ranked by customer count, and each of the
    ``HOME_PREVIEW_MAMUT_COUNT`` smallest ones contributes one card, cycling
    through ``HOME_PREVIEW_MAMUT_METRICS`` so neighbouring cards differ in
    metric. A base missing the wanted metric (or its MonoCost BKS) falls back
    to any other road metric it has.
    """
    by_base: dict[tuple[int, str], dict[MetricVariant, tuple[_ResolvedSiteInstance, BKSPageEntry]]] = {}
    for item in resolved_items:
        if item.locator.benchmark_name.value != "Mamut2026" or item.locator.metric_variant is None:
            continue
        if item.locator.metric_variant not in HOME_PREVIEW_MAMUT_METRICS:
            continue
        entry = next((e for e in item.bks_entries if e.objective_function.value == "MonoCost"), None)
        if entry is None:
            continue
        base_key = (item.instance_summary.num_customers or 0, item.locator.place_slug or item.route_path)
        by_base.setdefault(base_key, {})[item.locator.metric_variant] = (item, entry)

    matches: list[tuple[_ResolvedSiteInstance, BKSPageEntry]] = []
    for index, base_key in enumerate(sorted(by_base)):
        if len(matches) == HOME_PREVIEW_MAMUT_COUNT:
            break
        variants = by_base[base_key]
        preferred = HOME_PREVIEW_MAMUT_METRICS[index % len(HOME_PREVIEW_MAMUT_METRICS)]
        chosen = variants.get(preferred) or next(
            (variants[metric] for metric in HOME_PREVIEW_MAMUT_METRICS if metric in variants),
            None,
        )
        if chosen is not None:
            matches.append(chosen)
    return matches


def _build_home_preview_bundle(
    resolved_items: list[_ResolvedSiteInstance],
    output_repo_dir: Path,
    generated_at: str,
    snapshot: SnapshotRef,
) -> HomePreviewBundlePayload:
    samples: list[HomePreviewSample] = []
    seen_keys: set[tuple[str, str]] = set()
    selected_matches: list[tuple[_ResolvedSiteInstance, BKSPageEntry]] = []
    has_poryos_preview_sizes = any(
        item.locator.benchmark_name.value == "Poryos2026" and item.instance_summary.num_customers in {25, 50}
        for item in resolved_items
    )
    objective_by_problem = {
        "CVRP": "MonoCost",
        "VRPTW": "MonoCost",
        "TDVRP": "Duration",
        "TDVRPTW": "Duration",
    }
    # Each problem type prefers a city no earlier preview used, so the
    # Poryos2026 cards show different urban layouts instead of several views
    # of the alphabetically-first city.
    used_places: set[str] = set()
    for problem in HOME_PREVIEW_PORYOS_PROBLEMS:
        objective = objective_by_problem[problem]
        candidates = [
            (item, entry)
            for item in resolved_items
            if item.locator.problem_type.value == problem
            and item.locator.benchmark_name.value == "Poryos2026"
            and item.instance_summary.num_customers in {25, 50}
            for entry in item.bks_entries
            if entry.objective_function.value == objective
        ]
        candidates.sort(
            key=lambda pair: (
                0 if pair[0].instance_summary.num_customers == 25 else 1,
                _home_preview_metric_rank(problem, pair[0].locator.metric_variant),
                pair[0].locator.place_slug or "",
                pair[0].sampling_method or "",
                pair[0].route_path,
            )
        )
        if candidates:
            chosen = next(
                (pair for pair in candidates if (pair[0].locator.place_slug or "") not in used_places),
                candidates[0],
            )
            used_places.add(chosen[0].locator.place_slug or "")
            selected_matches.append(chosen)
    if has_poryos_preview_sizes and len(selected_matches) < len(HOME_PREVIEW_PORYOS_PROBLEMS):
        available = sorted({pair[0].locator.problem_type.value for pair in selected_matches})
        raise ValueError(
            "Home preview invariant failed: expected one n=25/50 Poryos2026 preview for each of "
            f"{', '.join(HOME_PREVIEW_PORYOS_PROBLEMS)}; available matches: {available}"
        )

    mamut_matches = _select_home_preview_mamut_matches(resolved_items)
    has_mamut_instances = any(item.locator.benchmark_name.value == "Mamut2026" for item in resolved_items)
    if has_mamut_instances and len(mamut_matches) < HOME_PREVIEW_MAMUT_COUNT:
        raise ValueError(
            f"Home preview invariant failed: expected {HOME_PREVIEW_MAMUT_COUNT} Mamut2026 road-metric previews "
            f"with a MonoCost BKS; found {len(mamut_matches)}"
        )
    selected_matches.extend(mamut_matches)

    for resolved, bks_entry in selected_matches:
        key = (resolved.route_path, bks_entry.objective_function.value)
        if key in seen_keys:
            continue
        seen_keys.add(key)

        vrp_json_path = output_repo_dir / resolved.artifact_links.vrp_json_path
        bks_json_path = output_repo_dir / bks_entry.artifact_path
        if not vrp_json_path.is_file() or not bks_json_path.is_file():
            continue

        instance_data = load_json_from_file(vrp_json_path)
        selected_bks_data = load_json_from_file(bks_json_path)
        instance_payload = _build_instance_page_payload(resolved, generated_at, snapshot)

        samples.append(
            HomePreviewSample(
                instance_payload=instance_payload,
                instance_data=instance_data,
                selected_entry=bks_entry,
                selected_bks_data=selected_bks_data,
            )
        )

    return HomePreviewBundlePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        samples=samples,
    )


def _build_project_page_payload(
    project_documents: list[_ProjectPageDocument],
    generated_at: str,
    snapshot: SnapshotRef,
) -> ProjectPagePayload:
    related_pages = [
        ProjectSubpageCard(title=document.title, description=document.subtitle, route_path=document.route_path)
        for document in project_documents
    ]
    return ProjectPagePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        title="ANR MAMUT Project",
        subtitle="Research context for the MAMUT-routing benchmark and instance-generation work.",
        breadcrumbs=[],
        anr_project_code="ANR-22-CE22-0016",
        anr_project_url="https://anr.fr/Projet-ANR-22-CE22-0016",
        anr_project_title="Machine learning And Matheuristics algorithms for Urban Transportation - MAMUT",
        anr_context=(
            "MAMUT is ANR-funded research project regrouping several French public laboratories and teams alongside private entities on the study of vehicle-routing problems in urban logistics. "
            "The project frames routing as a meeting point between Operation Research, Data Science, Applied Algorithmics and Artificial Intelligence "
            "and aims to advance resolution methods while pushing forward modern software and data management practices on experimental evaluation."
        ),
        facts=[
            ProjectFact(label="Funding call", value="CE22 - Transports et mobilites, constructions dans les territoires urbains et peri-urbains 2022"),
            ProjectFact(label="Coordinator", value="Marc Sevaux, Universite Bretagne Sud"),
            ProjectFact(label="Partners", value="CITI EA3720, Mapotempo, LAB-STICC IMT Atlantique, LAB-STICC Universite Bretagne Sud"),
            ProjectFact(label="ANR support", value="497,722 euros"),
            ProjectFact(label="Scientific period", value="2023 - 2026"),
            ProjectFact(label="Official record", value="ANR project page", href="https://anr.fr/Projet-ANR-22-CE22-0016"),
        ],
        research_threads=[
            ProjectNarrativeBlock(
                title="Shared project frame",
                body=(
                    "The ANR project aims to make urban vehicle-routing research more reusable: characterize problem classes, "
                    "design hybrid OR/AI solvers, and expose problems, instances, and algorithms through a collaborative platform. "
                    "This website fits that last objective by turning benchmark artifacts, provenance, and visualization into a browsable publication."
                ),
                tags=["open benchmark", "urban logistics", "collaborative platform"],
            ),
            ProjectNarrativeBlock(
                title="Onyr's benchmark thread",
                body=(
                    "Onyr's doctoral work focuses on the benchmark side: organizing CVRP and VRPTW families, preserving objective semantics, "
                    "tracking best-known solutions, and making instance artifacts inspectable and comparable. "
                    "The MAMUT-routing site is the public surface for that reproducibility work."
                ),
                tags=["benchmarks", "BKS", "provenance"],
            ),
            ProjectNarrativeBlock(
                title="A. Pichon's instance-generation thread",
                body=(
                    "A. Pichon's doctoral work complements it from the generation side: producing realistic OSM-backed instances and routes "
                    "that can stress the same solvers under urban geography, travel-time metrics, and time-window constraints. "
                    "The workbench connects this generation flow back to the benchmark catalog."
                ),
                tags=["instance generation", "OSM", "VRPTW"],
            ),
        ],
        collaboration_note=(
            "Together, these two doctoral tracks explain how this work came to be: the benchmark library needs realistic, documented inputs, "
            "and the generator needs a benchmark contract where generated instances can be stored, viewed, compared, and reused."
        ),
        related_pages=related_pages,
    )


def _project_page_source_path(output_repo_dir: Path, source: _ProjectPageSource) -> Path:
    if source.source == "AUTHORS.md":
        return output_repo_dir / "AUTHORS.md"
    return DEFAULT_PROJECT_PAGES_DIR / source.source


def _fallback_project_page_title(slug: str) -> str:
    return " ".join(part.upper() if part == "faq" else part.capitalize() for part in slug.split("-"))


def _markdown_inline_plain_text(value: str) -> str:
    value = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", value)
    value = re.sub(r"`([^`]+)`", r"\1", value)
    value = re.sub(r"\*\*([^*]+)\*\*", r"\1", value)
    value = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"\1", value)
    value = re.sub(r"(?<!_)_([^_]+)_(?!_)", r"\1", value)
    return re.sub(r"\s+", " ", value).strip()


def _extract_project_markdown_title(markdown: str, fallback: str) -> str:
    for line in markdown.splitlines():
        match = re.match(r"^#\s+(.+?)\s*$", line.strip())
        if match is not None:
            return _markdown_inline_plain_text(match.group(1))
    return fallback


def _extract_project_markdown_intro(markdown: str, fallback: str) -> str:
    lines = markdown.splitlines()
    h1_index = next((index for index, line in enumerate(lines) if re.match(r"^#\s+", line.strip())), -1)
    paragraph_lines: list[str] = []
    in_code_block = False

    for line in lines[h1_index + 1 :]:
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code_block = not in_code_block
            if paragraph_lines:
                break
            continue
        if in_code_block:
            continue
        if not stripped:
            if paragraph_lines:
                break
            continue
        if stripped.startswith("#") or stripped.startswith("- ") or stripped.startswith(">"):
            if paragraph_lines:
                break
            continue
        paragraph_lines.append(stripped)

    if not paragraph_lines:
        return fallback
    return _markdown_inline_plain_text(" ".join(paragraph_lines))


def _load_project_page_document(output_repo_dir: Path, source: _ProjectPageSource) -> _ProjectPageDocument:
    source_path = _project_page_source_path(output_repo_dir, source)
    fallback_title = _fallback_project_page_title(source.slug)
    if not source_path.is_file():
        markdown = f"# {fallback_title}\n\nThis project page is not available yet."
    else:
        markdown = source_path.read_text(encoding="utf-8").strip()
        if not markdown:
            markdown = f"# {fallback_title}\n\nThis project page is not available yet."

    title = _extract_project_markdown_title(markdown, fallback_title)
    return _ProjectPageDocument(
        route_path=source.route_path,
        title=title,
        subtitle=_extract_project_markdown_intro(markdown, title),
        markdown=markdown,
    )


def _load_project_page_documents(output_repo_dir: Path) -> list[_ProjectPageDocument]:
    return [_load_project_page_document(output_repo_dir, source) for source in PROJECT_PAGE_SOURCES]


def _build_project_text_page_payload(
    document: _ProjectPageDocument,
    generated_at: str,
    snapshot: SnapshotRef,
) -> ProjectTextPagePayload:
    return ProjectTextPagePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path=document.route_path,
        title=document.title,
        subtitle=document.subtitle,
        breadcrumbs=_build_breadcrumbs(
            ("project", "/project/"),
            (document.title, document.route_path),
        ),
        markdown=document.markdown,
    )


def _build_objective_related_routes(
    items: list[_ResolvedSiteInstance],
    objective_function: ObjectiveFunction,
) -> list[SubrouteEntry]:
    grouped_items: dict[tuple[ProblemType, BenchmarkName], list[_ResolvedSiteInstance]] = {}
    for item in items:
        grouped_items.setdefault((item.locator.problem_type, item.locator.benchmark_name), []).append(item)

    problem_order = {ProblemType.CVRP: 0, ProblemType.VRPTW: 1, ProblemType.TDVRPTW: 2, ProblemType.TDVRP: 3}
    benchmark_order = {
        BenchmarkName.SINTEF_2008: 0,
        BenchmarkName.DIMACS_2021: 1,
        BenchmarkName.ORTEC_2022: 2,
        BenchmarkName.PORYOS_2026: 3,
        BenchmarkName.MAMUT_2026: 4,
        BenchmarkName.DABIA_2013: 5,
        BenchmarkName.ARI_2018: 6,
        BenchmarkName.VU_2020: 7,
        BenchmarkName.RIFKI_2020: 8,
    }
    entries: list[SubrouteEntry] = []
    for problem_type, benchmark_name in sorted(
        grouped_items,
        key=lambda key: (
            problem_order.get(key[0], 99),
            benchmark_order.get(key[1], 99),
            key[0].value,
            key[1].value,
        ),
    ):
        family_items = grouped_items[(problem_type, benchmark_name)]
        matching_items = [
            item
            for item in family_items
            if any(entry.objective_function == objective_function for entry in item.bks_entries)
        ]
        if not matching_items:
            continue
        entries.append(
            SubrouteEntry(
                key=f"{problem_type.value}:{benchmark_name.value}:{objective_function.value}",
                label=f"{problem_type.value} / {benchmark_name.value}",
                route_path=_family_route_path(problem_type, benchmark_name),
                instance_count=len(matching_items),
                bks_count=sum(
                    1
                    for item in family_items
                    for entry in item.bks_entries
                    if entry.objective_function == objective_function
                ),
            )
        )
    return entries


def _build_objectives_page_payload(
    items: list[_ResolvedSiteInstance],
    generated_at: str,
    snapshot: SnapshotRef,
) -> ObjectivesPagePayload:
    explainers = [
        ObjectiveExplainer(
            objective_function=ObjectiveFunction.HIERARCHICAL_VEHICLE_COST,
            short_label="HVC",
            title="HierarchicalVehicleCost",
            description="Minimize the number of vehicles used. When two solutions use the same number of vehicles, the one with the lower total arc cost ranks first.",
            interpretation_notes=[
                "Under `binary64-exact-v1`, the checker breaks a fleet-size tie using the exact sum of the arc costs, even when the rounded totals look identical.",
            ],
            related_routes=_build_objective_related_routes(items, ObjectiveFunction.HIERARCHICAL_VEHICLE_COST),
        ),
        ObjectiveExplainer(
            objective_function=ObjectiveFunction.MONO_COST,
            short_label="MC",
            title="MonoCost",
            description="Minimize the sum of arc costs over all routes. A feasible solution that uses more vehicles can improve the incumbent if its total cost is lower.",
            interpretation_notes=[
                "The `binary64-exact-v1` profile sums the binary64 arc costs exactly. The BKS record stores that sum as a fraction and rounds it once for display.",
            ],
            related_routes=_build_objective_related_routes(items, ObjectiveFunction.MONO_COST),
        ),
        ObjectiveExplainer(
            objective_function=ObjectiveFunction.DURATION,
            short_label="DUR",
            title="Duration",
            description="Minimize the sum of route durations. Each route has its own depot departure time. Its duration runs from departure to return and includes travel, waiting and service.",
            interpretation_notes=[
                "The `td-binary64-exact-v1` profile interpolates the published arrival-time functions exactly. For each route, the certified BKS records the minimum duration and the earliest feasible departure that attains it.",
            ],
            related_routes=_build_objective_related_routes(items, ObjectiveFunction.DURATION),
        ),
        ObjectiveExplainer(
            objective_function=ObjectiveFunction.FLEET_COST_DURATION,
            short_label="FCD",
            title="FleetCostDuration",
            description="Minimize the sum of the minimum route durations plus a fixed cost for each vehicle used. The instance gives `fleet_fixed_cost` in the same unit as the durations.",
            interpretation_notes=[
                "Using one fewer vehicle improves the objective if the increase in total duration is smaller than the fixed cost saved.",
                "For example, Blauth2024 sets the fixed cost to 36,000,000 milliseconds per vehicle. Dividing the total cost in milliseconds by 180,000 gives the original dollar objective of $200 per vehicle plus $20 per working hour.",
            ],
            related_routes=_build_objective_related_routes(items, ObjectiveFunction.FLEET_COST_DURATION),
        ),
    ]
    return ObjectivesPagePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path="/objectives/",
        title="Objectives",
        breadcrumbs=[],
        explainers=explainers,
    )


def _build_history_detail_payload(
    snapshot_manifest: SiteSnapshotManifest,
    history_entry: SiteHistoryEntry,
    change_log: SnapshotChangeLog,
    generated_at: str,
    snapshot: SnapshotRef,
) -> HistoryDetailPayload:
    route_path = _history_detail_route_path(snapshot.snapshot_id)
    return HistoryDetailPayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path=route_path,
        title=f"Snapshot {snapshot.snapshot_id}",
        breadcrumbs=_build_breadcrumbs(("History", "/history/"), (snapshot.snapshot_id, route_path)),
        summary=history_entry.summary,
        counts=snapshot_manifest.counts,
        benchmark_index_path=snapshot_manifest.benchmark_index_path,
        history_path=snapshot_manifest.history_path,
        affected_problem_types=history_entry.affected_problem_types,
        affected_benchmark_names=history_entry.affected_benchmark_names,
        affected_objective_functions=history_entry.affected_objective_functions,
        change_log=change_log,
    )


SNAPSHOTS_DIR_NAME = "snapshots"


def _inventory_path(state_dir: Path, snapshot_id: str) -> Path:
    return state_dir / SNAPSHOTS_DIR_NAME / f"{snapshot_id}.inventory.json"


def routes_fingerprint(routes: list[list[int]]) -> str:
    """sha256 of the canonical route list (order-insensitive, like the BKS store)."""
    canonical = canonical_route_order([list(route) for route in routes])
    return hashlib.sha256(json.dumps(canonical, separators=(",", ":")).encode("ascii")).hexdigest()


def _build_inventory(resolved_items: list[_ResolvedSiteInstance]) -> dict:
    """Build the diff-source-of-truth inventory for the current snapshot.

    Besides the displayed values each BKS records ``routes_sha256`` and, when
    the BKS carries a ``metadata.repriced`` block, ``repriced_from`` (its
    previous cost): together they let the next diff tell a re-priced BKS
    (same routes, new checker contract) from an improvement.
    """
    instances: dict[str, dict] = {}
    for item in resolved_items:
        bks: dict[str, dict] = {}
        for entry in item.bks_entries:
            num_routes = (
                entry.validated_num_routes
                if entry.objective_function is ObjectiveFunction.HIERARCHICAL_VEHICLE_COST and entry.validated_num_routes is not None
                else entry.num_routes
            )
            record = {
                "cost": entry.cost,
                "num_routes": num_routes,
                "authors": entry.authors,
                "method": entry.method,
            }
            if entry.evaluation is not None:
                record["evaluation"] = entry.evaluation.model_dump(mode="json")
            if entry.routes_sha256 is not None:
                record["routes_sha256"] = entry.routes_sha256
            if entry.repriced is not None and entry.repriced.get("previous_cost") is not None:
                record["repriced_from"] = entry.repriced["previous_cost"]
            bks[entry.objective_function.value] = record
        metric_variant = item.locator.metric_variant.value if item.locator.metric_variant is not None else None
        instances[item.instance_id] = {
            "problem_type": item.locator.problem_type.value,
            "benchmark_name": item.locator.benchmark_name.value,
            "metric_variant": metric_variant,
            "place_slug": item.locator.place_slug,
            "num_customers": item.instance_summary.num_customers,
            "instance_name": item.display_name,
            "bks": bks,
        }
    return {"instances": instances}


def _save_inventory(state_dir: Path, snapshot_id: str, generated_at: str, inventory: dict, site_counts: SiteCounts | None = None) -> Path:
    payload = {
        "snapshot_id": snapshot_id,
        "generated_at": generated_at,
        "instances": inventory["instances"],
    }
    if site_counts is not None:
        # Persisted so a fresh release directory can rebuild this snapshot's
        # history-detail page (size_bucket_count is not derivable from the
        # instances alone).
        payload["counts"] = site_counts.model_dump(mode="json")
    path = _inventory_path(state_dir, snapshot_id)
    save_json_to_file(payload, path)
    return path


def _load_previous_inventory(
    state_dir: Path,
    existing_ledger: SiteHistoryLedger | None,
    current_snapshot_id: str,
) -> dict | None:
    """Load the inventory of the most recent snapshot that is NOT the current one.

    Returns None if no prior inventory file exists (treated as initial mode).
    """
    if existing_ledger is None:
        return None
    for entry in existing_ledger.entries:
        prior_id = entry.snapshot.snapshot_id
        if prior_id == current_snapshot_id:
            continue
        path = _inventory_path(state_dir, prior_id)
        if path.exists():
            payload = load_json_from_file(path)
            return {"instances": payload.get("instances", {})}
        # If the file is missing for some reason (manual cleanup), keep walking older entries.
    return None


def _instance_change_payload_from_inventory(
    instance_id: str,
    record: dict,
    kind: Literal["added", "removed"],
) -> InstanceChange:
    metric_variant_value = record.get("metric_variant")
    return InstanceChange(
        instance_id=instance_id,
        problem_type=ProblemType(record["problem_type"]),
        benchmark_name=BenchmarkName(record["benchmark_name"]),
        metric_variant=MetricVariant(metric_variant_value) if metric_variant_value else None,
        place_slug=record.get("place_slug"),
        num_customers=record["num_customers"],
        instance_name=record["instance_name"],
        kind=kind,
    )


def _bks_change_from_inventory(
    instance_id: str,
    record: dict,
    objective_function_value: str,
    *,
    kind: Literal["added", "removed", "improved", "regressed", "repriced", "reevaluated"],
    prev: BksValue | None,
    new: BksValue | None,
    cost_delta: int | float | None = None,
    cost_pct: float | None = None,
    routes_delta: int | None = None,
    routes_pct: float | None = None,
) -> BksChange:
    metric_variant_value = record.get("metric_variant")
    return BksChange(
        instance_id=instance_id,
        problem_type=ProblemType(record["problem_type"]),
        benchmark_name=BenchmarkName(record["benchmark_name"]),
        metric_variant=MetricVariant(metric_variant_value) if metric_variant_value else None,
        place_slug=record.get("place_slug"),
        num_customers=record["num_customers"],
        instance_name=record["instance_name"],
        objective_function=ObjectiveFunction(objective_function_value),
        kind=kind,
        prev=prev,
        new=new,
        cost_delta=cost_delta,
        cost_pct=cost_pct,
        routes_delta=routes_delta,
        routes_pct=routes_pct,
    )


def _bks_value_from_record(record: dict) -> BksValue:
    return BksValue(
        evaluation=record.get("evaluation"),
        cost=record.get("cost"),
        num_routes=record.get("num_routes"),
        authors=record.get("authors"),
        method=record.get("method"),
    )


#: Decimal places of the compact cost shown on catalogue rows and preview cards.
COMPACT_COST_DECIMALS = 2


def round_fraction_to_decimals(value: Fraction, decimals: int) -> str:
    """Round an exact value directly to the nearest multiple of 10**-decimals, ties to even.

    Integer arithmetic only: rounding the binary64 display of the value instead
    could change the last digit through double rounding. A result that rounds to
    zero is written without a sign.
    """
    if decimals < 0:
        raise ValueError("decimals must be non-negative")
    scaled = round(value * 10**decimals)  # Fraction.__round__ rounds half to even, exactly.
    sign = "-" if scaled < 0 else ""
    whole, fraction = divmod(abs(scaled), 10**decimals)
    return f"{sign}{whole}.{fraction:0{decimals}d}" if decimals else f"{sign}{whole}"


def compact_cost_display(evaluation: PublishedEvaluation | None) -> str | None:
    """The compact cost string of a BKS, or None when the site must show the full display instead.

    None when there is no exact value, when the exact value is an integer (shown
    without decimals) or when its binary64 display overflows.
    """
    if evaluation is None or evaluation.display_overflow or evaluation.authoritative_cost.denominator == "1":
        return None
    return round_fraction_to_decimals(evaluation.authoritative_cost.as_fraction(), COMPACT_COST_DECIMALS)


def _binary64_display(value: Fraction) -> float | None:
    try:
        return float(value)
    except OverflowError:
        return None


def _classify_bks_pair(
    objective_function_value: str,
    prev_record: dict,
    new_record: dict,
) -> tuple[
    Literal["improved", "regressed", "repriced", "reevaluated"] | None, int | float | None, float | None, int | None, float | None
]:
    """Return (kind, cost_delta, cost_pct, routes_delta, routes_pct) for a BKS pair.

    kind is None when the pair is exactly equal (no change). All deltas are
    new − prev so a negative delta == improvement when sense matches.

    A changed cost on unchanged routes is ``repriced``: the new BKS names the
    old cost in its ``repriced_from`` marker, or both inventories fingerprint
    the same routes. Exact comparisons only, no tolerance.
    """
    previous = _bks_value_from_record(prev_record)
    current = _bks_value_from_record(new_record)
    prev_routes, new_routes = previous.num_routes, current.num_routes
    prev_cost = previous.evaluation.authoritative_cost.as_fraction() if previous.evaluation else previous.cost
    new_cost = current.evaluation.authoritative_cost.as_fraction() if current.evaluation else current.cost
    prev_identity = previous.evaluation.identity if previous.evaluation else None
    new_identity = current.evaluation.identity if current.evaluation else None
    if prev_identity != new_identity:
        # Across arithmetic contracts or instance editions, the old and new keys cannot establish an improvement.
        return ("reevaluated", None, None, None, None)
    if prev_cost is None or new_cost is None:
        cost_delta = cost_pct = None
    else:
        difference = Fraction(new_cost) - Fraction(prev_cost)
        cost_delta = _binary64_display(difference)
        cost_pct = _binary64_display(difference * 100 / Fraction(prev_cost)) if prev_cost else None

    routes_delta: int | None
    if prev_routes is None or new_routes is None:
        routes_delta = None
        routes_pct = None
    else:
        routes_delta = new_routes - prev_routes
        routes_pct = (routes_delta / prev_routes * 100.0) if prev_routes not in (0, 0.0) else None

    if prev_cost is not None and new_cost is not None and new_cost != prev_cost:
        prev_fingerprint = prev_record.get("routes_sha256")
        new_fingerprint = new_record.get("routes_sha256")
        same_routes = prev_fingerprint is not None and prev_fingerprint == new_fingerprint
        routes_differ = prev_fingerprint is not None and new_fingerprint is not None and not same_routes
        marker = new_record.get("repriced_from")
        if same_routes or (not routes_differ and marker is not None and marker == prev_cost):
            return ("repriced", cost_delta, cost_pct, routes_delta, routes_pct)

    objective = ObjectiveFunction(objective_function_value)
    if objective is ObjectiveFunction.HIERARCHICAL_VEHICLE_COST:
        prev_key = (prev_routes if prev_routes is not None else 0, prev_cost if prev_cost is not None else 0)
        new_key = (new_routes if new_routes is not None else 0, new_cost if new_cost is not None else 0)
        if new_key == prev_key:
            return (None, cost_delta, cost_pct, routes_delta, routes_pct)
        kind = "improved" if new_key < prev_key else "regressed"
        return (kind, cost_delta, cost_pct, routes_delta, routes_pct)

    # MonoCost: compare cost only.
    if prev_cost is None or new_cost is None or new_cost == prev_cost:
        return (None, cost_delta, cost_pct, routes_delta, routes_pct)
    kind = "improved" if new_cost < prev_cost else "regressed"
    return (kind, cost_delta, cost_pct, routes_delta, routes_pct)


def _instance_sort_key(record: dict) -> tuple:
    return (
        record["problem_type"],
        record["benchmark_name"],
        record.get("metric_variant") or "",
        record.get("place_slug") or "",
        record["num_customers"],
        record["instance_name"],
    )


def _compute_change_log(
    prev_inventory: dict | None,
    new_inventory: dict,
) -> SnapshotChangeLog:
    is_initial = prev_inventory is None
    prev_instances: dict[str, dict] = (prev_inventory or {}).get("instances", {})
    new_instances: dict[str, dict] = new_inventory.get("instances", {})

    prev_families = {(rec["problem_type"], rec["benchmark_name"]) for rec in prev_instances.values()}
    new_families = {(rec["problem_type"], rec["benchmark_name"]) for rec in new_instances.values()}

    family_changes: list[FamilyChange] = []
    for problem_type_value, benchmark_name_value in sorted(new_families - prev_families):
        family_changes.append(
            FamilyChange(
                problem_type=ProblemType(problem_type_value),
                benchmark_name=BenchmarkName(benchmark_name_value),
                kind="added",
            )
        )
    for problem_type_value, benchmark_name_value in sorted(prev_families - new_families):
        family_changes.append(
            FamilyChange(
                problem_type=ProblemType(problem_type_value),
                benchmark_name=BenchmarkName(benchmark_name_value),
                kind="removed",
            )
        )

    instance_changes: list[InstanceChange] = []
    bks_changes: list[BksChange] = []

    added_instance_ids = sorted(set(new_instances) - set(prev_instances), key=lambda iid: _instance_sort_key(new_instances[iid]))
    removed_instance_ids = sorted(set(prev_instances) - set(new_instances), key=lambda iid: _instance_sort_key(prev_instances[iid]))
    common_instance_ids = sorted(set(new_instances) & set(prev_instances), key=lambda iid: _instance_sort_key(new_instances[iid]))

    for instance_id in added_instance_ids:
        record = new_instances[instance_id]
        instance_changes.append(_instance_change_payload_from_inventory(instance_id, record, "added"))
        for objective_value in sorted(record["bks"], key=lambda v: _objective_sort_key(ObjectiveFunction(v))):
            bks_value = _bks_value_from_record(record["bks"][objective_value])
            bks_changes.append(
                _bks_change_from_inventory(
                    instance_id,
                    record,
                    objective_value,
                    kind="added",
                    prev=None,
                    new=bks_value,
                )
            )

    for instance_id in removed_instance_ids:
        record = prev_instances[instance_id]
        instance_changes.append(_instance_change_payload_from_inventory(instance_id, record, "removed"))
        for objective_value in sorted(record["bks"], key=lambda v: _objective_sort_key(ObjectiveFunction(v))):
            bks_value = _bks_value_from_record(record["bks"][objective_value])
            bks_changes.append(
                _bks_change_from_inventory(
                    instance_id,
                    record,
                    objective_value,
                    kind="removed",
                    prev=bks_value,
                    new=None,
                )
            )

    for instance_id in common_instance_ids:
        prev_record = prev_instances[instance_id]
        new_record = new_instances[instance_id]
        prev_bks: dict = prev_record.get("bks", {})
        new_bks: dict = new_record.get("bks", {})

        for objective_value in sorted(set(new_bks) - set(prev_bks), key=lambda v: _objective_sort_key(ObjectiveFunction(v))):
            bks_changes.append(
                _bks_change_from_inventory(
                    instance_id,
                    new_record,
                    objective_value,
                    kind="added",
                    prev=None,
                    new=_bks_value_from_record(new_bks[objective_value]),
                )
            )
        for objective_value in sorted(set(prev_bks) - set(new_bks), key=lambda v: _objective_sort_key(ObjectiveFunction(v))):
            bks_changes.append(
                _bks_change_from_inventory(
                    instance_id,
                    new_record,  # use the still-existing instance record for locator info
                    objective_value,
                    kind="removed",
                    prev=_bks_value_from_record(prev_bks[objective_value]),
                    new=None,
                )
            )
        for objective_value in sorted(set(prev_bks) & set(new_bks), key=lambda v: _objective_sort_key(ObjectiveFunction(v))):
            kind, cost_delta, cost_pct, routes_delta, routes_pct = _classify_bks_pair(
                objective_value, prev_bks[objective_value], new_bks[objective_value]
            )
            if kind is None:
                continue
            bks_changes.append(
                _bks_change_from_inventory(
                    instance_id,
                    new_record,
                    objective_value,
                    kind=kind,
                    prev=_bks_value_from_record(prev_bks[objective_value]),
                    new=_bks_value_from_record(new_bks[objective_value]),
                    cost_delta=cost_delta,
                    cost_pct=cost_pct,
                    routes_delta=routes_delta,
                    routes_pct=routes_pct,
                )
            )

    counts = ChangeCounts(
        families_added=sum(1 for c in family_changes if c.kind == "added"),
        families_removed=sum(1 for c in family_changes if c.kind == "removed"),
        instances_added=sum(1 for c in instance_changes if c.kind == "added"),
        instances_removed=sum(1 for c in instance_changes if c.kind == "removed"),
        bks_added=sum(1 for c in bks_changes if c.kind == "added"),
        bks_removed=sum(1 for c in bks_changes if c.kind == "removed"),
        bks_improved=sum(1 for c in bks_changes if c.kind == "improved"),
        bks_regressed=sum(1 for c in bks_changes if c.kind == "regressed"),
        bks_repriced=sum(1 for c in bks_changes if c.kind == "repriced"),
        bks_reevaluated=sum(1 for c in bks_changes if c.kind == "reevaluated"),
    )

    return SnapshotChangeLog(
        is_initial=is_initial,
        counts=counts,
        family_changes=family_changes,
        instance_changes=instance_changes,
        bks_changes=bks_changes,
    )


def _affected_scope_from_change_log(
    change_log: SnapshotChangeLog,
) -> tuple[list[ProblemType], list[BenchmarkName], list[ObjectiveFunction]]:
    """Derive the affected problem-type/family/objective tags from actual changes only.

    A snapshot that changed nothing gets empty tag lists, so history cards no
    longer advertise the full catalog scope on no-op republications.
    """
    changes = [*change_log.family_changes, *change_log.instance_changes, *change_log.bks_changes]
    problem_types = sorted({change.problem_type for change in changes}, key=_problem_type_sort_key)
    benchmark_names = sorted({change.benchmark_name for change in changes}, key=_benchmark_name_sort_key)
    objective_functions = sorted(
        {change.objective_function for change in change_log.bks_changes},
        key=_objective_sort_key,
    )
    return problem_types, benchmark_names, objective_functions


def _refresh_history_entry_scopes(
    entries: list[SiteHistoryEntry],
    state_dir: Path,
    site_output: Path,
    payload_root_dir: str | Path,
) -> None:
    """Recompute affected scopes for carried-forward ledger entries from stored inventories.

    Older ledger entries were written with catalog-wide affected lists; this
    self-heals them (and their persisted history-detail payloads) on every
    build, for entries whose snapshot inventories are still on disk.
    """
    for index, entry in enumerate(entries):
        inventory_file = _inventory_path(state_dir, entry.snapshot.snapshot_id)
        if not inventory_file.exists():
            continue
        inventory_document = load_json_from_file(inventory_file)
        inventory = {"instances": inventory_document.get("instances", {})}
        prev_inventory: dict | None = None
        for older in entries[index + 1 :]:
            older_file = _inventory_path(state_dir, older.snapshot.snapshot_id)
            if older_file.exists():
                prev_inventory = {"instances": load_json_from_file(older_file).get("instances", {})}
                break
        change_log = _compute_change_log(prev_inventory, inventory)
        problem_types, benchmark_names, objective_functions = _affected_scope_from_change_log(change_log)
        entry.affected_problem_types = problem_types
        entry.affected_benchmark_names = benchmark_names
        entry.affected_objective_functions = objective_functions
        entry.change_counts = change_log.counts

        detail_path = _history_detail_payload_path(site_output, entry.snapshot.snapshot_id, payload_root_dir)
        if detail_path.exists():
            detail_payload = load_json_from_file(detail_path)
            detail_payload["schema_version"] = SITE_PAYLOAD_SCHEMA_VERSION
            detail_payload["change_log"] = change_log.model_dump(mode="json")
            detail_payload["affected_problem_types"] = [value.value for value in problem_types]
            detail_payload["affected_benchmark_names"] = [value.value for value in benchmark_names]
            detail_payload["affected_objective_functions"] = [value.value for value in objective_functions]
            save_json_to_file(detail_payload, detail_path)
        elif isinstance(inventory_document.get("counts"), dict):
            # Fresh release directories (mirror builds) start without the
            # persisted detail payloads of carried-forward entries; rebuild
            # them from the stored inventory so every ledger entry keeps a
            # working detail page.
            payload_root = Path(payload_root_dir)
            manifest = SiteSnapshotManifest(
                generated_at=str(inventory_document.get("generated_at") or entry.snapshot.published_at),
                snapshot=entry.snapshot,
                schema_version=SITE_PAYLOAD_SCHEMA_VERSION,
                summary=entry.summary,
                counts=SiteCounts.model_validate(inventory_document["counts"]),
                benchmark_index_path=f"/{(payload_root / 'benchmarks' / 'index.json').as_posix()}",
                history_path="/site/history.json",
                history_detail_path=f"/{(payload_root / 'history' / entry.snapshot.snapshot_id / 'index.json').as_posix()}",
            )
            detail_payload_model = _build_history_detail_payload(
                manifest,
                entry,
                change_log,
                manifest.generated_at,
                entry.snapshot,
            )
            save_json_to_file(detail_payload_model.model_dump(mode="json"), detail_path)


def _build_problem_index(
    items: list[_ResolvedSiteInstance],
    problem_type: ProblemType,
    generated_at: str,
    snapshot: SnapshotRef,
    family_context_sections: dict[tuple[ProblemType, BenchmarkName], _FamilyContextSection] | None = None,
) -> ProblemIndexPayload:
    family_context_sections = family_context_sections or {}
    problem_items = [item for item in items if item.locator.problem_type == problem_type]
    family_cards: list[FamilySummaryCard] = []
    for benchmark_name in _sorted_benchmark_names(problem_items):
        family_items = [item for item in problem_items if item.locator.benchmark_name == benchmark_name]
        variants = sorted(
            {item.locator.metric_variant for item in family_items if item.locator.metric_variant is not None},
            key=_metric_variant_sort_key,
        )
        objectives = sorted(
            {entry.objective_function for item in family_items for entry in item.bks_entries},
            key=_objective_sort_key,
        )
        context_section = family_context_sections.get((problem_type, benchmark_name))
        customer_counts = [item.instance_summary.num_customers for item in family_items]
        family_cards.append(
            FamilySummaryCard(
                benchmark_name=benchmark_name,
                route_path=_family_route_path(problem_type, benchmark_name),
                context_route_path=(
                    _family_context_route_path(problem_type, benchmark_name) if context_section is not None else None
                ),
                context_summary=(
                    _context_summary_from_markdown(context_section.markdown) or None
                    if context_section is not None
                    else None
                ),
                metric_variants=variants,
                instance_count=len(family_items),
                bks_count=sum(len(item.bks_entries) for item in family_items),
                min_customers=min(customer_counts, default=None),
                max_customers=max(customer_counts, default=None),
                supported_objective_functions=objectives,
            )
        )

    return ProblemIndexPayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path=_problem_route_path(problem_type),
        title=problem_type.value,
        breadcrumbs=_build_breadcrumbs(("benchmarks", "/benchmarks/"), (problem_type.value, _problem_route_path(problem_type))),
        problem_type=problem_type,
        summary=_build_catalog_summary(problem_items),
        families=family_cards,
    )


def _build_catalog_index(
    *,
    payload_kind: SitePayloadKind,
    route_path: str,
    title: str,
    breadcrumbs: list[BreadcrumbItem],
    items: list[_ResolvedSiteInstance],
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    metric_variant: MetricVariant | None,
    place_slug: str | None,
    size_bucket: str | None,
    variant_routes: list[SubrouteEntry],
    place_routes: list[SubrouteEntry],
    size_routes: list[SubrouteEntry],
    generated_at: str,
    snapshot: SnapshotRef,
    description: str | None = None,
    context_route_path: str | None = None,
    context_summary: str | None = None,
    subset: str | None = None,
    subset_routes: list[SubrouteEntry] | None = None,
) -> CatalogIndexPayload:
    return CatalogIndexPayload(
        payload_kind=payload_kind,
        generated_at=generated_at,
        snapshot=snapshot,
        route_path=route_path,
        title=title,
        description=description,
        context_route_path=context_route_path,
        context_summary=context_summary,
        breadcrumbs=breadcrumbs,
        problem_type=problem_type,
        benchmark_name=benchmark_name,
        metric_variant=metric_variant,
        place_slug=place_slug,
        size_bucket=size_bucket,
        subset=subset,
        summary=_build_catalog_summary(items),
        filter_facets=_build_filter_facets(items),
        variant_routes=variant_routes,
        place_routes=place_routes,
        size_routes=size_routes,
        subset_routes=subset_routes or [],
        items=[
            _build_instance_list_item(item)
            for item in sorted(items, key=lambda current: (current.instance_summary.num_customers, current.display_name))
        ],
    )


def _build_family_context_page_payload(
    *,
    output_repo_dir: Path,
    problem_type: ProblemType,
    benchmark_name: BenchmarkName,
    context_section: _FamilyContextSection,
    generated_at: str,
    snapshot: SnapshotRef,
) -> FamilyContextPagePayload:
    route_path = _family_context_route_path(problem_type, benchmark_name)
    family_route_path = _family_route_path(problem_type, benchmark_name)
    license_section = _load_family_license_section(output_repo_dir, problem_type, benchmark_name)
    return FamilyContextPagePayload(
        generated_at=generated_at,
        snapshot=snapshot,
        route_path=route_path,
        title=f"{context_section.title} Context",
        breadcrumbs=_build_breadcrumbs(
            ("benchmarks", "/benchmarks/"),
            (problem_type.value, _problem_route_path(problem_type)),
            (benchmark_name.value, family_route_path),
            ("context", route_path),
        ),
        problem_type=problem_type,
        benchmark_name=benchmark_name,
        markdown=context_section.markdown,
        family_route_path=family_route_path,
        license_spdx_id=license_section.spdx_id,
        license_markdown=license_section.markdown,
    )


def resolve_site_build_jobs(jobs: str | int, item_count: int | None = None) -> int:
    if isinstance(jobs, str):
        if jobs == "auto":
            resolved = max(1, (os.cpu_count() or 1) - 2)
        else:
            try:
                resolved = int(jobs)
            except ValueError as exc:
                raise ValueError("--jobs must be 'auto' or an integer >= 1") from exc
    else:
        resolved = int(jobs)
    if resolved < 1:
        raise ValueError("--jobs must be 'auto' or an integer >= 1")
    if item_count is not None:
        return min(resolved, max(1, item_count))
    return resolved


def _paths_for_summary(site_output: Path, paths: list[Path]) -> list[str]:
    values: list[str] = []
    for path in paths:
        try:
            values.append(path.relative_to(site_output).as_posix())
        except ValueError:
            values.append(path.as_posix())
    return sorted(values)


#: Upper bound on how many instances one pool task resolves. A Poryos2026 base
#: has 18 variants sharing a geo sidecar; handing all 18 to one worker would
#: leave a long tail at the end of the run, so groups are capped and split -- but
#: never across a shared ATF sidecar, which is the expensive thing to share.
_MAX_SCHEDULE_GROUP = 6

#: Problem types whose instances carry an ATF sidecar shared with a twin.
_TD_PROBLEM_TYPES = frozenset({ProblemType.TDVRP, ProblemType.TDVRPTW})


def _atf_group_key(item: DiscoveredBenchmarkInstance) -> str:
    """Identity of the ATF sidecar an instance uses, derived from its path.

    A TDVRPTW instance and its TDVRP twin sit at the same path but for the
    problem-type segment, and their arrival-time functions are byte-identical
    (verified across this repository: every twin pair shares an ``atf_sha256``).
    Dropping that one segment is what distinguishes a twin from a same-named
    instance in another size bucket -- ``C101.vrp.json`` exists once per bucket,
    and those do *not* share a sidecar.
    """
    parts = item.instance_path.as_posix().split("/")
    problem_segment = item.problem_type.value
    for position, part in enumerate(parts):
        if part == problem_segment:
            del parts[position]
            break
    return "/".join(parts)


def _schedule_key(item: DiscoveredBenchmarkInstance) -> tuple[object, ...]:
    """Which instances are worth resolving in the same worker.

    Purely path-derived, and a scheduling hint only: the memos it feeds are
    keyed on real identities (an ``atf_sha256``, a resolved sidecar path), so a
    wrong guess costs a cache miss and never a wrong answer.
    """
    base = getattr(item, "base_instance_name", None)
    place = getattr(item, "place_slug", None)
    if base is not None and place is not None:
        # Collection: every variant of a base shares one geo sidecar.
        return ("base", str(item.benchmark_name), str(place), str(base))
    if item.problem_type in _TD_PROBLEM_TYPES:
        return ("td", _atf_group_key(item))
    return ("solo", item.instance_path.as_posix())


def _schedule_groups(
    discovered_instances: list[DiscoveredBenchmarkInstance],
) -> list[list[tuple[int, DiscoveredBenchmarkInstance]]]:
    """Partition instances into pool tasks that share their sidecars.

    Indices are carried through so results land back in discovery order however
    the groups complete.
    """
    ordered = sorted(
        enumerate(discovered_instances),
        key=lambda pair: (
            _schedule_key(pair[1]),
            _atf_group_key(pair[1]),
            pair[1].instance_path.as_posix(),
        ),
    )
    groups: list[list[tuple[int, DiscoveredBenchmarkInstance]]] = []
    current: list[tuple[int, DiscoveredBenchmarkInstance]] = []
    current_key: tuple[object, ...] | None = None
    for index, item in ordered:
        key = _schedule_key(item)
        if current and key != current_key:
            groups.append(current)
            current = []
        elif (
            len(current) >= _MAX_SCHEDULE_GROUP
            and _atf_group_key(item) != _atf_group_key(current[-1][1])
        ):
            # At the cap, but only break where no ATF sidecar spans the seam.
            groups.append(current)
            current = []
        current.append((index, item))
        current_key = key
    if current:
        groups.append(current)
    return groups


def _resolve_instance_group(
    output_repo_dir: Path,
    group: list[tuple[int, DiscoveredBenchmarkInstance]],
    atf_cache_dir: Path | None = None,
    route_geometry_cache_dir: Path | None = None,
    curve_output_root: Path | None = None,
) -> list[tuple[int, _ResolvedSiteInstance | None, str | None]]:
    """Resolve one scheduling group, isolating per-instance failures.

    A failing instance is reported as a preformatted message rather than raised,
    so one bad instance never costs the rest of its group -- the same
    skip-and-warn contract the per-instance dispatch had.
    """
    _reset_resolution_memos()
    try:
        results: list[tuple[int, _ResolvedSiteInstance | None, str | None]] = []
        for index, item in group:
            try:
                resolved = _resolve_instance(output_repo_dir, item, atf_cache_dir, route_geometry_cache_dir)
                if curve_output_root is not None:
                    # Publish here so the worker returns only the links and the parent never holds every route's knots.
                    curve_paths = {entry.objective_function: entry.route_functions_path for entry in resolved.bks_entries}
                    for curve in resolved.td_route_functions:
                        path = curve_output_root / curve_paths[curve.objective_function].lstrip("/")
                        if curve.curve_profile == TD_PROFILE:
                            path.parent.mkdir(parents=True, exist_ok=True)
                            temporary = path.with_suffix(f".{os.getpid()}.partial")
                            try:
                                temporary.write_bytes(curve.model_dump_json().encode())
                                temporary.replace(path)
                            finally:
                                temporary.unlink(missing_ok=True)
                        else:
                            save_json_to_file(curve.model_dump(mode="json"), path)
                    resolved.td_route_functions.clear()
                results.append((index, resolved, None))
            except Exception as exc:  # noqa: BLE001 - reported per instance by the caller
                results.append((index, None, f"{type(exc).__name__}: {exc}"))
        return results
    finally:
        # Pooled workers outlive tasks; hold nothing between groups.
        _reset_resolution_memos()


def _resolve_instances(
    output_repo: Path,
    discovered_instances,
    *,
    jobs: str | int,
    reporter: ProgressReporter | None = None,
    atf_cache_dir: Path | None = None,
    route_geometry_cache_dir: Path | None = None,
    curve_output_root: Path | None = None,
) -> list[_ResolvedSiteInstance]:
    resolved_jobs = resolve_site_build_jobs(jobs, len(discovered_instances))
    if reporter is not None:
        reporter.phase(
            "resolving instances",
            instances=len(discovered_instances),
            jobs=resolved_jobs,
        )
    if not discovered_instances:
        return []

    resolved_items: list[_ResolvedSiteInstance | None] = [None] * len(discovered_instances)
    failures: list[tuple[str, str]] = []

    def record_failure(item, error: str) -> None:
        identifier = getattr(item, "instance_id", None) or getattr(item, "instance_name", None) or str(getattr(item, "instance_path", item))
        failures.append((str(identifier), error))

    groups = _schedule_groups(discovered_instances)
    with (reporter.task("resolve instances", len(discovered_instances)) if reporter else _NullProgressTask()) as task:
        def absorb(group, results: list[tuple[int, _ResolvedSiteInstance | None, str | None]]) -> None:
            by_index = {index: item for index, item in group}
            for index, resolved, error in results:
                if error is None:
                    resolved_items[index] = resolved
                else:
                    record_failure(by_index[index], error)
                task.update(detail=getattr(by_index[index], "instance_name", None))

        if resolved_jobs == 1:
            for group in groups:
                absorb(group, _resolve_instance_group(output_repo, group, atf_cache_dir, route_geometry_cache_dir, curve_output_root))
        else:
            with ProcessPoolExecutor(max_workers=resolved_jobs) as executor:
                futures = {
                    executor.submit(_resolve_instance_group, output_repo, group, atf_cache_dir, route_geometry_cache_dir, curve_output_root): group
                    for group in groups
                }
                for future in as_completed(futures):
                    group = futures[future]
                    try:
                        results = future.result()
                    except Exception as exc:
                        # The task itself died (a broken pool, an unpicklable
                        # result): report every instance it carried, as the
                        # per-instance dispatch did.
                        error = f"{type(exc).__name__}: {exc}"
                        results = [(index, None, error) for index, _ in group]
                    absorb(group, results)
    if failures:
        if reporter is not None:
            for identifier, error in failures:
                reporter.phase("instance resolution failed (skipped)", instance=identifier, error=error)
            reporter.phase("instances skipped due to resolution errors", skipped=len(failures), resolved=len(discovered_instances) - len(failures))
        else:
            details = "; ".join(f"{identifier}: {error}" for identifier, error in failures[:5])
            warnings.warn(f"Skipped {len(failures)} instance(s) that failed to resolve: {details}", stacklevel=2)
    return [item for item in resolved_items if item is not None]


class _NullProgressTask:
    def __enter__(self) -> "_NullProgressTask":
        return self

    def __exit__(self, *args) -> None:
        return None

    def update(self, *args, **kwargs) -> None:
        return None


def _load_site_history_ledger(path: Path) -> SiteHistoryLedger:
    """Load persisted history while canonicalizing benchmark names retired by renames."""
    payload = load_json_from_file(path)
    for entry in payload.get("entries", []):
        affected_names = entry.get("affected_benchmark_names")
        if isinstance(affected_names, list):
            entry["affected_benchmark_names"] = [
                _normalize_benchmark_name(value).value for value in affected_names
            ]
    return SiteHistoryLedger(**payload)


def generate_site_payloads(
    output_repo_dir: str | Path,
    *,
    source_commit: str,
    published_at: str | None = None,
    snapshot_id: str | None = None,
    history_summary: str = "Generated site payload snapshot.",
    source_branch: str | None = None,
    schema_version: str = SITE_PAYLOAD_SCHEMA_VERSION,
    payload_root_dir: str | Path = DEFAULT_SITE_PAYLOAD_ROOT_DIR,
    site_output_dir: str | Path | None = None,
    state_dir: str | Path | None = None,
    reporter: ProgressReporter | None = None,
    jobs: str | int = 1,
    list_files: bool = False,
    family_context_report_path: str | Path | None = None,
) -> SitePayloadGenerationSummary:
    output_repo = Path(output_repo_dir)
    roots = PublishRoots.resolve(output_repo, site_output_dir, state_dir)
    site_output = roots.site_output
    payload_root = Path(payload_root_dir)
    if payload_root.is_absolute():
        raise ValueError(f"Site payload root must be repository-relative, got: {payload_root}")
    benchmarks_root = output_repo / "benchmarks"
    if not benchmarks_root.exists():
        raise FileNotFoundError(f"Benchmark root does not exist: {benchmarks_root}")

    migrate_legacy_state(roots)
    if not roots.in_place:
        # Staging outputs must ship the caches their payloads reference.
        # Seed them read-only from the active published tree; the live dist
        # is never written during a staging build.
        for cache_name in ("atf-cache", "route-geometry-cache"):
            hardlink_tree(roots.active_dist / cache_name, site_output / cache_name)

    if reporter is not None:
        reporter.phase("discovering benchmark instances", root=benchmarks_root)
    generated_at = _now_utc_iso()
    published_at_value = published_at or generated_at
    snapshot_id_value = snapshot_id or _infer_snapshot_id(published_at_value, source_commit)
    snapshot = SnapshotRef(
        snapshot_id=snapshot_id_value,
        published_at=published_at_value,
        source_commit=source_commit,
        source_branch=source_branch,
    )

    discovered_instances_with_aliases = discover_benchmark_instances(benchmarks_root=benchmarks_root)
    discovered_instances = _deduplicate_discovered_instances(discovered_instances_with_aliases, benchmarks_root)
    duplicate_count = len(discovered_instances_with_aliases) - len(discovered_instances)
    if duplicate_count:
        message = (
            f"Ignored {duplicate_count} duplicate benchmark instance path(s) from overlapping "
            "retired/current family checkouts."
        )
        if reporter is not None:
            reporter.phase(message, instances=len(discovered_instances))
        else:
            warnings.warn(message, stacklevel=2)
    if reporter is not None:
        reporter.phase("discovered benchmark instances", instances=len(discovered_instances))
    resolved_items = _resolve_instances(
        output_repo,
        discovered_instances,
        jobs=jobs,
        reporter=reporter,
        atf_cache_dir=roots.atf_cache_dir,
        route_geometry_cache_dir=roots.route_geometry_publish_dir,
        curve_output_root=site_output / payload_root,
    )
    family_context_sections = _load_family_context_sections(output_repo, family_context_report_path)

    site_counts = SiteCounts(
        problem_count=len({item.locator.problem_type for item in resolved_items}),
        family_count=len({(item.locator.problem_type, item.locator.benchmark_name) for item in resolved_items}),
        variant_count=len({(item.locator.problem_type, item.locator.benchmark_name, item.locator.metric_variant) for item in resolved_items if item.locator.metric_variant is not None}),
        place_count=len({item.locator.place_slug for item in resolved_items if item.locator.place_slug}),
        size_bucket_count=len({(item.locator.problem_type, item.locator.benchmark_name, item.locator.metric_variant, item.locator.place_slug, item.locator.size_bucket) for item in resolved_items}),
        instance_count=len(resolved_items),
        bks_count=sum(len(item.bks_entries) for item in resolved_items),
    )

    written_paths: list[Path] = []

    if reporter is not None:
        reporter.phase("building snapshot history")
    current_inventory = _build_inventory(resolved_items)
    ledger_state_path = roots.history_path
    if ledger_state_path.exists():
        existing_ledger: SiteHistoryLedger | None = _load_site_history_ledger(ledger_state_path)
    else:
        existing_ledger = None
    prev_inventory = _load_previous_inventory(roots.state_dir, existing_ledger, snapshot.snapshot_id)
    change_log = _compute_change_log(prev_inventory, current_inventory)
    inventory_path = _save_inventory(roots.state_dir, snapshot.snapshot_id, generated_at, current_inventory, site_counts=site_counts)
    written_paths.append(inventory_path)

    snapshot_manifest = SiteSnapshotManifest(
        generated_at=generated_at,
        snapshot=snapshot,
        schema_version=schema_version,
        summary=history_summary,
        counts=site_counts,
        benchmark_index_path=f"/{(payload_root / 'benchmarks' / 'index.json').as_posix()}",
        history_path="/site/history.json",
        history_detail_path=f"/{(payload_root / 'history' / snapshot.snapshot_id / 'index.json').as_posix()}",
    )
    snapshot_path = site_output / "site" / "snapshot.json"
    save_json_to_file(snapshot_manifest.model_dump(mode="json"), snapshot_path)
    written_paths.append(snapshot_path)

    affected_problem_types, affected_benchmark_names, affected_objective_functions = _affected_scope_from_change_log(change_log)
    history_entry = SiteHistoryEntry(
        snapshot=snapshot,
        summary=history_summary,
        detail_route_path=_history_detail_route_path(snapshot.snapshot_id),
        affected_problem_types=affected_problem_types,
        affected_benchmark_names=affected_benchmark_names,
        affected_objective_functions=affected_objective_functions,
        change_counts=change_log.counts,
    )
    if existing_ledger is not None:
        entries = [entry for entry in existing_ledger.entries if entry.snapshot.snapshot_id != snapshot.snapshot_id]
    else:
        entries = []
    entries.insert(0, history_entry)
    _refresh_history_entry_scopes(entries[1:], roots.state_dir, site_output, payload_root)
    history_ledger = SiteHistoryLedger(
        generated_at=generated_at,
        snapshot=snapshot,
        schema_version=schema_version,
        current_snapshot_id=snapshot.snapshot_id,
        entries=entries,
    )
    ledger_payload = history_ledger.model_dump(mode="json")
    # Authoritative copy in the persistent state dir; the site output gets a
    # served projection so fresh release directories keep the full ledger.
    save_json_to_file(ledger_payload, ledger_state_path)
    history_path = site_output / "site" / "history.json"
    save_json_to_file(ledger_payload, history_path)
    written_paths.append(history_path)
    history_payload_path = site_output / payload_root / "history" / "index.json"
    save_json_to_file(ledger_payload, history_payload_path)
    written_paths.append(history_payload_path)

    history_detail_path = _history_detail_payload_path(site_output, snapshot.snapshot_id, payload_root)
    history_detail_payload = _build_history_detail_payload(
        snapshot_manifest,
        history_entry,
        change_log,
        generated_at,
        snapshot,
    )
    save_json_to_file(history_detail_payload.model_dump(mode="json"), history_detail_path)
    written_paths.append(history_detail_path)

    root_payload = _build_root_benchmarks_index(resolved_items, generated_at, snapshot)

    written_paths.extend(write_catalog_shards(root_payload.model_dump(mode="json"), site_output / payload_root))

    home_preview_bundle = _build_home_preview_bundle(resolved_items, output_repo, generated_at, snapshot)
    bundle_relative = (payload_root / HOME_PREVIEW_BUNDLE_FILENAME).as_posix()
    bundle_path = site_output / bundle_relative
    save_json_to_file(home_preview_bundle.model_dump(mode="json"), bundle_path)
    written_paths.append(bundle_path)

    home_payload = _build_home_page_payload(
        site_counts,
        root_payload,
        generated_at,
        snapshot,
        history_summary,
        home_preview_bundle_href=bundle_relative,
    )
    static_payloads: list[tuple[str, BaseModel]] = []
    static_payloads.append((home_payload.route_path, home_payload))
    project_documents = _load_project_page_documents(output_repo)
    project_payload = _build_project_page_payload(project_documents, generated_at, snapshot)
    static_payloads.append((project_payload.route_path, project_payload))
    for document in project_documents:
        project_text_payload = _build_project_text_page_payload(document, generated_at, snapshot)
        static_payloads.append((project_text_payload.route_path, project_text_payload))
    objectives_payload = _build_objectives_page_payload(resolved_items, generated_at, snapshot)
    static_payloads.append((objectives_payload.route_path, objectives_payload))
    static_payloads.append((root_payload.route_path, root_payload))

    if reporter is not None:
        reporter.phase("writing catalog payloads")
    for route_path, payload in static_payloads:
        written_paths.append(_write_payload(site_output, route_path, payload, payload_root))

    benchmark_pages_written = 1
    instance_pages_written = 0

    for problem_type in _sorted_problem_types(resolved_items):
        problem_payload = _build_problem_index(
            resolved_items,
            problem_type,
            generated_at,
            snapshot,
            family_context_sections,
        )
        written_paths.append(_write_payload(site_output, problem_payload.route_path, problem_payload, payload_root))
        benchmark_pages_written += 1

        problem_items = [item for item in resolved_items if item.locator.problem_type == problem_type]
        for benchmark_name in _sorted_benchmark_names(problem_items):
            family_items = [item for item in problem_items if item.locator.benchmark_name == benchmark_name]
            metric_variants = sorted(
                {item.locator.metric_variant for item in family_items if item.locator.metric_variant is not None},
                key=_metric_variant_sort_key,
            )
            family_subsets = sorted(
                {item.locator.subset for item in family_items if item.locator.subset is not None}
            )

            family_variant_groups = {
                variant.value: [item for item in family_items if item.locator.metric_variant == variant]
                for variant in metric_variants
            }
            family_subset_groups = {
                subset: [item for item in family_items if item.locator.subset == subset]
                for subset in family_subsets
            }
            family_size_groups = {
                size_bucket: [item for item in family_items if item.locator.size_bucket == size_bucket]
                for size_bucket in sorted({item.locator.size_bucket for item in family_items})
            }
            context_section = family_context_sections.get((problem_type, benchmark_name))
            context_route_path = (
                _family_context_route_path(problem_type, benchmark_name)
                if context_section is not None
                else None
            )
            context_summary = (
                _context_summary_from_markdown(context_section.markdown)
                if context_section is not None
                else None
            )
            family_payload = _build_catalog_index(
                payload_kind=SitePayloadKind.FAMILY_INDEX,
                route_path=_family_route_path(problem_type, benchmark_name),
                title=f"{benchmark_name.value} ({problem_type.value})",
                breadcrumbs=_build_breadcrumbs(
                    ("benchmarks", "/benchmarks/"),
                    (problem_type.value, _problem_route_path(problem_type)),
                    (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                ),
                items=family_items,
                problem_type=problem_type,
                benchmark_name=benchmark_name,
                metric_variant=None,
                place_slug=None,
                size_bucket=None,
                variant_routes=_make_subroute_entries(
                    family_variant_groups,
                    lambda key: _variant_route_path(problem_type, benchmark_name, MetricVariant(key)),
                ),
                place_routes=[],
                # Size shortcuts at the family level only when neither metric
                # variants nor subsets partition the family further; otherwise
                # users drill down through the partitioning facet first.
                size_routes=_make_subroute_entries(
                    family_size_groups,
                    lambda key: _size_route_path(problem_type, benchmark_name, key),
                ) if not metric_variants and not family_subsets else [],
                subset_routes=_make_subroute_entries(
                    family_subset_groups,
                    lambda key: _subset_route_path(problem_type, benchmark_name, key),
                ),
                generated_at=generated_at,
                snapshot=snapshot,
                context_route_path=context_route_path,
                context_summary=context_summary,
            )
            written_paths.append(_write_payload(site_output, family_payload.route_path, family_payload, payload_root))
            benchmark_pages_written += 1

            if context_section is not None:
                context_payload = _build_family_context_page_payload(
                    output_repo_dir=output_repo,
                    problem_type=problem_type,
                    benchmark_name=benchmark_name,
                    context_section=context_section,
                    generated_at=generated_at,
                    snapshot=snapshot,
                )
                written_paths.append(_write_payload(site_output, context_payload.route_path, context_payload, payload_root))
                benchmark_pages_written += 1

            # Size pages directly under the family, only when no further partitioning.
            for size_bucket, size_items in family_size_groups.items():
                if metric_variants or family_subsets:
                    continue
                size_payload = _build_catalog_index(
                    payload_kind=SitePayloadKind.SIZE_INDEX,
                    route_path=_size_route_path(problem_type, benchmark_name, size_bucket),
                    title=f"{benchmark_name.value} {size_bucket}",
                    breadcrumbs=_build_breadcrumbs(
                        ("benchmarks", "/benchmarks/"),
                        (problem_type.value, _problem_route_path(problem_type)),
                        (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                        (size_bucket, _size_route_path(problem_type, benchmark_name, size_bucket)),
                    ),
                    items=size_items,
                    problem_type=problem_type,
                    benchmark_name=benchmark_name,
                    metric_variant=None,
                    place_slug=None,
                    size_bucket=size_bucket,
                    variant_routes=[],
                    place_routes=[],
                    size_routes=[],
                    generated_at=generated_at,
                    snapshot=snapshot,
                    context_route_path=context_route_path,
                    context_summary=context_summary,
                )
                written_paths.append(_write_payload(site_output, size_payload.route_path, size_payload, payload_root))
                benchmark_pages_written += 1

            # Subset pages (e.g. Ortec2022 final/public). Each subset gets its
            # own catalog index plus per-(subset, size) size pages, mirroring
            # the metric-variant branch below.
            for subset_value, subset_items in family_subset_groups.items():
                subset_size_groups = {
                    size_bucket: [item for item in subset_items if item.locator.size_bucket == size_bucket]
                    for size_bucket in sorted({item.locator.size_bucket for item in subset_items})
                }
                subset_payload = _build_catalog_index(
                    payload_kind=SitePayloadKind.SUBSET_INDEX,
                    route_path=_subset_route_path(problem_type, benchmark_name, subset_value),
                    title=f"{benchmark_name.value} {subset_value} ({problem_type.value})",
                    breadcrumbs=_build_breadcrumbs(
                        ("benchmarks", "/benchmarks/"),
                        (problem_type.value, _problem_route_path(problem_type)),
                        (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                        (subset_value, _subset_route_path(problem_type, benchmark_name, subset_value)),
                    ),
                    items=subset_items,
                    problem_type=problem_type,
                    benchmark_name=benchmark_name,
                    metric_variant=None,
                    place_slug=None,
                    size_bucket=None,
                    subset=subset_value,
                    variant_routes=[],
                    place_routes=[],
                    size_routes=_make_subroute_entries(
                        subset_size_groups,
                        lambda key, _subset=subset_value: _size_route_path(
                            problem_type, benchmark_name, key, subset=_subset
                        ),
                    ),
                    generated_at=generated_at,
                    snapshot=snapshot,
                    context_route_path=context_route_path,
                    context_summary=context_summary,
                )
                written_paths.append(_write_payload(site_output, subset_payload.route_path, subset_payload, payload_root))
                benchmark_pages_written += 1

                for size_bucket, size_items in subset_size_groups.items():
                    size_payload = _build_catalog_index(
                        payload_kind=SitePayloadKind.SIZE_INDEX,
                        route_path=_size_route_path(
                            problem_type, benchmark_name, size_bucket, subset=subset_value
                        ),
                        title=f"{benchmark_name.value} {subset_value} {size_bucket}",
                        breadcrumbs=_build_breadcrumbs(
                            ("benchmarks", "/benchmarks/"),
                            (problem_type.value, _problem_route_path(problem_type)),
                            (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                            (subset_value, _subset_route_path(problem_type, benchmark_name, subset_value)),
                            (size_bucket, _size_route_path(
                                problem_type, benchmark_name, size_bucket, subset=subset_value
                            )),
                        ),
                        items=size_items,
                        problem_type=problem_type,
                        benchmark_name=benchmark_name,
                        metric_variant=None,
                        place_slug=None,
                        size_bucket=size_bucket,
                        subset=subset_value,
                        variant_routes=[],
                        place_routes=[],
                        size_routes=[],
                        generated_at=generated_at,
                        snapshot=snapshot,
                        context_route_path=context_route_path,
                        context_summary=context_summary,
                    )
                    written_paths.append(_write_payload(site_output, size_payload.route_path, size_payload, payload_root))
                    benchmark_pages_written += 1

            for metric_variant in metric_variants:
                variant_items = family_variant_groups[metric_variant.value]
                place_groups = {
                    place_slug: [item for item in variant_items if item.locator.place_slug == place_slug]
                    for place_slug in sorted({item.locator.place_slug for item in variant_items if item.locator.place_slug is not None})
                }
                size_groups = {
                    size_bucket: [item for item in variant_items if item.locator.size_bucket == size_bucket]
                    for size_bucket in sorted({item.locator.size_bucket for item in variant_items})
                }
                variant_payload = _build_catalog_index(
                    payload_kind=SitePayloadKind.VARIANT_INDEX,
                    route_path=_variant_route_path(problem_type, benchmark_name, metric_variant),
                    title=f"{benchmark_name.value} {metric_variant.value} ({problem_type.value})",
                    breadcrumbs=_build_breadcrumbs(
                        ("benchmarks", "/benchmarks/"),
                        (problem_type.value, _problem_route_path(problem_type)),
                        (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                        (metric_variant.value, _variant_route_path(problem_type, benchmark_name, metric_variant)),
                    ),
                    items=variant_items,
                    problem_type=problem_type,
                    benchmark_name=benchmark_name,
                    metric_variant=metric_variant,
                    place_slug=None,
                    size_bucket=None,
                    variant_routes=[],
                    place_routes=_make_subroute_entries(
                        place_groups,
                        lambda key: _place_route_path(problem_type, benchmark_name, metric_variant, key),
                    ),
                    size_routes=_make_subroute_entries(
                        size_groups,
                        lambda key: _size_route_path(problem_type, benchmark_name, key, metric_variant=metric_variant, place_slug=variant_items[0].locator.place_slug or ""),
                    ) if place_groups and len(place_groups) == 1 else [],
                    generated_at=generated_at,
                    snapshot=snapshot,
                    context_route_path=context_route_path,
                    context_summary=context_summary,
                )
                written_paths.append(_write_payload(site_output, variant_payload.route_path, variant_payload, payload_root))
                benchmark_pages_written += 1

                for place_slug, place_items in place_groups.items():
                    place_size_groups = {
                        size_bucket: [item for item in place_items if item.locator.size_bucket == size_bucket]
                        for size_bucket in sorted({item.locator.size_bucket for item in place_items})
                    }
                    place_payload = _build_catalog_index(
                        payload_kind=SitePayloadKind.PLACE_INDEX,
                        route_path=_place_route_path(problem_type, benchmark_name, metric_variant, place_slug),
                        title=f"{benchmark_name.value} {metric_variant.value} {place_slug}",
                        breadcrumbs=_build_breadcrumbs(
                            ("benchmarks", "/benchmarks/"),
                            (problem_type.value, _problem_route_path(problem_type)),
                            (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                            (metric_variant.value, _variant_route_path(problem_type, benchmark_name, metric_variant)),
                            (place_slug, _place_route_path(problem_type, benchmark_name, metric_variant, place_slug)),
                        ),
                        items=place_items,
                        problem_type=problem_type,
                        benchmark_name=benchmark_name,
                        metric_variant=metric_variant,
                        place_slug=place_slug,
                        size_bucket=None,
                        variant_routes=[],
                        place_routes=[],
                        size_routes=_make_subroute_entries(
                            place_size_groups,
                            lambda key: _size_route_path(problem_type, benchmark_name, key, metric_variant=metric_variant, place_slug=place_slug),
                        ),
                        generated_at=generated_at,
                        snapshot=snapshot,
                        context_route_path=context_route_path,
                        context_summary=context_summary,
                    )
                    written_paths.append(_write_payload(site_output, place_payload.route_path, place_payload, payload_root))
                    benchmark_pages_written += 1

                    for size_bucket, size_items in place_size_groups.items():
                        size_payload = _build_catalog_index(
                            payload_kind=SitePayloadKind.SIZE_INDEX,
                            route_path=_size_route_path(problem_type, benchmark_name, size_bucket, metric_variant=metric_variant, place_slug=place_slug),
                            title=f"{benchmark_name.value} {metric_variant.value} {place_slug} {size_bucket}",
                            breadcrumbs=_build_breadcrumbs(
                                ("benchmarks", "/benchmarks/"),
                                (problem_type.value, _problem_route_path(problem_type)),
                                (benchmark_name.value, _family_route_path(problem_type, benchmark_name)),
                                (metric_variant.value, _variant_route_path(problem_type, benchmark_name, metric_variant)),
                                (place_slug, _place_route_path(problem_type, benchmark_name, metric_variant, place_slug)),
                                (size_bucket, _size_route_path(problem_type, benchmark_name, size_bucket, metric_variant=metric_variant, place_slug=place_slug)),
                            ),
                            items=size_items,
                            problem_type=problem_type,
                            benchmark_name=benchmark_name,
                            metric_variant=metric_variant,
                            place_slug=place_slug,
                            size_bucket=size_bucket,
                            variant_routes=[],
                            place_routes=[],
                            size_routes=[],
                            generated_at=generated_at,
                            snapshot=snapshot,
                            context_route_path=context_route_path,
                            context_summary=context_summary,
                        )
                        written_paths.append(_write_payload(site_output, size_payload.route_path, size_payload, payload_root))
                        benchmark_pages_written += 1

    with (reporter.task("write instance payloads", len(resolved_items)) if reporter else _NullProgressTask()) as task:
        for resolved in resolved_items:
            instance_payload = _build_instance_page_payload(resolved, generated_at, snapshot)
            written_paths.append(_write_payload(site_output, resolved.route_path, instance_payload, payload_root))
            written_paths.extend(site_output / payload_root / entry.route_functions_path.lstrip("/")
                                 for entry in resolved.bks_entries if entry.route_functions_path is not None)
            for timeline_payload in resolved.route_timelines:
                timeline_file = _route_payload_path(site_output, resolved.route_path, payload_root).with_name(
                    route_timeline_filename(timeline_payload.objective_function)
                )
                save_json_to_file(timeline_payload.model_dump(mode="json"), timeline_file)
                written_paths.append(timeline_file)
            for arc_costs_payload in resolved.route_arc_costs:
                arc_costs_file = _route_payload_path(site_output, resolved.route_path, payload_root).with_name(
                    route_arc_costs_filename(arc_costs_payload.objective_function)
                )
                save_json_to_file(arc_costs_payload.model_dump(mode="json"), arc_costs_file)
                written_paths.append(arc_costs_file)
            instance_pages_written += 1
            task.update(detail=resolved.display_name)

    return SitePayloadGenerationSummary(
        snapshot_id=snapshot.snapshot_id,
        source_commit=snapshot.source_commit,
        published_at=snapshot.published_at,
        payload_files_written=len(written_paths),
        benchmark_pages_written=benchmark_pages_written,
        instance_pages_written=instance_pages_written,
        history_entries=len(entries),
        payload_paths=_paths_for_summary(site_output, written_paths) if list_files else None,
    )
