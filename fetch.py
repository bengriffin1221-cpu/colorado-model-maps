#!/usr/bin/env python3
"""Download the newest ECMWF and GFS forecasts for Colorado and write the map page's data.

    python3 fetch.py                   # newest 00z/12z run both models have finished
    python3 fetch.py --run 2026120712  # a particular run
    python3 fetch.py --have URL        # skip if the page whose manifest is at URL already has the newest run

It takes the newest 00z or 12z run that both models have published out to 240 hours. From each file's index it
downloads only the fields the maps use (no GRIB file is kept on disk), crops them to the box around Colorado,
converts units and writes, for each model and field,

    web/data/<model>-<run>-<field>.bin   int16 little-endian, [step][row][col], rows north to south,
                                         -32768 where there is no data

and then web/data/manifest.json, last, so the page never sees half an update.

Fields (both models)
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

Cross sections (hours 0-120 only, every 6 h): temperature, relative humidity and the u and v wind at 850, 700, 600,
500, 400, 300, 250 and 200 mb, plus surface pressure, written as cubes [step][level][row][col] (xt °C, xr %, xu and
xv m/s) and grids [step][row][col] (xsp hPa; and the surface values the page starts each column from: xt2 °C,
xrh2 % over liquid water from temperature and dew point, xu10 and xv10 m/s). Values under the ground are the
models' own extrapolations; the page masks them with surface pressure.

precip, snow and temp must all be there, or the update stops and the page keeps its last run. Any other field
that the index lacks or lists twice at a step, or whose record fails its checks, is written as no data for that
step. A download that still fails after its retries stops the update, so the next hourly run tries again rather
than leaving a gap for 12 hours.

ECMWF data: (c) European Centre for Medium-Range Weather Forecasts (ECMWF), CC BY 4.0. GFS: NOAA/NCEP.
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

FIELDS = ["precip", "snow", "temp", "dewpt", "wind", "gust", "depth", "pwat", "cloud", "cape"]
SCALE = {"precip": 1000, "snow": 100, "temp": 10, "dewpt": 10, "wind": 10, "gust": 10, "depth": 10,
         "pwat": 1000, "cloud": 10, "cape": 1}
UNITS = {"precip": "in", "snow": "in", "temp": "°F", "dewpt": "°F", "wind": "mph", "gust": "mph", "depth": "in",
         "pwat": "in", "cloud": "%", "cape": "J/kg"}
NODATA = -32768

# cross sections: pressure levels both models carry, the first five days
XS_LEVELS = [850, 700, 600, 500, 400, 300, 250, 200]
XS_STEPS = [s for s in STEPS if s <= 120]
XS_PARAMS = ("t", "r", "u", "v")
XS_KEYS = [f"{p}{lev}" for p in XS_PARAMS for lev in XS_LEVELS]  # "t850" ... "v200"
GFS_XS_VARS = {"t": "TMP", "r": "RH", "u": "UGRD", "v": "VGRD"}
XS_FIELDS = ["xt", "xr", "xu", "xv", "xsp", "xt2", "xrh2", "xu10", "xv10"]
XS_SCALE = {f: 10 for f in XS_FIELDS}  # tenths of a °C, %, m/s and hPa

ECMWF = "https://data.ecmwf.int/forecasts"
GFS = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
HEADERS = {"User-Agent": "colorado-model-maps/1.0"}
WORKERS = {"ecmwf": 4, "gfs": 8}  # ECMWF counts each parallel connection against a per-user session limit

M_TO_IN = 1 / 0.0254
MM_TO_IN = 1 / 25.4
MPS_TO_MPH = 3600 / 1609.344

# GRIB records each model's files must supply, by the short name ecCodes gives them, and the units they must say.
ECMWF_PARAMS = ("tp", "sf", "2t", "2d", "10u", "10v", "10fg", "10fg3", "sd", "rsn", "tcwv", "tcc", "mucape")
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
CORE = {"ecmwf": {"tp", "sf", "2t"}, "gfs": {"tp", "csnow", "2t"}}  # the update stops without these
EXPECT_UNITS = {
    ("ecmwf", "tp"): "m", ("ecmwf", "sf"): "m of water equivalent", ("ecmwf", "2t"): "K", ("ecmwf", "2d"): "K",
    ("ecmwf", "10u"): "m s**-1", ("ecmwf", "10v"): "m s**-1", ("ecmwf", "10fg"): "m s**-1",
    ("ecmwf", "10fg3"): "m s**-1", ("ecmwf", "sd"): "m of water equivalent", ("ecmwf", "rsn"): "kg m**-3",
    ("ecmwf", "tcwv"): "kg m**-2", ("ecmwf", "tcc"): "(0 - 1)", ("ecmwf", "mucape"): "J kg**-1",
    ("gfs", "tp"): "kg m**-2", ("gfs", "csnow"): "(Code table 4.222)", ("gfs", "2t"): "K", ("gfs", "2d"): "K",
    ("gfs", "10u"): "m s**-1", ("gfs", "10v"): "m s**-1", ("gfs", "gust"): "m s**-1", ("gfs", "sde"): "m",
    ("gfs", "pwat"): "kg m**-2", ("gfs", "tcc"): "%", ("gfs", "cape"): "J kg**-1",
    **{(m, s): u for m in ("ecmwf", "gfs")
       for s, u in (("t", "K"), ("r", "%"), ("u", "m s**-1"), ("v", "m s**-1"), ("sp", "Pa"))},
}


def ident(key: str) -> tuple[str, int | None]:
    """A record's key -> (ecCodes short name, pressure level or None): "t500" -> ("t", 500), "sp" -> ("sp", None)."""
    m = re.fullmatch(r"([truv])(\d{3})", key)
    return (m.group(1), int(m.group(2))) if m else (key, None)

