#!/usr/bin/env python3
"""Build web/data/geo.json once: county lines, Colorado's outline, neighboring state lines and towns.

    python3 build_geo.py --src FOLDER

FOLDER holds Colorado's Census county and municipality shapes as counties.geojson (a "county" field) and
cities.geojson (a "city" field). State lines come from Natural Earth's 1:50m layer in cartopy's cache. fetch.py
never needs this; rerun it only to change the map's lines or towns.
"""
import argparse
import json
from pathlib import Path

import geopandas as gpd
import shapely
from shapely.geometry import LineString, MultiLineString, box

ROOT = Path(__file__).resolve().parent
NE =(Path.home() / ".local/share/cartopy/shapefiles/natural_earth/cultural"
      / "ne_50m_admin_1_states_provinces_lakes.shp")
VIEW = box(-111.0, 35.5, -100.0, 42.5)

# (town, tier, label side): tier 1 shows on the whole-state view, tier 2 once zoomed in
TOWNS = [  # side: r(ight), l(eft), a(bove) or b(elow) the dot, chosen so neighbors' labels don't collide
    ("Denver", 1, "r"), ("Boulder", 1, "l"), ("Fort Collins", 1, "r"), ("Colorado Springs", 1, "r"),
    ("Pueblo", 1, "r"), ("Grand Junction", 1, "r"), ("Durango", 1, "r"), ("Alamosa", 1, "r"),
    ("Steamboat Springs", 1, "a"), ("Gunnison", 1, "r"), ("Glenwood Springs", 1, "r"), ("Sterling", 1, "r"),
    ("Limon", 1, "r"), ("Lamar", 1, "r"), ("Trinidad", 1, "r"), ("Cortez", 1, "l"), ("Craig", 1, "l"),
    ("Greeley", 2, "r"), ("Loveland", 2, "b"), ("Estes Park", 2, "l"), ("Aspen", 2, "l"), ("Vail", 2, "r"),
    ("Breckenridge", 2, "r"), ("Leadville", 2, "l"), ("Salida", 2, "r"), ("Montrose", 2, "r"),
    ("Telluride", 2, "r"), ("Pagosa Springs", 2, "r"), ("Meeker", 2, "r"), ("Walden", 2, "r"),
    ("Fort Morgan", 2, "r"), ("Burlington", 2, "r"), ("La Junta", 2, "r"), ("Castle Rock", 2, "r"),
]


def lines_of(geom) -> list[list[list[float]]]:
    """Any line or polygon geometry -> list of coordinate runs, rounded to ~100 m."""
    out = []
    parts = getattr(geom, "geoms", [geom])
    for g in parts:
        if g.is_empty:
            continue
        if g.geom_type in ("Polygon",):
            rings = [g.exterior, *g.interiors]
        elif g.geom_type in ("LineString", "LinearRing"):
            rings = [g]
        else:
            out += lines_of(g)
            continue
        for r in rings:
            out.append([[round(x, 3), round(y, 3)] for x, y in r.coords])
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--src", required=True, type=Path, help="folder with counties.geojson and cities.geojson")
    src = ap.parse_args().src
    counties = gpd.read_file(src / "counties.geojson").to_crs("EPSG:4326")
    simple = shapely.coverage_simplify(counties.geometry.values, tolerance=0.004)
    state = shapely.union_all(simple)
    # each shared county edge once: all county boundaries merged, minus the state's own outline
    edges = shapely.line_merge(shapely.union_all([g.boundary for g in simple]))
    inner = edges.difference(state.boundary.buffer(0.001))

    states = gpd.read_file(NE)
    states = states[(states.admin == "United States of America") & states.intersects(VIEW)]
    states = states[states.name != "Colorado"]
    neighbor_lines = shapely.union_all([g.boundary for g in states.geometry]).intersection(VIEW)
    neighbor_lines = neighbor_lines.difference(state.boundary.buffer(0.03))  # Colorado's own outline is drawn once

    places = gpd.read_file(src / "cities.geojson").to_crs("EPSG:4326")
    by_name = dict(zip(places.city, places.geometry))
    towns = []
    for name, tier, side in TOWNS:
        if name not in by_name:
            raise SystemExit(f"no municipality named {name!r} in cities.geojson")
        pt = by_name[name].representative_point()
        towns.append({"name": name, "lon": round(pt.x, 3), "lat": round(pt.y, 3), "tier": tier, "side": side})

    labels = [  # neighboring states, placed by hand in the strips the whole-state view shows; rot in degrees
        ("UTAH", -109.5, 39.0, -90), ("WYOMING", -106.8, 41.23, 0), ("NEBRASKA", -103.05, 41.23, 0),
        ("KANSAS", -101.6, 38.75, 90), ("OKLAHOMA", -102.1, 36.77, 0), ("NEW MEXICO", -106.0, 36.77, 0),
    ]
    # which county each grid point of fetch.py's box falls in ("" outside Colorado), so a caption can say
    # "in Baca County" when the wettest or warmest point has no town nearby
    from fetch import LATS, LONS  # the same grid the data files use
    pts = gpd.GeoDataFrame(geometry=gpd.points_from_xy([x for _ in LATS for x in LONS],
                                                      [y for y in LATS for _ in LONS]), crs="EPSG:4326")
    hit = gpd.sjoin(pts, counties[["county", "geometry"]], how="left", predicate="within")
    hit = hit[~hit.index.duplicated()].sort_index()
    # grid points that sit right on the state line (41° N, 37° N, 102.05° W...) fall in no county: take the nearest
    # county within about 5 km
    edge = hit.county.isna()
    if edge.any():
        near = gpd.sjoin_nearest(pts[edge].to_crs("EPSG:5070"), counties[["county", "geometry"]].to_crs("EPSG:5070"),
                                 how="left", max_distance=5000)
        near = near[~near.index.duplicated()]
        hit.loc[near.index, "county"] = near.county
    grid_county = [c if isinstance(c, str) else "" for c in hit.county]
    # each county's own simplified outline (the same shapes the county lines come from), so the page can name the
    # county of a point on any model's grid
    county_shapes = [{"name": name, "rings": lines_of(geom)} for name, geom in zip(counties.county, simple)]

    out = {
        "gridCounty": grid_county,  # what pages before the 3-km models used; kept for one still cached
        "countyShapes": county_shapes,
        "state": lines_of(state),
        "counties": lines_of(inner),
        "neighbors": lines_of(neighbor_lines),
        "towns": towns,
        "states": [{"name": n, "lon": x, "lat": y, "rot": r} for n, x, y, r in labels],
    }
    path = ROOT / "web" / "data" / "geo.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {path} ({path.stat().st_size / 1024:.0f} KB): {len(out['counties'])} county runs, "
          f"{len(out['neighbors'])} neighbor runs, {len(towns)} towns")


if __name__ == "__main__":
    main()
