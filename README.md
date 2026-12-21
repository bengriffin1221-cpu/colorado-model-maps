# Colorado forecast maps

ECMWF, GFS, HRRR and RRFS forecasts for Colorado, every 6 hours: ECMWF and GFS out to 10 days, RRFS to 84 hours,
HRRR to 48. The same hour's run of each model.

The page is the map first: one row of map names (the six everyday ones; the rest under "More"), the model names
above the map, the time under it with each day marked, then the legend. "Compare" adds a second map with its own
model names. The cross section, values at towns and how it works are folded below.

- **Rain and snow:** total and 6-hour precipitation, snowfall (10:1), snow depth
- **Temperature:** temperature, dew point, humidity
- **Wind:** wind, gusts
- **Sky:** cloud cover, precipitable water, instability (CAPE)

Folded below the maps is a **cross section**: a slice of the air along a line, from the ground to 200 mb (about
39,000 ft). It can be shaded by temperature, humidity or wind speed, with wind barbs, potential-temperature lines
and the freezing level drawn over it, for the first 120 hours. There are three named lines, or you can draw your own
on the map. Cross sections come from ECMWF and GFS only, and load the first time the section is opened.

`web/` is a static page that can sit on any host.

```
python3 fetch.py     # newest 00z/12z run ECMWF and GFS have finished; exits early if the page already has it
python3 serve.py     # preview at http://localhost:8041
```

## Files

- `fetch.py` finds the newest run and downloads only the fields the page uses: byte ranges from each file's index,
  about 1.64 GB per run (517 MB ECMWF, 842 MB GFS, 109 MB HRRR, 168 MB RRFS, measured 2026-12-19; 535 MB before
  cross sections), with nothing kept on disk. It crops to
  35.5–42.5° N, 111–100° W, converts units and writes `web/data/<model>-<run>-<field>.bin` (ten fields per model;
  about 107 KB each for ECMWF and GFS, 1.48 MB for HRRR, 2.47 MB for RRFS, before GitHub Pages gzips them).
  `web/data/manifest.json` is written last; it gives each model's grid and steps.
  - HRRR and RRFS come on NOAA's 3-km Lambert conformal grid. Each field is blended (bilinear) onto a
    latitude–longitude grid 0.035° by 0.027° apart (316 × 261 points, about 3 km each way), using the projection
    written out in `fetch.py`, so the job needs no map-projection library. Every message's grid keys are checked.
  - HRRR and RRFS are optional: if the run isn't out yet the page goes up without it, and a later hourly check
    fetches the run again once it is; if its files fail their checks, the page goes up without it for that run. The
    manifest's `absent` says which and why.
  - Precipitation, snowfall and temperature must be complete, or the update stops and the page keeps its last run.
  - Any other field that's missing at a step is written as no data for that step.
  - Cross sections add, for hours 0–120 every 6 h, temperature, humidity and the u and v wind at 850, 700, 600,
    500, 400, 300, 250 and 200 mb, plus surface pressure, about 840 MB more per run. They're stored as cubes
    `<model>-<run>-xt.bin` etc. ([step][level][row][col], about 0.44 MB each) and surface grids; the page loads
    them when the section comes into view.
  - Every request retries for about a minute on connection errors (before 2026-12-19, 6 of 157 hourly runs had
    failed on one "connection reset by peer").
- `build_geo.py --src FOLDER` writes `web/data/geo.json` (county lines and outlines, state lines, towns). Run it
  once; it reads Census county and municipality shapes from FOLDER and Natural Earth state lines. The page names
  the county of a map's highest or lowest point from the outlines, on any model's grid.
- `palette.py` writes `web/palette.js`, the color ramps. Each ramp is one hue, with lightness steps matched to one
  reference blue.
- `web/viewer.js` draws the maps in the browser from the grids, with bilinear blending, zoom and hover values. It
  loads a map's files the first time that map is picked: the shown models' and always ECMWF's and GFS's, which the
  hover card and town table list. The model names above a map choose its model; picking the one the other map
  shows swaps the two. Past a model's last hour its map says so; picking a model whose run ends before the hour
  shown moves the time to its last hour. Links keep the map, models and hour (`#snow/hrrr+rrfs/48`, `both` =
  ECMWF and GFS), and the cross section's line only while it's open; a link with a line opens it.

## Data and credit (keep on the page)

- ECMWF IFS forecast data, accessed from ECMWF's open data portal, © European Centre for Medium-Range Weather
  Forecasts (ECMWF). Licensed under CC BY 4.0, which requires this attribution.
  - Fields: `tp`, `sf`, `2t`, `2d`, `10u`, `10v`, `10fg`/`10fg3`, `sd`, `rsn`, `tcwv`, `tcc`, `mucape`.