_local = threading.local()
_bytes = {"ecmwf": 0, "gfs": 0}
_lock = threading.Lock()


class Missing(Exception):
    """The file isn't there (yet)."""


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
                    raise RuntimeError(f"{url}: asked for bytes {rng[0]}-{rng[1]}, got HTTP {r.status_code}")
                body = r.content
            if rng and len(body) != rng[1] - rng[0] + 1:
                raise RuntimeError(f"{url}: asked for {rng[1] - rng[0] + 1} bytes, got {len(body)}")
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
        if key:
            if key in want:
                twice.add(key)
            start = int(r["_offset"])
            want[key] = (start, start + int(r["_length"]) - 1)
    for p in twice:
        want.pop(p)
        warn(f"ECMWF step {step}: {p} listed twice; left out")
    return want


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


# ---- decoding ------------------------------------------------------------------------------------------------

def step_ok(model: str, short: str, step: int, sr: str) -> bool:
    """Whether a message's step range is the one this field should have at this step."""
    if short in ("tp", "sf"):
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
    gid = eccodes.codes_new_from_message(buf)
    try:
        eccodes.codes_set(gid, "stepUnits", "h")  # so stepRange reads in hours even for a "0-1 day" record
        g = lambda k: eccodes.codes_get(gid, k)  # noqa: E731
        info = {k: g(k) for k in ("shortName", "units", "stepRange", "gridType", "Ni", "Nj", "typeOfLevel", "level")}
        lat0, lon0 = g("latitudeOfFirstGridPointInDegrees"), g("longitudeOfFirstGridPointInDegrees")
        di, dj = g("iDirectionIncrementInDegrees"), g("jDirectionIncrementInDegrees")
        ineg, jpos = g("iScansNegatively"), g("jScansPositively")
        bitmap = g("bitmapPresent")
        values = eccodes.codes_get_values(gid)
        missing = g("missingValue")
    finally:
        eccodes.codes_release(gid)

    if info["shortName"] != short or not step_ok(model, short, step, info["stepRange"]):
        raise RuntimeError(f"{model} step {step}: expected {short}, message is {info['shortName']} {info['stepRange']}")
    if plevel is not None and (info["typeOfLevel"] != "isobaricInhPa" or info["level"] != plevel):
        raise RuntimeError(f"{model} step {step}: expected {short} at {plevel} hPa, message is at "
                           f"{info['typeOfLevel']} {info['level']}")
    if info["units"] != EXPECT_UNITS[(model, short)]:
        raise RuntimeError(f"{model} {short}: units {info['units']!r}, expected {EXPECT_UNITS[(model, short)]!r}")
    if info["gridType"] != "regular_ll" or abs(di - RES) > 1e-9 or abs(dj - RES) > 1e-9:
        raise RuntimeError(f"{model} {short}: grid {info['gridType']} {di}x{dj}, expected regular_ll {RES}")

    ni, nj = info["Ni"], info["Nj"]
    grid = values.reshape(nj, ni)
    lats = np.round(lat0 + (1 if jpos else -1) * dj * np.arange(nj), 4)
    lons = np.round(((lon0 + (-1 if ineg else 1) * di * np.arange(ni)) + 180) % 360 - 180, 4)
    row = {v: i for i, v in enumerate(lats)}
    col = {v: i for i, v in enumerate(lons)}
    try:
        rows = [row[v] for v in LATS]
        cols = [col[v] for v in LONS]
    except KeyError as e:
        raise RuntimeError(f"{model} {short}: grid has no point at {e}") from None
    box = grid[np.ix_(rows, cols)].astype(np.float64)
    if bitmap and np.any(box == missing):
        raise RuntimeError(f"{model} {short} {info['stepRange']}: missing values inside the box")
    return box, info["stepRange"]


