"""Mouse and keyboard disclosure of the shared route animation speed slider."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

TRIPS_JS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "mamut-trips.js"

node = pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")


def _extract(name: str) -> str:
    found = re.search(rf"^  function {name}\(.*?^  \}}", TRIPS_JS.read_text(encoding="utf-8"), re.S | re.M)
    assert found, f"{name} not found in workbench.js"
    return found.group(0)


@node
def test_the_rate_button_reports_and_escape_closes_the_speed_slider() -> None:
    script = r"""
const assert = require("node:assert/strict");
const document = { activeElement: null };
const outside = { name: "outside" };
class El {
  constructor(name) { this.name = name; this.attrs = {}; this.dataset = {}; this.listeners = {}; this.parts = []; }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  send(type, event = {}) { (this.listeners[type] || []).forEach((listener) => listener(event)); }
  contains(node) { return node === this || this.parts.includes(node); }
}
const box = new El("box");
const rate = new El("rate");
const slider = new El("slider");
box.parts = [rate, slider];
// Focus moves as in a browser, with focusout (with the element that gains it) then focusin, both bubbling to the box.
const focus = (target) => {
  const previous = document.activeElement;
  if (box.contains(previous)) box.send("focusout", { relatedTarget: target });
  document.activeElement = target;
  if (box.contains(target)) box.send("focusin", { target });
};
rate.focus = () => focus(rate);
// A hidden element cannot take the focus, and the dismissed slider is hidden by the CSS.
slider.focus = () => { if (box.dataset.dismissed !== "true") focus(slider); };

""" + _extract("bindSpeedDisclosure") + r"""
bindSpeedDisclosure(box, rate, slider);
const snap = () => [rate.attrs["aria-expanded"], box.dataset.dismissed ?? null, document.activeElement?.name ?? null];
const escape = () => { let stopped = false; box.send("keydown", { key: "Escape", preventDefault() {}, stopPropagation() { stopped = true; } }); return stopped; };
const steps = [snap()];
rate.focus(); steps.push(snap());                     // Tab onto the rate: the slider opens (:focus-within)
slider.focus(); steps.push(snap());                   // on to the slider: still open
steps.push(escape()); steps.push(snap());             // Escape: closed, focus back on the rate
rate.send("click"); steps.push(snap());               // Enter, Space or a tap opens it again
focus(outside); steps.push(snap());                   // the focus leaves the control: closed
box.send("pointerenter", { pointerType: "mouse" }); steps.push(snap());
box.send("pointerleave", { pointerType: "mouse" }); steps.push(snap());
assert.deepEqual(steps, [
  ["false", null, null],
  ["true", null, "rate"],
  ["true", null, "slider"],
  true,
  ["false", "true", "rate"],
  ["true", null, "slider"],
  ["false", null, "outside"],
  ["true", null, "outside"],
  ["false", null, "outside"],
]);
console.log("done");
"""
    completed = subprocess.run(["node", "-e", script], capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip() == "done"


def test_speed_button_announces_the_displayed_rate() -> None:
    source = TRIPS_JS.read_text(encoding="utf-8")
    assert 'speedValue.setAttribute("aria-label", `Playback speed ×${SPEED_STEPS[index]}`)' in source
    assert "bindSpeedDisclosure(speedBox, speedValue, speed)" in source
