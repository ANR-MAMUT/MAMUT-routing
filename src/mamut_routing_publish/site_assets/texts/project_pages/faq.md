# FAQ

This page collects short answers to common questions about contributing benchmark material and comparing MAMUT-routing conventions with other VRPTW sources.

## What is `binary64-exact-v1`, and why did the benchmark change?

`binary64-exact-v1` is the rule MAMUT-routing v0.13 uses to check and rank static routes. *Binary64* means IEEE 754 double precision. For example, an arc cost written as `0.1` becomes the nearest representable binary64 number, a fraction slightly larger than one tenth. *Exact* means that the checker uses that fraction throughout its time-window checks and cost sums. It compares solutions using the family's objective and records the exact cost as a fraction. In a Best-Known Solution (BKS) record, `metadata.standard.authoritative_cost` holds the certified fraction and `cost` gives its nearest binary64 value for display.

In v0.12, the static checker accumulated costs and checked arrival times in floating point, while the BKS store ranked routes by summing the shortest decimal spellings of the arc costs as exact fractions. Those rules can disagree. We adopted one interpretation so independent checkers can reproduce feasibility and agree on which solution is better, even when two totals look identical on screen. For the 25-customer Poryos2026 Hong Kong `fastest` CVRP instance, two four-vehicle solutions both display `9150.837` seconds. Their exact costs differ by `5 / 2^49` seconds.

Time-dependent routes use the companion profile `td-binary64-exact-v1`. Earlier checkers composed travel-time functions in floating point. In `td-fold/1`, rounding could move an arrival across a jump in travel time. Version 0.12 introduced `td-fold/2` to fix that case, but results still depended on the prescribed order of floating-point operations. The exact profile interprets the published arrival-function breakpoints as exact binary64 fractions and computes each route's minimum elapsed duration and the earliest depot departure that attains it. A solver claim of optimality records the profile under which the solver reported it.

## Why did instance generation and solving move out of the website?

