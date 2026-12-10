# Colorado forecast maps

ECMWF and GFS forecasts for Colorado, side by side: total precipitation, 6-hour precipitation, snowfall (10:1)
and temperature, every 6 hours out to 10 days. `web/` is a static page that can sit on any host.

```
python3 fetch.py     # newest 00z/12z run both models have finished; exits early if the page already has it
python3 serve.py     # preview at http://localhost:8041
```

## Files

- `fetch.py` finds the newest run, downloads only the fields the maps use (byte ranges from each file's index, about
  115 MB per run, nothing kept on disk), crops to 35.5–42.5° N, 111–100° W, converts units and writes
  `web/data/<model>-<run>.bin` plus `web/data/manifest.json` (written last).
- `build_geo.py --src FOLDER` writes `web/data/geo.json` (county lines, state lines, towns, each grid point's
  county). Run once; it reads Census county and municipality shapes from FOLDER and Natural Earth state lines.
- `palette.py` writes `web/palette.js`, the color ramps (lightness steps matched to one reference blue).
- `web/viewer.js` draws the maps in the browser from the grids: bilinear blending, zoom, hover values.

## Data and credit (keep on the page)

- ECMWF IFS forecast data, accessed from ECMWF's open data portal, © European Centre for Medium-Range Weather
  Forecasts (ECMWF). Licensed under CC BY 4.0, which requires this attribution. Fields: `tp`, `sf`, `2t`.
- GFS 0.25° from NOAA/NCEP via the NOAA Open Data Dissemination bucket on AWS (`noaa-gfs-bdp-pds`). Fields: APCP
  run total, CSNOW 6-hour average, TMP 2 m.
- GFS has no snowfall field in these files, so its snowfall is an estimate: each 6-hour precipitation total times
  the share of those hours GFS called the precipitation type snow, at 10:1.

## Checked (2026-12-07, 12z run)

- Seven test messages (both models; precipitation, snowfall, the snow flag and 2 m temperature) match an
  independent xarray/cfgrib decode: identical, or within 2e-5 K for temperature.
- With the next run not out yet, the run search falls back to the one before, across the date line in UTC.
- ECMWF 10-day totals match Open-Meteo's copy of the same run within 0.01 in at four grid points.
- GFS at Steamboat: 0.65 in here vs 0.68 in on Open-Meteo's finer GFS grid.
- At hour 0 the high valleys are colder than the plains (Gunnison 11 °F vs La Junta 21 °F).

## Updating and hosting

`.github/workflows/update.yml` runs on GitHub every hour at :40. It asks the live page's `manifest.json` which run it
shows; when both models have a newer one (about 7.5 hours after 00z and 12z, so around 12:35 AM and 12:35 PM
Mountain), it runs `fetch.py` and publishes `web/` to GitHub Pages. Otherwise it stops in seconds. A push to `main`
or the "Run workflow" button publishes right away. The forecast data is never committed (see `.gitignore`).

GitHub turns off scheduled workflows in a public repository after 60 days without a commit, so the workflow makes
an empty commit when the last one is 45 days old.

To preview locally, run `python3 fetch.py` first (the repository has no data files), then `python3 serve.py`.