- GFS 0.25° from NOAA/NCEP via the NOAA Open Data Dissemination bucket on AWS (`noaa-gfs-bdp-pds`).
  - Fields: APCP run total, CSNOW 6-hour average, TMP, DPT 2 m, UGRD/VGRD 10 m, GUST, SNOD, PWAT, TCDC (entire
    atmosphere, instantaneous), CAPE 180–0 mb above ground.
- HRRR (`noaa-hrrr-bdp-pds`, `hrrr.tHHz.wrfsfcfFF.grib2`) and RRFS (the operational bucket `noaa-rrfs-ops-pds`,
  `rrfs.tHHz.2dfld.3km.fFFF.conus.grib2`) from NOAA/NCEP via the same program.
  - Fields: as GFS, but snowfall from each model's own snowfall as water since the run began (HRRR's accumulated
    WEASD; RRFS's TSNOWP, GRIB2 parameter 0-1-50, which ecCodes has no name for), and TCDC's instant record.
- Where the models differ:
  - **Snowfall:** GFS has no snowfall field in these files, so its snowfall is an estimate: each 6-hour
    precipitation total times the share of those hours GFS called the precipitation type snow, at 10:1.
    RRFS's snowfall-as-water record can run above its own total precipitation (see Checked), so it's capped at the
    total precipitation; HRRR's never did.
  - **Gusts:** ECMWF's are the strongest gust in a window before each time: 1 hour to hour 90, 3 hours to hour 144,
    6 hours after. The windows are read from the files and stored in the manifest. GFS's, HRRR's and RRFS's are
    the gust at that hour.
  - **Humidity:** figured from temperature and dew point with the Magnus formula, over liquid water, for every
    model.
  - **Dew point and humidity:** HRRR's dew point record (DPT) matches the dew point from its own 2 m specific
    humidity and surface pressure; its humidity record (RH) runs several points lower than that moisture implies
    (medians 6.5–8.7 in one December run).
    The page uses DPT, so HRRR's humidity map runs above HRRR's own RH figure. RRFS's three records agree.
  - **Snow depth:** ECMWF's is snow water equivalent over snow density. RRFS leaves snow depth missing at a few
    lake points (7 in the box: Flaming Gorge, Lake McConaughy, Lake Meredith); those spots are no data.
  - **Winds:** HRRR's and RRFS's u and v are relative to their grid. That turns the direction, not the speed, and
    the maps use only the speed.

## Checked

2026-12-07, 12z run:

- Seven test messages (both models; precipitation, snowfall, the snow flag and 2 m temperature) match an
  independent xarray/cfgrib decode: identical, or within 2e-5 K for temperature.
- With the next run not out yet, the run search falls back to the one before, across the date line in UTC.
- ECMWF 10-day totals match Open-Meteo's copy of the same run within 0.01 in at four grid points.
- GFS at Steamboat: 0.65 in here vs 0.68 in on Open-Meteo's finer GFS grid.
- At hour 0 the high valleys are colder than the plains (Gunnison 11 °F vs La Junta 21 °F).

2026-12-10, 12z run, the added fields:

- 16 more messages match the cfgrib decode, within 2e-5.
- ECMWF matches Open-Meteo's copy of the same run at Denver, Steamboat and Lamar on every 6-hourly step. Largest
  differences: dew point 0.7 °F, wind 0.2 mph, gusts 0.1 mph, cloud 0.5%, CAPE 4 J/kg, snow depth 0.24 in;
  precipitable water identical.
- The gust comparison covers 31 of the 41 steps. Open-Meteo has no ECMWF gusts at hours 0 and 96–144, so the
  3-hour `10fg3` field used at hours 96–144 is checked only by the cfgrib decode.
- Humidity from the formula, against GFS's own 2 m humidity record at hours 24, 30 and 48:
  - Above 0 °C: within 0.1–0.2 points (median).
  - Between 0 and −10 °C: within about 1 point (median).
  - Below −10 °C (14 °F): GFS's own number runs 5–8 points higher (up to 19). GFS appears to count saturation over
    ice there; the page uses liquid water for both models, and says so.
- Denver's humidity and wind in the page's town table equal the same bilinear sample computed in Python.
- Precipitation, snowfall and temperature from the rewritten fetcher are byte-identical to the files the earlier
  fetcher published for the same run.
- The page leaves a block of no-data cells clear, with a dash in the hover card and town table. A map file that
  fails to load says so for that model only; the other model and the other maps keep working.

2026-12-19, 12z run, cross sections:

- All ten map files per model are byte-identical to what the live page published for the same run, so the
  fetcher's rewrite changed nothing there.
- Ten upper-air messages (both models; temperature, humidity, u, v at four levels; surface pressure) match the
  cfgrib decode.
- Open-Meteo's copies of the same runs (`ecmwf_ifs025`, `ncep_gfs025`) at 700, 500 and 250 mb, at Denver, Grand
  Junction and Lamar, every 6 hours to hour 120: temperature within 0.3 °C, humidity within 1.3%, wind within
  0.27 m/s, for both models. ECMWF surface pressure is within 5.4 hPa.
