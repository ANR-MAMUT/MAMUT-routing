"""A small window narrows the panels without forgetting the widths the user chose.

Resizing the window below the width the panels needed used to clamp both panel
widths and save the clamped values, so they stayed small after the window grew
back. The layout controller now keeps the chosen widths and clamps only what it
paints. Both copies of the controller (the published workbench's and the local
GUI's) are run under node against a stub window.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
COPIES = {
    "site": ROOT / "src" / "mamut_routing_publish" / "site_assets" / "layout.js",
    "gui": ROOT / "MAMUT-routing-tools" / "src" / "mamut_routing_tools" / "gui" / "static" / "layout.js",
}

HARNESS = r"""
const fs = require("fs");
const store = new Map();
let writes = 0;
const listeners = {};
const window = {
  innerWidth: 1440,
  // Writes by the controller are counted apart from the ones the harness makes to set up a case.
  localStorage: { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => { writes += 1; store.set(key, value); } },
  addEventListener: (type, handler) => { (listeners[type] ||= []).push(handler); },
  requestAnimationFrame: (callback) => callback(),
  setTimeout: (callback) => { callback(); return 0; },
  clearTimeout: () => {},
};
const painted = {};
// One splitter, enough to receive the keyboard handler.
const splitterHandlers = {};
const splitter = { dataset: { splitter: "left" }, setAttribute: () => {}, addEventListener: (type, handler) => { splitterHandlers[type] = handler; } };
const stage = {
  style: { setProperty: (name, value) => { painted[name] = value; } },
  dataset: {},
  querySelectorAll: (selector) => (selector === "[data-splitter]" ? [splitter] : []),
  dispatchEvent: () => {},
};
const press = (key) => splitterHandlers.keydown({ key, shiftKey: false, preventDefault: () => {} });
new Function("window", fs.readFileSync(process.argv[1], "utf8"))(window);
const layout = window.MamutLayout;
const resizeTo = (width) => { window.innerWidth = width; (listeners.resize || []).forEach((handler) => handler()); };
const widths = () => [painted["--wb-left-panel-width"], painted["--wb-right-panel-width"]];
const saved = () => JSON.parse(store.get(layout.STORAGE_KEY) || "null");
const out = {};

// Widths chosen in a wide window.
store.set(layout.STORAGE_KEY, JSON.stringify({ leftWidth: 414, rightWidth: 373 }));
const controller = layout.initLayout({ stage });
out.wide = widths();
const writesBefore = writes;
resizeTo(820);
out.narrow = widths();
out.savedWhileNarrow = saved();
out.writesWhileNarrow = writes - writesBefore;
resizeTo(1440);
out.wideAgain = widths();
out.stateAfter = [controller.state.leftWidth, controller.state.rightWidth];

// The keyboard: a grow step the window does not allow changes nothing, a shrink step is a choice.
resizeTo(1010);
out.atLimit = widths();
press("ArrowRight");
out.growAtLimit = { painted: widths(), saved: saved() };
resizeTo(1440);
out.afterGrowAtLimit = widths();
press("ArrowLeft");
out.shrinkStep = { painted: widths(), saved: saved().leftWidth };
controller.setWidth("left", 414);

// A gesture in the small window is a choice, and is saved as made.
resizeTo(820);
const writesBeforeGesture = writes;
controller.setWidth("left", 300);
out.gesture = { painted: widths(), saved: saved(), writes: writes - writesBeforeGesture };
controller.setCollapsed("right", true);
out.collapsed = { painted: widths(), saved: saved() };

// A page opened in a small window paints narrow panels and keeps the stored widths.
store.set(layout.STORAGE_KEY, JSON.stringify({ leftWidth: 500, rightWidth: 480 }));
window.innerWidth = 900;
const opened = layout.readState(layout.STORAGE_KEY, {});
layout.applyState(stage, opened);
out.openedNarrow = { state: [opened.leftWidth, opened.rightWidth], painted: widths() };
console.log(JSON.stringify(out));
"""

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
# The GUI's copy lives in a submodule: without it that copy is skipped, as in test_shared_frontend_assets.
PRESENT = [
    pytest.param(name, marks=pytest.mark.skipif(not path.is_file(), reason=f"{path} is not checked out"))
    for name, path in sorted(COPIES.items())
]


@node
@pytest.mark.parametrize("copy", PRESENT)
def test_a_small_window_narrows_the_panels_without_saving_it(copy: str) -> None:
    result = subprocess.run(["node", "-e", HARNESS, str(COPIES[copy])], capture_output=True, text=True, encoding="utf-8", check=True)
    out = json.loads(result.stdout)

    assert out["wide"] == ["414px", "373px"]
    # 40% of an 820 px window is 328 px: that is what is drawn, and nothing is written.
    assert out["narrow"] == ["328px", "328px"]
    assert out["savedWhileNarrow"] == {"leftWidth": 414, "rightWidth": 373}
    assert out["writesWhileNarrow"] == 0
    # The window grows back and so do the panels.
    assert out["wideAgain"] == ["414px", "373px"] and out["stateAfter"] == [414, 373]

    # At 1010 px the limit is 404 px. Pressing "grow" there used to save 404 over the chosen 414.
    assert out["atLimit"] == ["404px", "373px"]
    assert out["growAtLimit"] == {"painted": ["404px", "373px"], "saved": {"leftWidth": 414, "rightWidth": 373}}
    assert out["afterGrowAtLimit"] == ["414px", "373px"]
    assert out["shrinkStep"] == {"painted": ["398px", "373px"], "saved": 398}

    # Dragging a splitter in the small window saves that width, and leaves the other panel's alone.
    assert out["gesture"]["painted"] == ["300px", "328px"]
    assert out["gesture"]["saved"]["leftWidth"] == 300 and out["gesture"]["saved"]["rightWidth"] == 373
    # The write counter sees the controller's writes, so a resize writing anything would show up above.
    assert out["gesture"]["writes"] == 1
    # So does collapsing a panel: the other panel's chosen width is not replaced by its narrowed one.
    assert out["collapsed"]["painted"] == ["300px", "44px"]
    assert out["collapsed"]["saved"] == {"leftWidth": 300, "rightWidth": 373, "leftCollapsed": False, "rightCollapsed": True}

    assert out["openedNarrow"] == {"state": [500, 480], "painted": ["360px", "360px"]}


def test_both_copies_share_the_resize_rule() -> None:
    for path in COPIES.values():
        if not path.is_file():
            continue
        source = path.read_text(encoding="utf-8")
        resize = source[source.index('global.addEventListener("resize"'):]
        resize = resize[:resize.index("});")]
        assert "applyState(stage, state);" in resize and "commit()" not in resize