The workbench used to run OSM city fetches, CVRP/VRPTW instance generation, and heuristic solving on the public server. These are compute-heavy, long-running jobs; hosting them publicly meant rate limits, timeouts, queueing, and abuse handling that made both the website and the tools worse. Since the project is in an active beta phase, we decoupled the two concerns: the website is now fully static and only visualizes the published benchmark data, while all generation and solving runs on your own machine with the [MAMUT-routing-tools](https://github.com/ANR-MAMUT/MAMUT-routing-tools) suite.

Local runs are faster (your CPU, no shared limits), work offline once a city extract is cached, support much larger instances than the public endpoints ever allowed, and write the generated files directly to your disk. The tools ship a command-line interface plus a local workbench GUI with the same generation flows the website tab used to host.

Quick start: install [uv](https://github.com/astral-sh/uv), then run `uvx --from mamut-routing-tools mamut-tools --help` (the suite is [published on PyPI](https://pypi.org/project/mamut-routing-tools/), so nothing needs to be cloned or installed). The public workbench no longer visualizes uploaded files. The local workbench GUI of the tools draws the instances you generate and the solutions you compute, with road-following routes.

## How to download and manipulate instances and BKS

The benchmark instances and their best-known solutions (BKS) can be retrieved in two complementary ways. Pick whichever fits your workflow best.

### Option A: Install `mamut-routing-lib` and use its CLI

Recommended for selective downloads, programmatic access, and scripting. The library is published on PyPI and ships an optional `mamut-routing` CLI backed by per-family release archives, so you only pull what you need (typically a few MB to a few hundred MB per family rather than the whole tree).

Install with pip or the [`uv`](https://github.com/astral-sh/uv) package manager. The `[cli]` extra adds the `mamut-routing` command-line interface:

```bash
pip install "mamut-routing-lib[cli]"
# or
uv add "mamut-routing-lib[cli]"
```

List, download, and verify benchmark archives from the published [GitHub release](https://github.com/ANR-MAMUT/MAMUT-routing/releases) feed:

```bash
# Get help on the CLI
mamut-routing --help
mamut-routing remote --help
mamut-routing <command> --help

# List archives available in the latest release directly from GitHub (requires network)
mamut-routing remote list

# Filter by problem-type and benchmark family
mamut-routing remote list --problem-type CVRP --benchmark-name Poryos2026

# Download and extract one or more archives into ./benchmarks
mamut-routing --benchmarks-dir ./benchmarks remote \
    fetch --problem-type CVRP --benchmark-name Poryos2026

# Verify local zip checksums against the remote manifest
mamut-routing --benchmarks-dir ./benchmarks remote verify
```

Once instances are on disk, list and load them locally:

```bash
# List local instances under ./benchmarks
mamut-routing --benchmarks-dir ./benchmarks list \
    --problem-type CVRP --benchmark-name Poryos2026

# Print only matching paths (useful for piping into other tools)
mamut-routing --benchmarks-dir ./benchmarks list \
    --problem-type CVRP --paths-only
```

From Python, the same instances can be discovered and loaded directly:

```python
from pathlib import Path
from mamut_routing_lib import discover_benchmark_instances, load_benchmark_instance

items = discover_benchmark_instances(benchmarks_root=Path("./benchmarks"))
instance = load_benchmark_instance("benchmarks/.../poryos-n100-9517368.vrp.json")
```

A `[pyvrp]` extra wires up the [PyVRP](https://github.com/PyVRP/PyVRP) HGS metaheuristic so the same CLI can also solve loaded instances. See the [MAMUT-routing-lib README](https://github.com/ANR-MAMUT/MAMUT-routing-lib) for the full reference.

### Option B: Add MAMUT-routing as a git submodule

Recommended when you want the **entire** benchmark tree available offline and pinned to a specific commit, for example to reference a frozen snapshot from a paper or experiment.

```bash
git submodule add https://github.com/ANR-MAMUT/MAMUT-routing.git external/MAMUT-routing
git submodule update --init --recursive
```

Heads-up: the full checkout is on the order of several gigabytes, dominated by VRPTW road-geometry sidecar files (`*.meta.json`). If you only need a single problem family or a subset of metric variants, `mamut-routing-lib`'s `remote fetch` command above will be much lighter.

### Option C: one instance as a classic CVRPLIB `.vrp` file

Solvers that do not read `.vrp.json` can take the classic TSPLIB-derived
CVRPLIB text instead. Every static instance (CVRP and VRPTW; not the
time-dependent families, which have no static matrix) can be downloaded in that
format directly from this site: select an instance in a catalog and use the
`.vrp ↓` chip of the inspector pane, or the *Artifacts* card of its record page.
The file is generated in your browser from the published `.vrp.json` (and, for
the `shortest`/`fastest` collection instances, from the sha256-pinned distances
sidecar), so no extra data is stored server-side.

The same writer ships in `mamut-routing-lib` for batches:

```bash
# One instance: writes <name>.vrp next to the source .vrp.json
mamut-routing export vrp path/to/instance.vrp.json

# A whole family, mirrored into an output directory
mamut-routing --benchmarks-dir ./benchmarks export vrp \
    --problem-type CVRP --benchmark-name Mamut2026 --output-dir ./vrp-out
```

The default is `EDGE_WEIGHT_TYPE : EXPLICIT` with the full matrix, so the
solver sees exactly the published costs (3-decimal floats for the collections,
integers for Dimacs/Ortec, full-precision floats for Sintef); VRPTW files use
`TYPE : CVRPTW` with `TIME_WINDOW_SECTION` and `SERVICE_TIME_SECTION`, the
dialect read by VRPLIB and PyVRP. Where the coordinates define the costs
(Sintef2008 and the euclidean collections) a coordinates-only `EUC_2D` variant
(and, for VRPTW, a Solomon `.txt`) is also offered: classic readers then
compute `nint(euclidean)` distances, which are **not** the published costs, so
BKS values do not transfer to that variant. Dimacs2021 is offered `EXPLICIT`
only: its integer costs are `trunc(10 × euclidean)`, which no coordinates-only
file reproduces. Node ids are 1-based, the depot is node 1.

## Contributions

`MAMUT-routing`, including its tooling, website, instance collection, and BKS collection, is open-source. Modifications, new benchmark instances, new problem classes, new objective functions, and other contributions are welcome.

Use the [GitHub repository](https://github.com/ANR-MAMUT/MAMUT-routing) to discuss or request changes, propose your help, fix issues, or upload new BKS files directly.

## CVRPLib, SINTEF, and DIMACS BKS

[CVRPLib](https://galgos.inf.puc-rio.br/cvrplib/en/instances) also lists Solomon and Gehring-Homberger VRPTW instances with BKS. These follow the [DIMACS](http://dimacs.rutgers.edu/) [VRPTW benchmark](http://dimacs.rutgers.edu/index.php/programs/challenge/vrp/vrptw/) convention: single-objective total-cost minimization over scaled, integerized Euclidean arc costs. They therefore share the contract of our `Dimacs2021` family. (An earlier version of this page incorrectly assumed CVRPLib used floating-point arc costs; thanks to [Leon Lan](https://github.com/PyVRP/PyVRP/discussions/1109) for the correction.)

That contract differs from the historic [SINTEF](https://www.sintef.no/en/) [VRPTW benchmark](https://www.sintef.no/projectweb/top/vrptw/), which uses double-precision floating-point arc costs and a hierarchical objective: first minimize the number of vehicles, then minimize travel cost. The DIMACS integerization changes the optimization landscape, so BKS values and routes are only comparable when the complete benchmark contract matches.

As a side note, there appears to be no well-known VRPTW benchmark family combining a mono-cost objective with SINTEF-style double-precision arc costs. This is understandable: floating-point arc costs are harder to compare exactly, since floating-point operations are non-associative. Providing such a contract combination is a possible future addition to the MAMUT-routing collection.
