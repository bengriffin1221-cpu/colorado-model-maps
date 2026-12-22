#!/usr/bin/env python3
"""Download the newest ECMWF, GFS, HRRR and RRFS forecasts and GFS ensemble chances for Colorado and write the map
page's data.

    python3 fetch.py                   # newest 00z/12z run ECMWF and GFS have both finished
    python3 fetch.py --run 2026120712  # a particular run
    python3 fetch.py --have URL        # skip if the page whose manifest is at URL already has the newest run

It takes the newest 00z or 12z run that ECMWF and GFS have both published out to 240 hours, and the same hour's
runs of HRRR (out to 48 hours) and RRFS (out to 84 hours). From each file's index it downloads only the fields the
maps use (no GRIB file is kept on disk), crops them to the box around Colorado, converts units and writes, for each
model and field,

    web/data/<model>-<run>-<field>.bin   int16 little-endian, [step][row][col], rows north to south,
                                         -32768 where there is no data

and then web/data/manifest.json, last, so the page never sees half an update. The manifest gives each model's grid
and steps (every 6 hours from 0). ECMWF and GFS come on 0.25° latitude-longitude grids and are cropped as they are.
HRRR and RRFS both come on NOAA's 3-km Lambert conformal grid over the lower 48; each field is blended (bilinear)
onto a latitude-longitude grid 0.035° by 0.027° apart (about 3 km each way), so the page draws every model the
same way.

HRRR and RRFS are optional. If the run isn't out yet, the page goes up without it and a later check fetches
everything again once it is; if its records fail their checks, the page goes up without it for this run; a
download that fails stops the update, as for ECMWF and GFS.

Fields (every model)
    precip  total precipitation since the run began, inches (ECMWF tp, GFS APCP 0-N h)
    snow    total snowfall since the run began at 10 inches of snow per inch of water (ECMWF sf, the model's own
            snowfall; GFS has none in these files, so each 6-hour precipitation total is multiplied by the share of
            those 6 hours GFS called the precipitation type snow, CSNOW averaged over the window)
    temp    temperature 2 m above ground, °F
    dewpt   dew point 2 m above ground, °F
    wind    wind speed 10 m above ground at that hour, mph (from the u and v components)
    gust    wind gusts, mph. ECMWF: the strongest gust in a window before each time (10fg covers the last hour to
            hour 90 and the last 6 hours after hour 144; 10fg3 the last 3 hours in between). Each step's window
            is read from its message and written to the manifest. GFS: the gust at that hour (GUST).
    depth   snow depth, inches (ECMWF snow water equivalent sd over snow density rsn; GFS SNOD)
    pwat    precipitable water, inches (ECMWF tcwv, GFS PWAT)
    cloud   total cloud cover at that hour, % (ECMWF tcc; GFS TCDC for the entire atmosphere, the instant record)
    cape    instability, J/kg (ECMWF most-unstable CAPE mucape; GFS CAPE of the most unstable air in the lowest
            180 mb)
HRRR and RRFS: precip APCP 0-N h; snow each model's own snowfall as water since the run began (HRRR's accumulated
WEASD, RRFS's TSNOWP, GRIB2 parameter 0-1-50), capped at precip, at 10:1; gust GUST at that hour; depth SNOD (no
data next to the points RRFS leaves missing, over lakes); dewpt DPT, as published (HRRR's runs a few degrees above
the dew point its own RH record implies; RRFS's two agree); cloud TCDC for the
entire atmosphere, the instant record; cape CAPE in the lowest 180 mb, as GFS. Their winds are relative to their
grid, which changes the direction but not the speed the maps use.

Added 2026-12-21 (not every model has every one: MODEL_FIELDS; the manifest lists each model's own files):
    prate, ptype  rain or snow falling at that hour: the rate (in/hr) and the kind (0 none, 1 rain, 2 snow, 3 a mix or
                  ice pellets, 4 freezing rain). ECMWF: tprate and ptype (code table 4.201). GFS, HRRR, RRFS: PRATE and
                  the four CRAIN/CSNOW/CFRZR/CICEP flags (freezing rain wins, then ice pellets or rain and snow together,
                  then snow), HRRR's and RRFS's flags from the nearest 3-km point. Falling with no kind: by 2 m temperature
    refc          simulated radar, the strongest echo over each spot (dBZ): GFS, HRRR, RRFS
    mslp          sea-level pressure (mb): ECMWF msl, GFS MSLET (smoother over the Rockies than its PRMSL), HRRR MSLMA,
                  RRFS MSLET
    fzl           the highest freezing level (ft); 0 where it's at or under the model's ground (HGT:surface at hour 0):
                  GFS, HRRR, RRFS
    lcc, mcc, hcc low, middle and high cloud (%)
    vis           visibility (mi): GFS, HRRR, RRFS
    smoke         smoke 8 m up (micrograms/m3): HRRR; RRFS's organic matter (aerosol type 62010, not its dust)
    ltng, hail    the most in the 6 hours before each step, from every hourly file: lightning (flashes/km2/5 min, the
                  model's estimate) and the largest hail (in): HRRR, RRFS
    asnow         snowfall since the run began at the model's own snow-to-water ratio (in): HRRR, RRFS
    tmax, tmin    each step's day's high and low (°F). A day runs 06z to 06z (11 PM to 11 PM MST), so its windows end
                  on the models' 00/06/12/18z boundaries. From ECMWF's 3-hour maximum and minimum (to hour 144, 6-hour
                  after; its in-between 3-hourly steps are read for these alone), GFS's 6-hour ones, HRRR's hourly
                  temperature (it has no maximum) and RRFS's hourly maximum and minimum; never inside the day's own
                  6-hourly temperatures. A day the run doesn't cover end to end is no data.
The added fields never stop the update: a record that fails its checks is no data for that step, with a warning.

Chances (added 2026-12-21), from the GFS ensemble (GEFS: the GFS run 31 times from slightly different starting
points, on its 0.25° grid to 240 hours; the control run gec00 and 30 perturbed runs gep01-gep30). For each run, its
6-hour precipitation buckets (APCP) are added up since the run began, and so is the water that fell as snow (each
bucket times the share of its 6 hours the run called the precipitation type snow, CSNOW averaged over the window, as
for GFS's snowfall above). At each point and step, the share of runs (%) with at least
    cp01   0.1 in of precipitation
    cs1    1 in of snow at 10:1 (0.1 in of water falling as snow); cs6 6 in; cs12 12 in
Each record is checked (GRIB2 numbers, step range, perturbation number against the file's member, grid). A member
missing a step or failing a check is dropped, with a warning, and the manifest gives the number of members used.
With fewer than GEFS_MIN members left, a GEFS run not out yet, or any other failure, the chance maps are left out
of this run with a warning. GEFS never stops the update, and is never fetched again for being late: its runs finish
about two hours before ECMWF's.

Cross sections (ECMWF and GFS, hours 0-120 only, every 6 h): temperature, relative humidity and the u and v wind at 850, 700, 600,
500, 400, 300, 250 and 200 mb, plus surface pressure, written as cubes [step][level][row][col] (xt °C, xr %, xu and
xv m/s) and grids [step][row][col] (xsp hPa; and the surface values the page starts each column from: xt2 °C,
xrh2 % over liquid water from temperature and dew point, xu10 and xv10 m/s). Values under the ground are the
models' own extrapolations; the page masks them with surface pressure.

Upper-level map (added 2026-12-21; ECMWF and GFS, every step): the height of the 500 mb surface (z500, m; ECMWF gh,
GFS HGT) and the wind speed there (w500, mph, from u and v) over the western US, 139-81° W and 24-54° N, at every
other 0.25° point (0.5° apart), in the manifest's "upper". The cross section's 500 mb winds are cut from the same
records to hour 120; the winds after that, and the heights, are read for this map alone. A record that fails its
checks is no data for that step, with a warning: this map never stops the update.

precip, snow and temp must all be there, or the update stops and the page keeps its last run (for HRRR or RRFS:
that model is left out). Any other field that the index lacks or lists twice at a step, or whose record fails its
checks, is written as no data for that step. A download that still fails after its retries stops the update, so
the next hourly run tries again rather than leaving a gap for 12 hours.

ECMWF data: (c) European Centre for Medium-Range Weather Forecasts (ECMWF), CC BY 4.0. GFS, GEFS, HRRR, RRFS:
NOAA/NCEP.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
import re
import sys
import threading
import time
from pathlib import Path

import eccodes
import numpy as np
import requests

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "web" / "data"

# The box the maps draw from: Colorado (37-41 N, 102.05-109.05 W) with room around it.
WEST, EAST, SOUTH, NORTH = -111.0, -100.0, 35.5, 42.5
RES = 0.25
LONS = np.round(np.arange(WEST, EAST + RES / 2, RES), 4)
LATS = np.round(np.arange(NORTH, SOUTH - RES / 2, -RES), 4)  # north to south
STEPS = list(range(0, 241, 6))  # every 6 hours out to 10 days

# HRRR and RRFS are blended onto this grid: the same box, about 3 km each way (0.035° of longitude is 3.0 km at 39° N)
FINE_DLON, FINE_DLAT = 0.035, 0.027
FINE_LONS = np.round(WEST + FINE_DLON * np.arange(int(np.ceil((EAST - WEST) / FINE_DLON)) + 1), 4)
FINE_LATS = np.round(NORTH - FINE_DLAT * np.arange(int(np.ceil((NORTH - SOUTH) / FINE_DLAT)) + 1), 4)
OPTIONAL = ("hrrr", "rrfs")      # the page goes up without these if they aren't out
LAM = set(OPTIONAL)              # the models on the 3-km Lambert grid
MODEL_STEPS = {"ecmwf": STEPS, "gfs": STEPS, "hrrr": [s for s in STEPS if s <= 48], "rrfs": [s for s in STEPS if s <= 84],
               "gefs": STEPS}
ABOUT = {"ecmwf": ("ECMWF", "ECMWF IFS, 0.25° open data"), "gfs": ("GFS", "NOAA GFS, 0.25°"),
         "hrrr": ("HRRR", "NOAA HRRR, 3 km, to hour 48"), "rrfs": ("RRFS", "NOAA RRFS, 3 km, to hour 84"),
         "gefs": ("GFS ensemble", "NOAA GEFS: the GFS run 31 times from slightly different starts, 0.25°")}
# the GFS ensemble: chances, as the share of its runs with at least this much since the run began (inches of water;
# snow at 10:1, so 1 inch of snow is 0.1 inch of water falling as snow)
GEFS_MEMBERS = ["gec00"] + [f"gep{i:02d}" for i in range(1, 31)]  # the control run and the 30 perturbed ones
GEFS_MIN = 25  # fewer whole members than this: the chance maps are left out of the run
CHANCE = {"cp01": ("precip", 0.1), "cs1": ("snow", 0.1), "cs6": ("snow", 0.6), "cs12": ("snow", 1.2)}
CHANCE_FIELDS = list(CHANCE)

BASE_FIELDS = ["precip", "snow", "temp", "dewpt", "wind", "gust", "depth", "pwat", "cloud", "cape"]
# added 2026-12-21; not every model has every one (MODEL_FIELDS)
EXTRA_FIELDS = ["prate", "ptype", "refc", "mslp", "fzl", "lcc", "mcc", "hcc", "vis", "smoke", "ltng", "hail", "asnow",
                "tmax", "tmin"]
FIELDS = BASE_FIELDS + EXTRA_FIELDS
MODEL_FIELDS = {
    "ecmwf": BASE_FIELDS + ["prate", "ptype", "mslp", "lcc", "mcc", "hcc", "tmax", "tmin"],
    "gfs": BASE_FIELDS + ["prate", "ptype", "refc", "mslp", "fzl", "lcc", "mcc", "hcc", "vis", "tmax", "tmin"],
    "hrrr": FIELDS,
    "rrfs": FIELDS,
    "gefs": CHANCE_FIELDS,
}
SCALE = {"precip": 1000, "snow": 100, "temp": 10, "dewpt": 10, "wind": 10, "gust": 10, "depth": 10,
         "pwat": 1000, "cloud": 10, "cape": 1,
         "prate": 1000, "ptype": 1, "refc": 10, "mslp": 10, "fzl": 1, "lcc": 10, "mcc": 10, "hcc": 10, "vis": 100,
         "smoke": 10, "ltng": 1000, "hail": 100, "asnow": 100, "tmax": 10, "tmin": 10,
         **{f: 10 for f in CHANCE}}  # chances in tenths of a percent
UNITS = {"precip": "in", "snow": "in", "temp": "°F", "dewpt": "°F", "wind": "mph", "gust": "mph", "depth": "in",
         "pwat": "in", "cloud": "%", "cape": "J/kg",
         "prate": "in/hr", "ptype": "type", "refc": "dBZ", "mslp": "mb", "fzl": "ft", "lcc": "%", "mcc": "%",
         "hcc": "%", "vis": "mi", "smoke": "µg/m³", "ltng": "flashes/km²/5 min", "hail": "in", "asnow": "in",
         "tmax": "°F", "tmin": "°F", **{f: "%" for f in CHANCE}}
PTYPES = ["none", "rain", "snow", "mix", "freezing rain"]  # ptype's codes 0-4
NODATA = -32768

# cross sections: pressure levels both models carry, the first five days
XS_LEVELS = [850, 700, 600, 500, 400, 300, 250, 200]
XS_STEPS = [s for s in STEPS if s <= 120]
XS_PARAMS = ("t", "r", "u", "v")
XS_KEYS = [f"{p}{lev}" for p in XS_PARAMS for lev in XS_LEVELS]  # "t850" ... "v200"
GFS_XS_VARS = {"t": "TMP", "r": "RH", "u": "UGRD", "v": "VGRD"}
XS_FIELDS = ["xt", "xr", "xu", "xv", "xsp", "xt2", "xrh2", "xu10", "xv10"]
XS_SCALE = {f: 10 for f in XS_FIELDS}  # tenths of a °C, %, m/s and hPa

# the upper-level map: 500 mb over the western US (ECMWF and GFS), every other point of their 0.25° grids. The page
# draws it in a Lambert conformal view from about 133 to 87° W (at 40° N) and 27 to 52° N (at 110° W); this box
# covers that view's corners with room to spare.
UPPER_BOX = (-139.0, -81.0, 24.0, 54.0)  # west, east, south, north
URES = 0.5
U_LONS = np.round(np.arange(UPPER_BOX[0], UPPER_BOX[1] + URES / 2, URES), 4)
U_LATS = np.round(np.arange(UPPER_BOX[3], UPPER_BOX[2] - URES / 2, -URES), 4)  # north to south
UPPER_KEYS = ("gh500", "u500", "v500")
UPPER_EXPECT = {"gh500": ("gh", "gpm"), "u500": ("u", "m s**-1"), "v500": ("v", "m s**-1")}
UPPER_FIELDS = ["z500", "w500"]
UPPER_SCALE = {"z500": 1, "w500": 10}  # meters; tenths of a mph
UPPER_UNITS = {"z500": "m", "w500": "mph"}

ECMWF = "https://data.ecmwf.int/forecasts"
GFS = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
HRRR = "https://noaa-hrrr-bdp-pds.s3.amazonaws.com"
RRFS = "https://noaa-rrfs-ops-pds.s3.amazonaws.com"
GEFS = "https://noaa-gefs-pds.s3.amazonaws.com"
HEADERS = {"User-Agent": "colorado-model-maps/1.0"}
WORKERS = {"ecmwf": 4, "gfs": 8, "hrrr": 8, "rrfs": 8, "gefs": 8}  # ECMWF counts each parallel connection against a per-user limit

M_TO_IN = 1 / 0.0254
MM_TO_IN = 1 / 25.4
MPS_TO_MPH = 3600 / 1609.344

# GRIB records each model's files must supply, by the short name ecCodes gives them, and the units they must say.
ECMWF_PARAMS = ("tp", "sf", "2t", "2d", "10u", "10v", "10fg", "10fg3", "sd", "rsn", "tcwv", "tcc", "mucape",
                "ptype", "tprate", "msl", "lcc", "mcc", "hcc", "mx2t3", "mn2t3", "mx2t6", "mn2t6")
# ECMWF's highest and lowest temperature come for the 3 hours before each step to hour 144 (so the steps between the
# page's 6-hourly ones are read too, for these alone) and the 6 hours before each step after that
ECMWF_MINMAX3_STEPS = list(range(3, 144, 6))  # 3, 9, ..., 141
# ECMWF precipitation type (code table 4.201) -> the page's: 0 none, 1 rain, 2 snow, 3 mix or ice pellets, 4 freezing
ECMWF_PTYPE = {0: 0, 1: 1, 2: 1, 11: 1, 5: 2, 6: 2, 9: 2, 4: 3, 7: 3, 8: 3, 10: 3, 3: 4, 12: 4}

# The new records from GFS, HRRR and RRFS: key -> (.idx variable, .idx level, time, GRIB2 numbers checked on decode:
# discipline, category, number, statistical processing (None = at that hour), type of first fixed surface).
# time: "inst" at the step; "max6"/"min6" the 6 hours before it; "max1"/"min1" the hour before it; "acc" since the
# run began; "t0" hour 0 only. Matched by numbers, not ecCodes names: several have none, and some numbers differ
# between models (the precipitation-type flags are 192-195 in GFS, 33-36 in HRRR and RRFS).
_LAM_NEW = {
    "prate": ("PRATE", "surface", "inst", (0, 1, 7, None, 1)),
    "fcrain": ("CRAIN", "surface", "inst", (0, 1, 33, None, 1)),
    "fcfrzr": ("CFRZR", "surface", "inst", (0, 1, 34, None, 1)),
    "fcicep": ("CICEP", "surface", "inst", (0, 1, 35, None, 1)),
    "fcsnow": ("CSNOW", "surface", "inst", (0, 1, 36, None, 1)),
    "fzl": ("HGT", "highest tropospheric freezing level", "inst", (0, 3, 5, None, 204)),
    "terrain": ("HGT", "surface", "t0", (0, 3, 5, None, 1)),
    "lcc": ("LCDC", "low cloud layer", "inst", (0, 6, 3, None, 214)),
    "mcc": ("MCDC", "middle cloud layer", "inst", (0, 6, 4, None, 224)),
    "hcc": ("HCDC", "high cloud layer", "inst", (0, 6, 5, None, 234)),
    "vis": ("VIS", "surface", "inst", (0, 19, 0, None, 1)),
    "smoke": ("MASSDEN", "8 m above ground", "inst", (0, 20, 0, None, 103)),
    "asnow": ("ASNOW", "surface", "acc", (0, 1, 29, 1, 1)),
}
NCEP_NEW = {
    "gfs": {
        "prate": ("PRATE", "surface", "inst", (0, 1, 7, None, 1)),
        "fcrain": ("CRAIN", "surface", "inst", (0, 1, 192, None, 1)),
        "fcfrzr": ("CFRZR", "surface", "inst", (0, 1, 193, None, 1)),
        "fcicep": ("CICEP", "surface", "inst", (0, 1, 194, None, 1)),
        "fcsnow": ("CSNOW", "surface", "inst", (0, 1, 195, None, 1)),
        "refc": ("REFC", "entire atmosphere", "inst", (0, 16, 196, None, 10)),
        "mslp": ("MSLET", "mean sea level", "inst", (0, 3, 192, None, 101)),  # smoother than PRMSL over the Rockies
        "fzl": _LAM_NEW["fzl"], "terrain": _LAM_NEW["terrain"],
        "lcc": _LAM_NEW["lcc"], "mcc": _LAM_NEW["mcc"], "hcc": _LAM_NEW["hcc"], "vis": _LAM_NEW["vis"],
        "tmax6": ("TMAX", "2 m above ground", "max6", (0, 0, 4, 2, 103)),
        "tmin6": ("TMIN", "2 m above ground", "min6", (0, 0, 5, 3, 103)),
    },
    "hrrr": {**_LAM_NEW, "refc": ("REFC", "entire atmosphere", "inst", (0, 16, 196, None, 10)),
             "mslp": ("MSLMA", "mean sea level", "inst", (0, 3, 198, None, 101))},
    "rrfs": {**_LAM_NEW, "refc": ("REFC", "entire atmosphere (considered as a single layer)", "inst", (0, 16, 5, None, 200)),
             "mslp": ("MSLET", "mean sea level", "inst", (0, 3, 192, None, 101))},
}
# HRRR and RRFS, read from every hourly file: highs and lows (HRRR has no max/min temperature record, so its hourly
# temperature), lightning and hail (the largest of the six hourly values goes on each 6-hourly map)
HOURLY = {
    "hrrr": {"t2h": ("TMP", "2 m above ground", "inst", (0, 0, 0, None, 103)),
             "ltngh": ("LTNG", "entire atmosphere", "inst", (0, 17, 192, None, 10)),
             "hailh": ("HAIL", "surface", "max1", (0, 1, 31, 2, 1))},
    "rrfs": {"tmaxh": ("TMAX", "2 m above ground", "max1", (0, 0, 4, 2, 103)),
             "tminh": ("TMIN", "2 m above ground", "min1", (0, 0, 5, 3, 103)),
             "ltngh": ("LTNG", "entire atmosphere", "max1", (0, 17, 192, 2, 10)),
             "hailh": ("HAIL", "surface", "max1", (0, 1, 31, 2, 1))},
}
NEAREST = {"fcrain", "fcfrzr", "fcicep", "fcsnow"}  # yes/no flags: taken from the nearest 3-km point, never blended
# RRFS lists several aerosols under MASSDEN at 8 m (dust, and averages of all of them); its smoke is the organic matter
# (aerosol type 62010). HRRR lists only smoke there, with no aerosol type.
EXTRA_LABEL = {("rrfs", "smoke"): "aerosol=Particulate organic matter dry"}
AEROSOL = {("rrfs", "smoke"): 62010}
GFS_INSTANT = {  # instantaneous records: short name -> (variable, level) in the .idx file
    "2t": ("TMP", "2 m above ground"),
    "2d": ("DPT", "2 m above ground"),
    "10u": ("UGRD", "10 m above ground"),
    "10v": ("VGRD", "10 m above ground"),
    "gust": ("GUST", "surface"),
    "sde": ("SNOD", "surface"),
    "pwat": ("PWAT", "entire atmosphere (considered as a single layer)"),
    "tcc": ("TCDC", "entire atmosphere"),
    "cape": ("CAPE", "180-0 mb above ground"),
}
LAM_INSTANT = {k: v for k, v in GFS_INSTANT.items() if k != "tcc"}  # HRRR and RRFS label these as GFS does
LAM_CLOUD = {"hrrr": "entire atmosphere", "rrfs": "entire atmosphere (considered as a single layer)"}  # TCDC's level
LAM_SNOW = {"hrrr": "WEASD", "rrfs": "TSNOWP"}  # their snowfall since the run began, as water (the "0-N hour acc" record)
LAM_EXPECT = {  # key -> (ecCodes short name, units); the snowfall records are matched by their GRIB2 numbers
    "2t": ("2t", "K"), "2d": ("2d", "K"), "10u": ("10u", "m s**-1"), "10v": ("10v", "m s**-1"),
    "gust": ("gust", "m s**-1"), "sde": ("sde", "m"), "pwat": ("pwat", "kg m**-2"), "cape": ("cape", "J kg**-1"),
    "tcc": ("tcc", "%"), "tp": ("tp", "kg m**-2"),
}
# (discipline, category, number, statistical processing): 0-1-13 water equivalent of snow, 0-1-50 total snow
# precipitation, both kg m-2, both accumulated (1). Numbers rather than ecCodes names: RRFS's has none, and HRRR's
# ("sdwe") depends on the tables of whichever ecCodes the job installs.
SNOW_WE = {"hrrr": ((0, 1, 13, 1), None), "rrfs": ((0, 1, 50, 1), None)}
CORE = {"ecmwf": {"tp", "sf", "2t"}, "gfs": {"tp", "csnow", "2t"},  # the update stops without these
        "hrrr": {"tp", "snowwe", "2t"}, "rrfs": {"tp", "snowwe", "2t"}}  # (HRRR, RRFS: that model is left out)
ACCUMULATED = ("tp", "sf", "csnow", "snowwe")  # nothing at hour 0

# HRRR's and RRFS's grid: NOAA's 3-km lower-48 Lambert conformal grid, tangent at 38.5° N, centered on 97.5° W, on a
# sphere. Every message's keys must match these.
LAMBERT = {"gridType": "lambert", "Nx": 1799, "Ny": 1059, "LaDInDegrees": 38.5, "LoVInDegrees": 262.5,
           "Latin1InDegrees": 38.5, "Latin2InDegrees": 38.5, "DxInMetres": 3000.0, "DyInMetres": 3000.0,
           "latitudeOfFirstGridPointInDegrees": 21.138123, "longitudeOfFirstGridPointInDegrees": 237.280472,
           "iScansNegatively": 0, "jScansPositively": 1, "jPointsAreConsecutive": 0, "shapeOfTheEarth": 6,
           "radius": 6371229}
EXPECT_UNITS = {
    ("ecmwf", "tp"): "m", ("ecmwf", "sf"): "m of water equivalent", ("ecmwf", "2t"): "K", ("ecmwf", "2d"): "K",
    ("ecmwf", "10u"): "m s**-1", ("ecmwf", "10v"): "m s**-1", ("ecmwf", "10fg"): "m s**-1",
    ("ecmwf", "10fg3"): "m s**-1", ("ecmwf", "sd"): "m of water equivalent", ("ecmwf", "rsn"): "kg m**-3",
    ("ecmwf", "tcwv"): "kg m**-2", ("ecmwf", "tcc"): "(0 - 1)", ("ecmwf", "mucape"): "J kg**-1",
    ("gfs", "tp"): "kg m**-2", ("gfs", "csnow"): "(Code table 4.222)", ("gfs", "2t"): "K", ("gfs", "2d"): "K",
    ("gfs", "10u"): "m s**-1", ("gfs", "10v"): "m s**-1", ("gfs", "gust"): "m s**-1", ("gfs", "sde"): "m",
    ("gfs", "pwat"): "kg m**-2", ("gfs", "tcc"): "%", ("gfs", "cape"): "J kg**-1",
    ("ecmwf", "ptype"): "(Code table 4.201)", ("ecmwf", "tprate"): "kg m**-2 s**-1", ("ecmwf", "msl"): "Pa",
    ("ecmwf", "lcc"): "(0 - 1)", ("ecmwf", "mcc"): "(0 - 1)", ("ecmwf", "hcc"): "(0 - 1)",
    ("ecmwf", "mx2t3"): "K", ("ecmwf", "mn2t3"): "K", ("ecmwf", "mx2t6"): "K", ("ecmwf", "mn2t6"): "K",
    **{(m, s): u for m in ("ecmwf", "gfs")
       for s, u in (("t", "K"), ("r", "%"), ("u", "m s**-1"), ("v", "m s**-1"), ("sp", "Pa"))},
}


def ident(key: str) -> tuple[str, int | None]:
    """A record's key -> (ecCodes short name, pressure level or None): "t500" -> ("t", 500), "sp" -> ("sp", None)."""
    m = re.fullmatch(r"([truv])(\d{3})", key)
    return (m.group(1), int(m.group(2))) if m else (key, None)

