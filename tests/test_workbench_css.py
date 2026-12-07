"""Where the workbench's map buttons and playback bar sit, and how large its targets are.

There is no browser in the test suite, so this resolves the few declarations that matter by reading workbench.css the way a browser would for one viewport: rules in source order, @media blocks applied when their width or pointer condition holds, custom properties and calc() resolved to pixels. It checks numbers, not a rendering."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

WORKBENCH_CSS = Path(__file__).resolve().parents[1] / "src" / "mamut_routing_publish" / "site_assets" / "workbench.css"

VIEWPORTS = [(width, pointer) for width in (1440, 1100, 1000, 900, 720, 600, 380) for pointer in ("fine", "coarse")]


def _blocks(css: str):
    """Yield (media condition or None, selector list, declarations) for each rule, one @media level deep."""
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    css = re.sub(r"@import[^;]*;", "", css)
    position = 0
    media = None
    pattern = re.compile(r"([^{}]+)\{|\}")
    while True:
        match = pattern.search(css, position)
        if not match:
            return
        if match.group(0) == "}":
            media = None
            position = match.end()
            continue
        head = match.group(1).strip()
        if head.startswith("@media"):
            media = head[len("@media"):].strip()
            position = match.end()
            continue
        if head.startswith("@"):
            # Other at-rules carry nothing checked here (the file has none with nested blocks).
            end = css.index("}", match.end())
            position = end + 1
            continue
        end = css.index("}", match.end())
        declarations = {}
        for declaration in css[match.end():end].split(";"):
            if ":" in declaration:
                name, value = declaration.split(":", 1)
                declarations[name.strip()] = value.strip()
        yield media, [selector.strip() for selector in head.split(",")], declarations
        position = end + 1


def _media_matches(condition: str | None, width: int, pointer: str) -> bool:
    if condition is None:
        return True
    for feature in re.findall(r"\(([^)]*)\)", condition):
        name, value = (part.strip() for part in feature.split(":", 1))
        if name == "max-width" and not width <= float(value.removesuffix("px")):
            return False
        if name == "min-width" and not width >= float(value.removesuffix("px")):
            return False
        if name == "pointer" and value != pointer:
            return False
        if name == "hover" and value != ("none" if pointer == "coarse" else "hover"):
            return False
    return True


def _computed(selector: str, width: int, pointer: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for media, selectors, declarations in _blocks(WORKBENCH_CSS.read_text(encoding="utf-8")):
        if selector in selectors and _media_matches(media, width, pointer):
            values.update(declarations)
    return values


def _px(value: str, width: int, pointer: str) -> float:
    def variable(match: re.Match) -> str:
        name = match.group(1)
        for scope in (":root", ".wb-stage"):
            found = _computed(scope, width, pointer).get(name)
            if found is not None:
                return f"({found})"
        raise AssertionError(f"{name} is not defined")

    while "var(" in value:
        value = re.sub(r"var\((--[\w-]+)\)", variable, value)
    expression = value.replace("calc", "").replace("px", "")
    assert re.fullmatch(r"[\d\s.+\-*/()]+", expression), f"cannot resolve {value!r}"
    return float(eval(expression))  # noqa: S307 - digits and operators only, checked above


def _length(selector: str, prop: str, width: int, pointer: str) -> float:
    value = _computed(selector, width, pointer).get(prop)
    assert value is not None, f"{selector} declares no {prop} at {width}px / {pointer}"
    return _px(value, width, pointer)


@pytest.mark.parametrize(("width", "pointer"), VIEWPORTS)
def test_the_map_buttons_stay_below_the_playback_bar(width: int, pointer: str) -> None:
    """Both share the bottom of the free map area, so the bar must start above the buttons' top edge.

    At 720 px and below the bar used to drop to bottom: 10px while the buttons stayed at 18px, over the bar's right end (its close button) and drawn above it."""
    for button in (".map-animate-btn", ".map-clear-btn"):
        # A fixed height on one line, so the offsets below can rely on it.
        assert _computed(button, width, pointer).get("white-space") == "nowrap"
        assert _length(button, "height", width, pointer) == _px("var(--wb-map-action-height)", width, pointer)
    assert _computed(".trips-controls", width, pointer).get("flex-wrap") == "wrap"
    actions_top = _length(".map-actions", "bottom", width, pointer) + _px("var(--wb-map-action-height)", width, pointer)
    assert _length(".map-feedback", "bottom", width, pointer) >= actions_top + 6
    assert _length(".map-actions", "bottom", width, pointer) >= 10 + 24 + 6
    attribution_right = _length(".wb-stage .maplibregl-ctrl-bottom-right", "right", width, pointer)
    if width > 1100:
        assert attribution_right >= _px("calc(var(--wb-panel-inset) + var(--wb-right-panel-width))", width, pointer)
    else:
        assert attribution_right == 0


def test_status_and_playback_share_a_vertical_stack() -> None:
    css = _computed(".map-feedback", 600, "coarse")
    assert (css["display"], css["flex-direction"]) == ("flex", "column")
    for selector in (".toast", ".trips-bar-host"):
        assert _computed(selector, 600, "coarse").get("position", "static") == "static"


@pytest.mark.parametrize(("width", "pointer"), VIEWPORTS)
def test_interactive_targets_are_large_enough(width: int, pointer: str) -> None:
    """24 x 24 CSS px at least (WCAG 2.2 target size), 44 px tall under a coarse pointer."""
    minimum = 44 if pointer == "coarse" else 24
    for selector, prop in (
        (".map-animate-btn", "height"),
        (".map-clear-btn", "height"),
        (".wb-city", "min-height"),
        (".wb-panel .selector-chip", "min-height"),
        (".trips-controls button", "min-height"),
        (".route-view-actions button", "min-height"),
        (".panel-toggle", "height"),
        (".trips-speed-slider", "width"),
    ):
        assert _length(selector, prop, width, pointer) >= minimum, (selector, width, pointer)
    assert _length(".trips-controls button", "min-width", width, pointer) >= minimum


def test_a_dismissed_speed_slider_stays_closed_under_the_pointer() -> None:
    """Escape closes the speed slider even though the focus (back on the rate) or the mouse is still on the control."""
    closed = _computed('.trips-speed[data-dismissed="true"] .trips-speed-pop', 1440, "fine")
    assert closed.get("visibility") == "hidden" and closed.get("opacity") == "0"
