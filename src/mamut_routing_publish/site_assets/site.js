const runtimeParams = new URLSearchParams(window.location.search);

const CATALOG_SORT_OPTIONS = Object.freeze([
  { value: "catalog", label: "Catalog order" },
  { value: "name", label: "Instance name" },
  { value: "size", label: "Customers" },
  { value: "routes", label: "Routes" },
  { value: "cost", label: "BKS cost", requiresSingleObjective: true },
]);

function normalizeCatalogSort(value) {
  const normalized = String(value || "").toLowerCase();
  if (normalized === "city-size") return "catalog";
  return CATALOG_SORT_OPTIONS.some((option) => option.value === normalized) ? normalized : "catalog";
}

function normalizeSortDirection(value) {
  return String(value || "").toLowerCase() === "desc" ? "desc" : "asc";
}

const state = {
  routePath: document.body.dataset.routePath || "/",
  payloadSource: document.body.dataset.payloadSource || "",
  payloadStaticRoot: resolvePayloadStaticRoot(),
  pageKind: document.body.dataset.pageKind || "payload",
  aside: document.getElementById("pageAside"),
  stage: document.getElementById("pageStage"),
  title: document.getElementById("pageTitle"),
  intro: document.getElementById("pageIntro"),
  breadcrumbs: document.getElementById("breadcrumbTrail"),
  layout: document.getElementById("pageLayout"),
  status: document.getElementById("pageStatus"),
  descriptionExpanded: false,
  catalogFilters: {
    problem: runtimeParams.get("problem") || "",
    family: runtimeParams.get("family") || "",
    metric: runtimeParams.get("metric") || "",
    city: runtimeParams.get("city") || "",
    size: runtimeParams.get("size") || "",
    method: runtimeParams.get("method") || "",
    scenario: runtimeParams.get("scenario") || "",
    geometry: runtimeParams.get("geometry") || "",
    search: runtimeParams.get("q") || "",
    sort: normalizeCatalogSort(runtimeParams.get("sort")),
    direction: normalizeSortDirection(runtimeParams.get("dir")),
  },
  collectionFilters: {
    size_bucket: runtimeParams.get("size") || "",
    historical_topology_type: runtimeParams.get("topology") || "",
    historical_tw_type: runtimeParams.get("tw") || "",
    place_slug: runtimeParams.get("city") || "",
    objective_function: runtimeParams.get("objective") || "",
    has_bks: runtimeParams.get("bks") || "",
    search: runtimeParams.get("q") || "",
    sort: normalizeCollectionSort(runtimeParams.get("sort")),
  },
};

// Nocturne per-theme 20-color route palette: the concrete values live in the
// CSS custom properties --route-0..--route-19 (VIVID_D / VIVID_L from the
// merged demo), so SVG previews and swatches recolor with the theme toggle.
const PALETTE = Array.from({ length: 20 }, (_, index) => `var(--route-${index})`);
const HOME_PREVIEW_ROTATION_MS = 5000;
const ROAD_CACHE_ENDPOINT_TOLERANCE_METERS = 250;
const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const MAMUT_PROJECT_LOGO_PATH = "/webapp/logos/logo_anr_mamut.png";
const GITHUB_ORG_ROOT = "https://github.com/ANR-MAMUT";
// The main repository's benchmarks/ directory lists the family submodules.
const GITHUB_BENCHMARKS_ROOT = `${GITHUB_ORG_ROOT}/MAMUT-routing/tree/main/benchmarks`;
// Each family is its own repository, mounted at benchmarks/<Family>/ of the main one.
const GITHUB_FAMILY_REPOSITORY_PREFIX = `${GITHUB_ORG_ROOT}/MAMUT-routing-`;
const GITHUB_FAMILY_BRANCH = "main";
const GITHUB_ICON_PATH = "/webapp/icons/GitHub_Invertocat_Black.svg";
const OPTIMAL_BADGE_ICON_PATH = "/webapp/icons/check-badge-svgrepo-com.svg";
const TIME_DEPENDENT_PROBLEM_TYPES = new Set(["TDVRP", "TDVRPTW"]);
const METRIC_FACETS = new Set(["fastest", "shortest", "euclidean"]);
const PROJECT_PARTICIPANT_LOGOS = [
  { label: "ANR", src: "/webapp/logos/ANR-logo-2021-noir.png", wide: true, href: "https://anr.fr/en/" },
  { label: "CNRS", src: "/webapp/logos/LOGO_CNRS_BLEU.png", href: "https://www.cnrs.fr/en" },
  { label: "CITI", src: "/webapp/logos/citi_logo.png", href: "https://www.citi-lab.fr/" },
  { label: "Inria", src: "/webapp/logos/inr_logo_rouge.png", wide: true, href: "https://www.inria.fr/en" },
  { label: "IMT Atlantique", src: "/webapp/logos/imt-atlantique.png", wide: true, href: "https://www.imt-atlantique.fr/" },
  { label: "PolyU", src: "/webapp/logos/polyu.png", href: "https://www.polyu.edu.hk/" },
  { label: "Collège doctoral de Bretagne", src: "/webapp/logos/college-doctoral-de-bretagne.png", wide: true, href: "https://www.doctorat-bretagne.fr/" },
  { label: "Grid'5000", src: "/webapp/logos/grid5000.png", wide: true, href: "https://www.grid5000.fr/" },
  { label: "INSA", src: "/webapp/logos/logo-insa.png", wide: true, href: "https://www.insa-lyon.fr/en" },
  { label: "LAB-STICC", src: "/webapp/logos/logo-labsticc.png", wide: true, href: "https://labsticc.fr/en" },
  { label: "Université Bretagne Sud", src: "/webapp/logos/logo-ubs.png", wide: true, href: "https://www.univ-ubs.fr/en/index.html" },
];

const WORKBENCH_PAYLOAD_CACHE = new Map();
const ARTIFACT_JSON_CACHE = new Map();
let homePreviewRotationTimer = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function resolvePayloadStaticRoot() {
  // Set by the build in the HTML shell. It is never read from the URL: a link
  // must not be able to choose where the page loads the data it renders.
  const segments = String(document.body.dataset.payloadStaticRoot || "/site-payloads")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== ".." && /^[A-Za-z0-9._-]+$/.test(segment));
  return `/${segments.length > 0 ? segments.join("/") : "site-payloads"}`;
}

function encodePathSegment(segment) {
  // Percent-encode one path segment (keeping "=" readable, as in n=100): a
  // payload string can then never close an attribute, open a tag or start a
  // scheme such as javascript: once it is placed in an href.
  return encodeURIComponent(segment).replaceAll("%3D", "=");
}

function safeExternalHref(url) {
  // External links from payloads: http(s) and mailto only, escaped for an attribute.
  try {
    const parsed = new URL(String(url ?? ""), "https://base.invalid/");
    if (["http:", "https:", "mailto:"].includes(parsed.protocol) && parsed.origin !== "https://base.invalid") {
      return escapeHtml(String(url));
    }
  } catch (error) {
    // Unparseable: fall through.
  }
  return "#";
}

function normalizeRoute(routePath) {
  if (!routePath || routePath === "/") {
    return "/";
  }
  const trimmed = routePath.replace(/^\/+/, "").replace(/\/+$/, "");
  return `/${trimmed}/`;
}

function routeSegments(routePath) {
  const normalized = normalizeRoute(routePath);
  if (normalized === "/") {
    return [];
  }
  return normalized.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
}

function relativeFromCurrent(targetPath, { directory = false } = {}) {
  if (!targetPath) {
    return "#";
  }
  const fromParts = routeSegments(state.routePath);
  let target = targetPath.startsWith("/") ? targetPath : `/${targetPath}`;
  if (directory) {
    target = `${normalizeRoute(target)}index.html`;
  }
  const targetParts = target.replace(/^\/+/, "").split("/").filter(Boolean);
  let shared = 0;
  while (shared < fromParts.length && shared < targetParts.length && fromParts[shared] === targetParts[shared]) {
    shared += 1;
  }
  const up = new Array(fromParts.length - shared).fill("..");
  const down = targetParts.slice(shared).map((segment) => encodePathSegment(segment));
  const relative = [...up, ...down].join("/");
  return relative || "index.html";
}

function routeHref(routePath) {
  return relativeFromCurrent(routePath, { directory: true });
}

function artifactHref(path) {
  return relativeFromCurrent(path, { directory: false });
}

function siteAssetHref(path) {
  return relativeFromCurrent(path, { directory: false });
}

async function fetchJson(sourcePath) {
  const response = await fetch(sourcePath);
  if (!response.ok) {
    throw new Error(`Unable to fetch ${sourcePath}: ${response.status}`);
  }
  return response.json();
}

function fetchJsonMemo(sourcePath) {
  if (ARTIFACT_JSON_CACHE.has(sourcePath)) {
    return ARTIFACT_JSON_CACHE.get(sourcePath);
  }
  const promise = fetchJson(sourcePath).catch((error) => {
    ARTIFACT_JSON_CACHE.delete(sourcePath);
    throw error;
  });
  ARTIFACT_JSON_CACHE.set(sourcePath, promise);
  return promise;
}

// --- Collection geo sidecars (Poryos2026 v2) ------------------------------
// v1 instances ship an explicit .meta.json geometry sidecar; collection
// instances ship a shared, gzipped geo sidecar with an indexed road cache
// (a local vertex table + per-metric paths as index lists). The loader below
// resolves either into the same geometryMeta shape the viewer consumes.

const GEOMETRY_META_CACHE = new Map();

function geometryMetaSourcePath(artifactLinks) {
  if (!artifactLinks) {
    return null;
  }
  return artifactLinks.meta_path || artifactLinks.geo_json_path || null;
}

async function fetchGeoSidecarJson(sourceHref) {
  const response = await fetch(sourceHref, { headers: { Accept: "application/json, */*" } });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${sourceHref}`);
  }
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  // The server may already have decoded Content-Encoding: gzip; sniff the magic.
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const decompressed = new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip")));
    return JSON.parse(await decompressed.text());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function geometryMetaFromGeoSidecar(geo) {
  const nodes = Array.isArray(geo?.nodes) ? geo.nodes : [];
  const roadCache = {};
  const cache = geo?.road_cache;
  const vertexTable = Array.isArray(cache?.vertex_lonlat) ? cache.vertex_lonlat : [];
  const paths = cache?.paths && typeof cache.paths === "object" ? cache.paths : {};
  Object.entries(paths).forEach(([metric, entries]) => {
    const converted = {};
    Object.entries(entries || {}).forEach(([key, indexes]) => {
      const separator = key.indexOf("-");
      if (separator <= 0 || !Array.isArray(indexes)) {
        return;
      }
      const fromNode = key.slice(0, separator);
      const toNode = key.slice(separator + 1);
      const polyline = indexes
        .map((vertexIndex) => vertexTable[vertexIndex])
        .filter((point) => Array.isArray(point) && point.length === 2);
      if (polyline.length >= 2) {
        converted[`node:${fromNode}_${toNode}`] = polyline;
      }
    });
    roadCache[String(metric).toLowerCase()] = converted;
  });
  return { nodes, depot_instance_node_id: 0, road_cache: roadCache };
}

function geometryMetaFromRouteSidecar(routeGeometry) {
  const vertexTable = Array.isArray(routeGeometry?.vertex_lonlat) ? routeGeometry.vertex_lonlat : [];
  const converted = {};
  Object.entries(routeGeometry?.paths || {}).forEach(([key, indexes]) => {
    const separator = key.indexOf("-");
    if (separator <= 0 || !Array.isArray(indexes)) {
      return;
    }
    const fromNode = key.slice(0, separator);
    const toNode = key.slice(separator + 1);
    const polyline = indexes
      .map((vertexIndex) => vertexTable[vertexIndex])
      .filter((point) => Array.isArray(point) && point.length === 2);
    if (polyline.length >= 2) {
      converted[`node:${fromNode}_${toNode}`] = polyline;
    }
  });
  return {
    road_cache: {
      [String(routeGeometry?.metric || "fastest").toLowerCase()]: converted,
    },
    route_geometry_straight_fallback_paths: Array.isArray(routeGeometry?.straight_fallback_paths)
      ? routeGeometry.straight_fallback_paths
      : [],
  };
}

function fetchGeometryMetaMemo(artifactLinks) {
  const sourcePath = geometryMetaSourcePath(artifactLinks);
  if (!sourcePath) {
    return Promise.resolve(null);
  }
  const href = artifactHref(sourcePath);
  if (GEOMETRY_META_CACHE.has(href)) {
    return GEOMETRY_META_CACHE.get(href);
  }
  const promise = (artifactLinks.meta_path
    ? fetchJsonMemo(href)
    : fetchGeoSidecarJson(href).then(geometryMetaFromGeoSidecar)
  ).catch((error) => {
    GEOMETRY_META_CACHE.delete(href);
    throw error;
  });
  GEOMETRY_META_CACHE.set(href, promise);
  return promise;
}

function fetchRouteGeometryMetaMemo(bksEntry) {
  const sourcePath = bksEntry?.route_geometry_path;
  if (!sourcePath) {
    return Promise.resolve(null);
  }
  const href = artifactHref(sourcePath);
  if (GEOMETRY_META_CACHE.has(href)) {
    return GEOMETRY_META_CACHE.get(href);
  }
  const promise = fetchGeoSidecarJson(href).then(geometryMetaFromRouteSidecar).catch((error) => {
    GEOMETRY_META_CACHE.delete(href);
    throw error;
  });
  GEOMETRY_META_CACHE.set(href, promise);
  return promise;
}

async function routeGeometryMetaForEntry(bksEntry) {
  if (!bksEntry?.route_geometry_path) {
    return null;
  }
  try {
    return await fetchRouteGeometryMetaMemo(bksEntry);
  } catch (error) {
    console.warn("Unable to load the BKS route-geometry artifact", error);
    return null;
  }
}

function mergeGeometryMeta(geometryMeta, routeGeometryMeta) {
  if (!routeGeometryMeta) {
    return geometryMeta;
  }
  return {
    ...(geometryMeta || {}),
    ...routeGeometryMeta,
    road_cache: {
      ...(geometryMeta?.road_cache || {}),
      ...(routeGeometryMeta.road_cache || {}),
    },
  };
}

async function fetchWorkbenchPayloadForRoute(routePath) {
  const sourcePath = payloadUrlForRoute(routePath);
  const cacheKey = sourcePath;
  if (WORKBENCH_PAYLOAD_CACHE.has(cacheKey)) {
    return WORKBENCH_PAYLOAD_CACHE.get(cacheKey);
  }
  const payload = await fetchJson(sourcePath);
  WORKBENCH_PAYLOAD_CACHE.set(cacheKey, payload);
  return payload;
}

function payloadStaticHref(routePath) {
  const normalizedRoute = normalizeRoute(routePath);
  if (normalizedRoute === "/") {
    return relativeFromCurrent(`${state.payloadStaticRoot}/index.json`, { directory: false });
  }
  return relativeFromCurrent(`${state.payloadStaticRoot}${normalizedRoute}index.json`, { directory: false });
}

function payloadUrlForRoute(routePath) {
  const normalizedRoute = normalizeRoute(routePath);
  if (normalizedRoute === state.routePath && state.payloadSource) {
    return state.payloadSource;
  }
  return payloadStaticHref(normalizedRoute);
}

let benchmarkManifestPromise;

function fetchBenchmarkCatalogManifest() {
  if (!benchmarkManifestPromise) {
    benchmarkManifestPromise = loadBenchmarkCatalogManifest().catch(error => {
      benchmarkManifestPromise = null;
      throw error;
    });
  }
  return benchmarkManifestPromise;
}

async function loadBenchmarkCatalogManifest() {
  const path = payloadSidecarHref("benchmarks/catalog.json");
  const response = await fetch(path);
  // Older publications have only the full public index.
  if (response.status === 404) return fetchWorkbenchPayloadForRoute("/benchmarks/");
  if (!response.ok) throw new Error(`Unable to fetch ${path}: ${response.status}`);
  return response.json();
}

function fetchBenchmarkCatalogShard(shard) {
  return fetchJsonMemo(payloadSidecarHref(shard.path));
}

function setStatus(message) {
  state.status.textContent = message;
}

function clearHomePreviewRotation() {
  if (homePreviewRotationTimer) {
    window.clearInterval(homePreviewRotationTimer);
    homePreviewRotationTimer = null;
  }
}

function updateWorkbenchRuntimeParams(values) {
  Object.entries(values).forEach(([key, value]) => {
    if (value === null || value === undefined || value === "") {
      runtimeParams.delete(key);
      return;
    }
    runtimeParams.set(key, String(value));
  });
  const query = runtimeParams.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}`;
  window.history.replaceState({}, "", nextUrl);
}

function setPage(title, intro, breadcrumbs = [], shell = "catalog") {
  clearHomePreviewRotation();
  if (state.title) {
    state.title.textContent = title;
  }
  if (state.intro) {
    state.intro.textContent = intro;
  }
  if (state.layout) {
    state.layout.dataset.shell = shell;
  }
  if (state.aside) {
    // "home" and "listing" are single-column shells: the aside is not part of the page.
    const withoutAside = shell === "home" || shell === "listing";
    state.aside.classList.remove("aside-fit");
    state.aside.style.removeProperty("--aside-max");
    state.aside.hidden = withoutAside;
    state.aside.setAttribute("aria-hidden", withoutAside ? "true" : "false");
  }
  renderBreadcrumbs(breadcrumbs);
}

function renderBreadcrumbs(items) {
  if (!items || items.length === 0) {
    state.breadcrumbs.innerHTML = "";
    return;
  }
  const breadcrumbHtml = items
    .map(
      (item, index) =>
        `${index > 0 ? '<span class="breadcrumb-sep">/</span>' : ""}<a href="${routeHref(item.route_path)}">${escapeHtml(item.label)}</a>`,
    )
    .join("");
  const githubHref = githubBenchmarksHref(items);
  state.breadcrumbs.innerHTML = `${breadcrumbHtml}${githubHref ? renderBenchmarksGithubLink(githubHref) : ""}`;
}

function githubBenchmarksHref(items) {
  if (!items?.length || normalizeRoute(items[0]?.route_path) !== "/benchmarks/") {
    return "";
  }
  const sourceSegments = items
    .map((item) => String(item?.label || "").trim())
    .filter(Boolean);
  if (sourceSegments.length === 0 || sourceSegments[0].toLowerCase() !== "benchmarks") {
    return "";
  }
  // benchmarks/ and benchmarks/<ProblemType>/: a problem type spans several
  // family repositories, so both link to the list of family submodules.
  if (sourceSegments.length < 3) {
    return GITHUB_BENCHMARKS_ROOT;
  }
  const [, problemType, family, ...facets] = sourceSegments;
  const encodedPath = [problemType, ...githubFamilyPathSegments(problemType, facets)]
    .map((segment) => encodePathSegment(segment))
    .join("/");
  return `${GITHUB_FAMILY_REPOSITORY_PREFIX}${encodePathSegment(family)}/tree/${GITHUB_FAMILY_BRANCH}/${encodedPath}`;
}

// Directories of the family repository below <ProblemType>/ for the facets
// of a breadcrumb trail. The trail stops at the size bucket: an instance is a
// file (classic families) or sits in a base directory the trail does not name
// (collections such as Poryos2026). TD instances of a collection are shown
// under the fastest facet, but their path has no metric directory.
function githubFamilyPathSegments(problemType, facets) {
  const sizeIndex = facets.findIndex((segment) => segment.startsWith("n="));
  const directories = sizeIndex >= 0 ? facets.slice(0, sizeIndex + 1) : facets;
  return TIME_DEPENDENT_PROBLEM_TYPES.has(problemType)
    ? directories.filter((segment) => !METRIC_FACETS.has(segment))
    : directories;
}

function renderBenchmarksGithubLink(href) {
  return `<a class="breadcrumb-github-link" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="Open this benchmark path on GitHub" title="Open this benchmark path on GitHub"><img src="${siteAssetHref(GITHUB_ICON_PATH)}" alt="" /></a>`;
}

function renderGithubMiniLink(label, href) {
  return `<a class="mini-link github-mini-link" href="${escapeHtml(href)}" target="_blank" rel="noopener"><img src="${siteAssetHref(GITHUB_ICON_PATH)}" alt="" /> <span>${escapeHtml(label)}</span></a>`;
}

function badge(label, alt = false) {
  return `<span class="badge${alt ? " alt" : ""}">${escapeHtml(label)}</span>`;
}

function badgeWithTitleHtml(labelHtml, title, alt = false) {
  return `<span class="badge${alt ? " alt" : ""}" title="${escapeHtml(title)}">${labelHtml}</span>`;
}

function badgeHtml(labelHtml, alt = false) {
  return `<span class="badge${alt ? " alt" : ""}">${labelHtml}</span>`;
}

function formatCost(value) {
  if (value === null || value === undefined) {
    return "n/a";
  }
  return String(value);
}

function costSpan(value, className = "badge-cost") {
  return `<span class="${className}">${escapeHtml(formatCost(value))}</span>`;
}

// The compact form is the publisher's `compact_cost`: the exact cost rounded
// directly to 2 decimals, ties to even. Rounding the binary64 `cost` here
// instead could change the last digit through double rounding, so an entry
// without that string shows the full binary64 display.
function displayedCost(entry, { compactCost = false } = {}) {
  if (entry?.evaluation?.display_overflow) return "Outside binary64 range";
  const value = entry?.cost;
  if (compactCost && Number.isFinite(value) && !Number.isInteger(value) && typeof entry?.compact_cost === "string") {
    return entry.compact_cost;
  }
  return formatCost(value);
}

// The label of the full binary64 display of a cost. It says "binary64" only
// when that display differs from the 2-decimal headline, which is when a reader
// would otherwise wonder why the page shows two different numbers.
function binary64CostLabel(entry) {
  return displayedCost(entry) === displayedCost(entry, { compactCost: true }) ? "Cost" : "Cost (binary64)";
}

function exactFractionHtml(value) {
  const label = value.denominator === "1" ? value.numerator : `${value.numerator} / ${value.denominator}`;
  return `<code class="exact-fraction">${escapeHtml(label)}</code>`;
}

function evaluationStatRows(entry) {
  const rows = [["Family default", entry.family_profile || "Unspecified"]];
  if (!entry.evaluation) return [...rows, ["Evaluation profile", "Unspecified in this BKS"]];
  const value = entry.evaluation;
  if (value.profile !== entry.family_profile) rows.push(["Evaluation profile", value.profile]);
  rows.push(["Edition", value.benchmark_revision || "Uncertified evaluation"]);
  rows.push(["Exact cost", { html: `<details><summary>Show fraction</summary>${exactFractionHtml(value.authoritative_cost)}</details>` }]);
  return rows;
}

// Escape, then turn `backtick spans` into inline <code> elements.
function formatInlineCode(text) {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

function isHierarchicalObjective(entry) {
  return entry?.objective_function === "HierarchicalVehicleCost";
}

function routesStatValue(entry) {
  if (entry?.num_routes == null) return "";
  if (isHierarchicalObjective(entry)) {
    return { html: `<span class="stat-cost">${escapeHtml(String(entry.num_routes))}</span>` };
  }
  return String(entry.num_routes);
}

function claimInfo(entry) {
  const proof = entry?.optimality;
  if (!proof) return null;
  const family = entry.family_profile || (["Duration", "FleetCostDuration"].includes(entry.objective_function)
    ? "td-binary64-exact-v1" : "binary64-exact-v1");
  const target = proof.target_profile;
  // The store records a claim only under the evaluated profile. Any other target is flagged, not trusted.
  const warning = target === family ? ""
    : `This claim targets ${target || "no profile"}, not the family profile ${family}. Optimality under the family profile is unverified.`;
  const label = proof.status === "solver-reported-optimal" ? "Solver-reported optimal" : "Optimality record";
  return { proof, label, warning, title: warning || `${label} under ${target}.` };
}

function claimTooltip(info, floating = false) {
  return `<span class="claim-tooltip"${floating ? ' popover="manual"' : ""} aria-hidden="true">${escapeHtml(info.title)}</span>`;
}

function claimBadge(info, focusable = true) {
  if (!info) return "";
  const warning = info.warning ? ` <span class="claim-flag" aria-label="Profile warning">⚠</span>` : "";
  return `<span class="badge optimal claim-badge" role="note"${focusable ? ' tabindex="0"' : ""} title="${escapeHtml(info.title)}" aria-label="${escapeHtml(info.title)}">${optimalBadgeIconHtml()}${escapeHtml(info.label)}${warning}${claimTooltip(info)}</span>`;
}

function optimalityStatRows(entry) {
  const info = claimInfo(entry);
  if (!info) return [];
  const proof = info.proof;
  const rows = [["Optimality", { html: claimBadge(info) }], ["Claim target", proof.target_profile || "Unspecified"]];
  if (info.warning) rows.push(["Profile warning", { html: `<span class="claim-warning">⚠ ${escapeHtml(info.warning)}</span>` }]);
  if (proof.solver) rows.push(["Solver", proof.solver]);
  if (proof.campaign) rows.push(["Campaign", proof.campaign]);
  return rows;
}

// Check-badge icon marking a BKS that carries a solver claim of optimality.
function optimalBadgeIconHtml() {
  return `<img class="optimal-badge-icon" src="${siteAssetHref(OPTIMAL_BADGE_ICON_PATH)}" alt="" aria-hidden="true" />`;
}

// A BKS cost as the link to its JSON record. A claim of optimality rides on the
// link (check icon, tooltip), which is why setupCatalogClaimTooltips looks for
// `.bks-cost-link.optimal`.
function bksCostLink(entry) {
  const info = claimInfo(entry);
  const icon = info ? optimalBadgeIconHtml() : "";
  const flag = info?.warning ? ' <span class="claim-flag" aria-label="Profile warning">⚠</span>' : "";
  const label = `${icon}${costSpan(displayedCost(entry, { compactCost: true }))}${flag}`;
  const describes = [info?.title, formatObjectiveBadge(entry).title].filter(Boolean);
  if (!entry.artifact_path) {
    return `<span class="bks-cost" title="${escapeHtml(describes.join(" · "))}">${label}</span>`;
  }
  const title = [...describes, "Open BKS JSON"].join(" · ");
  return `<a class="bks-cost bks-cost-link${info ? " optimal" : ""}" href="${artifactHref(entry.artifact_path)}" target="_blank" rel="noopener" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${label}<span class="bks-cost-glyph" aria-hidden="true">↗</span>${info ? claimTooltip(info, true) : ""}</a>`;
}

function setupCatalogClaimTooltips() {
  let active = null;
  const dismiss = () => {
    if (active?.matches(":popover-open")) active.hidePopover();
    active = null;
  };
  const position = () => {
    if (!active?.isConnected) { active = null; return; }
    const anchor = active.parentElement.getBoundingClientRect();
    const tip = active.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - tip.width - 8));
    const top = anchor.bottom + tip.height + 8 <= window.innerHeight
      ? anchor.bottom + 4 : Math.max(4, anchor.top - tip.height - 4);
    active.style.left = `${left}px`;
    active.style.top = `${top}px`;
  };
  function show(event) {
    const chip = event.target.closest?.(".bks-cost-link.optimal");
    const tip = chip?.querySelector(".claim-tooltip[popover]");
    if (!tip?.showPopover || active === tip) return;
    dismiss();
    active = tip;
    tip.showPopover();
    position();
  }
  function leave(event) {
    const chip = active?.parentElement;
    if (!chip?.contains(event.target) || chip.contains(event.relatedTarget)) return;
    if (event.type === "pointerout" && chip.matches(":focus-visible")) return;
    if (event.type === "focusout" && chip.matches(":hover")) return;
    dismiss();
  }
  document.addEventListener("pointerover", show);
  document.addEventListener("focusin", show);
  document.addEventListener("pointerout", leave);
  document.addEventListener("focusout", leave);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") dismiss(); });
  document.addEventListener("scroll", position, true);
  window.addEventListener("resize", position);
}

// The one-sentence reading of a BKS value, used as the tooltip of its cost.
function formatObjectiveBadge(entry) {
  const costPlain = displayedCost(entry, { compactCost: true });
  if (isHierarchicalObjective(entry) && entry.num_routes != null) {
    return { title: `Hierarchical objective: vehicles / cost = ${entry.num_routes} / ${costPlain}` };
  }
  if (entry.num_routes != null) {
    return { title: `Mono-cost objective: vehicles / cost = ${entry.num_routes} / ${costPlain}` };
  }
  return { title: `Mono-cost objective: cost = ${costPlain}` };
}

function renderCard(title, body) {
  return `<section class="card"><h2>${escapeHtml(title)}</h2>${body}</section>`;
}

function renderMarkdownInline(value) {
  // Protect inline-code spans first so their contents (e.g. `t*`, snake_case)
  // are never touched by the emphasis passes below.
  const codeSpans = [];
  let text = escapeHtml(value).replace(/`([^`]+)`/g, (_match, code) => {
    codeSpans.push(code);
    return `@@CODE${codeSpans.length - 1}@@`;
  });
  text = text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_match, label, href) => {
      return `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return text.replace(/@@CODE(\d+)@@/g, (_match, index) => `<code>${codeSpans[Number(index)]}</code>`);
}

function renderMarkdownBlocks(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const blocks = [];
  let paragraph = [];
  let listItems = [];
  let quoteLines = [];
  let codeLines = [];
  let inCodeBlock = false;
  let codeLanguage = "";

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push(`<p>${renderMarkdownInline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(`<ul>${listItems.map((item) => `<li>${renderMarkdownInline(item)}</li>`).join("")}</ul>`);
    listItems = [];
  };
  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    blocks.push(`<blockquote>${renderMarkdownBlocks(quoteLines.join("\n"))}</blockquote>`);
    quoteLines = [];
  };
  const flushCode = () => {
    if (codeLines.length === 0 && !codeLanguage) return;
    const languageClass = codeLanguage ? ` class="language-${escapeHtml(codeLanguage)}"` : "";
    blocks.push(`<pre class="mono-block"><code${languageClass}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
    codeLines = [];
    codeLanguage = "";
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (inCodeBlock) {
        flushCode();
        inCodeBlock = false;
      } else {
        flushAll();
        inCodeBlock = true;
        codeLanguage = trimmed.slice(3).trim();
        codeLines = [];
      }
      continue;
    }
    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }
    if (!trimmed) {
      flushParagraph();
      flushList();
      flushQuote();
      continue;
    }
    const headingMatch = trimmed.match(/^(#{1,5})\s+(.+)$/);
    if (headingMatch) {
      flushAll();
      const level = headingMatch[1].length;
      blocks.push(`<h${level}>${renderMarkdownInline(headingMatch[2].trim())}</h${level}>`);
      continue;
    }
    if (trimmed.startsWith(">")) {
      flushParagraph();
      flushList();
      quoteLines.push(trimmed.replace(/^>\s?/, ""));
      continue;
    }
    if (trimmed.startsWith("- ")) {
      flushParagraph();
      flushQuote();
      listItems.push(trimmed.slice(2).trim());
      continue;
    }
    flushList();
    flushQuote();
    paragraph.push(trimmed);
  }
  if (inCodeBlock) {
    flushCode();
  }
  flushAll();
  return blocks.join("");
}

function renderStatGrid(entries) {
  return `<dl class="stat-grid">${entries
    .map(([label, value]) => {
      const valueHtml = value && typeof value === "object" && typeof value.html === "string"
        ? value.html
        : escapeHtml(value);
      return `<dt>${escapeHtml(label)}</dt><dd>${valueHtml}</dd>`;
    })
    .join("")}</dl>`;
}

// The sub-listings of a family (its sizes, places, variants) as a wrap of links
// with their instance counts: a vertical list spent a line of the column per
// entry, and a family can have a hundred places.
function renderSubrouteList(title, entries) {
  if (!entries || entries.length === 0) {
    return "";
  }
  return renderCard(
    title,
    `<div class="subroute-chips${entries.length > 12 ? " scroll" : ""}">${entries
      .map(
        (entry) =>
          `<a class="selector-chip" href="${routeHref(entry.route_path)}" title="${escapeHtml(entry.instance_count)} instances · ${escapeHtml(entry.bks_count)} BKS">${escapeHtml(entry.label)} <span class="chip-count">${escapeHtml(entry.instance_count)}</span></a>`,
      )
      .join("")}</div>`,
  );
}

function renderFacetList(facets) {
  if (!facets || facets.length === 0) {
    return "";
  }
  return renderCard(
    "Filters",
    facets
      .map(
        (facet) =>
          `<div class="mini-card"><h3>${escapeHtml(facet.label)}</h3><div class="chip-row">${facet.options
            .map((option) => `<span class="badge">${escapeHtml(option.label)} · ${escapeHtml(option.count)}</span>`)
            .join("")}</div></div>`,
      )
      .join(""),
  );
}

// ── Filter controls shared by the family pages, the index results and the workbench ──

// A size filter is a range of customer counts, "low-high", or one count.
// Anything else (an empty string, a stale link) is no filter.
function parseSizeRange(text) {
  const match = String(text ?? "").match(/^(\d+)(?:-(\d+))?$/);
  if (!match) return null;
  const first = Number(match[1]);
  const second = match[2] === undefined ? first : Number(match[2]);
  return { low: Math.min(first, second), high: Math.max(first, second) };
}

function sizeRangeMatches(text, count) {
  const range = parseSizeRange(text);
  return !range || (Number(count) >= range.low && Number(count) <= range.high);
}

// A size range as a slider with two thumbs. It steps over the sizes that exist
// (25, 50, 100, 200, ...), not over every integer: a published family has a few
// sizes spread over two orders of magnitude, and a linear scale would put most
// of them within a few pixels of each other.
// What a thumb of the size slider stands for. Its numeric value is the index of
// a stop, which means nothing when read out, so assistive technology gets the size.
function rangeValueText(size, label) {
  return `${size} ${String(label || "").toLowerCase()}`.trim();
}

function renderRangeFilter({ key, label, values, selected }) {
  const sizes = [...new Set((values || []).map(Number).filter(Number.isFinite))].sort((left, right) => left - right);
  const range = parseSizeRange(selected);
  if (sizes.length < 2) {
    // Nothing to slide over. A range that is applied must still be in sight and
    // removable: it goes on filtering the list and what the other controls offer.
    if (!range) return "";
    const applied = range.low === range.high ? String(range.low) : `${range.low} to ${range.high}`;
    return `<div class="field chip-filter" role="group" aria-label="${escapeHtml(label)}"><span>${escapeHtml(label)}</span><div class="chip-row"><button type="button" class="selector-chip active" data-filter-chip="${escapeHtml(key)}" data-value="${escapeHtml(selected)}" aria-pressed="true" title="Remove this size range">${escapeHtml(applied)} <span class="chip-count" aria-hidden="true">×</span></button></div></div>`;
  }
  const last = sizes.length - 1;
  let lowIndex = 0;
  let highIndex = last;
  if (range) {
    // The thumbs sit on the first and last existing size inside the range.
    const first = sizes.findIndex((size) => size >= range.low);
    let lastInside = -1;
    sizes.forEach((size, index) => { if (size <= range.high) lastInside = index; });
    if (first !== -1 && lastInside >= first) {
      lowIndex = first;
      highIndex = lastInside;
    } else {
      lowIndex = highIndex = first === -1 ? last : first;
    }
  }
  const text = range ? (range.low === range.high ? String(range.low) : `${range.low} to ${range.high}`) : `${sizes[0]} to ${sizes[last]}`;
  const left = (lowIndex / last) * 100;
  const right = (1 - highIndex / last) * 100;
  return `<div class="field range-filter" data-range-filter="${escapeHtml(key)}" data-range-values="${sizes.join(",")}" data-range-label="${escapeHtml(label)}"><span>${escapeHtml(label)} <output data-range-output>${escapeHtml(text)}</output></span><div class="range-slider"><div class="range-slider-fill" data-range-fill style="left:${left.toFixed(2)}%;right:${right.toFixed(2)}%"></div><input type="range" min="0" max="${last}" step="1" value="${lowIndex}" data-range-low aria-label="${escapeHtml(label)}: fewest" aria-valuetext="${escapeHtml(rangeValueText(sizes[lowIndex], label))}" /><input type="range" min="0" max="${last}" step="1" value="${highIndex}" data-range-high aria-label="${escapeHtml(label)}: most" aria-valuetext="${escapeHtml(rangeValueText(sizes[highIndex], label))}" /></div></div>`;
}