def window_hours(sr: str) -> int:
    a, _, b = sr.partition("-")
    return int(b) - int(a) if b else 0


def fetch_model(model: str, run: dt.datetime) -> tuple[dict[str, np.ndarray], list[int], dict[str, np.ndarray]]:
    """Every step of one run -> ({field: array [step][row][col] in display units, NaN = no data},
    gust window in hours at each step, {cross-section field: array over XS_STEPS})."""
    ranges_of = ecmwf_ranges if model == "ecmwf" else gfs_ranges
    url_of = (lambda s: ecmwf_url(run, s, "grib2")) if model == "ecmwf" else (lambda s: gfs_url(run, s))
    ny, nx = len(LATS), len(LONS)
    shorts = (*(ECMWF_PARAMS if model == "ecmwf" else (*GFS_INSTANT, "tp", "csnow")), *XS_KEYS, "sp")
    raw = {k: np.full((len(STEPS), ny, nx), np.nan) for k in shorts}
    windows = {k: [0] * len(STEPS) for k in ("10fg", "10fg3")}

    def one(job):
        k, step, short, rng = job
        buf = get(url_of(step), rng)  # a failed download stops the update; the next hourly run tries again
        with _lock:
            _bytes[model] += len(buf)
        try:
            return k, short, *decode(model, buf, short, step)
        except Exception as e:  # noqa: BLE001  a record that fails its checks
            if short in CORE[model]:
                raise
            warn(f"{model} step {step} {short}: {e}; left out")
            return k, short, None, ""

    with cf.ThreadPoolExecutor(WORKERS[model]) as ex:
        ranges = list(ex.map(lambda s: ranges_of(run, s), STEPS))
        for k, step in enumerate(STEPS):
            need = {s for s in CORE[model] if not (step == 0 and s in ("tp", "csnow"))}
            if need - set(ranges[k]):
                raise RuntimeError(f"{model} step {step}: index lacks {sorted(need - set(ranges[k]))}")
        jobs = [(k, step, short, rng) for k, step in enumerate(STEPS) for short, rng in ranges[k].items()]
        for k, short, box, sr in ex.map(one, jobs):
            if box is not None:
                raw[short][k] = box
                if short in windows:
                    windows[short][k] = window_hours(sr)

    # accumulations are zero when a run begins
    for short in ("tp", "sf", "csnow"):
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
    else:
        out["precip"] = raw["tp"] * MM_TO_IN
        frac = raw["csnow"]
        if np.nanmin(frac) < -1e-6 or np.nanmax(frac) > 1 + 1e-6:
            raise RuntimeError(f"GFS CSNOW average outside 0-1: {np.nanmin(frac)}..{np.nanmax(frac)}")
        six_hour = np.diff(out["precip"], axis=0, prepend=out["precip"][:1])
        out["snow"] = np.cumsum(np.clip(six_hour, 0, None) * np.clip(frac, 0, 1) * 10, axis=0)
        out["gust"] = raw["gust"] * MPS_TO_MPH
        win = [0] * len(STEPS)  # the gust at that hour
        out["depth"] = raw["sde"] * M_TO_IN
        out["pwat"] = raw["pwat"] * MM_TO_IN
        out["cloud"] = raw["tcc"]
        out["cape"] = raw["cape"]

    for name in ("precip", "snow"):  # running totals never go down; packing noise can make them dip a hair
        a = out[name]
        dip = float((np.maximum.accumulate(a, axis=0) - a).max())
        if dip > 0.02:
            raise RuntimeError(f"{model} {name}: running total drops by {dip:.3f} in")
        out[name] = np.maximum.accumulate(np.clip(a, 0, None), axis=0)

    # cross sections: the first len(XS_STEPS) steps
    n = len(XS_STEPS)
    cube = lambda p: np.stack([raw[f"{p}{lev}"][:n] for lev in XS_LEVELS], axis=1)  # noqa: E731  [step][level][y][x]
    t2c, d2c = raw["2t"][:n] - 273.15, raw["2d"][:n] - 273.15
    with np.errstate(invalid="ignore"):
        rh2 = np.clip(100 * np.exp(17.625 * d2c / (243.04 + d2c) - 17.625 * t2c / (243.04 + t2c)), 0, 100)
        xs = {"xt": cube("t") - 273.15, "xr": np.clip(cube("r"), 0, 100), "xu": cube("u"), "xv": cube("v"),
              "xsp": raw["sp"][:n] / 100, "xt2": t2c, "xrh2": rh2, "xu10": raw["10u"][:n], "xv10": raw["10v"][:n]}
    return out, win, xs


