const body = document.body;
const runtimeParams = new URLSearchParams(window.location.search);
const CANONICAL_WORKBENCH_ROUTE = "/workbench/";
// The map is MapLibre GL, driven through the shared kit in mamut-map.js. Route and
// marker colours are resolved from the live theme (nocturne-tokens.css --route-0…19
// read through nocturne.js) and handed to the map as feature-state, so a theme change
// recolours without rebuilding any geometry.

function isDarkTheme() {
  return document.documentElement.dataset.theme === "dark";
}

function routeColor(routeIndex) {
  const palette = window.MamutNocturne.routeColors();
  return palette[routeIndex % palette.length];
}

// Depot / unassigned-customer marker colors mirror the theme tokens (--acc,
// --mut in site.css); map paint values cannot consume CSS variables directly.
function themeMarkerColors() {
  return isDarkTheme()
    ? { depot: "#9d8bff", unassigned: "#8d92b8" }
    : { depot: "#5b43e8", unassigned: "#6f6f92" };
}

const MODE_BY_ROUTE = new Map([
  ["/workbench/", "catalog"],
  ["/workbench/catalog/", "catalog"],
  ["/workbench/generate/", "generate"],
]);

function normalizeWorkbenchRoute(routePath) {
  if (!routePath || routePath === "/") {
    return "/";
  }
  const trimmed = String(routePath).replace(/^\/+/, "").replace(/\/+$/, "");
  return `/${trimmed}/`;
}

function resolveWorkbenchMode(routePath) {
  const explicitMode = runtimeParams.get("mode");
  if (explicitMode === "generate") {
    return explicitMode;
  }
  return MODE_BY_ROUTE.get(normalizeWorkbenchRoute(routePath)) || body.dataset.workbenchMode || "catalog";
}

function redirectLegacyDeriveMode() {
  if (runtimeParams.get("mode") !== "derive") {
    return false;
  }
  if (window.location.protocol === "file:") {
    return false;
  }
  const nextParams = new URLSearchParams(window.location.search);
  nextParams.delete("mode");
  nextParams.delete("deriveTarget");
  const nextQuery = nextParams.toString();
  window.location.replace(`${CANONICAL_WORKBENCH_ROUTE}${nextQuery ? `?${nextQuery}` : ""}`);
  return true;
}

function canonicalizeWorkbenchLocation(routePath, workbenchMode) {
  if (window.location.protocol === "file:") {
    return;
  }

  const normalizedRoute = normalizeWorkbenchRoute(routePath);
  if (normalizedRoute === CANONICAL_WORKBENCH_ROUTE) {
    return;
  }

  if (!MODE_BY_ROUTE.has(normalizedRoute)) {
    return;
  }

  const nextParams = new URLSearchParams(window.location.search);
  if (workbenchMode === "catalog") {
    nextParams.delete("mode");
  } else {
    nextParams.set("mode", workbenchMode);
  }
  const nextQuery = nextParams.toString();
  const nextUrl = `${CANONICAL_WORKBENCH_ROUTE}${nextQuery ? `?${nextQuery}` : ""}`;
  window.history.replaceState({}, "", nextUrl);
}

if (!body.dataset.pageKind) {
  body.dataset.pageKind = "workbench-app";
}

const initialRoutePath = body.dataset.routePath || CANONICAL_WORKBENCH_ROUTE;
redirectLegacyDeriveMode();
const initialWorkbenchMode = resolveWorkbenchMode(initialRoutePath);
body.dataset.routePath = CANONICAL_WORKBENCH_ROUTE;
body.dataset.workbenchMode = initialWorkbenchMode;
body.dataset.workbenchSurface = "dedicated";
canonicalizeWorkbenchLocation(initialRoutePath, initialWorkbenchMode);

window.__PAPER7_SITE_NO_BOOTSTRAP__ = true;
const siteHelpers = await import("./site.js");
delete window.__PAPER7_SITE_NO_BOOTSTRAP__;

const {
  artifactHref,
  bindFilterControls,
  catalogGeometryValue,
  displayedCost,
  evaluationStatRows,
  placeLabel,
  renderChoiceFilter,
  renderRangeFilter,
  sizeRangeMatches,
  escapeHtml,
  optimalityStatRows,
  fetchBenchmarkCatalogManifest,
  fetchBenchmarkCatalogShard,
  fetchGeometryMetaMemo,
  fetchJson,
  fetchRouteGeometryMetaMemo,
  fetchWorkbenchPayloadForRoute,
  normalizeRoute,
  payloadSidecarHref,
  projectEnuInstanceCoordinates,
  resolvePreviewGeometry,
  routeHref,
  setupThemeToggle,
  withPlanarDisplayFrame,
} = siteHelpers;

const tabVisualize = document.getElementById("tabVisualize");
const tabGenerate = document.getElementById("tabGenerate");
const visualPanel = document.getElementById("visualPanel");
const generationPanel = document.getElementById("generationPanel");
const benchmarkScope = document.getElementById("benchmarkScope");
const benchmarkSearchFilter = document.getElementById("benchmarkSearchFilter");
const benchmarkFilters = document.getElementById("benchmarkFilters");
const benchmarkFacets = document.getElementById("benchmarkFacets");
const benchmarkFilterCount = document.getElementById("benchmarkFilterCount");
const benchmarkFilterReset = document.getElementById("benchmarkFilterReset");
const benchmarkCityList = document.getElementById("benchmarkCityList");
const benchmarkCityCount = document.getElementById("benchmarkCityCount");
const benchmarkInstanceHead = document.getElementById("benchmarkInstanceHead");
const benchmarkInstanceList = document.getElementById("benchmarkInstanceList");
const benchmarkMatchCount = document.getElementById("benchmarkMatchCount");
const benchmarkStatus = document.getElementById("benchmarkStatus");
const benchmarkRenderStatus = document.getElementById("benchmarkRenderStatus");
const objectiveField = document.getElementById("objectiveField");
const benchmarkObjectiveSelect = document.getElementById("benchmarkObjectiveSelect");
const openBenchmarkBtn = document.getElementById("openBenchmarkBtn");
const browseBenchmarksBtn = document.getElementById("browseBenchmarksBtn");
const clearBtn = document.getElementById("clearBtn");
const animateBtn = document.getElementById("animateBtn");
const selectionHeadline = document.getElementById("selectionHeadline");
const selectionName = document.getElementById("selectionName");
const selectionCostBlock = document.getElementById("selectionCostBlock");
const selectionCostLabel = document.getElementById("selectionCostLabel");
const selectionCost = document.getElementById("selectionCost");
const statsEl = document.getElementById("stats");
const toastEl = document.getElementById("toast");
const routeSelectorCard = document.getElementById("routeSelectorCard");
const routeSelectorContainer = document.getElementById("routeSelectorContainer");
const tripsBarEl = document.getElementById("tripsBar");
// deck.gl is fetched only when an animation is first opened.
const DECK_SRC = new URL("./vendor/deck.gl/dist.min.js", import.meta.url).href;
// Animated paths are thinned harder than the static map: deck redraws every vertex
// each frame (~60 fps at 500 k on Bogota's 509 routes, ~27 fps at 1.1 M).
const TRIPS_VERTEX_BUDGET = 500000;

// Basemaps. OpenStreetMap raster tiles are always available and need no key.
// The CARTO Positron / Dark Matter basemaps are vector styles; they need the CARTO
// basemaps API key that `site build --basemap-api-key` (or the
// MAMUT_BASEMAP_API_KEY environment variable) writes into this page as the
// data-basemap-api-key attribute. Without it, the map runs on OpenStreetMap only.
// CARTO's free tier requires both CARTO and OpenStreetMap to stay credited on the
// map (https://carto.com/attributions); mamut-map.js sets that attribution.
const basemapApiKey = body.dataset.basemapApiKey || "";
const leftPanelEl = document.querySelector(".wb-panel-left");
const rightPanelEl = document.querySelector(".wb-panel-right");
const mapController = window.MamutMap.createMap(document.getElementById("map"), {
  center: [2.3522, 48.8566],
  zoom: 10,
  apiKey: basemapApiKey,
  dark: isDarkTheme(),
});
const map = mapController?.map || null;
if (!map) {
  const notice = document.createElement("p");
  notice.className = "map-unavailable";
  notice.textContent = "The map needs WebGL, which this browser does not provide. Instance details and routes are still listed in the panels.";
  document.getElementById("map").appendChild(notice);
}

// The theme picks the matching CARTO basemap; a manual OpenStreetMap pick sticks
// across theme toggles, a manual CARTO pick follows the theme again.
function themedBasemapForCurrentChoice() {
  if (!mapController || mapController.basemaps.current === "osm") return null;
  return window.MamutMap.themedBasemapId(isDarkTheme(), basemapApiKey);
}

