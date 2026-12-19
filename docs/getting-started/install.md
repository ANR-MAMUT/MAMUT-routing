# 2. Install the Python stack

Library 0.13.0 reads edition `r1` of `mamut-routing/0.1`. The September 2026 problem-first snapshot uses library 0.12.0 in a separate environment. [Read the historical snapshot](browse-and-download.md#read-the-september-2026-snapshot)

=== "Edition r1 library"

    ```bash
    python -m pip install 'mamut-routing-lib[cli]==0.13.0'
    mamut-routing --version
    ```

    Add the `pyvrp` extra for the static solver. The default Linux x86-64 wheels support CPython 3.11 through 3.14. Source builds use a C++20 compiler, Boost headers and GMP development files. [Library installation and reference-only build](../developer-guide/packages/mamut-routing-lib.md#exact-route-evaluation-on-v013)

=== "Generation tools and Kayros"

    The family-first generation and materialization commands use the tools revision pinned in the collection checkout below. PyPI tools 0.6.0 retain their original CLI, including `mamut-tools solve --time-limit`. These commands and both route checkers work without Kayros. For time-dependent instances, install the released solver in a separate environment. The optional Kayros extra in this checkout still builds an earlier development revision. [Tools installation with Kayros](../developer-guide/packages/mamut-routing-tools.md#optional-kayros-solver)

=== "Read edition r1 (checkout)"

    ```bash
    git clone https://github.com/ANR-MAMUT/MAMUT-routing.git
    cd MAMUT-routing
    git -c url.https://github.com/.insteadOf=git@github.com: submodule update --init --recursive MAMUT-routing-lib MAMUT-routing-tools
    git -c url.https://github.com/.insteadOf=git@github.com: submodule update --init benchmarks/Dimacs2021 benchmarks/Dabia2013
    uv sync --locked --python 3.12
    uv run mamut-routing --version
    uv run mamut-tools --version
    ```

    The native library build requires a C++20 compiler, Boost headers and GMP development files. Initialize further families with the same submodule command. The tutorials using Sintef2008 require `benchmarks/Sintef2008`. [Replay an edition result](../benchmarks/formats/edition-r1.md)

    To reproduce the development build in the checkout on Linux x86-64, install a C++23 compiler, Boost.Graph and the GMP development files. From the repository root, build the pinned library wheel for the interpreter that will build Kayros, then enable the tools extra in the workspace.

    ```bash
    wheelhouse=$(mktemp -d)
    uv build --python 3.12 --wheel --out-dir "$wheelhouse" MAMUT-routing-lib
    UV_FIND_LINKS="$wheelhouse" uv sync --locked --python 3.12 --all-packages --extra kayros
    .venv/bin/mamut-tools solve benchmarks/Dabia2013/TDVRPTW/n=25/C101.vrp.json --solver kayros --time-limit-s 2 --seed 1
    ```

    The tutorials that follow assume this checkout (`uv run ...`); with a pip install, drop the `uv run` prefix and
    point `--benchmarks-dir` at your data.

Environment variables you may want: `MAMUT_ROUTING_BENCHMARKS_ROOT` (default `--benchmarks-dir` of the CLI and
default root of the library), `MAMUT_TOOLS_WORKSPACE` (where the tools keep OSM extracts, instances and jobs). Full
list in the [reference](../reference/environment-variables.md). Next:
[Load an instance and check a solution](load-and-check.md).

## Install Kayros 2.0.0 separately

On Linux x86-64, use a fresh Python 3.12 environment for the published solver. The collection lock and the optional solver extra in the tools checkout retain the development build.

```bash
python3.12 -m venv .venv-kayros
. .venv-kayros/bin/activate
python -m pip install kayros==2.0.0
python -c 'from importlib.metadata import version; print(version("kayros"), version("mamut-routing-lib"))'
```

The version check should print `2.0.0 0.13.0`. See the [Kayros examples](https://github.com/0nyr/kayros/blob/v2.0.0/README.md) for heuristic and exact solves.

## Replay a Duration certificate

Open the Duration BKS JSON linked from an instance page. When it carries an optimality claim, resolve `metadata.optimality.evidence.path` from the root of that benchmark family. Check the SHA-256 digest of the receipt against `metadata.optimality.evidence.sha256`. The receipt identifies the campaign revision, the solver budgets and the verified ledger. A family archive holds the ledgers for that edition.

Build the standalone verifier from the [release source](https://github.com/0nyr/kayros/tree/v2.0.0) in the environment above. The build requires a C++23 compiler, Boost and the GMP development files.

```bash
git clone --branch v2.0.0 --depth 1 https://github.com/0nyr/kayros.git
python -m pip install 'cmake>=3.26' 'pybind11>=2.13'
cmake -S kayros -B build-verify -DCMAKE_BUILD_TYPE=Release -DKAYROS_WITH_LERA=OFF \
  -DPython_EXECUTABLE="$(command -v python)" \
  -Dpybind11_DIR="$(python -m pybind11 --cmakedir)" \
  -DMAMUTRouting_DIR="$(python -m mamut_routing_lib.cmake)"
cmake --build build-verify --target kayros_ledger_verify
```

For example, from a collection checkout with the Dabia2013 family initialized, use Bash, jq, curl and GNU tar to retrieve one ledger. The download includes the whole family archive.

```bash
set -euo pipefail
family=benchmarks/Dabia2013
bks="$family/TDVRPTW/n=25/C101.bks.Duration.json"
receipt="$family/$(jq -er '.metadata.optimality.evidence.path' "$bks")"
printf '%s  %s\n' "$(jq -er '.metadata.optimality.evidence.sha256' "$bks")" "$receipt" | sha256sum -c -
tmp=$(mktemp -d)
curl -fL "$(jq -er '.archive.url' "$receipt")" -o "$tmp/family.tar.gz"
printf '%s  %s\n' "$(jq -er '.archive.sha256' "$receipt")" "$tmp/family.tar.gz" | sha256sum -c -
tar -xzOf "$tmp/family.tar.gz" -- "$(jq -er '.member' "$receipt")" > "$tmp/proof.ledger"
printf '%s  %s\n' "$(jq -er '.proof_sha256' "$receipt")" "$tmp/proof.ledger" | sha256sum -c -
build-verify/cpp/exact/kayros_ledger_verify "$tmp/proof.ledger"
```

The verifier reads the instance in the ledger. Match its input to the family edition and compare the rational objective with `metadata.standard.authoritative_cost`. Two exact costs can have the same displayed value. When a different witness ties the incumbent exactly, the family retains the incumbent routes and attribution. The receipt gives both route digests.
