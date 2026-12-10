#!/usr/bin/env python3
"""Download the newest ECMWF and GFS forecasts for Colorado and write the map page's data.

    python3 fetch.py                  # newest 00z/12z run both models have finished
    python3 fetch.py --run 2026120712 # a particular run

It takes the newest 00z or 12z run that both models have published out to 240 hours. From each file's index it
downloads only the fields the maps use (no GRIB file is kept on disk), crops them to the box around Colorado,
converts units and writes:

    web/data/<model>-<run>.bin   int16 little-endian, laid out [field][step][row][col], rows north to south
    web/data/manifest.json       run, steps, grid, scales and file names; written last, so the page never
                                 sees half an update

Fields
    precip  total precipitation since the run began, inches (ECMWF tp, GFS APCP 0-N h)
    snow    total snowfall since the run began at 10 inches of snow per inch of water (ECMWF sf, the model's
            own snowfall; GFS has none in these files, so each 6-hour precipitation total is multiplied by the
            share of those 6 hours GFS called the precipitation type snow, CSNOW averaged over the window)
    temp    temperature 2 m above ground, degrees F

ECMWF data: (c) European Centre for Medium-Range Weather Forecasts (ECMWF), CC BY 4.0. GFS: NOAA/NCEP.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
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

FIELDS = ["precip", "snow", "temp"]
SCALE = {"precip": 1000, "snow": 100, "temp": 10}  # thousandths of an inch, hundredths of an inch, tenths of a degree
UNITS = {"precip": "in", "snow": "in", "temp": "°F"}

ECMWF = "https://data.ecmwf.int/forecasts"
GFS = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
HEADERS = {"User-Agent": "colorado-model-maps/1.0"}
WORKERS = {"ecmwf": 4, "gfs": 8}  # ECMWF counts each parallel connection against a per-user session limit

M_TO_IN = 1 / 0.0254
MM_TO_IN = 1 / 25.4

# What each message must say about itself before its numbers are used.
EXPECT_UNITS = {
    ("ecmwf", "tp"): "m",
    ("ecmwf", "sf"): "m of water equivalent",
    ("ecmwf", "2t"): "K",
    ("gfs", "tp"): "kg m**-2",
    ("gfs", "csnow"): "(Code table 4.222)",
    ("gfs", "2t"): "K",
}

_local = threading.local()
_bytes = {"ecmwf": 0, "gfs": 0}
_lock = threading.Lock()


class Missing(Exception):
    """The file isn't there (yet)."""


def session() -> requests.Session:
    s = getattr(_local, "s", None)
    if s is None:
        s = _local.s = requests.Session()
        s.headers.update(HEADERS)
    return s


def get(url: str, rng: tuple[int, int] | None = None, tries: int = 4) -> bytes:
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
            time.sleep(2 ** k)
    raise AssertionError("unreachable")


def exists(url: str) -> bool:
    r = session().head(url, timeout=30)
    if r.status_code in (405, 501):  # no HEAD: ask for the first byte instead
        with session().get(url, headers={"Range": "bytes=0-0"}, timeout=30, stream=True) as g:
            return g.status_code in (200, 206)
    return r.status_code == 200


# ---- where the files are -------------------------------------------------------------------------------------

def ecmwf_url(run: dt.datetime, step: int, ext: str) -> str:
    d, h = run.strftime("%Y%m%d"), run.strftime("%H")
    return f"{ECMWF}/{d}/{h}z/ifs/0p25/oper/{d}{h}0000-{step}h-oper-fc.{ext}"


def gfs_url(run: dt.datetime, step: int, ext: str = "") -> str:
    d, h = run.strftime("%Y%m%d"), run.strftime("%H")
    return f"{GFS}/gfs.{d}/{h}/atmos/gfs.t{h}z.pgrb2.0p25.f{step:03d}{ext}"


