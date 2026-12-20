# Colorado forecast maps

ECMWF and GFS forecasts for Colorado, side by side, every 6 hours out to 10 days:

- **Rain and snow:** total and 6-hour precipitation, snowfall (10:1), snow depth
- **Temperature:** temperature, dew point, humidity
- **Wind:** wind, gusts
- **Sky:** cloud cover, precipitable water, instability (CAPE)

Below the maps is a **cross section**: a slice of the air along a line, from the ground to 200 mb (about
39,000 ft). It can be shaded by temperature, humidity or wind speed, with wind barbs, potential-temperature lines
and the freezing level drawn over it, for the first 120 hours. There are three named lines, or you can draw your own
on the map.

`web/` is a static page that can sit on any host.

```
python3 fetch.py     # newest 00z/12z run both models have finished; exits early if the page already has it
python3 serve.py     # preview at http://localhost:8041
```

## Files

- `fetch.py` finds the newest run and downloads only the fields the page uses: byte ranges from each file's index,
  about 1.36 GB per run (517 MB ECMWF, 842 MB GFS, measured 2026-12-19; 535 MB before cross sections), with
  nothing kept on disk. It crops to
  35.5–42.5° N, 111–100° W, converts units and writes `web/data/<model>-<run>-<field>.bin` (ten fields per model,
  about 107 KB each). `web/data/manifest.json` is written last.
  - Precipitation, snowfall and temperature must be complete, or the update stops and the page keeps its last run.
  - Any other field that's missing at a step is written as no data for that step.
  - Cross sections add, for hours 0–120 every 6 h, temperature, humidity and the u and v wind at 850, 700, 600,
    500, 400, 300, 250 and 200 mb, plus surface pressure, about 840 MB more per run. They're stored as cubes
    `<model>-<run>-xt.bin` etc. ([step][level][row][col], about 0.44 MB each) and surface grids; the page loads
    them when the section comes into view.
  - Every request retries for about a minute on connection errors (before 2026-12-19, 6 of 157 hourly runs had
    failed on one "connection reset by peer").
- `build_geo.py --src FOLDER` writes `web/data/geo.json` (county lines, state lines, towns, each grid point's
  county). Run it once; it reads Census county and municipality shapes from FOLDER and Natural Earth state lines.
- `palette.py` writes `web/palette.js`, the color ramps. Each ramp is one hue, with lightness steps matched to one
  reference blue.
- `web/viewer.js` draws the maps in the browser from the grids, with bilinear blending, zoom and hover values. It
  loads a map's files the first time that map is picked.

## Data and credit (keep on the page)

- ECMWF IFS forecast data, accessed from ECMWF's open data portal, © European Centre for Medium-Range Weather
  Forecasts (ECMWF). Licensed under CC BY 4.0, which requires this attribution.
  - Fields: `tp`, `sf`, `2t`, `2d`, `10u`, `10v`, `10fg`/`10fg3`, `sd`, `rsn`, `tcwv`, `tcc`, `mucape`.
- GFS 0.25° from NOAA/NCEP via the NOAA Open Data Dissemination bucket on AWS (`noaa-gfs-bdp-pds`).
  - Fields: APCP run total, CSNOW 6-hour average, TMP, DPT 2 m, UGRD/VGRD 10 m, GUST, SNOD, PWAT, TCDC (entire
    atmosphere, instantaneous), CAPE 180–0 mb above ground.
- Where the models differ:
  - **Snowfall:** GFS has no snowfall field in these files, so its snowfall is an estimate: each 6-hour
    precipitation total times the share of those hours GFS called the precipitation type snow, at 10:1.
  - **Gusts:** ECMWF's are the strongest gust in a window before each time: 1 hour to hour 90, 3 hours to hour 144,
    6 hours after. The windows are read from the files and stored in the manifest. GFS's are the gust at that hour.
  - **Humidity:** figured from temperature and dew point with the Magnus formula, over liquid water, for both
    models.
  - **Snow depth:** ECMWF's is snow water equivalent over snow density.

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

## Updating and hosting

`.github/workflows/update.yml` runs on GitHub every hour at :40.

- It asks the live page's `manifest.json` which run it shows. When both models have a newer one (about 7.5 hours
  after 00z and 12z, so around 12:35 AM and 12:35 PM Mountain), it runs `fetch.py` and publishes `web/` to GitHub
  Pages. Otherwise it stops in seconds.
- A push to `main` or the "Run workflow" button publishes right away.
- Before cross sections, a publishing run took 1.5–7.5 minutes (Dec 14–19), almost all of it ECMWF's 210 MB
  (229–382 s from GitHub that week). Cross sections add about 2.5 times the ECMWF bytes, so expect roughly 10–15
  minutes more. The job stops after 90 minutes.
- The forecast data is never committed (see `.gitignore`).
- GitHub turns off scheduled workflows in a public repository after 60 days without a commit, so the workflow makes
  an empty commit when the last one is 45 days old.

To preview locally, run `python3 fetch.py` first (the repository has no data files), then `python3 serve.py`.