const CHIP_FILTER_MAX_OPTIONS = 5;

// A filter as a row of toggles while its choices are few enough to read at a
// glance: one click instead of opening a list, and the choices are on the page
// before any is made. A longer list stays a select. `options` is
// [{ value, label, count }]; a control that offers no choice returns "".
// `withAll: false` is for a choice that always has a value (the problem class
// and family of the workbench).
function renderChoiceFilter({ key, label, options, selected, selectAttribute, keepWhenSingle = false, withAll = true }) {
  if (options.length === 0 || (options.length === 1 && !selected && !keepWhenSingle)) return "";
  if (options.length > CHIP_FILTER_MAX_OPTIONS) {
    return `<label class="field"><span>${escapeHtml(label)}</span><select ${selectAttribute}="${escapeHtml(key)}">${withAll ? '<option value="">All</option>' : ""}${options.map((option) => `<option value="${escapeHtml(option.value)}"${option.value === selected ? " selected" : ""}>${escapeHtml(option.label)} (${escapeHtml(option.count)})</option>`).join("")}</select></label>`;
  }
  const chip = (value, text, count, active) =>
    `<button type="button" class="selector-chip${active ? " active" : ""}" data-filter-chip="${escapeHtml(key)}" data-value="${escapeHtml(value)}" aria-pressed="${active ? "true" : "false"}">${escapeHtml(text)}${count == null ? "" : ` <span class="chip-count">${escapeHtml(count)}</span>`}</button>`;
  return `<div class="field chip-filter" role="group" aria-label="${escapeHtml(label)}"><span>${escapeHtml(label)}</span><div class="chip-row">${withAll ? chip("", "All", null, !selected) : ""}${options.map((option) => chip(option.value, option.label, option.count, option.value === selected)).join("")}</div></div>`;
}

// Wires the controls above inside `root`: onChange(key, value, focusSelector)
// fires for a chip click, a select change and a released slider thumb. A change
// re-renders the controls, so the caller is handed the selector of the control
// that was used and puts the focus back on it (keyboard users keep their place).
function bindFilterControls(root, selectAttribute, onChange) {
  const quoted = (value) => String(value).replace(/["\\]/g, "\\$&");
  root.querySelectorAll(`[${selectAttribute}]`).forEach((select) => {
    select.addEventListener("change", () => {
      const key = select.getAttribute(selectAttribute);
      onChange(key, select.value, `[${selectAttribute}="${quoted(key)}"]`);
    });
  });
  root.querySelectorAll("[data-filter-chip]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.dataset.filterChip;
      // Clicking the chosen chip again clears it, like its "All" neighbour.
      const value = button.classList.contains("active") ? "" : button.dataset.value;
      onChange(key, value, `[data-filter-chip="${quoted(key)}"][data-value="${quoted(value)}"]`);
    });
  });
  root.querySelectorAll("[data-range-filter]").forEach((box) => {
    const sizes = box.dataset.rangeValues.split(",").map(Number);
    const last = sizes.length - 1;
    const low = box.querySelector("[data-range-low]");
    const high = box.querySelector("[data-range-high]");
    const fill = box.querySelector("[data-range-fill]");
    const output = box.querySelector("[data-range-output]");
    const label = box.dataset.rangeLabel || "";
    const paint = () => {
      const lowIndex = Number(low.value);
      const highIndex = Number(high.value);
      low.setAttribute("aria-valuetext", rangeValueText(sizes[lowIndex], label));
      high.setAttribute("aria-valuetext", rangeValueText(sizes[highIndex], label));
      fill.style.left = `${(lowIndex / last) * 100}%`;
      fill.style.right = `${(1 - highIndex / last) * 100}%`;
      output.textContent = lowIndex === highIndex ? String(sizes[lowIndex]) : `${sizes[lowIndex]} to ${sizes[highIndex]}`;
      // Two thumbs on the last stop: only the lower one can still move, so it goes on top.
      low.style.zIndex = lowIndex >= last ? "3" : "";
    };
    const commit = (thumb) => () => {
      const lowIndex = Number(low.value);
      const highIndex = Number(high.value);
      const value = lowIndex === 0 && highIndex === last ? "" : `${sizes[lowIndex]}-${sizes[highIndex]}`;
      onChange(box.dataset.rangeFilter, value, `[data-range-filter="${quoted(box.dataset.rangeFilter)}"] [data-range-${thumb}]`);
    };
    low.addEventListener("input", () => { if (Number(low.value) > Number(high.value)) low.value = high.value; paint(); });
    high.addEventListener("input", () => { if (Number(high.value) < Number(low.value)) high.value = low.value; paint(); });
    low.addEventListener("change", commit("low"));
    high.addEventListener("change", commit("high"));
    paint();
  });
}

const COLLECTION_FILTER_QUERY_KEYS = {
  size_bucket: "size",
  historical_topology_type: "topology",
  historical_tw_type: "tw",
  place_slug: "city",
  objective_function: "objective",
  has_bks: "bks",
};

function collectionFacetValues(item, key) {
  if (key === "size_bucket") return [item.locator?.size_bucket || ""];
  if (key === "historical_topology_type") return [item.historical_topology_type || ""];
  if (key === "historical_tw_type") return [item.historical_tw_type || ""];
  if (key === "place_slug") return [item.place_slug || item.locator?.place_slug || ""];
  if (key === "objective_function") return (item.objective_availability || []).map((entry) => entry.objective_function);
  if (key === "has_bks") return [item.bks_count > 0 ? "yes" : "no"];
  return [];
}

function collectionItemMatchesFacets(item, ignoredKey = null) {
  return Object.keys(COLLECTION_FILTER_QUERY_KEYS).every((key) => {
    const selected = state.collectionFilters[key];
    if (key === ignoredKey || !selected) return true;
    // Size is a range of customer counts, not one bucket.
    if (key === "size_bucket") return sizeRangeMatches(selected, item.num_customers);
    return collectionFacetValues(item, key).includes(selected);
  });
}

// A link from before the slider names one size bucket ("n=100"). It becomes the
// range of customer counts that bucket holds, so it selects the same instances.
function migrateSizeBucketFilter(payload) {
  const selected = state.collectionFilters.size_bucket;
  if (!selected || parseSizeRange(selected)) return;
  const counts = payload.items.filter((item) => item.locator?.size_bucket === selected).map((item) => item.num_customers).filter(Number.isFinite);
  state.collectionFilters.size_bucket = counts.length > 0 ? `${minOf(counts)}-${maxOf(counts)}` : "";
}

function collectionFacetOptions(payload, facet) {
  const labels = new Map((facet.options || []).map((option) => [option.value, option.label]));
  const counts = new Map();
  payload.items.filter((item) => collectionItemMatchesFacets(item, facet.key)).forEach((item) => {
    new Set(collectionFacetValues(item, facet.key).filter(Boolean)).forEach((value) => {
      counts.set(value, (counts.get(value) || 0) + 1);
    });
  });
  return Array.from(counts, ([value, count]) => ({ value, label: labels.get(value) || value, count }))
    .sort((left, right) => String(left.label).localeCompare(String(right.label), undefined, { numeric: true }));
}

// One facet of a family page as the control that suits it: a slider for the
// size, toggles for a handful of choices, a select for a long list.
function renderCollectionFilterControl(payload, facet) {
  const selected = state.collectionFilters[facet.key];
  if (facet.key === "size_bucket") {
    const values = payload.items.filter((item) => collectionItemMatchesFacets(item, facet.key)).map((item) => item.num_customers);
    return renderRangeFilter({ key: facet.key, label: "Customers", values, selected });
  }
  const options = collectionFacetOptions(payload, facet);
  if (selected && !options.some((option) => option.value === selected)) {
    const sourceOption = (facet.options || []).find((option) => option.value === selected);
    options.push({ value: selected, label: sourceOption?.label || selected, count: 0 });
  }
  // Codes gain their words and places read as names, as in the table beside the filters.
  const readable = (option) => {
    if (facet.key === "place_slug") return placeLabel(option.label);
    if (facet.key === "historical_topology_type" && TOPOLOGY_LABELS[option.value]) return `${option.value} · ${TOPOLOGY_LABELS[option.value]}`;
    if (facet.key === "historical_tw_type" && TW_TYPE_LABELS[option.value]) return `${option.value} · ${TW_TYPE_LABELS[option.value]}`;
    return option.label;
  };
  return renderChoiceFilter({
    key: facet.key,
    label: facet.label,
    options: options.map((option) => ({ ...option, label: readable(option) })),
    selected,
    selectAttribute: "data-collection-filter",
  });
}

function collectionSearchMatches(item) {
  const search = state.collectionFilters.search.trim().toLowerCase();
  if (!search) return true;
  return `${item.display_name || ""} ${item.instance_id || ""} ${item.base_instance || ""}`.toLowerCase().includes(search);
}

function normalizeCollectionSort(value) {
  // A stale or hand-written ?sort= must not reach the comparator.
  return ["size-name", "name", "cost", "routes"].includes(value) ? value : "size-name";
}

function costRatio(entry) {
  const exact = entry.evaluation?.authoritative_cost;
  if (exact) return [BigInt(exact.numerator), BigInt(exact.denominator)];
  // Legacy payloads carry the binary64 display only. Recover that value on an exact tie-break.
  let value = entry.cost;
  let denominator = 1n;
  while (!Number.isInteger(value)) {
    value *= 2;
    denominator *= 2n;
  }
  return [BigInt(value), denominator];
}

function compareCostEntries(left, right, direction) {
  if (!left || !right) return left ? -1 : (right ? 1 : 0);
  if (left.cost !== right.cost) {
    if (left.cost == null) return direction;  // A certified overflow exceeds every finite display.
    if (right.cost == null) return -direction;
    return (left.cost < right.cost ? -1 : 1) * direction;
  }
  const [ln, ld] = costRatio(left);
  const [rn, rd] = costRatio(right);
  const diff = ln * rd - rn * ld;
  return (diff < 0n ? -1 : (diff > 0n ? 1 : 0)) * direction;
}

function lowestCostEntry(item, objective) {
  let lowest = null;
  for (const entry of item.objective_availability || []) {
    if (objective && entry.objective_function !== objective) continue;
    if (entry.cost == null && !entry.evaluation?.display_overflow) continue;
    if (!lowest || compareCostEntries(entry, lowest, 1) < 0) lowest = entry;
  }
  return lowest;
}

function collectionObjectiveNumber(item, field) {
  // The best BKS value of an item, restricted to the objective filter when one is set.
  const objective = state.collectionFilters.objective_function;
  const values = (item.objective_availability || [])
    .filter((entry) => !objective || entry?.objective_function === objective)
    .map((entry) => Number(entry?.[field]))
    .filter(Number.isFinite);
  return values.length > 0 ? minOf(values) : null;
}

function compareCollectionItems(left, right) {
  const sort = state.collectionFilters.sort;
  const byName = left.display_name.localeCompare(right.display_name, undefined, { numeric: true });
  if (sort === "name") return byName;
  if (sort === "cost" || sort === "routes") {
    const objective = state.collectionFilters.objective_function;
    const cmp = sort === "cost"
      ? compareCostEntries(lowestCostEntry(left, objective), lowestCostEntry(right, objective), 1)
      : compareCatalogNumber(collectionObjectiveNumber(left, "num_routes"), collectionObjectiveNumber(right, "num_routes"), 1);
    return (
      cmp ||
      left.num_customers - right.num_customers ||
      byName
    );
  }
  return left.num_customers - right.num_customers || byName;
}

function filteredCollectionItems(payload) {
  return payload.items
    .filter((item) => collectionItemMatchesFacets(item) && collectionSearchMatches(item))
    .slice()
    .sort(compareCollectionItems);
}

function syncCollectionFilterUrl() {
  const params = new URLSearchParams(window.location.search);
  Object.entries(COLLECTION_FILTER_QUERY_KEYS).forEach(([stateKey, queryKey]) => {
    const value = state.collectionFilters[stateKey];
    if (value) params.set(queryKey, value);
    else params.delete(queryKey);
  });
  if (state.collectionFilters.search) params.set("q", state.collectionFilters.search);
  else params.delete("q");
  if (state.collectionFilters.sort !== "size-name") params.set("sort", state.collectionFilters.sort);
  else params.delete("sort");
  const query = params.toString();
  window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
}

function renderCollectionFilterCard(payload, matchingCount) {
  return renderCard(
    "Filter instances",
    `<div class="collection-filter-grid">${(payload.filter_facets || []).map((facet) => renderCollectionFilterControl(payload, facet)).join("")}<label class="field"><span>Search</span><input data-collection-search type="search" value="${escapeHtml(state.collectionFilters.search)}" placeholder="Instance or base name" /></label><label class="field"><span>Sort</span><select data-collection-sort><option value="size-name">Size, name</option><option value="name">Name</option><option value="cost">BKS cost</option><option value="routes">Routes</option></select></label></div><div class="collection-filter-foot"><p class="meta-line" data-collection-count>${matchingCount} of ${payload.items.length} instances</p><button class="mini-link" type="button" data-collection-reset>Reset filters</button></div>`,
  );
}

// The four problem classes spelled out: the acronym alone tells a newcomer nothing.
const PROBLEM_TYPE_NAMES = {
  CVRP: "Capacitated vehicle routing",
  VRPTW: "Vehicle routing with time windows",
  TDVRPTW: "Time-dependent vehicle routing with time windows",
  TDVRP: "Time-dependent vehicle routing",
};

// "2 families · 510 instances · 510 BKS", where a line break can only fall
// between two facts, never between a number and its unit.
function countLine(parts) {
  const kept = parts.filter(Boolean);
  return `<p class="count-line">${kept.map((part, index) => `<span>${escapeHtml(part)}${index < kept.length - 1 ? " ·" : ""}</span>`).join(" ")}</p>`;
}

function customerRangeText(low, high) {
  if (low == null || high == null) return "";
  return low === high ? `${low} customers` : `${low} to ${high} customers`;
}

// What each problem class adds to plain capacitated routing. The four acronyms
// differ by exactly these two constraints, which the names alone do not teach.
const PROBLEM_TYPE_FEATURES = {
  CVRP: { timeWindows: false, timeDependent: false },
  VRPTW: { timeWindows: true, timeDependent: false },
  TDVRPTW: { timeWindows: true, timeDependent: true },
  TDVRP: { timeWindows: false, timeDependent: true },
};

// A yes/no cell. The words are for screen readers on a wide screen and for
// everyone once the columns stack, where a bare tick would mean nothing.
function featureCell(present, label) {
  return present
    ? `<div class="listing-cell-mark"><span class="listing-mark" aria-hidden="true">✓</span><span class="listing-unit"> ${escapeHtml(label)}</span></div>`
    : `<div class="listing-cell-mark listing-cell-empty"><span class="meta-line" aria-hidden="true">–</span><span class="listing-unit"> no ${escapeHtml(label)}</span></div>`;
}

// The problem classes, one row each, in the same row list as the families of a
// problem page. The feature columns exist only while every listed class is one
// this page knows the constraints of.
function renderProblemRows(problems) {
  const showFeatures = problems.length > 0 && problems.every((problem) => PROBLEM_TYPE_FEATURES[problem.problem_type]);
  const head = `<div class="listing-row listing-row-head" aria-hidden="true"><span>Problem class</span>${showFeatures ? '<span class="listing-cell-mark">Time windows</span><span class="listing-cell-mark">Time-dependent</span>' : ""}<span class="listing-cell-num">Families</span><span class="listing-cell-num">Instances</span><span>Objectives</span><span></span></div>`;
  const rows = problems
    .map((problem) => {
      const fullName = PROBLEM_TYPE_NAMES[problem.problem_type];
      const features = PROBLEM_TYPE_FEATURES[problem.problem_type];
      const featureCells = showFeatures
        ? `${featureCell(features.timeWindows, "time windows")}${featureCell(features.timeDependent, "time-dependent travel times")}`
        : "";
      const bksNote = problem.bks_count === problem.instance_count
        ? ""
        : `<div class="listing-note">${escapeHtml(problem.bks_count)} BKS</div>`;
      const objectives = (problem.supported_objective_functions || []).map((objective) => badge(objective, true)).join("");
      return `<div class="listing-row" role="listitem"><div class="listing-cell-main"><a class="listing-name" href="${routeHref(problem.route_path)}">${escapeHtml(problem.problem_type)}</a>${fullName ? `<p class="listing-summary">${escapeHtml(fullName)}</p>` : ""}</div>${featureCells}<div class="listing-cell-num">${escapeHtml(problem.family_count)}<span class="listing-unit"> ${problem.family_count === 1 ? "family" : "families"}</span></div><div class="listing-cell-num">${escapeHtml(problem.instance_count)}<span class="listing-unit"> instances</span>${bksNote}</div><div class="badge-row">${objectives}</div><span class="listing-chevron" aria-hidden="true">→</span></div>`;
    })
    .join("");
  return `<div class="listing-table problem-listing${showFeatures ? " with-features" : ""}" role="list">${head}${rows}</div>`;
}

// Which family exists under which problem class, with its instance count. A
// family such as Poryos2026 lives under all four; the problem pages each show
// one column of this, and nothing else shows it whole. Every count is a link to
// that family's page.
function renderFamilyMatrix(pairs, problems) {
  const columns = problems.map((problem) => problem.problem_type);
  const byFamily = new Map();
  for (const pair of pairs) {
    if (!byFamily.has(pair.family)) byFamily.set(pair.family, new Map());
    byFamily.get(pair.family).set(pair.problem, pair);
  }
  const families = [...byFamily.keys()].sort(compareCatalogText);
  if (families.length === 0 || columns.length === 0) return "";
  const head = `<tr><th scope="col">Family</th>${problems.map((problem) => `<th scope="col" class="matrix-num"><a href="${routeHref(problem.route_path)}">${escapeHtml(problem.problem_type)}</a></th>`).join("")}<th scope="col" class="matrix-num">All</th></tr>`;
  const rows = families
    .map((family) => {
      const cells = columns
        .map((problem) => {
          const pair = byFamily.get(family).get(problem);
          return pair
            ? `<td class="matrix-num"><a href="${routeHref(pair.routePath)}" title="${escapeHtml(family)} under ${escapeHtml(problem)}: ${escapeHtml(pair.count)} instances">${escapeHtml(pair.count)}</a></td>`
            : '<td class="matrix-num matrix-empty"><span aria-hidden="true">–</span><span class="visually-hidden">none</span></td>';
        })
        .join("");
      const total = [...byFamily.get(family).values()].reduce((sum, pair) => sum + pair.count, 0);
      return `<tr><th scope="row">${escapeHtml(family)}</th>${cells}<td class="matrix-num matrix-total">${escapeHtml(total)}</td></tr>`;
    })
    .join("");
  return `<section class="listing-section"><h2 class="listing-heading">Families by problem class</h2><p class="meta-line">Instances of each family under each problem class. A count opens that family.</p><div class="table-wrap"><table class="family-matrix"><thead>${head}</thead><tbody>${rows}</tbody></table></div></section>`;
}

function renderHomeStats(payload) {
  const stats = [
    ["Problem classes", payload.counts.problem_count],
    ["Benchmark families", payload.counts.family_count],
    ["Instances", payload.counts.instance_count],
    ["Validated BKS", payload.counts.bks_count],
  ];
  return `<div class="home-stats" aria-label="Catalog overview">${stats
    .map(
      ([label, value]) =>
        `<div class="home-stat"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`,
    )
    .join("")}</div>`;
}

// Home catalog rows per the merged demo: one row per problem class with the
// family tag chips, the objective column, and a fading rule between rows.
const HOME_PROBLEM_DESCRIPTIONS = {
  CVRP: "Capacitated routing on generated city road graphs",
  VRPTW: "Capacity + time windows",
  TDVRPTW: "Time-dependent travel times + windows, ATF sidecars",
  TDVRP: "Time-dependent, no windows, unpruned search spaces",
};

const HOME_PROBLEM_TAG_TONES = {
  CVRP: "tag-am",
  VRPTW: "tag-cy",
  TDVRPTW: "tag-acc",
  TDVRP: "tag-cor",
};

function renderHomeCatalogRow(problem) {
  const tone = HOME_PROBLEM_TAG_TONES[problem.problem_type] || "tag-acc";
  const description = HOME_PROBLEM_DESCRIPTIONS[problem.problem_type] || `${escapeHtml(problem.instance_count)} instances`;
  const familyChips = (problem.benchmark_names || [])
    .map((name) => `<span class="badge ${tone}">${escapeHtml(name)}</span>`)
    .join("");
  const objectives = (problem.supported_objective_functions || []).join(" · ");
  return `<a class="catalog-row" href="${routeHref(problem.route_path)}">
    <div class="catalog-row-name">${escapeHtml(problem.problem_type)}</div>
    <div class="catalog-row-desc">${escapeHtml(description)}<div class="catalog-row-tags">${familyChips}</div></div>
    <div class="catalog-row-obj">${escapeHtml(objectives)}</div>
    <div class="catalog-row-arrow" aria-hidden="true">→</div>
  </a>`;
}

function renderHomePreviewFallback(payload) {
  return `<div class="home-preview-showcase">
    <article class="home-preview-card home-preview-fallback">
      <h3>Instance Visuals</h3>
      <p>Open the catalog or workbench to inspect route SVGs and OSM-backed road geometry for published instances.</p>
      <div class="inline-actions">
        <a class="button-link primary" href="${routeHref(payload.workbench_route_path)}">Open Workbench</a>
        <a class="button-link" href="${routeHref(payload.benchmarks_route_path)}">Browse benchmarks</a>
      </div>
    </article>
  </div>`;
}

function renderHomePreviewCard(sample, previewMarkup) {
  const summary = sample?.instancePayload?.summary || {};
  const entry = sample?.preview?.selectedEntry || null;
  const routePath = sample?.instancePayload?.route_path || "";
  const title = [sample?.instancePayload?.title, summary.benchmark_name].filter(Boolean).join(" · ");
  const statusChip = claimBadge(claimInfo(entry), false) || (entry ? badge(entry.method || "BKS") : "");
  const metaParts = [
    summary.problem_type,
    summary.metric_variant,
    summary.num_customers != null ? `n=${summary.num_customers}` : "",
    entry ? `${entry.objective_function} ${displayedCost(entry, { compactCost: true })}` : "",
  ].filter(Boolean);
  return `<a class="home-preview-card" href="${routeHref(routePath)}">
    <div class="home-preview-kicker">Featured instance</div>
    ${previewMarkup}
    <div class="home-preview-title">${escapeHtml(title)}</div>
    <div class="home-preview-meta">${escapeHtml(metaParts.join(" · "))} ${statusChip}</div>
  </a>`;
}

function renderHomePreviewMarkup(sample) {
  const { instancePayload, preview } = sample;
  const summary = instancePayload.summary || {};
  const straightPreview = renderPreviewSvg(preview.instanceData, preview.selectedBksData, preview.selectedEntry, {
    compactCost: true,
    metricVariant: summary.metric_variant,
    viewerRenderMode: "straight_line",
    roadCacheStatus: "not_applicable",
  });
  const hasRoadPreview = summary.viewer_render_mode === "cached_road" && summary.road_cache_status === "complete" && preview.geometryMeta;
  const roadPreview = hasRoadPreview
    ? renderPreviewSvg(preview.instanceData, preview.selectedBksData, preview.selectedEntry, {
        compactCost: true,
        geometryMeta: preview.geometryMeta,
        metricVariant: summary.metric_variant,
        viewerRenderMode: summary.viewer_render_mode,
        roadCacheStatus: summary.road_cache_status,
      })
    : `<div class="empty-state">No cached road sidecar is available for this sample. Open the workbench to inspect available map layers.</div>`;
  return hasRoadPreview ? roadPreview : straightPreview;
}

function renderHomePreviewDots(activeIndex, count) {
  if (count <= 1) {
    return "";
  }
  return `<div class="home-preview-dots" aria-hidden="true">${Array.from(
    { length: count },
    (_, index) => `<span class="home-preview-dot${index === activeIndex ? " active" : ""}"></span>`,
  ).join("")}</div>`;
}

function renderHomePreviewFrame(sample, activeIndex, count) {
  return `${renderHomePreviewCard(sample, renderHomePreviewMarkup(sample))}${renderHomePreviewDots(activeIndex, count)}`;
}

function renderHomePreviewShowcase(payload, samples) {
  const library = Array.isArray(samples)
    ? samples.filter((sample) => sample?.instancePayload && sample?.preview)
    : [];
  if (library.length === 0) {
    return renderHomePreviewFallback(payload);
  }

  return `<div class="home-preview-showcase" data-home-preview-showcase>
    ${renderHomePreviewFrame(library[0], 0, library.length)}
  </div>`;
}

function renderHomePreviewSkeleton() {
  return `<div class="home-preview-showcase home-preview-loading" data-home-preview-showcase aria-busy="true">
    <article class="home-preview-card home-preview-skeleton" aria-hidden="true">
      <div class="home-preview-skeleton-frame">
        <div class="home-preview-skeleton-spinner"></div>
      </div>
    </article>
    <span class="visually-hidden">Loading instance preview…</span>
  </div>`;
}

function fillHomePreviewShowcase(payload, samples) {
  const showcase = state.stage?.querySelector("[data-home-preview-showcase]");
  if (!showcase) {
    return;
  }
  const library = Array.isArray(samples)
    ? samples.filter((sample) => sample?.instancePayload && sample?.preview)
    : [];
  showcase.classList.remove("home-preview-loading");
  showcase.removeAttribute("aria-busy");
  if (library.length === 0) {
    showcase.outerHTML = renderHomePreviewFallback(payload);
    return;
  }
  showcase.dataset.activeIndex = "0";
  showcase.innerHTML = renderHomePreviewFrame(library[0], 0, library.length);
}

function homePreviewSampleKey(sample) {
  return [
    normalizeRoute(sample?.instancePayload?.route_path || ""),
    sample?.preview?.selectedEntry?.objective_function || "",
  ].join("::");
}

// Runtime fallback equivalent of the server-generated preview mix: three small
// Poryos2026 instances (one per non-CVRP problem type) and the three smallest
// Mamut2026 bases on their road metrics.
const HOME_PREVIEW_SEEDS = [
  { problemType: "VRPTW", benchmarkName: "Poryos2026", metricVariant: "fastest", placeSlug: "hong_kong", objectiveFunction: "MonoCost" },
  { problemType: "TDVRP", benchmarkName: "Poryos2026", metricVariant: "fastest", placeSlug: "lyon", objectiveFunction: "Duration" },
  { problemType: "TDVRPTW", benchmarkName: "Poryos2026", metricVariant: "fastest", placeSlug: "paris", objectiveFunction: "Duration" },
  { problemType: "CVRP", benchmarkName: "Mamut2026", metricVariant: "shortest", placeSlug: "toronto", sizeBucket: "n=100", objectiveFunction: "MonoCost" },
  { problemType: "CVRP", benchmarkName: "Mamut2026", metricVariant: "fastest", placeSlug: "rome", sizeBucket: "n=102", objectiveFunction: "MonoCost" },
  { problemType: "CVRP", benchmarkName: "Mamut2026", metricVariant: "shortest", placeSlug: "athens", sizeBucket: "n=105", objectiveFunction: "MonoCost" },
];

async function loadHomePreviewSample(seed) {
  const selection = await buildWorkbenchBenchmarkSelection(seed);
  if (!selection.instancePayload) {
    return null;
  }
  const preview = await loadWorkbenchInstancePreview(selection.instancePayload, seed.objectiveFunction || null);
  if (!Array.isArray(preview?.selectedBksData?.routes) || preview.selectedBksData.routes.length === 0) {
    return null;
  }
  return { selection, instancePayload: selection.instancePayload, preview };
}

async function loadFirstHomePreviewSample(seeds) {
  for (const seed of seeds) {
    try {
      const sample = await loadHomePreviewSample(seed);
      if (sample) {
        return { sample, seedIndex: seeds.indexOf(seed) };
      }
    } catch (error) {
      console.warn("Unable to load homepage preview sample", error);
    }
  }
  return null;
}

async function loadRemainingHomePreviewSamples(seeds, skipIndex, seenKeys) {
  const tasks = seeds.map((seed, index) => {
    if (index === skipIndex) {
      return null;
    }
    return loadHomePreviewSample(seed).catch((error) => {
      console.warn("Unable to load homepage preview sample", error);
      return null;
    });
  });
  const results = await Promise.all(tasks.filter(Boolean));
  const samples = [];
  for (const sample of results) {
    if (!sample) {
      continue;
    }
    const key = homePreviewSampleKey(sample);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    samples.push(sample);
  }
  return samples;
}

function activateHomePreviewLibrary(samples) {
  clearHomePreviewRotation();
  const library = Array.isArray(samples)
    ? samples.filter((sample) => sample?.instancePayload && sample?.preview)
    : [];
  if (library.length <= 1) {
    return;
  }

  const showcase = state.stage?.querySelector("[data-home-preview-showcase]");
  if (!showcase) {
    return;
  }

  let activeIndex = 0;
  homePreviewRotationTimer = window.setInterval(() => {
    if (document.hidden || !showcase.isConnected) {
      return;
    }

    const nextIndex = (activeIndex + 1) % library.length;
    showcase.classList.add("home-preview-showcase-swapping");
    window.setTimeout(() => {
      if (!showcase.isConnected) {
        return;
      }
      activeIndex = nextIndex;
      showcase.dataset.activeIndex = String(activeIndex);
      showcase.innerHTML = renderHomePreviewFrame(library[activeIndex], activeIndex, library.length);
      window.requestAnimationFrame(() => {
        showcase.classList.remove("home-preview-showcase-swapping");
      });
    }, 180);
  }, HOME_PREVIEW_ROTATION_MS);
}

// Where a customer count falls on a log scale shared by the listed families:
// 0 at the smallest count on the page, 1 at the largest. Family sizes run from
// 10 to several thousand customers, so a linear scale would press every small
// family against the left edge.
function logScalePosition(value, low, high) {
  if (!(value > 0) || !(low > 0) || !(high > low)) return 0;
  return Math.min(1, Math.max(0, Math.log(value / low) / Math.log(high / low)));
}

// The customer range of one family as a bar on the page's shared scale.
function renderCustomerRange(family, scale) {
  const low = family.min_customers;
  const high = family.max_customers;
  if (low == null || high == null || !scale) return '<span class="meta-line">—</span>';
  // A point (a single size) still gets a visible mark.
  const start = scale.high > scale.low ? logScalePosition(low, scale.low, scale.high) * 100 : 0;
  const end = scale.high > scale.low ? logScalePosition(high, scale.low, scale.high) * 100 : 100;
  const width = Math.max(end - start, 2);
  const left = Math.min(start, 100 - width);
  const label = low === high ? String(low) : `${low} to ${high}`;
  return `<div class="range-track"><i style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></i></div><div class="family-range-text">${escapeHtml(label)}<span class="listing-unit"> customers</span></div>`;
}

// The families of a problem class, one row each, with what a reader compares
// (size, instance count, objective) in aligned columns. A grid of cards made
// that a hunt across two dimensions. The family name is the row's link and
// stretches over the whole row; the units are spoken to a screen reader and
// shown when the columns stack on a narrow screen.
function renderFamilyRows(families) {
  const lows = families.map((family) => family.min_customers).filter(Number.isFinite);
  const highs = families.map((family) => family.max_customers).filter(Number.isFinite);
  const scale = lows.length > 0 && highs.length > 0 ? { low: minOf(lows), high: maxOf(highs) } : null;
  const showMetrics = families.some((family) => (family.metric_variants || []).length > 0);
  const scaleHead = scale && scale.high > scale.low
    ? `<span class="family-scale-ends"><span>${escapeHtml(scale.low)}</span><span>customers, log scale</span><span>${escapeHtml(scale.high)}</span></span>`
    : "<span>Customers</span>";
  const head = `<div class="listing-row listing-row-head" aria-hidden="true"><span>Family</span>${scaleHead}<span class="listing-cell-num">Instances</span>${showMetrics ? "<span>Metrics</span>" : ""}<span>Objective</span><span></span></div>`;
  const rows = families
    .map((family) => {
      const summary = family.context_summary
        ? `<p class="listing-summary">${renderMarkdownInline(family.context_summary)}</p>`
        : "";
      // Only said when it is news: a family whose BKS count is not its instance count.
      const bksNote = family.bks_count === family.instance_count
        ? ""
        : `<div class="listing-note">${escapeHtml(family.bks_count)} BKS</div>`;
      const metrics = (family.metric_variants || []).map((variant) => badge(variant)).join("");
      const metricsCell = showMetrics
        ? `<div class="badge-row${metrics ? "" : " listing-cell-empty"}">${metrics || '<span class="meta-line">—</span>'}</div>`
        : "";
      const objectives = (family.supported_objective_functions || []).map((objective) => badge(objective, true)).join("");
      return `<div class="listing-row" role="listitem"><div class="listing-cell-main"><a class="listing-name" href="${routeHref(family.route_path)}">${escapeHtml(family.benchmark_name)}</a>${summary}</div><div class="family-cell-range">${renderCustomerRange(family, scale)}</div><div class="listing-cell-num">${escapeHtml(family.instance_count)}<span class="listing-unit"> instances</span>${bksNote}</div>${metricsCell}<div class="badge-row">${objectives || '<span class="meta-line">No BKS</span>'}</div><span class="listing-chevron" aria-hidden="true">→</span></div>`;
    })
    .join("");
  return `<div class="listing-table family-listing${showMetrics ? " with-metrics" : ""}" role="list">${head}${rows}</div>`;
}

// The heading of a problem page: which problem this is, in words, and its totals.
function renderProblemHeader(payload) {
  const fullName = PROBLEM_TYPE_NAMES[payload.problem_type];
  const lows = payload.families.map((family) => family.min_customers).filter(Number.isFinite);
  const highs = payload.families.map((family) => family.max_customers).filter(Number.isFinite);
  const range = lows.length > 0 && highs.length > 0 ? customerRangeText(minOf(lows), maxOf(highs)) : "";
  const families = payload.families.length;
  return `<header class="record-head"><h1 class="record-title">${escapeHtml(payload.problem_type)}${fullName ? ` <span class="record-title-gloss">${escapeHtml(fullName)}</span>` : ""}</h1>${countLine([`${families} ${families === 1 ? "family" : "families"}`, `${payload.summary.instance_count} instances`, `${payload.summary.bks_count} BKS`, range])}</header>`;
}

// Solomon's class letters and horizon types, spelled out next to the code the
// instance names carry (C101 is class C, type 1).
const TOPOLOGY_LABELS = { C: "clustered", R: "random", RC: "mixed" };
const TW_TYPE_LABELS = { 1: "short horizon", 2: "long horizon" };

function codeWithLabel(code, labels) {
  if (!code) return '<span class="meta-line">—</span>';
  const label = labels[code];
  return label ? `${escapeHtml(code)} <span class="cell-gloss">· ${escapeHtml(label)}</span>` : escapeHtml(code);
}