def ecmwf_ranges(run: dt.datetime, step: int) -> dict[str, tuple[int, int]]:
    """Byte ranges of tp, sf and 2t in one ECMWF file, from its JSON-lines index."""
    want: dict[str, tuple[int, int]] = {}
    for line in get(ecmwf_url(run, step, "index")).decode().splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        if r.get("levtype") == "sfc" and r["param"] in ("tp", "sf", "2t"):
            if r["param"] in want:
                raise RuntimeError(f"ECMWF step {step}: two {r['param']} records")
            if int(r["step"]) != step:
                raise RuntimeError(f"ECMWF step {step}: index lists step {r['step']}")
            start = int(r["_offset"])
            want[r["param"]] = (start, start + int(r["_length"]) - 1)
    if len(want) != 3:
        raise RuntimeError(f"ECMWF step {step}: index has {sorted(want)}, wanted tp, sf, 2t")
    return want


def gfs_ranges(run: dt.datetime, step: int) -> dict[str, tuple[int, int]]:
    """Byte ranges of 2 m temperature, total precipitation since the run began and the 6-hour average of the
    categorical snow flag in one GFS file, from its text index (a record runs to the next record's offset)."""
    recs = [l.split(":") for l in get(gfs_url(run, step, ".idx")).decode().splitlines() if l.strip()]
    offsets = [int(r[1]) for r in recs]
    when_t = "anl" if step == 0 else f"{step} hour fcst"
    want: dict[str, tuple[int, int]] = {}
    for i, r in enumerate(recs):
        var, level, when = r[3], r[4], r[5]
        key = None
        if var == "TMP" and level == "2 m above ground" and when == when_t:
            key = "2t"
        elif step and var == "APCP" and level == "surface" and when in (
                f"0-{step} hour acc fcst", f"0-{step // 24} day acc fcst" if step % 24 == 0 else None):
            # the run total ("0-1 day" at f024). At f006 the 6-hour bucket shares its label and values.
            key = "tp"
        elif step and var == "CSNOW" and level == "surface" and when == f"{step - 6}-{step} hour ave fcst":
            key = "csnow"
        if key:
            if i + 1 == len(recs):
                raise RuntimeError(f"GFS f{step:03d}: {key} is the file's last record; its length is unknown")
            want[key] = (offsets[i], offsets[i + 1] - 1)
    need = {"2t", "tp", "csnow"} if step else {"2t"}
    if set(want) != need:
        raise RuntimeError(f"GFS f{step:03d}: found {sorted(want)}, wanted {sorted(need)}")
    return want


# ---- decoding ------------------------------------------------------------------------------------------------

def decode(model: str, buf: bytes, short: str, step_range: str) -> np.ndarray:
    """One GRIB2 message (bytes) -> the box around Colorado, rows north to south. The grid's origin, spacing and
    scan direction are read from the message itself, and its field, step and units are checked."""
    gid = eccodes.codes_new_from_message(buf)
    try:
        eccodes.codes_set(gid, "stepUnits", "h")  # so stepRange reads in hours even for a "0-1 day" record
        g = lambda k: eccodes.codes_get(gid, k)  # noqa: E731
        info = {k: g(k) for k in ("shortName", "units", "stepRange", "gridType", "Ni", "Nj")}
        lat0, lon0 = g("latitudeOfFirstGridPointInDegrees"), g("longitudeOfFirstGridPointInDegrees")
        di, dj = g("iDirectionIncrementInDegrees"), g("jDirectionIncrementInDegrees")
        ineg, jpos = g("iScansNegatively"), g("jScansPositively")
        bitmap = g("bitmapPresent")
        values = eccodes.codes_get_values(gid)
        missing = g("missingValue")
    finally:
        eccodes.codes_release(gid)

    ok_ranges = {step_range, "0-0"} if step_range == "0" else {step_range}  # an accumulation at step 0
    if info["shortName"] != short or info["stepRange"] not in ok_ranges:
        raise RuntimeError(f"{model}: expected {short} {step_range}, message is {info['shortName']} {info['stepRange']}")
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
        raise RuntimeError(f"{model} {short} {step_range}: missing values inside the box")
    return box