new MutationObserver(() => {
  const themed = themedBasemapForCurrentChoice();
  if (themed && themed !== mapController.basemaps.current) {
    mapController.basemaps.set(themed);
  }
  renderVisualState({ fitMap: false });
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

const state = {
  activeTab: initialWorkbenchMode === "generate" ? "generate" : "visualize",
  instanceRoute: runtimeParams.get("instance"),
  objectiveFunction: runtimeParams.get("objective"),
  hiddenRoutes: new Set(),
  focusedRoute: null,
  routeView: {
    fadedOpacity: 0.2,
    depotLegOpacity: 0.25,
    renderMode: "straight_line",
    customersFollowRoutes: false,
    arrowsEnabled: true,
    depotStar: false,
    search: "",
    appearanceOpen: false,
  },
  benchmark: {
    payload: null,
    instanceData: null,
    meta: null,
    bksData: null,
    objectiveEntry: null,
    routes: [],
    roadGeojson: null,
    renderSummary: null,
    routeGeometryLoadFailed: false,
  },
  benchmarkCatalog: {
    groups: new Map(),
    loaded: false,
    loadingPromise: null,
    selectedGroupKey: null,
    filters: {
      problem: runtimeParams.get("problem") || "",
      family: runtimeParams.get("family") || "",
      metric: runtimeParams.get("metric") || "",
      city: runtimeParams.get("city") || "",
      size: runtimeParams.get("size") || "",
      method: runtimeParams.get("method") || "",
      scenario: runtimeParams.get("scenario") || "",
      geometry: runtimeParams.get("geometry") || "",
      search: runtimeParams.get("q") || "",
    },
  },
  // Routes, arrows, customers and depot on the map (mamut-map.js). Null without WebGL.
  solutionLayers: map
    ? window.MamutMap.createSolutionLayers(map, { interaction: "click", nodeRadius: 5, depotRadius: 7, describe: describeMapFeature })
    : null,
  // The last geometry handed to the map, so a view-only change (focus, slider, hide)
  // restyles through feature-state instead of rebuilding millions of points.
  mapData: { key: null, geometry: null },
  // The open route animation (mamut-trips.js), if any.
  animation: null,
  animationLoading: false,
  view: {
    visualShouldFit: false,
  },
};

function refreshMapSize() {
  window.requestAnimationFrame(() => {
    map?.resize();
  });
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add("show");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    toastEl.classList.remove("show");
  }, 2600);
}

function currentVisualState() {
  return state.benchmark;
}

function benchmarkCatalogLocator(value) {
  return value?.locator || value?.summary || {};
}

function benchmarkCatalogGroupKey(value) {
  const locator = benchmarkCatalogLocator(value);
  return [locator.problem_type, locator.benchmark_name].filter(Boolean).join("::");
}

const BENCHMARK_VARIANT_SORT_ORDER = ["euclidean", "fastest", "shortest"];

function benchmarkCatalogVariantSortKey(variant) {
  const normalizedVariant = String(variant || "").toLowerCase();
  const idx = BENCHMARK_VARIANT_SORT_ORDER.indexOf(normalizedVariant);
  return idx === -1 ? BENCHMARK_VARIANT_SORT_ORDER.length : idx;
}

function benchmarkCatalogCustomerCount(item) {
  const locator = benchmarkCatalogLocator(item);
  const directCount = Number(item?.num_customers);
  if (Number.isFinite(directCount)) {
    return directCount;
  }
  const sizeMatch = String(locator.size_bucket || "").match(/\d+/);
  return sizeMatch ? Number(sizeMatch[0]) : Number.POSITIVE_INFINITY;
}

function benchmarkCity(item) {
  return benchmarkCatalogLocator(item).place_slug || item?.place_slug || "";
}

function buildBenchmarkCatalogGroups(payload) {
  const groups = new Map();
  if (Array.isArray(payload.shards)) {
    for (const shard of payload.shards) {
      if (shard.workbench_count > 0) {
        groups.set(`${shard.problem}::${shard.family}`, {
          problem: shard.problem, family: shard.family, count: shard.workbench_count, shard,
        });
      }
    }
    return groups;
  }

  const seen = new Set();
  for (const item of payload.items || []) {
    const locator = benchmarkCatalogLocator(item);
    if (!benchmarkCity(item) || !item.route_path || seen.has(item.route_path)) continue;
    seen.add(item.route_path);
    const key = benchmarkCatalogGroupKey(item);
    if (!groups.has(key)) {
      groups.set(key, { problem: locator.problem_type, family: locator.benchmark_name, count: 0, items: [] });
    }
    const group = groups.get(key);
    group.items.push(item);
    group.count++;
  }
  return groups;
}

async function loadWorkbenchCatalogGroup(group) {
  if (group.loading) return;
  group.loading = true;
  try {
    const rows = await fetchBenchmarkCatalogShard(group.shard);
    group.items = rows.filter((item) => benchmarkCity(item));
    if (state.benchmarkCatalog.groups.get(state.benchmarkCatalog.selectedGroupKey) === group) {
      renderBenchmarkCatalogOptions();
      syncWorkbenchUrl();
    }
  } catch (error) {
    console.error(error);
    if (state.benchmarkCatalog.groups.get(state.benchmarkCatalog.selectedGroupKey) === group) {
      showCityListMessage("Unable to load the published instances.");
    }
  } finally {
    group.loading = false;
  }
}

function benchmarkScenarioValue(item) {
  if (item.tw_set) return `TW: ${item.tw_set}`;
  if (item.traffic_model || item.traffic_intensity) return `Traffic: ${item.traffic_model || "?"} / ${item.traffic_intensity || "?"}`;
  return "";
}

// The choices folded under "Filters". Each narrows the cities and the instances
// on its own: its options are counted over what the other filters let through.
const BENCHMARK_FACETS = [
  { key: "metric", label: "Metric", read: (item) => benchmarkCatalogLocator(item).metric_variant || "" },
  { key: "method", label: "Method", read: (item) => item.sampling_method || "" },
  { key: "scenario", label: "TW / traffic", read: benchmarkScenarioValue },
  { key: "geometry", label: "Geometry", read: catalogGeometryValue, labels: { road: "Road geometry", straight: "Straight-line" } },
];
const BENCHMARK_OPTIONAL_FILTERS = ["size", ...BENCHMARK_FACETS.map((facet) => facet.key)];

// Whether an item passes the search, the size range and the facets: everything
// but the city, which is the list the user picks from, not a filter on it.
function benchmarkItemMatches(item, filters, ignoredKey = null) {
  if (ignoredKey !== "size" && !sizeRangeMatches(filters.size, benchmarkCatalogCustomerCount(item))) return false;
  for (const facet of BENCHMARK_FACETS) {
    if (facet.key !== ignoredKey && filters[facet.key] && facet.read(item) !== filters[facet.key]) return false;
  }
  const search = String(filters.search || "").trim().toLowerCase();
  if (search) {
    const city = benchmarkCity(item);
    if (!`${item.display_name || ""} ${item.base_instance || ""} ${city} ${placeLabel(city)}`.toLowerCase().includes(search)) return false;
  }
  return true;
}

// The instances of one city grouped by base instance, smallest first. A base
// instance is published several times over (three metrics, three time-window
// sets, six traffic overlays): those are its variants, not separate entries.
function benchmarkInstanceGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const base = item.base_instance || item.display_name || benchmarkCatalogLocator(item).instance_identifier || "";
    if (!groups.has(base)) groups.set(base, { base, customers: benchmarkCatalogCustomerCount(item), items: [] });
    groups.get(base).items.push(item);
  }
  return [...groups.values()].sort((left, right) =>
    left.customers - right.customers || left.base.localeCompare(right.base, undefined, { numeric: true }));
}

// What tells the variants of one base instance apart, and nothing else: the
// metric when the metrics differ, the time-window set, the traffic overlay.
function benchmarkVariantLabel(item, group) {
  const metric = (entry) => benchmarkCatalogLocator(entry).metric_variant || "";
  const windows = (entry) => entry.tw_set || "";
  const traffic = (entry) => [entry.traffic_model, entry.traffic_intensity].filter(Boolean).join(" · ");
  const varies = (read) => new Set(group.items.map(read)).size > 1;
  const label = [metric, windows, traffic].filter(varies).map((read) => read(item)).filter(Boolean).join(" · ");
  return label || metric(item) || windows(item) || traffic(item) || "open";
}

// The city list is a single-select listbox with one tab stop, which is the chosen city, or the first one while none is chosen. Arrow keys move the focus (moveListboxFocus), and Enter or Space, the button's own click, chooses.
function benchmarkCityOptionsHtml(cities, cityCounts, selectedCity) {
  const tabStop = cities.includes(selectedCity) ? selectedCity : cities[0];
  return cities.map((city) => {
    const selected = city === selectedCity;
    return `<button type="button" class="wb-city${selected ? " active" : ""}" role="option" aria-selected="${selected ? "true" : "false"}" tabindex="${city === tabStop ? "0" : "-1"}" data-city="${escapeHtml(city)}"><span>${escapeHtml(placeLabel(city))}</span><span class="chip-count">${cityCounts.get(city)}</span></button>`;
  }).join("");
}