// hong_kong -> Hong Kong, for display only: links and filters keep the slug.
function placeLabel(slug) {
  return String(slug ?? "").split("_").filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function listedObjectives(items) {
  const names = new Set();
  for (const item of items || []) {
    for (const entry of item.objective_availability || []) names.add(entry.objective_function);
  }
  return [...names];
}

// The BKS columns of an instance table: one line per BKS, routes and cost in
// columns of their own so a column of costs can be read down. The route count
// is centred in its column; the cost is right-aligned and, on a family page,
// ends the row at the right edge of the table.
// A listing with a single objective names it once, in the caption; only a
// mixed listing spends a column on it.
function bksColumns(items) {
  const showObjective = listedObjectives(items).length > 1;
  const span = showObjective ? 3 : 2;
  const lines = (entries, render) => entries.map((entry) => `<div class="bks-line">${render(entry)}</div>`).join("");
  const routesHtml = (entry) => {
    if (entry.num_routes == null) return '<span class="meta-line">—</span>';
    const value = escapeHtml(String(entry.num_routes));
    // Under a hierarchical objective the fleet size is the first criterion, so it reads as part of the value.
    return isHierarchicalObjective(entry) ? `<span class="badge-cost">${value}</span>` : value;
  };
  return {
    span,
    header: `${showObjective ? "<th>Objective</th>" : ""}<th class="table-cell-routes">Routes</th><th class="table-cell-num">BKS cost</th>`,
    cells(item) {
      const entries = item.objective_availability || [];
      if (entries.length === 0) return `<td colspan="${span}" class="table-cell-num"><span class="meta-line">No BKS</span></td>`;
      const objectiveCell = showObjective ? `<td>${lines(entries, (entry) => badge(entry.objective_function))}</td>` : "";
      return `${objectiveCell}<td class="table-cell-routes">${lines(entries, routesHtml)}</td><td class="table-cell-num">${lines(entries, bksCostLink)}</td>`;
    },
  };
}

function instanceActionsCell(item) {
  const workbenchLink = supportsWorkbenchInstance(item)
    ? `<a class="mini-link" href="${routeHref('/workbench/')}?instance=${encodeURIComponent(item.route_path)}">Workbench</a>`
    : "";
  return `<td><div class="inline-actions"><a class="mini-link" href="${routeHref(item.route_path)}">Open</a>${workbenchLink}</div></td>`;
}

// What sits above an instance table: the objective every listed BKS is measured
// under, and how the rows behave. Both used to be easy to miss: the objective
// was repeated inside every row, the hint sat below the last one.
function renderTableCaption(items, options = {}) {
  const objectives = listedObjectives(items);
  const parts = [];
  if (objectives.length === 1) {
    parts.push(`<span>BKS objective <a class="badge" href="${routeHref("/objectives/")}" title="How ${escapeHtml(objectives[0])} is evaluated">${escapeHtml(objectives[0])}</a></span>`);
  }
  if (options.timeWindows && items.length > 0) {
    const bases = new Set(items.map(item => item.base_instance)).size;
    parts.push(`<span>${items.length} instance${items.length === 1 ? "" : "s"} across ${bases} base instance${bases === 1 ? "" : "s"}</span>`);
  }
  if (options.inspector === true && items.length > 0) {
    parts.push('<span class="table-caption-hint">Click a row to inspect · ⏎ opens the full record</span>');
  }
  return parts.length ? `<div class="table-caption">${parts.join("")}</div>` : "";
}

function renderInstanceRows(items, options = {}) {
  if (!items || items.length === 0) {
    return `<div class="empty-state">No instances are present in this slice.</div>`;
  }
  const inspector = options.inspector === true;
  // `scope` is the whole listing when `items` is one page of it: the columns
  // must not change, or hide which family a row is from, as more rows are shown.
  const scope = options.scope || items;
  const bks = bksColumns(scope);
  // A column exists only when it tells the listed rows apart. A listing that
  // spans families says which family each row is from, and leaves the
  // family-specific columns (place, Solomon class) to the family pages.
  const distinct = (read) => new Set(scope.map(read).filter(Boolean)).size;
  const problemCount = distinct((item) => item.locator?.problem_type);
  const showFamily = distinct((item) => `${item.locator?.problem_type} ${item.locator?.benchmark_name}`) > 1;
  const showVariant = distinct((item) => item.locator?.metric_variant) > 1;
  const showPlace = !showFamily && scope.some((item) => item.place_slug);
  const showTopology = !showFamily && scope.some((item) => item.historical_topology_type);
  const showTwType = !showFamily && scope.some((item) => item.historical_tw_type);
  const header = `<th>Instance</th>${showFamily ? "<th>Family</th>" : ""}${showVariant ? "<th>Variant</th>" : ""}<th class="table-cell-num">Customers</th>${showPlace ? "<th>Place</th>" : ""}${showTopology ? "<th>Topology</th>" : ""}${showTwType ? "<th>TW type</th>" : ""}${bks.header}${inspector ? "" : "<th>Actions</th>"}`;
  // On a family page the cost is the last column (no actions follow it): see centreRoutesColumn.
  return `<div class="table-wrap"><table class="instance-table${inspector ? " cost-last" : ""}"><thead><tr>${header}</tr></thead><tbody>${items
    .map((item) => {
      const rowTitle = `${item.instance_id}\n${item.artifact_vrp_json_path}`;
      const vrpHref = artifactHref(item.artifact_vrp_json_path);
      const nameCell = `<a class="vrp-link" href="${vrpHref}" target="_blank" rel="noopener" title="Open ${escapeHtml(item.display_name)}.vrp.json">${escapeHtml(item.display_name)}</a>`;
      const familyCell = showFamily
        ? `<td class="table-cell-nowrap">${escapeHtml(item.locator?.benchmark_name ?? "")}${problemCount > 1 ? ` <span class="cell-gloss">· ${escapeHtml(item.locator?.problem_type ?? "")}</span>` : ""}</td>`
        : "";
      const variantCell = showVariant ? `<td>${escapeHtml(item.locator?.metric_variant ?? "") || '<span class="meta-line">—</span>'}</td>` : "";
      const placeCell = showPlace ? `<td>${item.place_slug ? escapeHtml(placeLabel(item.place_slug)) : '<span class="meta-line">—</span>'}</td>` : "";
      const topologyCell = showTopology ? `<td>${codeWithLabel(item.historical_topology_type, TOPOLOGY_LABELS)}</td>` : "";
      const twTypeCell = showTwType ? `<td>${codeWithLabel(item.historical_tw_type, TW_TYPE_LABELS)}</td>` : "";
      const baseCells = `<td class="table-cell-mono">${nameCell}</td>${familyCell}${variantCell}<td class="table-cell-num">${escapeHtml(item.num_customers)}</td>${placeCell}${topologyCell}${twTypeCell}${bks.cells(item)}`;
      if (inspector) {
        return `<tr class="inspector-row" tabindex="0" data-inspect-route="${escapeHtml(item.route_path)}" title="${escapeHtml(rowTitle)}">${baseCells}</tr>`;
      }
      return `<tr title="${escapeHtml(rowTitle)}">${baseCells}${instanceActionsCell(item)}</tr>`;
    })
    .join("")}</tbody></table></div>`;
}

const VARIANT_SORT_ORDER = ["euclidean", "fastest", "shortest"];

// A family whose base instances each appear under several arc-cost metrics is
// one instance with N variants, not N unrelated rows, and reads far better
// grouped. Decided from the items themselves rather than from a family name:
// Poryos2026 was the only such family when this table was written, and
// hardcoding it meant the next one (Mamut2026) silently fell back to a flat
// list where the three variants of a base were indistinguishable.
function hasMetricVariantGroups(items) {
  const variantsByBase = new Map();
  for (const item of items || []) {
    const variant = item.locator?.metric_variant;
    if (!variant) continue;
    const key = instanceGroupKey(item);
    const variants = variantsByBase.get(key) ?? new Set();
    variants.add(variant);
    if (variants.size > 1) return true;
    variantsByBase.set(key, variants);
  }
  return false;
}

function variantSortKey(variant, order = VARIANT_SORT_ORDER) {
  const idx = order.indexOf(variant);
  return idx === -1 ? order.length : idx;
}

function instanceGroupKey(item) {
  return [item.place_slug ?? "", item.num_customers, item.display_name].join("␟");
}

function renderInstanceGroups(items, preserveOrder = false, options = {}) {
  const inspector = options.inspector === true;
  if (!items || items.length === 0) {
    return `<div class="empty-state">No instances are present in this slice.</div>`;
  }
  const timeWindows = options.timeWindows === true;
  const variant = timeWindows ? item => item.tw_set : item => item.locator.metric_variant;
  const order = timeWindows ? ["td-shared", "tight", "spread"] : VARIANT_SORT_ORDER;
  const groups = new Map();
  for (const item of items) {
    const key = timeWindows ? item.base_instance : instanceGroupKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const orderedKeys = [...groups.keys()];
  if (!preserveOrder) orderedKeys.sort((a, b) => {
    const ga = groups.get(a)[0];
    const gb = groups.get(b)[0];
    return (
      ga.num_customers - gb.num_customers
      || String(ga.place_slug ?? "").localeCompare(String(gb.place_slug ?? ""))
      || ga.display_name.localeCompare(gb.display_name)
    );
  });
  const bks = bksColumns(items);
  const columnCount = 1 + bks.span + (inspector ? 0 : 1);
  const tbodies = orderedKeys.map((key) => {
    const groupItems = groups.get(key).slice().sort((a, b) =>
      variantSortKey(variant(a), order) - variantSortKey(variant(b), order)
    );
    const head = groupItems[0];
    const headMeta = [head.place_slug ? placeLabel(head.place_slug) : "", `${head.num_customers} customers`].filter(Boolean).join(" · ");
    const headerCell = `<td class="group-header-cell" colspan="${columnCount}"><span class="group-name">${escapeHtml(timeWindows ? head.base_instance : head.display_name)}</span><span class="group-meta">${escapeHtml(headMeta)}</span></td>`;
    const subRows = groupItems.map((item) => {
      const rowTitle = `${item.instance_id}\n${item.artifact_vrp_json_path}`;
      const variantLabel = variant(item) ?? "";
      const vrpHref = artifactHref(item.artifact_vrp_json_path);
      const variantCell = variantLabel
        ? `<a class="vrp-link" href="${vrpHref}" target="_blank" rel="noopener" title="Open ${escapeHtml(item.display_name)} (${escapeHtml(variantLabel)}) .vrp.json">${escapeHtml(variantLabel)}</a>`
        : "";
      // The table takes the whole width: variant on the left, routes in the middle, cost on the right.
      const baseCells = `<td class="table-cell-mono variant-cell">${variantCell}</td>${bks.cells(item)}`;
      if (inspector) {
        return `<tr class="group-sub inspector-row" tabindex="0" data-inspect-route="${escapeHtml(item.route_path)}" title="${escapeHtml(rowTitle)}">${baseCells}</tr>`;
      }
      return `<tr class="group-sub" title="${escapeHtml(rowTitle)}">${baseCells}${instanceActionsCell(item)}</tr>`;
    }).join("");
    return `<tbody class="group"><tr class="group-header">${headerCell}</tr>${subRows}</tbody>`;
  });
  const actionsHeader = inspector ? "" : "<th>Actions</th>";
  return `<div class="table-wrap"><table class="instance-table grouped-instance-table"><thead><tr><th class="variant-cell">${timeWindows ? "Time-window profile" : "Variant"}</th>${bks.header}${actionsHeader}</tr></thead>${tbodies.join("")}</table></div>`;
}

function renderHome(payload) {
  setPage(payload.title, payload.subtitle, [], "home");
  if (state.aside) {
    state.aside.innerHTML = "";
  }
  const catalogRows = payload.problems
    .map((problem) => renderHomeCatalogRow(problem))
    .join('<div class="fading-rule"></div>');
  state.stage.innerHTML = `
    <section class="home-page">
      <section class="home-hero">
        <div class="home-hero-copy">
          <div class="home-kicker">ANR MAMUT · open benchmark library</div>
          <h1>Vehicle routing benchmarks, <span class="hero-grad">curated with provenance.</span></h1>
          <p class="home-lede">${escapeHtml(payload.hero_summary)}</p>
          <div class="home-cta-row">
            <a class="button-link primary" href="${routeHref(payload.benchmarks_route_path)}">Browse the catalog</a>
            <a class="button-link" href="${routeHref(payload.workbench_route_path)}">Open the workbench</a>
            <a class="button-link" href="${siteAssetHref('/docs/specifications/mamut-routing-standard-0.1.pdf')}">Read the Standard 0.1 (PDF)</a>
          </div>
          ${renderHomeStats(payload)}
        </div>
        ${renderHomePreviewSkeleton()}
      </section>
      <section class="home-catalog">
        <h2 class="home-catalog-heading">The catalog</h2>
        ${catalogRows}
        <div class="home-foot">
          <span>MAMUT project · ANR-22-CE22-0016</span>
          <span>MIT + family-specific data licences</span>
          <span>Snapshot ${escapeHtml(payload.snapshot.snapshot_id)} · published ${escapeHtml(payload.snapshot.published_at)}</span>
          <span class="home-foot-right"><a href="https://github.com/ANR-MAMUT/MAMUT-routing" target="_blank" rel="noopener">GitHub</a><a href="${routeHref(payload.history_route_path)}">History</a></span>
        </div>
      </section>
    </section>`;
  setStatus(`Loaded snapshot ${payload.snapshot.snapshot_id}`);
  hydrateHomePreviewShowcase(payload);
}

async function loadHomePreviewBundle(payload) {
  if (!payload?.home_preview_bundle_href) {
    return null;
  }
  try {
    const bundle = await fetchJsonMemo(artifactHref(payload.home_preview_bundle_href));
    if (!Array.isArray(bundle?.samples) || bundle.samples.length === 0) {
      return null;
    }
    return bundle.samples.map((entry) => ({
      instancePayload: entry.instance_payload,
      preview: {
        instanceData: entry.instance_data,
        // geometryMeta is excluded from the bundle (3-11 MB per instance) and
        // lazy-loaded after first paint via loadHomePreviewSampleGeometry().
        geometryMeta: null,
        selectedEntry: entry.selected_entry,
        selectedBksData: entry.selected_bks_data,
        selectedIndex: 0,
      },
    }));
  } catch (error) {
    console.warn("Unable to load home preview bundle", error);
    return null;
  }
}

function loadHomePreviewSampleGeometry(sample, onLoaded) {
  const summary = sample?.instancePayload?.summary;
  const artifactLinks = sample?.instancePayload?.artifact_links;
  if (!summary || !geometryMetaSourcePath(artifactLinks)) {
    return;
  }
  if (summary.viewer_render_mode !== "cached_road" || summary.road_cache_status !== "complete") {
    return;
  }
  if (sample.preview.geometryMeta) {
    return;
  }
  Promise.all([
    fetchGeometryMetaMemo(artifactLinks),
    routeGeometryMetaForEntry(sample.preview.selectedEntry),
  ])
    .then(([data, routeGeometryMeta]) => {
      sample.preview.geometryMeta = mergeGeometryMeta(data, routeGeometryMeta);
      onLoaded?.(sample);
    })
    .catch((error) => console.warn("Unable to load homepage geometry sidecar", error));
}

function refreshHomePreviewActiveFrame(samples, sample) {
  const showcase = state.stage?.querySelector("[data-home-preview-showcase]");
  if (!showcase) {
    return;
  }
  const activeIndex = Number(showcase.dataset.activeIndex || 0);
  if (samples[activeIndex] !== sample) {
    return;
  }
  showcase.innerHTML = renderHomePreviewFrame(sample, activeIndex, samples.length);
}

async function hydrateHomePreviewShowcase(payload) {
  const bundleSamples = await loadHomePreviewBundle(payload);
  if (bundleSamples) {
    fillHomePreviewShowcase(payload, bundleSamples);
    activateHomePreviewLibrary(bundleSamples);
    bundleSamples.forEach((sample) =>
      loadHomePreviewSampleGeometry(sample, (updated) => refreshHomePreviewActiveFrame(bundleSamples, updated)),
    );
    return;
  }

  // Fallback: the bundle is missing (e.g. older publish, dev environment).
  // Walk seeds at runtime, same flow as before the bundle was introduced.
  // TODO: remove this fallback (and the loadHomePreview*/buildWorkbenchBenchmarkSelection helpers it relies on) once we're confident every publish produces a bundle.
  const seeds = HOME_PREVIEW_SEEDS;
  const firstResult = await loadFirstHomePreviewSample(seeds);
  if (!firstResult) {
    fillHomePreviewShowcase(payload, []);
    return;
  }
  const samples = [firstResult.sample];
  const seenKeys = new Set([homePreviewSampleKey(firstResult.sample)]);
  fillHomePreviewShowcase(payload, samples);

  const rest = await loadRemainingHomePreviewSamples(seeds, firstResult.seedIndex, seenKeys);
  if (rest.length === 0) {
    return;
  }
  samples.push(...rest);
  const showcase = state.stage?.querySelector("[data-home-preview-showcase]");
  if (showcase) {
    showcase.dataset.activeIndex = "0";
    showcase.innerHTML = renderHomePreviewFrame(samples[0], 0, samples.length);
  }
  activateHomePreviewLibrary(samples);
}

function publicCatalogValue(item, key) {
  const locator = item.locator || {};
  if (key === "problem") return locator.problem_type || "";
  if (key === "family") return locator.benchmark_name || "";
  if (key === "metric") return locator.metric_variant || "";
  if (key === "city") return locator.place_slug || item.place_slug || "";
  if (key === "size") return String(item.num_customers ?? "");
  if (key === "method") return item.sampling_method || "";
  if (key === "scenario") {
    if (item.tw_set) return `TW: ${item.tw_set}`;
    if (item.traffic_model || item.traffic_intensity) return `Traffic: ${item.traffic_model || "?"} / ${item.traffic_intensity || "?"}`;
  }
  if (key === "geometry") return catalogGeometryValue(item);
  return "";
}

function catalogGeometryValue(item) {
  return item?.viewer_render_mode === "cached_road" || item?.road_cache_status === "complete" ? "road" : "straight";
}

const PUBLIC_CATALOG_FILTER_ORDER = ["problem", "family", "metric", "city", "size", "method", "scenario", "geometry"];
const PUBLIC_PROBLEM_ORDER = ["CVRP", "VRPTW", "TDVRPTW", "TDVRP"];
const PUBLIC_CATALOG_OPTION_LABELS = {
  geometry: { road: "Road geometry", straight: "Straight-line" },
};

function publicCatalogFilterMatches(item, key) {
  const selected = state.catalogFilters[key];
  if (!selected) return true;
  if (key === "size") return sizeRangeMatches(selected, item.num_customers);
  return publicCatalogValue(item, key) === selected;
}

// The items a filter chooses among: those the filters before it let through.
function publicCatalogEligible(items, key) {
  const earlier = PUBLIC_CATALOG_FILTER_ORDER.slice(0, PUBLIC_CATALOG_FILTER_ORDER.indexOf(key));
  return items.filter((item) => earlier.every((prior) => publicCatalogFilterMatches(item, prior)));
}

function publicCatalogOptions(items, key) {
  const counts = new Map();
  publicCatalogEligible(items, key).forEach((item) => {
    const value = publicCatalogValue(item, key);
    if (value) counts.set(value, (counts.get(value) || 0) + 1);
  });
  return Array.from(counts, ([value, count]) => ({ value, count }))
    .sort((left, right) => key === "problem"
      ? PUBLIC_PROBLEM_ORDER.indexOf(left.value) - PUBLIC_PROBLEM_ORDER.indexOf(right.value)
      : String(left.value).localeCompare(String(right.value), undefined, { numeric: true }));
}

// One filter of the result list as the control that suits it (see renderChoiceFilter).
function publicCatalogControl(key, label, items, manifest) {
  if (key === "size") {
    return renderRangeFilter({ key, label: "Customers", values: publicCatalogEligible(items, key).map((item) => item.num_customers), selected: state.catalogFilters.size });
  }
  const scoped = manifest && (key === "problem" || key === "family");
  const options = scoped ? catalogScopeOptions(manifest, key) : publicCatalogOptions(items, key);
  if (!options.some((option) => option.value === state.catalogFilters[key])) state.catalogFilters[key] = "";
  const optionLabel = (value) => PUBLIC_CATALOG_OPTION_LABELS[key]?.[value] || (key === "city" ? placeLabel(value) : value);
  return renderChoiceFilter({
    key,
    label,
    options: options.map(({ value, count }) => ({ value, count, label: optionLabel(value) })),
    selected: state.catalogFilters[key],
    selectAttribute: "data-public-filter",
    // Problem and family say what the list is; the others only appear when they can narrow it.
    keepWhenSingle: key === "problem" || key === "family",
  });
}

function catalogScopeOptions(manifest, key) {
  const counts = new Map();
  for (const shard of manifest.shards) {
    if (key === "family" && state.catalogFilters.problem && shard.problem !== state.catalogFilters.problem) continue;
    counts.set(shard[key], (counts.get(shard[key]) || 0) + shard.count);
  }
  return Array.from(counts, ([value, count]) => ({ value, count })).sort((a, b) =>
    key === "problem" ? PUBLIC_PROBLEM_ORDER.indexOf(a.value) - PUBLIC_PROBLEM_ORDER.indexOf(b.value)
      : compareCatalogText(a.value, b.value));
}

let catalogRequest = 0;
// True once the reader asked for the whole catalog ("Browse all"). Only then may
// an empty scope fetch every shard. It ends when they go back to the overview.
let catalogBrowsingAll = false;

// What a change of a catalog filter does in the sharded catalog. Problem and
// family decide which shards are fetched, and the other filters work on rows
// already here. Clearing the last of problem, family and search leaves nothing
// to narrow by. The reader then goes back to the overview, and the whole catalog
// is fetched only if they had asked for it.
function catalogFilterAction(key, filters, { sharded, browsingAll }) {
  if (!sharded || (key !== "problem" && key !== "family")) return "render";
  const scoped = Boolean(filters.problem || filters.family || String(filters.search || "").trim());
  return scoped || browsingAll ? "load" : "overview";
}

// Fetch the shards of the current problem, family and search, then show them.
// `focusSelector` names the control that asked, so that it keeps the focus once
// the results are redrawn.
async function loadCatalogScope(manifest, focusSelector = null) {
  const request = ++catalogRequest;
  const filters = state.catalogFilters;
  const scope = manifest.shards.filter(shard =>
    (!filters.problem || shard.problem === filters.problem) && (!filters.family || shard.family === filters.family));
  const search = filters.search.trim().toLowerCase();
  // A result list stays on screen while its replacement loads. Drawing the
  // overview in between would flash the page and drop the keyboard focus.
  const results = state.stage.querySelector(".catalog-filter-card") ? state.stage.querySelector(".catalog-results") : null;
  if (results) results.setAttribute("aria-busy", "true");
  else renderPublicCatalogExplorer([], manifest, true);
  setStatus("Loading matching catalog entries…");
  try {
    let selected = scope;
    const scopedFacets = PUBLIC_CATALOG_FILTER_ORDER.slice(2).some(key => filters[key]);
    if (search && scope.length > 1 && !scopedFacets) {
      const names = await fetchJsonMemo(payloadSidecarHref(manifest.search_path));
      if (request !== catalogRequest) return;
      selected = scope.filter(shard => names[shard.path].some(name => name.toLowerCase().includes(search)));
    }
    const groups = await Promise.all(selected.map(fetchBenchmarkCatalogShard));
    if (request !== catalogRequest) return;
    renderPublicCatalogExplorer(groups.flat(), manifest);
    if (focusSelector) state.stage.querySelector(focusSelector)?.focus({ preventScroll: true });
  } catch (error) {
    if (request !== catalogRequest) return;
    setStatus(`Unable to load catalog entries: ${error.message}`);
    const failed = state.stage.querySelector(".catalog-results");
    failed.removeAttribute("aria-busy");
    failed.innerHTML = '<button type="button" class="button-link" data-catalog-retry>Retry loading entries</button>';
    failed.querySelector("button").addEventListener("click", () => loadCatalogScope(manifest, focusSelector));
  }
}

function catalogObjectiveNumber(item, field) {
  const values = (item.objective_availability || []).map((entry) => Number(entry?.[field])).filter(Number.isFinite);
  return values.length > 0 ? minOf(values) : null;
}

function catalogCostSortAvailable(items) {
  const objectives = new Set(
    items.flatMap((item) => (item.objective_availability || []).map((entry) => entry.objective_function).filter(Boolean)),
  );
  return objectives.size === 1;
}

function catalogSortOptions(items) {
  const costAvailable = catalogCostSortAvailable(items);
  return CATALOG_SORT_OPTIONS.map((option) => ({
    ...option,
    disabled: option.requiresSingleObjective === true && !costAvailable,
    label: option.value === "cost" && !costAvailable ? "BKS cost (filter to one objective)" : option.label,
  }));
}

function compareCatalogText(left, right) {
  return String(left || "").localeCompare(String(right || ""), undefined, { numeric: true, sensitivity: "base" });
}

function compareCatalogNumber(left, right, direction) {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  const leftPresent = left !== null && left !== undefined && Number.isFinite(leftNumber);
  const rightPresent = right !== null && right !== undefined && Number.isFinite(rightNumber);
  if (leftPresent !== rightPresent) return leftPresent ? -1 : 1;
  if (!leftPresent) return 0;
  return (leftNumber - rightNumber) * direction;
}

function compareCatalogOrder(left, right) {
  const leftProblem = publicCatalogValue(left, "problem");
  const rightProblem = publicCatalogValue(right, "problem");
  const leftProblemIndex = PUBLIC_PROBLEM_ORDER.includes(leftProblem) ? PUBLIC_PROBLEM_ORDER.indexOf(leftProblem) : PUBLIC_PROBLEM_ORDER.length;
  const rightProblemIndex = PUBLIC_PROBLEM_ORDER.includes(rightProblem) ? PUBLIC_PROBLEM_ORDER.indexOf(rightProblem) : PUBLIC_PROBLEM_ORDER.length;
  return leftProblemIndex - rightProblemIndex
    || compareCatalogText(leftProblem, rightProblem)
    || compareCatalogText(publicCatalogValue(left, "family"), publicCatalogValue(right, "family"))
    || compareCatalogText(publicCatalogValue(left, "city"), publicCatalogValue(right, "city"))
    || compareCatalogNumber(left.num_customers, right.num_customers, 1)
    || compareCatalogText(left.display_name, right.display_name);
}

function catalogDisplayCost(item) {
  let lowest = null;
  for (const entry of item.objective_availability || []) {
    const value = entry.evaluation?.display_overflow
      ? Infinity : Number(displayedCost(entry, { compactCost: true }));
    if (!Number.isNaN(value) && (lowest === null || value < lowest)) lowest = value;
  }
  return lowest;
}

function compareCatalogDisplayCosts(left, right, direction) {
  const a = catalogDisplayCost(left);
  const b = catalogDisplayCost(right);
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -direction : direction;
}

function compareCatalogItems(left, right, sortValue = "catalog", directionValue = "asc") {
  const sort = normalizeCatalogSort(sortValue);
  const direction = normalizeSortDirection(directionValue) === "desc" ? -1 : 1;
  if (sort === "name") return compareCatalogText(left.display_name, right.display_name) * direction || compareCatalogOrder(left, right);
  if (sort === "size") return compareCatalogNumber(left.num_customers, right.num_customers, direction) || compareCatalogOrder(left, right);
  if (sort === "cost") return compareCatalogDisplayCosts(left, right, direction) || compareCatalogOrder(left, right);
  if (sort === "routes") return compareCatalogNumber(catalogObjectiveNumber(left, "num_routes"), catalogObjectiveNumber(right, "num_routes"), direction) || compareCatalogOrder(left, right);
  return compareCatalogOrder(left, right) * direction;
}

function syncPublicCatalogUrl() {
  const params = new URLSearchParams(window.location.search);
  const queryKeys = { problem: "problem", family: "family", metric: "metric", city: "city", size: "size", method: "method", scenario: "scenario", geometry: "geometry", search: "q", sort: "sort", direction: "dir" };
  Object.entries(queryKeys).forEach(([stateKey, queryKey]) => {
    const value = state.catalogFilters[stateKey];
    const isDefault = (stateKey === "sort" && value === "catalog") || (stateKey === "direction" && value === "asc");
    if (value && !isDefault) params.set(queryKey, value);
    else params.delete(queryKey);
  });
  const query = params.toString();
  window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
}

// 27 November 2026, from the snapshot's ISO timestamp (read as UTC, the zone it is published in).
function formatSnapshotDate(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString ?? "");
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

// What the index shows before any instance row is loaded: the problem classes
// and, per (problem, family), an instance count. The manifest carries both; an
// older publication has only the full item list, from which they are counted.
function catalogOverview(items, manifest) {
  const familyRoute = (problem, family) => `/benchmarks/${problem.toLowerCase()}/${family.toLowerCase()}/`;
  let pairs;
  if (Array.isArray(manifest?.shards)) {
    pairs = manifest.shards.map((shard) => ({ problem: shard.problem, family: shard.family, count: shard.count, routePath: familyRoute(shard.problem, shard.family) }));
  } else {
    const counts = new Map();
    for (const item of items || []) {
      const key = `${publicCatalogValue(item, "problem")}␟${publicCatalogValue(item, "family")}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    pairs = Array.from(counts, ([key, count]) => {
      const [problem, family] = key.split("␟");
      return { problem, family, count, routePath: familyRoute(problem, family) };
    });
  }
  let problems = manifest?.problems;
  if (!Array.isArray(problems)) {
    const names = Array.from(new Set(pairs.map((pair) => pair.problem)))
      .sort((left, right) => PUBLIC_PROBLEM_ORDER.indexOf(left) - PUBLIC_PROBLEM_ORDER.indexOf(right));
    problems = names.map((problem) => {
      const own = (items || []).filter((item) => publicCatalogValue(item, "problem") === problem);
      return {
        problem_type: problem,
        route_path: `/benchmarks/${problem.toLowerCase()}/`,
        family_count: new Set(own.map((item) => publicCatalogValue(item, "family"))).size,
        instance_count: own.length,
        bks_count: own.reduce((total, item) => total + (item.bks_count || 0), 0),
        supported_objective_functions: [],
      };
    });
  }
  return {
    problems,
    pairs,
    total: pairs.reduce((sum, pair) => sum + pair.count, 0),
    familyCount: new Set(pairs.map((pair) => pair.family)).size,
  };
}

function renderBenchmarksHeader(overview, snapshot) {
  const totals = overview.total > 0
    ? countLine([`${overview.total} instances`, `${overview.familyCount} families`, `${overview.problems.length} problem classes`])
    : "";
  const published = snapshot?.published_at
    ? `<p class="meta-line" title="Snapshot ${escapeHtml(snapshot.snapshot_id || "")}">Snapshot of ${escapeHtml(formatSnapshotDate(snapshot.published_at))}${snapshot.source_commit ? ` · commit ${escapeHtml(String(snapshot.source_commit).slice(0, 7))}` : ""}</p>`
    : "";
  return `<header class="record-head"><h1 class="record-title">Benchmarks</h1>${totals}${published}</header>`;
}

// One job, one control: finding an instance by name. Choosing a problem class
// is the list below it; narrowing a result list is done on the results.
function renderCatalogSearchForm(total, inResults) {
  const secondary = inResults
    ? '<button type="button" class="mini-link" data-catalog-overview>← Back to the overview</button>'
    : `<button type="button" class="mini-link" data-browse-all>Browse all ${escapeHtml(total)} instances</button>`;
  return `<form class="catalog-search" role="search" data-public-search-form><input data-public-search type="search" value="${escapeHtml(state.catalogFilters.search)}" placeholder="Find an instance by name, for example C101 or poryos-lyon" aria-label="Find an instance by name" /><button type="submit" class="button-link">Search</button>${secondary}</form>`;
}

// How many result rows are on the page. A result list is cut to a page so a
// browse of 5000 instances stays light, and "Show more" lifts the cut; any new
// search, filter or sort starts again from one page.
const CATALOG_RESULT_PAGE = 100;
let catalogResultLimit = CATALOG_RESULT_PAGE;
let benchmarksSnapshot = null;

// The benchmarks index in its two states. `landing` is the overview: problem
// classes and the family matrix. Otherwise it is a result list with its
// filters. `manifest` is the sharded catalog (rows are fetched on demand);
// without it `items` is the whole catalog of an older publication.
function renderPublicCatalogExplorer(items, manifest = null, landing = false) {
  const overview = catalogOverview(items, manifest);
  const header = renderBenchmarksHeader(overview, manifest?.snapshot || benchmarksSnapshot);
  const showLanding = () => {
    ++catalogRequest;
    catalogBrowsingAll = false;
    renderPublicCatalogExplorer(manifest ? [] : items, manifest, true);
  };
  const showResults = () => {
    catalogResultLimit = CATALOG_RESULT_PAGE;
    return manifest ? loadCatalogScope(manifest) : renderPublicCatalogExplorer(items, null, false);
  };
  const bindSearch = () => {
    state.stage.querySelector("[data-public-search-form]").addEventListener("submit", (event) => {
      event.preventDefault();
      state.catalogFilters.search = state.stage.querySelector("[data-public-search]").value.trim();
      syncPublicCatalogUrl();
      const narrowed = state.catalogFilters.search || PUBLIC_CATALOG_FILTER_ORDER.some((key) => state.catalogFilters[key]);
      if (narrowed) showResults();
      else showLanding();
    });
  };

  if (landing) {
    state.stage.innerHTML = `${header}${renderCatalogSearchForm(overview.total, false)}<section class="listing-section"><h2 class="visually-hidden">Problem classes</h2>${renderProblemRows(overview.problems)}</section>${renderFamilyMatrix(overview.pairs, overview.problems)}<section class="catalog-results"></section>`;
    bindSearch();
    state.stage.querySelector("[data-browse-all]").addEventListener("click", () => {
      catalogBrowsingAll = true;
      showResults();
    });
    setStatus(`Loaded ${overview.problems.length} problem classes`);
    return;
  }

  const search = state.catalogFilters.search.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (!PUBLIC_CATALOG_FILTER_ORDER.every((key) => publicCatalogFilterMatches(item, key))) return false;
    if (search && !`${item.display_name || ""} ${item.base_instance || ""} ${item.instance_id || ""}`.toLowerCase().includes(search)) return false;
    return true;
  });
  if (state.catalogFilters.sort === "cost" && !catalogCostSortAvailable(filtered)) {
    state.catalogFilters.sort = "catalog";
    syncPublicCatalogUrl();
  }
  filtered.sort((left, right) => compareCatalogItems(left, right, state.catalogFilters.sort, state.catalogFilters.direction));
  const shown = filtered.slice(0, catalogResultLimit);
  const remaining = filtered.length - shown.length;
  const sortOptions = catalogSortOptions(filtered)
    .map((option) => `<option value="${option.value}"${option.value === state.catalogFilters.sort ? " selected" : ""}${option.disabled ? " disabled" : ""}>${escapeHtml(option.label)}</option>`)
    .join("");
  const descending = state.catalogFilters.direction === "desc";
  const directionLabel = descending ? "Descending" : "Ascending";
  const filters = [
    publicCatalogControl("problem", "Problem", items, manifest),
    publicCatalogControl("family", "Family", items, manifest),
    publicCatalogControl("metric", "Metric", items),
    publicCatalogControl("city", "City", items),
    publicCatalogControl("size", "Size", items),
    publicCatalogControl("method", "Method", items),
    publicCatalogControl("scenario", "TW / traffic", items),
    publicCatalogControl("geometry", "Geometry", items),
  ].join("");
  const countText = `${filtered.length} matching instance${filtered.length === 1 ? "" : "s"}${remaining > 0 ? ` · showing the first ${shown.length}` : ""}`;
  const controls = `<section class="card catalog-filter-card">
    <h2>Narrow the results</h2>
    <div class="catalog-filter-grid">${filters}</div>
    <div class="catalog-filter-footer">
      <p class="meta-line">${escapeHtml(countText)}</p>
      <div class="catalog-sort-controls">
        <label class="field catalog-sort-field"><span>Sort by</span><select data-public-sort>${sortOptions}</select></label>
        <button type="button" class="sort-direction-button" data-public-sort-direction aria-label="Sort direction: ${directionLabel.toLowerCase()}. Activate for ${descending ? "ascending" : "descending"}." title="${directionLabel}"><span aria-hidden="true">${descending ? "↓" : "↑"}</span></button>
      </div>
    </div>
  </section>`;
  const more = remaining > 0
    ? `<div class="catalog-more"><button type="button" class="button-link" data-show-more>Show ${Math.min(CATALOG_RESULT_PAGE, remaining)} more</button><span class="meta-line">${remaining} not shown</span></div>`
    : "";
  state.stage.innerHTML = `${header}${renderCatalogSearchForm(overview.total, true)}${controls}<section class="catalog-results">${filtered.length === 0 ? '<div class="empty-state">No instance matches this search and these filters.</div>' : `${renderTableCaption(filtered)}${renderInstanceRows(shown, { scope: filtered })}${more}`}</section>`;
  bindSearch();
  state.stage.querySelector("[data-catalog-overview]").addEventListener("click", () => {
    PUBLIC_CATALOG_FILTER_ORDER.forEach((key) => { state.catalogFilters[key] = ""; });
    state.catalogFilters.search = "";
    state.catalogFilters.sort = "catalog";
    state.catalogFilters.direction = "asc";
    syncPublicCatalogUrl();
    showLanding();
  });
  bindFilterControls(state.stage, "data-public-filter", (key, value, focusSelector) => {
    state.catalogFilters[key] = value;
    const keyIndex = PUBLIC_CATALOG_FILTER_ORDER.indexOf(key);
    PUBLIC_CATALOG_FILTER_ORDER.slice(keyIndex + 1).forEach((later) => { state.catalogFilters[later] = ""; });
    catalogResultLimit = CATALOG_RESULT_PAGE;
    syncPublicCatalogUrl();
    const action = catalogFilterAction(key, state.catalogFilters, { sharded: Boolean(manifest), browsingAll: catalogBrowsingAll });
    if (action === "overview") {
      showLanding();
      return;
    }
    if (action === "load") {
      loadCatalogScope(manifest, focusSelector);
      return;
    }
    renderPublicCatalogExplorer(items, manifest);
    state.stage.querySelector(focusSelector)?.focus({ preventScroll: true });
  });
  const resort = () => {
    catalogResultLimit = CATALOG_RESULT_PAGE;
    syncPublicCatalogUrl();
    renderPublicCatalogExplorer(items, manifest);
  };
  state.stage.querySelector("[data-public-sort]").addEventListener("change", (event) => { state.catalogFilters.sort = event.target.value; resort(); });
  state.stage.querySelector("[data-public-sort-direction]").addEventListener("click", () => {
    state.catalogFilters.direction = state.catalogFilters.direction === "asc" ? "desc" : "asc";
    resort();
  });
  state.stage.querySelector("[data-show-more]")?.addEventListener("click", () => {
    const firstNew = shown.length;
    catalogResultLimit += CATALOG_RESULT_PAGE;
    renderPublicCatalogExplorer(items, manifest);
    // Keyboard and screen-reader users continue from the first added row, not from the top of the page.
    state.stage.querySelectorAll(".catalog-results tbody tr")[firstNew]?.querySelector("a")?.focus({ preventScroll: true });
  });
  syncPublicCatalogUrl();
  setStatus(`Loaded ${filtered.length} matching instances`);
}

function renderBenchmarksIndex(payload) {
  const breadcrumbs = payload.breadcrumbs || [{ label: "benchmarks", route_path: "/benchmarks/" }];
  // One column: the overview and the result table both want the width a sidebar took.
  setPage("Benchmarks", "Choose a problem class first, then narrow to a benchmark family or generated variant.", breadcrumbs, "listing");
  state.aside.innerHTML = "";
  benchmarksSnapshot = payload.snapshot || null;
  catalogResultLimit = CATALOG_RESULT_PAGE;
  const narrowed = PUBLIC_CATALOG_FILTER_ORDER.some((key) => state.catalogFilters[key]) || state.catalogFilters.search ||
    state.catalogFilters.sort !== "catalog" || state.catalogFilters.direction !== "asc";
  if (Array.isArray(payload.shards)) {
    renderPublicCatalogExplorer([], payload, true);
    // A link that narrows by nothing a shard is chosen on (a size, a sort) asks for the whole catalog.
    catalogBrowsingAll = Boolean(narrowed) && !(state.catalogFilters.problem || state.catalogFilters.family || state.catalogFilters.search);
    if (narrowed) return loadCatalogScope(payload);
  } else if (Array.isArray(payload.items) && payload.items.length > 0) {
    renderPublicCatalogExplorer(payload.items, null, !narrowed);
  } else {
    state.stage.innerHTML = `${renderBenchmarksHeader({ total: 0, familyCount: 0, problems: payload.problems }, payload.snapshot)}<section class="listing-section"><h2 class="visually-hidden">Problem classes</h2>${renderProblemRows(payload.problems)}</section>`;
    setStatus(`Loaded ${payload.problems.length} problem classes`);
  }
}

function renderProblemIndex(payload) {
  // No sidebar here: its four totals fit in the heading, and the list needs the width.
  setPage(payload.title, `Browse benchmark families available under ${payload.problem_type}.`, payload.breadcrumbs, "listing");
  state.aside.innerHTML = "";
  state.stage.innerHTML = `${renderProblemHeader(payload)}${renderFamilyRows(payload.families)}`;
  setStatus(`Loaded ${payload.families.length} families`);
}

// ── A7 step 2: inspector pane on instance-list pages ──────────────────────
// Selecting a row fills the right-side pane (mini route preview, key facts,
// BKS/provenance, actions); Enter or a direct link still opens the record.
// The pane exists only on catalog index pages whose rows are instances;
// higher catalog levels and every route/URL stay untouched.

let inspectorRoute = null;
let inspectorLoadToken = 0;

function inspectorStatusChip(item) {
  const availability = item.objective_availability || [];
  const info = availability.map(claimInfo).find((value) => value?.warning) || availability.map(claimInfo).find(Boolean);
  return info ? claimBadge(info) : "";
}

function renderInspectorPaneShell(item) {
  if (!item) {
    return `<div class="inspector-kicker">Inspector</div><div class="empty-state">Select an instance row to inspect it.</div>`;
  }
  const problemType = item.locator?.problem_type || "";
  const problemChip = problemType ? `<span class="badge">${escapeHtml(problemType)}</span>` : "";
  const workbenchAction = supportsWorkbenchInstance(item)
    ? `<a class="button-link" href="${routeHref('/workbench/')}?instance=${encodeURIComponent(item.route_path)}">Open in workbench →</a>`
    : "";
  return `
    <div class="inspector-kicker">Inspector</div>
    <div class="inspector-title-row"><span class="inspector-name">${escapeHtml(item.display_name)}</span>${problemChip}${inspectorStatusChip(item)}</div>
    <div class="inspector-preview" data-inspector-preview><div class="inspector-preview-skeleton" aria-hidden="true"></div></div>
    <div class="inspector-details" data-inspector-details><div class="meta-line">Loading instance details…</div></div>
    <div class="inspector-actions">
      <a class="button-link primary" href="${routeHref(item.route_path)}">Open full record →</a>
      ${workbenchAction}
    </div>`;
}

function renderInspectorDetails(item, payload, preview, rawInstance = null) {
  const summary = payload.summary || {};
  const entries = payload.bks_entries || [];
  const entry = preview?.selectedEntry || null;
  const objectiveChips = entries.length > 1
    ? `<div class="selector-row">${entries
        .map((candidate) => `<button type="button" class="bks-chip${entry && candidate.objective_function === entry.objective_function ? " active" : ""}" data-inspector-objective="${escapeHtml(candidate.objective_function)}">${escapeHtml(candidate.objective_function)}</button>`)
        .join("")}</div>`
    : "";
  // One list, label then value, the same shape as every other fact list on the
  // site. The cost leads and is the only emphasised value.
  const facts = [];
  if (entry) {
    facts.push(["BKS cost", { html: `<strong class="inspector-cost">${escapeHtml(displayedCost(entry, { compactCost: true }))}</strong>` }]);
    // With several BKS the chips above already name the selected objective.
    if (entries.length <= 1) facts.push(["Objective", entry.objective_function]);
    facts.push(["Routes", routesStatValue(entry) || "n/a"]);
  } else {
    facts.push(["BKS", "None published"]);
  }
  facts.push(["Customers", summary.num_customers ?? item.num_customers]);
  facts.push(["Capacity", summary.vehicle_capacity ?? "n/a"]);
  // Compact by design: the claim chip in the title row is enough here. The
  // full claim detail (target, solver, campaign) lives on the record page's
  // BKS card. Only the short attribution rows stay.
  if (entry?.method) facts.push(["Method", entry.method]);
  if (entry?.authors) facts.push(["Authors", entry.authors]);
  const claim = claimInfo(entry);
  if (claim?.warning) facts.push(["Profile warning", { html: `<span class="claim-warning">⚠ ${escapeHtml(claim.warning)}</span>` }]);
  const downloads = [
    `<a class="download-chip" href="${artifactHref(item.artifact_vrp_json_path)}" target="_blank" rel="noopener">.vrp.json ↓</a>`,
    renderVrpExportChips(rawInstance, {
      vrpJsonPath: item.artifact_vrp_json_path,
      distancesPath: item.artifact_distances_path,
      distancesSha256: item.artifact_distances_sha256,
      coordinateExports: item.coordinate_exports === true,
    }),
    entry?.artifact_path ? `<a class="download-chip" href="${artifactHref(entry.artifact_path)}" target="_blank" rel="noopener">.bks.${escapeHtml(entry.objective_function)}.json ↓</a>` : "",
  ].join("");
  return `${objectiveChips}${renderStatGrid(facts)}<div class="inspector-downloads"><h3>Downloads</h3><div class="inline-actions">${downloads}</div></div>`;
}

async function hydrateInspectorPane(item, preferredObjective = null) {
  const token = ++inspectorLoadToken;
  const pane = state.stage.querySelector("[data-inspector-pane]");
  if (!pane || !item) {
    return;
  }
  try {
    const payload = await fetchWorkbenchPayloadForRoute(item.route_path);
    const preview = await loadWorkbenchInstancePreview(payload, preferredObjective);
    if (token !== inspectorLoadToken || inspectorRoute !== item.route_path) {
      return;
    }
    const routeGeometryMeta = await routeGeometryMetaForEntry(preview?.selectedEntry);
    if (token !== inspectorLoadToken || inspectorRoute !== item.route_path) {
      return;
    }
    const previewBox = pane.querySelector("[data-inspector-preview]");
    if (previewBox && preview?.instanceData) {
      previewBox.innerHTML = renderPreviewSvg(preview.instanceData, preview.selectedBksData, preview.selectedEntry, {
        compactCost: true,
        geometryMeta: mergeGeometryMeta(preview.geometryMeta, routeGeometryMeta),
        metricVariant: payload.summary?.metric_variant,
        viewerRenderMode: routeGeometryMeta ? "cached_road" : payload.summary?.viewer_render_mode,
        roadCacheStatus: routeGeometryMeta ? "complete" : payload.summary?.road_cache_status,
      });
    }
    // The raw (ENU) instance JSON is already memoized by the preview; the
    // export chips need it to know the metric and whether a matrix exists.
    const rawInstance = await fetchJsonMemo(artifactHref(item.artifact_vrp_json_path)).catch(() => null);
    if (token !== inspectorLoadToken || inspectorRoute !== item.route_path) {
      return;
    }
    const details = pane.querySelector("[data-inspector-details]");
    if (details) {
      details.innerHTML = renderInspectorDetails(item, payload, preview, rawInstance);
      details.querySelectorAll("[data-inspector-objective]").forEach((button) => {
        button.addEventListener("click", () => hydrateInspectorPane(item, button.dataset.inspectorObjective));
      });
    }
  } catch (error) {
    console.warn("Unable to hydrate the inspector pane", error);
    if (token === inspectorLoadToken) {
      const details = pane.querySelector("[data-inspector-details]");
      if (details) {
        details.innerHTML = `<div class="empty-state">Unable to load this instance's details.</div>`;
      }
    }
  }
}

function selectInspectorRow(route, itemsByRoute) {
  inspectorRoute = route;
  state.stage.querySelectorAll("[data-inspect-route]").forEach((row) => {
    row.classList.toggle("inspector-selected", row.dataset.inspectRoute === route);
  });
  const pane = state.stage.querySelector("[data-inspector-pane]");
  const item = itemsByRoute.get(route);
  if (!pane) {
    return;
  }
  pane.innerHTML = renderInspectorPaneShell(item);
  if (item) {
    hydrateInspectorPane(item);
  }
}

function inspectorPaneVisible() {
  const pane = state.stage.querySelector("[data-inspector-pane]");
  return Boolean(pane && pane.offsetParent !== null);
}

function attachInspectorRows(itemsByRoute) {
  state.stage.querySelectorAll("[data-inspect-route]").forEach((row) => {
    const route = row.dataset.inspectRoute;
    row.addEventListener("click", (event) => {
      if (event.target.closest("a")) {
        return;
      }
      if (!inspectorPaneVisible()) {
        window.location.href = routeHref(route);
        return;
      }
      selectInspectorRow(route, itemsByRoute);
    });
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        window.location.href = routeHref(route);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const rows = Array.from(state.stage.querySelectorAll("[data-inspect-route]"));
        const nextRow = rows[rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1)];
        if (nextRow) {
          nextRow.focus();
          selectInspectorRow(nextRow.dataset.inspectRoute, itemsByRoute);
        }
      }
    });
  });
}