_local = threading.local()
_bytes = {"ecmwf": 0, "gfs": 0, "hrrr": 0, "rrfs": 0, "gefs": 0}
_members: dict[str, int] = {}  # the ensemble's members used this run
_upper: dict[str, dict[str, np.ndarray]] = {}  # model -> the upper-level map's fields [step][row][col]
_hourly_bytes = {"hrrr": 0, "rrfs": 0}
_lock = threading.Lock()


class Missing(Exception):
    """The file isn't there (yet)."""


class BadData(RuntimeError):
    """A file is there but isn't what it should be: a record missing from its index, or failing its checks."""


class DownloadError(RuntimeError):
    """A server answered a byte-range request with something else."""


def warn(msg: str) -> None:
    print(f"warning: {msg}", flush=True)


def session() -> requests.Session:
    s = getattr(_local, "s", None)
    if s is None:
        s = _local.s = requests.Session()
        s.headers.update(HEADERS)
    return s


def get(url: str, rng: tuple[int, int] | None = None, tries: int = 6) -> bytes:
    """GET a file, or one byte range of it (end inclusive). A range request must come back as HTTP 206 with
    exactly that many bytes: a server that ignored the range would send the whole file (~100 MB for ECMWF)."""
    for k in range(tries):
        try:
            headers = {"Range": f"bytes={rng[0]}-{rng[1]}"} if rng else {}
            with session().get(url, headers=headers, timeout=90, stream=True) as r:
                if r.status_code in (403, 404):
                    raise Missing(url)
                if r.status_code in (429, 500, 502, 503, 504):
                    raise requests.HTTPError(f"HTTP {r.status_code} for {url}")
                r.raise_for_status()
                if rng and r.status_code != 206:
                    raise DownloadError(f"{url}: asked for bytes {rng[0]}-{rng[1]}, got HTTP {r.status_code}")
                body = r.content
            if rng and len(body) != rng[1] - rng[0] + 1:
                raise DownloadError(f"{url}: asked for {rng[1] - rng[0] + 1} bytes, got {len(body)}")
            return body
        except (requests.ConnectionError, requests.Timeout, requests.HTTPError):
            if k == tries - 1:
                raise
            time.sleep(min(2 ** k, 20))  # rides out a server resetting connections for up to about a minute
    raise AssertionError("unreachable")


