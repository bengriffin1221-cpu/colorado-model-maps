# Colorado forecast maps

ECMWF, GFS, HRRR and RRFS forecasts for Colorado, every 6 hours: ECMWF and GFS out to 10 days, RRFS to 84 hours,
HRRR to 48. The same hour's run of each model.

The page is the map first: one row of map names (the six everyday ones; the rest under "More"), the model names on
the map's left with "Compare" and the zoom buttons on its right (all of them above it in a narrow window), and the
legend and the time, with each day marked, under it. "Compare" adds a second map with its own model names. The
upper-level map, the cross section, values at towns and how it works are folded below. The page is cream with dark
ink, in Helvetica or Arial (no web fonts), and the maps show only Colorado, with its mountains shaded under the
weather.

- **Rain and snow:** total and 6-hour precipitation, snowfall (10:1), snow depth
- **Temperature:** temperature, dew point, humidity
- **Wind:** wind, gusts
- **Sky:** cloud cover, precipitable water, instability (CAPE)
- **Added 2026-12-21:** rain or snow (the kind falling at that hour, by rate), highs and lows, feels like, freezing
  level, low/middle/high clouds, visibility, simulated radar, sea-level pressure lines over 6-hour precipitation,
  lightning, hail, smoke near the ground, and snowfall at the models' own snow-to-water ratio. Not every model has
  every one: the model names above a map grey out where one doesn't, and the map switches to a model that does.
- **Chances** (under More, also 2026-12-21): from the GFS ensemble's 31 runs, the chance of at least 0.1 in of rain
  or melted snow, or 1, 6 or 12 in of snow, by each time. One source, so the map shows its name instead of the
  model names, and there is nothing to compare.

Folded below the maps is an **upper-level map** (2026-12-21): the height of the 500 mb level, about 18,000 ft up,
every 60 m, over the wind speed there, across the western US from ECMWF or GFS, so the troughs and ridges that steer
Colorado's weather show. It follows the time bar and loads the first time it's opened.