# ---- which run -----------------------------------------------------------------------------------------------

def newest_common_run(now: dt.datetime) -> dt.datetime:
    """The newest 00z/12z run both models have published through the last step, looking back three days."""
    t = now.replace(minute=0, second=0, microsecond=0, hour=0 if now.hour < 12 else 12)
    for _ in range(7):
        last = STEPS[-1]
        if exists(ecmwf_url(t, last, "index")) and exists(gfs_url(t, last, ".idx")):
            return t
        t -= dt.timedelta(hours=12)
    raise SystemExit("No 00z/12z run in the last three days has both ECMWF and GFS out to 240 hours.")


# ---- output --------------------------------------------------------------------------------------------------

def quantize(model: str, name: str, a: np.ndarray) -> np.ndarray:
    q = np.round(a * (SCALE.get(name) or XS_SCALE[name]))
    ok = np.isfinite(q)
    lo, hi = (q[ok].min(), q[ok].max()) if ok.any() else (0, 0)
    if lo < -32767 or hi > 32767:
        if name in ("precip", "snow", "temp"):
            raise RuntimeError(f"{model} {name} doesn't fit the file's int16 ({lo}..{hi})")
        warn(f"{model} {name}: values {lo}..{hi} clipped to fit int16")
        q = np.clip(q, -32767, 32767)
    return np.where(ok, q, NODATA).astype("<i2")