// The rows of a summary card, kept to what distinguishes the family. A count of
// zero is left out (a classic benchmark has no places), and "all with a BKS"
// is said only when it was checked on the instances themselves.
function catalogSummaryRows(summary, items = []) {
  const everySolved = items.length > 0 && items.every((item) => item.bks_count > 0);
  const rows = [["Instances", everySolved ? `${summary.instance_count} · all with a BKS` : summary.instance_count]];
  if (!everySolved) rows.push(["BKS", summary.bks_count]);
  const counts = items.map((item) => item.num_customers).filter(Number.isFinite);
  const sizeGroups = summary.size_bucket_count > 1 ? `${summary.size_bucket_count} size groups` : "";
  if (counts.length > 0) {
    const low = minOf(counts);
    const high = maxOf(counts);
    rows.push(["Customers", [low === high ? String(low) : `${low} to ${high}`, sizeGroups].filter(Boolean).join(" · ")]);
  } else if (summary.size_bucket_count > 0) {
    rows.push(["Size groups", summary.size_bucket_count]);
  }
  if (summary.place_count > 0) rows.push(["Places", summary.place_count]);
  return rows;
}

// Whether the description is shown whole. It takes the height the column has
// left, so this changes with the window; the toggle exists only while some of
// the text is out of sight, or to fold it back.
function updateDescriptionCut() {
  const box = state.aside.querySelector("[data-clamp]");
  const toggle = state.aside.querySelector("[data-clamp-toggle]");
  if (!box || !toggle) return;
  const cut = !state.descriptionExpanded && box.scrollHeight > box.clientHeight + 2;
  box.classList.toggle("cut", cut);
  toggle.hidden = !(cut || state.descriptionExpanded);
}

// The left column of a family page stays on screen while the table scrolls, and
// is given exactly the height the window has for it: from its own top edge
// (below the header until the page scrolls, then 16px) to 16px above the bottom.
// The description flexes inside that height; the filters never leave the screen.
function fitAsideToWindow() {
  const aside = state.aside;
  if (!aside || !aside.classList.contains("aside-fit")) return;
  const top = Math.max(16, aside.getBoundingClientRect().top);
  // At the end of a short listing the page stops before the window does: the
  // column then ends with its own grid area, not with the window.
  const layoutBox = state.layout.getBoundingClientRect();
  const areaBottom = layoutBox.bottom - (parseFloat(getComputedStyle(state.layout).paddingBottom) || 0);
  const bottom = Math.min(window.innerHeight - 16, areaBottom);
  aside.style.setProperty("--aside-max", `${Math.max(280, bottom - top)}px`);
  updateDescriptionCut();
}

// On a family page the instance table spans the centre column, names on the
// left and costs against the right edge. When the columns left of the route
// count fit in the left half, the table puts that count on its centre line
// (the grouped table of a metric family always does). When they do not, the
// columns keep their natural widths: a centred count is not worth wrapping names.
function centreRoutesColumn() {
  const table = state.stage?.querySelector(".instance-table.cost-last");
  const routes = table?.tHead?.rows[0]?.querySelector(".table-cell-routes");
  if (!table || !routes) return;
  table.classList.remove("routes-centred");
  // Natural widths: the columns as wide as their content, measured once.
  table.style.width = "max-content";
  const before = routes.getBoundingClientRect().left - table.getBoundingClientRect().left;
  const own = routes.getBoundingClientRect().width;
  table.style.width = "";
  const available = table.parentElement.clientWidth;
  // .routes-centred gives the route column the middle tenth and the cost the right 45%.
  table.classList.toggle("routes-centred", before <= available * 0.45 && own <= available * 0.1);
}

// Scrolling moves the column's top edge, so its height is refitted; only a resize
// can change the table's width, so only a resize measures the table again (that
// forces two layouts of a table of several hundred rows).
let asideFitQueued = false;
let tableFitWanted = false;
function queueAsideFit(event) {
  if (event?.type === "resize") tableFitWanted = true;
  if (asideFitQueued) return;
  asideFitQueued = true;
  window.requestAnimationFrame(() => {
    asideFitQueued = false;
    fitAsideToWindow();
    if (tableFitWanted) {
      tableFitWanted = false;
      centreRoutesColumn();
    }
  });
}
window.addEventListener("scroll", queueAsideFit, { passive: true });
window.addEventListener("resize", queueAsideFit);

// The filters re-render the whole aside, so whether the description is open is
// kept in state.
function setupDescriptionClamp() {
  const box = state.aside.querySelector("[data-clamp]");
  const toggle = state.aside.querySelector("[data-clamp-toggle]");
  if (!box || !toggle) return;
  toggle.addEventListener("click", () => {
    state.descriptionExpanded = !state.descriptionExpanded;
    box.classList.toggle("expanded", state.descriptionExpanded);
    toggle.textContent = state.descriptionExpanded ? "Show less" : "Show more";
    toggle.setAttribute("aria-expanded", state.descriptionExpanded ? "true" : "false");
    updateDescriptionCut();
  });
}

function renderCatalogIndex(payload) {
  setPage(payload.title, payload.description || `Static listing for ${payload.benchmark_name}.`, payload.breadcrumbs, "catalog");
  migrateSizeBucketFilter(payload);
  const filteredItems = filteredCollectionItems(payload);
  // The description is what tells one family from another, so it sits above
  // the filters, cut to a few lines until asked for.
  // It is the one card of the column that gives way: it takes the height the
  // others leave, and shows whole when the window is tall enough.
  const descriptionCard = payload.context_route_path
    ? `<section class="card description-card"><h2>Description</h2><div class="clamped-prose${state.descriptionExpanded ? " expanded" : ""}" data-clamp>${renderMarkdownBlocks(payload.context_summary || "")}</div><div class="inline-actions"><button type="button" class="mini-link" data-clamp-toggle aria-expanded="${state.descriptionExpanded ? "true" : "false"}" hidden>${state.descriptionExpanded ? "Show less" : "Show more"}</button><a class="mini-link" href="${routeHref(payload.context_route_path)}">Full description →</a></div></section>`
    : "";
  const asideScroll = state.aside.scrollTop;
  state.aside.classList.add("aside-fit");
  state.aside.innerHTML = [
    renderCard(
      "Catalog Summary",
      `<div class="card-title">${escapeHtml(payload.title || payload.benchmark_name || "")}</div>${renderStatGrid(catalogSummaryRows(payload.summary, payload.items))}<div class="badge-row">${payload.summary.supported_objective_functions.map((objective) => badge(objective)).join("")}</div>`,
    ),
    descriptionCard,
    renderCollectionFilterCard(payload, filteredItems.length),
    renderSubrouteList("Variants", payload.variant_routes),
    renderSubrouteList("Subsets", payload.subset_routes),
    renderSubrouteList("Places", payload.place_routes),
    renderSubrouteList("Sizes", payload.size_routes),
  ].join("");
  const timeWindows = payload.problem_type === "VRPTW" && payload.benchmark_name === "Poryos2026"
    && payload.items.every(item => item.base_instance && item.tw_set);
  const groupsByMetricVariant =
    payload.payload_kind === "family_index" && hasMetricVariantGroups(filteredItems);
  const tableHtml = timeWindows || groupsByMetricVariant
    ? renderInstanceGroups(filteredItems, true, { inspector: true, timeWindows })
    : renderInstanceRows(filteredItems, { inspector: true });
  state.stage.innerHTML = `<div class="catalog-with-inspector"><div class="catalog-table-col">${renderTableCaption(filteredItems, { inspector: true, timeWindows })}${tableHtml}</div><aside class="inspector-pane" data-inspector-pane></aside></div>`;
  setupDescriptionClamp();
  fitAsideToWindow();
  centreRoutesColumn();
  state.aside.scrollTop = asideScroll;
  const itemsByRoute = new Map(filteredItems.map((item) => [item.route_path, item]));
  attachInspectorRows(itemsByRoute);
  const initialRoute = itemsByRoute.has(inspectorRoute) ? inspectorRoute : (filteredItems[0]?.route_path ?? null);
  selectInspectorRow(initialRoute, itemsByRoute);
  const sortSelect = state.aside.querySelector("[data-collection-sort]");
  if (sortSelect) sortSelect.value = state.collectionFilters.sort;
  bindFilterControls(state.aside, "data-collection-filter", (key, value, focusSelector) => {
    state.collectionFilters[key] = value;
    syncCollectionFilterUrl();
    renderCatalogIndex(payload);
    state.aside.querySelector(focusSelector)?.focus({ preventScroll: true });
  });
  state.aside.querySelector("[data-collection-search]")?.addEventListener("change", (event) => {
    state.collectionFilters.search = event.target.value;
    syncCollectionFilterUrl();
    renderCatalogIndex(payload);
  });
  sortSelect?.addEventListener("change", (event) => {
    state.collectionFilters.sort = normalizeCollectionSort(event.target.value);
    syncCollectionFilterUrl();
    renderCatalogIndex(payload);
  });
  state.aside.querySelector("[data-collection-reset]")?.addEventListener("click", () => {
    Object.keys(COLLECTION_FILTER_QUERY_KEYS).forEach((key) => { state.collectionFilters[key] = ""; });
    state.collectionFilters.search = "";
    state.collectionFilters.sort = "size-name";
    syncCollectionFilterUrl();
    renderCatalogIndex(payload);
  });
  setStatus(`Loaded ${filteredItems.length} of ${payload.items.length} instances`);
}

function renderFamilyContext(payload) {
  setPage(payload.title, "Benchmark family provenance, objective contract, and curation notes.", payload.breadcrumbs, "editorial");
  const licenseCard = payload.license_markdown || payload.license_spdx_id
    ? renderCard(
        "License",
        `${payload.license_spdx_id ? `<div class="badge-row">${badge(payload.license_spdx_id, true)}</div>` : ""}${payload.license_markdown ? renderMarkdownBlocks(payload.license_markdown) : ""}`,
      )
    : "";
  state.aside.innerHTML = [
    renderCard(
      "Family",
      `${renderStatGrid([
        ["Problem", payload.problem_type],
        ["Benchmark", payload.benchmark_name],
        ["Snapshot", payload.snapshot.snapshot_id],
      ])}<div class="inline-actions" style="margin-top:0.8rem"><a class="button-link primary" href="${routeHref(payload.family_route_path)}">Open family</a></div>`,
    ),
    licenseCard,
  ].join("");
  state.stage.innerHTML = `<article class="context-prose">${renderMarkdownBlocks(payload.markdown)}</article>`;
  setStatus(`Loaded context for ${payload.problem_type} / ${payload.benchmark_name}`);
}

// Math.min/Math.max take an *argument list*, so `Math.min(...values)` is bounded
// by how many arguments the engine will accept -- around 240 000 in V8, after
// which it throws RangeError: Maximum call stack size exceeded. Every array here
// grows with the instance, and a solution's road geometry reaches 2.2 million
// points on the largest published instance, so the spread form is a size limit
// disguised as a convenience.
function minOf(values) {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] < best) best = values[index];
  }
  return Number.isFinite(best) ? best : null;
}

function maxOf(values) {
  let best = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] > best) best = values[index];
  }
  return Number.isFinite(best) ? best : null;
}