// Up, Down, Home and End inside a listbox. Returns whether the key was one of them.
function moveListboxFocus(listbox, key) {
  const options = [...listbox.querySelectorAll('[role="option"]')];
  if (options.length === 0 || !["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return false;
  const current = options.indexOf(document.activeElement);
  const next = key === "Home" ? 0
    : key === "End" ? options.length - 1
      : key === "ArrowDown" ? Math.min(options.length - 1, current + 1)
        : Math.max(0, current - 1);
  options.forEach((option, index) => option.setAttribute("tabindex", index === next ? "0" : "-1"));
  options[next].focus();
  return true;
}

// The pickers are re-rendered from scratch. An item that had the focus is found again by its data attribute, so a keyboard user stays on it instead of being sent back to the page.
function replaceKeepingFocus(container, attribute, html) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.getAttribute(attribute) : null;
  container.innerHTML = html;
  if (key === null) return;
  [...container.querySelectorAll(`[${attribute}]`)].find((element) => element.getAttribute(attribute) === key)?.focus({ preventScroll: true });
}

// A message in place of the cities, because a listbox may only hold options.
function showCityListMessage(message) {
  benchmarkCityList.setAttribute("role", "group");
  benchmarkCityList.innerHTML = `<div class="empty-state">${escapeHtml(message)}</div>`;
}

function renderBenchmarkCatalogOptions() {
  if (!state.benchmarkCatalog.loaded) {
    if (!state.benchmarkCatalog.loadingPromise && !benchmarkScope.dataset.failed) {
      benchmarkScope.innerHTML = '<p class="meta-line">Loading published families…</p>';
    }
    return;
  }

  const { groups, filters } = state.benchmarkCatalog;
  const selectedLocator = benchmarkCatalogLocator(state.benchmark.payload);
  if (state.instanceRoute && groups.has(benchmarkCatalogGroupKey(state.benchmark.payload))) {
    filters.problem = selectedLocator.problem_type;
    filters.family = selectedLocator.benchmark_name;
  }
  const problemCounts = new Map();
  for (const group of groups.values()) {
    problemCounts.set(group.problem, (problemCounts.get(group.problem) || 0) + group.count);
  }
  const problems = [...problemCounts.keys()].sort();
  filters.problem = problems.includes(filters.problem) ? filters.problem : problems[0] || "";
  const sortedGroups = [...groups.entries()]
    .filter(([, group]) => group.problem === filters.problem)
    .sort(([, left], [, right]) => left.family.localeCompare(right.family));
  const selectedGroup = sortedGroups.find(([, group]) => group.family === filters.family) || sortedGroups[0];
  state.benchmarkCatalog.selectedGroupKey = selectedGroup?.[0] || null;
  const group = selectedGroup?.[1];
  filters.family = group?.family || "";

  // Problem class and family always have a value, so they are toggles without an "All".
  benchmarkScope.innerHTML = problems.length === 0
    ? '<p class="meta-line">No published instance can be shown on a map.</p>'
    : renderChoiceFilter({
      key: "problem", label: "Problem", selected: filters.problem, selectAttribute: "data-wb-filter", keepWhenSingle: true, withAll: false,
      options: problems.map((problem) => ({ value: problem, label: problem, count: problemCounts.get(problem) })),
    }) + renderChoiceFilter({
      key: "family", label: "Family", selected: filters.family, selectAttribute: "data-wb-filter", keepWhenSingle: true, withAll: false,
      options: sortedGroups.map(([, entry]) => ({ value: entry.family, label: entry.family, count: entry.count })),
    });
  bindFilterControls(benchmarkScope, "data-wb-filter", onBenchmarkScopeChange);
  if (document.activeElement !== benchmarkSearchFilter) benchmarkSearchFilter.value = filters.search;

  if (group && !group.items) {
    benchmarkFilters.hidden = true;
    benchmarkCityCount.textContent = "";
    benchmarkMatchCount.textContent = "";
    showCityListMessage("Loading the cities of this family…");
    benchmarkInstanceList.innerHTML = "";
    void loadWorkbenchCatalogGroup(group);
    return;
  }
  const items = group?.items || [];

  // Filters: a size slider and one row of toggles per facet that offers a choice.
  for (const facet of BENCHMARK_FACETS) {
    if (filters[facet.key] && !items.some((item) => facet.read(item) === filters[facet.key])) filters[facet.key] = "";
  }
  const facetControls = [
    renderRangeFilter({
      key: "size", label: "Customers", selected: filters.size,
      values: items.filter((item) => benchmarkItemMatches(item, filters, "size")).map(benchmarkCatalogCustomerCount),
    }),
    ...BENCHMARK_FACETS.map((facet) => {
      const counts = new Map();
      for (const item of items) {
        const value = facet.read(item);
        if (value && benchmarkItemMatches(item, filters, facet.key)) counts.set(value, (counts.get(value) || 0) + 1);
      }
      if (filters[facet.key] && !counts.has(filters[facet.key])) counts.set(filters[facet.key], 0);
      const options = [...counts.keys()]
        .sort((left, right) => String(left).localeCompare(String(right), undefined, { numeric: true }))
        .map((value) => ({ value, label: facet.labels?.[value] || value, count: counts.get(value) }));
      return renderChoiceFilter({ key: facet.key, label: facet.label, options, selected: filters[facet.key], selectAttribute: "data-wb-filter" });
    }),
  ].join("");
  benchmarkFacets.innerHTML = facetControls;
  bindFilterControls(benchmarkFacets, "data-wb-filter", onBenchmarkFacetChange);
  const activeFilters = BENCHMARK_OPTIONAL_FILTERS.filter((key) => filters[key]).length;
  benchmarkFilters.hidden = facetControls === "";
  benchmarkFilterCount.hidden = activeFilters === 0;
  benchmarkFilterCount.textContent = `${activeFilters} active`;
  benchmarkFilterReset.hidden = activeFilters === 0;
  // A link that arrives with a filter opens the fold: an active filter is never out of sight.
  if (activeFilters > 0) benchmarkFilters.open = true;

  // Cities that still have an instance once the search and the filters are applied.
  const matching = items.filter((item) => benchmarkItemMatches(item, filters));
  const cityCounts = new Map();
  for (const item of matching) cityCounts.set(benchmarkCity(item), (cityCounts.get(benchmarkCity(item)) || 0) + 1);
  const cities = [...cityCounts.keys()].sort((left, right) => placeLabel(left).localeCompare(placeLabel(right)));
  const allCityCount = new Set(items.map(benchmarkCity)).size;
  if (filters.city && !cityCounts.has(filters.city)) filters.city = "";
  if (!filters.city && cities.length === 1) filters.city = cities[0];
  benchmarkCityCount.textContent = cities.length === allCityCount ? `${allCityCount}` : `${cities.length} of ${allCityCount}`;
  const cityScroll = benchmarkCityList.scrollTop;
  if (cities.length === 0) {
    showCityListMessage("No city has an instance matching the search and filters.");
  } else {
    benchmarkCityList.setAttribute("role", "listbox");
    replaceKeepingFocus(benchmarkCityList, "data-city", benchmarkCityOptionsHtml(cities, cityCounts, filters.city));
  }
  benchmarkCityList.scrollTop = cityScroll;

  // The instances of the chosen city, each base instance with its variants as buttons.
  benchmarkInstanceHead.textContent = filters.city ? `Instances in ${placeLabel(filters.city)}` : "Instances";
  if (!filters.city) {
    benchmarkMatchCount.textContent = "";
    replaceKeepingFocus(benchmarkInstanceList, "data-instance-route", cities.length === 0 ? "" : '<div class="empty-state">Choose a city to list its instances.</div>');
    return;
  }
  const cityItems = matching.filter((item) => benchmarkCity(item) === filters.city);
  benchmarkMatchCount.textContent = `${cityItems.length}`;
  const activeRoute = state.instanceRoute ? normalizeRoute(state.instanceRoute) : null;
  replaceKeepingFocus(benchmarkInstanceList, "data-instance-route", benchmarkInstanceGroups(cityItems).map((instanceGroup) => {
    const variants = instanceGroup.items
      .map((item) => ({ item, label: benchmarkVariantLabel(item, instanceGroup) }))
      .sort((left, right) =>
        benchmarkCatalogVariantSortKey(benchmarkCatalogLocator(left.item).metric_variant) - benchmarkCatalogVariantSortKey(benchmarkCatalogLocator(right.item).metric_variant)
        || left.label.localeCompare(right.label))
      .map(({ item, label }) => {
        const active = activeRoute !== null && normalizeRoute(item.route_path) === activeRoute;
        return `<button type="button" class="selector-chip${active ? " active" : ""}" data-instance-route="${escapeHtml(item.route_path)}" aria-pressed="${active ? "true" : "false"}" title="Show ${escapeHtml(item.display_name || instanceGroup.base)} on the map">${escapeHtml(label)}</button>`;
      })
      .join("");
    const customers = Number.isFinite(instanceGroup.customers) ? `${instanceGroup.customers} customers` : "";
    return `<div class="wb-instance" role="group" aria-label="${escapeHtml(instanceGroup.base)}"><div class="wb-instance-head"><span class="wb-instance-name">${escapeHtml(instanceGroup.base)}</span><span class="meta-line">${escapeHtml(customers)}</span></div><div class="chip-row">${variants}</div></div>`;
  }).join(""));
}

async function loadBenchmarkCatalogOptions() {
  if (state.benchmarkCatalog.loaded) {
    renderBenchmarkCatalogOptions();
    return state.benchmarkCatalog.groups;
  }
  if (state.benchmarkCatalog.loadingPromise) {
    return state.benchmarkCatalog.loadingPromise;
  }

  delete benchmarkScope.dataset.failed;
  state.benchmarkCatalog.loadingPromise = (async () => {
    const payload = await fetchBenchmarkCatalogManifest();
    state.benchmarkCatalog.groups = buildBenchmarkCatalogGroups(payload);
    state.benchmarkCatalog.loaded = true;
    renderBenchmarkCatalogOptions();
    return state.benchmarkCatalog.groups;
  })();
  renderBenchmarkCatalogOptions();

  try {
    return await state.benchmarkCatalog.loadingPromise;
  } catch (error) {
    console.error(error);
    benchmarkScope.dataset.failed = "true";
    benchmarkScope.innerHTML = '<p class="meta-line">Unable to load the published families.</p>';
  } finally {
    state.benchmarkCatalog.loadingPromise = null;
  }
}

function routeLoad(route, instanceData) {
  return route.reduce((total, stopIndex) => total + (Number(instanceData?.demands?.[stopIndex]) || 0), 0);
}

function resetRouteViewDefaults(routes) {
  const routeCount = Array.isArray(routes) ? routes.length : 0;
  state.hiddenRoutes.clear();
  state.focusedRoute = null;
  state.routeView.fadedOpacity = 0.2;
  state.routeView.depotLegOpacity = 0.25;
  state.routeView.renderMode = "straight_line";
  state.routeView.customersFollowRoutes = false;
  state.routeView.arrowsEnabled = routeCount <= 10;
  // A solution overlay defaults to the star depot; a bare instance keeps the dot.
  state.routeView.depotStar = routeCount > 0;
  state.routeView.search = "";
  state.routeView.appearanceOpen = false;
}

function routeMatchesView(route, routeIndex, instanceData) {
  const search = state.routeView.search.trim().toLowerCase();
  if (search && !`route ${routeIndex + 1}`.includes(search) && !String(routeIndex + 1).includes(search)) {
    return false;
  }
  return true;
}

function filteredRouteIndices(routes, instanceData) {
  return routes.map((route, index) => ({ route, index }))
    .filter(({ route, index }) => routeMatchesView(route, index, instanceData))
    .map(({ index }) => index);
}

function visibleRouteIndices(routes, instanceData) {
  const filtered = filteredRouteIndices(routes, instanceData);
  return new Set(filtered.filter((index) => !state.hiddenRoutes.has(index)));
}

function clearMapLayers() {
  closeRouteAnimation();
  state.solutionLayers?.closePopup();
  state.solutionLayers?.clear();
  state.mapData = { key: null, geometry: null, pushed: false };
}

function requestVisualFit() {
  state.view.visualShouldFit = true;
}

function consumeVisualFit(requestedFit) {
  if (requestedFit === true) {
    state.view.visualShouldFit = false;
    return true;
  }
  if (requestedFit === false) {
    return false;
  }
  const shouldFit = state.view.visualShouldFit;
  state.view.visualShouldFit = false;
  return shouldFit;
}

let routeFilterRenderTimer = null;

function scheduleRouteViewRender(focusSelector) {
  window.clearTimeout(routeFilterRenderTimer);
  const active = routeSelectorContainer.querySelector(focusSelector);
  const selectionStart = typeof active?.selectionStart === "number" ? active.selectionStart : null;
  routeFilterRenderTimer = window.setTimeout(() => {
    renderVisualState({ fitMap: false });
    window.requestAnimationFrame(() => {
      const next = routeSelectorContainer.querySelector(focusSelector);
      next?.focus({ preventScroll: true });
      if (selectionStart !== null && typeof next?.setSelectionRange === "function") {
        next.setSelectionRange(selectionStart, selectionStart);
      }
    });
  }, 120);
}

function routeVisibilityIcon(hidden) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/>${hidden ? '<path class="eye-slash" d="M4 4l16 16"/>' : ""}</svg>`;
}

function buildRouteSelector(routes, instanceData) {
  if (!Array.isArray(routes) || routes.length === 0) {
    routeSelectorCard.hidden = true;
    routeSelectorContainer.innerHTML = "";
    return;
  }

  routeSelectorCard.hidden = false;
  const filtered = filteredRouteIndices(routes, instanceData);
  const visible = visibleRouteIndices(routes, instanceData);
  if (state.focusedRoute !== null && !visible.has(state.focusedRoute)) state.focusedRoute = null;
  const visual = currentVisualState();
  const cachedRoadAvailable = cachedRoadRenderingAvailable(visual);
  if (!cachedRoadAvailable && state.routeView.renderMode === "cached_road") {
    state.routeView.renderMode = "straight_line";
  }
  const routeRows = filtered.map((index) => {
    const route = routes[index];
    const hidden = state.hiddenRoutes.has(index);
    const focused = state.focusedRoute === index;
    const routeNumber = index + 1;
    return `<div class="route-list-row${hidden ? " route-hidden" : ""}${focused ? " route-focused" : ""}" role="listitem">
      <button type="button" class="route-eye-button" data-route-visibility="${index}" aria-pressed="${hidden ? "false" : "true"}" aria-label="${hidden ? "Show" : "Hide"} route ${routeNumber}" title="${hidden ? "Show" : "Hide"} route ${routeNumber}">${routeVisibilityIcon(hidden)}</button>
      <button type="button" class="route-focus-button" data-route-focus="${index}" aria-pressed="${focused ? "true" : "false"}" aria-label="${focused ? "Clear focus from" : "Focus"} route ${routeNumber}">
        <span class="swatch" style="background:${routeColor(index)}"></span>
        <span class="route-list-name">Route #${routeNumber}</span>
        <span class="route-list-meta">${route.length} stops · load ${routeLoad(route, instanceData)}</span>
      </button>
    </div>`;
  }).join("");

  routeSelectorContainer.innerHTML = `
    <div class="route-view-header">
      <p class="route-view-summary" aria-live="polite">${visible.size} visible · ${filtered.length} matching · ${routes.length} total</p>
      <div class="route-view-actions">
        <button type="button" data-route-action="show">Show all</button>
        <button type="button" data-route-action="hide">Hide all</button>
        <button type="button" data-route-action="reset">Reset routes</button>
      </div>
    </div>
    <label class="field route-search-field"><span>Find route</span><input class="route-view-search" type="search" value="${escapeHtml(state.routeView.search)}" placeholder="Route number" /></label>
    <div class="route-page-list" role="list">${routeRows || '<div class="empty-state">No route matches this search.</div>'}</div>
    <details class="route-options" data-route-disclosure="appearance"${state.routeView.appearanceOpen ? " open" : ""}>
      <summary>Appearance</summary>
      <div class="route-view-grid">
        <label class="field route-render-field"><span>Route rendering</span><select class="route-view-render"><option value="straight_line">Straight lines</option><option value="cached_road"${cachedRoadAvailable ? "" : " disabled"}>Cached road${cachedRoadAvailable ? "" : " (unavailable)"}</option></select></label>
        <label class="field route-depot-opacity-field"${state.routeView.renderMode === "straight_line" ? "" : " hidden"}><span>Depot leg fading: <output class="route-view-depot-opacity-value">${Math.round(state.routeView.depotLegOpacity * 100)}%</output></span><input class="route-view-depot-opacity" type="range" min="0" max="1" step="0.05" value="${state.routeView.depotLegOpacity}" /></label>
        <label class="field route-opacity-field"><span>Other routes${state.focusedRoute === null ? " (focus a route)" : ""}: <output class="route-view-opacity-value">${Math.round(state.routeView.fadedOpacity * 100)}%</output></span><input class="route-view-opacity" type="range" min="0" max="0.8" step="0.05" value="${state.routeView.fadedOpacity}"${state.focusedRoute === null ? " disabled" : ""} /></label>
        <label class="route-view-toggle"><input class="route-view-customers" type="checkbox"${state.routeView.customersFollowRoutes ? " checked" : ""} /> Fade/hide customers with routes</label>
        <label class="route-view-toggle"><input class="route-view-arrows" type="checkbox"${state.routeView.arrowsEnabled ? " checked" : ""} /> Direction arrows</label>
        <label class="route-view-toggle"><input class="route-view-depot-star" type="checkbox"${state.routeView.depotStar ? " checked" : ""} /> Depot as star</label>
      </div>
    </details>`;

  routeSelectorContainer.querySelector(".route-view-render").value = state.routeView.renderMode;
  routeSelectorContainer.querySelector(".route-view-search").addEventListener("input", (event) => {
    state.routeView.search = event.target.value;
    scheduleRouteViewRender(".route-view-search");
  });
  routeSelectorContainer.querySelectorAll("[data-route-disclosure]").forEach((details) => {
    details.addEventListener("toggle", () => {
      state.routeView.appearanceOpen = details.open;
    });
  });
  routeSelectorContainer.querySelectorAll("[data-route-action]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.routeAction === "show") filtered.forEach((index) => state.hiddenRoutes.delete(index));
      if (button.dataset.routeAction === "hide") filtered.forEach((index) => state.hiddenRoutes.add(index));
      if (button.dataset.routeAction === "reset") {
        state.hiddenRoutes.clear();
        state.focusedRoute = null;
        state.routeView.search = "";
      }
      if (state.focusedRoute !== null && state.hiddenRoutes.has(state.focusedRoute)) state.focusedRoute = null;
      renderVisualState({ fitMap: false });
    });
  });
  routeSelectorContainer.querySelectorAll("[data-route-visibility]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.routeVisibility);
      if (state.hiddenRoutes.has(index)) state.hiddenRoutes.delete(index);
      else state.hiddenRoutes.add(index);
      if (state.focusedRoute === index && state.hiddenRoutes.has(index)) state.focusedRoute = null;
      renderVisualState({ fitMap: false });
    });
  });
  routeSelectorContainer.querySelectorAll("[data-route-focus]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.routeFocus);
      state.hiddenRoutes.delete(index);
      state.focusedRoute = state.focusedRoute === index ? null : index;
      renderVisualState({ fitMap: false });
    });
  });
  routeSelectorContainer.querySelector(".route-view-opacity").addEventListener("input", (event) => {
    state.routeView.fadedOpacity = Number(event.target.value);
    routeSelectorContainer.querySelector(".route-view-opacity-value").textContent = `${Math.round(state.routeView.fadedOpacity * 100)}%`;
    applyMapView();
  });
  routeSelectorContainer.querySelector(".route-view-render").addEventListener("change", (event) => {
    state.routeView.renderMode = event.target.value;
    renderVisualState({ fitMap: false });
  });
  routeSelectorContainer.querySelector(".route-view-depot-opacity").addEventListener("input", (event) => {
    state.routeView.depotLegOpacity = Number(event.target.value);
    routeSelectorContainer.querySelector(".route-view-depot-opacity-value").textContent = `${Math.round(state.routeView.depotLegOpacity * 100)}%`;
    applyMapView();
  });
  routeSelectorContainer.querySelector(".route-view-customers").addEventListener("change", (event) => {
    state.routeView.customersFollowRoutes = event.target.checked;
    renderVisualState({ fitMap: false });
  });
  routeSelectorContainer.querySelector(".route-view-arrows").addEventListener("change", (event) => {
    state.routeView.arrowsEnabled = event.target.checked;
    applyMapView();
  });
  routeSelectorContainer.querySelector(".route-view-depot-star").addEventListener("change", (event) => {
    state.routeView.depotStar = event.target.checked;
    renderVisualState({ fitMap: false });
  });
}

function nodeCoordinatesFromMeta(instanceData, meta) {
  const fallbackCoordinates = Array.isArray(instanceData?.coordinates) ? instanceData.coordinates : [];
  const metaNodes = Array.isArray(meta?.nodes) ? meta.nodes : [];
  if (metaNodes.length === 0 || fallbackCoordinates.length === 0) {
    return fallbackCoordinates;
  }

  const instanceNodeIds = metaNodes
    .map((node) => Number(node?.instance_node_id))
    .filter(Number.isFinite);
  if (instanceNodeIds.length === 0) {
    return fallbackCoordinates;
  }
  // Loop rather than Math.min(...ids): the spread form takes an argument list,
  // which the engine caps, and this array grows with the instance.
  let smallestNodeId = Number.POSITIVE_INFINITY;
  for (let index = 0; index < instanceNodeIds.length; index += 1) {
    if (instanceNodeIds[index] < smallestNodeId) smallestNodeId = instanceNodeIds[index];
  }
  const offset = smallestNodeId === 0 ? 0 : 1;

  const resolved = new Array(fallbackCoordinates.length);
  let hasGeographical = false;
  metaNodes.forEach((node) => {
    const instanceNodeId = Number(node?.instance_node_id);
    if (!Number.isFinite(instanceNodeId)) {
      return;
    }
    const lon = Number(node?.poi_lon);
    const lat = Number(node?.poi_lat);
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      const targetIndex = instanceNodeId - offset;
      if (targetIndex >= 0 && targetIndex < fallbackCoordinates.length) {
        resolved[targetIndex] = [lon, lat];
        hasGeographical = true;
      }
    }
  });

  if (!hasGeographical) {
    return fallbackCoordinates;
  }

  for (let index = 0; index < fallbackCoordinates.length; index += 1) {
    if (!resolved[index] && fallbackCoordinates[index]) {
      resolved[index] = fallbackCoordinates[index];
    }
  }
  return resolved;
}

function cachedRoadRenderingAvailable(visual = currentVisualState()) {
  if (!visual || !Array.isArray(visual.routes) || visual.routes.length === 0) return false;
  if (visual.renderSummary?.used_cache || ["cached_road", "mixed"].includes(visual.renderSummary?.render_mode)) {
    return true;
  }
  return Array.isArray(visual.roadGeojson?.features)
    && visual.roadGeojson.features.length === visual.routes.length;
}

function buildVisualGeometry() {
  const visual = currentVisualState();
  if (!visual.instanceData) {
    return null;
  }
  const wantsCachedRoad = state.routeView.renderMode === "cached_road" && cachedRoadRenderingAvailable(visual);
  if (visual.bksData) {
    const previewGeometry = resolvePreviewGeometry(
      visual.instanceData,
      visual.bksData,
      visual.objectiveEntry,
      {
        geometryMeta: visual.meta,
        metricVariant: visual.payload?.summary?.metric_variant,
        viewerRenderMode: wantsCachedRoad ? "cached_road" : "straight_line",
        roadCacheStatus: wantsCachedRoad ? "complete" : "unavailable",
      },
    );
    if (wantsCachedRoad && visual.roadGeojson && Array.isArray(visual.roadGeojson.features)) {
      const routeLines = visual.roadGeojson.features.map((feature, routeIndex) => ({
        routeIndex,
        coordinates: Array.isArray(feature?.geometry?.coordinates)
          ? feature.geometry.coordinates.filter((point) => Array.isArray(point) && point.length >= 2)
          : [],
        source: String(feature?.properties?.render_mode || visual.renderSummary?.render_mode || "road"),
      }));
      const usableRoadLines = routeLines.length === visual.routes.length && routeLines.every((routeLine) => routeLine.coordinates.length >= 2);
      if (usableRoadLines) {
        return {
          nodeCoordinates: previewGeometry.nodeCoordinates,
          routeLines,
          routeMode: visual.renderSummary?.render_mode || "road",
        };
      }
    }
    return {
      nodeCoordinates: previewGeometry.nodeCoordinates,
      routeLines: previewGeometry.routeLines,
      routeMode: wantsCachedRoad ? visual.renderSummary?.render_mode || "cached_road" : "straight_line",
    };
  }

  const nodeCoordinates = nodeCoordinatesFromMeta(visual.instanceData, visual.meta);
  if (wantsCachedRoad && visual.roadGeojson && Array.isArray(visual.roadGeojson.features)) {
    const roadRouteLines = visual.roadGeojson.features.map((feature, routeIndex) => ({
      routeIndex,
      coordinates: Array.isArray(feature?.geometry?.coordinates)
        ? feature.geometry.coordinates.filter((point) => Array.isArray(point) && point.length >= 2)
        : [],
      source: String(feature?.properties?.render_mode || visual.renderSummary?.render_mode || "road"),
    }));
    if (roadRouteLines.length === visual.routes.length && roadRouteLines.every((routeLine) => routeLine.coordinates.length >= 2)) {
      return {
        nodeCoordinates,
        routeLines: roadRouteLines,
        routeMode: visual.renderSummary?.render_mode || "road",
      };
    }
  }
  const usablePoint = (point) => Array.isArray(point) && point.length >= 2;
  return {
    nodeCoordinates,
    routeLines: visual.routes.map((route, routeIndex) => {
      const sequence = [Number(visual.instanceData.depot || 0), ...route, Number(visual.instanceData.depot || 0)];
      const points = sequence.map((nodeIndex) => nodeCoordinates[nodeIndex]);
      return {
        routeIndex,
        coordinates: points.filter(usablePoint),
        // Per-arc segments so the depot-leg modes can address the first and
        // last hop, matching what resolvePreviewGeometry builds for benchmarks.
        segments: sequence.slice(0, -1).map((_, edgeIndex) => [points[edgeIndex], points[edgeIndex + 1]].filter(usablePoint)),
        source: "straight_line",
      };
    }),
    routeMode: "straight_line",
  };
}

function customerMarkerOpacity(routeIndex, visibleRoutes, focusedRoute, fadedOpacity, followsRoutes) {
  if (!followsRoutes || !Number.isInteger(routeIndex)) return 1;
  if (!visibleRoutes.has(routeIndex)) return 0;
  if (Number.isInteger(focusedRoute) && visibleRoutes.has(focusedRoute) && focusedRoute !== routeIndex) {
    return Math.max(0, Math.min(1, Number(fadedOpacity) || 0));
  }
  return 1;
}

// Solutions above this many route points are thinned (exact Douglas–Peucker at the
// smallest tolerance that fits) before they reach MapLibre: handing GeoJSON to its
// worker costs ~0.6 µs per point on the main thread, and the largest published
// solution has 5 million. Ordinary instances stay at the 0.5 m ranking tolerance.
const MAP_ROUTE_POINT_BUDGET = 1000000;

function mapGeometryKey(visual) {
  return [
    visual.instanceData,
    visual.meta,
    visual.bksData,
    visual.routes,
    state.routeView.renderMode,
    cachedRoadRenderingAvailable(visual),
  ];
}

function sameMapGeometryKey(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

// The geometry for the current view, rebuilt only when the solution, its metadata
// or the render mode changes; focus, sliders and visibility reuse it.
function currentMapGeometry() {
  const visual = currentVisualState();
  const key = mapGeometryKey(visual);
  if (state.mapData.geometry && sameMapGeometryKey(key, state.mapData.key)) {
    return state.mapData.geometry;
  }
  // A new solution or render mode: an open animation would show the old routes. Only
  // the render mode changed (the same solution, now on roads or straight lines): it is
  // reopened on the new geometry.
  const previousKey = state.mapData.key;
  const reopen = animationPlaying() && Array.isArray(previousKey)
    && key.slice(0, 5).every((value, index) => value === previousKey[index]);
  closeRouteAnimation();
  const geometry = buildVisualGeometry();
  if (geometry) {
    geometry.ranked = window.MamutMap.rankRouteLines(geometry.routeLines, { minTolerance: 0.5 });
    geometry.mapRouteLines = window.MamutMap.thinRouteLines(geometry.ranked, MAP_ROUTE_POINT_BUDGET).routeLines;
  }
  state.mapData = { key, geometry, pushed: false };
  if (reopen && geometry) {
    setTimeout(() => {
      if (!state.animation && sameMapGeometryKey(key, state.mapData.key)) toggleRouteAnimation();
    }, 0);
  }
  return geometry;
}

function mapNodes(nodeCoordinates, routes, instanceData) {
  const depotIndex = Number(instanceData.depot || 0);
  const customerToRoute = new Map();
  routes.forEach((route, routeIndex) => {
    route.forEach((stopIndex) => {
      customerToRoute.set(Number(stopIndex), routeIndex);
    });
  });
  const nodes = [];
  let depot = null;
  nodeCoordinates.forEach((coordinate, index) => {
    if (!Array.isArray(coordinate) || coordinate.length < 2) {
      return;
    }
    const coord = [Number(coordinate[0]), Number(coordinate[1])];
    if (index === depotIndex) {
      depot = { index, coord };
    } else {
      nodes.push({ index, coord, routeIndex: customerToRoute.get(index) });
    }
  });
  return { nodes, depot };
}

function syncMapData(geometry, visual) {
  if (!state.solutionLayers || state.mapData.pushed) return;
  const { nodes, depot } = mapNodes(geometry.nodeCoordinates, visual.routes, visual.instanceData);
  state.solutionLayers.setData({ routeLines: geometry.mapRouteLines, nodes, depot });
  state.mapData.pushed = true;
}

// Every view option is feature-state on data the map already holds: no geometry is
// rebuilt here, which is what keeps sliders responsive on large solutions.
function applyMapView() {
  const visual = currentVisualState();
  const geometry = state.mapData.geometry;
  if (!state.solutionLayers || !visual.instanceData || !geometry) return;
  const visibleRoutes = visibleRouteIndices(visual.routes, visual.instanceData);
  const markerColors = themeMarkerColors();
  state.solutionLayers.applyView({
    visibleRoutes,
    focusedRoute: state.focusedRoute,
    fadedOpacity: state.routeView.fadedOpacity,
    depotLegOpacity: state.routeView.depotLegOpacity,
    routeMode: geometry.routeMode,
    roadOpacity: 0.88,
    customerOpacity: (routeIndex) => customerMarkerOpacity(
      routeIndex,
      visibleRoutes,
      state.focusedRoute,
      state.routeView.fadedOpacity,
      state.routeView.customersFollowRoutes,
    ),
    arrowsEnabled: state.routeView.arrowsEnabled,
    depotStar: state.routeView.depotStar,
    palette: window.MamutNocturne.routeColors(),
    depotColor: markerColors.depot,
    unassignedColor: markerColors.unassigned,
    dark: isDarkTheme(),
    dim: animationPlaying() ? 0.35 : 1,
  });
  state.animation?.setView({ palette: window.MamutNocturne.routeColors(), visibleRoutes, focusedRoute: state.focusedRoute });
}

/* state.animation also holds the "needs WebGL2" notice, so that it closes with the solution;
   only a real animation dims the routes and turns the button into "Stop animation". */
function animationPlaying() {
  return Boolean(state.animation && !state.animation.unavailable);
}

function closeRouteAnimation() {
  const animation = state.animation;
  state.animation = null;
  animation?.close();
}

// Benchmarks publish a per-stop timeline (timeline.<Objective>.json) or, for TD
// instances, td_schedules on the page; an instance with neither animates at a
// constant speed.
async function routeTimelineForCurrentView() {
  const entry = state.benchmark.objectiveEntry;
  if (entry?.timeline_path) {
    try {
      return await fetchJson(payloadSidecarHref(entry.timeline_path));
    } catch (error) {
      console.warn("Unable to load the route timeline; animating at constant speed.", error);
      return null;
    }
  }
  return window.MamutTrips.timelineFromTdSchedules(entry?.td_schedules);
}

// What the animation's note says when this page knows more than the clock name.
function routeClockLabelsForCurrentView() {
  const summary = state.benchmark.payload?.summary || {};
  const labels = {};
  if (["TDVRP", "TDVRPTW"].includes(summary.problem_type) && !state.benchmark.objectiveEntry?.td_schedules?.length) {
    // Large TD instances publish no schedule table (their arrival-time functions are not served).
    labels.schematic = "Constant speed (25 km/h): per-stop replay is unavailable for this BKS";
  }
  if (summary.metric_variant && summary.metric_variant !== "fastest") {
    labels.free_flow_fastest = `Free-flow travel times of the fastest variant (this BKS is on the ${summary.metric_variant} metric); no service times`;
  }
  return labels;
}

// The bar's speed slider (mamut-trips.js, shared byte for byte with the tools GUI) opens on hover and while the focus is inside the control. The rate button is the disclosure. It reports that state with aria-expanded, and Escape closes the slider with the focus back on the rate. The CSS keeps a dismissed slider closed until the next click or the focus leaving the control.
function bindSpeedDisclosure(host) {
  const box = host.querySelector(".trips-speed");
  const rate = box?.querySelector(".trips-speed-value");
  if (!box || !rate) return;
  const report = (open) => rate.setAttribute("aria-expanded", open && box.dataset.dismissed !== "true" ? "true" : "false");
  report(false);
  box.addEventListener("focusin", () => report(true));
  box.addEventListener("focusout", (event) => {
    const staying = box.contains(event.relatedTarget);
    if (!staying) delete box.dataset.dismissed;
    report(staying);
  });
  // The module's own click runs first and hands the focus to the slider, which a dismissed (hidden) slider refuses, so it is focused again once shown.
  rate.addEventListener("click", () => {
    delete box.dataset.dismissed;
    box.querySelector(".trips-speed-slider")?.focus();
    report(true);
  });
  box.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || box.dataset.dismissed === "true" || !box.contains(document.activeElement)) return;
    event.preventDefault();
    event.stopPropagation();
    box.dataset.dismissed = "true";
    rate.focus();
    report(false);
  });
}

async function toggleRouteAnimation() {
  if (state.animation) {
    closeRouteAnimation();
    renderVisualState({ fitMap: false });
    return;
  }
  const geometry = state.mapData.geometry;
  if (!map || !geometry || state.animationLoading) return;
  state.animationLoading = true;
  syncAnimateButton();
  const key = state.mapData.key;
  try {
    const timeline = await routeTimelineForCurrentView();
    // The solution changed while its timeline loaded. deck.gl would draw the former routes over the new ones until the check below closed them.
    if (!sameMapGeometryKey(key, state.mapData.key)) return;
    const visual = currentVisualState();
    const animation = await window.MamutTrips.openAnimation(map, tripsBarEl, {
      deckSrc: DECK_SRC,
      routeLines: window.MamutMap.thinRouteLines(geometry.ranked, TRIPS_VERTEX_BUDGET).routeLines,
      timeline,
      palette: window.MamutNocturne.routeColors(),
      visibleRoutes: visibleRouteIndices(visual.routes, visual.instanceData),
      focusedRoute: state.focusedRoute,
      clockLabels: routeClockLabelsForCurrentView(),
      onClose: () => {
        state.animation = null;
        renderVisualState({ fitMap: false });
      },
    });
    if (animation && !sameMapGeometryKey(key, state.mapData.key)) {
      // The solution changed while deck.gl was loading.
      animation.close();
      return;
    }
    state.animation = animation;
    if (animation && !animation.unavailable) bindSpeedDisclosure(tripsBarEl);
  } catch (error) {
    console.error(error);
    showToast(`Route animation unavailable: ${error.message || error}`);
  } finally {
    state.animationLoading = false;
    renderVisualState({ fitMap: false });
  }
}

function fitMapToSolution() {
  if (!map || !state.solutionLayers) return;
  window.MamutMap.fitToBounds(map, state.solutionLayers.bounds(), [leftPanelEl, rightPanelEl]);
}

// Popup bodies are built as text nodes: nothing a data file contains is parsed as HTML.
function popupContent(title, lines) {
  const container = document.createElement("div");
  container.className = "map-popup";
  const heading = document.createElement("strong");
  heading.textContent = title;
  container.appendChild(heading);
  lines.forEach((line) => {
    container.appendChild(document.createElement("br"));
    container.appendChild(document.createTextNode(line));
  });
  return container;
}

function describeMapFeature(info) {
  const visual = currentVisualState();
  if (!visual.instanceData) return null;
  if (info.kind === "route") {
    return popupContent(`Route #${info.routeIndex + 1}`, [`Stops: ${visual.routes[info.routeIndex]?.length ?? "?"}`]);
  }
  const isDepot = info.kind === "depot";
  const index = info.nodeIndex;
  const demand = Number(visual.instanceData.demands?.[index]) || 0;
  const lon = Number(info.lngLat[0]);
  const lat = Number(info.lngLat[1]);
  const routeLabel = Number.isInteger(info.routeIndex) ? `#${info.routeIndex + 1}` : "Unassigned";
  const lines = [`Demand: ${demand}`];
  if (!isDepot) lines.push(`Route: ${routeLabel}`);
  const planar = visual.instanceData.planar ? visual.instanceData.planarCoordinates?.[index] : null;
  if (planar) lines.push(`X/Y: ${Number(planar[0])}, ${Number(planar[1])}`);
  else lines.push(`Lat/Lon: ${lat.toFixed(6)}, ${lon.toFixed(6)}`);
  return popupContent(isDepot ? "Depot" : `Node ${index}`, lines);
}