def write(run: dt.datetime, models: dict[str, tuple[dict, list[int], dict]]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    tag = run.strftime("%Y%m%d%H")
    files, xfiles = {}, {}
    for model, (fields, _, xs) in models.items():
        files[model], xfiles[model] = {}, {}
        for name, data, into in [*((n, fields[n], files) for n in FIELDS), *((n, xs[n], xfiles) for n in XS_FIELDS)]:
            fname = f"{model}-{tag}-{name}.bin"
            tmp = OUT / (fname + ".tmp")
            tmp.write_bytes(quantize(model, name, data).tobytes())
            os.replace(tmp, OUT / fname)
            into[model][name] = fname

    manifest = {
        "updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "run": run.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "steps": STEPS,
        "grid": {"west": WEST, "north": NORTH, "res": RES, "nx": len(LONS), "ny": len(LATS)},
        "fields": FIELDS,
        "scale": SCALE,
        "units": UNITS,
        "nodata": NODATA,
        "gustWindow": {model: win for model, (_, win, _) in models.items()},  # hours before each step; 0 = at that hour
        "models": {
            "ecmwf": {"name": "ECMWF", "about": "ECMWF IFS, 0.25° open data", "files": files["ecmwf"]},
            "gfs": {"name": "GFS", "about": "NOAA GFS, 0.25°", "files": files["gfs"]},
        },
        "xsect": {  # cross sections: cubes [step][level][row][col] and grids [step][row][col] over these steps
            "steps": XS_STEPS, "levels": XS_LEVELS, "fields": XS_FIELDS, "scale": XS_SCALE, "files": xfiles,
        },
    }
    tmp = OUT / "manifest.json.tmp"
    tmp.write_text(json.dumps(manifest, indent=1))
    os.replace(tmp, OUT / "manifest.json")
    keep = {f for group in (files, xfiles) for per in group.values() for f in per.values()}
    for old in OUT.glob("*.bin"):  # earlier runs, now that the manifest points at this one
        if old.name not in keep:
            old.unlink()


def have_run(where: str) -> str | None:
    """The run a page already shows, from its manifest (a file or a URL); None if it has none yet."""
    try:
        if where.startswith(("http://", "https://")):
            r = session().get(where, timeout=30, headers={"Cache-Control": "no-cache"})
            return r.json().get("run") if r.status_code == 200 else None
        p = Path(where)
        return json.loads(p.read_text()).get("run") if p.exists() else None
    except (requests.RequestException, ValueError, OSError):
        return None


def report(updated: bool) -> None:
    """Tell a GitHub Actions workflow whether there is a new page to publish."""
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"updated={'true' if updated else 'false'}\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--run", help="run to fetch, YYYYMMDDHH (00 or 12); default: newest both models have")
    ap.add_argument("--force", action="store_true", help="fetch even if the page already has this run")
    ap.add_argument("--have", default=str(OUT / "manifest.json"),
                    help="the manifest (file or URL) of the page to compare with; default: web/data/manifest.json")
    args = ap.parse_args()
    if args.run:
        run = dt.datetime.strptime(args.run, "%Y%m%d%H")
    else:
        run = newest_common_run(dt.datetime.now(dt.timezone.utc).replace(tzinfo=None))
    if not args.force and have_run(args.have) == run.strftime("%Y-%m-%dT%H:%M:%SZ"):
        print(f"{args.have} already has the {run:%Y-%m-%d %H}z run; nothing to do")  # a frequent schedule stays cheap
        report(False)
        return
    print(f"run {run:%Y-%m-%d %H}z, steps 0-{STEPS[-1]} h every {STEPS[1]} h", flush=True)

    models = {}
    for model in ("ecmwf", "gfs"):  # both must succeed before anything is written
        t0 = time.time()
        models[model] = fetch_model(model, run)
        f, win, xs = models[model]
        gaps = {n: int(np.isnan(f[n]).all(axis=(1, 2)).sum()) for n in FIELDS}
        xgaps = {n: int(np.isnan(xs[n]).any()) for n in XS_FIELDS}
        print(f"{model}: {_bytes[model] / 1e6:.0f} MB in {time.time() - t0:.0f} s; 10-day max precip "
              f"{f['precip'][-1].max():.2f} in, snow {f['snow'][-1].max():.1f} in; steps with no data: "
              f"{ {n: g for n, g in gaps.items() if g} or 'none'}; gust windows (h): {sorted(set(win))}; "
              f"cross-section fields with gaps: {[n for n, g in xgaps.items() if g] or 'none'}; surface pressure "
              f"{np.nanmin(xs['xsp']):.0f}-{np.nanmax(xs['xsp']):.0f} hPa", flush=True)
    write(run, models)
    print(f"wrote {OUT / 'manifest.json'}")
    report(True)


if __name__ == "__main__":
    sys.exit(main())