- On the west–east line through Denver the ground falls from 670 mb at 105.75° W (the Divide) to 812 mb in the west
  and 885 mb on the plains, and temperature falls with height.
- The page's hover values at 500 mb, 291 mi along that line equal the same sample computed in Python, for both
  models.

2026-12-19, 12z run, HRRR and RRFS:

- Grid: ecCodes' own latitude and longitude of every 3-km point in the crop (291 × 344), run through `fetch.py`'s
  projection, land on whole grid positions within 3e-12 of a point; ecCodes' latitude and longitude fields, blended
  onto the fine grid, come out within 1.5e-6° of each point's own position, rows north to south. For six towns the
  nearest 3-km point is the same by ecCodes and by `fetch.py`.
- Every field is listed exactly once at every 6-hour step (HRRR 0–48, RRFS 0–84).
- ECMWF and GFS: all 38 files (10 map fields and 9 cross-section fields each) are byte-identical to the ones written
  before HRRR and RRFS were added, for the same run.
- The page's values at five towns, for all four models at hours 24 and 84, equal the same bilinear sample computed
  in Python from the files (HRRR at hour 84: "ends hour 48"). Its county lookup from the new outlines names the same
  county as the old per-point list at all 1,305 ECMWF/GFS grid points.
- `fetch.py`'s run choice and HRRR/RRFS failure handling, with the network mocked (14 cases): a late model is fetched
  again once out, not for failed checks or files missing mid-run; failed checks or an unexpected error leave that
  model out; a failed download stops the update; ECMWF or GFS failing stops it.
- Open-Meteo's copies of the same runs (`ncep_hrrr_conus`, `ncep_rrfs_conus`) at 15 towns, every 6 hours, median /
  90th-percentile differences, HRRR then RRFS: temperature 0.45 / 1.9 and 0.44 / 1.9 °F; wind 0.45 / 1.9 and
  0.37 / 1.2 mph; gusts 0.49 / 2.1 and 0.42 / 1.9 mph; precipitation 0 / 0 and 0 / 0.003 in; cloud 0.1 / 11 and
  0.1 / 1.8%; precipitable water 0.002 / 0.006 and 0.001 / 0.005 in; HRRR snow depth 0 / 0.11 in (Open-Meteo has
  none for RRFS); CAPE was zero nearly everywhere (December).
- Dew point: RRFS 0.56 / 1.8 °F, HRRR 2.9 / 4.7 °F. Open-Meteo derives HRRR's dew point from HRRR's humidity
  record (they agree within 1 °C at six towns). Which HRRR record is right: the dew point from its 2 m specific
  humidity (SPFH) and surface pressure matches its DPT record within 0.1 °F at hours 0, 24 and 48 (median +0.02 °F),
  while its RH record runs 6.5–8.7 points (median) below the humidity that moisture gives. RRFS's DPT, RH and SPFH
  agree within 0.1 °F and 0.2 points.
- Snowfall as water: HRRR's never exceeds its total precipitation. RRFS's exceeds it at 5,158 points by hour 84, by
  up to 3.9 mm (35%); where precipitation passed 2 mm, the 99th-percentile ratio was 1.20. Hence the cap. RRFS's own
  snowfall depth (ASNOW) over this water record has a median ratio of 13.6 where both pass 0.5 in, a reasonable
  snow-to-water ratio, so the record is water, as its GRIB2 parameter says.
- At hour 0 the high valleys are colder than the plains in both (HRRR: Gunnison 12 °F, Leadville 22 °F, Lamar 25 °F,
  Denver 51 °F; Open-Meteo's copy agrees).

## Updating and hosting

`.github/workflows/update.yml` runs on GitHub every hour at :40.

- It asks the live page's `manifest.json` which run it shows. When ECMWF and GFS both have a newer one (about 7.5
  hours after 00z and 12z, so around 12:35 AM and 12:35 PM Mountain), it runs `fetch.py` and publishes `web/` to
  GitHub Pages. Otherwise it stops in seconds, unless HRRR or RRFS was left out of the live run for not being out
  yet and now is; then it fetches that run again.
- HRRR's 48-hour files land about 1¾ hours after the run starts and RRFS's 84-hour files about 3½ hours after
  (Last-Modified times of the Dec 18–19 runs), so both are normally out well before ECMWF.
- A push to `main` or the "Run workflow" button publishes right away.
- Before cross sections, a publishing run took 1.5–7.5 minutes (Dec 14–19), almost all of it ECMWF's 210 MB
  (229–382 s from GitHub that week). Cross sections add about 2.5 times the ECMWF bytes, so expect roughly 10–15
  minutes more. The job stops after 90 minutes.
- The forecast data is never committed (see `.gitignore`).
- GitHub turns off scheduled workflows in a public repository after 60 days without a commit, so the workflow makes
  an empty commit when the last one is 45 days old.

To preview locally, run `python3 fetch.py` first (the repository has no data files), then `python3 serve.py`.