function updateStats(routeMode) {
  const visual = currentVisualState();
  if (!visual.instanceData) {
    selectionHeadline.hidden = true;
    statsEl.innerHTML = "";
    return;
  }
  const instanceData = visual.instanceData;
  const instanceName = instanceData.name || visual.payload?.title || "Unnamed instance";
  const published = visual.objectiveEntry;
  // The headline is the 2-decimal cost; the binary64 display joins the certificate rows below when it differs.
  const cost = published ? displayedCost(published, { compactCost: true }) : null;
  selectionHeadline.hidden = false;
  selectionName.textContent = instanceName;
  selectionCostBlock.hidden = cost === null || cost === undefined || cost === "";
  if (!selectionCostBlock.hidden) {
    const objective = visual.objectiveEntry?.objective_function;
    selectionCostLabel.textContent = objective ? `${objective} · BKS cost` : "Solution cost";
    selectionCost.textContent = String(cost);
  }
  const totalDemand = Array.isArray(instanceData.demands) ? instanceData.demands.slice(1).reduce((total, value) => total + (Number(value) || 0), 0) : 0;
  const rows = [
    ["Nodes", String(instanceData.dimension || instanceData.coordinates?.length || 0)],
    ["Customers", String(Math.max(0, (instanceData.dimension || instanceData.coordinates?.length || 1) - 1))],
    ["Capacity", String(instanceData.capacity ?? visual.payload?.summary?.vehicle_capacity ?? "n/a")],
    ["Total Demand", String(totalDemand)],
    ["Routes", String(visual.routes.length)],
    ["Render", routeMode],
  ];
  if (instanceData.planar) rows.push(["Coordinates", "planar x, y: drawn to scale, not at a place on the map"]);
  rows.push(["Objective", visual.objectiveEntry?.objective_function || "n/a"]);
  rows.push(["Benchmark", visual.payload?.summary?.benchmark_name || "n/a"]);
  if (published) {
    const binary64Cost = displayedCost(published);
    if (binary64Cost !== cost) rows.push(["Cost (binary64)", binary64Cost]);
    rows.push(...evaluationStatRows(published), ...optimalityStatRows(published));
  }
  statsEl.innerHTML = rows.map(([label, value]) => {
    const details = typeof value === "object" ? value.html : escapeHtml(value);
    return `<dt>${escapeHtml(label)}</dt><dd>${details}</dd>`;
  }).join("");
}

