#!/usr/bin/env python3
"""Write the maps' terrain: web/relief.jpg, the light and shadow the page lays into the weather's colors, and
web/ground.jpg, the bare ground it draws where there's no weather.

    python3 build_relief.py --src elevation.nc      # run once; needs netCDF4, numpy, scipy and Pillow

--src is a cut-out of NOAA's ETOPO 2022 (30 arc-seconds, about 0.9 km; variables lat, lon and z in meters) that covers
BOX with a degree to spare. Get one from https://www.ncei.noaa.gov/products/etopo-global-relief-model.

relief.jpg is one gray: middle gray (127.5) is flat ground, darker is a slope in shadow, lighter one in the light. The
page blends it with "hard-light", which multiplies by twice the gray below the middle and moves toward white above it,
at the strength viewer.js sets (RELIEF).

A map's colors carry its numbers in how dark they are, so shading that darkened whole mountainsides would read as more
snow or rain. This picture keeps only the fine relief: each slope is measured against its surroundings (a Gaussian of
SPREAD pixels, about 3 km), gentle slopes stay flat, and light and shadow are both capped. Checked at the strength the
page uses (0.46): averaged over a 3-km model cell, a snow or precipitation color keeps its legend step on 83% of
Colorado and is within one step on over 98%, with no real lean toward darker (0.06 of a step). Ordinary hill shading,
at the strength of the first sketch, put 10% of the state two or more steps too dark.

ground.jpg carries no numbers, so it is ordinary soft hill shading on cream, like a plaster model.
"""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

BOX = {"west": -109.2, "east": -101.9, "south": 36.85, "north": 41.15}  # viewer.js's RELIEF; Colorado and a rim
PX = 240         # pixels per degree, both ways (the maps are drawn in longitude and latitude)
CREAM = [(900, "#f3eee2"), (2400, "#f0eade"), (3400, "#f3eee4"), (4300, "#fbf9f4")]  # ground.jpg: height (m), color
SPREAD = 7       # pixels: what counts as a slope's surroundings
SKIP = 0.22      # slopes gentler than this share of a steep one (the 90th percentile) are drawn flat
LIGHT = 0.7      # the brightest slope, as a share of the darkest


def elevation(path: Path, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    import netCDF4
    with netCDF4.Dataset(path) as d:
        la, lo, z = np.asarray(d["lat"][:], float), np.asarray(d["lon"][:], float), np.asarray(d["z"][:], float)
    if la[0] > la[-1]:
        la, z = la[::-1], z[::-1]
    if la[0] > lat.min() or la[-1] < lat.max() or lo[0] > lon.min() or lo[-1] < lon.max():
        raise SystemExit(f"{path} covers {lo[0]:.2f}..{lo[-1]:.2f}, {la[0]:.2f}..{la[-1]:.2f}: not all of {BOX}")
    j, i = np.meshgrid((lat - la[0]) / (la[1] - la[0]), (lon - lo[0]) / (lo[1] - lo[0]), indexing="ij")
    return map_coordinates(z, [j, i], order=3, mode="nearest")


def lit(z: np.ndarray, dx: np.ndarray, dy: float, azimuth: float, height: float = 45, tall: float = 3) -> np.ndarray:
    """How much light a surface facing each way gets from one side; 1 on flat ground."""
    gy, gx = np.gradient(z * tall)
    gx, gy, a, h = gx / dx, -gy / dy, np.radians(azimuth), np.radians(height)
    return (np.sin(h) - np.cos(h) * (gx * np.sin(a) + gy * np.cos(a))) / np.sqrt(1 + gx ** 2 + gy ** 2) / np.sin(h)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--src", type=Path, required=True, help="an ETOPO 2022 cut-out (netCDF: lat, lon, z)")
    args = ap.parse_args()
    lon = BOX["west"] + (np.arange(round((BOX["east"] - BOX["west"]) * PX)) + 0.5) / PX
    lat = BOX["north"] - (np.arange(round((BOX["north"] - BOX["south"]) * PX)) + 0.5) / PX
    z = gaussian_filter(elevation(args.src, lat, lon), 0.8)
    dy = 111132 / PX
    dx = dy * np.cos(np.radians(lat))[:, None]
    slope = 0.7 * lit(z, dx, dy, 315) + 0.3 * lit(z, dx, dy, 260)     # mostly from the northwest, as maps are lit
    slope -= gaussian_filter(slope, SPREAD)
    slope /= np.percentile(np.abs(slope), 90)
    slope = np.sign(slope) * np.maximum(np.abs(slope) - SKIP, 0)
    shade = np.tanh(slope)                                            # -1 darkest .. 1 brightest
    gray = 127.5 * (1 + np.where(shade < 0, shade, shade * LIGHT))
    save("relief.jpg", Image.fromarray(np.clip(np.round(gray), 0, 255).astype("uint8")), 84)

    wide = gaussian_filter(z, 6)
    soft = (0.55 * lit(z, dx, dy, 315, 42, 3.2) + 0.2 * lit(z, dx, dy, 270, 45, 3.2) + 0.1 * lit(z, dx, dy, 0, 45, 3.2)
            + 0.15 * lit(wide, dx, dy, 315, 40, 5) - 0.16 * np.clip((gaussian_filter(z, 14) - z) / 420, -1, 1))  # valleys darker
    heights, colors = zip(*CREAM)
    rgb = np.array([[int(c[i:i + 2], 16) for i in (1, 3, 5)] for c in colors], float)
    cream = np.stack([np.interp(z, heights, rgb[:, k]) for k in range(3)], -1)
    dark, light = np.clip(1 - soft, 0, 0.65)[..., None], np.clip(soft - 1, 0, 0.45)[..., None]
    plaster = cream * (1 - 0.8 * dark) + (255 - cream) * 0.8 * light
    im = Image.fromarray(np.clip(plaster, 0, 255).astype("uint8"))
    save("ground.jpg", im.resize((im.width * 2 // 3, im.height * 2 // 3), Image.LANCZOS), 82)
    print(f"elevation {z.min():.0f}-{z.max():.0f} m")


def save(name: str, im: Image.Image, quality: int) -> None:
    out = Path(__file__).resolve().parent / "web" / name
    im.save(out, quality=quality, optimize=True, progressive=True)
    print(f"wrote {name}: {im.width} x {im.height}, {out.stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