def fetch_model(model: str, run: dt.datetime) -> dict[str, np.ndarray]:
    """Every step of one run -> {"precip", "snow", "temp"} arrays [step][row][col] in inches and degrees F."""
    ranges_of = ecmwf_ranges if model == "ecmwf" else gfs_ranges
    url_of = (lambda s: ecmwf_url(run, s, "grib2")) if model == "ecmwf" else (lambda s: gfs_url(run, s))
    ny, nx = len(LATS), len(LONS)
    raw = {k: np.zeros((len(STEPS), ny, nx)) for k in ("tp", "sf", "csnow", "2t")}

    def step_range(short: str, step: int) -> str:
        if short == "2t":
            return str(step)
        if short == "csnow":
            return f"{step - 6}-{step}"
        return f"0-{step}" if step else "0"

    def one(job):
        k, step, short, rng = job
        buf = get(url_of(step), rng)
        with _lock:
            _bytes[model] += len(buf)
        return k, short, decode(model, buf, short, step_range(short, step))

    with cf.ThreadPoolExecutor(WORKERS[model]) as ex:
        ranges = list(ex.map(lambda s: ranges_of(run, s), STEPS))
        jobs = [(k, step, short, rng) for k, step in enumerate(STEPS) for short, rng in ranges[k].items()]
        for k, short, box in ex.map(one, jobs):
            raw[short][k] = box

    if model == "ecmwf":
        precip = raw["tp"] * M_TO_IN
        snow = raw["sf"] * M_TO_IN * 10
    else:
        precip = raw["tp"] * MM_TO_IN
        frac = raw["csnow"]
        if frac.min() < -1e-6 or frac.max() > 1 + 1e-6:
            raise RuntimeError(f"GFS CSNOW average outside 0-1: {frac.min()}..{frac.max()}")
        six_hour = np.diff(precip, axis=0, prepend=precip[:1])
        snow = np.cumsum(np.clip(six_hour, 0, None) * np.clip(frac, 0, 1) * 10, axis=0)
    temp = (raw["2t"] - 273.15) * 9 / 5 + 32

    out = {"precip": precip, "snow": snow, "temp": temp}
    for name in ("precip", "snow"):  # running totals never go down; packing noise can make them dip a hair
        a = out[name]
        dip = float((np.maximum.accumulate(a, axis=0) - a).max())
        if dip > 0.02:
            raise RuntimeError(f"{model} {name}: running total drops by {dip:.3f} in")
        out[name] = np.maximum.accumulate(np.clip(a, 0, None), axis=0)
    return out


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

def write(run: dt.datetime, models: dict[str, dict[str, np.ndarray]]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    tag = run.strftime("%Y%m%d%H")
    files = {}
    for model, fields in models.items():
        stack = []
        for name in FIELDS:
            q = np.round(fields[name] * SCALE[name])
            if q.min() < -32768 or q.max() > 32767:
                raise RuntimeError(f"{model} {name} doesn't fit the file's int16 ({q.min()}..{q.max()})")
            stack.append(q.astype("<i2"))
        name = f"{model}-{tag}.bin"
        tmp = OUT / (name + ".tmp")
        tmp.write_bytes(np.stack(stack).tobytes())
        os.replace(tmp, OUT / name)
        files[model] = name

    manifest = {
        "updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "run": run.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "steps": STEPS,
        "grid": {"west": WEST, "north": NORTH, "res": RES, "nx": len(LONS), "ny": len(LATS)},
        "fields": FIELDS,
        "scale": SCALE,
        "units": UNITS,
        "models": {
            "ecmwf": {"name": "ECMWF", "about": "ECMWF IFS, 0.25° open data", "file": files["ecmwf"]},
            "gfs": {"name": "GFS", "about": "NOAA GFS, 0.25°", "file": files["gfs"]},
        },
    }
    tmp = OUT / "manifest.json.tmp"
    tmp.write_text(json.dumps(manifest, indent=1))
    os.replace(tmp, OUT / "manifest.json")
    for old in OUT.glob("*.bin"):  # earlier runs, now that the manifest points at this one
        if old.name not in files.values():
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
        f = models[model]
        print(f"{model}: {_bytes[model] / 1e6:.0f} MB in {time.time() - t0:.0f} s; "
              f"10-day max precip {f['precip'][-1].max():.2f} in, snow {f['snow'][-1].max():.1f} in, "
              f"temp {f['temp'].min():.0f} to {f['temp'].max():.0f} °F", flush=True)
    write(run, models)
    print(f"wrote {OUT / 'manifest.json'}")
    report(True)


if __name__ == "__main__":
    sys.exit(main())
