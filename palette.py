#!/usr/bin/env python3
"""Write web/palette.js: the maps' color ramps, computed rather than picked by eye.

Every ramp runs light to dark along the reference blue ramp's OKLCH lightness (the data-viz reference palette's
steps 100-700), one hue per ramp, reused by meaning since only one map's colors are on screen at a time:
    snow     the reference blue itself (snowfall and snow depth)
    precip   teal-green, hue 165
    cold     the reference blue (temperature below freezing)
    warm     red-orange, hue 40 (temperature above freezing; instability)
    neutral  a warm gray for the middle band of a two-sided scale
    moist    green, hue 140, 14 steps (dew point, precipitable water)
    dry/wet  brown hue 70 and green hue 140, 4 steps each (the two sides of humidity)
    wind     amber to brown, hue 75 (wind and gusts)
    cloud    near-neutral gray, 9 steps (also visibility, darkest where it's lowest)
    ptype    the rain-or-snow map's three kinds, 4 rate steps each: rain teal (hue 175), snow blue (hue 258), mix or
             ice orange (hue 50). Chosen with the data-viz validator: at every step the three pass its color-blind
             (deutan, protan) and normal-vision separation checks; a pink and a red for mix and freezing rain apart
             did not (they fell under 6 against the teal for deutans), so those two share the orange
    smoke    low-chroma brown, hue 60, 7 steps (smoke near the ground)
Chroma follows the reference blue's own rise and fall (pale at the light end, strongest mid-ramp), scaled per
hue and held inside the sRGB gamut, so no ramp's light end turns neon.
"""
import json
from math import atan2, cos, degrees, radians, sin
from pathlib import Path

BLUE = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced",
        "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"]


def _lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _gam(c):
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def hex_to_oklch(h):
    r, g, b = (_lin(int(h[i:i + 2], 16) / 255) for i in (1, 3, 5))
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return L, (a * a + bb * bb) ** 0.5, degrees(atan2(bb, a)) % 360


def oklch_to_rgb(L, C, H):
    a, b = C * cos(radians(H)), C * sin(radians(H))
    l_, m_, s_ = L + 0.3963377774 * a + 0.2158037573 * b, L - 0.1055613458 * a - 0.0638541728 * b, \
        L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    return (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)


def in_gamut(rgb):
    return all(-1e-6 <= c <= 1 + 1e-6 for c in rgb)


def to_hex(rgb):
    return "#" + "".join(f"{round(min(max(_gam(min(max(c, 0), 1)), 0), 1) * 255):02x}" for c in rgb)


def ramp(hue, k, n=13, first=0.0, last=12.0):
    """n steps at one hue, their lightness and chroma read off the reference blue between its steps first..last
    (0 = lightest, 12 = darkest, fractions blend neighbors), chroma scaled by k and held inside sRGB."""
    prof = [hex_to_oklch(h)[:2] for h in BLUE]
    out = []
    for i in range(n):
        t = first + (last - first) * i / max(n - 1, 1)
        j = min(int(t), len(BLUE) - 2)
        f = t - j
        L = prof[j][0] * (1 - f) + prof[j + 1][0] * f
        C = prof[j][1] * (1 - f) + prof[j + 1][1] * f
        lo, hi = 0.0, C * k
        for _ in range(40):  # largest chroma at this lightness and hue that stays inside sRGB
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if in_gamut(oklch_to_rgb(L, mid, hue)) else (lo, mid)
        out.append(to_hex(oklch_to_rgb(L, lo, hue)))
    return out


def main():
    pal = {
        "precip": ramp(165, 0.8),
        "snow": BLUE,
        "cold": BLUE,
        "warm": ramp(40, 1.0),            # also instability (CAPE): energy
        "neutral": to_hex(oklch_to_rgb(0.885, 0.006, 100)),
        "moist": ramp(140, 0.8, n=14),    # dew point and precipitable water: water in the air
        "dry": ramp(70, 0.9, n=4, first=1, last=11),    # humidity below the middle band, light to dark
        "wet": ramp(140, 0.8, n=4, first=1, last=11),   # humidity above it
        "wind": ramp(75, 0.9),            # wind and gusts (amber to brown; no purple)
        "cloud": ramp(250, 0.08, n=9),    # cloud cover: near-neutral grays
        "ptype": {"rain": ramp(175, 0.9, n=4, first=4, last=10), "snow": ramp(258, 1.0, n=4, first=4, last=10),
                  "ice": ramp(50, 1.0, n=4, first=4, last=10)},
        "smoke": ramp(60, 0.35, n=7, first=3, last=12),  # smoke near the ground (7 steps: the validator's step gaps)
    }
    path = Path(__file__).resolve().parent / "web" / "palette.js"
    path.write_text("// Written by palette.py; rerun it rather than editing these by hand.\n"
                    f"window.PALETTE = {json.dumps(pal, indent=1)};\n")
    for k, v in pal.items():
        print(k, v if isinstance(v, str) else v if isinstance(v, dict) else ",".join(v))


if __name__ == "__main__":
    main()