// The Animate control sits on the map beside "Clear map": it is offered whenever
// the map shows routes, and turns into the stop control while they play.
function syncAnimateButton() {
  const visual = currentVisualState();
  const playing = animationPlaying();
  animateBtn.hidden = !(map && visual.instanceData && visual.routes.length > 0);
  animateBtn.disabled = state.animationLoading;
  animateBtn.textContent = state.animationLoading ? "Loading…" : playing ? "Stop animation" : "Animate routes";
  animateBtn.setAttribute("aria-pressed", playing ? "true" : "false");
}

function renderVisualState(options = {}) {
  const visual = currentVisualState();
  if (!visual.instanceData) {
    clearMapLayers();
    selectionHeadline.hidden = true;
    statsEl.innerHTML = "";
    routeSelectorContainer.innerHTML = "";
    routeSelectorCard.hidden = true;
    syncAnimateButton();
    return;
  }
  const geometry = currentMapGeometry();
  if (!geometry) {
    syncAnimateButton();
    return;
  }
  const fitBounds = consumeVisualFit(options.fitMap);
  buildRouteSelector(visual.routes, visual.instanceData);
  syncMapData(geometry, visual);
  applyMapView();
  if (fitBounds) {
    fitMapToSolution();
  }
  updateStats(geometry.routeMode);
  syncAnimateButton();
}