// Accepts either one array of points or several, so a caller with a node list
// and a per-route geometry list does not have to concatenate millions of points
// into a throwaway array just to measure them.
function coordinateBounds(...pointLists) {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let seen = 0;
  for (const points of pointLists) {
    if (!Array.isArray(points)) {
      continue;
    }
    for (let index = 0; index < points.length; index += 1) {
      const point = points[index];
      if (!Array.isArray(point) || point.length < 2) {
        continue;
      }
      const x = Number(point[0]);
      const y = Number(point[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        continue;
      }
      seen += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return seen > 0 ? { minX, maxX, minY, maxY } : null;
}

function projectCoordinates(points, width, height, bounds = null) {
  if (!Array.isArray(points) || points.length === 0) {
    return [];
  }
  const activeBounds = bounds || coordinateBounds(points);
  if (!activeBounds) {
    return [];
  }
  const pad = 28;
  const usableWidth = Math.max(width - pad * 2, 1);
  const usableHeight = Math.max(height - pad * 2, 1);
  const spanX = Math.max(activeBounds.maxX - activeBounds.minX, 0);
  const spanY = Math.max(activeBounds.maxY - activeBounds.minY, 0);
  const scaleX = spanX > 0 ? usableWidth / spanX : Number.POSITIVE_INFINITY;
  const scaleY = spanY > 0 ? usableHeight / spanY : Number.POSITIVE_INFINITY;
  let scale = Math.min(scaleX, scaleY);
  if (!Number.isFinite(scale)) {
    scale = 1;
  }
  const drawnWidth = spanX * scale;
  const drawnHeight = spanY * scale;
  const offsetX = pad + Math.max((usableWidth - drawnWidth) / 2, 0);
  const offsetY = pad + Math.max((usableHeight - drawnHeight) / 2, 0);

  return points.map((point) => {
    const normalized = normalizeGeometryPoint(point);
    if (!normalized) {
      return null;
    }
    return {
      x: offsetX + (normalized[0] - activeBounds.minX) * scale,
      y: offsetY + (activeBounds.maxY - normalized[1]) * scale,
    };
  });
}

function normalizeGeometryPoint(value) {
  if (!Array.isArray(value) || value.length < 2) {
    return null;
  }
  const x = Number(value[0]);
  const y = Number(value[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return [x, y];
}

function geometryPointFromMetaNode(node) {
  if (!node || typeof node !== "object") {
    return null;
  }
  if (Number.isFinite(Number(node.poi_lon)) && Number.isFinite(Number(node.poi_lat))) {
    return [Number(node.poi_lon), Number(node.poi_lat)];
  }
  if (Number.isFinite(Number(node.enu_x)) && Number.isFinite(Number(node.enu_y))) {
    return [Number(node.enu_x), Number(node.enu_y)];
  }
  return null;
}

function metaNodeIndexOffset(metaNodes) {
  const nodeIds = Array.isArray(metaNodes)
    ? metaNodes.map((node) => Number(node?.instance_node_id)).filter(Number.isFinite)
    : [];
  return nodeIds.length > 0 && minOf(nodeIds) === 0 ? 0 : 1;
}

function resolveViewerNodeCoordinates(instanceData, geometryMeta) {
  const fallbackCoordinates = Array.isArray(instanceData.coordinates) ? instanceData.coordinates : [];
  const metaNodes = Array.isArray(geometryMeta?.nodes) ? geometryMeta.nodes : [];
  if (metaNodes.length === 0) {
    return fallbackCoordinates;
  }

  const resolved = [];
  const offset = metaNodeIndexOffset(metaNodes);
  metaNodes.forEach((node) => {
    const point = geometryPointFromMetaNode(node);
    const instanceNodeId = Number(node?.instance_node_id);
    if (!point || !Number.isFinite(instanceNodeId)) {
      return;
    }
    resolved[instanceNodeId - offset] = point;
  });

  const missingPoints = fallbackCoordinates.some((_, index) => !resolved[index]);
  return missingPoints ? fallbackCoordinates : resolved;
}

function resolveViewerGraphVertexIds(instanceData, geometryMeta) {
  const fallbackCoordinates = Array.isArray(instanceData.coordinates) ? instanceData.coordinates : [];
  const metaNodes = Array.isArray(geometryMeta?.nodes) ? geometryMeta.nodes : [];
  if (metaNodes.length === 0) {
    return fallbackCoordinates.map((_, index) => index + 1);
  }

  const resolved = [];
  const offset = metaNodeIndexOffset(metaNodes);
  metaNodes.forEach((node) => {
    const instanceNodeId = Number(node?.instance_node_id);
    const graphVertexId = Number(node?.graph_vertex_id);
    if (!Number.isFinite(instanceNodeId) || !Number.isFinite(graphVertexId)) {
      return;
    }
    resolved[instanceNodeId - offset] = graphVertexId;
  });

  const missingIds = fallbackCoordinates.some((_, index) => !Number.isFinite(Number(resolved[index])));
  return missingIds ? fallbackCoordinates.map((_, index) => index + 1) : resolved;
}

function resolveViewerInstanceNodeIds(instanceData, geometryMeta) {
  const fallbackCoordinates = Array.isArray(instanceData.coordinates) ? instanceData.coordinates : [];
  const metaNodes = Array.isArray(geometryMeta?.nodes) ? geometryMeta.nodes : [];
  if (metaNodes.length === 0) {
    return fallbackCoordinates.map((_, index) => index + 1);
  }

  const resolved = [];
  const offset = metaNodeIndexOffset(metaNodes);
  metaNodes.forEach((node) => {
    const instanceNodeId = Number(node?.instance_node_id);
    if (!Number.isFinite(instanceNodeId)) {
      return;
    }
    resolved[instanceNodeId - offset] = instanceNodeId;
  });

  const missingIds = fallbackCoordinates.some((_, index) => !Number.isFinite(Number(resolved[index])));
  return missingIds ? fallbackCoordinates.map((_, index) => index + 1) : resolved;
}

function mergeGeometrySegments(segments) {
  const merged = [];
  segments.forEach((segment, segmentIndex) => {
    segment.forEach((point, pointIndex) => {
      if (segmentIndex > 0 && pointIndex === 0) {
        return;
      }
      merged.push(point);
    });
  });
  return merged;
}

function isLonLatPoint(point) {
  return Array.isArray(point)
    && point.length >= 2
    && Math.abs(Number(point[0])) <= 180
    && Math.abs(Number(point[1])) <= 90;
}

function pointDistanceMeters(firstPoint, secondPoint) {
  if (isLonLatPoint(firstPoint) && isLonLatPoint(secondPoint)) {
    const meanLat = (Number(firstPoint[1]) + Number(secondPoint[1])) / 2;
    const lonScale = 111320 * Math.cos((meanLat * Math.PI) / 180);
    const latScale = 111320;
    return Math.hypot((Number(firstPoint[0]) - Number(secondPoint[0])) * lonScale, (Number(firstPoint[1]) - Number(secondPoint[1])) * latScale);
  }
  return Math.hypot(Number(firstPoint[0]) - Number(secondPoint[0]), Number(firstPoint[1]) - Number(secondPoint[1]));
}

function cachedSegmentMatchesEndpoints(segment, expectedFrom, expectedTo) {
  if (!expectedFrom || !expectedTo) {
    return true;
  }
  if (!Array.isArray(segment) || segment.length < 2) {
    return false;
  }
  return pointDistanceMeters(segment[0], expectedFrom) <= ROAD_CACHE_ENDPOINT_TOLERANCE_METERS
    && pointDistanceMeters(segment[segment.length - 1], expectedTo) <= ROAD_CACHE_ENDPOINT_TOLERANCE_METERS;
}

function cachedSegmentFromKeys(metricCache, key, reverseKey, expectedFrom, expectedTo) {
  let rawSegment = metricCache[key];
  let shouldReverse = false;
  if (!Array.isArray(rawSegment)) {
    rawSegment = metricCache[reverseKey];
    shouldReverse = Array.isArray(rawSegment);
  }
  if (!Array.isArray(rawSegment) || rawSegment.length < 2) {
    return null;
  }
  const normalizedSegment = rawSegment.map(normalizeGeometryPoint).filter(Boolean);
  if (shouldReverse) {
    normalizedSegment.reverse();
  }
  if (normalizedSegment.length < 2) {
    return null;
  }
  return cachedSegmentMatchesEndpoints(normalizedSegment, expectedFrom, expectedTo) ? normalizedSegment : null;
}

function cachedRouteSegments(sequence, metricCache, graphVertexIds, nodeCoordinates, instanceNodeIds) {
  if (!metricCache || typeof metricCache !== "object") {
    return null;
  }

  const segments = [];
  for (let index = 1; index < sequence.length; index += 1) {
    const fromIndex = Number(sequence[index - 1]);
    const toIndex = Number(sequence[index]);
    const expectedFrom = normalizeGeometryPoint(nodeCoordinates[fromIndex]);
    const expectedTo = normalizeGeometryPoint(nodeCoordinates[toIndex]);

    const fromNodeId = Number(instanceNodeIds?.[fromIndex]);
    const toNodeId = Number(instanceNodeIds?.[toIndex]);
    let normalizedSegment = null;
    if (Number.isFinite(fromNodeId) && Number.isFinite(toNodeId)) {
      normalizedSegment = cachedSegmentFromKeys(
        metricCache,
        `node:${fromNodeId}_${toNodeId}`,
        `node:${toNodeId}_${fromNodeId}`,
        expectedFrom,
        expectedTo,
      );
    }

    if (!normalizedSegment) {
      const fromId = Number(graphVertexIds[fromIndex]);
      const toId = Number(graphVertexIds[toIndex]);
      if (!Number.isFinite(fromId) || !Number.isFinite(toId)) {
        return null;
      }
      normalizedSegment = cachedSegmentFromKeys(metricCache, `${fromId}_${toId}`, `${toId}_${fromId}`, expectedFrom, expectedTo);
    }

    if (!normalizedSegment) {
      return null;
    }
    segments.push(normalizedSegment);
  }

  return segments;
}

function cachedRouteCoordinates(sequence, metricCache, graphVertexIds, nodeCoordinates, instanceNodeIds) {
  const segments = cachedRouteSegments(sequence, metricCache, graphVertexIds, nodeCoordinates, instanceNodeIds);
  return segments ? mergeGeometrySegments(segments) : null;
}

function routeNodeLookup(routes) {
  const lookup = new Map();
  if (!Array.isArray(routes)) {
    return lookup;
  }
  routes.forEach((route, routeIndex) => {
    if (!Array.isArray(route)) {
      return;
    }
    route.forEach((nodeIndex) => {
      const normalizedIndex = Number(nodeIndex);
      if (Number.isFinite(normalizedIndex) && !lookup.has(normalizedIndex)) {
        lookup.set(normalizedIndex, routeIndex);
      }
    });
  });
  return lookup;
}

function resolvePreviewGeometry(instanceData, bksData, selectedEntry, options = {}) {
  const geometryMeta = options.geometryMeta || null;
  const metricVariant = String(options.metricVariant || "").toLowerCase();
  const nodeCoordinates = resolveViewerNodeCoordinates(instanceData, geometryMeta);
  const graphVertexIds = resolveViewerGraphVertexIds(instanceData, geometryMeta);
  const instanceNodeIds = resolveViewerInstanceNodeIds(instanceData, geometryMeta);
  const depotIndex = Number(instanceData.depot || 0);
  const routes = Array.isArray(bksData?.routes) ? bksData.routes : [];
  const metricCache = geometryMeta?.road_cache?.[metricVariant];
  const cachedRoadAvailable = options.viewerRenderMode === "cached_road" && options.roadCacheStatus === "complete" && metricCache;
  const straightFallbackPaths = new Set(geometryMeta?.route_geometry_straight_fallback_paths || []);

  const routeLines = routes.map((route, routeIndex) => {
    const sequence = [depotIndex, ...route.map((nodeIndex) => Number(nodeIndex)), depotIndex];
    const cachedSegments = cachedRoadAvailable ? cachedRouteSegments(sequence, metricCache, graphVertexIds, nodeCoordinates, instanceNodeIds) : null;
    const cachedCoordinates = cachedSegments ? mergeGeometrySegments(cachedSegments) : null;
    const hasStraightFallback = sequence.slice(1).some((toNode, edgeIndex) => straightFallbackPaths.has(`${sequence[edgeIndex]}-${toNode}`));
    const routeCoordinates = cachedCoordinates || sequence.map((nodeIndex) => normalizeGeometryPoint(nodeCoordinates[nodeIndex])).filter(Boolean);
    const segments = cachedSegments || sequence.slice(0, -1).map((_, segmentIndex) => [
      normalizeGeometryPoint(nodeCoordinates[sequence[segmentIndex]]),
      normalizeGeometryPoint(nodeCoordinates[sequence[segmentIndex + 1]]),
    ].filter(Boolean));
    return {
      routeIndex,
      sequence,
      coordinates: routeCoordinates,
      segments,
      source: cachedCoordinates ? (hasStraightFallback ? "mixed" : "cached_road") : "straight_line",
      stopCount: route.length,
    };
  });

  return {
    depotIndex,
    nodeCoordinates,
    routeLines,
    routeMembership: routeNodeLookup(routes),
    hasCachedRoadRoutes: routeLines.some((routeLine) => routeLine.source === "cached_road"),
    geometryNoteHtml: selectedEntry
      ? (() => {
          const objective = escapeHtml(selectedEntry.objective_function);
          const costHtml = costSpan(displayedCost(selectedEntry, options));
          if (selectedEntry.num_routes == null) {
            return `${objective} · ${costHtml}`;
          }
          const routesText = `${escapeHtml(String(selectedEntry.num_routes))} routes`;
          const routesHtml = isHierarchicalObjective(selectedEntry)
            ? `<span class="badge-cost">${routesText}</span>`
            : routesText;
          return `${objective} · ${routesHtml} · ${costHtml}`;
        })()
      : escapeHtml("Instance preview without BKS overlay"),
  };
}

// Only the road metrics draw depot legs that follow real streets. Euclidean
// variants -- and the historical families, which carry no metric variant -- draw
// them as long straight chords across the picture, so those keep them faded.
function usesRoadMetric(summary) {
  return ["fastest", "shortest"].includes(String(summary?.metric_variant || "").toLowerCase());
}

function supportsWorkbenchInstance(value) {
  const placeSlug = String(value?.place_slug || value?.summary?.place_slug || "").trim();
  return placeSlug.length > 0;
}

// Five-pointed star polygon, first point up, as an SVG "points" string. Used for
// the depot marker so it stays distinguishable from the customer dots.
function starPoints(centerX, centerY, outerRadius, innerRatio = 0.42, spikes = 5) {
  const innerRadius = outerRadius * innerRatio;
  const points = [];
  for (let index = 0; index < spikes * 2; index += 1) {
    const radius = index % 2 === 0 ? outerRadius : innerRadius;
    const angle = -Math.PI / 2 + (index * Math.PI) / spikes;
    points.push(`${(centerX + radius * Math.cos(angle)).toFixed(2)},${(centerY + radius * Math.sin(angle)).toFixed(2)}`);
  }
  return points.join(" ");
}

// Drop points the viewer cannot see. Road geometry is stored at full surveyed
// fidelity -- the largest published solution traverses 2.2 million points -- but
// this preview is 860x520 px, so anything closer than half a pixel to the last
// kept point cannot change a rendered stroke. It can very much change whether
// the page finishes rendering: emitting every point produces a polyline
// attribute tens of megabytes long, per route.
//
// Endpoints are always kept, so a route still starts and ends where it should.
const PREVIEW_MIN_POINT_SPACING_PX = 0.5;

function thinProjectedPath(projected, spacing = PREVIEW_MIN_POINT_SPACING_PX) {
  if (projected.length <= 2) {
    return projected;
  }
  const minimumSquared = spacing * spacing;
  const kept = [projected[0]];
  let last = projected[0];
  for (let index = 1; index < projected.length - 1; index += 1) {
    const point = projected[index];
    const dx = point.x - last.x;
    const dy = point.y - last.y;
    if (dx * dx + dy * dy >= minimumSquared) {
      kept.push(point);
      last = point;
    }
  }
  kept.push(projected[projected.length - 1]);
  return kept;
}

// A zoomable drawing needs finer paths than a thumbnail: half a pixel at full
// view is four pixels at 8x. The record page asks for 4x the detail, unless the
// solution is so large (millions of road points) that the page would not finish.
const VIEWER_DETAIL_POINT_LIMIT = 250000;

function renderPreviewSvg(instanceData, bksData, selectedEntry, options = {}) {
  const width = 860;
  const height = 520;
  // The record page's drawing is interactive (zoom, hover, click); the home and
  // inspector thumbnails are plain pictures with native tooltips.
  const interactive = options.interactive === true;
  const previewGeometry = resolvePreviewGeometry(instanceData, bksData, selectedEntry, options);
  // One list per route rather than one concatenated array: flattening here built
  // a throwaway array of every geometry point in the solution -- 2.2 million of
  // them on the largest instance -- purely to take a min and a max. The argument
  // count is the route count, a few hundred at most.
  const projectionBounds = coordinateBounds(
    previewGeometry.nodeCoordinates || [],
    ...previewGeometry.routeLines.map((routeLine) => routeLine.coordinates || []),
  );
  const projectedNodes = projectCoordinates(previewGeometry.nodeCoordinates || [], width, height, projectionBounds);
  const display = {
    hiddenRoutes: options.displayOptions?.hiddenRoutes || new Set(),
    depotLegMode: options.displayOptions?.depotLegMode || "full",
    fadedOpacity: options.displayOptions?.fadedOpacity ?? 0.25,
    routeOpacity: options.displayOptions?.routeOpacity ?? 1,
    // Thumbnails (home previews, catalog inspector) pass no display options and
    // keep the plain dot; the instance solution view opts into the star.
    depotStar: options.displayOptions?.depotStar ?? false,
  };
  let pointCount = 0;
  if (interactive) {
    for (const routeLine of previewGeometry.routeLines) pointCount += routeLine.coordinates?.length || 0;
  }
  const spacing = interactive && pointCount <= VIEWER_DETAIL_POINT_LIMIT ? PREVIEW_MIN_POINT_SPACING_PX / 4 : PREVIEW_MIN_POINT_SPACING_PX;
  // On the interactive drawing a stroke keeps its width on screen whatever the zoom.
  const steady = interactive ? ' vector-effect="non-scaling-stroke"' : "";
  const pointsFor = (points) => {
    const projected = projectCoordinates(points || [], width, height, projectionBounds).filter(Boolean);
    return projected.length < 2 ? "" : thinProjectedPath(projected, spacing).map((point) => `${point.x},${point.y}`).join(" ");
  };
  const polylineFor = (points, color, opacity) => {
    const path = pointsFor(points);
    if (!path) {
      return "";
    }
    const opacityAttr = opacity < 1 ? ` stroke-opacity="${opacity.toFixed(3)}"` : "";
    return `<polyline fill="none" style="stroke:${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"${steady}${opacityAttr} points="${path}" />`;
  };
  const routePaths = previewGeometry.routeLines
    .map((routeLine) => {
      if (display.hiddenRoutes.has(routeLine.routeIndex)) {
        return "";
      }
      const color = PALETTE[routeLine.routeIndex % PALETTE.length];
      let body;
      if (display.depotLegMode === "full" || !Array.isArray(routeLine.segments) || routeLine.segments.length < 2) {
        body = polylineFor(routeLine.coordinates, color, display.routeOpacity);
      } else {
        // Depot legs (first and last segments) drawn separately so they can
        // fade or hide; the route body keeps full presence.
        body = polylineFor(mergeGeometrySegments(routeLine.segments.slice(1, -1)), color, display.routeOpacity);
        if (display.depotLegMode === "faded") {
          const legOpacity = Math.max(0, Math.min(1, display.fadedOpacity * display.routeOpacity));
          body += polylineFor(routeLine.segments[0], color, legOpacity);
          body += polylineFor(routeLine.segments[routeLine.segments.length - 1], color, legOpacity);
        }
      }
      if (!body) {
        return "";
      }
      const routeTitle = `Route ID ${routeLine.routeIndex + 1} · ${routeLine.stopCount} customer${routeLine.stopCount === 1 ? "" : "s"} · ${String(routeLine.source).replaceAll("_", " ")}`;
      // The interactive drawing describes arcs and nodes itself; a native tooltip would sit on top of its own.
      return `<g class="route-line">${interactive ? "" : `<title>${escapeHtml(routeTitle)}</title>`}${body}</g>`;
    })
    .join("");
  const nodes = projectedNodes
    .map((point, index) => {
      if (!point) {
        return "";
      }
      const isDepot = index === previewGeometry.depotIndex;
      const routeIndex = previewGeometry.routeMembership.get(index);
      // A customer of a hidden route stays on the drawing, so the instance is always whole.
      const nodeTitle = isDepot
        ? `Depot · ${previewGeometry.routeLines.length} route${previewGeometry.routeLines.length === 1 ? "" : "s"}`
        : routeIndex === undefined
          ? `Customer ID ${index} · no route`
          : `Customer ID ${index} · Route ID ${routeIndex + 1}`;
      const shape = isDepot && display.depotStar
        ? `<polygon points="${starPoints(point.x, point.y, 10)}" style="fill:var(--cor);stroke:var(--svg)" stroke-width="1.4" stroke-linejoin="round" />`
        : `<circle cx="${point.x}" cy="${point.y}" r="${isDepot ? 6 : 4}" style="fill:${isDepot ? 'var(--cor)' : 'var(--ptc)'}" opacity="${isDepot ? 1 : 0.8}" />`;
      // A finger needs more than a 4 px dot. The wider target only takes coarse pointers (site.css).
      const touchTarget = `<circle class="node-hit" cx="${point.x}" cy="${point.y}" r="11" fill="transparent" />`;
      return interactive
        ? `<g class="viewer-node${isDepot ? " viewer-depot" : ""}" data-node="${index}" data-cx="${point.x}" data-cy="${point.y}">${touchTarget}${shape}</g>`
        : `<g class="viewer-node"><title>${escapeHtml(nodeTitle)}</title>${shape}</g>`;
    })
    .join("");
  // One invisible, wide stroke per arc of every visible route: what the pointer
  // actually hits. It follows the drawn leg, road geometry included, and says
  // which leg of which route it is.
  let arcHitTargets = "";
  if (interactive) {
    arcHitTargets = previewGeometry.routeLines
      .filter((routeLine) => !display.hiddenRoutes.has(routeLine.routeIndex))
      .map((routeLine) => {
        const legs = routeLine.sequence.length - 1;
        if (!Array.isArray(routeLine.segments) || routeLine.segments.length !== legs) return "";
        const parts = [];
        for (let leg = 0; leg < legs; leg += 1) {
          const depotLeg = leg === 0 || leg === legs - 1;
          if (depotLeg && display.depotLegMode === "hidden" && legs >= 2) continue;
          const path = pointsFor(routeLine.segments[leg]);
          if (!path) continue;
          parts.push(`<polyline class="arc-hit" fill="none" stroke="transparent" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"${steady} points="${path}" data-arc-from="${routeLine.sequence[leg]}" data-arc-to="${routeLine.sequence[leg + 1]}" data-arc-route="${routeLine.routeIndex}" data-arc-leg="${leg}" />`);
        }
        return parts.join("");
      })
      .join("");
  }
  const geometryCaption = previewGeometry.hasCachedRoadRoutes
    ? `Cached-road preview from sidecar geometry (${String(options.metricVariant || "road").toLowerCase()})`
    : "Straight-line preview from canonical coordinates";
  if (!interactive) {
    return `
    <div class="viewer-toolbar">
      <div>${badgeHtml(previewGeometry.geometryNoteHtml, true)}</div>
      <div class="meta-line">${escapeHtml(geometryCaption)}</div>
    </div>
    <div class="viewer-frame">
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Routing preview">${routePaths}${nodes}</svg>
    </div>`;
  }
  // Arcs under the nodes: where a node sits on its arcs, the node is what is pointed at.
  return `
    <div class="viewer-toolbar">
      <div>${badgeHtml(previewGeometry.geometryNoteHtml, true)}</div>
      <div class="viewer-toolbar-side"><span class="meta-line">${escapeHtml(geometryCaption)}${options.interactiveArcs ? " · click an arc to plot its ATF/TTF" : ""}</span><button type="button" class="mini-link" data-download-svg>Download SVG</button></div>
    </div>
    <div class="viewer-frame viewer-interactive" data-viewer>
      <svg viewBox="0 0 ${width} ${height}" role="img" tabindex="0" aria-label="Routes of the displayed solution. Drag or use the arrow keys to move the view. Plus, minus and zero zoom in, out and back to the whole drawing. N and P step through the stops and arcs of the routes, and their details are given below the drawing. Escape clears the selection.">${routePaths}${arcHitTargets}${nodes}</svg>
      <div class="viewer-controls" role="group" aria-label="Zoom"><button type="button" data-view-zoom="in" aria-label="Zoom in" title="Zoom in">+</button><button type="button" data-view-zoom="out" aria-label="Zoom out" title="Zoom out">−</button><button type="button" data-view-zoom="reset" aria-label="Show the whole drawing" title="Show the whole drawing">Fit</button></div>
      <div class="viewer-tooltip" data-viewer-tooltip hidden></div>
    </div>
    <section class="mini-card viewer-details" data-viewer-details aria-live="polite"></section>`;
}

function renderDisplayOptionsCard(bksData, displayOptions) {
  const routes = Array.isArray(bksData?.routes) ? bksData.routes : [];
  if (routes.length === 0) {
    return "";
  }
  const hiddenCount = routes.reduce((count, _, index) => count + (displayOptions.hiddenRoutes.has(index) ? 1 : 0), 0);
  const routeToggles = routes
    .map(
      (route, index) =>
        `<label class="route-toggle"><input type="checkbox" data-route-toggle="${index}"${displayOptions.hiddenRoutes.has(index) ? "" : " checked"} /><span class="legend-swatch" style="background:${PALETTE[index % PALETTE.length]}"></span><span class="route-toggle-label">R${index + 1}</span><span class="route-toggle-meta">${route.length} stop${route.length === 1 ? "" : "s"}</span></label>`,
    )
    .join("");
  return renderCard(
    "Routes · click to toggle",
    `<div class="route-toggle-toolbar">
        <button type="button" class="bks-chip" data-routes-all>All</button>
        <button type="button" class="bks-chip" data-routes-none>None</button>
        <span class="meta-line">${routes.length - hiddenCount}/${routes.length} visible</span>
      </div>
      <div class="route-toggle-list">${routeToggles}</div>
      <label class="field"><span>Depot legs</span><select data-display-depot-legs>
        <option value="full"${displayOptions.depotLegMode === "full" ? " selected" : ""}>Full</option>
        <option value="faded"${displayOptions.depotLegMode === "faded" ? " selected" : ""}>Faded</option>
        <option value="hidden"${displayOptions.depotLegMode === "hidden" ? " selected" : ""}>Hidden</option>
      </select></label>
      <label class="field"><span>Legs opacity: <output data-legs-opacity-value>${Math.round(displayOptions.fadedOpacity * 100)}%</output></span><input type="range" min="0" max="1" step="0.05" value="${displayOptions.fadedOpacity}" data-display-legs-opacity${displayOptions.depotLegMode === "faded" ? "" : " disabled"} /></label>
      <label class="field"><span>Route opacity: <output data-route-opacity-value>${Math.round(displayOptions.routeOpacity * 100)}%</output></span><input type="range" min="0.1" max="1" step="0.05" value="${displayOptions.routeOpacity}" data-display-route-opacity /></label>
      <label class="display-toggle"><input type="checkbox" data-display-depot-star${displayOptions.depotStar ? " checked" : ""} /><span>Depot as star</span></label>`,
  );
}

function renderBksSelector(entries, selectedIndex) {
  if (!entries || entries.length === 0) {
    return `<div class="empty-state">No best-known solution is currently attached to this instance.</div>`;
  }
  return `<div class="selector-row">${entries
    .map(
      (entry, index) =>
        `<button type="button" class="bks-chip${index === selectedIndex ? ' active' : ''}" data-bks-index="${index}">${escapeHtml(entry.objective_function)}</button>`,
    )
    .join("")}</div>`;
}

function labelizeCapability(value) {
  return String(value ?? "n/a").replaceAll("_", " ");
}

function renderGeometryCard(summary) {
  const metrics = Array.isArray(summary.road_cache_metrics) && summary.road_cache_metrics.length > 0
    ? summary.road_cache_metrics.join(", ")
    : "none";
  return renderCard(
    "Geometry",
    `${renderStatGrid([
      ["Viewer mode", labelizeCapability(summary.viewer_render_mode)],
      ["Road cache", labelizeCapability(summary.road_cache_status)],
      ["Sidecar", summary.has_geometry_sidecar ? "yes" : "no"],
      ["Cached paths", summary.road_cache_entry_count ?? 0],
      ["BKS route edges", summary.road_cache_expected_entry_count ?? "n/a"],
      ["Metrics", metrics],
    ])}`,
  );
}

const ATF_SIDECAR_CACHE = new Map();

async function fetchInstanceAtfArcs(atfArtifactPath) {
  if (ATF_SIDECAR_CACHE.has(atfArtifactPath)) return ATF_SIDECAR_CACHE.get(atfArtifactPath);
  const promise = (async () => {
    const response = await fetch(artifactHref(atfArtifactPath));
    if (!response.ok) throw new Error(`Unable to fetch the ATF sidecar (${response.status})`);
    let payload;
    if (atfArtifactPath.endsWith(".gz")) {
      if (typeof DecompressionStream === "undefined") {
        throw new Error("This browser cannot decompress the gzipped ATF sidecar (DecompressionStream unavailable).");
      }
      payload = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
    } else {
      payload = await response.json();
    }
    const arcs = new Map();
    for (const [i, j, xs, ys] of payload.arcs || []) arcs.set(`${i},${j}`, { xs, ys });
    return { arcs, horizon: payload.horizon };
  })();
  ATF_SIDECAR_CACHE.set(atfArtifactPath, promise);
  promise.catch(() => ATF_SIDECAR_CACHE.delete(atfArtifactPath));
  return promise;
}

function chartFraction(value, low, high) {
  if (low === high) return 0.5;
  return (value - low) / (high - low);
}

function chartInterpolate(low, high, fraction) {
  if (fraction === 0 || low === high) return low;
  if (fraction === 1) return high;
  return low + fraction * (high - low);
}

function chartScale(xs, ys) {
  const width = 420, height = 260;
  const pad = { left: 62, right: 14, top: 14, bottom: 34 };
  const xMin = xs[0], xMax = xs[xs.length - 1];
  const yMin = minOf(ys), yMax = maxOf(ys);
  const plotWidth = width - pad.left - pad.right, plotHeight = height - pad.top - pad.bottom;
  return {
    width, height, pad, xMin, xMax, yMin, yMax,
    px: x => pad.left + chartFraction(x, xMin, xMax) * plotWidth,
    py: y => height - pad.bottom - chartFraction(y, yMin, yMax) * plotHeight,
    departure: sx => chartInterpolate(xMin, xMax, Math.max(0, Math.min(1, (sx - pad.left) / plotWidth))),
  };
}

function chartTickLabel(value) {
  const magnitude = Math.abs(value);
  if (magnitude >= 1e7 || (magnitude > 0 && magnitude < 0.001)) return value.toExponential(2);
  return String(Number(value.toPrecision(5)));
}

function renderArcFunctionChart(chartId, title, xs, ys, color, options = {}) {
  const { width, height, pad, xMin, xMax, yMin, yMax, px, py } = chartScale(xs, ys);
  const points = xs.map((x, k) => `${px(x).toFixed(1)},${py(ys[k]).toFixed(1)}`);
  const pieces = [];
  const endpoints = [];
  let first = 0;
  // Each right limit starts a new affine piece. Distinct exact departures
  // can round to the same x coordinate even on a continuous segment.
  for (const right of options.jumpIndices || []) {
    pieces.push(points.slice(first, right).join(" "));
    first = right;
    for (const index of [right - 1, right]) {
      const attained = index < right;
      endpoints.push(`<circle class="curve-jump-${attained ? "attained" : "limit"}" cx="${px(xs[index])}" cy="${py(ys[index])}" r="3" style="stroke:${color};fill:${attained ? color : "var(--s)"}" stroke-width="1.5" />`);
    }
  }
  pieces.push(points.slice(first).join(" "));
  const graph = pieces.map(coords => `<polyline fill="none" style="stroke:${color}" stroke-width="2" stroke-linejoin="round" points="${coords}" />`).join("") + endpoints.join("");
  let markerSvg = "";
  if (options.marker) {
    const m = options.marker;
    const mx = px(m.x);
    const my = py(m.y);
    markerSvg = `
        <line x1="${pad.left}" y1="${my.toFixed(1)}" x2="${mx.toFixed(1)}" y2="${my.toFixed(1)}" style="stroke:${m.color}" stroke-width="1" stroke-dasharray="4 3" />
        <line x1="${mx.toFixed(1)}" y1="${height - pad.bottom}" x2="${mx.toFixed(1)}" y2="${my.toFixed(1)}" style="stroke:${m.color}" stroke-width="1" stroke-dasharray="4 3" />
        <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4" style="fill:${m.color};stroke:var(--s)" stroke-width="1.5"><title>${escapeHtml(m.label)}</title></circle>
        <text x="${Math.min(mx + 7, width - pad.right - 4).toFixed(1)}" y="${Math.max(my - 7, pad.top + 10).toFixed(1)}" text-anchor="${mx > width - pad.right - 44 ? "end" : "start"}" font-size="10.5" style="fill:${m.color}">${escapeHtml(m.symbol)}</text>`;
  }
  const yTicks = [...new Set([yMin, chartInterpolate(yMin, yMax, 0.5), yMax])];
  const xTicks = [...new Set([xMin, chartInterpolate(xMin, xMax, 0.5), xMax])];
  const offsetX = new Set(xTicks.map(chartTickLabel)).size < xTicks.length;
  const offsetY = new Set(yTicks.map(chartTickLabel)).size < yTicks.length;
  const axisNotes = [
    offsetX ? `Horizontal ticks relative to ${formatScheduleTime(xMin)}` : "",
    offsetY ? `Vertical ticks relative to ${formatScheduleTime(yMin)}` : "",
  ].filter(Boolean).join(" · ");
  const grid = yTicks
    .map((t) => `<line x1="${pad.left}" y1="${py(t).toFixed(1)}" x2="${width - pad.right}" y2="${py(t).toFixed(1)}" style="stroke:var(--div)" stroke-width="1" />`)
    .join("");
  const yLabels = yTicks
    .map((t) => `<text x="${pad.left - 6}" y="${(py(t) + 3.5).toFixed(1)}" text-anchor="end" font-size="10.5" style="fill:var(--mut)">${chartTickLabel(offsetY ? t - yMin : t)}</text>`)
    .join("");
  const xLabels = xTicks
    .map((t, k) => {
      const anchor = xTicks.length === 1 ? "middle" : k === 0 ? "start" : k === xTicks.length - 1 ? "end" : "middle";
      return `<text x="${px(t).toFixed(1)}" y="${height - pad.bottom + 16}" text-anchor="${anchor}" font-size="10.5" style="fill:var(--mut)">${chartTickLabel(offsetX ? t - xMin : t)}</text>`;
    })
    .join("");
  return `
    <div class="arc-chart" data-arc-chart="${chartId}">
      <div class="meta-line" style="margin-bottom:0.2rem">${escapeHtml(title)}</div>
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}" style="width:100%;height:auto">
        ${grid}
        <line x1="${pad.left}" y1="${height - pad.bottom}" x2="${width - pad.right}" y2="${height - pad.bottom}" style="stroke:var(--div)" stroke-width="1" />
        <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${height - pad.bottom}" style="stroke:var(--div)" stroke-width="1" />
        ${yLabels}${xLabels}
        <text x="${(pad.left + width - pad.right) / 2}" y="${height - 4}" text-anchor="middle" font-size="10.5" style="fill:var(--mut)">departure time t</text>
        ${graph}${markerSvg}
        <line class="arc-crosshair" x1="0" y1="${pad.top}" x2="0" y2="${height - pad.bottom}" style="display:none;stroke:var(--mut)" stroke-width="1" />
        <circle class="arc-hover-dot" r="3.5" style="display:none;fill:${color};stroke:var(--s)" stroke-width="1.5" />
        <rect class="arc-hover-zone" x="${pad.left}" y="${pad.top}" width="${width - pad.left - pad.right}" height="${height - pad.top - pad.bottom}" fill="transparent" />
      </svg>
      ${axisNotes ? `<div class="meta-line">${escapeHtml(axisNotes)}</div>` : ""}
      <div class="meta-line arc-hover-readout" style="min-height:1.2em"></div>
    </div>`;
}

function evaluateNdcpwlf(xs, ys, x) {
  // Mirrors NDCPWLF.evaluate (bisect_left): an exact hit on a vertical step
  // returns the smallest value, matching the canonical checker convention.
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[xs.indexOf(xs[xs.length - 1])];
  let low = 0;
  let high = xs.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (xs[mid] < x) low = mid;
    else high = mid;
  }
  if (xs[high] === x) {
    while (high > 0 && xs[high - 1] === x) high -= 1;
    return ys[high];
  }
  return chartInterpolate(ys[low], ys[high], chartFraction(x, xs[low], xs[high]));
}

function attachArcChartHover(container, chartId, xs, ys, formatReadout) {
  const chart = container.querySelector(`[data-arc-chart="${chartId}"]`);
  if (!chart) return;
  const svg = chart.querySelector("svg");
  const zone = chart.querySelector(".arc-hover-zone");
  const crosshair = chart.querySelector(".arc-crosshair");
  const dot = chart.querySelector(".arc-hover-dot");
  const readout = chart.querySelector(".arc-hover-readout");
  const scale = chartScale(xs, ys);
  zone.addEventListener("mousemove", (event) => {
    const rect = svg.getBoundingClientRect();
    const sx = ((event.clientX - rect.left) / rect.width) * scale.width;
    const clamped = scale.departure(sx);
    const value = evaluateNdcpwlf(xs, ys, clamped);
    const px = scale.px(clamped);
    const py = scale.py(value);
    crosshair.setAttribute("x1", px);
    crosshair.setAttribute("x2", px);
    crosshair.style.display = "";
    dot.setAttribute("cx", px);
    dot.setAttribute("cy", py);
    dot.style.display = "";
    readout.textContent = formatReadout(clamped, value);
  });
  zone.addEventListener("mouseleave", () => {
    crosshair.style.display = "none";
    dot.style.display = "none";
    readout.textContent = "";
  });
}

function renderArcFunctionsCard(arcState) {
  if (!arcState) return "";
  if (arcState.status === "loading") {
    return `<section class="mini-card"><h3>Arc Functions</h3><div class="meta-line">Loading the ATF sidecar…</div></section>`;
  }
  if (arcState.status === "error") {
    return `<section class="mini-card"><h3>Arc Functions</h3><div class="empty-state">${escapeHtml(arcState.message)}</div></section>`;
  }
  const { from, to, xs, ys } = arcState;
  const ttf = ys.map((y, k) => y - xs[k]);
  const minTtf = Math.min(...ttf);
  const maxTtf = Math.max(...ttf);
  const steps = xs.filter((x, k) => k > 0 && x === xs[k - 1]).length;
  return `
    <section class="mini-card">
      <h3>Arc Functions · ${from} → ${to}</h3>
      <div class="meta-line">Canonical arrival-time function α(t) of arc ${from} → ${to} and its derived travel-time function τ(t) = α(t) − t. ${xs.length} breakpoints${steps > 0 ? ` (including ${steps} vertical step${steps === 1 ? "" : "s"})` : ""}; travel time ranges from ${formatScheduleTime(minTtf)} to ${formatScheduleTime(maxTtf)}.</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem;margin-top:0.6rem">
        ${renderArcFunctionChart("atf", "Arrival time α(t)", xs, ys, PALETTE[0])}
        ${renderArcFunctionChart("ttf", "Travel time τ(t) = α(t) − t", xs, ttf, PALETTE[1])}
      </div>
    </section>`;
}

function formatScheduleTime(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  return String(value);
}

// A JSON file published next to an instance page (route functions, timelines),
// addressed by its route-relative payload path.
function payloadSidecarHref(payloadPath) {
  const normalized = payloadPath.startsWith("/") ? payloadPath : `/${payloadPath}`;
  return relativeFromCurrent(`${resolvePayloadStaticRoot()}${normalized}`, { directory: false });
}

function routeChartDurations(profile, entry) {
  if (profile === "td-fold/2" || !profile) return entry.ys.map((y, k) => y - entry.xs[k]);
  return entry.durations;
}

function renderTdRouteFunctionCharts(routeFunctions, routeFunctionsStatus, routeIndex) {
  if (routeFunctionsStatus === "loading") {
    return `<div class="meta-line" style="margin-top:0.8rem">Loading the route ready-time function…</div>`;
  }
  if (routeFunctionsStatus === "error") {
    return `<div class="meta-line" style="margin-top:0.8rem">The route function payload could not be loaded.</div>`;
  }
  const entry = routeFunctions?.routes?.[routeIndex];
  if (!entry) return "";
  const profile = routeFunctions.curve_profile || "td-fold/2";
  const durations = routeChartDurations(profile, entry);
  if (!durations) {
    return '<p class="meta-line">The duration coordinates are unavailable for this route.</p>';
  }
  const jumpIndices = entry.jump_indices || [];
  const count = entry.xs.length - jumpIndices.length;
  const earlierDisplayTie = profile === "td-binary64-exact-v1" && durations.some((v, i) => v === entry.duration && entry.xs[i] < entry.departure_time);
  const roundingNote = earlierDisplayTie ? " An earlier departure has the same displayed duration. The marker uses the exact values." : "";
  const jumpNote = jumpIndices.length ? " Filled points give the arrival or duration at a jump. Open points give the limit for departures just after it." : "";
  return `
      <div class="route-function-charts">
        ${renderArcFunctionChart("route-arr", "Arrival time at depot δ(t)", entry.xs, entry.ys, PALETTE[0], {
          jumpIndices,
          marker: { x: entry.xs[0], y: entry.ys[0], color: "var(--cy)", symbol: "EAT", label: `Earliest arrival ${formatScheduleTime(entry.ys[0])}` },
        })}
        ${renderArcFunctionChart("route-dur", "Duration Δ(t) = δ(t) − t", entry.xs, durations, PALETTE[1], {
          jumpIndices,
          marker: { x: entry.departure_time, y: entry.duration, color: "var(--gr)", symbol: "Δ*", label: `Minimum duration ${formatScheduleTime(entry.duration)} at t* = ${formatScheduleTime(entry.departure_time)}` },
        })}
      </div>
      <p class="meta-line">Route profile <code>${escapeHtml(profile)}</code> · ${count} ${count === 1 ? "breakpoint" : "breakpoints"}. The earliest return to the depot (EAT) is ${formatScheduleTime(entry.ys[0])}. Δ* marks the minimum duration at the earliest departure attaining it.${roundingNote}${jumpNote}</p>`;
}

function renderTdScheduleSection(selectedEntry, instanceData, selectedRouteIndex, routeFunctions, routeFunctionsStatus) {
  const schedules = selectedEntry?.td_schedules;
  const witnesses = selectedEntry?.route_evaluations;
  const count = witnesses?.length ?? schedules?.length ?? 0;
  if (!count) return "";
  const routeIndex = Math.min(Math.max(selectedRouteIndex, 0), count - 1);
  const schedule = schedules?.[routeIndex];
  const witness = witnesses?.[routeIndex];
  const certified = Boolean(selectedEntry.evaluation?.manifest_sha256);
  const exact = witness ? `<details><summary>Exact departure and duration</summary>${renderStatGrid([
    ["Earliest attaining departure", { html: exactFractionHtml(witness.departure_time) }],
    ["Minimum duration", { html: exactFractionHtml(witness.duration) }],
  ])}</details>` : "";
  const options = Array.from({ length: count }, (_, index) => {
    const stops = schedules?.[index]?.stops;
    return `<option value="${index}"${index === routeIndex ? " selected" : ""}>Route ${index + 1}${stops ? ` · ${stops.length} customers` : ""}</option>`;
  }).join("");
  const selector = `<label>Route <select data-schedule-route>${options}</select></label>`;
  const charts = witness && !selectedEntry.route_functions_path
    ? '<p class="meta-line">Route curves are unavailable for this record.</p>'
    : renderTdRouteFunctionCharts(routeFunctions, routeFunctionsStatus, routeIndex);
  if (!schedule) return `<section class="mini-card"><h3>${certified ? "Certified" : "Evaluated"} route times</h3>${selector}${exact}${charts}<p class="meta-line">Per-stop replay is unavailable for this route.</p></section>`;
  const timeWindows = Array.isArray(instanceData?.time_windows) ? instanceData.time_windows : null;
  const serviceTimes = Array.isArray(instanceData?.service_times) ? instanceData.service_times : null;
  const twHeader = timeWindows ? "<th>Time window</th>" : "";
  const rows = [];
  rows.push(`<tr><td class="table-cell-mono">depot</td>${timeWindows ? "<td></td>" : ""}<td></td><td></td><td></td><td class="table-cell-num">${formatScheduleTime(schedule.departure_time)}</td></tr>`);
  for (const stop of schedule.stops) {
    const tw = timeWindows ? `<td class="table-cell-mono">[${formatScheduleTime(Number(timeWindows[stop.node]?.[0]))}, ${formatScheduleTime(Number(timeWindows[stop.node]?.[1]))}]</td>` : "";
    const service = serviceTimes ? formatScheduleTime(Number(serviceTimes[stop.node])) : "";
    rows.push(`<tr><td class="table-cell-mono">${stop.node}</td>${tw}<td class="table-cell-num">${formatScheduleTime(stop.arrival)}</td><td class="table-cell-num">${stop.wait > 0 ? formatScheduleTime(stop.wait) : ""}</td><td class="table-cell-num">${service}</td><td class="table-cell-num">${formatScheduleTime(stop.departure)}</td></tr>`);
  }
  rows.push(`<tr><td class="table-cell-mono">depot</td>${timeWindows ? "<td></td>" : ""}<td class="table-cell-num">${formatScheduleTime(schedule.return_arrival)}</td><td></td><td></td><td></td></tr>`);
  return `
    <section class="mini-card">
      <h3>Schedule</h3>
      <div class="meta-line">${witness ? (certified ? "Certified schedule" : "Exact schedule") : "Historical td-fold/2 replay"}: the route is dispatched at its earliest optimal depot departure t* = ${formatScheduleTime(schedule.departure_time)} and achieves the optimal duration Δ* = ${formatScheduleTime(schedule.duration)}.</div>
      <div class="inline-actions" style="margin:0.6rem 0">${selector}</div>
      ${exact}
      ${charts}
      <div class="table-wrap" style="margin-top:0.8rem"><table>
        <thead><tr><th>Stop</th>${twHeader}<th>Arrival</th><th>Wait</th><th>Service</th><th>Departure</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table></div>
    </section>`;
}

// ── Instance record: the interactive solution view ─────────────────────────
//
// The record page draws the best-known solution in an 860x520 SVG. This block
// makes that drawing something to work with: the view zooms and pans, a node or
// an arc says what it is on hover and keeps its details on click, an instance
// with time windows gets a Gantt chart of its routes, and both drawings can be
// saved as standalone SVG files.

const VIEWER_WIDTH = 860;
const VIEWER_HEIGHT = 520;
const VIEWER_MAX_ZOOM = 16;

// The part of the drawing on screen, as an SVG viewBox. It keeps the drawing's
// aspect ratio and never leaves the drawing.
function clampViewerView(view) {
  const w = Math.min(VIEWER_WIDTH, Math.max(VIEWER_WIDTH / VIEWER_MAX_ZOOM, view.w));
  const h = (w * VIEWER_HEIGHT) / VIEWER_WIDTH;
  return {
    x: Math.min(VIEWER_WIDTH - w, Math.max(0, view.x)),
    y: Math.min(VIEWER_HEIGHT - h, Math.max(0, view.y)),
    w,
    h,
  };
}

// Zoom by `factor` (above 1 zooms in) so that the drawing point (cx, cy) stays
// where it is on screen: the point under the cursor, or the centre for a button.
function zoomViewerView(view, factor, cx, cy) {
  const w = Math.min(VIEWER_WIDTH, Math.max(VIEWER_WIDTH / VIEWER_MAX_ZOOM, view.w / factor));
  const ratio = w / view.w;
  return clampViewerView({ x: cx - (cx - view.x) * ratio, y: cy - (cy - view.y) * ratio, w });
}

// A number as it is read in a tooltip or on an axis: integers whole, the rest
// rounded to a few decimals. The exact values stay in the BKS card and the files.
function formatViewerNumber(value, digits = 2) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "n/a";
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(digits)));
}

// Demand along a route: the vehicle leaves the depot carrying the whole demand
// of its route, and `afterStop[k]` is what is still on board once stop k is served.
function routeLoadProfile(route, demands) {
  const served = route.map((node) => Number(demands?.[Number(node)]) || 0);
  const total = served.reduce((sum, demand) => sum + demand, 0);
  let remaining = total;
  return { total, afterStop: served.map((demand) => (remaining -= demand)) };
}

// Per-stop times of every route, in one shape whatever published them:
// [{ departure, returnArrival, stops: [{ node, arrival, start, departure }] }].
function scheduleFromTdSchedules(tdSchedules) {
  if (!Array.isArray(tdSchedules) || tdSchedules.length === 0) return null;
  return tdSchedules.map((route) => (route && Array.isArray(route.stops)
    ? {
      departure: route.departure_time,
      returnArrival: route.return_arrival,
      stops: route.stops.map((stop) => ({
        node: Number(stop.node),
        arrival: stop.arrival,
        start: stop.service_start ?? stop.arrival + (stop.wait || 0),
        departure: stop.departure,
      })),
    }
    : null));
}

function scheduleFromTimeline(timeline) {
  if (!Array.isArray(timeline?.routes)) return null;
  return timeline.routes.map((route) => ({
    departure: route.departure,
    returnArrival: route.return_arrival,
    stops: route.stops.map(([node, arrival, start, departure]) => ({ node: Number(node), arrival, start, departure })),
  }));
}

// The checker's rule for a static instance with time windows, as
// MAMUT-routing-tools applies it when it publishes a timeline
// (build_static_timeline): every vehicle leaves at the depot's opening time,
// travels for the arc cost, starts service at the later of its arrival and the
// window's opening, and leaves after the service time. The publisher computes
// that schedule in exact rational arithmetic and ships it with each BKS. This
// binary64 version is only the fallback for a record whose timeline is missing
// or cannot be loaded, and the chart then says that its times are approximate.
function earliestStartSchedule(routes, arcCosts, timeWindows, serviceTimes, depot = 0) {
  if (!Array.isArray(arcCosts) || !Array.isArray(timeWindows)) return null;
  const opening = Number(timeWindows[depot]?.[0]) || 0;
  // A missing cost is not a cost of zero: without it there is no schedule to show.
  const costOf = (from, to) => {
    const value = arcCosts[from]?.[to];
    return value == null ? NaN : Number(value);
  };
  const schedule = [];
  for (const route of routes || []) {
    let time = opening;
    let previous = depot;
    const stops = [];
    for (const raw of route) {
      const node = Number(raw);
      const cost = costOf(previous, node);
      if (!Number.isFinite(cost)) return null;
      const arrival = time + cost;
      const windowOpening = Number(timeWindows[node]?.[0]);
      const start = Number.isFinite(windowOpening) ? Math.max(arrival, windowOpening) : arrival;
      const departure = start + (Number(serviceTimes?.[node]) || 0);
      stops.push({ node, arrival, start, departure });
      time = departure;
      previous = node;
    }
    const back = costOf(previous, depot);
    if (!Number.isFinite(back)) return null;
    schedule.push({ departure: opening, returnArrival: time + back, stops });
  }
  return schedule;
}

// The costs of the arcs a BKS traverses, keyed "from>to", read from its
// published arc-costs file, which holds one cost per leg of each route from depot to depot.
// Null when the file does not describe these routes.
function arcCostLookup(payload, routes, depot) {
  if (!Array.isArray(payload?.routes) || payload.routes.length !== (routes || []).length) return null;
  const lookup = new Map();
  for (let index = 0; index < routes.length; index += 1) {
    const stops = [depot, ...routes[index].map((node) => Number(node)), depot];
    const costs = payload.routes[index];
    if (!Array.isArray(costs) || costs.length !== stops.length - 1) return null;
    for (let leg = 0; leg < costs.length; leg += 1) {
      if (typeof costs[leg] !== "number") return null;
      lookup.set(`${stops[leg]}>${stops[leg + 1]}`, costs[leg]);
    }
  }
  return lookup;
}

// Arc costs of the displayed BKS, from wherever they are published. A matrix in
// the instance file is read directly. A collection instance keeps its matrix in
// a distances sidecar of up to a million numbers, or defines it by a rounding
// rule on the coordinates, so the publisher ships the costs of the traversed
// arcs with each BKS and that small file is fetched the first time an arc is
// pointed at. A time-dependent arc has no single cost.
// Returns { get(from, to), note, load }, where `load` is null once there is nothing left to fetch.
function createArcCostSource({ instance, entry, routes, timeDependent, fetchArcCosts, onChange }) {
  const source = { get: () => null, note: timeDependent ? "" : "Not published with this instance", load: null };
  if (timeDependent) return source;
  if (Array.isArray(instance?.arc_costs)) {
    source.get = (from, to) => Number(instance.arc_costs[from]?.[to]);
    return source;
  }
  if (!entry?.arc_costs_path) return source;
  source.note = "Loading the arc costs…";
  source.load = async () => {
    source.load = null;
    try {
      const lookup = arcCostLookup(await fetchArcCosts(entry.arc_costs_path), routes, Number(instance?.depot || 0));
      if (!lookup) throw new Error("the arc-costs file does not match the routes of this BKS");
      source.get = (from, to) => lookup.get(`${from}>${to}`) ?? null;
      source.note = "Not an arc of this solution";
    } catch (error) {
      console.warn("Unable to load the arc costs", error);
      source.note = "The arc costs could not be loaded";
    }
    onChange?.();
  };
  return source;
}

// Everything the view needs to describe a node or an arc of the solution.
// `arcCost(from, to)` returns a number, or null while the cost is not known;
// `arcCostNote` then says why (still loading, not published, time-dependent).
function buildViewerContext({ instance, routes, schedule = null, arcCost = null, arcCostNote = "", timeDependent = false }) {
  const depot = Number(instance.depot || 0);
  const cleanRoutes = (routes || []).map((route) => route.map((node) => Number(node)));
  const membership = new Map();
  cleanRoutes.forEach((route, routeIndex) => route.forEach((node, position) => membership.set(node, { route: routeIndex, position })));
  return {
    instance,
    depot,
    routes: cleanRoutes,
    membership,
    loads: cleanRoutes.map((route) => routeLoadProfile(route, instance.demands)),
    capacity: instance.vehicle_capacity ?? null,
    schedule,
    arcCost: arcCost || (() => null),
    arcCostNote,
    timeDependent,
  };
}

function viewerWindowText(instance, node) {
  const window = instance.time_windows?.[node];
  return Array.isArray(window) ? `[${formatViewerNumber(Number(window[0]))}, ${formatViewerNumber(Number(window[1]))}]` : "";
}

// What a node is: { title, rows: [[label, value]] }, shown as a tooltip on
// hover and kept under the drawing on click.
// Pointing rounds for reading. The pinned details (`exact`) give each time as
// the schedule publishes it, like the schedule table and the arc costs do.
function describeViewerNode(node, context, { exact = false } = {}) {
  const { instance } = context;
  const time = (value) => (exact && Number.isFinite(value) ? String(value) : formatViewerNumber(value));
  const rows = [];
  const windowText = viewerWindowText(instance, node);
  const point = instance.coordinates?.[node];
  const coordinates = Array.isArray(point) ? `${formatViewerNumber(Number(point[0]))}, ${formatViewerNumber(Number(point[1]))}` : "";
  if (node === context.depot) {
    rows.push(["Routes", String(context.routes.length)]);
    if (context.capacity != null) rows.push(["Vehicle capacity", formatViewerNumber(Number(context.capacity))]);
    if (windowText) rows.push(["Opening window", windowText]);
    if (coordinates) rows.push(["Coordinates", coordinates]);
    return { title: `Depot · node ${node}`, rows };
  }
  const place = context.membership.get(node);
  const demand = Number(instance.demands?.[node]) || 0;
  if (place) {
    const route = context.routes[place.route];
    const load = context.loads[place.route];
    rows.push(["Route", `Route ${place.route + 1} · stop ${place.position + 1} of ${route.length}`]);
    rows.push(["Demand", formatViewerNumber(demand)]);
    rows.push(["Load after this stop", `${formatViewerNumber(load.afterStop[place.position])} of ${formatViewerNumber(load.total)} still on board`]);
    if (context.capacity != null) rows.push(["Route load", `${formatViewerNumber(load.total)} of capacity ${formatViewerNumber(Number(context.capacity))}`]);
  } else {
    rows.push(["Route", "Not visited by this solution"]);
    rows.push(["Demand", formatViewerNumber(demand)]);
  }
  if (windowText) rows.push(["Time window", windowText]);
  if (Array.isArray(instance.service_times)) rows.push(["Service time", formatViewerNumber(Number(instance.service_times[node]) || 0)]);
  const stop = place ? context.schedule?.[place.route]?.stops?.[place.position] : null;
  if (stop && stop.node === node) {
    rows.push(["Arrival", time(stop.arrival)]);
    if (stop.start > stop.arrival) {
      rows.push(["Waiting", formatViewerNumber(stop.start - stop.arrival)]);
      // The waiting time is a difference taken here. The published value is the start of service.
      if (exact) rows.push(["Service start", time(stop.start)]);
    }
    rows.push(["Departure", time(stop.departure)]);
  }
  if (coordinates) rows.push(["Coordinates", coordinates]);
  return { title: `Customer ${node}`, rows };
}

// What an arc of a route is. `leg` counts from the depot: leg 0 leaves it, leg
// `route.length` returns to it.
function describeViewerArc(routeIndex, leg, context, { exact = false } = {}) {
  const route = context.routes[routeIndex];
  if (!route || leg < 0 || leg > route.length) return null;
  const from = leg === 0 ? context.depot : route[leg - 1];
  const to = leg === route.length ? context.depot : route[leg];
  const name = (node) => (node === context.depot ? "depot" : String(node));
  const load = context.loads[routeIndex];
  const rows = [["Route", `Route ${routeIndex + 1} · leg ${leg + 1} of ${route.length + 1}`]];
  const stops = context.schedule?.[routeIndex];
  const leaves = stops ? (leg === 0 ? stops.departure : stops.stops[leg - 1]?.departure) : null;
  const reaches = stops ? (leg === route.length ? stops.returnArrival : stops.stops[leg]?.arrival) : null;
  if (context.timeDependent) {
    // A time-dependent arc has no single cost. What the solution pays is the travel time at its own departure.
    // The schedule stores the two times and not their difference, so the pinned details give the difference to 6 decimals.
    if (Number.isFinite(leaves) && Number.isFinite(reaches)) rows.push(["Travel time", `${formatViewerNumber(reaches - leaves, exact ? 6 : 2)} at this departure`]);
    else rows.push(["Travel time", "Depends on the departure time"]);
  } else {
    const cost = context.arcCost(from, to);
    // Hovering rounds. The pinned details give the value as the instance stores it.
    // The note can change after the context is built (loading, then failed), so it may be a function.
    const note = typeof context.arcCostNote === "function" ? context.arcCostNote() : context.arcCostNote;
    rows.push(["Arc cost", Number.isFinite(cost) ? (exact ? String(cost) : formatViewerNumber(cost, 3)) : note || "Not available"]);
  }
  rows.push(["Load on board", `${formatViewerNumber(leg === 0 ? load.total : load.afterStop[leg - 1])} of ${formatViewerNumber(load.total)}`]);
  const time = (value) => (exact ? String(value) : formatViewerNumber(value));
  if (Number.isFinite(leaves)) rows.push([`Leaves ${name(from)}`, time(leaves)]);
  if (Number.isFinite(reaches)) rows.push([`Reaches ${name(to)}`, time(reaches)]);
  return { title: `Arc ${name(from)} → ${name(to)}`, from, to, rows };
}

function renderViewerFeature(feature) {
  if (!feature) return "";
  return `<div class="viewer-feature-title">${escapeHtml(feature.title)}</div><dl class="viewer-feature-rows">${feature.rows
    .map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`)
    .join("")}</dl>`;
}

// Round tick values across [low, high]: steps of 1, 2 or 5 times a power of ten.
function niceTicks(low, high, target = 6) {
  const span = high - low;
  if (!(span > 0)) return [low];
  const power = 10 ** Math.floor(Math.log10(span / target));
  // The round step whose tick count comes closest to the one asked for.
  const step = [1, 2, 5, 10]
    .map((factor) => factor * power)
    .reduce((best, candidate) => (Math.abs(span / candidate - target) < Math.abs(span / best - target) ? candidate : best));
  const ticks = [];
  for (let tick = Math.ceil(low / step) * step; tick <= high + step * 1e-9; tick += step) ticks.push(Number(tick.toPrecision(12)));
  return ticks;
}

const GANTT_SOURCE_NOTES = {
  td: "Times of the published schedule. Each route leaves at its earliest optimal departure.",
  checker: "Times of the checker's schedule published with this BKS. Each route leaves when the depot opens. The schedule is computed in exact rational arithmetic and each time is shown as its nearest binary64 value.",
  computed: "No schedule could be loaded for this BKS. This approximate one is recomputed in your browser in binary64 from the instance's arc costs, time windows and service times, so its last digits can differ from the checker's exact schedule. Each route leaves when the depot opens.",
};

// The routes of a solution with time windows as a Gantt chart: one row per
// route in its own colour, a thin line for the time away from the depot, a
// light bar while the vehicle waits for a window to open, a solid bar while it
// serves. The window of a stop is drawn when the stop is pointed at; drawing
// every window at once buries the bars under overlapping bands.
function renderRouteGantt(schedule, hiddenRoutes = new Set()) {
  const rows = (schedule || []).map((route, index) => ({ route, index })).filter(({ route, index }) => route && !hiddenRoutes.has(index));
  if (rows.length === 0) return "";
  const start = minOf(rows.map(({ route }) => route.departure));
  const end = maxOf(rows.map(({ route }) => route.returnArrival));
  const span = end - start > 0 ? end - start : 1;
  const dense = rows.length > 40;
  const rowHeight = dense ? 10 : 18;
  const rowGap = dense ? 3 : 6;
  const left = 44;
  const right = 14;
  const top = 8;
  const plotWidth = VIEWER_WIDTH - left - right;
  const bodyHeight = rows.length * (rowHeight + rowGap);
  const height = top + bodyHeight + 26;
  const x = (time) => left + ((time - start) / span) * plotWidth;
  const number = (value) => Number(value.toFixed(2));
  const ticks = niceTicks(start, end)
    .map((tick) => `<line class="gantt-grid" x1="${number(x(tick))}" x2="${number(x(tick))}" y1="${top}" y2="${top + bodyHeight}" /><text class="gantt-tick" x="${number(x(tick))}" y="${top + bodyHeight + 16}" text-anchor="middle">${escapeHtml(formatViewerNumber(tick, 0))}</text>`)
    .join("");
  const body = rows
    .map(({ route, index }, row) => {
      const y = top + row * (rowHeight + rowGap);
      const middle = y + rowHeight / 2;
      const color = PALETTE[index % PALETTE.length];
      const stops = route.stops
        .map((stop, position) => {
          const wait = stop.start > stop.arrival
            ? `<rect class="gantt-wait" x="${number(x(stop.arrival))}" y="${number(y + rowHeight * 0.25)}" width="${number(Math.max(x(stop.start) - x(stop.arrival), 0.5))}" height="${number(rowHeight * 0.5)}" style="fill:${color}" />`
            : "";
          const serviceWidth = Math.max(x(stop.departure) - x(stop.start), 1.5);
          // A wider transparent target: a service of a few seconds is a hairline on a day-long axis.
          const hitStart = Math.min(x(stop.arrival), x(stop.start) - 3);
          const hitWidth = Math.max(x(stop.departure) - hitStart, 7);
          return `<g class="gantt-stop" data-node="${stop.node}" data-gantt-route="${index}" data-gantt-stop="${position}">${wait}<rect class="gantt-service" x="${number(x(stop.start))}" y="${y}" width="${number(serviceWidth)}" height="${rowHeight}" rx="1.5" style="fill:${color}" /><rect class="gantt-hit" x="${number(hitStart)}" y="${y}" width="${number(hitWidth)}" height="${rowHeight}" fill="transparent" /></g>`;
        })
        .join("");
      return `<g class="gantt-row"><text class="gantt-label" x="${left - 8}" y="${number(middle)}" text-anchor="end" dominant-baseline="central">R${index + 1}</text><line class="gantt-travel" x1="${number(x(route.departure))}" x2="${number(x(route.returnArrival))}" y1="${number(middle)}" y2="${number(middle)}" style="stroke:${color}" />${stops}</g>`;
    })
    .join("");
  return `<svg class="route-gantt" viewBox="0 0 ${VIEWER_WIDTH} ${height}" role="img" aria-label="Gantt chart of the routes: service and waiting over time" data-gantt-start="${start}" data-gantt-span="${span}" data-gantt-left="${left}" data-gantt-plot="${plotWidth}" data-gantt-top="${top}" data-gantt-body="${bodyHeight}">${ticks}<rect class="gantt-window" data-gantt-window x="0" y="${top}" width="0" height="${bodyHeight}" visibility="hidden" />${body}</svg>`;
}

function renderRouteGanttCard(scheduleInfo, hiddenRoutes) {
  if (!scheduleInfo?.routes) return "";
  const chart = renderRouteGantt(scheduleInfo.routes, hiddenRoutes);
  if (!chart) return "";
  return `<section class="mini-card gantt-card" data-gantt-card>
      <div class="gantt-head"><h3>Route schedule</h3><button type="button" class="mini-link" data-download-gantt>Download SVG</button></div>
      <div class="gantt-legend" aria-hidden="true"><span><i class="gantt-key gantt-key-service"></i>service</span><span><i class="gantt-key gantt-key-wait"></i>waiting</span><span><i class="gantt-key gantt-key-travel"></i>away from the depot</span><span><i class="gantt-key gantt-key-window"></i>time window of the stop pointed at</span></div>
      <div class="viewer-frame gantt-frame" data-gantt-frame><div class="gantt-scroll" tabindex="0" role="group" aria-label="Route schedule chart. Scroll sideways to see the whole time axis.">${chart}</div><div class="viewer-tooltip" data-viewer-tooltip hidden></div></div>
      <p class="meta-line">${escapeHtml(GANTT_SOURCE_NOTES[scheduleInfo.source] || "")}${scheduleInfo.unit ? ` Times in ${escapeHtml(scheduleInfo.unit)}.` : ""}</p>
    </section>`;
}

// The schedule of the displayed BKS, from the most authoritative source there is.
async function resolveViewerSchedule(entry, instance, bksData, timeDependent, fetchTimeline = (path) => fetchJsonMemo(payloadSidecarHref(path))) {
  const fromTd = scheduleFromTdSchedules(entry?.td_schedules);
  if (fromTd) return { routes: fromTd, source: "td", unit: "" };
  if (timeDependent || !Array.isArray(instance?.time_windows)) return null;
  if (entry?.timeline_path && entry.timeline_clock === "checker") {
    try {
      const timeline = await fetchTimeline(entry.timeline_path);
      const routes = scheduleFromTimeline(timeline);
      if (routes) return { routes, source: "checker", unit: timeline.time_unit === "s" ? "seconds" : "" };
    } catch (error) {
      console.warn("Unable to load the route timeline", error);
    }
  }
  const computed = earliestStartSchedule(bksData?.routes, instance.arc_costs, instance.time_windows, instance.service_times, Number(instance.depot || 0));
  return computed ? { routes: computed, source: "computed", unit: "" } : null;
}

// A drawing as a file that stands on its own: the colours are CSS variables of
// this site, the constant-width strokes and constant-size nodes are styled from
// its stylesheet, and none of that follows the SVG out of the page. Every
// element gets its computed paint written on it, in the units of the drawing.
function serializeSvgForDownload(svg, title) {
  const box = svg.viewBox.baseVal;
  const screen = svg.getBoundingClientRect();
  const unitsPerPixel = screen.width > 0 ? box.width / screen.width : 1;
  const nodeScale = Number(svg.style.getPropertyValue("--node-scale")) || 1;
  const clone = svg.cloneNode(true);
  const originals = svg.querySelectorAll("*");
  const copies = clone.querySelectorAll("*");
  const drop = [];
  originals.forEach((element, index) => {
    const copy = copies[index];
    if (element.matches(".arc-hit, .node-hit, .gantt-hit, [data-gantt-window]")) {
      drop.push(copy);
      return;
    }
    if (!(element instanceof SVGGraphicsElement) || element.tagName === "g") {
      copy.removeAttribute("style");
      return;
    }
    const style = getComputedStyle(element);
    copy.removeAttribute("style");
    copy.setAttribute("fill", style.fill);
    if (style.stroke !== "none") {
      const width = parseFloat(style.strokeWidth) || 0;
      copy.setAttribute("stroke", style.stroke);
      copy.setAttribute("stroke-width", String(Number((style.vectorEffect === "non-scaling-stroke" ? width * unitsPerPixel : width).toFixed(3))));
    }
    if (style.opacity !== "1") copy.setAttribute("opacity", style.opacity);
    if (style.fillOpacity !== "1") copy.setAttribute("fill-opacity", style.fillOpacity);
    if (style.strokeOpacity !== "1") copy.setAttribute("stroke-opacity", style.strokeOpacity);
    copy.removeAttribute("vector-effect");
    if (element.tagName === "text") {
      copy.setAttribute("font-family", style.fontFamily);
      copy.setAttribute("font-size", style.fontSize);
    }
    const node = element.parentElement?.closest?.(".viewer-node");
    if (node && nodeScale !== 1) {
      const cx = node.dataset.cx;
      const cy = node.dataset.cy;
      copy.setAttribute("transform", `translate(${cx} ${cy}) scale(${Number(nodeScale.toFixed(4))}) translate(${-cx} ${-cy})`);
    }
  });
  drop.forEach((element) => element.remove());
  const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  background.setAttribute("x", String(box.x));
  background.setAttribute("y", String(box.y));
  background.setAttribute("width", String(box.width));
  background.setAttribute("height", String(box.height));
  background.setAttribute("fill", getComputedStyle(svg).backgroundColor);
  clone.insertBefore(background, clone.firstChild);
  if (title) {
    const titleElement = document.createElementNS("http://www.w3.org/2000/svg", "title");
    titleElement.textContent = title;
    clone.insertBefore(titleElement, clone.firstChild);
  }
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(Math.round(screen.width)));
  clone.setAttribute("height", String(Math.round(screen.height)));
  clone.removeAttribute("class");
  clone.removeAttribute("style");
  clone.removeAttribute("tabindex");
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}\n`;
}

