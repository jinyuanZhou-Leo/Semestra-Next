"""List colors as devices see them. Semestra lists use a palette slot (`subject-3`) or a custom
`#rrggbb`; CalDAV knows only RGB (`calendar-color`, `#RRGGBB` or `#RRGGBBAA`). A slot is sent as
its light-theme color, and that color coming back is the slot again, so a device that writes the
color it was shown (Reminders does when it first sees a list) leaves the slot as it was.
"""

import re

# `--subject-<n>` of the light theme (`apps/web/src/app/theme.css`) in sRGB.
SLOTS = {
    "subject-1": "#de3c37",
    "subject-2": "#ef7f16",
    "subject-3": "#e8b616",
    "subject-4": "#6fb511",
    "subject-5": "#007f43",
    "subject-6": "#009a9e",
    "subject-7": "#62c3fa",
    "subject-8": "#1e59cd",
    "subject-9": "#8658e1",
    "subject-10": "#da44d3",
    "subject-11": "#f896ad",
    "subject-12": "#4f5661",
}
_BY_HEX = {v: k for k, v in SLOTS.items()}
_HEX = re.compile(r"#[0-9a-fA-F]{6}")
_DEVICE = re.compile(r"#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?")


def to_device(color: str | None) -> str | None:
    if color is None:
        return None
    if color in SLOTS:
        return SLOTS[color]
    return color.lower() if _HEX.fullmatch(color) else None


def from_device(text: str) -> str | None:
    """A list color from a `calendar-color`; None when it is not one (the alpha is dropped)."""
    match = _DEVICE.fullmatch(text.strip())
    if match is None:
        return None
    color = f"#{match.group(1).lower()}"
    return _BY_HEX.get(color, color)