def exists(url: str, tries: int = 6) -> bool:
    """Whether a file is there. Retried like get(): six of the first 157 hourly runs failed here on a single
    'connection reset by peer'."""
    for k in range(tries):
        try:
            r = session().head(url, timeout=30)
            if r.status_code in (405, 501):  # no HEAD: ask for the first byte instead
                with session().get(url, headers={"Range": "bytes=0-0"}, timeout=30, stream=True) as g:
                    return g.status_code in (200, 206)
            if r.status_code in (429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {r.status_code} for {url}")
            return r.status_code == 200
        except (requests.ConnectionError, requests.Timeout, requests.HTTPError):
            if k == tries - 1:
                raise
            time.sleep(min(2 ** k, 20))
    raise AssertionError("unreachable")


# ---- where the files are -------------------------------------------------------------------------------------

def ecmwf_url(run: dt.datetime, step: int, ext: str) -> str:
    d, h = run.strftime("%Y%m%d"), run.strftime("%H")
    return f"{ECMWF}/{d}/{h}z/ifs/0p25/oper/{d}{h}0000-{step}h-oper-fc.{ext}"


def gfs_url(run: dt.datetime, step: int, ext: str = "") -> str:
    d, h = run.strftime("%Y%m%d"), run.strftime("%H")
    return f"{GFS}/gfs.{d}/{h}/atmos/gfs.t{h}z.pgrb2.0p25.f{step:03d}{ext}"


def lam_url(model: str, run: dt.datetime, step: int, ext: str = "") -> str:
    """HRRR's 2-D fields file (two-digit hours) or RRFS's 3-km lower-48 one (three-digit hours)."""
    d, h = run.strftime("%Y%m%d"), run.strftime("%H")
    if model == "hrrr":
        return f"{HRRR}/hrrr.{d}/conus/hrrr.t{h}z.wrfsfcf{step:02d}.grib2{ext}"
    return f"{RRFS}/rrfs.{d}/{h}/rrfs.t{h}z.2dfld.3km.f{step:03d}.conus.grib2{ext}"


def url_of(model: str, run: dt.datetime, step: int) -> str:
    if model == "ecmwf":
        return ecmwf_url(run, step, "grib2")
    return gfs_url(run, step) if model == "gfs" else lam_url(model, run, step)


def ecmwf_ranges(run: dt.datetime, step: int) -> dict[str, tuple[int, int]]:
    """Byte ranges of the wanted records in one ECMWF file, from its JSON-lines index. A record listed twice is
    dropped (and is an error if it is a core one)."""
    want: dict[str, tuple[int, int]] = {}
    twice = set()
    for line in get(ecmwf_url(run, step, "index")).decode().splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        key = None
        if r.get("levtype") == "sfc" and r["param"] in ECMWF_PARAMS:
            key = r["param"]
        elif step in XS_STEPS and r.get("levtype") == "sfc" and r["param"] == "sp":
            key = "sp"
        elif (step in XS_STEPS and r.get("levtype") == "pl" and r["param"] in XS_PARAMS
              and str(r.get("levelist")) in {str(lev) for lev in XS_LEVELS}):
            key = f"{r['param']}{r['levelist']}"
        elif (r.get("levtype") == "pl" and str(r.get("levelist")) == "500"
              and (r["param"] == "gh" or (r["param"] in ("u", "v") and step not in XS_STEPS))):
            key = f"{r['param']}500"  # the upper-level map (to hour 120 it shares the cross section's winds)
        if key:
            if key in want:
                twice.add(key)
            start = int(r["_offset"])
            want[key] = (start, start + int(r["_length"]) - 1)
    for p in twice:
        want.pop(p)
        warn(f"ECMWF step {step}: {p} listed twice; left out")
    return want


def when_label(kind: str, step: int) -> set[str]:
    """The .idx time labels a new record of this kind has at this step."""
    if kind == "inst":
        return {"anl" if step == 0 else f"{step} hour fcst"}
    if kind == "t0":
        return {"anl"} if step == 0 else set()
    if kind == "acc":
        return ({f"0-{step} hour acc fcst"} | ({f"0-{step // 24} day acc fcst"} if step % 24 == 0 else set())) if step else set()
    span = 6 if kind.endswith("6") else 1
    if step < span:
        return set()
    return {f"{step - span}-{step} hour {'max' if kind.startswith('max') else 'min'} fcst"}


def match_new(model: str, recs: list[list[str]], spec: dict, step: int, found: dict[str, list[int]]) -> None:
    """Add the rows of the new records (spec) found in an NCEP index to found."""
    labels = {key: when_label(kind, step) for key, (_, _, kind, _) in spec.items()}
    for i, r in enumerate(recs):
        for key, (var, level, _, _) in spec.items():
            extra = EXTRA_LABEL.get((model, key))
            if r[3] == var and r[4] == level and r[5] in labels[key] and (not extra or (len(r) > 6 and r[6] == extra)):
                found.setdefault(key, []).append(i)


def gfs_ranges(run: dt.datetime, step: int) -> dict[str, tuple[int, int]]:
    """Byte ranges of the wanted records in one GFS file, from its text index (a record runs to the next record's
    offset). Each instantaneous record must match exactly once."""
    recs = [l.split(":") for l in get(gfs_url(run, step, ".idx")).decode().splitlines() if l.strip()]
    offsets = [int(r[1]) for r in recs]
    when_t = "anl" if step == 0 else f"{step} hour fcst"
    totals = {f"0-{step} hour acc fcst"} | ({f"0-{step // 24} day acc fcst"} if step and step % 24 == 0 else set())
    found: dict[str, list[int]] = {}
    for i, r in enumerate(recs):
        var, level, when = r[3], r[4], r[5]
        for short, (v, lev) in GFS_INSTANT.items():
            if var == v and level == lev and when == when_t:
                found.setdefault(short, []).append(i)
        if step and var == "APCP" and level == "surface" and when in totals:
            found["tp"] = [i]  # the run total; at f006 the 6-hour bucket shares its label and its values
        if step and var == "CSNOW" and level == "surface" and when == f"{step - 6}-{step} hour ave fcst":
            found.setdefault("csnow", []).append(i)
        if step in XS_STEPS and when == when_t:  # cross sections
            if level.endswith(" mb") and level[:-3] in {str(lev) for lev in XS_LEVELS}:
                for p, v in GFS_XS_VARS.items():
                    if var == v:
                        found.setdefault(f"{p}{level[:-3]}", []).append(i)
            if var == "PRES" and level == "surface":
                found.setdefault("sp", []).append(i)
        if level == "500 mb" and when == when_t:  # the upper-level map (to hour 120 it shares the cross section's winds)
            if var == "HGT":
                found.setdefault("gh500", []).append(i)
            elif step not in XS_STEPS and var in ("UGRD", "VGRD"):
                found.setdefault("u500" if var == "UGRD" else "v500", []).append(i)
    match_new("gfs", recs, NCEP_NEW["gfs"], step, found)
    want = {}
    for short, rows in found.items():
        if len(rows) != 1:
            warn(f"GFS f{step:03d}: {short} matches {len(rows)} records; left out")
            continue
        i = rows[0]
        if i + 1 == len(recs):
            warn(f"GFS f{step:03d}: {short} is the file's last record; its length is unknown; left out")
            continue
        want[short] = (offsets[i], offsets[i + 1] - 1)
    return want


def lam_ranges(model: str, run: dt.datetime, step: int) -> dict[str, tuple[int, int]]:
    """The same for HRRR's and RRFS's text indexes. Every record must match exactly once: RRFS also lists an
    hour-average cloud cover and both list the last hour's precipitation, under labels these don't match."""
    recs = [l.split(":") for l in get(lam_url(model, run, step, ".idx")).decode().splitlines() if l.strip()]
    offsets = [int(r[1]) for r in recs]
    when_t = "anl" if step == 0 else f"{step} hour fcst"
    totals = {f"0-{step} hour acc fcst"} | ({f"0-{step // 24} day acc fcst"} if step and step % 24 == 0 else set())
    instant = {**LAM_INSTANT, "tcc": ("TCDC", LAM_CLOUD[model])}
    found: dict[str, list[int]] = {}
    for i, r in enumerate(recs):
        var, level, when = r[3], r[4], r[5]
        for short, (v, lev) in instant.items():
            if var == v and level == lev and when == when_t:
                found.setdefault(short, []).append(i)
        if step and level == "surface" and when in totals:
            if var == "APCP":
                found.setdefault("tp", []).append(i)
            elif var == LAM_SNOW[model]:
                found.setdefault("snowwe", []).append(i)
    match_new(model, recs, NCEP_NEW[model], step, found)
    want = {}
    for short, rows in found.items():
        if len(rows) != 1:
            warn(f"{model} f{step:03d}: {short} matches {len(rows)} records; left out")
            continue
        i = rows[0]
        if i + 1 == len(recs):
            warn(f"{model} f{step:03d}: {short} is the file's last record; its length is unknown; left out")
            continue
        want[short] = (offsets[i], offsets[i + 1] - 1)
    return want


def ranges_of(model: str, run: dt.datetime, step: int) -> dict[str, tuple[int, int]]:
    if model == "ecmwf":
        return ecmwf_ranges(run, step)
    return gfs_ranges(run, step) if model == "gfs" else lam_ranges(model, run, step)


# ---- the 3-km grid -------------------------------------------------------------------------------------------

def lambert_ij(lat: np.ndarray, lon: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Latitude and longitude (degrees) -> fractional (i, j) on the 3-km grid: i counts points east from its first
    point, j north. Spherical Lambert conformal projection with one standard parallel (Snyder 1987, eqs 15-1 to 15-4
    with n = sin of that parallel)."""
    phi1 = np.radians(LAMBERT["Latin1InDegrees"])
    n = np.sin(phi1)
    f = np.cos(phi1) * np.tan(np.pi / 4 + phi1 / 2) ** n / n
    lon0 = LAMBERT["LoVInDegrees"]

    def xy(la, lo):
        rho = LAMBERT["radius"] * f / np.tan(np.pi / 4 + np.radians(la) / 2) ** n
        theta = n * np.radians((np.asarray(lo, float) - lon0 + 180) % 360 - 180)
        return rho * np.sin(theta), -rho * np.cos(theta)

    x1, y1 = xy(LAMBERT["latitudeOfFirstGridPointInDegrees"], LAMBERT["longitudeOfFirstGridPointInDegrees"])
    x, y = xy(np.asarray(lat, float), lon)
    return (x - x1) / LAMBERT["DxInMetres"], (y - y1) / LAMBERT["DyInMetres"]


_weights = None


def fine_weights() -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """For each point of the fine grid (rows north to south): the 3-km grid cell it falls in (i0, j0, its
    southwest corner) and how far across it (wx, wy, 0-1)."""
    global _weights
    if _weights is None:
        lat2, lon2 = np.meshgrid(FINE_LATS, FINE_LONS, indexing="ij")
        fi, fj = lambert_ij(lat2, lon2)
        i0, j0 = np.floor(fi).astype(np.int64), np.floor(fj).astype(np.int64)
        if i0.min() < 0 or j0.min() < 0 or i0.max() + 1 >= LAMBERT["Nx"] or j0.max() + 1 >= LAMBERT["Ny"]:
            raise RuntimeError("the box isn't inside the 3-km grid")
        _weights = (i0, j0, fi - i0, fj - j0)
    return _weights


def regrid_nearest(values: np.ndarray) -> np.ndarray:
    """A 3-km field -> the fine grid, each point taking the nearest 3-km point's value (for yes/no flags)."""
    i0, j0, wx, wy = fine_weights()
    v = values.reshape(LAMBERT["Ny"], LAMBERT["Nx"])
    return v[j0 + (wy >= 0.5), i0 + (wx >= 0.5)].astype(np.float64)


def regrid(values: np.ndarray, missing: float | None) -> np.ndarray:
    """One 3-km field (the message's values, west to east within rows, south to north) -> the fine grid. A point
    next to a missing value is no data (NaN): RRFS's snow depth has none at a few lake points (Flaming Gorge). More than
    1% of the box missing is an error."""
    i0, j0, wx, wy = fine_weights()
    v = values.reshape(LAMBERT["Ny"], LAMBERT["Nx"])
    a, b, c, d = v[j0, i0], v[j0, i0 + 1], v[j0 + 1, i0], v[j0 + 1, i0 + 1]
    out = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy
    if missing is not None:
        gap = (a == missing) | (b == missing) | (c == missing) | (d == missing)
        if gap.mean() > 0.01:
            raise BadData(f"{gap.mean():.1%} of the box is missing")
        out[gap] = np.nan
    return out


# ---- decoding ------------------------------------------------------------------------------------------------

def step_ok(model: str, short: str, step: int, sr: str) -> bool:
    """Whether a message's step range is the one this field should have at this step."""
    if short in ("mx2t3", "mn2t3"):
        return sr == f"{step - 3}-{step}"
    if short in ("mx2t6", "mn2t6"):
        return sr == f"{step - 6}-{step}"
    if short in ("tp", "sf", "snowwe"):
        return sr in ("0", "0-0") if step == 0 else sr == f"0-{step}"
    if short == "csnow":
        return sr == f"{step - 6}-{step}"
    if short in ("10fg", "10fg3"):  # a window ending at the step; its length is recorded
        return sr == "0" if step == 0 else sr.endswith(f"-{step}")
    return sr == str(step)


def decode(model: str, buf: bytes, key: str, step: int) -> tuple[np.ndarray, str]:
    """One GRIB2 message (bytes) -> (the box around Colorado, rows north to south; its step range). The grid's
    origin, spacing and scan direction are read from the message itself, and its field, pressure level (for a key
    like "t500"), step and units checked."""
    short, plevel = ident(key)
    spec = NCEP_NEW.get(model, {}).get(key) or HOURLY.get(model, {}).get(key)
    if spec:
        return decode_new(model, buf, key, step, spec)
    if model in LAM:
        want, units = SNOW_WE[model] if key == "snowwe" else LAM_EXPECT[key]
    else:
        want, units = short, EXPECT_UNITS[(model, short)]
    gid = eccodes.codes_new_from_message(buf)
    try:
        eccodes.codes_set(gid, "stepUnits", "h")  # so stepRange reads in hours even for a "0-1 day" record
        g = lambda k: eccodes.codes_get(gid, k)  # noqa: E731
        info = {k: g(k) for k in ("shortName", "units", "stepRange", "gridType", "typeOfLevel", "level")}
        if isinstance(want, str):
            name = info["shortName"]
        else:
            stat = g("typeOfStatisticalProcessing") if eccodes.codes_is_defined(gid, "typeOfStatisticalProcessing") else None
            name = (g("discipline"), g("parameterCategory"), g("parameterNumber"), stat)
        if model in LAM:
            lam = {k: g(k) for k in LAMBERT}
        else:
            ni, nj = g("Ni"), g("Nj")
            lat0, lon0 = g("latitudeOfFirstGridPointInDegrees"), g("longitudeOfFirstGridPointInDegrees")
            di, dj = g("iDirectionIncrementInDegrees"), g("jDirectionIncrementInDegrees")
            ineg, jpos = g("iScansNegatively"), g("jScansPositively")
        bitmap = g("bitmapPresent")
        values = eccodes.codes_get_values(gid)
        missing = g("missingValue")
    finally:
        eccodes.codes_release(gid)

    if name != want or not step_ok(model, short, step, info["stepRange"]):
        raise BadData(f"{model} step {step}: expected {want}, message is {name} {info['stepRange']}")
    if plevel is not None and (info["typeOfLevel"] != "isobaricInhPa" or info["level"] != plevel):
        raise BadData(f"{model} step {step}: expected {short} at {plevel} hPa, message is at "
                      f"{info['typeOfLevel']} {info['level']}")
    if units is not None and info["units"] != units:
        raise BadData(f"{model} {key}: units {info['units']!r}, expected {units!r}")
    if model in LAM:
        off = {k: v for k, v in lam.items()
               if (abs(v - LAMBERT[k]) > 1e-6 if isinstance(LAMBERT[k], float) else v != LAMBERT[k])}
        if off:
            raise BadData(f"{model} {key}: not the 3-km grid ({off})")
        return regrid(values, missing if bitmap else None), info["stepRange"]
    if info["gridType"] != "regular_ll" or abs(di - RES) > 1e-9 or abs(dj - RES) > 1e-9:
        raise BadData(f"{model} {short}: grid {info['gridType']} {di}x{dj}, expected regular_ll {RES}")

    grid = values.reshape(nj, ni)
    lats = np.round(lat0 + (1 if jpos else -1) * dj * np.arange(nj), 4)
    lons = np.round(((lon0 + (-1 if ineg else 1) * di * np.arange(ni)) + 180) % 360 - 180, 4)
    row = {v: i for i, v in enumerate(lats)}
    col = {v: i for i, v in enumerate(lons)}
    try:
        rows = [row[v] for v in LATS]
        cols = [col[v] for v in LONS]
    except KeyError as e:
        raise BadData(f"{model} {short}: grid has no point at {e}") from None
    box = grid[np.ix_(rows, cols)].astype(np.float64)
    if bitmap and np.any(box == missing):
        raise BadData(f"{model} {short} {info['stepRange']}: missing values inside the box")
    return box, info["stepRange"]


def decode_new(model: str, buf: bytes, key: str, step: int, spec: tuple) -> tuple[np.ndarray, str]:
    """One of the new GFS, HRRR or RRFS records: checked by its GRIB2 numbers, step range and grid, then cropped
    (GFS) or regridded (HRRR, RRFS; flags from the nearest point)."""
    _, _, kind, (disc, cat, num, stat, sfc) = spec
    gid = eccodes.codes_new_from_message(buf)
    try:
        eccodes.codes_set(gid, "stepUnits", "h")
        g = lambda k: eccodes.codes_get(gid, k)  # noqa: E731
        got = (g("discipline"), g("parameterCategory"), g("parameterNumber"),
               g("typeOfStatisticalProcessing") if eccodes.codes_is_defined(gid, "typeOfStatisticalProcessing") else None,
               eccodes.codes_get_long(gid, "typeOfFirstFixedSurface"))  # a number, not its abbreviation ("sfc")
        sr = g("stepRange")
        aerosol = eccodes.codes_get_long(gid, "aerosolType") if eccodes.codes_is_defined(gid, "aerosolType") else None
        if model in LAM:
            lam = {k: g(k) for k in LAMBERT}
        else:
            geom = {k: g(k) for k in ("gridType", "Ni", "Nj", "latitudeOfFirstGridPointInDegrees",
                                      "longitudeOfFirstGridPointInDegrees", "iDirectionIncrementInDegrees",
                                      "jDirectionIncrementInDegrees", "iScansNegatively", "jScansPositively")}
        bitmap = g("bitmapPresent")
        values = eccodes.codes_get_values(gid)
        missing = g("missingValue")
    finally:
        eccodes.codes_release(gid)
    if got != (disc, cat, num, stat, sfc):
        raise BadData(f"{model} {key} step {step}: GRIB2 numbers {got}, expected {(disc, cat, num, stat, sfc)}")
    if (model, key) in AEROSOL and aerosol != AEROSOL[(model, key)]:
        raise BadData(f"{model} {key} step {step}: aerosol type {aerosol}, expected {AEROSOL[(model, key)]}")
    want_sr = {"inst": str(step), "t0": "0", "acc": f"0-{step}"}.get(kind) or f"{step - (6 if kind.endswith('6') else 1)}-{step}"
    if sr != want_sr and not (kind in ("inst", "t0") and step == 0 and sr in ("0", "0-0")):
        raise BadData(f"{model} {key} step {step}: step range {sr}, expected {want_sr}")
    if model in LAM:
        off = {k: v for k, v in lam.items()
               if (abs(v - LAMBERT[k]) > 1e-6 if isinstance(LAMBERT[k], float) else v != LAMBERT[k])}
        if off:
            raise BadData(f"{model} {key}: not the 3-km grid ({off})")
        if key in NEAREST:
            return regrid_nearest(values), sr
        return regrid(values, missing if bitmap else None), sr
    if geom["gridType"] != "regular_ll" or abs(geom["iDirectionIncrementInDegrees"] - RES) > 1e-9:
        raise BadData(f"{model} {key}: grid {geom['gridType']}, expected regular_ll {RES}")
    grid = values.reshape(geom["Nj"], geom["Ni"])
    lats = np.round(geom["latitudeOfFirstGridPointInDegrees"] + (1 if geom["jScansPositively"] else -1) * RES * np.arange(geom["Nj"]), 4)
    lons = np.round(((geom["longitudeOfFirstGridPointInDegrees"] + (-1 if geom["iScansNegatively"] else 1) * RES
                      * np.arange(geom["Ni"])) + 180) % 360 - 180, 4)
    row = {v: i for i, v in enumerate(lats)}
    col = {v: i for i, v in enumerate(lons)}
    try:
        box = grid[np.ix_([row[v] for v in LATS], [col[v] for v in LONS])].astype(np.float64)
    except KeyError as e:
        raise BadData(f"{model} {key}: grid has no point at {e}") from None
    if bitmap and np.any(box == missing):
        box[box == missing] = np.nan
    return box, sr


def decode_upper(model: str, buf: bytes, key: str, step: int) -> np.ndarray:
    """A 500 mb record -> the western-US box of the upper-level map, every other 0.25° point, rows north to south,
    after checking its name, units, level, step and grid."""
    want = UPPER_EXPECT[key]
    gid = eccodes.codes_new_from_message(buf)
    try:
        eccodes.codes_set(gid, "stepUnits", "h")
        g = lambda k: eccodes.codes_get(gid, k)  # noqa: E731
        info = {k: g(k) for k in ("shortName", "units", "typeOfLevel", "level", "stepRange", "gridType", "Ni", "Nj",
                                  "latitudeOfFirstGridPointInDegrees", "longitudeOfFirstGridPointInDegrees",
                                  "iDirectionIncrementInDegrees", "jDirectionIncrementInDegrees",
                                  "iScansNegatively", "jScansPositively")}
        bitmap = g("bitmapPresent")
        values = eccodes.codes_get_values(gid)
    finally:
        eccodes.codes_release(gid)
    if (info["shortName"], info["units"]) != want or info["typeOfLevel"] != "isobaricInhPa" or info["level"] != 500:
        raise BadData(f"expected {want} at 500 hPa, message is {info['shortName']} ({info['units']}) at "
                      f"{info['typeOfLevel']} {info['level']}")
    if info["stepRange"] != str(step):
        raise BadData(f"step range {info['stepRange']}, expected {step}")
    if (info["gridType"] != "regular_ll" or abs(info["iDirectionIncrementInDegrees"] - RES) > 1e-9
            or abs(info["jDirectionIncrementInDegrees"] - RES) > 1e-9):
        raise BadData(f"grid {info['gridType']}, expected regular_ll {RES}")
    if bitmap:
        raise BadData("has missing values")
    grid = values.reshape(info["Nj"], info["Ni"])
    lats = np.round(info["latitudeOfFirstGridPointInDegrees"] + (1 if info["jScansPositively"] else -1) * RES * np.arange(info["Nj"]), 4)
    lons = np.round(((info["longitudeOfFirstGridPointInDegrees"] + (-1 if info["iScansNegatively"] else 1) * RES
                      * np.arange(info["Ni"])) + 180) % 360 - 180, 4)
    row = {v: i for i, v in enumerate(lats)}
    col = {v: i for i, v in enumerate(lons)}
    try:
        return grid[np.ix_([row[v] for v in U_LATS], [col[v] for v in U_LONS])].astype(np.float64)
    except KeyError as e:
        raise BadData(f"grid has no point at {e}") from None


def daily(windows: list[tuple[int, int, np.ndarray]], steps: list[int], last: int, run: dt.datetime, how) -> np.ndarray:
    """Each step's day's highest (how=np.max) or lowest value. A day runs 06z to 06z (11 PM to 11 PM MST), so its
    windows end on the models' 00/06/12/18z boundaries; a step on a boundary belongs to the day that ends there.
    windows: (start, end, grid) in hours since the run began (start == end: a value at that hour). A day the run
    doesn't cover from end to end, or with a window missing, is no data."""
    b0 = (6 - run.hour) % 24
    shape = windows[0][2].shape
    out = np.full((len(steps), *shape), np.nan)
    days: dict[int, np.ndarray | None] = {}
    for k, s in enumerate(steps):
        ds = b0 + 24 * int(np.floor((s - b0 - 0.5) / 24))
        if ds not in days:
            de, grids = ds + 24, None
            if ds >= 0 and de <= last:
                inside = [g for a, b, g in windows if ds <= a and b <= de and b > ds]
                cover = sum(b - a for a, b, _ in windows if ds <= a and b <= de and b > ds and b > a)
                instants = sum(1 for a, b, _ in windows if a == b and ds < b <= de)
                if inside and (cover == 24 or instants == 24) and not any(np.isnan(g).all() for g in inside):
                    grids = how(np.stack(inside), axis=0)
            days[ds] = grids
        if days[ds] is not None:
            out[k] = days[ds]
    return out


def window_hours(sr: str) -> int:
    a, _, b = sr.partition("-")
    return int(b) - int(a) if b else 0


def fetch_model(model: str, run: dt.datetime) -> tuple[dict[str, np.ndarray], list[int], dict[str, np.ndarray] | None]:
    """Every step of one run -> ({field: array [step][row][col] in display units, NaN = no data},
    gust window in hours at each step, {cross-section field: array over XS_STEPS}, or None for HRRR and RRFS)."""
    steps = MODEL_STEPS[model]
    ny, nx = (len(FINE_LATS), len(FINE_LONS)) if model in LAM else (len(LATS), len(LONS))
    if model == "ecmwf":
        shorts = (*ECMWF_PARAMS, *XS_KEYS, "sp")
    elif model == "gfs":
        shorts = (*GFS_INSTANT, "tp", "csnow", *XS_KEYS, "sp")
    else:
        shorts = (*LAM_INSTANT, "tcc", "tp", "snowwe")
    shorts = (*shorts, *NCEP_NEW.get(model, {}))
    raw = {k: np.full((len(steps), ny, nx), np.nan) for k in shorts}
    windows = {k: [0] * len(steps) for k in ("10fg", "10fg3")}
    up = None if model in LAM else {k: np.full((len(steps), len(U_LATS), len(U_LONS)), np.nan) for k in UPPER_KEYS}

    def one(job):
        k, step, short, rng = job
        buf = get(url_of(model, run, step), rng)  # a failed download stops the update; the next hourly run tries again
        with _lock:
            _bytes[model] += len(buf)
        upper = None
        if up is not None and short in UPPER_KEYS:  # cut once more for the upper-level map, which never stops the update
            try:
                upper = decode_upper(model, buf, short, step)
            except Exception as e:  # noqa: BLE001
                warn(f"{model} step {step} {short} (upper-level map): {e}; left out")
        if short == "gh500" or (short in ("u500", "v500") and step not in XS_STEPS):
            return k, short, None, "", upper  # read for the upper-level map alone
        try:
            return k, short, *decode(model, buf, short, step), upper
        except Exception as e:  # noqa: BLE001  a record that fails its checks
            if short in CORE[model]:
                raise
            warn(f"{model} step {step} {short}: {e}; left out")
            return k, short, None, "", upper

    with cf.ThreadPoolExecutor(WORKERS[model]) as ex:
        ranges = list(ex.map(lambda s: ranges_of(model, run, s), steps))
        for k, step in enumerate(steps):
            need = {s for s in CORE[model] if not (step == 0 and s in ACCUMULATED)}
            if need - set(ranges[k]):
                raise BadData(f"{model} step {step}: index lacks {sorted(need - set(ranges[k]))}")
        jobs = [(k, step, short, rng) for k, step in enumerate(steps) for short, rng in ranges[k].items()
                if not (step == 0 and short in ("mx2t3", "mn2t3", "mx2t6", "mn2t6"))]  # hour 0's index lists 0-3 h ones
        for k, short, box, sr, upper in ex.map(one, jobs):
            if box is not None:
                raw[short][k] = box
                if short in windows:
                    windows[short][k] = window_hours(sr)
            if upper is not None:
                up[short][k] = upper
        minmax3 = {}  # ECMWF: the highest and lowest temperature of the 3 hours before the in-between steps
        if model == "ecmwf":
            extra = list(ex.map(lambda st: (st, ecmwf_ranges(run, st)), ECMWF_MINMAX3_STEPS))
            xjobs = [(st, st, key, rng[key]) for st, rng in extra for key in ("mx2t3", "mn2t3") if key in rng]
            for st, key, box, _, _ in ex.map(one, xjobs):
                if box is not None:
                    minmax3[(key, st)] = box
    hourly = fetch_hourly(model, run) if model in HOURLY else {}

    # accumulations are zero when a run begins
    for short in ACCUMULATED:
        if short in raw:
            raw[short][0] = 0.0
    k_to_f = lambda a: (a - 273.15) * 9 / 5 + 32  # noqa: E731
    out = {"temp": k_to_f(raw["2t"]), "dewpt": k_to_f(raw["2d"]),
           "wind": np.hypot(raw["10u"], raw["10v"]) * MPS_TO_MPH}
    if model == "ecmwf":
        out["precip"] = raw["tp"] * M_TO_IN
        out["snow"] = raw["sf"] * M_TO_IN * 10
        gust = np.where(np.isfinite(raw["10fg3"]), raw["10fg3"], raw["10fg"])  # 10fg3 only where it replaces 10fg
        win = [w3 or w1 for w1, w3 in zip(windows["10fg"], windows["10fg3"])]
        gust[[k for k, w in enumerate(win) if w == 0]] = np.nan  # no window: hour 0 holds only zeros
        out["gust"] = gust * MPS_TO_MPH
        with np.errstate(invalid="ignore", divide="ignore"):
            depth_m = np.where(raw["sd"] > 0, raw["sd"] * 1000 / raw["rsn"], 0.0)
        out["depth"] = np.where(np.isfinite(raw["sd"]) & np.isfinite(raw["rsn"]), depth_m, np.nan) * M_TO_IN
        out["pwat"] = raw["tcwv"] * MM_TO_IN
        out["cloud"] = raw["tcc"] * 100
        out["cape"] = raw["mucape"]
    elif model in LAM:
        out["precip"] = raw["tp"] * MM_TO_IN
        # the model's own snowfall, as water, at 10:1. RRFS's TSNOWP can run above its own total precipitation (in the
        # 12z 19 Dec 2026 run, at about 5,000 points by hour 84, by up to 3.9 mm or 35%; HRRR's never did), so snow is
        # capped at precipitation and the snow map never shows more than 10 times the precipitation map.
        over = raw["snowwe"][-1] - raw["tp"][-1]
        if np.nanmax(over) > 0.25:
            print(f"{model}: snowfall as water above total precipitation at {int(np.sum(over > 0.25))} points by hour "
                  f"{steps[-1]} (up to {np.nanmax(over) * MM_TO_IN:.2f} in); capped at precipitation", flush=True)
        out["snow"] = np.minimum(raw["snowwe"], raw["tp"]) * MM_TO_IN * 10
        out["gust"] = raw["gust"] * MPS_TO_MPH
        win = [0] * len(steps)  # the gust at that hour
        out["depth"] = raw["sde"] * M_TO_IN
        out["pwat"] = raw["pwat"] * MM_TO_IN
        out["cloud"] = raw["tcc"]
        out["cape"] = raw["cape"]
    else:
        out["precip"] = raw["tp"] * MM_TO_IN
        frac = raw["csnow"]
        if np.nanmin(frac) < -1e-6 or np.nanmax(frac) > 1 + 1e-6:
            raise BadData(f"GFS CSNOW average outside 0-1: {np.nanmin(frac)}..{np.nanmax(frac)}")
        six_hour = np.diff(out["precip"], axis=0, prepend=out["precip"][:1])
        out["snow"] = np.cumsum(np.clip(six_hour, 0, None) * np.clip(frac, 0, 1) * 10, axis=0)
        out["gust"] = raw["gust"] * MPS_TO_MPH
        win = [0] * len(STEPS)  # the gust at that hour
        out["depth"] = raw["sde"] * M_TO_IN
        out["pwat"] = raw["pwat"] * MM_TO_IN
        out["cloud"] = raw["tcc"]
        out["cape"] = raw["cape"]

    try:  # the maps added 2026-12-21 never stop the update: anything that goes wrong is no data, with a warning
        new_fields(model, run, steps, raw, out, minmax3 if model == "ecmwf" else {}, hourly)
    except Exception as e:  # noqa: BLE001
        warn(f"{model}: the added fields failed ({type(e).__name__}: {e}); written as no data")
    for f in MODEL_FIELDS[model]:
        if f not in out:
            out[f] = np.full(out["temp"].shape, np.nan)

    for name in ("precip", "snow"):  # running totals never go down; packing noise can make them dip a hair
        a = out[name]
        dip = float((np.maximum.accumulate(a, axis=0) - a).max())
        if dip > 0.02:
            raise BadData(f"{model} {name}: running total drops by {dip:.3f} in")
        out[name] = np.maximum.accumulate(np.clip(a, 0, None), axis=0)
    if "asnow" in out:  # the models' own snowfall depth: a running total too (a dip only warns: it's not core)
        a = out["asnow"]
        dip = float(np.nanmax(np.fmax.accumulate(a, axis=0) - a)) if np.isfinite(a).any() else 0.0
        if dip > 0.2:
            warn(f"{model} asnow: running total drops by {dip:.2f} in; held at its highest")
        acc = np.fmax.accumulate(np.clip(a, 0, None), axis=0)
        acc[np.isnan(a)] = np.nan  # a missing step stays missing
        out["asnow"] = acc
    if model in LAM:
        return out, win, None

    # cross sections: the first len(XS_STEPS) steps
    n = len(XS_STEPS)
    cube = lambda p: np.stack([raw[f"{p}{lev}"][:n] for lev in XS_LEVELS], axis=1)  # noqa: E731  [step][level][y][x]
    t2c, d2c = raw["2t"][:n] - 273.15, raw["2d"][:n] - 273.15
    with np.errstate(invalid="ignore"):
        rh2 = np.clip(100 * np.exp(17.625 * d2c / (243.04 + d2c) - 17.625 * t2c / (243.04 + t2c)), 0, 100)
        xs = {"xt": cube("t") - 273.15, "xr": np.clip(cube("r"), 0, 100), "xu": cube("u"), "xv": cube("v"),
              "xsp": raw["sp"][:n] / 100, "xt2": t2c, "xrh2": rh2, "xu10": raw["10u"][:n], "xv10": raw["10v"][:n]}
    _upper[model] = {"z500": up["gh500"], "w500": np.hypot(up["u500"], up["v500"]) * MPS_TO_MPH}
    return out, win, xs


def fetch_hourly(model: str, run: dt.datetime) -> dict[str, np.ndarray]:
    """HRRR's or RRFS's hourly records (HOURLY) from every hourly file -> {key: float32 [hour][row][col]}, hour 0
    left as no data. A failed download stops the update; a record that fails its checks is no data for that hour."""
    last = MODEL_STEPS[model][-1]
    spec = HOURLY[model]
    out = {k: np.full((last + 1, len(FINE_LATS), len(FINE_LONS)), np.nan, dtype=np.float32) for k in spec}

    def ranges(h):  # a missing hourly file blanks only that hour's highs, lows, lightning and hail, not the model
        try:
            recs = [l.split(":") for l in get(lam_url(model, run, h, ".idx")).decode().splitlines() if l.strip()]
        except Missing:
            warn(f"{model} hour {h}: no file; its hourly values left out")
            return h, {}
        found: dict[str, list[int]] = {}
        match_new(model, recs, spec, h, found)
        offs = [int(r[1]) for r in recs]
        return h, {k: (offs[rows[0]], offs[rows[0] + 1] - 1) for k, rows in found.items()
                   if len(rows) == 1 and rows[0] + 1 < len(recs)}

    def one(job):
        h, key, rng = job
        try:
            buf = get(lam_url(model, run, h), rng)
        except Missing:
            warn(f"{model} hour {h} {key}: no file; left out")
            return h, key, None
        with _lock:
            _hourly_bytes[model] += len(buf)
        try:
            return h, key, decode(model, buf, key, h)[0]
        except Exception as e:  # noqa: BLE001
            warn(f"{model} hour {h} {key}: {e}; left out")
            return h, key, None

    with cf.ThreadPoolExecutor(WORKERS[model]) as ex:
        found = list(ex.map(ranges, range(1, last + 1)))
        jobs = [(h, key, rng) for h, rngs in found for key, rng in rngs.items()]
        for h, key, box in ex.map(one, jobs):
            if box is not None:
                out[key][h] = box
    return out


def new_fields(model: str, run: dt.datetime, steps: list[int], raw: dict, out: dict, minmax3: dict,
               hourly: dict) -> None:
    """The fields added 2026-12-21, in display units, into out."""
    have = MODEL_FIELDS[model]
    k_to_f = lambda a: (a - 273.15) * 9 / 5 + 32  # noqa: E731
    last = steps[-1]
    # rain or snow: the type falling at that hour and how hard (precipitation rate, inches an hour)
    rate = raw["tprate"] if model == "ecmwf" else raw["prate"]
    out["prate"] = np.clip(rate, 0, None) * 3600 * MM_TO_IN
    if model == "ecmwf":
        code = raw["ptype"]
        ptype = np.full(code.shape, np.nan)
        for c, t in ECMWF_PTYPE.items():
            ptype[code == c] = t
    else:  # four yes/no flags; freezing rain wins, then ice pellets or rain and snow together (a mix), then snow
        fr, ip, sn, ra = (raw[k] >= 0.5 for k in ("fcfrzr", "fcicep", "fcsnow", "fcrain"))
        ptype = np.where(fr, 4, np.where(ip | (sn & ra), 3, np.where(sn, 2, np.where(ra, 1, 0)))).astype(float)
        ptype[np.isnan(raw["fcrain"]) | np.isnan(raw["fcsnow"])] = np.nan
    falling = out["prate"] >= 0.001
    untyped = falling & (ptype == 0)  # precipitating with no type given: by the temperature 2 m up
    ptype[untyped] = np.where(raw["2t"][untyped] <= 273.15, 2, 1)
    ptype[~falling & np.isfinite(ptype)] = 0
    out["ptype"] = ptype
    out["mslp"] = (raw["msl"] if model == "ecmwf" else raw["mslp"]) / 100
    for f in ("lcc", "mcc", "hcc"):
        out[f] = raw[f] * (100 if model == "ecmwf" else 1)
    if "refc" in have:
        out["refc"] = raw["refc"]
    if "fzl" in have:  # the highest freezing level, in feet; at or under the model's ground: 0 ("at the ground")
        terrain = raw["terrain"][0]
        out["fzl"] = np.where(raw["fzl"] <= terrain, 0.0, raw["fzl"] * 3.28084)
        out["fzl"][np.isnan(raw["fzl"])] = np.nan
    if "vis" in have:
        out["vis"] = raw["vis"] / 1609.344
    if "smoke" in have:
        out["smoke"] = raw["smoke"] * 1e9  # kg/m3 -> micrograms/m3
    if "asnow" in have:
        out["asnow"] = raw["asnow"] * M_TO_IN
        out["asnow"][0] = 0.0
    # highs and lows: each step's day (06z-06z) from the models' own highest and lowest temperatures
    if model == "ecmwf":
        hi = [(s - 3, s, minmax3[("mx2t3", s)]) for s in ECMWF_MINMAX3_STEPS if ("mx2t3", s) in minmax3]
        lo = [(s - 3, s, minmax3[("mn2t3", s)]) for s in ECMWF_MINMAX3_STEPS if ("mn2t3", s) in minmax3]
        for k, s in enumerate(steps):
            if 0 < s <= 144:
                hi.append((s - 3, s, raw["mx2t3"][k])); lo.append((s - 3, s, raw["mn2t3"][k]))
            elif s > 144:
                hi.append((s - 6, s, raw["mx2t6"][k])); lo.append((s - 6, s, raw["mn2t6"][k]))
    elif model == "gfs":
        hi = [(s - 6, s, raw["tmax6"][k]) for k, s in enumerate(steps) if s]
        lo = [(s - 6, s, raw["tmin6"][k]) for k, s in enumerate(steps) if s]
    elif model == "hrrr":
        hi = lo = [(h, h, hourly["t2h"][h].astype(np.float64)) for h in range(1, last + 1)]
    else:
        hi = [(h - 1, h, hourly["tmaxh"][h].astype(np.float64)) for h in range(1, last + 1)]
        lo = [(h - 1, h, hourly["tminh"][h].astype(np.float64)) for h in range(1, last + 1)]
    out["tmax"] = k_to_f(daily(hi, steps, last, run, np.max))
    out["tmin"] = k_to_f(daily(lo, steps, last, run, np.min))
    # a day's high is never under a temperature the model gives for that day, nor its low over one (ECMWF's 3-hour
    # maximum and minimum can sit up to about 1 °F inside its own 2 m temperature)
    b0 = (6 - run.hour) % 24
    for k, s in enumerate(steps):
        if np.isfinite(out["tmax"][k]).any():
            ds = b0 + 24 * int(np.floor((s - b0 - 0.5) / 24))
            same = [j for j, x in enumerate(steps) if ds < x <= ds + 24]
            out["tmax"][k] = np.fmax(out["tmax"][k], np.nanmax(out["temp"][same], axis=0))
            out["tmin"][k] = np.fmin(out["tmin"][k], np.nanmin(out["temp"][same], axis=0))
    # lightning and hail: the largest of the six hourly values before each step
    for f, key in (("ltng", "ltngh"), ("hail", "hailh")):
        if f in have:
            a = np.full(out["temp"].shape, np.nan)
            for k, s in enumerate(steps):
                if s:
                    hours = hourly[key][max(1, s - 5):s + 1]
                    if not np.isnan(hours).all(axis=(1, 2)).any():
                        a[k] = hours.max(axis=0)
            out[f] = a * (M_TO_IN if f == "hail" else 1)


# ---- the GFS ensemble's chances ------------------------------------------------------------------------------

GEFS_EXPECT = {"apcp": (0, 1, 8, 1), "csnow": (0, 1, 195, 0)}  # GRIB2 discipline, category, number, statistic


def gefs_url(run: dt.datetime, member: str, step: int, ext: str = "") -> str:
    d, h = run.strftime("%Y%m%d"), run.strftime("%H")
    return f"{GEFS}/gefs.{d}/{h}/atmos/pgrb2sp25/{member}.t{h}z.pgrb2s.0p25.f{step:03d}{ext}"


def gefs_ranges(run: dt.datetime, member: str, step: int) -> dict[str, tuple[int, int]]:
    """Byte ranges of one member's 6-hour precipitation (APCP) and snow share (CSNOW, averaged over the 6 hours)
    ending at a step, from its index. Each must match exactly once, labeled with the file's own member."""
    recs = [l.split(":") for l in get(gefs_url(run, member, step, ".idx")).decode().splitlines() if l.strip()]
    ens = "ENS=low-res ctl" if member == "gec00" else f"ENS=+{int(member[3:])}"
    out = {}
    for key, var, how in (("apcp", "APCP", "acc"), ("csnow", "CSNOW", "ave")):
        rows = [i for i, r in enumerate(recs) if len(r) > 6 and r[3] == var and r[4] == "surface"
                and r[5] == f"{step - 6}-{step} hour {how} fcst" and r[6].strip() == ens]
        if len(rows) != 1 or rows[0] + 1 == len(recs):
            raise BadData(f"{var} matches {len(rows)} records")
        out[key] = (int(recs[rows[0]][1]), int(recs[rows[0] + 1][1]) - 1)
    return out


def decode_gefs(buf: bytes, member: str, step: int, key: str) -> np.ndarray:
    """One GEFS record -> the box around Colorado (rows north to south), after checking its GRIB2 numbers, step
    range, member and grid."""
    gid = eccodes.codes_new_from_message(buf)
    try:
        eccodes.codes_set(gid, "stepUnits", "h")
        g = lambda k: eccodes.codes_get(gid, k)  # noqa: E731
        got = (g("discipline"), g("parameterCategory"), g("parameterNumber"), g("typeOfStatisticalProcessing"))
        sfc = eccodes.codes_get_long(gid, "typeOfFirstFixedSurface")
        sr, pert = g("stepRange"), g("perturbationNumber")
        geom = {k: g(k) for k in ("gridType", "Ni", "Nj", "latitudeOfFirstGridPointInDegrees",
                                  "longitudeOfFirstGridPointInDegrees", "iDirectionIncrementInDegrees",
                                  "jDirectionIncrementInDegrees", "iScansNegatively", "jScansPositively")}
        bitmap = g("bitmapPresent")
        values = eccodes.codes_get_values(gid)
    finally:
        eccodes.codes_release(gid)
    if got != GEFS_EXPECT[key] or sfc != 1:
        raise BadData(f"{key}: GRIB2 numbers {got} at surface type {sfc}, expected {GEFS_EXPECT[key]} at 1")
    if sr != f"{step - 6}-{step}":
        raise BadData(f"{key}: step range {sr}, expected {step - 6}-{step}")
    if pert != int(member[3:]):
        raise BadData(f"{key}: perturbation number {pert} in {member}'s file")
    if bitmap:
        raise BadData(f"{key}: has missing values")
    if (geom["gridType"] != "regular_ll" or abs(geom["iDirectionIncrementInDegrees"] - RES) > 1e-9
            or abs(geom["jDirectionIncrementInDegrees"] - RES) > 1e-9):
        raise BadData(f"{key}: grid {geom['gridType']}, expected regular_ll {RES}")
    grid = values.reshape(geom["Nj"], geom["Ni"])
    lats = np.round(geom["latitudeOfFirstGridPointInDegrees"] + (1 if geom["jScansPositively"] else -1) * RES * np.arange(geom["Nj"]), 4)
    lons = np.round(((geom["longitudeOfFirstGridPointInDegrees"] + (-1 if geom["iScansNegatively"] else 1) * RES
                      * np.arange(geom["Ni"])) + 180) % 360 - 180, 4)
    row = {v: i for i, v in enumerate(lats)}
    col = {v: i for i, v in enumerate(lons)}
    try:
        return grid[np.ix_([row[v] for v in LATS], [col[v] for v in LONS])].astype(np.float64)
    except KeyError as e:
        raise BadData(f"{key}: grid has no point at {e}") from None


def fetch_gefs(run: dt.datetime) -> tuple[dict[str, np.ndarray], list[int], None]:
    """The chance maps from every whole GEFS member: ({field: % [step][row][col]}, [], None), as fetch_model gives
    its fields. Each member's 6-hour totals are added up first, then each member is held to the threshold, then
    the members at or over it are counted; hour 0 is 0 everywhere."""
    steps = MODEL_STEPS["gefs"]
    shape = (len(steps), len(LATS), len(LONS))
    water = {m: np.zeros(shape) for m in GEFS_MEMBERS}  # 6-hour precipitation, inches
    snowy = {m: np.zeros(shape) for m in GEFS_MEMBERS}  # the part of it that fell as snow, inches of water
    bad: dict[str, str] = {}
    deadline = time.time() + 15 * 60  # normally under a minute; a stalled server mustn't hold up the update

    def one(member: str, step: int) -> tuple[np.ndarray, np.ndarray]:
        if member in bad:  # one bad step drops the member: skip its other downloads
            raise BadData("left out at an earlier step")
        if len(bad) > len(GEFS_MEMBERS) - GEFS_MIN or time.time() > deadline:  # the chances can't come out whole
            raise BadData("the ensemble gave up: too many members left out, or 15 minutes passed")
        rng = gefs_ranges(run, member, step)
        url = gefs_url(run, member, step)
        lo, hi = min(a for a, _ in rng.values()), max(b for _, b in rng.values())
        if hi - lo + 1 <= sum(b - a + 1 for a, b in rng.values()) + 65536:  # next to each other: one request
            buf = get(url, (lo, hi))
            parts = {key: buf[a - lo:b - lo + 1] for key, (a, b) in rng.items()}
            got = len(buf)
        else:
            parts = {key: get(url, r) for key, r in rng.items()}
            got = sum(len(p) for p in parts.values())
        with _lock:
            _bytes["gefs"] += got
        apcp = decode_gefs(parts["apcp"], member, step, "apcp") * MM_TO_IN
        share = decode_gefs(parts["csnow"], member, step, "csnow")
        if apcp.min() < -1e-6 or share.min() < -1e-6 or share.max() > 1 + 1e-6:  # packing can leave a hair over
            raise BadData(f"f{step:03d}: precipitation {apcp.min():.3f} in or snow share {share.min()}-{share.max()}")
        apcp, share = np.clip(apcp, 0, None), np.clip(share, 0, 1)
        return apcp, apcp * share

    jobs = {(m, k, s) for m in GEFS_MEMBERS for k, s in enumerate(steps) if s}
    with cf.ThreadPoolExecutor(WORKERS["gefs"]) as ex:
        futs = {ex.submit(one, m, s): (m, k, s) for m, k, s in jobs}
        for f in cf.as_completed(futs):
            m, k, s = futs[f]
            try:
                water[m][k], snowy[m][k] = f.result()
            except Exception as e:  # noqa: BLE001  a member missing a step or failing a check is dropped
                bad.setdefault(m, f"f{s:03d}: {type(e).__name__}: {e}")
    for m in GEFS_MEMBERS:
        if m in bad:
            warn(f"GEFS {m} left out: {bad[m]}")
    used = [m for m in GEFS_MEMBERS if m not in bad]
    if time.time() > deadline and len(used) < GEFS_MIN:
        raise DownloadError(f"GEFS downloads took over 15 minutes; {len(used)} members whole")
    if len(used) < GEFS_MIN:
        raise BadData(f"only {len(used)} of {len(GEFS_MEMBERS)} GEFS members are whole (need {GEFS_MIN})")
    _members["gefs"] = len(used)
    total = {"precip": np.stack([np.cumsum(water[m], axis=0) for m in used]),  # [member][step][row][col]
             "snow": np.stack([np.cumsum(snowy[m], axis=0) for m in used])}
    out = {f: 100.0 * (total[what] >= inches).sum(axis=0) / len(used) for f, (what, inches) in CHANCE.items()}
    return out, [], None


def gefs_summary(out: dict[str, np.ndarray], seconds: float) -> str:
    last = ", ".join(f"{f} {out[f][-1].max():.0f}%" for f in CHANCE_FIELDS)
    return (f"gefs: {_bytes['gefs'] / 1e6:.0f} MB in {seconds:.0f} s; {_members['gefs']} of {len(GEFS_MEMBERS)} "
            f"members; highest chances by hour {STEPS[-1]}: {last}")


# ---- which run -----------------------------------------------------------------------------------------------

def newest_common_run(now: dt.datetime) -> dt.datetime:
    """The newest 00z/12z run ECMWF and GFS have both published through the last step, looking back three days."""
    t = now.replace(minute=0, second=0, microsecond=0, hour=0 if now.hour < 12 else 12)
    for _ in range(7):
        last = STEPS[-1]
        if exists(ecmwf_url(t, last, "index")) and exists(gfs_url(t, last, ".idx")):
            return t
        t -= dt.timedelta(hours=12)
    raise SystemExit("No 00z/12z run in the last three days has both ECMWF and GFS out to 240 hours.")


# ---- output --------------------------------------------------------------------------------------------------

def quantize(model: str, name: str, a: np.ndarray) -> np.ndarray:
    q = np.round(a * (SCALE.get(name) or XS_SCALE.get(name) or UPPER_SCALE[name]))
    ok = np.isfinite(q)
    lo, hi = (q[ok].min(), q[ok].max()) if ok.any() else (0, 0)
    if lo < -32767 or hi > 32767:
        if name in ("precip", "snow", "temp"):
            raise RuntimeError(f"{model} {name} doesn't fit the file's int16 ({lo}..{hi})")
        warn(f"{model} {name}: values {lo}..{hi} clipped to fit int16")
        q = np.clip(q, -32767, 32767)
    return np.where(ok, q, NODATA).astype("<i2")


def grid_of(model: str) -> dict:
    """A model's grid as the page reads it: the first point (northwest corner), spacing in degrees, size."""
    if model in LAM:
        return {"west": WEST, "north": NORTH, "dlon": FINE_DLON, "dlat": FINE_DLAT,
                "nx": len(FINE_LONS), "ny": len(FINE_LATS)}
    return {"west": WEST, "north": NORTH, "dlon": RES, "dlat": RES, "nx": len(LONS), "ny": len(LATS)}


def write(run: dt.datetime, models: dict[str, tuple[dict, list[int], dict | None]], absent: dict[str, str]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    tag = run.strftime("%Y%m%d%H")
    files, xfiles, ufiles = {}, {}, {}
    for model, (fields, _, xs) in models.items():
        files[model] = {}
        jobs = [(n, fields[n], files) for n in MODEL_FIELDS[model]]
        if xs is not None:
            xfiles[model] = {}
            jobs += [(n, xs[n], xfiles) for n in XS_FIELDS]
        if model in _upper:
            ufiles[model] = {}
            jobs += [(n, _upper[model][n], ufiles) for n in UPPER_FIELDS]
        for name, data, into in jobs:
            fname = f"{model}-{tag}-{name}.bin"
            tmp = OUT / (fname + ".tmp")
            tmp.write_bytes(quantize(model, name, data).tobytes())
            os.replace(tmp, OUT / fname)
            into[model][name] = fname

    manifest = {
        "updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "run": run.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "steps": STEPS,  # the time bar's steps; each model's own are in models
        "grid": {"west": WEST, "north": NORTH, "res": RES, "nx": len(LONS), "ny": len(LATS)},  # ECMWF's and GFS's
        "fields": FIELDS + CHANCE_FIELDS,  # each model's own are the keys of its files
        "scale": SCALE,
        "ptypes": PTYPES,
        "units": UNITS,
        "nodata": NODATA,
        "gustWindow": {model: win for model, (_, win, _) in models.items()},  # hours before each step; 0 = at that hour
        "models": {m: {"name": ABOUT[m][0], "about": ABOUT[m][1], "files": files[m], "steps": MODEL_STEPS[m],
                       "grid": grid_of(m), **({"members": _members[m]} if m in _members else {})} for m in models},
        # HRRR, RRFS or the GFS ensemble left out of this run, and why: "not out yet", "files missing", "failed
        # checks" (GEFS also "download failed")
        "absent": absent,
        "xsect": {  # cross sections: cubes [step][level][row][col] and grids [step][row][col] over these steps
            "steps": XS_STEPS, "levels": XS_LEVELS, "fields": XS_FIELDS, "scale": XS_SCALE, "files": xfiles,
        },
        "upper": {  # the upper-level map: 500 mb over the western US, [step][row][col] over the time bar's steps
            "steps": STEPS, "fields": UPPER_FIELDS, "scale": UPPER_SCALE, "units": UPPER_UNITS, "files": ufiles,
            "grid": {"west": UPPER_BOX[0], "north": UPPER_BOX[3], "dlon": URES, "dlat": URES,
                     "nx": len(U_LONS), "ny": len(U_LATS)},
        },
    }
    tmp = OUT / "manifest.json.tmp"
    tmp.write_text(json.dumps(manifest, indent=1))
    os.replace(tmp, OUT / "manifest.json")
    keep = {f for group in (files, xfiles, ufiles) for per in group.values() for f in per.values()}
    for old in OUT.glob("*.bin"):  # earlier runs, now that the manifest points at this one
        if old.name not in keep:
            old.unlink()


def have_manifest(where: str) -> dict | None:
    """The manifest of the page to compare with (a file or a URL); None if it has none yet."""
    try:
        if where.startswith(("http://", "https://")):
            r = session().get(where, timeout=30, headers={"Cache-Control": "no-cache"})
            return r.json() if r.status_code == 200 else None
        p = Path(where)
        return json.loads(p.read_text()) if p.exists() else None
    except (requests.RequestException, ValueError, OSError):
        return None


def report(updated: bool) -> None:
    """Tell a GitHub Actions workflow whether there is a new page to publish."""
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"updated={'true' if updated else 'false'}\n")


def summary(model: str, out: dict, win: list[int], xs: dict | None, seconds: float) -> str:
    gaps = {n: int(np.isnan(out[n]).all(axis=(1, 2)).sum()) for n in MODEL_FIELDS[model]}
    last = MODEL_STEPS[model][-1]
    hourly = f" (+{_hourly_bytes[model] / 1e6:.0f} MB hourly files)" if model in _hourly_bytes and _hourly_bytes[model] else ""
    text = (f"{model}: {_bytes[model] / 1e6:.0f} MB{hourly} in {seconds:.0f} s; {last}-hour max precip "
            f"{out['precip'][-1].max():.2f} in, snow {out['snow'][-1].max():.1f} in; steps with no data: "
            f"{ {n: g for n, g in gaps.items() if g} or 'none'}; gust windows (h): {sorted(set(win))}")
    if xs is not None:
        xgaps = [n for n in XS_FIELDS if np.isnan(xs[n]).any()]
        text += (f"; cross-section fields with gaps: {xgaps or 'none'}; surface pressure "
                 f"{np.nanmin(xs['xsp']):.0f}-{np.nanmax(xs['xsp']):.0f} hPa")
    if model in _upper:
        u = _upper[model]
        ugaps = {n: int(np.isnan(u[n]).any(axis=(1, 2)).sum()) for n in UPPER_FIELDS}
        text += (f"; upper-level steps with gaps: { {n: g for n, g in ugaps.items() if g} or 'none'}; 500 mb "
                 f"{np.nanmin(u['z500']):.0f}-{np.nanmax(u['z500']):.0f} m, wind to {np.nanmax(u['w500']):.0f} mph")
    return text


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--run", help="run to fetch, YYYYMMDDHH (00 or 12); default: newest ECMWF and GFS both have")
    ap.add_argument("--force", action="store_true", help="fetch even if the page already has this run")
    ap.add_argument("--have", default=str(OUT / "manifest.json"),
                    help="the manifest (file or URL) of the page to compare with; default: web/data/manifest.json")
    args = ap.parse_args()
    if args.run:
        run = dt.datetime.strptime(args.run, "%Y%m%d%H")
    else:
        run = newest_common_run(dt.datetime.now(dt.timezone.utc).replace(tzinfo=None))
    posted = {m: exists(lam_url(m, run, MODEL_STEPS[m][-1], ".idx")) for m in OPTIONAL}
    have = None if args.force else have_manifest(args.have)
    if have and have.get("run") == run.strftime("%Y-%m-%dT%H:%M:%SZ"):
        # the page has this run; fetch it again only if HRRR or RRFS was left out for not being out yet and now is
        # (a manifest from before HRRR and RRFS has no "absent": count them as not out yet)
        late = [m for m in OPTIONAL if posted[m] and m not in have.get("models", {})
                and (have.get("absent") or {}).get(m, "not out yet") == "not out yet"]
        if not late:
            print(f"{args.have} already has the {run:%Y-%m-%d %H}z run; nothing to do")  # a frequent schedule stays cheap
            report(False)
            return
        print(f"{' and '.join(ABOUT[m][0] for m in late)} out now: fetching the {run:%Y-%m-%d %H}z run again", flush=True)
    print(f"run {run:%Y-%m-%d %H}z, steps every {STEPS[1]} h: ECMWF and GFS to {STEPS[-1]} h, "
          + ", ".join(f"{ABOUT[m][0]} to {MODEL_STEPS[m][-1]} h" for m in OPTIONAL), flush=True)

    models, absent = {}, {}
    for model in ("ecmwf", "gfs"):  # both must succeed before anything is written
        t0 = time.time()
        models[model] = fetch_model(model, run)
        print(summary(model, *models[model], time.time() - t0), flush=True)
    for model in OPTIONAL:  # these the page can do without
        name, last = ABOUT[model][0], MODEL_STEPS[model][-1]
        if not posted[model]:
            absent[model] = "not out yet"
            warn(f"{name} {run:%Y-%m-%d %H}z isn't out to hour {last} yet; the page goes up without it")
            continue
        t0 = time.time()
        try:
            models[model] = fetch_model(model, run)
        except Missing as e:  # its last hour is out but an earlier file isn't: not worth fetching again every hour
            absent[model] = "files missing"
            warn(f"{name}: {e} isn't there; the page goes up without {name} for this run")
            continue
        except (requests.RequestException, DownloadError):
            raise  # a download that fails stops the update, as for ECMWF and GFS; the next hourly run tries again
        except Exception as e:  # noqa: BLE001  failed checks, or anything unexpected: never stops ECMWF and GFS
            absent[model] = "failed checks"
            warn(f"{name}: {type(e).__name__}: {e}; the page goes up without {name} for this run")
            continue
        print(summary(model, *models[model], time.time() - t0), flush=True)
    t0 = time.time()  # the GFS ensemble's chances: never stop the update, never fetched again for being late
    try:
        if exists(gefs_url(run, GEFS_MEMBERS[-1], STEPS[-1], ".idx")):
            models["gefs"] = fetch_gefs(run)
            print(gefs_summary(models["gefs"][0], time.time() - t0), flush=True)
        else:
            absent["gefs"] = "not out yet"
            warn(f"GEFS {run:%Y-%m-%d %H}z isn't out to hour {STEPS[-1]} yet; the page goes up without the chance maps")
    except Exception as e:  # noqa: BLE001
        absent["gefs"] = "download failed" if isinstance(e, (requests.RequestException, DownloadError)) else "failed checks"
        warn(f"GEFS: {type(e).__name__}: {e}; the page goes up without the chance maps")
    write(run, models, absent)
    print(f"wrote {OUT / 'manifest.json'}" + (f"; left out: {absent}" if absent else ""))
    report(True)


if __name__ == "__main__":
    sys.exit(main())