// How much a node marker is scaled in drawing units to keep its size on screen.
// It shrinks as the view narrows (zoom), and grows when the drawing itself is
// shown smaller than it was drawn for, as on a phone, where a 4 px dot would
// otherwise be under 2 px. The growth is capped so that markers of a dense
// instance do not merge on a very narrow screen.
function viewerNodeScale(viewWidth, pixelWidth) {
  const shrink = pixelWidth > 0 ? Math.min(Math.max(VIEWER_WIDTH / pixelWidth, 1), 3) : 1;
  return (viewWidth / VIEWER_WIDTH) * shrink;
}

// The arcs and stops of the visible routes in travel order, which is what the keyboard steps through.
function viewerStepSequence(routes, hiddenRoutes = new Set()) {
  const sequence = [];
  (routes || []).forEach((route, index) => {
    if (hiddenRoutes.has(index)) return;
    route.forEach((node, position) => {
      sequence.push({ kind: "arc", route: index, leg: position });
      sequence.push({ kind: "node", node: Number(node) });
    });
    sequence.push({ kind: "arc", route: index, leg: route.length });
  });
  return sequence;
}

// The feature after (direction 1) or before (-1) the selected one, wrapping
// around. With nothing selected, or a selection that is not on a visible route,
// stepping starts from the first or the last feature.
function stepViewerSelection(sequence, selection, direction) {
  if (!Array.isArray(sequence) || sequence.length === 0) return null;
  const same = (feature) => selection && feature.kind === selection.kind
    && (feature.kind === "node" ? feature.node === selection.node : feature.route === selection.route && feature.leg === selection.leg);
  const at = sequence.findIndex(same);
  if (at < 0) return direction > 0 ? sequence[0] : sequence[sequence.length - 1];
  return sequence[(at + direction + sequence.length) % sequence.length];
}

// Wires one rendering of the record's drawings. `viewer` outlives the
// rendering (the page redraws itself on every option change): it holds the
// view, the selection and the context that describes nodes and arcs.
function setupInstanceViewer(root, viewer, hooks = {}) {
  const frame = root.querySelector("[data-viewer]");
  const svg = frame?.querySelector("svg");
  if (!frame || !svg) return;
  const details = root.querySelector("[data-viewer-details]");
  const ganttFrame = root.querySelector("[data-gantt-frame]");
  const gantt = ganttFrame?.querySelector("svg");

  const applyView = () => {
    const view = viewer.view;
    svg.setAttribute("viewBox", `${Number(view.x.toFixed(3))} ${Number(view.y.toFixed(3))} ${Number(view.w.toFixed(3))} ${Number(view.h.toFixed(3))}`);
    // Node markers keep their size on screen, whatever the zoom and the width of the page.
    svg.style.setProperty("--node-scale", String(viewerNodeScale(view.w, svg.getBoundingClientRect().width)));
    frame.classList.toggle("zoomed", view.w < VIEWER_WIDTH - 0.5);
    const reset = frame.querySelector('[data-view-zoom="reset"]');
    if (reset) reset.disabled = view.w >= VIEWER_WIDTH - 0.5;
  };
  const drawingPoint = (event) => {
    const box = svg.getBoundingClientRect();
    return {
      x: viewer.view.x + ((event.clientX - box.left) / box.width) * viewer.view.w,
      y: viewer.view.y + ((event.clientY - box.top) / box.height) * viewer.view.h,
    };
  };
  const zoomAtCentre = (factor) => {
    viewer.view = zoomViewerView(viewer.view, factor, viewer.view.x + viewer.view.w / 2, viewer.view.y + viewer.view.h / 2);
    applyView();
  };
  const resetView = () => {
    viewer.view = clampViewerView({ x: 0, y: 0, w: VIEWER_WIDTH });
    applyView();
  };

  frame.querySelectorAll("[data-view-zoom]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.viewZoom === "in") zoomAtCentre(1.5);
      else if (button.dataset.viewZoom === "out") zoomAtCentre(1 / 1.5);
      else resetView();
    });
  });
  // A plain wheel scrolls the page, as it does everywhere else on it; with Ctrl
  // (which is also what a trackpad pinch sends) it zooms on the cursor.
  svg.addEventListener("wheel", (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const point = drawingPoint(event);
    viewer.view = zoomViewerView(viewer.view, Math.exp(-event.deltaY * 0.0022), point.x, point.y);
    applyView();
  }, { passive: false });
  svg.addEventListener("dblclick", (event) => {
    const point = drawingPoint(event);
    viewer.view = zoomViewerView(viewer.view, event.shiftKey ? 1 / 2 : 2, point.x, point.y);
    applyView();
  });
  svg.addEventListener("keydown", (event) => {
    const step = viewer.view.w * 0.15;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (event.key === "+" || event.key === "=") zoomAtCentre(1.5);
    else if (event.key === "-" || event.key === "_") zoomAtCentre(1 / 1.5);
    else if (event.key === "0") resetView();
    else if (["n", "N", ".", "p", "P", ","].includes(event.key)) stepSelection(["n", "N", "."].includes(event.key) ? 1 : -1);
    else if (event.key === "Escape" && viewer.selection) {
      viewer.selection = null;
      applySelection();
    } else if (moves[event.key]) {
      viewer.view = clampViewerView({ ...viewer.view, x: viewer.view.x + moves[event.key][0], y: viewer.view.y + moves[event.key][1] });
      applyView();
    } else return;
    event.preventDefault();
  });

  // Dragging pans. A press that does not travel is a click, and selects.
  let drag = null;
  svg.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, clientX: event.clientX, clientY: event.clientY, view: viewer.view, moved: false };
  });
  svg.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    // A press that has not travelled far enough to capture the pointer can be
    // released outside the drawing, and that release is never reported here.
    // Without the button the press is over; it must not become a pan on hover.
    if (!(event.buttons & 1)) {
      drag = null;
      frame.classList.remove("panning");
      return;
    }
    const dx = event.clientX - drag.clientX;
    const dy = event.clientY - drag.clientY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      svg.setPointerCapture?.(event.pointerId);
      frame.classList.add("panning");
      hideTooltip(frame);
    }
    const box = svg.getBoundingClientRect();
    viewer.view = clampViewerView({ ...drag.view, x: drag.view.x - (dx / box.width) * drag.view.w, y: drag.view.y - (dy / box.height) * drag.view.h });
    applyView();
  });
  const endDrag = (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    viewer.pannedAt = drag.moved ? performance.now() : 0;
    drag = null;
    frame.classList.remove("panning");
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);

  // What an element of either drawing stands for.
  const featureOf = (target) => {
    const arc = target.closest?.(".arc-hit");
    if (arc) return { kind: "arc", route: Number(arc.dataset.arcRoute), leg: Number(arc.dataset.arcLeg) };
    const node = target.closest?.("[data-node]");
    if (node) return { kind: "node", node: Number(node.dataset.node) };
    return null;
  };
  const describe = (feature, exact = false) => {
    if (!feature || !viewer.context) return null;
    return feature.kind === "arc"
      ? describeViewerArc(feature.route, feature.leg, viewer.context, { exact })
      : describeViewerNode(feature.node, viewer.context, { exact });
  };

  function hideTooltip(host) {
    const tooltip = host.querySelector("[data-viewer-tooltip]");
    if (tooltip) tooltip.hidden = true;
  }
  const showTooltip = (host, event, feature) => {
    const tooltip = host.querySelector("[data-viewer-tooltip]");
    const described = describe(feature);
    if (!tooltip || !described) return;
    tooltip.innerHTML = renderViewerFeature(described);
    tooltip.hidden = false;
    // Beside the cursor: to its left near the right edge of the drawing, above it
    // when there is no room left in the window below. It may hang out of a short
    // drawing (a Gantt of two routes) rather than sit on what is pointed at.
    const box = host.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const fitsBelow = event.clientY + 14 + height <= window.innerHeight - 4;
    const fitsAbove = event.clientY - height - 12 >= 4;
    tooltip.style.left = `${Math.max(4, x + 14 + width > box.width ? x - width - 12 : x + 14)}px`;
    tooltip.style.top = `${fitsBelow || !fitsAbove ? y + 14 : y - height - 12}px`;
  };

  // The time window of the Gantt stop pointed at, as a band behind its row.
  const showGanttWindow = (stopElement) => {
    const band = gantt?.querySelector("[data-gantt-window]");
    if (!band) return;
    const window = stopElement ? viewer.context?.instance.time_windows?.[Number(stopElement.dataset.node)] : null;
    if (!Array.isArray(window)) {
      band.setAttribute("visibility", "hidden");
      return;
    }
    const start = Number(gantt.dataset.ganttStart);
    const span = Number(gantt.dataset.ganttSpan);
    const left = Number(gantt.dataset.ganttLeft);
    const plot = Number(gantt.dataset.ganttPlot);
    const from = Math.max(left, left + ((Number(window[0]) - start) / span) * plot);
    const to = Math.min(left + plot, left + ((Number(window[1]) - start) / span) * plot);
    const row = stopElement.querySelector(".gantt-service");
    band.setAttribute("x", String(from));
    band.setAttribute("width", String(Math.max(to - from, 1)));
    band.setAttribute("y", row.getAttribute("y"));
    band.setAttribute("height", row.getAttribute("height"));
    band.setAttribute("visibility", "visible");
  };

  const applySelection = () => {
    const selection = viewer.selection;
    root.querySelectorAll(".viewer-selected").forEach((element) => element.classList.remove("viewer-selected"));
    if (selection?.kind === "node") {
      root.querySelectorAll(`[data-node="${selection.node}"]`).forEach((element) => element.classList.add("viewer-selected"));
    } else if (selection?.kind === "arc") {
      svg.querySelector(`.arc-hit[data-arc-route="${selection.route}"][data-arc-leg="${selection.leg}"]`)?.classList.add("viewer-selected");
    }
    if (!details) return;
    const described = describe(selection, true);
    details.innerHTML = described
      ? `<div class="viewer-details-head"><h3>Selected</h3><button type="button" class="mini-link" data-viewer-clear>Clear</button></div>${renderViewerFeature(described)}`
      : '<p class="meta-line">Point at a customer or an arc for its details, and click or tap to keep them here. With the keyboard, focus the drawing and press N or P to step through the stops and arcs. Drag the drawing to move it, and use the buttons, a double-click or Ctrl + wheel to zoom.</p>';
    details.querySelector("[data-viewer-clear]")?.addEventListener("click", () => {
      viewer.selection = null;
      applySelection();
    });
  };
  viewer.refresh = applySelection;

  // The keyboard's way to what the pointer gets by hovering and clicking is to step
  // along the visible routes, one arc or stop at a time. The details section is
  // a live region, so each step is also read out.
  function stepSelection(direction) {
    const sequence = viewerStepSequence(viewer.context?.routes, hooks.hiddenRoutes?.() || new Set())
      // A depot leg hidden by the display options is not there to select.
      .filter((feature) => feature.kind !== "arc" || svg.querySelector(`.arc-hit[data-arc-route="${feature.route}"][data-arc-leg="${feature.leg}"]`));
    const next = stepViewerSelection(sequence, viewer.selection, direction);
    if (!next) return;
    viewer.selection = next;
    if (next.kind === "arc") {
      hooks.onArcNeeded?.();
    } else {
      // Bring a stop that is outside a zoomed view back into it.
      const marker = svg.querySelector(`[data-node="${next.node}"]`);
      const cx = Number(marker?.dataset.cx);
      const cy = Number(marker?.dataset.cy);
      const view = viewer.view;
      if (Number.isFinite(cx) && Number.isFinite(cy) && (cx < view.x || cx > view.x + view.w || cy < view.y || cy > view.y + view.h)) {
        viewer.view = clampViewerView({ ...view, x: cx - view.w / 2, y: cy - view.h / 2 });
        applyView();
      }
    }
    applySelection();
  }
  // The drawing changes width with the page (a rotated phone, a resized window).
  if (typeof ResizeObserver === "function") {
    viewer.resizeObserver?.disconnect();
    viewer.resizeObserver = new ResizeObserver(() => applyView());
    viewer.resizeObserver.observe(svg);
  }

  const wire = (host, drawing) => {
    if (!host || !drawing) return;
    drawing.addEventListener("pointermove", (event) => {
      if (drag?.moved) return;
      const feature = featureOf(event.target);
      if (!feature) {
        hideTooltip(host);
        if (drawing === gantt) showGanttWindow(null);
        return;
      }
      if (drawing === gantt) showGanttWindow(event.target.closest(".gantt-stop"));
      if (feature.kind === "arc") hooks.onArcNeeded?.();
      showTooltip(host, event, feature);
    });
    drawing.addEventListener("pointerleave", () => {
      hideTooltip(host);
      if (drawing === gantt) showGanttWindow(null);
    });
    drawing.addEventListener("click", (event) => {
      // The click that ends a pan is not a selection. Only that click: a pan that
      // ended without one (a cancelled gesture) must not cost the next real click.
      const pannedAt = viewer.pannedAt;
      viewer.pannedAt = 0;
      if (pannedAt && performance.now() - pannedAt < 400) return;
      const feature = featureOf(event.target);
      // A click on the background keeps the selection: it is how a drag that did not move ends, too.
      if (!feature) return;
      viewer.selection = feature;
      applySelection();
      if (feature.kind === "arc") {
        hooks.onArcNeeded?.();
        const arc = describeViewerArc(feature.route, feature.leg, viewer.context);
        if (arc) hooks.onArcSelected?.(arc.from, arc.to);
      }
    });
  };
  wire(frame, svg);
  wire(ganttFrame, gantt);

  root.querySelector("[data-download-svg]")?.addEventListener("click", () => hooks.onDownload?.(svg, "view"));
  root.querySelector("[data-download-gantt]")?.addEventListener("click", () => gantt && hooks.onDownload?.(gantt, "schedule"));

  applyView();
  applySelection();
}