function syncWorkbenchUrl() {
  const nextParams = new URLSearchParams(window.location.search);
  const mode = state.activeTab === "generate" ? "generate" : null;
  if (mode) {
    nextParams.set("mode", mode);
  } else {
    nextParams.delete("mode");
  }
  if (state.instanceRoute) {
    nextParams.set("instance", state.instanceRoute);
  } else {
    nextParams.delete("instance");
  }
  if (state.objectiveFunction) {
    nextParams.set("objective", state.objectiveFunction);
  } else {
    nextParams.delete("objective");
  }
  const catalogQueryKeys = {
    problem: "problem",
    family: "family",
    metric: "metric",
    city: "city",
    size: "size",
    method: "method",
    scenario: "scenario",
    geometry: "geometry",
    search: "q",
  };
  Object.entries(catalogQueryKeys).forEach(([stateKey, queryKey]) => {
    const value = state.benchmarkCatalog.filters[stateKey];
    if (value) nextParams.set(queryKey, value);
    else nextParams.delete(queryKey);
  });
  // The instance list has one order (size, then name): links from before carry no sort.
  nextParams.delete("sort");
  nextParams.delete("dir");
  nextParams.delete("deriveTarget");
  const nextQuery = nextParams.toString();
  const nextUrl = `${CANONICAL_WORKBENCH_ROUTE}${nextQuery ? `?${nextQuery}` : ""}`;
  window.history.replaceState({}, "", nextUrl);
}