Also folded is a **cross section**: a slice of the air along a line, from the ground to 200 mb (about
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
  about 3.2 GB per run (727 MB ECMWF, 1,221 MB GFS, 239 MB HRRR, 591 MB RRFS with their hourly files,
  374 MB for the GFS ensemble, measured 2026-12-21; 2.7 GB before the chances and the upper-level map, 1.64 GB
  before the other added maps, 535 MB before cross sections), with nothing kept on disk. It crops to
  35.5–42.5° N, 111–100° W, converts units and writes `web/data/<model>-<run>-<field>.bin` (18 to 25 fields per model;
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
  - The chances come from the GFS ensemble (`noaa-gefs-pds`, the 0.25° `pgrb2sp25` files of the control run and the
    30 perturbed runs). Each run's 6-hour precipitation buckets are added up, and so is the part that fell as snow
    (the bucket times the share of its 6 hours the run called snow); each run is held to the threshold, then the runs
    at or over it are counted. The maps are `gefs-<run>-cp01.bin`, `-cs1`, `-cs6`, `-cs12` (tenths of a percent), and
    the manifest gives the number of runs used. The ensemble is optional and never stops the update: a run missing a
    step or failing a check is dropped; with fewer than 25 left, the run not out, or anything else going wrong, the
    chance maps are left out (`absent`). Its runs finish about two hours before ECMWF's, so it's never fetched again
    for being late.
  - The upper-level map reads ECMWF's and GFS's 500 mb height at every step and the 500 mb wind after hour 120 (to
    hour 120 the wind is cut from the cross section's records), over 139–81° W and 24–54° N at every other 0.25°
    point: `<model>-<run>-z500.bin` (m) and `-w500.bin` (tenths of a mph), about 0.57 MB each, listed under the
    manifest's `upper`. A record that fails its checks is no data for that step; this map never stops the update.
  - Every request retries for about a minute on connection errors (before 2026-12-19, 6 of 157 hourly runs had
    failed on one "connection reset by peer").
- `build_geo.py --src FOLDER` writes `web/data/geo.json` (county lines and outlines, state lines, towns). Run it
  once; it reads Census county and municipality shapes from FOLDER and Natural Earth state lines. The page names
  the county of a map's highest or lowest point from the outlines, on any model's grid.
- `build_west.py` writes `web/data/geo-west.json` for the upper-level map: coastlines and big lakes, country borders,
  state and province lines (Mexico's from the 1:10m layer, which the 1:50m one lacks) and 15 cities, from Natural
  Earth in cartopy's cache. Run it once. The page draws them in a Lambert conformal view (standard parallels 30° and
  50° N, centered on 110° W) whose projection is written out in `viewer.js`.
- `build_relief.py --src FILE` writes the two terrain pictures from ETOPO 2022's 30-arc-second heights (a netCDF with
  lat, lon and z). Run it once and commit both; the hourly update can't make them.
  - `web/relief.jpg` is light and shadow only, gray where the ground is flat. The page blends it over the weather
    (hard-light, 0.46, fading past 2× zoom). The colors carry numbers in how light they are, so the shading keeps
    only fine detail and is capped and evened out: a broad dark slope would read as more snow.
  - `web/ground.jpg` is soft cream terrain, shown where a map has nothing to draw. Without either picture the maps
    still draw, on plain cream.
- `palette.py` writes `web/palette.js`, the color ramps. Each ramp is one hue, with lightness steps matched to one
  reference blue.
- `web/viewer.js` draws the maps in the browser from the grids, with bilinear blending, zoom and hover values. The page
  fits the window and refits when it changes: the map is as tall as the window allows, and the map names keep to one
  line (`size()` and `fitNames()`; check changes at 1280×680, 1440×789 and a phone's 375×812). Town names are dark
  over light colors and cream over dark ones (`nameInk()`), and a small town's waits for more zoom where it would run
  into a bigger one's. It
  loads a map's files the first time that map is picked: the shown models' and always ECMWF's and GFS's, which the
  hover card and town table list. The model names above a map choose its model; picking the one the other map
  shows swaps the two. Past a model's last hour its map says so; picking a model whose run ends before the hour
  shown moves the time to its last hour. Links keep the map, models and hour (`#snow/hrrr+rrfs/48`, `both` =
  ECMWF and GFS; `gefs` for the chances), the cross section's line only while it's open (a link with a line opens
  it), and `/upper` while the upper-level map is open.

## Data and credit (keep on the page)

- ECMWF IFS forecast data, accessed from ECMWF's open data portal, © European Centre for Medium-Range Weather
  Forecasts (ECMWF). Licensed under CC BY 4.0, which requires this attribution.
  - Fields: `tp`, `sf`, `2t`, `2d`, `10u`, `10v`, `10fg`/`10fg3`, `sd`, `rsn`, `tcwv`, `tcc`, `mucape`; `gh`, `u`
    and `v` at 500 hPa for the upper-level map.
- Terrain: NOAA National Centers for Environmental Information, ETOPO 2022 global relief model,
  https://doi.org/10.25921/fd45-gt74 (public domain).
- GFS 0.25° from NOAA/NCEP via the NOAA Open Data Dissemination bucket on AWS (`noaa-gfs-bdp-pds`).
  - Fields: APCP run total, CSNOW 6-hour average, TMP, DPT 2 m, UGRD/VGRD 10 m, GUST, SNOD, PWAT, TCDC (entire
    atmosphere, instantaneous), CAPE 180–0 mb above ground; HGT, UGRD and VGRD at 500 mb for the upper-level map.
- The GFS ensemble (GEFS) 0.25° from NOAA/NCEP via the same program (`noaa-gefs-pds`,
  `gefs.YYYYMMDD/HH/atmos/pgrb2sp25/{gec00,gep01-gep30}.tHHz.pgrb2s.0p25.fFFF`).
  - Fields: APCP 6-hour buckets, CSNOW 6-hour averages.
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

2026-12-21, 00z run, the added maps:

- Every new record was decoded once per model first (GRIB2 numbers, units, level, step range, values over Colorado),
  and is checked by those numbers on every run: several have no ecCodes name, and some numbers differ by model (the
  precipitation-type flags are 192-195 in GFS, 33-36 in HRRR and RRFS). RRFS lists three aerosols at 8 m; its smoke
  is the organic matter (aerosol type 62010), matched by its index label and checked on decode.
- The 58 files that existed before are unchanged against the live site for the same run, except RRFS dew point (309
  values off by 0.1 °F: rounding on GitHub's Linux machine against this Mac, as before).
- Open-Meteo's copies of the same runs at 15 towns, median / 90th-percentile differences: cloud layers 0-0.3 / 1-8%
  (ECMWF, HRRR, RRFS; Open-Meteo has none for GFS); sea-level pressure 0.03-0.31 / 0.1-1.3 mb; visibility 0.1-0.6 mi;
  HRRR's and RRFS's highs and lows 0.3-0.6 / 1.8-2.4 °F. At exact 0.25° grid points, GFS's freezing level is within
  14 ft at the median (its 90th percentile, about 4,900 ft, is the cold-valley inversions: Open-Meteo gives the
  lowest freezing level, the page the highest); ECMWF's lows 0.7 °F and highs 1.0 °F (ECMWF's own maximum catches
  afternoon peaks between Open-Meteo's 3-hourly samples).
- Every day's high is at least, and low at most, the page's 6-hourly temperatures in that day (ECMWF's 3-hour
  maximum and minimum sat up to 1.4 °F inside its own 2 m temperature, so they are folded in).
- Rain or snow: rain teal, snow blue, a mix or ice orange, 4 rate steps each, pass the data-viz validator's
  color-blind and normal-vision separation at every step (a pink and a red for mix and freezing rain apart did not).
  Smoke's 7 steps pass its ordinal checks.
- Feels like matches the NWS wind chill and heat index charts within 0.5 °F at eight points.
- A summer run (12z 20 Aug 2026) has smoke up to 2,640 µg/m³ (HRRR, near a fire), lightning to about 7
  flashes/km²/5 min, hail to 0.9 in (HRRR) and 3.6 in (RRFS), and radar to 62 dBZ.
- Open-Meteo's GFS freezing level is GFS's "0C isotherm" record (within 5 m at eight grid points, four hours), not
  the highest freezing level the page uses (up to 1,319 m apart). GFS's MSLET is 2-3.5 times smoother than its PRMSL
  over the box (mean grid-step second difference 0.26-0.34 against 0.61-1.17 hPa at hours 12, 24 and 48).
- Lightning's unit (flashes per km² per 5 minutes, the McCaul lightning-threat diagnostic) is from the University of
  Utah's HRRR field table, not an NCEP document. HRRR gives it on the hour and RRFS as the hourly maximum, so RRFS's
  6-hour maximum tends to read higher; the page says so.
- In the browser: the town table's values for freezing level, pressure with precipitation, highs, feels like,
  visibility and rain or snow (60 values, all four models where they have the map) equal the same samples computed in
  Python from the files; a freezing-level transect jumps from heights to "at the ground" with no blended heights in
  between; highs and lows open on whole days only; with HRRR and RRFS both left out, their four maps are greyed and a
  link to one opens precipitation instead.
- No outside source checked: radar, rain or snow (rate and kind), smoke, lightning, hail, the models' own snowfall,
  and GFS's cloud layers and highs and lows (Open-Meteo has none of these for these models). They are checked only by
  their GRIB2 numbers, units and plausible values.

2026-12-21, 00z run, the chances and the upper-level map:

- Chances: every value is a whole number of runs out of 31; no chance drops from one step to the next; at every
  point and step 12 in ≤ 6 in ≤ 1 in of snow ≤ 0.1 in of water (1 in of snow at 10:1 is 0.1 in of water, and the
  snow is part of the water); hour 0 is 0 everywhere.
- A separate recount at six towns by hour 72 (Denver, Vail, Steamboat Springs, Durango, Grand Junction, Wolf Creek
  Pass), with its own index parsing, each record downloaded on its own and decoded with cfgrib, gives the same
  number of runs for all four thresholds (e.g. Denver 18 of 31 for 1 in of snow, Wolf Creek Pass 10 for 6 in).
- The town table on the chance maps (136 values at four times) equals the same bilinear samples computed in Python.
- Open-Meteo's ensemble API documents no way to pick a run, so its GFS ensemble couldn't be lined up with this one.
- Upper-level map: Open-Meteo's copies of the same runs (single-runs API, `cell_selection=nearest`) at ten places
  across the West, every 6 hours to 240: ECMWF's and GFS's 500 mb height within 1 m and wind within 0.5 mph (410
  pairs each). With Open-Meteo's default cell choice, GFS differed by up to 13 m at San Francisco and Salt Lake City,
  where Open-Meteo moved the request to a neighboring grid point; the other eight places matched either way.
- A full update for the run left every earlier file unchanged, and wrote the chances and the upper-level fields
  byte for byte as the separate test fetches had.
- Mocked update runs (20 cases): the ensemble left out for not being out, failing its checks or a failed download
  never stops the update or refetches a run the page already has; the earlier HRRR and RRFS cases still pass.

2026-12-23, the cream look:

- The shading against the legend: over the snow and precipitation colors, averaged over about 3 km, 83% of the state
  keeps its step, 16% moves one and 1.6% two or more, with almost no lean toward dark (0.06 of a step). Plain
  hillshading at the strength first tried moved 10% of the state two or more steps, nearly all of it darker.
- The terrain lines up with the map: the match is best with no shift (a two-pixel shift drops it from 0.96 to 0.68),
  and the highest point near Mount Elbert, Pikes Peak, Blanca Peak and Longs Peak is within 0.2 km of the real summit.
- The hover card equals the town table at all 34 towns, and the cursor's place is within 0.005°.
- Thirteen window sizes from 375×667 to 2560×1300, with one map and with two: nothing runs off the side; in windows
  at least 640 px tall and 761 px wide a map, its legend and its time bar fit without scrolling.
- Turning a phone with the value cards open closes them, and the page stays as wide as the screen.
- All 31 maps drawn and looked at; also with HRRR, RRFS, the ensemble, the upper-level data and both terrain pictures
  missing.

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
- When `style.css`, `palette.js` or `viewer.js` changes, change the `?v=` date on all three in `index.html`. GitHub
  Pages lets browsers keep files for 10 minutes, so a reload just after an update could otherwise mix old and new.
- The forecast data is never committed (see `.gitignore`).
- GitHub turns off scheduled workflows in a public repository after 60 days without a commit, so the workflow makes
  an empty commit when the last one is 45 days old.

To preview locally, run `python3 fetch.py` first (the repository has no data files), then `python3 serve.py`.