// The name of the record, as a heading. It used to appear only as the last,
// 12px crumb of the breadcrumb trail.
function renderRecordHeader(payload) {
  const summary = payload.summary || {};
  const solomonClass = summary.historical_topology_type
    ? `class ${summary.historical_topology_type}${summary.historical_tw_type || ""}`
    : "";
  const facts = [
    summary.problem_type,
    summary.benchmark_name,
    summary.metric_variant,
    summary.place_slug ? placeLabel(summary.place_slug) : "",
    solomonClass,
    summary.num_customers != null ? `${summary.num_customers} customers` : "",
  ].filter(Boolean);
  return `<header class="record-head"><h1 class="record-title">${escapeHtml(summary.display_name || payload.title)}</h1><p class="record-sub">${facts.map((fact) => escapeHtml(fact)).join(" · ")}</p></header>`;
}

async function renderInstancePage(payload) {
  setPage(payload.title, "Inspect canonical artifacts, objective-specific BKS entries, and the shared route preview.", payload.breadcrumbs, "explorer");
  setStatus(`Loading ${payload.title}…`);
  const rawInstance = await fetchJsonMemo(artifactHref(payload.artifact_links.vrp_json_path));
  const instanceData = projectEnuInstanceCoordinates(rawInstance);
  let geometryMeta = null;
  const hasRouteGeometryEntries = (payload.bks_entries || []).some((entry) => entry?.route_geometry_path);
  const wantsSidecarGeometry =
    (payload.summary.viewer_render_mode === "cached_road" && payload.summary.road_cache_status === "complete") || hasRouteGeometryEntries;
  if (wantsSidecarGeometry && geometryMetaSourcePath(payload.artifact_links)) {
    try {
      geometryMeta = await fetchGeometryMetaMemo(payload.artifact_links);
    } catch (error) {
      console.warn("Unable to load geometry sidecar", error);
    }
  }
  let selectedIndex = 0;
  let selectionRequest = 0;
  let selectedEntry = payload.bks_entries[selectedIndex] || null;
  let selectedBksData = selectedEntry ? await fetchJsonMemo(artifactHref(selectedEntry.artifact_path)) : null;
  let selectedRouteGeometryMeta = await routeGeometryMetaForEntry(selectedEntry);
  let selectedScheduleRoute = 0;
  let arcState = null;
  let routeFunctionsData = null;
  let routeFunctionsStatus = "idle";
  const supportsArcFunctions = Boolean(payload.artifact_links.atf_json_path);
  const timeDependent = TIME_DEPENDENT_PROBLEM_TYPES.has(payload.summary.problem_type);
  // The interactive drawing: its view and selection outlive each redraw of the page.
  const viewer = { view: clampViewerView({ x: 0, y: 0, w: VIEWER_WIDTH }), selection: null, context: null, refresh: null };
  const arcCostsFor = (entry, bksData) => createArcCostSource({
    instance: rawInstance,
    entry,
    routes: bksData?.routes || [],
    timeDependent,
    fetchArcCosts: (path) => fetchJsonMemo(payloadSidecarHref(path)),
    onChange: () => viewer.refresh?.(),
  });
  let arcCosts = arcCostsFor(selectedEntry, selectedBksData);
  let scheduleInfo = await resolveViewerSchedule(selectedEntry, rawInstance, selectedBksData, timeDependent);
  const displayOptions = {
    hiddenRoutes: new Set(),
    depotLegMode: usesRoadMetric(payload.summary) ? "full" : "faded",
    fadedOpacity: 0.25,
    routeOpacity: 1,
    depotStar: true,
  };

  const renderSelectedState = () => {
    const asideCards = [
      renderDisplayOptionsCard(selectedBksData, displayOptions),
      renderCard(
        "Instance Summary",
        `${renderStatGrid([
          ["Problem", payload.summary.problem_type],
          ["Family", payload.summary.benchmark_name],
          ["Variant", payload.summary.metric_variant || "historical"],
          // A classic instance has a class (C1, RC2), not a place: each gets its own row, and only when it exists.
          ...(payload.summary.place_slug ? [["Place", placeLabel(payload.summary.place_slug)]] : []),
          ...(payload.summary.historical_topology_type ? [["Class", `${payload.summary.historical_topology_type}${payload.summary.historical_tw_type || ""}`]] : []),
          ["Size", payload.summary.size_bucket],
          ["Customers", payload.summary.num_customers],
          ["Vehicles", payload.summary.num_vehicles ?? payload.summary.num_vehicles_lb ?? "unlimited"],
          ["Capacity", payload.summary.vehicle_capacity],
          ...(payload.summary.subset ? [["Subset", payload.summary.subset]] : []),
          ...(payload.summary.instance_provider ? [["Provider", payload.summary.instance_provider]] : []),
          ...(payload.summary.authors ? [["Authors", payload.summary.authors]] : []),
          ...(payload.summary.license ? [["License", payload.summary.license_url
            ? { html: `<a href="${safeExternalHref(payload.summary.license_url)}" target="_blank" rel="noopener">${escapeHtml(payload.summary.license)}</a>` }
            : payload.summary.license]] : []),
        ])}<div class="badge-row">${(payload.summary.supported_objective_functions || []).map((objective) => badge(objective)).join("")}${payload.summary.historical_topology_type ? badge(payload.summary.historical_topology_type, true) : ""}${payload.summary.historical_tw_type ? badge(`TW${payload.summary.historical_tw_type}`, true) : ""}${payload.summary.subset ? badge(`subset:${payload.summary.subset}`, true) : ""}</div>`,
      ),
      renderGeometryCard(payload.summary),
      renderCard(
        "Artifacts",
        `<ul class="artifact-list">
          <li><a href="${artifactHref(payload.artifact_links.vrp_json_path)}">vrp.json</a></li>
          ${renderVrpExportChips(rawInstance, { vrpJsonPath: payload.artifact_links.vrp_json_path, distancesPath: payload.artifact_links.distances_path, distancesSha256: payload.artifact_links.distances_sha256, coordinateExports: payload.summary.coordinate_exports === true }, { asListItems: true })}
          ${payload.artifact_links.meta_path ? `<li><a href="${artifactHref(payload.artifact_links.meta_path)}">meta.json</a></li>` : ""}
          ${payload.artifact_links.geo_json_path ? `<li><a href="${artifactHref(payload.artifact_links.geo_json_path)}">geo.json.gz</a></li>` : ""}
          ${payload.artifact_links.manifest_path ? `<li><a href="${artifactHref(payload.artifact_links.manifest_path)}">manifest.json</a></li>` : ""}
          ${payload.artifact_links.atf_json_path ? `<li><a href="${artifactHref(payload.artifact_links.atf_json_path)}">${escapeHtml(payload.artifact_links.atf_json_path.split("/").pop().replace(/^.*?\.atf\./, "atf."))}</a></li>` : ""}
        </ul><div class="meta-line" style="margin-top:0.8rem">Published ${escapeHtml(payload.snapshot.published_at)} from commit ${escapeHtml(payload.snapshot.source_commit)}</div>`,
      ),
      renderCard("BKS Selector", `${renderBksSelector(payload.bks_entries, selectedIndex)}${selectedEntry ? `<div class="mini-card" style="margin-top:0.8rem">${renderStatGrid([["Objective", selectedEntry.objective_function], ["Routes", routesStatValue(selectedEntry)], [binary64CostLabel(selectedEntry), { html: costSpan(displayedCost(selectedEntry), "stat-cost") }], ...evaluationStatRows(selectedEntry), ...optimalityStatRows(selectedEntry), ["Method", selectedEntry.method || 'n/a'], ["Authors", selectedEntry.authors || 'n/a'], ...(selectedEntry.license ? [["License", selectedEntry.license_url ? { html: `<a href="${safeExternalHref(selectedEntry.license_url)}" target="_blank" rel="noopener">${escapeHtml(selectedEntry.license)}</a>` } : selectedEntry.license]] : [])])}<div class="inline-actions" style="margin-top:0.8rem"><a class="mini-link" href="${artifactHref(selectedEntry.artifact_path)}">Download BKS</a></div></div>` : ''}`),
      renderCard(
        "Related Links",
        `<ul class="link-list">
          ${Object.entries(payload.sibling_variant_routes || {}).map(([key, value]) => `<li><a href="${routeHref(value)}">Sibling variant: ${escapeHtml(key)}</a></li>`).join("")}
          ${Object.entries(payload.source_problem_routes || {}).map(([key, value]) => `<li><a href="${routeHref(value)}">Source problem: ${escapeHtml(key)}</a></li>`).join("")}
          ${Object.entries(payload.derived_problem_routes || {}).map(([key, value]) => `<li><a href="${routeHref(value)}">Derived problem: ${escapeHtml(key)}</a></li>`).join("")}
        </ul>`,
      ),
      renderCard(
        "Actions",
        supportsWorkbenchInstance(payload.summary)
            ? `<div class="inline-actions"><a class="button-link primary" href="${routeHref(payload.workbench_route_path)}?instance=${encodeURIComponent(payload.route_path)}">Open in workbench</a></div>`
            : `<div class="inline-actions"><a class="button-link primary" href="${routeHref('/benchmarks/')}">Browse benchmarks</a></div>`,
      ),
    ].filter(Boolean);
    state.aside.innerHTML = asideCards.join("");

    // The routes are listed, coloured and toggled in the sidebar; only their absence needs saying here.
    const noRoutesNotice = Array.isArray(selectedBksData?.routes)
      ? ""
      : `<div class="empty-state">No route overlay is available for this instance.</div>`;

    state.stage.innerHTML = `
      <div class="viewer-stage">
        ${renderRecordHeader(payload)}
        ${renderPreviewSvg(instanceData, selectedBksData, selectedEntry, {
          interactive: true,
          // The headline is the 2-decimal cost; the binary64 display and the exact fraction are in the BKS card.
          compactCost: true,
          geometryMeta: mergeGeometryMeta(geometryMeta, selectedRouteGeometryMeta),
          metricVariant: payload.summary.metric_variant,
          viewerRenderMode: selectedRouteGeometryMeta ? "cached_road" : payload.summary.viewer_render_mode,
          roadCacheStatus: selectedRouteGeometryMeta ? "complete" : payload.summary.road_cache_status,
          interactiveArcs: supportsArcFunctions,
          displayOptions,
        })}
        ${noRoutesNotice}
        ${Array.isArray(rawInstance.time_windows) ? renderRouteGanttCard(scheduleInfo, displayOptions.hiddenRoutes) : ""}
        ${renderArcFunctionsCard(arcState)}
        ${renderTdScheduleSection(selectedEntry, instanceData, selectedScheduleRoute, routeFunctionsData, selectedEntry?.route_functions_path && routeFunctionsStatus === "idle" ? "loading" : routeFunctionsStatus)}
      </div>`;

    if (selectedEntry?.route_functions_path && routeFunctionsStatus === "idle") {
      routeFunctionsStatus = "loading";
      const requestedEntry = selectedEntry;
      fetchJsonMemo(payloadSidecarHref(requestedEntry.route_functions_path))
        .then((data) => {
          if (selectedEntry !== requestedEntry) return;
          routeFunctionsData = data;
          routeFunctionsStatus = "ready";
          renderSelectedState();
        })
        .catch((error) => {
          if (selectedEntry !== requestedEntry) return;
          console.warn("Unable to load the route functions payload", error);
          routeFunctionsStatus = "error";
          renderSelectedState();
        });
    }

    state.aside.querySelectorAll("[data-bks-index]").forEach((button) => {
      button.addEventListener("click", async () => {
        const request = ++selectionRequest;
        const index = Number(button.dataset.bksIndex);
        const entry = payload.bks_entries[index];
        const [bks, geometry] = await Promise.all([
          fetchJsonMemo(artifactHref(entry.artifact_path)), routeGeometryMetaForEntry(entry),
        ]);
        const schedule = await resolveViewerSchedule(entry, rawInstance, bks, timeDependent);
        if (request !== selectionRequest) return;
        scheduleInfo = schedule;
        // The published arc costs are those of one solution's routes.
        arcCosts = arcCostsFor(entry, bks);
        // Routes, legs and stops are numbered per solution: a selection does not carry over.
        viewer.selection = null;
        selectedIndex = index;
        selectedEntry = entry;
        selectedBksData = bks;
        selectedRouteGeometryMeta = geometry;
        selectedScheduleRoute = 0;
        routeFunctionsData = null;
        routeFunctionsStatus = "idle";
        // Route indices are objective-specific; visibility resets, the
        // rendering preferences carry over.
        displayOptions.hiddenRoutes = new Set();
        renderSelectedState();
      });
    });
    state.aside.querySelectorAll("[data-route-toggle]").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        const routeIndex = Number(checkbox.dataset.routeToggle);
        if (checkbox.checked) {
          displayOptions.hiddenRoutes.delete(routeIndex);
        } else {
          displayOptions.hiddenRoutes.add(routeIndex);
        }
        renderSelectedState();
      });
    });
    state.aside.querySelector("[data-routes-all]")?.addEventListener("click", () => {
      displayOptions.hiddenRoutes = new Set();
      renderSelectedState();
    });
    state.aside.querySelector("[data-routes-none]")?.addEventListener("click", () => {
      displayOptions.hiddenRoutes = new Set((selectedBksData?.routes || []).map((_, index) => index));
      renderSelectedState();
    });
    state.aside.querySelector("[data-display-depot-legs]")?.addEventListener("change", (event) => {
      displayOptions.depotLegMode = event.target.value;
      renderSelectedState();
    });
    state.aside.querySelector("[data-display-depot-star]")?.addEventListener("change", (event) => {
      displayOptions.depotStar = event.target.checked;
      renderSelectedState();
    });
    const legsOpacitySlider = state.aside.querySelector("[data-display-legs-opacity]");
    legsOpacitySlider?.addEventListener("input", (event) => {
      const output = state.aside.querySelector("[data-legs-opacity-value]");
      if (output) output.textContent = `${Math.round(Number(event.target.value) * 100)}%`;
    });
    legsOpacitySlider?.addEventListener("change", (event) => {
      displayOptions.fadedOpacity = Number(event.target.value);
      renderSelectedState();
    });
    const routeOpacitySlider = state.aside.querySelector("[data-display-route-opacity]");
    routeOpacitySlider?.addEventListener("input", (event) => {
      const output = state.aside.querySelector("[data-route-opacity-value]");
      if (output) output.textContent = `${Math.round(Number(event.target.value) * 100)}%`;
    });
    routeOpacitySlider?.addEventListener("change", (event) => {
      displayOptions.routeOpacity = Number(event.target.value);
      renderSelectedState();
    });
    if (routeFunctionsStatus === "ready") {
      const entry = routeFunctionsData?.routes?.[selectedScheduleRoute];
      if (entry) {
        const durations = routeChartDurations(routeFunctionsData.curve_profile, entry);
        if (durations) {
          attachArcChartHover(state.stage, "route-arr", entry.xs, entry.ys, (t, v) => `Departure t ≈ ${formatScheduleTime(t)} · arrival δ(t) ≈ ${formatScheduleTime(v)}`);
          attachArcChartHover(state.stage, "route-dur", entry.xs, durations, (t, v) => `Departure t ≈ ${formatScheduleTime(t)} · duration Δ(t) ≈ ${formatScheduleTime(v)}`);
        }
      }
    }
    state.stage.querySelector("[data-schedule-route]")?.addEventListener("change", (event) => {
      selectedScheduleRoute = Number(event.target.value) || 0;
      renderSelectedState();
    });
    viewer.context = buildViewerContext({
      instance: rawInstance,
      routes: selectedBksData?.routes || [],
      schedule: scheduleInfo?.routes || null,
      arcCost: (from, to) => arcCosts.get(from, to),
      arcCostNote: () => arcCosts.note,
      timeDependent,
    });
    setupInstanceViewer(state.stage, viewer, {
      onArcNeeded: () => arcCosts.load?.(),
      hiddenRoutes: () => displayOptions.hiddenRoutes,
      // A time-dependent arc also opens its arrival-time and travel-time functions below the drawing.
      onArcSelected: async (from, to) => {
        if (!supportsArcFunctions) return;
        arcState = { status: "loading", from, to };
        renderSelectedState();
        try {
          const sidecar = await fetchInstanceAtfArcs(payload.artifact_links.atf_json_path);
          const arc = sidecar.arcs.get(`${from},${to}`);
          if (!arc) throw new Error(`Arc ${from} → ${to} is missing from the ATF sidecar.`);
          arcState = { status: "ready", from, to, xs: arc.xs, ys: arc.ys };
        } catch (error) {
          arcState = { status: "error", from, to, message: String(error?.message || error) };
        }
        renderSelectedState();
      },
      onDownload: (svg, kind) => {
        const name = payload.summary.display_name || payload.title;
        const objective = selectedEntry?.objective_function || "instance";
        const label = kind === "schedule" ? "Route schedule" : "Routes";
        downloadTextFile(
          `${name}.${objective}.${kind === "schedule" ? "schedule" : "routes"}.svg`,
          serializeSvgForDownload(svg, `${name} · ${objective} · ${label}`),
          "image/svg+xml",
        );
      },
    });
    if (supportsArcFunctions) {
      if (arcState?.status === "ready") {
        const ttf = arcState.ys.map((y, k) => y - arcState.xs[k]);
        attachArcChartHover(state.stage, "atf", arcState.xs, arcState.ys, (t, v) => `t = ${formatScheduleTime(t)} → arrival α(t) = ${formatScheduleTime(v)}`);
        attachArcChartHover(state.stage, "ttf", arcState.xs, ttf, (t, v) => `t = ${formatScheduleTime(t)} → travel time τ(t) = ${formatScheduleTime(v)}`);
      }
    }
    setStatus(selectedEntry ? `Showing ${selectedEntry.objective_function}` : `Loaded ${payload.title}`);
  };

  renderSelectedState();
}

function formatPct(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return "";
  const sign = pct > 0 ? "+" : (pct < 0 ? "−" : "±");
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

function formatSignedDelta(delta) {
  if (delta === null || delta === undefined) return "";
  if (typeof delta === "number" && Number.isFinite(delta)) {
    const sign = delta > 0 ? "+" : (delta < 0 ? "−" : "±");
    const abs = Math.abs(delta);
    return `${sign}${String(abs)}`;
  }
  return String(delta);
}

function timelineCountsHeadline(counts, options = {}) {
  const initial = options.initial === true;
  if (initial) {
    const parts = [
      counts.instances_added && `+${counts.instances_added} instance${counts.instances_added > 1 ? "s" : ""}`,
      counts.bks_added && `+${counts.bks_added} BKS`,
    ].filter(Boolean);
    return parts.length ? `${parts.join(" · ")} (initial)` : "Initial snapshot";
  }
  const parts = [
    counts.instances_added && `+${counts.instances_added} instance${counts.instances_added > 1 ? "s" : ""}`,
    counts.instances_removed && `−${counts.instances_removed} instance${counts.instances_removed > 1 ? "s" : ""}`,
    counts.bks_improved && `${counts.bks_improved} BKS improved`,
    counts.bks_regressed && `${counts.bks_regressed} BKS regressed`,
    counts.bks_reevaluated && `${counts.bks_reevaluated} BKS re-evaluated (edition or profile changed)`,
    counts.bks_repriced && `${counts.bks_repriced} BKS re-priced (checker contract)`,
    counts.bks_added && `+${counts.bks_added} BKS`,
    counts.bks_removed && `−${counts.bks_removed} BKS`,
  ].filter(Boolean);
  return parts.join(" · ");
}

function renderAffectedBadgeRow(scope) {
  const badges = [
    ...(scope.affected_problem_types || []).map((value) => badge(value)),
    ...(scope.affected_benchmark_names || []).map((value) => badge(value, true)),
    ...(scope.affected_objective_functions || []).map((value) => badge(value)),
  ];
  return badges.length ? `<div class="badge-row">${badges.join("")}</div>` : "";
}

const noHistoryChanges = "No instance- or BKS-level changes";

function historySummary(summary) {
  const text = (summary || "").trim();
  return text === "Built static site snapshot." ? "" : text;
}

function renderHistoryLedger(payload) {
  setPage("History", "Every published website state is tied to an explicit repository snapshot.", [], "editorial");
  const currentEntry = payload.entries[0];
  const currentSummary = historySummary(currentEntry?.summary);
  const repoCommitUrl = currentEntry
    ? `https://github.com/ANR-MAMUT/MAMUT-routing/commit/${encodeURIComponent(currentEntry.snapshot.source_commit)}`
    : "https://github.com/ANR-MAMUT/MAMUT-routing";
  state.aside.innerHTML = [
    renderCard(
      "Current Publication",
      currentEntry
        ? `${currentSummary ? `<p>${escapeHtml(currentSummary)}</p>` : ""}${renderStatGrid([["Snapshot", payload.current_snapshot_id], ["Published", currentEntry.snapshot.published_at], ["Commit", currentEntry.snapshot.source_commit]])}`
        : '<div class="empty-state">No history entries yet.</div>',
    ),
    renderCard(
      "Repository",
      `<p>The public site is a static publication ledger, not a live reflection of repository HEAD. Compare the published commit with the repository to check whether this publication is up to date.</p><div class="inline-actions"><a class="button-link primary" href="https://github.com/ANR-MAMUT/MAMUT-routing" target="_blank" rel="noopener">GitHub repository</a><a class="button-link" href="${repoCommitUrl}" target="_blank" rel="noopener">Published commit</a></div>`,
    ),
  ].join("");
  if (!currentEntry) {
    state.stage.innerHTML = `<div class="empty-state">No history entries are available.</div>`;
    setStatus(`Loaded 0 history entries`);
    return;
  }
  const lastIdx = payload.entries.length - 1;
  const nodes = payload.entries.map((entry, idx) => {
    const counts = entry.change_counts || {};
    const isInitial = idx === lastIdx;
    const headline = timelineCountsHeadline(counts, { initial: isInitial });
    const summary = historySummary(entry.summary);
    const dateOnly = String(entry.snapshot.published_at || "").slice(0, 10) || entry.snapshot.published_at;
    const isCurrentAttr = idx === 0 ? ' data-current="true"' : "";
    const initialTag = isInitial ? `<span class="badge alt timeline-initial-tag">initial</span>` : "";
    return `<li class="timeline-node"${isCurrentAttr}>
      <span class="timeline-dot"></span>
      <article class="timeline-card">
        <header class="timeline-header">
          <span class="timeline-date">${escapeHtml(dateOnly)}</span>
          <code class="meta-line">${escapeHtml(entry.snapshot.source_commit)}</code>
          ${initialTag}
        </header>
        ${summary ? `<p class="timeline-summary">${escapeHtml(summary)}</p>` : ""}
        <p class="timeline-counts">${escapeHtml(headline || noHistoryChanges)}</p>
        ${renderAffectedBadgeRow(entry)}
        ${headline ? `<div class="inline-actions" style="margin-top:0.8rem">
          <a class="button-link primary" href="${routeHref(entry.detail_route_path)}">Open snapshot</a>
          <a class="button-link" href="${routeHref('/benchmarks/')}">Browse benchmarks</a>
        </div>` : ""}
      </article>
    </li>`;
  }).join("");
  state.stage.innerHTML = `<ol class="history-timeline">${nodes}</ol>`;
  setStatus(`Loaded ${payload.entries.length} history entries`);
}

function renderChangeRowFamily(change) {
  const cls = change.kind === "added" ? "change-add" : "change-remove";
  const sign = change.kind === "added" ? "+" : "−";
  return `<li class="${cls}">${sign} ${escapeHtml(change.problem_type)} / ${escapeHtml(change.benchmark_name)}</li>`;
}

function renderChangeRowInstance(change) {
  const cls = change.kind === "added" ? "change-add" : "change-remove";
  const sign = change.kind === "added" ? "+" : "−";
  const variant = change.metric_variant ? ` · ${escapeHtml(change.metric_variant)}` : "";
  const place = change.place_slug ? ` · ${escapeHtml(change.place_slug)}` : "";
  return `<li class="${cls}">${sign} <code>${escapeHtml(change.instance_name)}</code> · n=${escapeHtml(change.num_customers)}${variant}${place}</li>`;
}

function renderChangeRowBks(change) {
  let cls;
  if (change.kind === "added") cls = "change-add";
  else if (change.kind === "removed") cls = "change-remove";
  else if (change.kind === "improved") cls = "change-improve";
  else if (change.kind === "repriced" || change.kind === "reevaluated") cls = "change-reprice";
  else cls = "change-regress";

  const variant = change.metric_variant ? ` · ${escapeHtml(change.metric_variant)}` : "";
  const place = change.place_slug ? ` · ${escapeHtml(change.place_slug)}` : "";
  const head = `<code>${escapeHtml(change.instance_name)}</code> · n=${escapeHtml(change.num_customers)}${variant}${place}`;

  const hierarchical = isHierarchicalObjective(change);
  const valueHtml = (v) => {
    const cost = costSpan(displayedCost(v), "change-cost-value") + (v.evaluation ? ` <small>${escapeHtml(v.evaluation.profile)}${v.evaluation.benchmark_revision ? ` · ${escapeHtml(v.evaluation.benchmark_revision)}` : ""}</small>` : "");
    if (v.num_routes == null) return cost;
    const routesText = escapeHtml(String(v.num_routes));
    const routesHtml = hierarchical ? `<span class="change-cost-value">${routesText}</span>` : routesText;
    return `${routesHtml} / ${cost}`;
  };

  if (change.kind === "added") {
    const v = change.new || {};
    const meta = v.method ? ` <span class="meta-line">${escapeHtml(v.method)}</span>` : "";
    return `<li class="${cls}">+ ${head} · <span class="change-to">${valueHtml(v)}</span>${meta}</li>`;
  }
  if (change.kind === "removed") {
    const v = change.prev || {};
    return `<li class="${cls}">− ${head} · <span class="change-from">${valueHtml(v)}</span></li>`;
  }
  // improved / regressed / repriced (same routes, new checker contract)
  const prev = change.prev || {};
  const next = change.new || {};
  const deltaParts = [];
  if (change.routes_delta != null && change.routes_delta !== 0) {
    deltaParts.push(`${formatSignedDelta(change.routes_delta)} veh`);
  }
  if (change.cost_delta != null && change.cost_delta !== 0) {
    const pctSuffix = change.cost_pct != null ? `, ${formatPct(change.cost_pct)}` : "";
    deltaParts.push(`${formatSignedDelta(change.cost_delta)}${pctSuffix}`);
  } else if (change.cost_delta === 0 && prev.evaluation && next.evaluation) {
    const order = compareCostEntries(next, prev, 1);
    if (order) deltaParts.push(`cost ${order < 0 ? "decrease" : "increase"} rounds to zero in binary64`);
  }
  const deltaText = deltaParts.length ? ` <span class="change-delta">(${deltaParts.join(" · ")})</span>` : "";
  const meta = next.method ? ` <span class="meta-line">${escapeHtml(next.method)}</span>` : "";
  const showFractions = prev.evaluation && next.evaluation && (prev.cost === next.cost || prev.cost == null || next.cost == null);
  const fractions = showFractions ? `<details><summary>Exact values</summary>${renderStatGrid([
    ["Previous", { html: exactFractionHtml(prev.evaluation.authoritative_cost) }],
    ["Current", { html: exactFractionHtml(next.evaluation.authoritative_cost) }],
  ])}</details>` : "";
  return `<li class="${cls}">${head} · <span class="change-from">${valueHtml(prev)}</span> → <span class="change-to">${valueHtml(next)}</span>${deltaText}${meta}${fractions}</li>`;
}

function renderFamilyChangeSection(changes) {
  const added = changes.filter((c) => c.kind === "added");
  const removed = changes.filter((c) => c.kind === "removed");
  const summary = `Families · +${added.length} / −${removed.length}`;
  const body = changes.length
    ? `<ul class="change-list">${changes.map(renderChangeRowFamily).join("")}</ul>`
    : `<p class="meta-line">No family-level changes.</p>`;
  return `<details class="change-section"><summary>${escapeHtml(summary)}</summary>${body}</details>`;
}

function renderInstanceChangeSection(changes) {
  const added = changes.filter((c) => c.kind === "added");
  const removed = changes.filter((c) => c.kind === "removed");
  const summary = `Instances · +${added.length} / −${removed.length}`;
  const groupBy = (list) => {
    const map = new Map();
    for (const c of list) {
      const key = `${c.problem_type} / ${c.benchmark_name}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    }
    return [...map.entries()];
  };
  const renderGroup = (kind, list, sign) => {
    if (list.length === 0) return "";
    const header = `${kind === "added" ? "Added" : "Removed"} · ${sign}${list.length}`;
    const groups = groupBy(list)
      .map(([key, items]) => `<details class="change-subsection"><summary>${escapeHtml(key)} · ${sign}${items.length}</summary><ul class="change-list">${items.map(renderChangeRowInstance).join("")}</ul></details>`)
      .join("");
    return `<details class="change-subsection"><summary>${escapeHtml(header)}</summary>${groups}</details>`;
  };
  const body = changes.length
    ? `${renderGroup("added", added, "+")}${renderGroup("removed", removed, "−")}`
    : `<p class="meta-line">No instance-level changes.</p>`;
  return `<details class="change-section"><summary>${escapeHtml(summary)}</summary>${body}</details>`;
}

function renderBksChangeSection(changes) {
  const buckets = { added: [], removed: [], improved: [], regressed: [], repriced: [], reevaluated: [] };
  for (const c of changes) {
    if (buckets[c.kind]) buckets[c.kind].push(c);
  }
  const editionSummary = buckets.reevaluated.length ? ` / ${buckets.reevaluated.length} re-evaluated` : "";
  const repricedSummary = buckets.repriced.length ? ` / ${buckets.repriced.length} re-priced` : "";
  const summary = `BKS · +${buckets.added.length} / −${buckets.removed.length} / ${buckets.improved.length} improved / ${buckets.regressed.length} regressed${repricedSummary}${editionSummary}`;
  const groupBy = (list) => {
    const map = new Map();
    for (const c of list) {
      const key = `${c.problem_type} / ${c.benchmark_name} · ${c.objective_function}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    }
    return [...map.entries()];
  };
  const renderBucket = (label, list, sign) => {
    if (list.length === 0) return "";
    const groups = groupBy(list)
      .map(([key, items]) => `<details class="change-subsection"><summary>${escapeHtml(key)} · ${sign}${items.length}</summary><ul class="change-list">${items.map(renderChangeRowBks).join("")}</ul></details>`)
      .join("");
    return `<details class="change-subsection"><summary>${escapeHtml(label)} · ${sign}${list.length}</summary>${groups}</details>`;
  };
  const body = changes.length
    ? `${renderBucket("Improved", buckets.improved, "")}${renderBucket("Regressed", buckets.regressed, "")}${renderBucket("Re-evaluated (edition or profile changed)", buckets.reevaluated, "")}${renderBucket("Re-priced (checker contract, routes unchanged)", buckets.repriced, "")}${renderBucket("Added", buckets.added, "+")}${renderBucket("Removed", buckets.removed, "−")}`
    : `<p class="meta-line">No BKS-level changes.</p>`;
  return `<details class="change-section"><summary>${escapeHtml(summary)}</summary>${body}</details>`;
}

function renderChangesCard(changeLog) {
  if (!changeLog) {
    return renderCard("Changes", `<p class="empty-state">No change log available for this snapshot.</p>`);
  }
  const banner = changeLog.is_initial
    ? `<p class="meta-line initial-banner">Initial snapshot: full inventory shown as additions.</p>`
    : "";
  const headline = timelineCountsHeadline(changeLog.counts || {}, { initial: changeLog.is_initial });
  return renderCard(
    "Changes",
    `${banner}<p class="meta-line">${escapeHtml(headline || noHistoryChanges)}</p>${renderFamilyChangeSection(changeLog.family_changes || [])}${renderInstanceChangeSection(changeLog.instance_changes || [])}${renderBksChangeSection(changeLog.bks_changes || [])}`,
  );
}

function renderHistoryDetail(payload) {
  const summary = historySummary(payload.summary);
  setPage(payload.title, "Snapshot-level summary for one published website build.", payload.breadcrumbs, "editorial");
  state.aside.innerHTML = [
    renderCard(
      "Snapshot Metadata",
      `${renderStatGrid([
        ["Snapshot", payload.snapshot.snapshot_id],
        ["Published", payload.snapshot.published_at],
        ["Commit", payload.snapshot.source_commit],
        ...(summary ? [["Summary", summary]] : []),
      ])}`,
    ),
    renderCard(
      "Affected Scope",
      renderAffectedBadgeRow(payload) || '<p class="meta-line">No families or BKS were modified by this publication.</p>',
    ),
  ].join("");
  state.stage.innerHTML = [
    renderChangesCard(payload.change_log),
    `<article class="mini-card"><h3>Counts</h3>${renderStatGrid([
      ["Problems", payload.counts.problem_count],
      ["Families", payload.counts.family_count],
      ["Variants", payload.counts.variant_count],
      ["Instances", payload.counts.instance_count],
      ["BKS", payload.counts.bks_count],
    ])}</article>`,
    `<article class="mini-card"><h3>Actions</h3><div class="inline-actions"><a class="button-link primary" href="${routeHref('/benchmarks/')}">Browse benchmarks</a><a class="button-link" href="${routeHref('/history/')}">Back to History</a></div></article>`,
  ].join("");
  setStatus(`Loaded snapshot ${payload.snapshot.snapshot_id}`);
}

function matchesWorkbenchValue(left, right) {
  return String(left ?? "").toLowerCase() === String(right ?? "").toLowerCase();
}

function selectWorkbenchOption(options, predicate) {
  return options.find(predicate) || options[0] || null;
}

async function buildWorkbenchBenchmarkSelection(seed = {}) {
  const rootPayload = await fetchBenchmarkCatalogManifest();
  const problemCards = Array.isArray(rootPayload?.problems) ? rootPayload.problems : [];
  const selectedProblem = selectWorkbenchOption(problemCards, (problem) => matchesWorkbenchValue(problem.problem_type, seed.problemType));

  const problemPayload = selectedProblem ? await fetchWorkbenchPayloadForRoute(selectedProblem.route_path) : null;
  const familyCards = Array.isArray(problemPayload?.families) ? problemPayload.families : [];
  const selectedFamily = selectWorkbenchOption(familyCards, (family) => matchesWorkbenchValue(family.benchmark_name, seed.benchmarkName));

  const familyPayload = selectedFamily ? await fetchWorkbenchPayloadForRoute(selectedFamily.route_path) : null;
  let activeCatalogPayload = familyPayload;

  const variantEntries = Array.isArray(familyPayload?.variant_routes) ? familyPayload.variant_routes : [];
  const selectedVariant = variantEntries.length > 0
    ? selectWorkbenchOption(variantEntries, (entry) => matchesWorkbenchValue(entry.key, seed.metricVariant))
    : null;
  if (selectedVariant) {
    activeCatalogPayload = await fetchWorkbenchPayloadForRoute(selectedVariant.route_path);
  }

  const placeEntries = Array.isArray(activeCatalogPayload?.place_routes) ? activeCatalogPayload.place_routes : [];
  const selectedPlace = placeEntries.length > 0
    ? selectWorkbenchOption(placeEntries, (entry) => matchesWorkbenchValue(entry.key, seed.placeSlug))
    : null;
  if (selectedPlace) {
    activeCatalogPayload = await fetchWorkbenchPayloadForRoute(selectedPlace.route_path);
  }

  const sizeEntries = Array.isArray(activeCatalogPayload?.size_routes) ? activeCatalogPayload.size_routes : [];
  const selectedSize = sizeEntries.length > 0
    ? selectWorkbenchOption(sizeEntries, (entry) => matchesWorkbenchValue(entry.key, seed.sizeBucket))
    : null;
  if (selectedSize) {
    activeCatalogPayload = await fetchWorkbenchPayloadForRoute(selectedSize.route_path);
  }

  const items = Array.isArray(activeCatalogPayload?.items) ? activeCatalogPayload.items : [];
  const selectedInstance = selectWorkbenchOption(items, (item) => normalizeRoute(item.route_path) === normalizeRoute(seed.instanceRoute || ""));
  const instancePayload = selectedInstance ? await fetchWorkbenchPayloadForRoute(selectedInstance.route_path) : null;

  return {
    rootPayload,
    problemCards,
    selectedProblem,
    problemPayload,
    familyCards,
    selectedFamily,
    familyPayload,
    activeCatalogPayload,
    variantEntries,
    selectedVariant,
    placeEntries,
    selectedPlace,
    sizeEntries,
    selectedSize,
    items,
    selectedInstance,
    instancePayload,
  };
}

async function loadWorkbenchInstancePreview(instancePayload, preferredObjectiveFunction = null) {
  if (!instancePayload) {
    return null;
  }

  const bksEntries = Array.isArray(instancePayload.bks_entries) ? instancePayload.bks_entries : [];
  let selectedIndex = bksEntries.findIndex((entry) => matchesWorkbenchValue(entry.objective_function, preferredObjectiveFunction));
  if (selectedIndex < 0) {
    selectedIndex = 0;
  }
  const selectedEntry = bksEntries[selectedIndex] || null;

  const hasCachedRoad = instancePayload.summary.viewer_render_mode === "cached_road"
    && instancePayload.summary.road_cache_status === "complete"
    && geometryMetaSourcePath(instancePayload.artifact_links);
  const [instanceData, geometryMeta, selectedBksData] = await Promise.all([
    fetchJsonMemo(artifactHref(instancePayload.artifact_links.vrp_json_path)).then(projectEnuInstanceCoordinates),
    hasCachedRoad
      ? fetchGeometryMetaMemo(instancePayload.artifact_links).catch((error) => {
          console.warn("Unable to load geometry sidecar", error);
          return null;
        })
      : Promise.resolve(null),
    selectedEntry ? fetchJsonMemo(artifactHref(selectedEntry.artifact_path)) : Promise.resolve(null),
  ]);

  return {
    instanceData,
    geometryMeta,
    selectedIndex,
    selectedEntry,
    selectedBksData,
  };
}

function degToRad(value) {
  return (value * Math.PI) / 180.0;
}

function radToDeg(value) {
  return (value * 180.0) / Math.PI;
}

function geodeticToEcef(latDeg, lonDeg, altitude) {
  const lat = degToRad(latDeg);
  const lon = degToRad(lonDeg);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const radius = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);

  return {
    x: (radius + altitude) * cosLat * cosLon,
    y: (radius + altitude) * cosLat * sinLon,
    z: (radius * (1 - WGS84_E2) + altitude) * sinLat,
  };
}

