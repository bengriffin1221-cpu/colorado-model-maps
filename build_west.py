#!/usr/bin/env python3
"""Write web/data/geo-west.json: the lines and cities the upper-level map draws over the western US.

    python3 build_west.py      # run once; the page loads the file the first time the upper-level map opens

From Natural Earth's layers in cartopy's cache: the coastline and big lakes (1:50m), country borders (1:50m), and
state and province lines (1:50m for the US and Canada, 1:10m for Mexico, whose states the 1:50m layer lacks), cut
to fetch.py's UPPER_BOX with a little room and simplified to about 2 km. Lines are [lon, lat] runs, 3 decimals.
The cities are placed by hand. Needs geopandas and shapely>=2.1, like build_geo.py.
"""
import json
from pathlib import Path

import geopandas as gpd
import shapely
from shapely.geometry import box

ROOT = Path(__file__).resolve().parent
NE = Path.home() / ".local/share/cartopy/shapefiles/natural_earth"
WEST, EAST, SOUTH, NORTH = -139.0, -81.0, 24.0, 54.0  # fetch.py's UPPER_BOX
CLIP = box(WEST - 1, SOUTH - 1, EAST + 1, NORTH + 1)
TOL = 0.02  # degrees

# name, lon, lat, which side the label goes (r, l, a = above, b = below), tier (0: always; 1: when there's room)
CITIES = [
    ("Seattle", -122.33, 47.61, "r", 0), ("Portland", -122.68, 45.52, "r", 1), ("San Francisco", -122.42, 37.77, "r", 0),
    ("Los Angeles", -118.24, 34.05, "r", 0), ("Las Vegas", -115.14, 36.17, "r", 1), ("Phoenix", -112.07, 33.45, "r", 0),
    ("Salt Lake City", -111.89, 40.76, "r", 0), ("Boise", -116.20, 43.62, "r", 1), ("Billings", -108.50, 45.78, "r", 1),
    ("Denver", -104.99, 39.74, "r", 0), ("Albuquerque", -106.65, 35.08, "r", 1), ("El Paso", -106.49, 31.76, "r", 1),
    ("Dallas", -96.80, 32.78, "r", 0), ("Kansas City", -94.58, 39.10, "r", 1), ("Minneapolis", -93.27, 44.98, "r", 0),
]


def runs(geom) -> list[list[list[float]]]:
    """A line or polygon edge geometry -> lists of [lon, lat] points."""
    out = []
    for part in getattr(geom, "geoms", [geom]):
        if part.is_empty:
            continue
        if part.geom_type in ("Polygon",):
            for ring in [part.exterior, *part.interiors]:
                out.append([[round(x, 3), round(y, 3)] for x, y in ring.coords])
        elif part.geom_type in ("LineString", "LinearRing"):
            out.append([[round(x, 3), round(y, 3)] for x, y in part.coords])
        else:  # a nested collection
            out += runs(part)
    return [r for r in out if len(r) > 1]


def tidy(geom) -> list:
    """Join a line work's pieces into whole lines, simplify, and drop crumbs under about 5 km."""
    merged = shapely.line_merge(shapely.union_all([geom]).intersection(CLIP))
    # points at least every 0.25° along every line, so a line straight in longitude and latitude (the 49th parallel,
    # Colorado's edges) curves as it should in the page's Lambert view instead of cutting across as a chord
    out = runs(shapely.segmentize(shapely.simplify(merged, TOL), 0.25))
    return [r for r in out if sum(abs(b[0] - a[0]) + abs(b[1] - a[1]) for a, b in zip(r, r[1:])) >= 0.05]


def lines(gdf) -> list:
    return tidy(shapely.union_all([g for g in gdf.geometry if g is not None]))


def inland(states, borders) -> list:
    """State and province lines away from the coast and the country borders, which are drawn on their own (and the
    US-Mexico border would come twice: from the 1:50m US states and the 1:10m Mexican ones)."""
    edges = shapely.union_all([g.boundary for g in states.geometry])
    outline = shapely.union_all(list(states.geometry)).boundary.buffer(0.02)
    border = shapely.union_all(list(borders.geometry)).buffer(0.08)
    return tidy(edges.difference(outline).difference(border))


def main() -> None:
    coast = gpd.read_file(NE / "physical/ne_50m_coastline.shp")
    lakes = gpd.read_file(NE / "physical/ne_50m_lakes.shp")
    big = shapely.area(lakes.geometry.values) > 0.3  # square degrees: the Great Lakes, Winnipeg, Great Salt Lake
    lakes = lakes[lakes.intersects(CLIP).values & big]
    borders = gpd.read_file(NE / "cultural/ne_50m_admin_0_boundary_lines_land.shp")
    s50 = gpd.read_file(NE / "cultural/ne_50m_admin_1_states_provinces_lakes.shp")
    s10 = gpd.read_file(NE / "cultural/ne_10m_admin_1_states_provinces_lakes.shp")
    states = gpd.pd.concat([s50[s50.admin.isin(["United States of America", "Canada"])], s10[s10.admin == "Mexico"]])
    states = states[states.intersects(CLIP)]
    colorado = states[states.name == "Colorado"]
    out = {
        "box": [WEST, EAST, SOUTH, NORTH],
        "coast": lines(coast) + lines(lakes.assign(geometry=lakes.geometry.boundary)),
        "borders": lines(borders),
        "states": inland(states, borders),
        "colorado": lines(colorado.assign(geometry=colorado.geometry.boundary)),
        "cities": [{"name": n, "lon": x, "lat": y, "side": s, "tier": t} for n, x, y, s, t in CITIES],
    }
    path = ROOT / "web" / "data" / "geo-west.json"
    path.write_text(json.dumps(out, separators=(",", ":")))
    pts = {k: sum(len(r) for r in v) for k, v in out.items() if k in ("coast", "borders", "states", "colorado")}
    print(f"wrote {path} ({path.stat().st_size / 1e3:.0f} KB): points {pts}")


if __name__ == "__main__":
    main()