function setActiveTab(tab, options = {}) {
  state.activeTab = tab;
  const visualize = tab === "visualize";
  tabVisualize.classList.toggle("tab-active", visualize);
  tabGenerate.classList.toggle("tab-active", !visualize);
  visualPanel.classList.toggle("tab-panel-active", visualize);
  generationPanel.classList.toggle("tab-panel-active", !visualize);
  document.querySelectorAll("[data-rail-target]").forEach((button) => {
    button.classList.toggle("rail-active", button.dataset.railTarget === tab);
  });
  if (options.sync !== false) {
    syncWorkbenchUrl();
  }
  if (visualize) {
    void loadBenchmarkCatalogOptions();
    renderVisualState();
  }
  refreshMapSize();
}

function updateBenchmarkContextUi() {
  renderBenchmarkCatalogOptions();
  if (!state.benchmark.payload) {
    objectiveField.hidden = true;
    benchmarkStatus.textContent = state.instanceRoute
      ? "Benchmark preload is unavailable for the requested route. Browse the catalog and open another instance."
      : "Choose a city, then one of its instances.";
    benchmarkRenderStatus.textContent = "Straight lines for classic families, published road geometry for OSM collections.";
    openBenchmarkBtn.href = browseBenchmarksBtn.href;
    return;
  }

  const payload = state.benchmark.payload;
  const objectiveEntries = Array.isArray(payload.bks_entries) ? payload.bks_entries : [];
  const renderSummary = state.benchmark.renderSummary;
  let renderStatus = null;
  if (renderSummary?.render_mode === "cached_road") {
    renderStatus = `Road geometry: published ${renderSummary.metric} paths.`;
  } else if (renderSummary?.render_mode === "mixed") {
    const suffix = renderSummary.straight_fallback_count === 1 ? "segment falls" : "segments fall";
    renderStatus = `Road geometry: published ${renderSummary.metric} paths. ${renderSummary.straight_fallback_count} ${suffix} back to straight lines.`;
  } else if (renderSummary?.fallback_reason === "historical_default") {
    renderStatus = "Straight-line rendering is the default for historical benchmark families.";
  } else if (renderSummary?.fallback_reason === "euclidean_metric") {
    renderStatus = "Straight-line rendering matches the Euclidean metric for this instance.";
  } else if (renderSummary?.fallback_reason === "sidecar_unavailable") {
    renderStatus = "Published road geometry is unavailable for this BKS. Showing straight-line routes.";
  } else if (payload.summary?.has_geometry_sidecar) {
    renderStatus = "Published road geometry is missing for this BKS. Showing straight-line routes.";
  } else {
    renderStatus = "Straight-line rendering is the default for historical benchmark families.";
  }
  objectiveField.hidden = objectiveEntries.length === 0;
  benchmarkObjectiveSelect.innerHTML = objectiveEntries
    .map((entry) => `<option value="${escapeHtml(entry.objective_function)}"${entry.objective_function === state.objectiveFunction ? " selected" : ""}>${escapeHtml(entry.objective_function)}</option>`)
    .join("");
  benchmarkStatus.textContent = `${payload.title} · ${payload.summary.problem_type} · ${payload.summary.benchmark_name} · ${payload.summary.num_customers} customers`;
  benchmarkRenderStatus.textContent = renderStatus;
  openBenchmarkBtn.href = routeHref(payload.route_path);
}

async function autoRenderBenchmarkRoadGeometry(options = {}) {
  const benchmark = state.benchmark;
  benchmark.roadGeojson = null;
  benchmark.renderSummary = null;

  if (!Array.isArray(benchmark.routes) || benchmark.routes.length === 0) {
    return;
  }

  const metric = ["shortest", "fastest", "euclidean"].includes(String(benchmark.payload?.summary?.metric_variant || "").toLowerCase())
    ? String(benchmark.payload.summary.metric_variant).toLowerCase()
    : "shortest";
  if (benchmark.meta?.road_cache?.[metric]) {
    const straightFallbackCount = Array.isArray(benchmark.meta.route_geometry_straight_fallback_paths)
      ? benchmark.meta.route_geometry_straight_fallback_paths.length
      : 0;
    benchmark.renderSummary = {
      metric,
      route_count: benchmark.routes.length,
      render_mode: straightFallbackCount > 0 ? "mixed" : "cached_road",
      used_cache: true,
      cache_miss_count: 0,
      straight_fallback_count: straightFallbackCount,
      cache_persisted: false,
    };
  } else {
    // No precomputed geometry in the published snapshot: the public
    // workbench draws straight lines. Road-following rendering for new
    // data lives in the local MAMUT-routing-tools workbench.
    benchmark.renderSummary = {
      metric,
      route_count: benchmark.routes.length,
      render_mode: "straight_line",
      used_cache: false,
      cache_miss_count: 0,
      straight_fallback_count: 0,
      cache_persisted: false,
      // Whether a family can render road-following routes is a property of its
      // artifacts -- does it ship a geo sidecar -- not of its name. Keying on
      // "Poryos2026" labelled every other generated OSM collection as historical.
      fallback_reason: !benchmark.payload?.summary?.has_geometry_sidecar
        ? "historical_default"
        : metric === "euclidean"
          ? "euclidean_metric"
          : benchmark.routeGeometryLoadFailed || benchmark.objectiveEntry?.route_geometry_path
            ? "sidecar_unavailable"
            : "sidecar_missing",
    };
  }
  state.routeView.renderMode = cachedRoadRenderingAvailable(benchmark) ? "cached_road" : "straight_line";
  updateBenchmarkContextUi();
  if (options.render !== false) {
    renderVisualState({ fitMap: options.fitMap });
  }
}

