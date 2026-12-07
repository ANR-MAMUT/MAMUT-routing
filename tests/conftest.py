"""Suite-wide guards.

The frontend asset tests run the published JavaScript under node and skip when
node is missing, which suits a machine that only works on the Python side. On
continuous integration a skip would read as a pass while most of the frontend
goes untested, so there a missing node stops the run.
"""

from __future__ import annotations

import os
import shutil

import pytest


def pytest_sessionstart(session: pytest.Session) -> None:
    if os.environ.get("CI") and shutil.which("node") is None:
        raise pytest.UsageError("node is required on CI: without it the frontend asset tests are skipped, not run")