function ecefToGeodetic(x, y, z) {
  const semiMinorAxis = WGS84_A * (1 - WGS84_F);
  const ep2 = (WGS84_A * WGS84_A - semiMinorAxis * semiMinorAxis) / (semiMinorAxis * semiMinorAxis);
  const p = Math.sqrt(x * x + y * y);
  const theta = Math.atan2(WGS84_A * z, semiMinorAxis * p);
  const sinTheta = Math.sin(theta);
  const cosTheta = Math.cos(theta);
  const lon = Math.atan2(y, x);
  const lat = Math.atan2(
    z + ep2 * semiMinorAxis * sinTheta * sinTheta * sinTheta,
    p - WGS84_E2 * WGS84_A * cosTheta * cosTheta * cosTheta,
  );
  const sinLat = Math.sin(lat);
  const radius = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const altitude = p / Math.cos(lat) - radius;
  return { lat: radToDeg(lat), lon: radToDeg(lon), alt: altitude };
}

function enuToGeodetic(east, north, up, refLatDeg, refLonDeg, refAlt) {
  const ref = geodeticToEcef(refLatDeg, refLonDeg, refAlt);
  const lat0 = degToRad(refLatDeg);
  const lon0 = degToRad(refLonDeg);
  const sinLat = Math.sin(lat0);
  const cosLat = Math.cos(lat0);
  const sinLon = Math.sin(lon0);
  const cosLon = Math.cos(lon0);

  const dx = -sinLon * east - sinLat * cosLon * north + cosLat * cosLon * up;
  const dy = cosLon * east - sinLat * sinLon * north + cosLat * sinLon * up;
  const dz = cosLat * north + sinLat * up;

  return ecefToGeodetic(ref.x + dx, ref.y + dy, ref.z + dz);
}

function projectEnuInstanceCoordinates(payload) {
  const refPayload = payload?.reference_lla;
  const refLat = Number(refPayload?.lat);
  const refLon = Number(refPayload?.lon);
  if (!Number.isFinite(refLat) || !Number.isFinite(refLon) || !Array.isArray(payload?.coordinates)) {
    return payload;
  }
  const refAlt = Number.isFinite(Number(refPayload?.alt)) ? Number(refPayload.alt) : 0;
  return {
    ...payload,
    coordinates: payload.coordinates.map((point) => {
      if (!Array.isArray(point) || point.length < 2) {
        return point;
      }
      const geo = enuToGeodetic(Number(point[0]), Number(point[1]), 0.0, refLat, refLon, refAlt);
      return [geo.lon, geo.lat];
    }),
  };
}

/* MapLibre refuses latitudes past ±90 and Web Mercator stops at ±85.0511°. */
const MERCATOR_MAX_LATITUDE = 85.0511;

function isPlanarInstance(payload) {
  const coordinates = Array.isArray(payload?.coordinates) ? payload.coordinates : [];
  const outOfRange = coordinates.some((point) => Array.isArray(point)
    && (Math.abs(Number(point[0])) > 180 || Math.abs(Number(point[1])) > MERCATOR_MAX_LATITUDE));
  // Collection instances with a place carry reference_lla (ENU metres). Of the others, Solomon,
  // Gehring-Homberger and most TD families publish planar x, y; Blauth2024 publishes real
  // longitudes and latitudes and declares it (metadata.coordinates_convention): it stays on its city.
  const declaresLonLat = /wgs\s*84|longitude/i.test(String(payload?.metadata?.coordinates_convention || ""));
  const collectionWithoutPlace = !payload?.reference_lla && !declaresLonLat
    && Boolean(payload?.benchmark_name || payload?.instance_origin);
  return outOfRange || collectionWithoutPlace;
}

/* Planar instances (x, y with no place) are drawn in a synthetic frame: the plane scaled
   into about one degree around (0, 0), open sea on every basemap. The original x, y stay
   in planarCoordinates, for the popups. Leaflet used to draw them unprojected; MapLibre
   throws on such coordinates. Geographic instances pass through unchanged. */
function withPlanarDisplayFrame(payload) {
  if (!payload || !Array.isArray(payload.coordinates) || payload.coordinates.length === 0 || !isPlanarInstance(payload)) {
    return payload;
  }
  const points = payload.coordinates.map((point) => [Number(point?.[0]), Number(point?.[1])]);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  points.forEach(([x, y]) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  });
  if (!Number.isFinite(minX)) return payload;
  const scale = 1 / (Math.max(maxX - minX, maxY - minY) || 1);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  return {
    ...payload,
    coordinates: points.map(([x, y]) => [(x - centerX) * scale, (y - centerY) * scale]),
    planarCoordinates: payload.coordinates,
    planar: true,
  };
}

function renderObjectives(payload) {
  setPage(payload.title, "Objective semantics are part of the benchmark contract, not a display detail.", [], "editorial");
  state.aside.innerHTML = renderCard(
    "Objective Quick Nav",
    `<div class="chip-row">${payload.explainers.map((explainer) => `<a class="selector-chip" href="#${escapeHtml(explainer.objective_function)}">${escapeHtml(explainer.short_label)}</a>`).join("")}</div>`,
  );
  state.stage.innerHTML = `<div class="explainer-grid">${payload.explainers
    .map(
      (explainer) => `<article class="mini-card" id="${escapeHtml(explainer.objective_function)}"><div class="badge-row">${badge(explainer.short_label)}${badge(explainer.objective_function, true)}</div><h3>${escapeHtml(explainer.title)}</h3><p>${formatInlineCode(explainer.description)}</p><ul class="plain-list">${explainer.interpretation_notes.map((note) => `<li>${formatInlineCode(note)}</li>`).join("")}</ul><h4 style="margin-top:0.9rem">Related Families</h4><ul class="link-list">${explainer.related_routes.map((entry) => `<li><a href="${routeHref(entry.route_path)}">${escapeHtml(entry.label)}</a> <span class="meta-line">${escapeHtml(entry.instance_count)} instances · ${escapeHtml(entry.bks_count)} BKS</span></li>`).join("")}</ul></article>`,
    )
    .join("")}</div>`;
  setStatus(`Loaded ${payload.explainers.length} objective guides`);
}

function renderProject(payload) {
  setPage(payload.title, payload.subtitle, [], "project");
  const projectPages = (payload.related_pages || [])
    .map(
      (page) => `<article class="mini-card"><h3>${escapeHtml(page.title)}</h3><p>${escapeHtml(page.description)}</p><div class="inline-actions"><a class="button-link" href="${routeHref(page.route_path)}">Open page</a></div></article>`,
    )
    .join("");
  state.aside.innerHTML = [
    renderCard(
      "Project Record",
      `${renderStatGrid([
        ["Code", payload.anr_project_code],
        ["Project", payload.anr_project_title],
        ["Source", { html: `<a class="mini-link" href="${safeExternalHref(payload.anr_project_url)}" target="_blank" rel="noopener">ANR official page</a>` }],
      ])}`,
    ),
    renderCard(
      "Repos and Related links",
      `${renderStatGrid([
        ["Source", { html: renderGithubMiniLink("ANR-MAMUT/MAMUT-routing", "https://github.com/ANR-MAMUT/MAMUT-routing") }],
        ["mamut-routing-lib", { html: renderGithubMiniLink("ANR-MAMUT/MAMUT-routing-lib", "https://github.com/ANR-MAMUT/MAMUT-routing-lib") }],
        ["Organization", { html: renderGithubMiniLink("ANR-MAMUT", "https://github.com/ANR-MAMUT") }],
      ])}`,
    ),
  ].join("");

  const factCards = (payload.facts || [])
    .map((fact) => {
      const value = fact.href
        ? `<a class="mini-link" href="${safeExternalHref(fact.href)}" target="_blank" rel="noopener">${escapeHtml(fact.value)}</a>`
        : escapeHtml(fact.value);
      return `<article class="project-fact"><span>${escapeHtml(fact.label)}</span><strong>${value}</strong></article>`;
    })
    .join("");
  const participantLogos = PROJECT_PARTICIPANT_LOGOS
    .map(
      (logo) => `<a class="project-logo-card${logo.wide ? " project-logo-card-wide" : ""}" href="${safeExternalHref(logo.href)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(logo.label)} (opens in a new tab)">
        <img src="${siteAssetHref(logo.src)}" alt="${escapeHtml(logo.label)} logo" loading="lazy" />
        <span class="project-logo-caption">${escapeHtml(logo.label)}</span>
      </a>`,
    )
    .join("");

  state.stage.innerHTML = `
    <div class="project-page">
      <section class="mini-card project-lead">
        <div class="project-lead-header">
          <img class="project-lead-logo" src="${siteAssetHref(MAMUT_PROJECT_LOGO_PATH)}" alt="MAMUT project logo" />
          <div>
            <div class="badge-row">${badge(payload.anr_project_code)}${badge("ANR MAMUT", true)}</div>
            <h2>${escapeHtml(payload.anr_project_title)}</h2>
          </div>
        </div>
        <p>${escapeHtml(payload.anr_context)}</p>
      </section>
      <section class="mini-card">
        <h3>Project Pages</h3>
        ${projectPages ? `<div class="family-grid">${projectPages}</div>` : `<div class="empty-state">No project sub-pages are published yet.</div>`}
      </section>
      <section class="mini-card project-logo-panel">
        <h3>Participants</h3>
        <div class="project-logo-grid">${participantLogos}</div>
      </section>
      <section class="project-fact-grid">${factCards}</section>
    </div>`;
  setStatus(`Loaded ${payload.anr_project_code}`);
}

function renderProjectTextPage(payload) {
  setPage(payload.title, payload.subtitle, payload.breadcrumbs || [], "project");
  state.aside.innerHTML = [
    renderCard(
      "Project",
      `<div class="inline-actions"><a class="button-link primary" href="${routeHref(payload.project_route_path || "/project/")}">Back to Project</a></div>`,
    ),
    renderCard(
      "Snapshot",
      renderStatGrid([
        ["Snapshot", payload.snapshot?.snapshot_id || "n/a"],
        ["Generated", payload.generated_at || "n/a"],
      ]),
    ),
    renderCard(
      "Source",
      `<div class="inline-actions"><a class="mini-link" href="https://github.com/ANR-MAMUT/MAMUT-routing" target="_blank" rel="noopener">GitHub repository</a></div>`,
    ),
  ].join("");
  state.stage.innerHTML = `<article class="context-prose">${renderMarkdownBlocks(payload.markdown)}</article>`;
  setStatus(`Loaded ${payload.title}`);
}

function renderUnknownPayload(payload) {
  setPage(payload.payload_kind || "Unknown", "No renderer is registered for this payload yet.", [], "editorial");
  state.aside.innerHTML = renderCard("Payload Kind", `<p class="mono-block">${escapeHtml(payload.payload_kind || 'unknown')}</p>`);
  state.stage.innerHTML = `<pre class="mono-block">${escapeHtml(JSON.stringify(payload, null, 2))}</pre>`;
  setStatus("Rendered fallback view");
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const switchInput = document.getElementById("themeSwitch");
  if (switchInput) {
    switchInput.checked = theme === "dark";
  }
  localStorage.setItem("mamut-theme", theme);
}

function setupThemeToggle() {
  // The initial theme is applied by the inline bootstrap script in the HTML
  // <head> (see site_webapp.py:THEME_INIT_SCRIPT) so that the first paint is
  // already correct. Here we only sync the sun/moon pill to the resolved value
  // and wire the click handler; the active side is styled from html[data-theme].
  const currentTheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const switchInput = document.getElementById("themeSwitch");
  if (!switchInput) {
    return;
  }
  switchInput.checked = currentTheme === "dark";
  switchInput.addEventListener("change", (event) => {
    applyTheme(event.target.checked ? "dark" : "light");
  });
}

async function renderPayloadPage() {
  const payload = state.routePath === "/benchmarks/"
    ? await fetchBenchmarkCatalogManifest()
    : await fetchJson(payloadUrlForRoute(state.routePath));
  switch (payload.payload_kind) {
    case "home_page":
      await renderHome(payload);
      break;
    case "benchmarks_index":
      await renderBenchmarksIndex(payload);
      break;
    case "problem_index":
    case "family_index":
    case "variant_index":
    case "place_index":
    case "size_index":
    case "subset_index":
      if (payload.payload_kind === "problem_index") {
        renderProblemIndex(payload);
      } else {
        renderCatalogIndex(payload);
      }
      break;
    case "instance_page":
      await renderInstancePage(payload);
      break;
    case "site_history":
      renderHistoryLedger(payload);
      break;
    case "history_detail":
      renderHistoryDetail(payload);
      break;
    case "project_page":
      renderProject(payload);
      break;
    case "project_text_page":
      renderProjectTextPage(payload);
      break;
    case "objectives_page":
      renderObjectives(payload);
      break;
    case "family_context_page":
      renderFamilyContext(payload);
      break;
    default:
      renderUnknownPayload(payload);
  }
}

async function init() {
  setupThemeToggle();
  setupCatalogClaimTooltips();
  try {
    await renderPayloadPage();
  } catch (error) {
    setPage("Unable to load page", "The static shell could not hydrate this route.", [], "editorial");
    state.aside.innerHTML = renderCard("Error", `<p>${escapeHtml(error.message)}</p>`);
    state.stage.innerHTML = `<pre class="mono-block">${escapeHtml(String(error.stack || error.message || error))}</pre>`;
    setStatus("Load failed");
  }
}


// ---------------------------------------------------------------------------
// Classic CVRPLIB .vrp export: a client-side mirror of mamut_routing_lib.cvrplib.
// The bytes must equal the Python writer's (docs/reports/2026-09-02-cvrplib-vrp-
// export-contract.md); tests/test_site_assets_vrp_export.py checks it under node.
// The site is fully static, so the file is assembled in the browser from the
// published .vrp.json and, for shortest/fastest collection instances, from the
// sha256-pinned distances sidecar.
// ---------------------------------------------------------------------------

const VRP_DEFAULT_COST_DECIMALS = 3;
const VRP_COORDINATE_DECIMALS = 6;
const VRP_FAMILIES_WITH_FLEET_IN_COMMENT = new Set(["Mamut2026"]);

function vrpIsIntegral(value) {
  return Number.isFinite(value) && Number.isInteger(value);
}

function vrpFormatFloat(value) {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function vrpVectorFormatter(values, decimals) {
  if (decimals !== null && decimals !== undefined) {
    return (value) => Number(value).toFixed(decimals);
  }
  if (values.every((value) => vrpIsIntegral(Number(value)))) {
    return (value) => String(Math.trunc(Number(value)));
  }
  return (value) => vrpFormatFloat(Number(value));
}

function vrpCoordinateFormatter(coordinates) {
  const flat = [];
  for (const point of coordinates) {
    flat.push(Number(point[0]), Number(point[1]));
  }
  if (flat.every((value) => vrpIsIntegral(value))) {
    return (value) => String(Math.trunc(Number(value)));
  }
  return (value) => Number(value).toFixed(VRP_COORDINATE_DECIMALS);
}

function vrpEuclideanArcCosts(coordinates, decimals) {
  const points = coordinates.map((point) => [Number(point[0]), Number(point[1])]);
  return points.map(([ax, ay], i) =>
    points.map(([bx, by], j) => (i === j ? 0 : Number(Math.hypot(bx - ax, by - ay).toFixed(decimals)))),
  );
}

function vrpMetadataValue(instance, key) {
  const metadata = instance?.metadata;
  return metadata && typeof metadata === "object" ? metadata[key] : undefined;
}

function vrpIsCollection(instance) {
  return Boolean(instance?.arc_costs_source);
}

function vrpIsVrptw(instance) {
  return Array.isArray(instance?.time_windows);
}

function vrpMetricVariant(instance) {
  const value = instance?.metric_variant ?? vrpMetadataValue(instance, "metric_variant");
  return value === "fastest" || value === "shortest" || value === "euclidean" ? value : null;
}

function vrpCollectionDecimals(instance) {
  if (!vrpIsCollection(instance)) {
    return null;
  }
  const source = instance.arc_costs_source;
  if (source.model === "euclidean") {
    return Number.isInteger(source.decimals) ? source.decimals : VRP_DEFAULT_COST_DECIMALS;
  }
  return VRP_DEFAULT_COST_DECIMALS;
}

function vrpComment(instance, edgeWeightType) {
  const benchmark = String(instance.benchmark_name);
  let comment;
  if (vrpIsCollection(instance)) {
    const city = vrpMetadataValue(instance, "city") || vrpMetadataValue(instance, "place_slug") || "unknown";
    const head = `${benchmark} ${instance.metric_variant} metric; city ${city}; `;
    let fleet = "";
    const fleetLb = vrpMetadataValue(instance, "num_vehicles_lb");
    if (VRP_FAMILIES_WITH_FLEET_IN_COMMENT.has(benchmark) && fleetLb !== null && fleetLb !== undefined) {
      fleet = `No of trucks: ${Math.trunc(Number(fleetLb))} (lower bound, fleet not fixed); `;
    }
    comment = `${head}${fleet}3-decimal seconds/meters; ENU ref in ${instance.instance_name}.vrp.json`;
    const twSet = vrpMetadataValue(instance, "tw_set");
    const twName = twSet && typeof twSet === "object" ? twSet.name : null;
    if (twName) {
      comment = `${comment}; time windows set ${twName}`;
    }
  } else {
    const authors = vrpMetadataValue(instance, "authors");
    const parts = [`${benchmark} ${instance.instance_name}`];
    if (authors) {
      parts.push(`authors: ${authors}`);
    }
    parts.push("converted from MAMUT-routing .vrp.json");
    comment = parts.join("; ");
  }
  if (edgeWeightType === "EUC_2D") {
    comment = `${comment}; EUC_2D: costs are TSPLIB nint distances, not the published costs`;
  }
  return comment;
}

function instanceToVrpText(instance, arcCosts, options = {}) {
  const edgeWeightType = options.edgeWeightType || "EXPLICIT";
  const decimals = options.decimals ?? null;
  const explicit = edgeWeightType === "EXPLICIT";
  const coordinates = instance.coordinates;
  const dimension = coordinates.length;
  const vrptw = vrpIsVrptw(instance);
  if (explicit && !Array.isArray(arcCosts)) {
    throw new Error("EXPLICIT edge weights need the arc-cost matrix.");
  }
  const lines = [`NAME : ${instance.instance_name}`];
  const comment = options.comment ?? vrpComment(instance, edgeWeightType);
  if (comment) {
    lines.push(`COMMENT : ${comment}`);
  }
  lines.push(`TYPE : ${vrptw ? "CVRPTW" : "CVRP"}`, `DIMENSION : ${dimension}`);
  if (instance.num_vehicles !== null && instance.num_vehicles !== undefined) {
    lines.push(`VEHICLES : ${Math.trunc(Number(instance.num_vehicles))}`);
  }
  lines.push(`EDGE_WEIGHT_TYPE : ${edgeWeightType}`);
  if (explicit) {
    lines.push("EDGE_WEIGHT_FORMAT : FULL_MATRIX");
  }
  lines.push(`CAPACITY : ${Math.trunc(Number(instance.vehicle_capacity))}`);
  if (explicit) {
    const flat = [];
    for (const row of arcCosts) {
      for (const value of row) {
        flat.push(value);
      }
    }
    const formatCost = vrpVectorFormatter(flat, decimals);
    lines.push("EDGE_WEIGHT_SECTION");
    for (const row of arcCosts) {
      lines.push(row.map(formatCost).join(" "));
    }
  }
  const formatCoord = vrpCoordinateFormatter(coordinates);
  lines.push("NODE_COORD_SECTION");
  coordinates.forEach((point, index) => {
    lines.push(`${index + 1} ${formatCoord(point[0])} ${formatCoord(point[1])}`);
  });
  const formatDemand = vrpVectorFormatter(instance.demands);
  lines.push("DEMAND_SECTION");
  instance.demands.forEach((demand, index) => {
    lines.push(`${index + 1} ${formatDemand(demand)}`);
  });
  if (vrptw) {
    const bounds = [];
    for (const window of instance.time_windows) {
      bounds.push(window[0], window[1]);
    }
    const formatTw = vrpVectorFormatter(bounds);
    lines.push("TIME_WINDOW_SECTION");
    instance.time_windows.forEach((window, index) => {
      lines.push(`${index + 1} ${formatTw(window[0])} ${formatTw(window[1])}`);
    });
    const formatService = vrpVectorFormatter(instance.service_times);
    lines.push("SERVICE_TIME_SECTION");
    instance.service_times.forEach((service, index) => {
      lines.push(`${index + 1} ${formatService(service)}`);
    });
  }
  lines.push("DEPOT_SECTION", String(Math.trunc(Number(instance.depot ?? 0)) + 1), "-1", "EOF", "");
  return lines.join("\n");
}

function instanceToSolomonText(instance) {
  const coordinates = instance.coordinates;
  const dimension = coordinates.length;
  if (Math.trunc(Number(instance.depot ?? 0)) !== 0) {
    throw new Error("The Solomon format expects the depot at index 0.");
  }
  const fleet = instance.num_vehicles !== null && instance.num_vehicles !== undefined
    ? Math.trunc(Number(instance.num_vehicles))
    : dimension - 1;
  const formatCoord = vrpCoordinateFormatter(coordinates);
  const formatDemand = vrpVectorFormatter(instance.demands);
  const bounds = [];
  for (const window of instance.time_windows) {
    bounds.push(window[0], window[1]);
  }
  const formatTw = vrpVectorFormatter(bounds);
  const formatService = vrpVectorFormatter(instance.service_times);
  const lines = [
    instance.instance_name,
    "",
    "VEHICLE",
    "NUMBER     CAPACITY",
    `${String(fleet).padStart(6)}       ${Math.trunc(Number(instance.vehicle_capacity))}`,
    "",
    "CUSTOMER",
    "CUST NO.  XCOORD.   YCOORD.    DEMAND   READY TIME  DUE DATE   SERVICE   TIME",
    "",
  ];
  for (let index = 0; index < dimension; index += 1) {
    const point = coordinates[index];
    const window = instance.time_windows[index];
    lines.push(
      `${String(index).padStart(5)} ${formatCoord(point[0]).padStart(10)} ${formatCoord(point[1]).padStart(10)} `
        + `${formatDemand(instance.demands[index]).padStart(10)} ${formatTw(window[0]).padStart(10)} `
        + `${formatTw(window[1]).padStart(10)} ${formatService(instance.service_times[index]).padStart(10)}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function vrpExportKinds(instance, coordinateExports = false) {
  if (!instance || instance.td) {
    return [];
  }
  const kinds = [
    { kind: "explicit", label: ".vrp ↓", title: "Classic CVRPLIB .vrp with the explicit full matrix (the published costs)" },
  ];
  // Coordinates-only formats only when the build found that the coordinates
  // reproduce the published costs (not Dimacs2021, whose costs are floor(10 * d)).
  if (coordinateExports === true && vrpMetricVariant(instance) === "euclidean") {
    kinds.push({
      kind: "euc2d",
      label: ".vrp EUC_2D ↓",
      title: "Coordinates only: TSPLIB readers use nint(euclidean) distances, not the published costs",
    });
    if (vrpIsVrptw(instance)) {
      kinds.push({ kind: "solomon", label: "Solomon .txt ↓", title: "Solomon / Gehring-Homberger layout (coordinates only)" });
    }
  }
  return kinds;
}

function vrpExportFilename(vrpJsonPath, kind) {
  const stem = String(vrpJsonPath || "instance").split("/").pop().replace(/\.vrp\.json$/i, "").replace(/\.json$/i, "");
  return `${stem}${kind === "solomon" ? ".txt" : ".vrp"}`;
}

function renderVrpExportChips(instance, links, options = {}) {
  const kinds = vrpExportKinds(instance, links.coordinateExports === true);
  if (!kinds.length) {
    return "";
  }
  const attrs = [
    `data-vrp-json="${escapeHtml(links.vrpJsonPath || "")}"`,
    `data-vrp-distances="${escapeHtml(links.distancesPath || "")}"`,
    `data-vrp-sha256="${escapeHtml(links.distancesSha256 || "")}"`,
    `data-vrp-coordinates="${links.coordinateExports === true ? "1" : ""}"`,
  ].join(" ");
  const chips = kinds.map(
    (entry) => `<button type="button" class="download-chip" data-vrp-export="${entry.kind}" ${attrs} title="${escapeHtml(entry.title)}">${escapeHtml(entry.label)}</button>`,
  );
  return options.asListItems ? chips.map((chip) => `<li>${chip}</li>`).join("") : chips.join("");
}

async function fetchDistancesSidecar(href, expectedSha256, instance) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This browser cannot decompress the gzipped distances sidecar (DecompressionStream unavailable).");
  }
  const response = await fetch(href);
  if (!response.ok) {
    throw new Error(`Cannot fetch the distances sidecar (${response.status}).`);
  }
  const bytes = new Uint8Array(
    await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(),
  );
  if (expectedSha256 && globalThis.crypto?.subtle) {
    const digest = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    if (digest !== expectedSha256) {
      throw new Error("The distances sidecar does not match the sha256 pinned by the instance.");
    }
  }
  const sidecar = JSON.parse(new TextDecoder().decode(bytes));
  if (sidecar.format !== "mamut-distances") {
    throw new Error("Unexpected distances sidecar format.");
  }
  if (Number(sidecar.num_customers) !== Number(instance.num_customers) || sidecar.metric !== instance.metric_variant) {
    throw new Error("The distances sidecar does not describe this instance.");
  }
  return sidecar.values;
}

async function buildInstanceVrpExport(links, kind) {
  const instance = await fetchJsonMemo(links.vrpJsonHref);
  if (!instance || instance.td) {
    throw new Error("Time-dependent instances have no static matrix; there is no classic .vrp for them.");
  }
  const filename = vrpExportFilename(links.vrpJsonPath, kind);
  const coordinatesOnly = kind === "solomon" || kind === "euc2d";
  if (coordinatesOnly && links.coordinateExports !== true) {
    throw new Error(
      "The coordinates of this instance do not reproduce its published costs (e.g. Dimacs2021 costs are floor(10 * d)); use the explicit .vrp.",
    );
  }
  if (kind === "solomon") {
    if (!vrpIsVrptw(instance)) {
      throw new Error("The Solomon format is VRPTW-only.");
    }
    return { filename, text: instanceToSolomonText(instance) };
  }
  const edgeWeightType = kind === "euc2d" ? "EUC_2D" : "EXPLICIT";
  let arcCosts = null;
  let decimals = null;
  if (edgeWeightType === "EUC_2D") {
    // Coordinates only: no matrix to resolve.
  } else if (vrpIsCollection(instance)) {
    decimals = vrpCollectionDecimals(instance);
    if (instance.arc_costs_source.model === "euclidean") {
      arcCosts = vrpEuclideanArcCosts(instance.coordinates, decimals);
    } else {
      if (!links.distancesHref) {
        throw new Error("The distances sidecar of this instance is not published; run `mamut-routing export vrp` on a local checkout.");
      }
      arcCosts = await fetchDistancesSidecar(links.distancesHref, links.distancesSha256, instance);
    }
  } else {
    arcCosts = instance.arc_costs;
  }
  return { filename, text: instanceToVrpText(instance, arcCosts, { edgeWeightType, decimals }) };
}

function downloadTextFile(filename, text, type = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function reportVrpExportStatus(message) {
  if (state.status) {
    setStatus(message);
  }
}

async function handleVrpExportClick(button) {
  const kind = button.dataset.vrpExport;
  const vrpJsonPath = button.dataset.vrpJson;
  const distancesPath = button.dataset.vrpDistances || null;
  const links = {
    vrpJsonPath,
    vrpJsonHref: artifactHref(vrpJsonPath),
    distancesHref: distancesPath ? artifactHref(distancesPath) : null,
    distancesSha256: button.dataset.vrpSha256 || null,
    coordinateExports: button.dataset.vrpCoordinates === "1",
  };
  button.disabled = true;
  reportVrpExportStatus(`Preparing ${vrpExportFilename(vrpJsonPath, kind)}…`);
  try {
    const { filename, text } = await buildInstanceVrpExport(links, kind);
    downloadTextFile(filename, text);
    reportVrpExportStatus(`Downloaded ${filename}`);
  } catch (error) {
    console.warn("CVRPLIB export failed", error);
    reportVrpExportStatus(`Export failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-vrp-export]") : null;
    if (!button) {
      return;
    }
    event.preventDefault();
    void handleVrpExportClick(button);
  });
}

export {
  artifactHref,
  buildInstanceVrpExport,
  catalogCostSortAvailable,
  catalogGeometryValue,
  catalogSortOptions,
  compareCatalogItems,
  bindFilterControls,
  displayedCost,
  evaluationStatRows,
  parseSizeRange,
  placeLabel,
  renderChoiceFilter,
  renderRangeFilter,
  sizeRangeMatches,
  escapeHtml,
  optimalityStatRows,
  fetchJson,
  fetchBenchmarkCatalogManifest,
  fetchBenchmarkCatalogShard,
  fetchGeometryMetaMemo,
  fetchRouteGeometryMetaMemo,
  fetchWorkbenchPayloadForRoute,
  instanceToSolomonText,
  instanceToVrpText,
  normalizeRoute,
  normalizeCatalogSort,
  normalizeSortDirection,
  projectEnuInstanceCoordinates,
  withPlanarDisplayFrame,
  payloadSidecarHref,
  relativeFromCurrent,
  renderVrpExportChips,
  resolvePreviewGeometry,
  routeHref,
  setupThemeToggle,
  usesRoadMetric,
  vrpExportKinds,
};

if (!window.__PAPER7_SITE_NO_BOOTSTRAP__) {
  void init();
}