// Each call takes the next ticket. A pick made while an earlier one is still loading, or clearing the selection, makes that earlier one stale, and its late answers must not put a superseded instance on the map, in the status line or in the lists.
let benchmarkLoadTicket = 0;

// Resolves to false when a later call superseded this one, so that its caller skips its own follow-up as well.
async function loadBenchmarkInstance(instanceRoute, preferredObjective = null, options = {}) {
  const ticket = ++benchmarkLoadTicket;
  const superseded = () => ticket !== benchmarkLoadTicket;
  if (!instanceRoute) {
    state.instanceRoute = null;
    state.objectiveFunction = null;
    state.benchmark = {
      payload: null,
      instanceData: null,
      meta: null,
      bksData: null,
      objectiveEntry: null,
      routes: [],
      roadGeojson: null,
      renderSummary: null,
      routeGeometryLoadFailed: false,
    };
    updateBenchmarkContextUi();
    renderVisualState({ fitMap: options.fitMap });
    return true;
  }

  try {
    benchmarkStatus.textContent = "Loading benchmark instance…";
    const previousRoute = state.benchmark.payload?.route_path || null;
    const payload = await fetchWorkbenchPayloadForRoute(instanceRoute);
    if (superseded()) return false;
    if (payload?.payload_kind !== "instance_page") {
      throw new Error(`Route '${instanceRoute}' is not a benchmark instance page.`);
    }
    const instanceJson = await fetchJson(artifactHref(payload.artifact_links.vrp_json_path));
    if (superseded()) return false;
    const instanceData = withPlanarDisplayFrame(projectEnuInstanceCoordinates(instanceJson));
    const objectiveEntries = Array.isArray(payload.bks_entries) ? payload.bks_entries : [];
    const objectiveEntry = objectiveEntries.find((entry) => entry.objective_function === preferredObjective)
      || objectiveEntries[0]
      || null;
    const bksData = objectiveEntry ? await fetchJson(artifactHref(objectiveEntry.artifact_path)) : { routes: [] };
    if (superseded()) return false;
    const [geometryResult, routeGeometryResult] = await Promise.allSettled([
      fetchGeometryMetaMemo(payload.artifact_links),
      fetchRouteGeometryMetaMemo(objectiveEntry),
    ]);
    if (superseded()) return false;
    if (geometryResult.status === "rejected") {
      console.warn("Unable to load benchmark coordinate sidecar", geometryResult.reason);
    }
    if (routeGeometryResult.status === "rejected") {
      console.warn("Unable to load benchmark route-geometry sidecar", routeGeometryResult.reason);
    }
    const geometryMeta = geometryResult.status === "fulfilled" ? geometryResult.value : null;
    const routeGeometryMeta = routeGeometryResult.status === "fulfilled" ? routeGeometryResult.value : null;
    let meta = null;
    if (geometryMeta || routeGeometryMeta) {
      meta = {
        ...(geometryMeta || {}),
        ...(routeGeometryMeta || {}),
        road_cache: {
          ...(geometryMeta?.road_cache || {}),
          ...(routeGeometryMeta?.road_cache || {}),
        },
      };
    }
    state.instanceRoute = payload.route_path;
    state.objectiveFunction = objectiveEntry?.objective_function || null;
    state.benchmarkCatalog.selectedGroupKey = benchmarkCatalogGroupKey(payload);
    // The lists follow the instance on the map: its city is the open one.
    state.benchmarkCatalog.filters.city = payload.summary?.place_slug || benchmarkCity(payload) || state.benchmarkCatalog.filters.city;
    state.benchmark = {
      payload,
      instanceData,
      meta,
      bksData,
      objectiveEntry,
      routes: Array.isArray(bksData?.routes) ? bksData.routes.map((route) => route.map((nodeIndex) => Number(nodeIndex))) : [],
      roadGeojson: null,
      renderSummary: null,
      routeGeometryLoadFailed: routeGeometryResult.status === "rejected",
    };
    const fitMap = options.fitMap !== undefined
      ? options.fitMap
      : !previousRoute || normalizeRoute(previousRoute) !== normalizeRoute(payload.route_path);
    if (fitMap) {
      requestVisualFit();
    }
    resetRouteViewDefaults(state.benchmark.routes);
    updateBenchmarkContextUi();
    syncWorkbenchUrl();
    await autoRenderBenchmarkRoadGeometry({ render: false });
    if (superseded()) return false;
    renderVisualState({ fitMap });
    if (!options.quiet) {
      showToast(`Loaded benchmark ${payload.title}`);
    }
  } catch (error) {
    if (superseded()) return false;
    console.error(error);
    benchmarkStatus.textContent = error.message || String(error);
    showToast(`Benchmark load error: ${error.message || error}`);
  }
  return true;
}

tabVisualize.addEventListener("click", () => setActiveTab("visualize"));
tabGenerate.addEventListener("click", () => setActiveTab("generate"));
window.addEventListener("resize", refreshMapSize);

/* ── Resizable layout (shared with the local tools GUI via layout.js) ── */
const layout = window.MamutLayout.initLayout({
  stage: document.documentElement,
  storageKey: window.MamutLayout.STORAGE_KEY,
  /* Matches the --wb-left-panel-width in workbench.css: this panel's filter grid
     needs more room than the local GUI's form. */
  defaults: { leftWidth: 320 },
  onResize: refreshMapSize,
});

document.documentElement.addEventListener("layout:rail-select", (event) => {
  const target = event.detail.target;
  if (target === "visualize" || target === "generate") {
    setActiveTab(target);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target instanceof Element && target.closest("input, select, textarea, [contenteditable]")) return;
  if (event.key === "[") layout.toggleCollapsed("left");
  else if (event.key === "]") layout.toggleCollapsed("right");
  else return;
  event.preventDefault();
});

benchmarkObjectiveSelect.addEventListener("change", async (event) => {
  state.objectiveFunction = event.target.value || null;
  await loadBenchmarkInstance(state.instanceRoute, state.objectiveFunction, { quiet: true, fitMap: false });
});

// Problem class or family changed: a new set of cities, so the filters and the
// city no longer apply, and the instance on the map belongs to the former scope.
async function onBenchmarkScopeChange(key, value) {
  const filters = state.benchmarkCatalog.filters;
  if (!value || value === filters[key]) return;
  filters[key] = value;
  if (key === "problem") filters.family = "";
  [...BENCHMARK_OPTIONAL_FILTERS, "city"].forEach((filterKey) => { filters[filterKey] = ""; });
  state.benchmarkCatalog.selectedGroupKey = null;
  await loadBenchmarkInstance(null, null, { quiet: true, fitMap: false });
  renderBenchmarkCatalogOptions();
  syncWorkbenchUrl();
  benchmarkScope.querySelector(`[data-filter-chip="${key}"].active, [data-wb-filter="${key}"]`)?.focus({ preventScroll: true });
}

function onBenchmarkFacetChange(key, value, focusSelector) {
  state.benchmarkCatalog.filters[key] = value;
  renderBenchmarkCatalogOptions();
  syncWorkbenchUrl();
  benchmarkFacets.querySelector(focusSelector)?.focus({ preventScroll: true });
}

benchmarkFilterReset.addEventListener("click", () => {
  BENCHMARK_OPTIONAL_FILTERS.forEach((key) => { state.benchmarkCatalog.filters[key] = ""; });
  renderBenchmarkCatalogOptions();
  syncWorkbenchUrl();
});

benchmarkSearchFilter.addEventListener("input", (event) => {
  state.benchmarkCatalog.filters.search = event.target.value;
  renderBenchmarkCatalogOptions();
  syncWorkbenchUrl();
});

benchmarkCityList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-city]");
  if (!button) return;
  state.benchmarkCatalog.filters.city = button.dataset.city;
  renderBenchmarkCatalogOptions();
  syncWorkbenchUrl();
  [...benchmarkCityList.querySelectorAll("[data-city]")].find((entry) => entry.dataset.city === button.dataset.city)?.focus({ preventScroll: true });
});

benchmarkCityList.addEventListener("keydown", (event) => {
  if (moveListboxFocus(benchmarkCityList, event.key)) event.preventDefault();
});

benchmarkInstanceList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-instance-route]");
  if (!button) return;
  state.objectiveFunction = null;
  if (await loadBenchmarkInstance(button.dataset.instanceRoute, null, { fitMap: true })) setActiveTab("visualize");
});

animateBtn.addEventListener("click", () => {
  void toggleRouteAnimation();
});

clearBtn.addEventListener("click", async () => {
  clearMapLayers();
  routeSelectorContainer.innerHTML = "";
  selectionHeadline.hidden = true;
  statsEl.innerHTML = "";
  routeSelectorCard.hidden = true;
  state.hiddenRoutes.clear();
  state.focusedRoute = null;
  if (state.instanceRoute) {
    await loadBenchmarkInstance(state.instanceRoute, state.objectiveFunction, { quiet: true });
    return;
  }
  map?.jumpTo({ center: [2.3522, 48.8566], zoom: 10 });
  showToast("Cleared current map layers");
});

setupThemeToggle();
browseBenchmarksBtn.href = routeHref("/benchmarks/");
updateBenchmarkContextUi();
if (state.instanceRoute) {
  await loadBenchmarkInstance(state.instanceRoute, state.objectiveFunction, { quiet: true });
}
setActiveTab(state.activeTab, { sync: false });
syncWorkbenchUrl();
renderVisualState();
