/* Colorado forecast maps. Reads data/manifest.json and data/geo.json, then, for whichever map is picked, the files of
   the models shown and of ECMWF and GFS (small; the hover card always lists them). Each field is its own file,
   fetched the first time a map needs it. Every map is drawn in the browser: the model's grid, blended between grid
   points, onto one canvas; county lines, towns and a veil over the neighboring states onto a second canvas above it.
   One map, or two to compare, share one view, one time and one hover point; the model names above each map choose
   its model. Each model has its own grid (0.25° for ECMWF and GFS, about 3 km for HRRR and RRFS) and its own last
   hour.
   Animation runs on setTimeout, not requestAnimationFrame (some embedded browser panes throttle frames). */
(() => {
  "use strict";

  const PAL = window.PALETTE;
  const TZ = "America/Denver";
  const HOME = { west: -109.09, east: -102.01, south: 36.965, north: 41.03 }; // the map: Colorado and a hair around it
  const KX = Math.cos(39 * Math.PI / 180);   // a degree of longitude is this much of a degree of latitude here
  const ASPECT = ((HOME.east - HOME.west) * KX) / (HOME.north - HOME.south);
  const SIDE = 130;                          // px beside a lone map: the model names on its left, the tools on its right
  // the terrain pictures (build_relief.py): the box they cover, and how strongly the light and shadow mix into the maps'
  // colors (read that script before raising it: the colors carry the numbers)
  const RELIEF = { west: -109.2, north: 41.15, lon: 7.3, lat: 4.3, strength: 0.46 };
  const MAX_ZOOM = 6;
  const CO = { west: -109.06, east: -102.04, south: 36.99, north: 41.01 };
  const MAJOR = new Set(["Denver", "Colorado Springs", "Fort Collins", "Pueblo", "Grand Junction", "Durango",
    "Alamosa", "Steamboat Springs", "Lamar"]);   // the towns small maps keep
  const ORDER = ["ecmwf", "gfs", "hrrr", "rrfs", "gefs"]; // the order maps and table columns go in
  const ENS = "gefs";                              // the GFS ensemble: only the chance maps, one source, no model names
  const GLOBAL = ["ecmwf", "gfs"];                 // always loaded: the hover card and the table list them
  let MODELS = [];                                 // the models this run has
  const PAPER = "#f7f4ec", INK = "#26231e", GROUND = "#f2ecdf";
  const FACE = '"Helvetica Neue", Helvetica, Arial, sans-serif';

  const tempBreaks = [];
  for (let t = -30; t <= 95; t += 5) tempBreaks.push(t);
  const CHANCE_BREAKS = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90];   // %; with 31 runs each run is about 3 points
  const CHANCE_IDX = [1, 2, 3, 5, 6, 7, 8, 10, 11, 12];            // ten steps of a 13-step ramp, light to dark

  // breaks are each color's lower edge. With floor, values under the first break are left clear.
  // caption: "max" = most in Colorado, "range" = lowest to highest, "mean" = Colorado's average.
  const PRODUCTS = {
    precip: { name: "Total precipitation", fields: ["precip"], kind: "total", unit: "in", digits: 2, floor: true,
      breaks: [0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8], colors: PAL.precip, lut: [0, 12, 0.001],
      title: "Precipitation, inches", caption: "max", none: "none in Colorado" },
    precip6: { name: "6-hour precipitation", fields: ["precip"], kind: "window", unit: "in", digits: 2, floor: true,
      breaks: [0.01, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2], colors: PAL.precip, lut: [0, 4, 0.001],
      title: "Precipitation in 6 hours, inches", caption: "max", none: "none in Colorado" },
    snow: { name: "Total snowfall", fields: ["snow"], kind: "total", unit: "in", digits: 1, floor: true,
      breaks: [0.1, 1, 2, 3, 4, 6, 8, 10, 12, 18, 24, 36, 48], colors: PAL.snow, lut: [0, 80, 0.01],
      title: "Snow, inches", caption: "max", none: "no snow in Colorado" },
    depth: { name: "Snow depth", fields: ["depth"], kind: "now", unit: "in", digits: 1, floor: true,
      breaks: [0.5, 1, 2, 4, 6, 8, 12, 18, 24, 36, 48, 60, 72], colors: PAL.snow, lut: [0, 200, 0.05],
      title: "Snow on the ground, inches", caption: "max", none: "no snow on the ground in Colorado" },
    temp: { name: "Temperature", fields: ["temp"], kind: "now", unit: "°F", digits: 0, floor: false,
      breaks: tempBreaks, colors: [...PAL.cold].reverse().concat([PAL.neutral], PAL.warm), lut: [-60, 130, 0.1],
      title: "Temperature, °F", caption: "range" },
    dewpt: { name: "Dew point", fields: ["dewpt"], kind: "now", unit: "°F", digits: 0, floor: false,
      breaks: [-10, 0, 10, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65], colors: PAL.moist, lut: [-70, 100, 0.1],
      title: "Dew point, °F", caption: "range" },
    rh: { name: "Humidity", fields: ["temp", "dewpt"], derive: "rh", kind: "now", unit: "%", digits: 0, floor: false,
      breaks: [10, 20, 30, 40, 60, 70, 80, 90], colors: [...PAL.dry].reverse().concat([PAL.neutral], PAL.wet),
      lut: [0, 100, 0.1], title: "Humidity, %", caption: "range" },
    wind: { name: "Wind", fields: ["wind"], kind: "now", unit: "mph", digits: 0, floor: true,
      breaks: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80], colors: PAL.wind, lut: [0, 160, 0.1],
      title: "Wind, mph", caption: "max" },
    gust: { name: "Wind gusts", fields: ["gust"], kind: "now", unit: "mph", digits: 0, floor: true,
      breaks: [10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 90, 100], colors: PAL.wind, lut: [0, 200, 0.1],
      title: "Gusts, mph", caption: "max" },  // its note comes from the manifest's gust windows
    cloud: { name: "Cloud cover", fields: ["cloud"], kind: "now", unit: "%", digits: 0, floor: true,
      breaks: [10, 20, 30, 40, 50, 60, 70, 80, 90], colors: PAL.cloud, lut: [0, 100, 0.1],
      title: "Clouds, % of the sky", caption: "mean" },
    pwat: { name: "Precipitable water", fields: ["pwat"], kind: "now", unit: "in", digits: 2, floor: false,
      breaks: [0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.25, 1.5], colors: PAL.moist, lut: [0, 4, 0.001],
      title: "Precipitable water, inches", caption: "range" },
    cape: { name: "Instability", fields: ["cape"], kind: "now", unit: "J/kg", digits: 0, floor: true,
      breaks: [100, 250, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 3500, 4000, 5000], colors: PAL.warm,
      lut: [0, 8000, 1], title: "Instability (CAPE), J/kg", caption: "max",
      none: "no instability in Colorado" },
    // added 2026-12-21: not every model has every one (the model names grey out where it doesn't)
    ptype: { name: "Rain or snow", fields: ["prate", "ptype"], kind: "now", draw: "ptype", unit: "in/hr", digits: 2,
      floor: true, breaks: [0.005, 0.03, 0.1, 0.25], lut: [0, 5, 0.0005], caption: "max",
      title: "Falling at that hour, inches an hour", none: "no rain or snow falling in Colorado" },
    feels: { name: "Feels like", fields: ["temp", "dewpt", "wind"], derive: "feels", kind: "now", unit: "°F", digits: 0,
      floor: false, breaks: tempBreaks, colors: [...PAL.cold].reverse().concat([PAL.neutral], PAL.warm), lut: [-90, 150, 0.1],
      title: "Feels like, °F", caption: "range" },
    tmax: { name: "Highs", fields: ["tmax"], kind: "day", word: "High", unit: "°F", digits: 0, floor: false,
      breaks: tempBreaks, colors: [...PAL.cold].reverse().concat([PAL.neutral], PAL.warm), lut: [-60, 130, 0.1],
      title: "High, °F", caption: "range" },
    tmin: { name: "Lows", fields: ["tmin"], kind: "day", word: "Low", unit: "°F", digits: 0, floor: false,
      breaks: tempBreaks, colors: [...PAL.cold].reverse().concat([PAL.neutral], PAL.warm), lut: [-60, 130, 0.1],
      title: "Low, °F", caption: "range" },
    fzl: { name: "Freezing level", fields: ["fzl"], kind: "now", unit: "ft", digits: 0, floor: false,
      breaks: [4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000, 14000], firstLabel: "ground",
      colors: [...PAL.cold].reverse().slice(0, 12), lut: [0, 25000, 1], caption: "range",
      title: "Freezing level, feet", ground: true }, // 0: at the ground
    lcc: { name: "Low clouds", fields: ["lcc"], kind: "now", unit: "%", digits: 0, floor: true,
      breaks: [10, 20, 30, 40, 50, 60, 70, 80, 90], colors: PAL.cloud, lut: [0, 100, 0.1],
      title: "Low clouds, % of the sky", caption: "mean" },
    mcc: { name: "Middle clouds", fields: ["mcc"], kind: "now", unit: "%", digits: 0, floor: true,
      breaks: [10, 20, 30, 40, 50, 60, 70, 80, 90], colors: PAL.cloud, lut: [0, 100, 0.1],
      title: "Middle clouds, % of the sky", caption: "mean" },
    hcc: { name: "High clouds", fields: ["hcc"], kind: "now", unit: "%", digits: 0, floor: true,
      breaks: [10, 20, 30, 40, 50, 60, 70, 80, 90], colors: PAL.cloud, lut: [0, 100, 0.1],
      title: "High clouds, % of the sky", caption: "mean" },
    vis: { name: "Visibility", fields: ["vis"], kind: "now", unit: "mi", digits: 1, floor: false,
      breaks: [0.25, 0.5, 1, 2, 3, 5, 7, 10], colors: [...PAL.cloud].reverse().slice(0, 8).concat([null]), lut: [0, 100, 0.01],
      title: "Visibility, miles", caption: "min", none: "no fog or haze in Colorado" },
    refc: { name: "Radar", fields: ["refc"], kind: "now", unit: "dBZ", digits: 0, floor: true,
      breaks: [10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65], colors: PAL.precip.slice(1), lut: [-40, 90, 0.1],
      title: "Radar, dBZ", caption: "max", none: "no radar echoes in Colorado" },
    pressure: { name: "Pressure", fields: ["precip"], lines: "mslp", kind: "window", unit: "in", digits: 2, floor: true,
      breaks: [0.01, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2], colors: PAL.precip, lut: [0, 4, 0.001],
      title: "Precipitation in 6 hours, inches<br>Lines: pressure, mb", caption: "max" },
    ltng: { name: "Lightning", fields: ["ltng"], kind: "max6", unit: "flashes", digits: 2, floor: true,
      breaks: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2], colors: [1, 3, 4, 6, 7, 9, 10, 12].map(i => PAL.warm[i]),
      lut: [0, 60, 0.001], caption: "max", none: "no lightning in Colorado",
      title: "Lightning, flashes/km² in 5 min" },
    hail: { name: "Hail", fields: ["hail"], kind: "max6", unit: "in", digits: 2, floor: true,
      breaks: [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3], colors: [1, 3, 4, 6, 7, 9, 10, 12].map(i => PAL.cold[i]),
      lut: [0, 10, 0.005], caption: "max", none: "no hail in Colorado",
      title: "Largest hail, inches" },
    smoke: { name: "Smoke", fields: ["smoke"], kind: "now", unit: "µg/m³", digits: 0, floor: true,
      breaks: [2, 5, 9, 20, 35, 55, 125], colors: PAL.smoke, lut: [0, 3000, 0.1], caption: "max",
      title: "Smoke near the ground, µg/m³", none: "no smoke in Colorado" },
    asnow: { name: "Models' own snowfall", fields: ["asnow"], kind: "total", unit: "in", digits: 1, floor: true,
      breaks: [0.1, 1, 2, 3, 4, 6, 8, 10, 12, 18, 24, 36, 48], colors: PAL.snow, lut: [0, 200, 0.01], caption: "max",
      title: "Snow, model's own ratio, inches", none: "no snow in Colorado" },
    // the GFS ensemble's chances: the share of its runs with at least this much since the run began ({runs}: how many)
    cp01: { name: "Chance of rain or snow", fields: ["cp01"], kind: "chance", unit: "%", digits: 0, floor: true,
      breaks: CHANCE_BREAKS, colors: CHANCE_IDX.map(i => PAL.precip[i]), lut: [0, 100, 0.1], caption: "max",
      title: "Chance of 0.1 in of rain or snow, %",
      none: "under a 5% chance anywhere in Colorado" },
    cs1: { name: "Chance of 1 inch of snow", fields: ["cs1"], kind: "chance", unit: "%", digits: 0, floor: true,
      breaks: CHANCE_BREAKS, colors: CHANCE_IDX.map(i => PAL.snow[i]), lut: [0, 100, 0.1], caption: "max",
      title: "Chance of 1 inch of snow, %",
      none: "under a 5% chance anywhere in Colorado" },
    cs6: { name: "Chance of 6 inches of snow", fields: ["cs6"], kind: "chance", unit: "%", digits: 0, floor: true,
      breaks: CHANCE_BREAKS, colors: CHANCE_IDX.map(i => PAL.snow[i]), lut: [0, 100, 0.1], caption: "max",
      title: "Chance of 6 inches of snow, %",
      none: "under a 5% chance anywhere in Colorado" },
    cs12: { name: "Chance of 12 inches of snow", fields: ["cs12"], kind: "chance", unit: "%", digits: 0, floor: true,
      breaks: CHANCE_BREAKS, colors: CHANCE_IDX.map(i => PAL.snow[i]), lut: [0, 100, 0.1], caption: "max",
      title: "Chance of 12 inches of snow, %",
      none: "under a 5% chance anywhere in Colorado" },
  };
  // menu entries that hold more than one map: the choice between them shows under the row of maps
  const GROUPS = {
    highlow: { items: [["tmax", "Highs"], ["tmin", "Lows"]] },
    clouds: { items: [["cloud", "All"], ["lcc", "Low"], ["mcc", "Middle"], ["hcc", "High"]] },
    chance: { items: [["cp01", "0.1 in rain or snow"], ["cs1", "1 in snow"], ["cs6", "6 in"], ["cs12", "12 in"]] },
  };
  const groupOf = product => Object.keys(GROUPS).find(g => GROUPS[g].items.some(([q]) => q === product));
  const lastInGroup = {};               // each group's map last shown, to come back to
  const unavailable = new Set();        // maps no model has this run (HRRR and RRFS out, say)
  const PTYPE_WORDS = ["none", "rain", "snow", "a mix or ice pellets", "freezing rain"];
  const PTYPE_RAMPS = [null, "rain", "snow", "ice", "ice"]; // freezing rain shares the mix color; the card names it

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  let M, GEO;                           // manifest, geography
  const GR = {}, ST = {}, KI = {};      // model -> its grid; its steps (hours); time-bar step -> its step, -1 past its end
  const DATA = {};                      // model -> field -> Int16Array [step][row][col], a pending Promise, or "failed"
  const cache = new Map();              // "model|product|step" -> Float32Array (NaN = no data) or null
  let cacheBytes = 0;
  const state = { product: "precip", models: ["ecmwf"], k: 40, line: "we", xsVar: "t" };
  let second = null;                    // the model the second map showed last, for when Compare comes back on
  const view = { cx: (HOME.west + HOME.east) / 2, cy: (HOME.south + HOME.north) / 2, k: 1, W: 0, H: 0 };
  let hover = null;                     // {lon, lat, map, x, y}
  let maps = [];
  let playing = false, timer = 0;

  // ---- numbers ---------------------------------------------------------------------------------------------

  function hexToU32(hex) {
    const n = parseInt(hex.slice(1), 16);
    return ((255 << 24) | ((n & 255) << 16) | (((n >> 8) & 255) << 8) | (n >> 16)) >>> 0; // RGBA bytes, little-endian
  }

  function binOf(p, v) { // index into p.colors, or -1 for "clear"
    let k = 0;
    while (k < p.breaks.length && v >= p.breaks[k] - 1e-9) k++;
    return p.floor ? k - 1 : k;
  }

  function buildLut(p) {
    if (p.draw === "ptype") { // one table per kind, each over the same rate bins
      p.subs = PTYPE_RAMPS.map(r => r && Object.assign({ breaks: p.breaks, floor: true, lut: p.lut, colors: PAL.ptype[r] }));
      p.subs.forEach(q => q && buildLut(q));
      p.colors = PAL.ptype.rain;
    }
    const [lo, hi, step] = p.lut, n = Math.round((hi - lo) / step) + 1, cols = p.colors.map(c => c ? hexToU32(c) : 0);
    p.lutArr = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const b = binOf(p, lo + i * step);
      p.lutArr[i] = b < 0 ? 0 : cols[b];
    }
    p.lutLo = lo; p.lutInv = 1 / step; p.lutMax = n - 1;
  }

  // ---- data: one file per model and field, fetched the first time a map needs it --------------------------------

  function load(model, field) {
    if (DATA[model][field]) return DATA[model][field];
    const want = ST[model].length * GR[model].nx * GR[model].ny;
    DATA[model][field] = fetch(`data/${M.models[model].files[field]}`)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then(b => {
        const a = new Int16Array(b);
        if (a.length !== want) throw new Error(`${a.length} values, expected ${want}`);
        DATA[model][field] = a;
      })
      .catch(err => { console.warn(`${model} ${field} didn't load:`, err.message); DATA[model][field] = "failed"; });
    return DATA[model][field];
  }

  const needs = product => [...PRODUCTS[product].fields, ...(PRODUCTS[product].lines ? [PRODUCTS[product].lines] : [])];
  const has = (model, product) => needs(product).every(f => M.models[model] && M.models[model].files[f]);

  function ensure(product) { // fetch the files a map needs (the shown models', and ECMWF's and GFS's for the card)
    const jobs = cardModels().flatMap(m => needs(product).map(f => load(m, f))).filter(x => x instanceof Promise);
    if (jobs.length) Promise.all(jobs).then(() => { if (state.product === product) redraw(true); });
  }

  function status(model, product) { // "ready", "loading" or "failed"
    const have = needs(product).map(f => DATA[model][f]);
    if (have.some(x => x === "failed")) return "failed";
    return have.every(x => x instanceof Int16Array) ? "ready" : "loading";
  }

  function frame(model, product, k) { // Float32Array of the map's values at time-bar step k (NaN = no data), null if
    const kk = KI[model][k];          // the frame has none at all, "beyond" past the model's last hour, or the status
    if (kk < 0) return "beyond";      // string while its files aren't ready
    const st = status(model, product);
    if (st !== "ready") return st;
    const key = `${model}|${product}|${kk}`;
    if (cache.has(key)) return cache.get(key);
    const p = PRODUCTS[product], n = GR[model].nx * GR[model].ny, ND = M.nodata;
    const at = (f, s) => DATA[model][f].subarray(s * n, (s + 1) * n);
    const sc = f => 1 / M.scale[f];
    let out = null;
    if (p.kind !== "window" || kk > 0) {
      out = new Float32Array(n);
      if (p.draw === "ptype") { // the rate, with each point's kind beside it (nearest point, never blended)
        const r = at("prate", kk), t = at("ptype", kk), sr = sc("prate");
        out.type = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          if (r[i] === ND || t[i] === ND) { out[i] = NaN; continue; }
          out[i] = r[i] * sr; out.type[i] = t[i];
        }
      } else if (p.derive === "feels") { // NWS wind chill (cold and windy) or heat index (hot and humid)
        const t = at("temp", kk), d = at("dewpt", kk), w = at("wind", kk), st = sc("temp"), sd = sc("dewpt"), sw = sc("wind");
        for (let i = 0; i < n; i++) {
          if (t[i] === ND || d[i] === ND || w[i] === ND) { out[i] = NaN; continue; }
          out[i] = feelsLike(t[i] * st, d[i] * sd, w[i] * sw);
        }
      } else if (p.derive === "rh") { // relative humidity over liquid water from temperature and dew point (Magnus)
        const t = at("temp", kk), d = at("dewpt", kk), st = sc("temp"), sd = sc("dewpt");
        for (let i = 0; i < n; i++) {
          if (t[i] === ND || d[i] === ND) { out[i] = NaN; continue; }
          const T = (t[i] * st - 32) * 5 / 9, D = (d[i] * sd - 32) * 5 / 9;
          out[i] = Math.min(100, 100 * Math.exp(17.625 * D / (243.04 + D) - 17.625 * T / (243.04 + T)));
        }
      } else if (p.kind === "window") {
        const f = p.fields[0], a = at(f, kk), b = at(f, kk - 1), s = sc(f);
        for (let i = 0; i < n; i++) out[i] = a[i] === ND || b[i] === ND ? NaN : Math.max(0, (a[i] - b[i]) * s);
      } else {
        const f = p.fields[0], a = at(f, kk), s = sc(f);
        for (let i = 0; i < n; i++) out[i] = a[i] === ND ? NaN : a[i] * s;
      }
      if (!out.some(v => v === v)) out = null; // nothing but no-data at this hour
    }
    if (cacheBytes > 96e6 || cache.size > 2000) { cache.clear(); cacheBytes = 0; } // ~290 frames of a 3-km model
    cache.set(key, out);
    cacheBytes += out ? out.byteLength : 0;
    return out;
  }

  function feelsLike(T, Td, V) { // °F, °F, mph -> °F. Wind chill: T <= 50 and V > 3 (NWS 2001). Heat index: when the
    if (T <= 50 && V > 3) {        // simple formula averaged with T reaches 80, Rothfusz's regression with NWS's
      const v = Math.pow(V, 0.16); // two adjustments. Otherwise the temperature.
      return Math.min(T, 35.74 + 0.6215 * T - 35.75 * v + 0.4275 * T * v);
    }
    if (T < 70) return T;
    const Tc = (T - 32) * 5 / 9, Dc = (Td - 32) * 5 / 9;
    const RH = Math.min(100, 100 * Math.exp(17.625 * Dc / (243.04 + Dc) - 17.625 * Tc / (243.04 + Tc)));
    const simple = 0.5 * (T + 61 + (T - 68) * 1.2 + RH * 0.094);
    if ((simple + T) / 2 < 80) return Math.max(T, simple);
    let hi = -42.379 + 2.04901523 * T + 10.14333127 * RH - 0.22475541 * T * RH - 0.00683783 * T * T
      - 0.05481717 * RH * RH + 0.00122874 * T * T * RH + 0.00085282 * T * RH * RH - 0.00000199 * T * T * RH * RH;
    if (RH < 13 && T >= 80 && T <= 112) hi -= (13 - RH) / 4 * Math.sqrt((17 - Math.abs(T - 95)) / 17);
    else if (RH > 85 && T >= 80 && T <= 87) hi += (RH - 85) / 10 * (87 - T) / 5;
    return hi;
  }

  function groundBlend(vals, b0, b1, i0, wx, wy) { // 0 ("at the ground") if the nearest of the four points is;
    const c = [vals[b0 + i0], vals[b0 + i0 + 1], vals[b1 + i0], vals[b1 + i0 + 1]]; // else the heights among them,
    const w = [(1 - wx) * (1 - wy), wx * (1 - wy), (1 - wx) * wy, wx * wy];      // blended
    const near = c[(wx < 0.5 ? 0 : 1) + (wy < 0.5 ? 0 : 2)];
    if (near !== near || near === 0) return near;
    let sum = 0, ws = 0;
    for (let i = 0; i < 4; i++) if (c[i] > 0) { sum += c[i] * w[i]; ws += w[i]; }
    return ws ? sum / ws : NaN;
  }

  function nearestIndex(g, lon, lat) { // the grid point nearest a place, or -1 outside the grid
    const i = Math.round((lon - g.west) / g.dlon), j = Math.round((g.north - lat) / g.dlat);
    return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : j * g.nx + i;
  }

  function sample(vals, g, lon, lat, ground) { // bilinear on grid g, as the map draws it
    const fi = (lon - g.west) / g.dlon, fj = (g.north - lat) / g.dlat;
    const i0 = Math.floor(fi), j0 = Math.floor(fj);
    if (!(vals instanceof Float32Array) || i0 < 0 || j0 < 0 || i0 >= g.nx - 1 || j0 >= g.ny - 1) return NaN;
    const wx = fi - i0, wy = fj - j0, b0 = j0 * g.nx + i0, b1 = b0 + g.nx;
    if (ground) return groundBlend(vals, j0 * g.nx, (j0 + 1) * g.nx, i0, wx, wy);
    const top = vals[b0] + (vals[b0 + 1] - vals[b0]) * wx, bot = vals[b1] + (vals[b1 + 1] - vals[b1]) * wx;
    return top + (bot - top) * wy;
  }

  function fmt(p, v) {
    if (!isFinite(v)) return "–";
    switch (p.unit) {
      case "°F": return `${Math.round(v)}°`;
      case "%": return `${Math.round(v)}%`;
      case "mph": return `${Math.round(v)} mph`;
      case "J/kg": return `${Math.round(v).toLocaleString("en-US")} J/kg`;
      case "in/hr": return `${v.toFixed(2)} in/hr`;
      case "dBZ": return v < 5 ? "none" : `${Math.round(v)} dBZ`;
      case "mb": return `${Math.round(v)} mb`;
      case "ft": return v < 1 ? "at the ground" : `${(Math.round(v / 100) * 100).toLocaleString("en-US")} ft`;
      case "mi": return v >= 10 ? "10+ mi" : `${v.toFixed(v < 1 ? 2 : 1)} mi`;
      case "µg/m³": return `${Math.round(v)} µg/m³`;
      case "flashes": return v < 0.005 ? "none" : v.toFixed(2);
      default: return `${v.toFixed(p.digits)} in`;
    }
  }

  function km(lon1, lat1, lon2, lat2) {
    const dx = (lon2 - lon1) * Math.cos((lat1 + lat2) / 2 * Math.PI / 180) * 111.32, dy = (lat2 - lat1) * 110.57;
    return Math.hypot(dx, dy);
  }

  function nearestTown(lon, lat, maxKm) {
    let best = null, bd = maxKm;
    for (const t of GEO.towns) {
      const d = km(lon, lat, t.lon, t.lat);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  const latlon = (lon, lat) => `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(2)}° ${lon < 0 ? "W" : "E"}`;

  // ---- time --------------------------------------------------------------------------------------------------

  const tFull = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", timeZoneName: "short" });
  const tRun = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
  const tRunBrief = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const runTime = () => new Date(M.run);
  const validTime = k => new Date(runTime().getTime() + M.steps[k] * 3600e3);

  const tDayLong = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
  function dayOf(k) { // the day a step's high or low is for: days run 06z to 06z (11 PM to 11 PM MST), and a step on
    const b0 = (6 - runTime().getUTCHours() + 24) % 24, s = M.steps[k]; // the boundary belongs to the day ending there
    const ds = b0 + 24 * Math.floor((s - b0 - 0.5) / 24);
    return tDayLong.format(new Date(runTime().getTime() + (ds + 12) * 3600e3));
  }

  function whenText() {
    const p = PRODUCTS[state.product], t = tFull.format(validTime(state.k)), h = M.steps[state.k];
    if (p.kind === "window" && state.k === 0) return `Hour 0 · 6-hour totals start at hour 6`;
    if (p.kind === "day") return `${p.word} on ${dayOf(state.k)} · hour ${h}`;
    const lead = p.kind === "total" ? "Through " : p.kind === "chance" ? "By " : p.kind === "window" || p.kind === "max6" ? "6 hours to " : "";
    return `${lead}${t} · hour ${h}`;
  }

  // ---- view --------------------------------------------------------------------------------------------------

  const baseScale = () => Math.min(view.W / ((HOME.east - HOME.west) * KX), view.H / (HOME.north - HOME.south));
  const S = () => view.k * baseScale();          // pixels per degree of latitude
  const X = lon => view.W / 2 + (lon - view.cx) * KX * S();
  const Y = lat => view.H / 2 - (lat - view.cy) * S();
  const LON = x => view.cx + (x - view.W / 2) / (KX * S());
  const LAT = y => view.cy - (y - view.H / 2) / S();

  function clampView() {
    view.k = Math.min(MAX_ZOOM, Math.max(1, view.k));
    const s = S(), hw = view.W / 2 / (KX * s), hh = view.H / 2 / s;
    const { west, east, south, north } = HOME;
    view.cx = east - west < 2 * hw ? (east + west) / 2 : Math.min(east - hw, Math.max(west + hw, view.cx));
    view.cy = north - south < 2 * hh ? (north + south) / 2 : Math.min(north - hh, Math.max(south + hh, view.cy));
  }

  function zoomAt(f, x, y) {
    const lon = LON(x), lat = LAT(y);
    view.k *= f;
    view.k = Math.min(MAX_ZOOM, Math.max(1, view.k));
    view.cx = lon - (x - view.W / 2) / (KX * S());
    view.cy = lat + (y - view.H / 2) / S();
    clampView();
    redraw(true);
  }

  function home() {
    view.k = 1; view.cx = (HOME.west + HOME.east) / 2; view.cy = (HOME.south + HOME.north) / 2;
    clampView(); redraw(true);
  }

  // ---- drawing -----------------------------------------------------------------------------------------------

  const visible = () => maps.filter(m => !m.el.hidden);

  function size() { // fit the page to the window; true if that changed the maps' size
    const vis = visible();
    if (!vis.length) return false;
    const box = $("#maps"), room = box.clientWidth, two = vis.length === 2, tools = $("#tools");
    const beside = two && window.matchMedia("(min-width: 761px)").matches; // two maps side by side, not stacked
    // A map is as tall as the window allows, with the title and map names above it (about 125 px) and the legend and
    // time below (about 130), and 340 px at least. The model names go on a lone map's left, and Compare and zoom on its
    // right, where that leaves the map as large as setting them above it would (about 45 px more height gone)
    const wide = (over, room) => Math.min(room, Math.max(340, window.innerHeight - over) * ASPECT, 1240);
    const above = wide(300, beside ? (room - 40) / 2 : room), flank = two ? 0 : wide(256, room - 2 * SIDE);
    const side = flank >= above * 0.98;
    const w = Math.max(200, Math.floor(side ? flank : above));
    box.classList.toggle("side", side);
    const host = side ? vis[0].el : $(".head", vis[beside ? 1 : 0].el);
    if (tools.parentElement !== host) host.append(tools);
    fitNames();
    const h = Math.round(w / ASPECT);
    const root = document.documentElement.style;
    const under = beside ? 2 * w + 40 : w;
    root.setProperty("--w", `${w}px`); root.setProperty("--under", `${under}px`);
    $(".under").classList.toggle("tight", under < 720); $(".under").classList.toggle("tiny", under < 600);
    const dpr = Math.min(window.devicePixelRatio || 1, 2), cw = Math.round(w * dpr), ch = Math.round(h * dpr);
    if (w === view.W && h === view.H && maps.every(m => m.ink.width === cw && m.ink.height === ch)) return false;
    for (const m of maps) {
      m.frame.style.height = `${h}px`;
      for (const c of [m.field, m.ink]) { c.width = cw; c.height = ch; }
    }
    view.W = w; view.H = h;
    clampView();
    return true;
  }

  // The terrain, from build_relief.py. ground.jpg is bare ground, for where there's no weather. relief.jpg is the
  // mountains' light and shadow alone, middle gray where it's flat: blended with "hard-light" it darkens and lightens the
  // colors under it by the same rule everywhere, faintly enough that each keeps its place on the legend.
  const terrain = {};                   // "ground" and "relief" once they load; until then the maps draw on flat ground
  function loadTerrain() {
    for (const name of ["ground", "relief"]) {
      const im = new Image();
      im.onload = () => { terrain[name] = im; if (maps.length) redraw(true); };
      im.onerror = () => console.warn(`${name}.jpg didn't load; the maps draw without it`);
      im.src = `${name}.jpg`;
    }
  }

  function drawField(m) { // the weather's colors, bare ground where they're clear, and the light and shadow over both
    paintField(m);
    const ctx = m.field.getContext("2d"), d = m.field.width / view.W;
    const at = [X(RELIEF.west) * d, Y(RELIEF.north) * d, RELIEF.lon * KX * S() * d, RELIEF.lat * S() * d];
    ctx.save(); ctx.imageSmoothingQuality = "high";
    if (terrain.relief) shadeOver(ctx, m.field, at);
    ctx.globalCompositeOperation = "destination-over"; ctx.fillStyle = GROUND; // under the weather, the top layer first
    const plain = alpha => { ctx.globalAlpha = alpha; ctx.fillRect(0, 0, m.field.width, m.field.height); ctx.globalAlpha = 1; };
    if (terrain.ground) { plain(0.9 * (1 - sharp())); ctx.drawImage(terrain.ground, ...at); } else plain(1);
    ctx.restore();
  }
  const sharp = () => Math.min(1, 2 / view.k); // zoomed in past 2x the terrain pictures only blur, so they fade

  const scrap = document.createElement("canvas");
  function shadeOver(ctx, field, at) { // relief.jpg over the weather only: cut to where the field has color, then blended
    if (scrap.width !== field.width || scrap.height !== field.height) { scrap.width = field.width; scrap.height = field.height; }
    const c = scrap.getContext("2d");
    c.imageSmoothingQuality = "high";
    c.globalCompositeOperation = "copy"; c.drawImage(terrain.relief, ...at);
    c.globalCompositeOperation = "destination-in"; c.drawImage(field, 0, 0);
    ctx.globalCompositeOperation = "hard-light"; ctx.globalAlpha = RELIEF.strength * sharp();
    ctx.drawImage(scrap, 0, 0); ctx.globalAlpha = 1;
  }

  function paintField(m) {
    const p = PRODUCTS[state.product], vals = frame(m.model, state.product, state.k), g = GR[m.model];
    const c = m.field, ctx = c.getContext("2d"), W = c.width, H = c.height, d = W / view.W;
    const img = ctx.createImageData(W, H), px = new Uint32Array(img.data.buffer);
    if (vals instanceof Float32Array) {
      const ci = new Int32Array(W), cw = new Float32Array(W), rj = new Int32Array(H), rw = new Float32Array(H);
      for (let x = 0; x < W; x++) {
        const fi = (LON((x + 0.5) / d) - g.west) / g.dlon, i0 = Math.floor(fi);
        ci[x] = i0 >= 0 && i0 < g.nx - 1 ? i0 : -1; cw[x] = fi - i0;
      }
      for (let y = 0; y < H; y++) {
        const fj = (g.north - LAT((y + 0.5) / d)) / g.dlat, j0 = Math.floor(fj);
        rj[y] = j0 >= 0 && j0 < g.ny - 1 ? j0 : -1; rw[y] = fj - j0;
      }
      const lut = p.lutArr, lo = p.lutLo, inv = p.lutInv, top = p.lutMax, nx = g.nx;
      if (p.ground) { // freezing level: "at the ground" (0) comes from the nearest point; heights blend only with heights
        for (let y = 0; y < H; y++) {
          const j0 = rj[y];
          if (j0 < 0) continue;
          const wy = rw[y], b0 = j0 * nx, b1 = b0 + nx, row = y * W;
          for (let x = 0; x < W; x++) {
            const i0 = ci[x];
            if (i0 < 0) continue;
            const v = groundBlend(vals, b0, b1, i0, cw[x], wy);
            if (v !== v) continue;
            let idx = ((v - lo) * inv + 0.5) | 0;
            if (idx < 0) idx = 0; else if (idx > top) idx = top;
            px[row + x] = lut[idx];
          }
        }
        ctx.putImageData(img, 0, 0);
        return;
      }
      if (p.draw === "ptype") { // the rate blended between points; the kind from the nearest point
        const type = vals.type, luts = p.subs.map(q => q && q.lutArr);
        for (let y = 0; y < H; y++) {
          const j0 = rj[y];
          if (j0 < 0) continue;
          const wy = rw[y], b0 = j0 * nx, b1 = b0 + nx, row = y * W, jn = wy < 0.5 ? b0 : b1;
          for (let x = 0; x < W; x++) {
            const i0 = ci[x];
            if (i0 < 0) continue;
            const wx = cw[x];
            const a = vals[b0 + i0], b = vals[b0 + i0 + 1], cc = vals[b1 + i0], dd = vals[b1 + i0 + 1];
            const t = a + (b - a) * wx, u = cc + (dd - cc) * wx, v = t + (u - t) * wy;
            const k = type[jn + (wx < 0.5 ? i0 : i0 + 1)];
            if (v !== v || !k) continue;
            let idx = ((v - lo) * inv + 0.5) | 0;
            if (idx < 0) idx = 0; else if (idx > top) idx = top;
            px[row + x] = luts[k][idx];
          }
        }
        ctx.putImageData(img, 0, 0);
        return;
      }
      for (let y = 0; y < H; y++) {
        const j0 = rj[y];
        if (j0 < 0) continue;
        const wy = rw[y], b0 = j0 * nx, b1 = b0 + nx, row = y * W;
        for (let x = 0; x < W; x++) {
          const i0 = ci[x];
          if (i0 < 0) continue;
          const wx = cw[x];
          const a = vals[b0 + i0], b = vals[b0 + i0 + 1], cc = vals[b1 + i0], dd = vals[b1 + i0 + 1];
          const t = a + (b - a) * wx, u = cc + (dd - cc) * wx, v = t + (u - t) * wy;
          if (v !== v) continue; // no data at a corner: leave the pixel clear (NaN | 0 would paint the first color)
          let idx = ((v - lo) * inv + 0.5) | 0;
          if (idx < 0) idx = 0; else if (idx > top) idx = top;
          px[row + x] = lut[idx];
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function trace(ctx, runs, close) {
    for (const r of runs) {
      ctx.moveTo(X(r[0][0]), Y(r[0][1]));
      for (let i = 1; i < r.length; i++) ctx.lineTo(X(r[i][0]), Y(r[i][1]));
      if (close) ctx.closePath();
    }
  }

  function stroke(ctx, runs, color, width) {
    ctx.beginPath(); trace(ctx, runs, false);
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
  }

  function colorAt(m, x, y) { // the weather's color at a point of the map, as paintField puts it; 0 where it's clear
    const p = PRODUCTS[state.product], vals = frame(m.model, state.product, state.k), g = GR[m.model];
    if (!(vals instanceof Float32Array)) return 0;
    const lon = LON(x), lat = LAT(y), v = sample(vals, g, lon, lat, p.ground);
    if (v !== v || v === null) return 0;
    let q = p;
    if (p.draw === "ptype") q = p.subs[vals.type[Math.round((g.north - lat) / g.dlat) * g.nx + Math.round((lon - g.west) / g.dlon)]];
    return q ? q.lutArr[Math.max(0, Math.min(p.lutMax, Math.round((v - p.lutLo) * p.lutInv)))] : 0;
  }
  const rgb = u => [u & 255, u >> 8 & 255, u >> 16 & 255];
  const light = u => u ? rgb(u).reduce((s, v, i) => s + [0.2126, 0.7152, 0.0722][i] * ((v / 255 + 0.055) / 1.055) ** 2.4, 0) : 0.84;
  function nameInk(m, name, x0, x1, y) { // a name's ink and the edge around it: dark on light colors, cream on dark ones
    const under = [0.04, 0.27, 0.5, 0.73, 0.96].map(f => colorAt(m, x0 + (x1 - x0) * f, y));
    const mean = under.reduce((s, u) => s + light(u), 0) / under.length;
    m.cream[name] = mean < (m.cream[name] ? 0.24 : 0.16); // at 0.2 both inks read equally well; a name keeps its ink
    if (!m.cream[name]) return [INK, "rgba(253,251,246,0.82)"];                    // near that, so it won't flicker in play
    const deep = under.reduce((a, b) => light(b) < light(a) ? b : a);
    return ["#fdfbf6", `rgba(${rgb(deep).join()},0.85)`];
  }

  function drawInk(m) {
    const c = m.ink, ctx = c.getContext("2d"), d = c.width / view.W;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, view.W, view.H);

    ctx.beginPath(); ctx.rect(0, 0, view.W, view.H); trace(ctx, GEO.state, true);
    ctx.fillStyle = PAPER; ctx.fill("evenodd");                                     // only Colorado shows
    stroke(ctx, GEO.counties, "rgba(255,253,247,0.5)", 0.75);
    stroke(ctx, GEO.state, "rgba(38,35,30,0.66)", 1.3);
    if (view.k > 1.001) { ctx.strokeStyle = "rgba(38,35,30,0.66)"; ctx.lineWidth = 1.3; ctx.strokeRect(0.65, 0.65, view.W - 1.3, view.H - 1.3); }

    if (XS_MODELS.length && (xsOpen() || drawing)) { // the cross section's line, dashed, its ends lettered: only
                                                        // while the cross section is open or being drawn
      const L = lineNow(), ends = [[L.a, "A"], [L.b, "B"]];
      if (drawing) ends.length = 0;
      if (!drawing) {
        ctx.save(); ctx.setLineDash([7, 5]);
        ctx.beginPath(); ctx.moveTo(X(L.a[0]), Y(L.a[1])); ctx.lineTo(X(L.b[0]), Y(L.b[1]));
        ctx.lineWidth = 4.2; ctx.strokeStyle = "rgba(253,251,246,0.8)"; ctx.stroke(); // so it shows on dark colors
        ctx.lineWidth = 1.8; ctx.strokeStyle = INK; ctx.stroke(); ctx.restore();
      }
      if (drawing && drawing.a) ends.push([drawing.a, "A"]);
      ctx.font = `700 10px ${FACE}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (const [[lon, lat], letter] of ends) {
        const x = X(lon), y = Y(lat);
        ctx.beginPath(); ctx.arc(x, y, 7.5, 0, 2 * Math.PI);
        ctx.fillStyle = PAPER; ctx.fill(); ctx.lineWidth = 1.6; ctx.strokeStyle = INK; ctx.stroke();
        ctx.fillStyle = INK; ctx.fillText(letter, x, y + 0.5);
      }
    }

    ctx.textBaseline = "middle";
    const s = S(), tier = s < 80 ? 0 : s < 170 ? 1 : 2;
    const shownTowns = (m.note ? [] : GEO.towns).filter(t => {
      if (tier === 0 ? !MAJOR.has(t.name) : t.tier > tier) return false;
      const x = X(t.lon), y = Y(t.lat);
      return x > 3 && x < view.W - 3 && y > 3 && y < view.H - 3; // its dot is on the map
    });
    const spots = shownTowns.map(t => { // the main towns bold; a name that would run off the map goes on the other side
      const x = X(t.lon), y = Y(t.lat), big = MAJOR.has(t.name), font = `${big ? 700 : 500} ${big ? 13.5 : 12}px ${FACE}`;
      ctx.font = font;
      const w = ctx.measureText(t.name).width;
      const side = t.side === "r" && x + 13 + w > view.W ? "l" : t.side === "l" && x - 13 - w < 0 ? "r" : t.side;
      const tx = side === "l" ? x - 7 : side === "r" ? x + 7 : Math.max(w / 2 + 3, Math.min(view.W - w / 2 - 3, x)); // over or under its dot
      const ty = y + (side === "a" ? -12 : side === "b" ? 12 : 0), x0 = side === "l" ? tx - w : side === "r" ? tx : tx - w / 2;
      return { name: t.name, tier: t.tier, x, y, big, font, tx, ty, ink: nameInk(m, t.name, x0, x0 + w, ty), align: side === "l" ? "right" : side === "r" ? "left" : "center",
        box: [Math.min(x0 - 3, x - 4), ty - 8, Math.max(x0 + w + 3, x + 4), ty + 8] }; // the isobar labels keep clear of it
    });
    const names = []; // a town whose name would run into a bigger town's (or one already placed) waits for more zoom
    const meet = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    for (const t of spots.sort((a, b) => b.big - a.big || a.tier - b.tier))
      if (t.big || names.every(n => !meet(n.box, t.box))) names.push(t);
    if (PRODUCTS[state.product].lines && !m.note) drawIsobars(ctx, m, names.map(t => t.box));
    ctx.textBaseline = "middle"; ctx.lineJoin = "round";
    for (const t of names) { // a map with a note (nothing to show) holds only the note
      const [ink, edge] = t.ink;
      ctx.beginPath(); ctx.arc(t.x, t.y, t.big ? 3 : 2.4, 0, 2 * Math.PI);
      ctx.fillStyle = ink; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = edge; ctx.stroke();
      ctx.font = t.font; ctx.textAlign = t.align;
      ctx.lineWidth = 3.4; ctx.strokeStyle = edge; ctx.strokeText(t.name, t.tx, t.ty);
      ctx.fillStyle = ink; ctx.fillText(t.name, t.tx, t.ty);
    }

    if (m.note) { // a map with nothing to show says why, in a box in its middle
      const msg = m.note;
      ctx.font = `500 13px ${FACE}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const w = Math.ceil(ctx.measureText(msg).width) + 24, x0 = Math.round(view.W / 2 - w / 2), y0 = Math.round(view.H / 2 - 16);
      ctx.fillStyle = PAPER; ctx.fillRect(x0, y0, w, 32);
      ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, 31);
      ctx.fillStyle = INK; ctx.fillText(msg, x0 + w / 2, y0 + 16.5);
    }

    if (hover) { // crosshair on every map at the hovered place
      const x = X(hover.lon), y = Y(hover.lat);
      ctx.beginPath();
      ctx.moveTo(x - 9, y); ctx.lineTo(x - 3, y); ctx.moveTo(x + 3, y); ctx.lineTo(x + 9, y);
      ctx.moveTo(x, y - 9); ctx.lineTo(x, y - 3); ctx.moveTo(x, y + 3); ctx.lineTo(x, y + 9);
      ctx.strokeStyle = PAPER; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  const isoCache = new Map();          // "model|step" -> isobar segments in lon/lat, by level
  function isobars(model, k) { // sea-level pressure every 4 mb, from the model's field, smoothed first on the 3-km grid
    const kk = KI[model][k], key = `${model}|${kk}`, F = DATA[model].mslp;
    if (kk < 0 || !(F instanceof Int16Array)) return null;
    if (isoCache.has(key)) return isoCache.get(key);
    const g = GR[model], n = g.nx * g.ny, s = 1 / M.scale.mslp, raw = F.subarray(kk * n, (kk + 1) * n);
    let a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = raw[i] === M.nodata ? NaN : raw[i] * s;
    const r = Math.max(1, Math.round(0.12 / g.dlat / 2)); // 7 points (about 0.2°) on the 3-km grid, 3 on 0.25°:
    a = boxBlur(a, g.nx, g.ny, r);                         // sea-level pressure is wiggly over the Rockies
    let lo = Infinity, hi = -Infinity;
    for (const v of a) if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const levels = [];
    for (let L = Math.ceil(lo / 4) * 4; L <= hi; L += 4) {
      const segs = contour(a, g.nx, g.ny, L).map(([p, q]) => [
        [g.west + p[0] * g.dlon, g.north - p[1] * g.dlat], [g.west + q[0] * g.dlon, g.north - q[1] * g.dlat]]);
      if (segs.length) levels.push({ L, segs });
    }
    if (isoCache.size > 200) isoCache.clear();
    isoCache.set(key, levels);
    return levels;
  }

  function boxBlur(a, nx, ny, r) { // a square mean of side 2r+1, skipping no-data, in two passes
    const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
    for (let pass = 0; pass < 2; pass++) {
      const src = pass ? tmp : a, dst = pass ? out : tmp;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          let sum = 0, c = 0;
          for (let d = -r; d <= r; d++) {
            const ii = pass ? i : i + d, jj = pass ? j + d : j;
            if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
            const v = src[jj * nx + ii];
            if (v === v) { sum += v; c++; }
          }
          dst[j * nx + i] = c ? sum / c : NaN;
        }
      }
    }
    return out;
  }

  function drawIsobars(ctx, m, avoid) {
    const levels = isobars(m.model, state.k);
    if (!levels) return;
    ctx.save();
    ctx.beginPath(); trace(ctx, GEO.state, true); ctx.clip(); // to the state line
    ctx.strokeStyle = "rgba(38,35,30,0.78)"; ctx.lineWidth = 1.15; ctx.lineCap = "round";
    ctx.beginPath();
    for (const { segs } of levels) for (const [p, q] of segs) { ctx.moveTo(X(p[0]), Y(p[1])); ctx.lineTo(X(q[0]), Y(q[1])); }
    ctx.stroke();
    // one label per line, on the segment nearest the middle of the view that is clear of town names and of the
    // labels already placed
    ctx.font = `500 10.5px ${FACE}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const cx = view.W / 2, cy = view.H / 2, placed = [...avoid];
    const clear = (x, y) => placed.every(([a, b, c, d]) => x + 17 < a || x - 17 > c || y + 7 < b || y - 7 > d);
    for (const { L, segs } of levels) {
      let best = null, bd = Infinity;
      for (const [p, q] of segs) {
        const x = (X(p[0]) + X(q[0])) / 2, y = (Y(p[1]) + Y(q[1])) / 2;
        if (x < 18 || y < 10 || x > view.W - 18 || y > view.H - 10 || !clear(x, y)) continue;
        const d = Math.abs(x - cx) + Math.abs(y - cy) * 1.4;
        if (d < bd) { bd = d; best = [x, y]; }
      }
      if (!best) continue;
      placed.push([best[0] - 17, best[1] - 7, best[0] + 17, best[1] + 7]);
      const label = String(L);
      ctx.lineWidth = 3.4; ctx.strokeStyle = "rgba(253,251,246,0.95)"; ctx.strokeText(label, best[0], best[1]);
      ctx.fillStyle = INK; ctx.fillText(label, best[0], best[1]);
    }
    ctx.restore();
  }

  function extremes(vals, g) { // highest, lowest and average grid points inside Colorado; null if none has data
    let hi = -Infinity, lo = Infinity, hiAt = null, loAt = null, sum = 0, n = 0;
    for (let j = 0; j < g.ny; j++) {
      const lat = g.north - j * g.dlat;
      if (lat < CO.south || lat > CO.north) continue;
      for (let i = 0; i < g.nx; i++) {
        const lon = g.west + i * g.dlon;
        if (lon < CO.west || lon > CO.east) continue;
        const v = vals[j * g.nx + i];
        if (v !== v) continue;
        if (v > hi) { hi = v; hiAt = [lon, lat]; }
        if (v < lo) { lo = v; loAt = [lon, lat]; }
        sum += v; n++;
      }
    }
    return n ? { hi, lo, hiAt, loAt, mean: sum / n } : null;
  }

  function inRings(rings, lon, lat) { // even-odd rule over every ring (outer edges and holes)
    let c = false;
    for (const r of rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) c = !c;
      }
    }
    return c;
  }

  function countyAt(lon, lat) { // the county a place is in; just outside the state line, one within about 5 km
    if (!GEO.countyShapes) return null;
    for (const r of [0, 0.015, 0.03, 0.045]) { // degrees of latitude: 0, 1.7, 3.3 and 5 km
      for (let a = 0; a < (r ? 8 : 1); a++) {
        const x = lon + r * Math.cos(a * Math.PI / 4) / KX, y = lat + r * Math.sin(a * Math.PI / 4);
        const hit = GEO.countyShapes.find(s => inRings(s.rings, x, y));
        if (hit) return hit.name;
      }
    }
    return null;
  }

  function near(at) { // a grid point in words: a town within 30 km, else its county
    const t = nearestTown(at[0], at[1], 30);
    if (t) return `near ${t.name}`;
    const county = countyAt(at[0], at[1]);
    return county ? `${county} County` : latlon(at[0], at[1]);
  }

  function mapNote(m) { // what a map with nothing to show says instead ("" when it has something)
    const p = PRODUCTS[state.product], vals = frame(m.model, state.product, state.k);
    if (p.kind === "day" && vals !== "beyond" && !dayOK(m.model, state.k)) return `${M.models[m.model].name}'s run doesn't cover all of this day`;
    if (vals === "beyond") return `${M.models[m.model].name} runs to hour ${lastHour(m.model)}`;
    if (vals === "loading") return "Loading…";
    if (vals === "failed") return "This map didn't load";
    if (vals === null) return p.kind === "window" && state.k === 0 ? "6-hour totals start at hour 6" : "No data at this hour";
    const e = extremes(vals, GR[m.model]);
    if (!e) return "No data in Colorado";
    const nothing = p.caption === "min" ? e.lo >= p.breaks[p.breaks.length - 1] : e.hi < p.breaks[0];
    if (p.none && nothing) return p.none[0].toUpperCase() + p.none.slice(1); // "No snow in Colorado"
    return "";
  }

  function caption(m) {
    const p = PRODUCTS[state.product], vals = frame(m.model, state.product, state.k);
    if (vals === "beyond") return `runs to hour ${lastHour(m.model)}`;
    if (vals === "loading") return "loading…";
    if (vals === "failed") return "this map didn't load";
    if (vals === null) return p.kind === "window" && state.k === 0 ? "6-hour totals start at hour 6" : "no data at this hour";
    const e = extremes(vals, GR[m.model]);
    if (!e) return "no data in Colorado";
    if (p.caption === "range") return `${fmt(p, e.lo)} (${near(e.loAt)}) to ${fmt(p, e.hi)} (${near(e.hiAt)})`;
    if (p.caption === "mean") return `Colorado average ${fmt(p, e.mean)}`;
    if (p.caption === "min") return e.lo >= p.breaks[p.breaks.length - 1] ? p.none : `lowest in Colorado ${fmt(p, e.lo)} · ${near(e.loAt)}`;
    if (p.none && e.hi < p.breaks[0]) return p.none;
    return `most in Colorado ${fmt(p, e.hi)} · ${near(e.hiAt)}`;
  }

  function tag(m) { // the small gold label beside a map's name
    if (state.product === "snow" && m.model === "gfs") return "estimate";
    if (m.model === ENS && state.product !== "cp01") return "estimate"; // its snow, figured as GFS's is
    const kk = KI[m.model][state.k];
    if (state.product !== "gust" || kk < 0) return "";
    const w = (M.gustWindow && M.gustWindow[m.model] || [])[kk] || 0;
    if (w) return `strongest in the ${w === 1 ? "hour" : `${w} hours`} before`;
    return m.model === "ecmwf" ? "" : "at that hour";
  }

  let pending = 0, wantField = false;
  function redraw(field) { // soon, so several changes at once draw once
    wantField = wantField || field;
    if (!pending) pending = setTimeout(draw, 0);
  }
  function draw() { // now: a new size empties the canvases, and waiting would show a blank map for a moment
    clearTimeout(pending); pending = 0;
    const f = wantField; wantField = false;
    if (f) for (const m of visible()) m.note = mapNote(m); // before drawing: the ink draws the note
    for (const m of visible()) { if (f) drawField(m); drawInk(m); }
    if (f) { text(); drawXS(); drawUA(); }
  }

  // ---- words around the maps -------------------------------------------------------------------------------

  function text() {
    const p = PRODUCTS[state.product];
    const [when, hr] = whenText().split(" · "); // "hour 240" wraps as one piece on a phone
    $("#when").innerHTML = `<span>${when.replace(/\s(?=(AM|PM|M[SD]T)\b)/g, "\u00a0")}</span>${hr ? `<span class="hr">${hr}</span>` : ""}`;
    for (const m of maps) {
      if (!m.model) continue;
      const ens = m.model === ENS, lab = $(".ens", m.el); // the ensemble: its name in place of the model names
      $(".tabs", m.el).hidden = ens;
      lab.hidden = !ens;
      if (ens) lab.innerHTML = `<span>${M.models[ENS].name}</span> <span class="n">${runs()} runs</span>`;
      for (const b of $$(".tabs button", m.el)) {
        const mm = b.dataset.v, ok = MODELS.includes(mm) && has(mm, state.product);
        b.setAttribute("aria-pressed", String(mm === m.model));
        b.disabled = !ok;
        b.title = !MODELS.includes(mm) ? b.title : ok ? M.models[mm].about : `No ${p.name.toLowerCase()} map from ${mm.toUpperCase()}`;
      }
      const label = tag(m);
      $(".tag", m.el).textContent = label;
      $(".tag", m.el).hidden = !label;
      m.ink.setAttribute("aria-label", `${M.models[m.model].name} ${p.name.toLowerCase()}, ${whenText()}: ${caption(m)}`);
    }
    const grp = groupOf(state.product), entry = grp || state.product;
    for (const b of $$("#product button")) b.setAttribute("aria-pressed", String(b.dataset.v === entry));
    const more = $("#more"), inMore = [...more.options].some(o => o.value && o.value === entry);
    more.value = inMore ? entry : "";
    const vr = $("#variants");
    vr.hidden = !grp;
    if (grp) {
      vr.innerHTML = GROUPS[grp].items.map(([q, word]) => `<button type="button" data-v="${q}" data-label="${word}" `
        + `aria-pressed="${q === state.product}"${unavailable.has(q) ? " disabled" : ""}>${word}</button>`).join("");
    }
    more.classList.toggle("on", inMore);
    fitMore();
    $("#compare").setAttribute("aria-pressed", String(SHOWN.length === 2));
    $("#compare").style.visibility = SHOWN.includes(ENS) ? "hidden" : ""; // nothing to compare the chances with
    $(".zoom .home").hidden = view.k <= 1.001;
    if (hover) card();
    towns();
    const xs = XS_MODELS.length && xsOpen() ? `/${lineHash()}/${state.xsVar}/open` : ""; // only while it's open
    const ua = uaModels().length && uaOpen() ? "/upper" : "";                                // the same
    const hash = `#${state.product}/${modelsToken()}/${M.steps[state.k]}${xs}${ua}`;
    if (location.hash !== hash) history.replaceState(null, "", hash); // not on every pan or zoom redraw
  }

  function legendHTML(p, words, width) { // stepped boxes, with as many of their lower edges numbered as fit in the width
    if (p.draw === "ptype") return ptypeLegend(p);
    const n = p.colors.length, dense = n > 16, grow = p.firstLabel ? 2.4 : 1, box = width / (n - 1 + grow); // (see .first)
    const edges = p.colors.map((c, i) => i === 0 && p.firstLabel ? p.firstLabel : p.floor ? p.breaks[i] : i === 0 ? null : p.breaks[i - 1]);
    const text = edges.map(e => e === null ? "" : e.toLocaleString("en-US").replace("-", "−"));
    pen.font = `400 12.5px ${FACE}`;
    const wide = text.map(t => pen.measureText(t).width), left = i => i === 0 ? 0 : (grow + i - 1) * box - wide[i] / 2;
    const apart = show => { // whether the numbers shown keep clear of each other
      let end = -Infinity;
      return show.every((s, i) => { if (!s) return true; const ok = left(i) >= end + 7; end = left(i) + wide[i]; return ok; });
    };
    let show; // every one, every second one, ... counting back from the last; the temperature scales' multiples of 10, 20
    for (let every = 1; every <= 8; every++) {
      show = edges.map((e, i) => e !== null && (dense ? e % (10 * every) === 0 : i % every === (n - 1) % every));
      if (apart(show)) break;
    }
    if (!dense && edges[0] !== null && !show[0] && apart(show.map((s, i) => s || i === 0))) show[0] = true;
    const bins = p.colors.map((c, i) => `<div class="lg-bin${i === 0 && p.firstLabel ? " first" : ""}">`
      + `${c ? `<i style="background:${c}"></i>` : `<i class="clear"></i>`}<span>${show[i] ? text[i] : "&nbsp;"}</span></div>`);
    const note = words ? `<div class="lg-note">${words}</div>` : "";
    return `<div class="lg-title">${p.title}</div><div class="lg-row">${bins.join("")}</div>${note}`;
  }

  const pen = document.createElement("canvas").getContext("2d");
  function moreWidth(text, weight) { // what "More" needs to show these words, its arrow included
    const cs = getComputedStyle($("#more"));
    pen.font = `${weight || cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return Math.ceil(pen.measureText(text).width) + 18;
  }

  let moreMax = Infinity;               // the room "More" has at the end of the line of map names
  function fitMore() { // a select is as wide as its longest option; fit "More" to the words it shows
    const sel = $("#more"), opt = sel.options[sel.selectedIndex];
    sel.style.width = `${Math.min(moreMax, moreWidth(opt ? opt.text : "More"))}px`;
  }

  function fitNames() { // the map names on one line, centered as if "More" always read "More": a longer name there runs on
    const pick = $("#product"), names = $$("#product > button"), n = names.length, room = $(".bar").clientWidth; // to the
    pick.classList.remove("one", "small"); pick.style.columnGap = pick.style.marginLeft = ""; moreMax = Infinity; // right,
    if (window.matchMedia("(min-width: 601px)").matches) {                 // so the others stay put. On a phone they wrap
      const free = () => room - names.reduce((s, b) => s + b.getBoundingClientRect().width, 0);
      const long = () => Math.max(...[...$("#more").options].map(o => moreWidth(o.text, 700)));
      if (free() - long() < 12 * n) pick.classList.add("small");
      const longest = long(), gap = Math.max(12, Math.min(22, Math.floor((free() - longest) / n))), left = free() - gap * n;
      if (left < 100) pick.classList.remove("small"); // no room for a line: they wrap here too
      else {
        const start = Math.max(0, Math.floor(Math.min((left - moreWidth("More", 500)) / 2, left - longest)));
        pick.classList.add("one"); pick.style.columnGap = `${gap}px`; pick.style.marginLeft = `${start}px`;
        moreMax = Math.floor(left - start);
      }
    }
    fitMore();
  }

  function ptypeLegend(p) { // three rows (rain, snow, a mix or ice) of four rate steps, the rates under the last
    const rows = [["Rain", "rain"], ["Snow", "snow"], ["Mix or ice", "ice"]].map(([word, r]) =>
      `<span class="lg-kind">${word}</span>${PAL.ptype[r].map(c => `<i style="background:${c}"></i>`).join("")}`).join("");
    const ticks = `<span></span>${p.breaks.map(b => `<span>${b}</span>`).join("")}`;
    return `<div class="lg-title">${p.title}</div><div class="lg-grid">${rows}${ticks}</div>`;
  }

  const wideLegend = () => Math.min(640, $(".rows").clientWidth); // the folded sections' (see #ua-legend in style.css)
  function legend() {
    const el = $("#legend");
    el.innerHTML = legendHTML(PRODUCTS[state.product], "", el.clientWidth || 250);
  }

  function valueAt(p, model, lon, lat) { // a model's value at a place, in words, as the card and the table give it
    const vals = frame(model, state.product, state.k);
    if (vals === "beyond") return `ends hour ${lastHour(model)}`;
    const v = sample(vals, GR[model], lon, lat, p.ground);
    if (p.draw === "ptype" && vals instanceof Float32Array) { // the kind at the nearest point, as the map colors it
      const i = nearestIndex(GR[model], lon, lat), k = i < 0 ? 0 : vals.type[i];
      return !(v >= p.breaks[0]) || !k ? "none" : `${PTYPE_WORDS[k]} ${fmt(p, v)}`;
    }
    if (p.lines && vals instanceof Float32Array) { // the shading and the pressure
      const F = DATA[model][p.lines], kk = KI[model][state.k], g = GR[model], n = g.nx * g.ny;
      const i = nearestIndex(g, lon, lat), raw = i < 0 ? M.nodata : F[kk * n + i];
      return `${fmt(p, v)} · ${raw === M.nodata ? "–" : `${Math.round(raw / M.scale.mslp)} mb`}`;
    }
    return fmt(p, v);
  }

  function card() {
    const el = $("#card");
    if (!hover || hover.x == null) { el.hidden = true; return; } // x == null: a place hovered in the cross section
    const p = PRODUCTS[state.product], t = nearestTown(hover.lon, hover.lat, 25);
    const rows = cardModels().map(model => {
      const on = SHOWN.includes(model);
      return `<div class="row${on ? " on" : ""}"><span>${M.models[model].name}</span><b>${valueAt(p, model, hover.lon, hover.lat)}</b></div>`;
    }).join("");
    el.innerHTML = `${t ? `<div class="place">near ${t.name}</div>` : ""}<div class="where">${latlon(hover.lon, hover.lat)}</div>${rows}`;
    el.hidden = false;
    const box = $("#maps").getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    let x = hover.x - box.left + 16, y = hover.y - box.top + 16;
    if (x + w > box.width) x = hover.x - box.left - w - 16;
    if (y + h > box.height) y = hover.y - box.top - h - 16;
    el.style.left = `${Math.max(0, x)}px`; el.style.top = `${Math.max(0, y)}px`;
  }

  function towns() {
    const det = $("#towns");
    if (!det.open) return;
    const p = PRODUCTS[state.product], cols = cardModels();
    $("thead", det).innerHTML = `<tr><th>Town</th>${cols.map(m => `<th>${M.models[m].name}</th>`).join("")}</tr>`;
    const rows = [...GEO.towns].sort((a, b) => a.name.localeCompare(b.name)).map(t =>
      `<tr><td>${t.name}</td>${cols.map(m => `<td>${valueAt(p, m, t.lon, t.lat)}</td>`).join("")}</tr>`);
    $("tbody", det).innerHTML = rows.join("");
  }

  // ---- controls ----------------------------------------------------------------------------------------------

  function setK(k) { // within the steps this map has (kRange)
    const [lo, hi] = kRange();
    state.k = Math.max(lo, Math.min(hi, k));
    $("#hour").value = state.k;
    redraw(true);
  }

  function setProduct(v) { // a map, or a menu entry holding several (the one shown there last)
    if (GROUPS[v]) v = [lastInGroup[v], ...GROUPS[v].items.map(i => i[0])].find(q => q && !unavailable.has(q));
    if (!PRODUCTS[v] || unavailable.has(v)) return;
    state.product = v;
    const grp = groupOf(v);
    if (grp) lastInGroup[grp] = v;
    apply();
  }

  // models: one map, or two with Compare; the names above a map choose its model
  const lastHour = model => ST[model][ST[model].length - 1];
  const runs = () => (M.models[ENS] && M.models[ENS].members) || 31; // the ensemble runs the chances count
  const lastK = model => M.steps.indexOf(lastHour(model));
  let SHOWN = ["ecmwf"];               // the models the maps show: each map's pick if it has this map, else one that does
  const maxK = () => Math.max(...SHOWN.map(lastK));
  const cardModels = () => ORDER.filter(m => MODELS.includes(m) && has(m, state.product)
    && (SHOWN.includes(m) || GLOBAL.includes(m)));
  const modelsToken = () => SHOWN.join("+") === "ecmwf+gfs" ? "both" : SHOWN.join("+");

  function resolve() { // each map's pick where it has this map; the others take models that have it, in ORDER
    const avail = MODELS.filter(m => has(m, state.product));
    const out = state.models.map(m => avail.includes(m) ? m : null);
    out.forEach((m, i) => { if (m && out.indexOf(m) !== i) out[i] = null; });
    for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = avail.find(m => !out.includes(m)) || null;
    return out.filter(Boolean);
  }

  function setModels(list, picked) { // show these models, map by map (one or two); a model just picked whose run
    const seen = new Set();          // ends before the hour shown moves the time to its last hour
    state.models = list.filter(m => MODELS.includes(m) && !seen.has(m) && seen.add(m)).slice(0, 2);
    if (!state.models.length) state.models = [MODELS[0]];
    if (state.models.length === 2) second = state.models[1];
    apply(picked);
  }

  function dayOK(model, k) { // whether the model's run covers the whole day a step's high or low is for
    if (KI[model][k] < 0) return false;
    const b0 = (6 - runTime().getUTCHours() + 24) % 24, s = M.steps[k];
    const ds = b0 + 24 * Math.floor((s - b0 - 0.5) / 24);
    return ds >= 0 && ds + 24 <= lastHour(model);
  }

  function kRange() { // the time bar's steps for this map: 6-hour maps start at hour 6; highs and lows run over the
    const p = PRODUCTS[state.product];    // steps of whole days some shown model's run covers
    let lo = p.kind === "window" || p.kind === "max6" || p.kind === "chance" ? 1 : 0, hi = maxK();
    if (p.kind === "day") {
      const ok = [];
      for (let k = 0; k <= hi; k++) if (SHOWN.some(m => dayOK(m, k))) ok.push(k);
      if (ok.length) { lo = ok[0]; hi = ok[ok.length - 1]; }
    }
    return [lo, Math.max(lo, hi)];
  }

  function apply(picked) { // show the picks for the map chosen: the models, the time bar's range, the files
    SHOWN = resolve();
    if (!SHOWN.length) { state.product = "precip"; SHOWN = resolve(); } // no model has that map this run
    if (picked && SHOWN.includes(picked) && KI[picked][state.k] < 0) state.k = lastK(picked);
    const [lo, hi] = kRange();
    state.k = Math.max(lo, Math.min(hi, state.k));
    $("#hour").max = hi; $("#hour").value = state.k;
    maps.forEach((m, i) => { m.model = SHOWN[i] || null; m.el.hidden = !m.model; });
    $("#maps").classList.toggle("two", SHOWN.length === 2);
    ensure(state.product);
    const resized = size();
    legend(); ticks(); redraw(true);
    if (resized) draw();
  }

  const PARTNER = { ecmwf: "gfs", gfs: "ecmwf", hrrr: "rrfs", rrfs: "hrrr" };

  function setCompare(on) { // a second map beside the first: the model it showed last time, else the first's partner
    const first = SHOWN[0];
    if (!on) { setModels([first]); return; }
    const other = [second, PARTNER[first], ...ORDER].find(m => m && m !== first && MODELS.includes(m) && has(m, state.product));
    if (other) setModels([first, other], other);
  }

  function setMapModel(i, v) { // a model's name above map i; if the other map shows that model, the two swap
    if (!MODELS.includes(v) || !has(v, state.product) || SHOWN[i] === v) return;
    const list = [...SHOWN], j = list.indexOf(v);
    if (j >= 0) list[j] = list[i];
    list[i] = v;
    setModels(list, v);
  }

  // the time bar's marks: a short tick every 6 hours, a tall one at each midnight, each day's name centered in it
  const tDayMark = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", day: "numeric" });
  const dayMark = d => { const p = Object.fromEntries(tDayMark.formatToParts(d).map(x => [x.type, x.value])); return `${p.weekday} ${p.day}`; };
  const tDate = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  function ticks() {
    const el = $("#ticks"), n = Number($("#hour").max), t0 = validTime(0).getTime(), t1 = validTime(n).getTime();
    if (!el || !n) { if (el) el.innerHTML = ""; return; }
    const at = t => ((t - t0) / (t1 - t0) * 100).toFixed(3), wide = el.clientWidth || 600;
    let html = "";
    for (let k = 0; k <= n; k++) html += `<i style="left:${at(validTime(k).getTime())}%"></i>`;
    const edges = [t0]; // midnights, found hour by hour (Mountain Time, daylight time included)
    for (let t = t0 + 3600e3; t <= t1; t += 3600e3) if (tDate.format(new Date(t)) !== tDate.format(new Date(t - 3600e3))) edges.push(t);
    edges.push(t1);
    for (let i = 1; i < edges.length - 1; i++) html += `<i class="day" style="left:${at(edges[i])}%"></i>`;
    const dayPx = 86400e3 / (t1 - t0) * wide, every = dayPx >= 44 ? 1 : dayPx >= 22 ? 2 : 3; // name every day,
    for (let i = 0; i + 1 < edges.length; i++) {                                                // or every 2nd or 3rd
      const a = edges[i], b = edges[i + 1];
      if ((b - a) / (t1 - t0) * wide < Math.min(44, dayPx * 0.75) || i % every) continue; // too little shown to name
      html += `<span style="left:${at((a + b) / 2)}%">${dayMark(new Date((a + b) / 2))}</span>`;
    }
    el.innerHTML = html;
  }

  function play(on) {
    playing = on;
    const b = $("#play");
    b.setAttribute("aria-pressed", String(on)); b.setAttribute("aria-label", on ? "Pause" : "Play");
    $("span", b).textContent = on ? "❚❚" : "▶";
    clearTimeout(timer);
    if (on) {
      const [lo, hi] = kRange();
      if (state.k >= hi) setK(lo);
      timer = setTimeout(tick, 500);
    }
  }

  function tick() {
    if (!playing) return;
    const [first, last] = kRange();
    if (state.k >= last) { setK(first); timer = setTimeout(tick, 500); return; }
    setK(state.k + 1);
    timer = setTimeout(tick, state.k >= last ? 1400 : 380);
  }

  let hashLine = false, hashUpper = false;
  function readHash() {
    const parts = decodeURIComponent(location.hash.slice(1)).split("/");
    hashUpper = parts.includes("upper"); // the upper-level map open: a word no older link has
    const [product, model, hour, line, xsVar, open] = parts.filter(p => p !== "upper");
    if (LINES[line]) state.line = line;
    else if (line) {
      const n = line.split(",").map(Number);
      if (n.length === 4 && n.every(Number.isFinite) && n[0] >= -111 && n[2] >= -111 && n[0] <= -100 && n[2] <= -100
        && n[1] >= 35.5 && n[3] >= 35.5 && n[1] <= 42.5 && n[3] <= 42.5) state.line = { a: [n[0], n[1]], b: [n[2], n[3]] };
    }
    if (XS_VARS[xsVar]) state.xsVar = xsVar;
    if (PRODUCTS[product] && !unavailable.has(product)) state.product = product;
    const list = (model === "both" ? GLOBAL : String(model || "").split("+")).filter(m => MODELS.includes(m));
    state.models = list.length ? [...new Set(list)].slice(0, 2) : ["ecmwf"];
    // a link opens the cross section when it says "open", or names a line or shading other than the old page's
    // default (every link the old page wrote ended in /we/t, whether the section was in view or not)
    hashLine = open === "open" || (!!line && (line !== "we" || (xsVar || "t") !== "t"));
    const k = M.steps.indexOf(Number(hour)); // apply() fits it to the models the link's map ends up showing
    state.k = hour !== undefined && k >= 0 ? k : M.steps.length - 1;
  }

  function wire() {
    for (const b of $$("#product button")) b.addEventListener("click", () => setProduct(b.dataset.v));
    $("#more").addEventListener("change", e => { if (e.target.value) setProduct(e.target.value); });
    $("#variants").addEventListener("click", e => { const b = e.target.closest("button"); if (b) setProduct(b.dataset.v); });
    maps.forEach((m, i) => { for (const b of $$(".tabs button", m.el)) b.addEventListener("click", () => setMapModel(i, b.dataset.v)); });
    $("#compare").addEventListener("click", () => setCompare(SHOWN.length < 2));
    $("#hour").addEventListener("input", e => { play(false); setK(Number(e.target.value)); });
    $("#play").addEventListener("click", () => play(!playing));
    $("#towns").addEventListener("toggle", towns);
    for (const b of $$(".down button")) b.addEventListener("click", () => {
      const d = document.getElementById(b.dataset.open);
      d.open = true;
      d.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    });
    window.addEventListener("hashchange", () => { // a link to another map on this page
      readHash(); xsGeom = null; play(false); legend(); setModels(state.models);
      if (hashLine && XS_MODELS.length) $("#xs").open = true;
      if (hashUpper && uaModels().length) $("#ua").open = true;
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && drawing) { drawing = null; xsText(); redraw(false); return; } // stop drawing a line
      const el = e.target instanceof Element ? e.target : document.body;
      if (el.closest("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight") { play(false); setK(state.k + 1); e.preventDefault(); }
      else if (e.key === "ArrowLeft") { play(false); setK(state.k - 1); e.preventDefault(); }
      else if (e.key === " " && !el.closest("button, summary")) { play(!playing); e.preventDefault(); }
    });

    for (const b of $$(".zoom button")) {
      b.addEventListener("click", () => {
        if (b.dataset.z === "home") home(); else zoomAt(b.dataset.z === "in" ? 1.6 : 1 / 1.6, view.W / 2, view.H / 2);
      });
    }
    for (const m of maps) {
      const f = m.frame, pts = new Map();
      let drag = null, pinch = null;
      const local = e => { const r = f.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      const setHover = e => {
        const [x, y] = local(e), lon = LON(x), lat = LAT(y);
        hover = inRings(GEO.state, lon, lat) ? { lon, lat, x: e.clientX, y: e.clientY } : null; // only where the map shows
        card(); redraw(false);
      };
      f.addEventListener("wheel", e => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const [x, y] = local(e);
        zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), x, y);
      }, { passive: false });
      f.addEventListener("dblclick", e => { if (e.target.closest(".zoom")) return; const [x, y] = local(e); zoomAt(2, x, y); });
      f.addEventListener("pointerdown", e => {
        if (e.target.closest(".zoom")) return;
        pts.set(e.pointerId, local(e));
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k: view.k };
          drag = null;
        } else if (e.pointerType === "mouse" ? e.button === 0 : true) {
          drag = { x: local(e)[0], y: local(e)[1], moved: false, touch: e.pointerType !== "mouse" };
        }
      });
      f.addEventListener("pointermove", e => {
        if (pts.has(e.pointerId)) pts.set(e.pointerId, local(e));
        if (pinch && pts.size === 2) {
          const [a, b] = [...pts.values()], dd = Math.hypot(a[0] - b[0], a[1] - b[1]);
          const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
          zoomAt((pinch.k * dd / pinch.d) / view.k, cx, cy);
          return;
        }
        if (drag && (e.buttons || drag.touch)) {
          const [x, y] = local(e), dx = x - drag.x, dy = y - drag.y;
          if (!drag.moved && Math.hypot(dx, dy) < 4) return;
          if (!drag.moved) { drag.moved = true; f.setPointerCapture(e.pointerId); f.classList.add("dragging"); }
          view.cx -= dx / (KX * S()); view.cy += dy / S();
          drag.x = x; drag.y = y;
          clampView(); redraw(true);
          hover = null; card();
          return;
        }
        if (e.pointerType === "mouse") setHover(e);
      });
      const end = e => {
        const wasTap = drag && !drag.moved;
        pts.delete(e.pointerId);
        if (pts.size < 2) pinch = null;
        if (wasTap && e.type === "pointerup" && drawing) { const [x, y] = local(e); pickPoint(LON(x), LAT(y)); }
        else if (wasTap && e.type === "pointerup" && e.pointerType !== "mouse") setHover(e);
        if (pts.size === 0) { drag = null; f.classList.remove("dragging"); }
      };
      f.addEventListener("pointerup", end);
      f.addEventListener("pointercancel", end);
      f.addEventListener("pointerleave", e => { if (e.pointerType === "mouse" && !drag) { hover = null; card(); redraw(false); } });
    }

    let rt = 0;
    const refit = () => { clearTimeout(rt); rt = setTimeout(() => { if (size()) { legend(); ticks(); redraw(true); draw(); } }, 60); };
    new ResizeObserver(refit).observe($("#maps"));
    let wide = window.innerWidth;
    window.addEventListener("resize", () => {
      if (window.innerWidth !== wide) { // a phone turned: an open value card would stay where it was, off the page
        wide = window.innerWidth;
        if (hover) { hover = null; card(); redraw(false); }
        if (xsHover) { xsHover = null; xsCard(); drawXSInk(); }
        if (uaHover) { uaHover = null; uaCard(); drawUAInk(); }
      }
      refit(); // the map is as tall as the window allows, which #maps alone can't tell
    });
  }

  // ---- cross sections ----------------------------------------------------------------------------------------
  // The section reads each model's cubes (temperature, humidity, u and v at eight pressure levels) and surface grids
  // along a line, starts every column at the model's surface pressure with the surface values, and blends upward in
  // log pressure through the levels that are above that model's ground. Underground levels are never used.

  const LINES = {
    we: { name: "West to east through Denver, Utah line to Kansas line", a: [-109.9, 39.74], b: [-101.2, 39.74] },
    ns: { name: "North to south along the Front Range, Wyoming to New Mexico", a: [-105.05, 41.4], b: [-104.55, 36.6] },
    sw: { name: "Southwest to northeast, Four Corners to Sterling", a: [-108.95, 37.05], b: [-102.9, 40.9] },
  };
  const XSN = 160, P_TOP = 200;                     // samples along the line; the panel's top, hPa
  let P_BOT = 900;                                   // its bottom: 900 hPa or below the deepest ground on the line
  const MI = 0.621371, KT = 1.943844, MPH = 2.236936;
  const ftAt = p => 145366.45 * (1 - Math.pow(p / 1013.25, 0.190284)); // standard-atmosphere height of a pressure
  const xsTempBreaks = [];                         // gray band -2..2 °C; cold arm in 5° bins to below -60 (jet level)
  for (let c = -60; c <= -5; c += 5) xsTempBreaks.push(c);
  xsTempBreaks.push(-2, 2);
  for (let c = 5; c <= 45; c += 5) xsTempBreaks.push(c);
  const warm10 = [0, 1, 3, 4, 5, 7, 8, 9, 11, 12].map(i => PAL.warm[i]); // the warm arm needs only ten steps
  const XS_VARS = {
    t: { name: "Temperature", unit: "°C", floor: false, breaks: xsTempBreaks,
      colors: [...PAL.cold].reverse().concat([PAL.neutral], warm10), lut: [-100, 60, 0.05],
      title: "Temperature, °C", note: "Gray is −2 to 2 °C; the bold line is 0 °C, the freezing level." },
    r: { name: "Humidity", unit: "%", floor: false, breaks: [10, 20, 30, 40, 60, 70, 80, 90],
      colors: [...PAL.dry].reverse().concat([PAL.neutral], PAL.wet), lut: [0, 100, 0.1],
      title: "Relative humidity, %", note: "Aloft this is each model's own humidity, not the surface map's formula." },
    w: { name: "Wind", unit: "mph", floor: true, breaks: [10, 20, 30, 40, 50, 60, 70, 80, 100, 120, 140, 160, 180],
      colors: PAL.wind, lut: [0, 300, 0.1], title: "Wind speed, mph" },
  };
  const XS = {};                                    // model -> field -> Int16Array or "failed"
  let XS_MODELS = [];                               // the models with cross sections: ECMWF and GFS
  const xsShown = () => { const s = SHOWN.filter(m => XS_MODELS.includes(m)); return s.length ? s : XS_MODELS; };
  let xsLoad = null, xsGeom = null, xsHover = null, drawing = null, xsPanels = [];

  const lineNow = () => typeof state.line === "string" ? { key: state.line, ...LINES[state.line] }
    : { key: "custom", name: "Your line", a: state.line.a, b: state.line.b };
  const lineHash = () => typeof state.line === "string" ? state.line
    : [...state.line.a, ...state.line.b].map(v => v.toFixed(2)).join(",");

  function geometry() { // XSN points along the line, the distance to each (km), and the towns within 20 km of it
    const L = lineNow(), pts = [], d = [0];
    for (let s = 0; s < XSN; s++) {
      const f = s / (XSN - 1);
      pts.push([L.a[0] + (L.b[0] - L.a[0]) * f, L.a[1] + (L.b[1] - L.a[1]) * f]);
    }
    for (let s = 1; s < XSN; s++) d.push(d[s - 1] + km(pts[s - 1][0], pts[s - 1][1], pts[s][0], pts[s][1]));
    const towns = [];
    for (const t of GEO.towns) {
      let best = -1, bd = 20;
      for (let s = 0; s < XSN; s++) { const dd = km(t.lon, t.lat, pts[s][0], pts[s][1]); if (dd < bd) { bd = dd; best = s; } }
      if (best >= 0) towns.push({ name: t.name, s: best, tier: t.tier });
    }
    towns.sort((p, q) => p.s - q.s);
    return { ...L, pts, d, total: d[XSN - 1], towns };
  }

  function loadXS() {
    if (xsLoad || !M.xsect) return xsLoad;
    const X = M.xsect, cube = new Set(["xt", "xr", "xu", "xv"]);
    const want = (m, f) => X.steps.length * GR[m].nx * GR[m].ny * (cube.has(f) ? X.levels.length : 1);
    xsLoad = Promise.all(XS_MODELS.flatMap(m => X.fields.map(f =>
      fetch(`data/${X.files[m][f]}`)
        .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
        .then(b => { const a = new Int16Array(b); if (a.length !== want(m, f)) throw new Error(`${a.length} values`); XS[m][f] = a; })
        .catch(err => { console.warn(`${m} cross-section ${f} didn't load:`, err.message); XS[m][f] = "failed"; }))))
      .then(() => drawXS(true));
    drawXS(true);
    return xsLoad;
  }

  function xsStatus(model) {
    const have = M.xsect ? M.xsect.fields.map(f => XS[model][f]) : [];
    if (!have.length || have.some(x => x === "failed")) return "failed";
    return have.every(x => x instanceof Int16Array) ? "ready" : "loading";
  }

  function columns(model, kx) { // per sample: level values, surface values and profiles [ln p, value], surface first
    const F = XS[model], X = M.xsect, nL = X.levels.length, g = GR[model], n2 = g.nx * g.ny, ND = M.nodata;
    const sc = f => 1 / X.scale[f];
    return xsGeom.pts.map(([lon, lat]) => {
      const fi = (lon - g.west) / g.dlon, fj = (g.north - lat) / g.dlat, i0 = Math.floor(fi), j0 = Math.floor(fj);
      if (i0 < 0 || j0 < 0 || i0 >= g.nx - 1 || j0 >= g.ny - 1) return null;
      const wx = fi - i0, wy = fj - j0, b = j0 * g.nx + i0;
      const bil = (arr, off, s) => {
        const p = arr[off + b], q = arr[off + b + 1], r = arr[off + b + g.nx], t = arr[off + b + g.nx + 1];
        if (p === ND || q === ND || r === ND || t === ND) return NaN;
        const top = p + (q - p) * wx, bot = r + (t - r) * wx;
        return (top + (bot - top) * wy) * s;
      };
      const c = { t: [], r: [], u: [], v: [] };
      for (let L = 0; L < nL; L++) {
        const off = (kx * nL + L) * n2;
        c.t.push(bil(F.xt, off, sc("xt"))); c.r.push(bil(F.xr, off, sc("xr")));
        c.u.push(bil(F.xu, off, sc("xu"))); c.v.push(bil(F.xv, off, sc("xv")));
      }
      const o = kx * n2;
      c.ps = bil(F.xsp, o, sc("xsp"));
      if (!(c.ps > 0)) return null;
      const prof = { t: [], r: [], w: [], u: [], v: [] };
      const add = (lnp, t, r, u, v) => {
        if (t === t) prof.t.push([lnp, t]);
        if (r === r) prof.r.push([lnp, r]);
        if (u === u && v === v) { prof.w.push([lnp, Math.hypot(u, v) * MPH]); prof.u.push([lnp, u]); prof.v.push([lnp, v]); }
      };
      const sfc = [bil(F.xt2, o, sc("xt2")), bil(F.xrh2, o, sc("xrh2")), bil(F.xu10, o, sc("xu10")), bil(F.xv10, o, sc("xv10"))];
      add(Math.log(c.ps), ...sfc);
      // A level just above the ground fades in over its first 30 hPa: its own value blends with the straight line
      // from the surface to the next level up, so nothing jumps where the ground crosses 850 or 700 mb.
      const FADE = 30, lnps = Math.log(c.ps);
      for (let L = 0; L < nL; L++) {
        const p = X.levels[L];
        if (p >= c.ps - 1) continue;
        const w = Math.min(1, (c.ps - p) / FADE), lnp = Math.log(p);
        const own = [c.t[L], c.r[L], c.u[L], c.v[L]];
        if (w < 1 && L + 1 < nL) {
          const lnq = Math.log(X.levels[L + 1]), f = (lnp - lnps) / (lnq - lnps);
          const up = [c.t[L + 1], c.r[L + 1], c.u[L + 1], c.v[L + 1]];
          for (let i = 0; i < 4; i++) own[i] = w * own[i] + (1 - w) * (sfc[i] + (up[i] - sfc[i]) * f);
        }
        add(lnp, ...own);
        c.t[L] = own[0]; c.r[L] = own[1]; c.u[L] = own[2]; c.v[L] = own[3];
      }
      c.prof = prof;
      return c;
    });
  }

  function at(prof, lnp) { // a profile's value at ln p, linear in ln p; the surface value at or below the ground
    if (!prof || !prof.length) return NaN;
    if (lnp >= prof[0][0]) return prof[0][1];
    for (let i = 1; i < prof.length; i++) {
      if (lnp >= prof[i][0]) { const [l0, v0] = prof[i - 1], [l1, v1] = prof[i]; return v0 + (v1 - v0) * (lnp - l0) / (l1 - l0); }
    }
    return prof[prof.length - 1][1];
  }

  function box(P) { // the plot area inside a panel, CSS px
    const narrow = P.W < 560;
    return { l: narrow ? 52 : 84, r: 10, t: 20, b: 42, narrow };
  }
  const lnTop = Math.log(P_TOP);
  let lnBot = Math.log(P_BOT);

  function sizeXS(P) {
    const w = Math.max(260, Math.floor(P.frame.clientWidth)), h = Math.round(Math.min(380, Math.max(230, w * 0.34)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (P.W === w && P.H === h && P.dpr === dpr) return;
    P.W = w; P.H = h; P.dpr = dpr;
    P.frame.style.height = `${h}px`;
    for (const c of [P.base, P.ink]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  }

  function contour(grid, nx, ny, level) { // marching squares on a grid of numbers (NaN = skip) -> segments in grid units
    const segs = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = grid[j * nx + i], b = grid[j * nx + i + 1], c = grid[(j + 1) * nx + i + 1], d = grid[(j + 1) * nx + i];
        if (a !== a || b !== b || c !== c || d !== d) continue;
        const k = (a > level) | ((b > level) << 1) | ((c > level) << 2) | ((d > level) << 3);
        if (k === 0 || k === 15) continue;
        const e = [[i + (level - a) / (b - a), j], [i + 1, j + (level - b) / (c - b)],
          [i + (level - d) / (c - d), j + 1], [i, j + (level - a) / (d - a)]];
        const S = { 1: [[3, 0]], 2: [[0, 1]], 3: [[3, 1]], 4: [[1, 2]], 5: [[3, 0], [1, 2]], 6: [[0, 2]], 7: [[3, 2]],
          8: [[2, 3]], 9: [[0, 2]], 10: [[0, 1], [2, 3]], 11: [[1, 2]], 12: [[1, 3]], 13: [[0, 1]], 14: [[0, 3]] }[k];
        for (const [p, q] of S) segs.push([e[p], e[q]]);
      }
    }
    return segs;
  }

  function barb(ctx, x, y, u, v, L) { // a wind barb in knots, staff toward where the wind comes from, north up
    const kt = Math.hypot(u, v) * KT;
    ctx.beginPath();
    if (!(kt >= 2.5)) { ctx.arc(x, y, 2.6, 0, 2 * Math.PI); ctx.stroke(); return; }
    const dir = Math.atan2(-u, -v), dx = Math.sin(dir), dy = -Math.cos(dir), rx = -dy, ry = dx;
    ctx.moveTo(x, y); ctx.lineTo(x + dx * L, y + dy * L);
    let n = Math.round(kt / 5) * 5, pos = L;
    const fl = L * 0.42, gap = L * 0.17;
    ctx.stroke();
    while (n >= 50) {
      ctx.beginPath();
      ctx.moveTo(x + dx * pos, y + dy * pos);
      ctx.lineTo(x + dx * (pos - gap * 0.4) + rx * fl, y + dy * (pos - gap * 0.4) + ry * fl);
      ctx.lineTo(x + dx * (pos - gap * 1.4), y + dy * (pos - gap * 1.4));
      ctx.closePath(); ctx.fill();
      pos -= gap * 1.7; n -= 50;
    }
    ctx.beginPath();
    while (n >= 10) {
      ctx.moveTo(x + dx * pos, y + dy * pos); ctx.lineTo(x + dx * (pos + gap * 0.8) + rx * fl, y + dy * (pos + gap * 0.8) + ry * fl);
      pos -= gap; n -= 10;
    }
    if (n >= 5) {
      if (pos === L) pos -= gap;
      ctx.moveTo(x + dx * pos, y + dy * pos); ctx.lineTo(x + dx * (pos + gap * 0.4) + rx * fl * 0.5, y + dy * (pos + gap * 0.4) + ry * fl * 0.5);
    }
    ctx.stroke();
  }

  const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const fromDir = (u, v) => COMPASS[Math.round((((Math.atan2(-u, -v) * 180 / Math.PI) + 360) % 360) / 22.5) % 16];

  function place(s) { // a sample in words: a town within 30 km, else miles from A
    const [lon, lat] = xsGeom.pts[Math.round(s)];
    const t = nearestTown(lon, lat, 30);
    return t ? `near ${t.name}` : `${Math.round(xsGeom.d[Math.round(s)] * MI)} mi from A`;
  }

  function xsCaption(P, st, inRange) {
    if (st === "loading") return "loading…";
    if (st === "failed") return "this cross section didn't load";
    const cols = P.cols, v = state.xsVar, X = M.xsect;
    if (v === "t") { // the freezing level: the top of the highest above-freezing layer in each column (snow melts below it)
      let lo = Infinity, hi = -Infinity, allBelow = 0;
      for (const c of cols) {
        if (!c || !c.prof.t.length) continue;
        const pr = c.prof.t;
        let i = pr.length - 1;
        while (i >= 0 && pr[i][1] <= 0) i--;
        if (i < 0) { allBelow++; continue; }
        if (i === pr.length - 1) continue;
        const [l0, t0] = pr[i], [l1, t1] = pr[i + 1], ft = ftAt(Math.exp(l0 + (l1 - l0) * t0 / (t0 - t1)));
        lo = Math.min(lo, ft); hi = Math.max(hi, ft);
      }
      const k = x => (Math.round(x / 100) * 100).toLocaleString("en-US");
      if (hi < 0) return allBelow ? "below freezing from the ground up" : "above freezing to 200 mb";
      return (allBelow ? "below freezing top to bottom in places; " : "") + `freezing level about ${k(lo)}${hi - lo > 200 ? `–${k(hi)}` : ""} ft`;
    }
    let best = -Infinity, bs = 0, bl = 0, low = Infinity, ls = 0, ll = 0;
    cols.forEach((c, s) => {
      if (!c) return;
      X.levels.forEach((p, L) => {
        if (p >= c.ps - 1) return;
        const val = v === "w" ? Math.hypot(c.u[L], c.v[L]) * MPH : c.r[L];
        if (val > best) { best = val; bs = s; bl = p; }
        if (val < low) { low = val; ls = s; ll = p; }
      });
    });
    if (best === -Infinity) return "no data";
    return v === "w" ? `strongest ${Math.round(best)} mph at ${bl} mb · ${place(bs)}`  // humidity: the dry layer says more
      : `driest ${Math.round(low)}% at ${ll} mb · ${place(ls)}; most humid ${Math.round(best)}% at ${bl} mb`;
  }

  function paintXS(P, st, inRange) {
    const ctx = P.base.getContext("2d"), dpr = P.dpr, B = box(P), V = XS_VARS[state.xsVar];
    const pw = P.W - B.l - B.r, ph = P.H - B.t - B.b;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, P.base.width, P.base.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const yOf = p => B.t + (Math.log(p) - lnTop) / (lnBot - lnTop) * ph;
    const xOf = s => B.l + s / (XSN - 1) * pw;
    const cols = P.cols;

    if (cols) { // shading, one pixel at a time
      const W = Math.round(pw * dpr), H = Math.round(ph * dpr);
      const img = ctx.createImageData(W, H), px = new Uint32Array(img.data.buffer);
      const lut = V.lutArr, lo = V.lutLo, inv = V.lutInv, top = V.lutMax, key = state.xsVar;
      const lnRow = new Float64Array(H);
      for (let y = 0; y < H; y++) lnRow[y] = lnTop + (y + 0.5) / H * (lnBot - lnTop);
      for (let x = 0; x < W; x++) {
        const s = (x + 0.5) / W * (XSN - 1), s0 = Math.min(XSN - 2, Math.floor(s)), f = s - s0;
        const c0 = cols[s0], c1 = cols[s0 + 1];
        if (!c0 || !c1) continue;
        const lnps = Math.log(c0.ps * (1 - f) + c1.ps * f);
        for (let y = 0; y < H; y++) {
          const lnp = lnRow[y];
          if (lnp > lnps) break; // the ground: painted below
          const val = at(c0.prof[key], lnp) * (1 - f) + at(c1.prof[key], lnp) * f;
          if (val !== val) continue;
          let idx = ((val - lo) * inv + 0.5) | 0;
          if (idx < 0) idx = 0; else if (idx > top) idx = top;
          px[y * W + x] = lut[idx];
        }
      }
      ctx.putImageData(img, Math.round(B.l * dpr), Math.round(B.t * dpr));
    }

    // level lines and labels
    ctx.font = `400 ${B.narrow ? 9.5 : 10.5}px ${FACE}`; ctx.textBaseline = "middle"; ctx.textAlign = "right";
    for (const p of M.xsect.levels) {
      const y = yOf(p);
      ctx.strokeStyle = "rgba(38,35,30,0.10)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(B.l, y); ctx.lineTo(B.l + pw, y); ctx.stroke();
      ctx.fillStyle = INK; ctx.fillText(B.narrow ? `${p}` : `${p} mb`, B.l - 6, y - 5.5);
      ctx.fillStyle = "#6f6859";
      const ft = ftAt(p);
      ctx.fillText(B.narrow ? `${Math.round(ft / 1000)}k ft` : `${(Math.round(ft / 100) * 100).toLocaleString("en-US")} ft`, B.l - 6, y + 5.5);
    }

    if (cols) {
      // contours on a grid: potential temperature every 4 K (thin) and 0 °C (bold)
      const NR = 64, th = new Float32Array(XSN * NR), tc = new Float32Array(XSN * NR);
      for (let j = 0; j < NR; j++) {
        const lnp = lnTop + j / (NR - 1) * (lnBot - lnTop), p = Math.exp(lnp);
        for (let s = 0; s < XSN; s++) {
          const c = cols[s], t = c && lnp <= Math.log(c.ps) ? at(c.prof.t, lnp) : NaN;
          tc[j * XSN + s] = t;
          th[j * XSN + s] = (t + 273.15) * Math.pow(1000 / p, 0.2857);
        }
      }
      const toPx = ([gx, gy]) => [xOf(gx), B.t + gy / (NR - 1) * ph];
      const stroke = (segs, color, width) => {
        ctx.beginPath();
        for (const [a, b] of segs) { const [x0, y0] = toPx(a), [x1, y1] = toPx(b); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); }
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = "round"; ctx.stroke();
      };
      let tmin = Infinity, tmax = -Infinity;
      for (const v of th) if (v === v) { tmin = Math.min(tmin, v); tmax = Math.max(tmax, v); }
      const segs = [];
      for (let lev = Math.ceil(tmin / 4) * 4; lev <= tmax; lev += 4) segs.push(...contour(th, XSN, NR, lev));
      stroke(segs, "rgba(38,35,30,0.30)", 0.8);
      stroke(contour(tc, XSN, NR, 0), INK, 1.8);

      // the ground
      ctx.beginPath(); ctx.moveTo(B.l, B.t + ph);
      cols.forEach((c, s) => { if (c) ctx.lineTo(xOf(s), Math.min(B.t + ph, yOf(c.ps))); });
      ctx.lineTo(B.l + pw, B.t + ph); ctx.closePath();
      ctx.fillStyle = "#3d362e"; ctx.fill();

      // wind barbs: nine columns, every level above the ground
      ctx.strokeStyle = INK; ctx.fillStyle = INK; ctx.lineWidth = 1.1; ctx.lineCap = "round";
      const L = B.narrow ? 13 : 17;
      for (let i = 1; i <= 9; i++) {
        const s = Math.round(i / 10 * (XSN - 1)), c = cols[s];
        if (!c) continue;
        M.xsect.levels.forEach((p, k) => { if (p < c.ps - 15 && c.u[k] === c.u[k]) barb(ctx, xOf(s), yOf(p), c.u[k], c.v[k], L); });
      }
    } else {
      ctx.fillStyle = "#6f6859"; ctx.font = `500 13px ${FACE}`; ctx.textAlign = "center";
      ctx.fillText(xsCaption(P, st, inRange), B.l + pw / 2, B.t + ph / 2);
    }

    // frame, distance axis, towns, A and B
    ctx.strokeStyle = "rgba(38,35,30,0.55)"; ctx.lineWidth = 1; ctx.strokeRect(B.l, B.t, pw, ph);
    const miles = xsGeom.total * MI, every = miles > 400 ? 100 : miles > 160 ? 50 : 25;
    ctx.font = `400 ${B.narrow ? 9.5 : 10.5}px ${FACE}`; ctx.textBaseline = "top"; ctx.fillStyle = "#6f6859";
    for (let m = 0; m <= miles; m += every) {
      let s = 0;
      while (s < XSN - 1 && xsGeom.d[s + 1] * MI < m) s++;
      const f = s < XSN - 1 ? (m / MI - xsGeom.d[s]) / (xsGeom.d[s + 1] - xsGeom.d[s] || 1) : 0, x = xOf(s + f);
      ctx.strokeStyle = "rgba(38,35,30,0.55)"; ctx.beginPath(); ctx.moveTo(x, B.t + ph); ctx.lineTo(x, B.t + ph + 4); ctx.stroke();
      ctx.textAlign = m === 0 ? "left" : "center";
      if (m > 0 && x > B.l + pw - 24) continue;
      ctx.fillText(m === 0 ? "0 mi" : `${m}`, x, B.t + ph + 22);
    }
    ctx.font = `600 ${B.narrow ? 10.5 : 11.5}px ${FACE}`; ctx.fillStyle = INK;
    let right = -Infinity;
    for (const t of xsGeom.towns) {
      if (B.narrow && t.tier > 1) continue;
      const x = xOf(t.s), w = ctx.measureText(t.name).width;
      if (x - w / 2 < right + 8 || x - w / 2 < B.l || x + w / 2 > B.l + pw) continue;
      ctx.textAlign = "center"; ctx.fillText(t.name, x, B.t + ph + 6);
      right = x + w / 2;
    }
    ctx.font = `700 12px ${FACE}`; ctx.textBaseline = "top"; ctx.lineWidth = 3; ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(253,251,246,0.9)"; ctx.fillStyle = INK;
    for (const [letter, x, align] of [["A", B.l + 5, "left"], ["B", B.l + pw - 5, "right"]]) {
      ctx.textAlign = align; ctx.strokeText(letter, x, B.t + 4); ctx.fillText(letter, x, B.t + 4);
    }
    P.base.setAttribute("aria-label", `${M.models[P.model].name} cross section, ${V.name.toLowerCase()}, ${lineNow().name}: ${xsCaption(P, st, inRange)}`);
  }

  function drawXSInk() {
    for (const P of xsPanels) {
      if (P.el.hidden || !P.W) continue;
      const ctx = P.ink.getContext("2d"), B = box(P), pw = P.W - B.l - B.r, ph = P.H - B.t - B.b;
      ctx.setTransform(P.dpr, 0, 0, P.dpr, 0, 0);
      ctx.clearRect(0, 0, P.W, P.H);
      if (!xsHover) continue;
      const x = B.l + xsHover.s / (XSN - 1) * pw, y = B.t + (Math.log(xsHover.p) - lnTop) / (lnBot - lnTop) * ph;
      ctx.strokeStyle = PAPER; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x, B.t); ctx.lineTo(x, B.t + ph); ctx.stroke();
      ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.stroke();
      if (xsHover.panel === P) { ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 2 * Math.PI); ctx.fillStyle = INK; ctx.fill(); }
    }
  }

  function xsCard() {
    const el = $("#xs-card");
    if (!xsHover) { el.hidden = true; return; }
    const { s, p } = xsHover, s0 = Math.min(XSN - 2, Math.floor(s)), f = s - s0, lnp = Math.log(p);
    const rows = XS_MODELS.map(m => {
      const P = xsPanels.find(q => q.model === m), cols = P && P.cols;
      const c0 = cols && cols[s0], c1 = cols && cols[s0 + 1];
      const name = M.models[m].name, on = xsShown().includes(m);
      if (!c0 || !c1) return `<div class="row${on ? " on" : ""}"><span>${name}</span><b>–</b></div>`;
      const ps = c0.ps * (1 - f) + c1.ps * f;
      if (p > ps) return `<div class="row${on ? " on" : ""}"><span>${name}</span><b>under its ground</b></div>`;
      const mix = key => at(c0.prof[key], lnp) * (1 - f) + at(c1.prof[key], lnp) * f;
      const t = mix("t"), r = mix("r"), u = mix("u"), v = mix("v"), spd = Math.hypot(u, v) * MPH;
      const theta = (t + 273.15) * Math.pow(1000 / p, 0.2857);
      return `<div class="row${on ? " on" : ""}"><span>${name}</span><b>${Math.round(t)} °C (${Math.round(t * 9 / 5 + 32)}°F)</b></div>`
        + `<div class="row${on ? " on" : ""}"><span></span><b>${Math.round(r)}% · ${fromDir(u, v)} ${Math.round(spd)} mph · θ ${Math.round(theta)} K</b></div>`;
    }).join("");
    const [lon, lat] = xsGeom.pts[Math.round(s)], t = nearestTown(lon, lat, 25);
    el.innerHTML = `<div class="place">${Math.round(p)} mb · about ${(Math.round(ftAt(p) / 100) * 100).toLocaleString("en-US")} ft</div>`
      + `<div class="where">${Math.round(xsGeom.d[Math.round(s)] * MI)} mi from A${t ? ` · near ${t.name}` : ""}</div>${rows}`;
    el.hidden = false;
    const boxR = $("#xs-panels").getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    let x = xsHover.cx - boxR.left + 16, y = xsHover.cy - boxR.top + 16;
    if (x + w > boxR.width) x = xsHover.cx - boxR.left - w - 16;
    if (y + h > boxR.height) y = xsHover.cy - boxR.top - h - 16;
    el.style.left = `${Math.max(0, x)}px`; el.style.top = `${Math.max(0, y)}px`;
  }

  function xsText() {
    const L = lineNow();
    for (const b of $$("#xs-line button")) b.setAttribute("aria-pressed", String(drawing ? b.dataset.v === "draw" : b.dataset.v === L.key || (L.key === "custom" && b.dataset.v === "draw")));
    for (const b of $$("#xs-var button")) b.setAttribute("aria-pressed", String(b.dataset.v === state.xsVar));
    if (xsGeom) $("#xs-name").textContent = `${L.name} · ${Math.round(xsGeom.total * MI)} mi`;
    const hint = $("#draw-hint");
    hint.hidden = !drawing;
    if (drawing) hint.textContent = drawing.a ? "Now click where the line ends." : `Drawing a cross section: click where the line starts${visible().length === 2 ? ", on either map" : ""}.`;
    const V = XS_VARS[state.xsVar];
    $("#xs-legend").innerHTML = legendHTML(V, `${V.note ? `${V.note} ` : ""}Barbs show wind in knots (half line 5, line 10, flag 50), north up as on a map. Thin lines: potential temperature every 4 K. Dark: the model's ground.`, wideLegend());
  }

  const xsOpen = () => $("#xs").open;
  let xsSeen = false, xsDrawn = "";
  function drawXS(force) {
    if (!M.xsect || !xsPanels.length || !xsOpen()) return; // folded: nothing to draw
    xsGeom = xsGeom || geometry();
    const n = M.xsect.steps.length, kx = Math.min(state.k, n - 1), late = state.k >= n; // past hour 120: the last one
    const key = [kx, late, xsShown().join("+"), lineHash(), state.xsVar, ...XS_MODELS.map(xsStatus),
      ...xsPanels.map(P => P.frame.clientWidth)].join("|");
    xsText();
    if (!force && (!xsSeen || key === xsDrawn)) return; // off screen, or nothing it shows has changed
    xsDrawn = key;
    const t0 = performance.now();
    for (const P of xsPanels) {
      P.el.hidden = !xsShown().includes(P.model);
      const st = xsStatus(P.model);
      P.cols = st === "ready" ? columns(P.model, kx) : null; // a hidden model too: the hover card shows both
    }
    let deepest = 0;
    for (const P of xsPanels) for (const c of P.cols || []) if (c) deepest = Math.max(deepest, c.ps);
    P_BOT = Math.max(900, Math.ceil((deepest + 8) / 10) * 10); lnBot = Math.log(P_BOT);
    for (const P of xsPanels) {
      if (P.el.hidden) continue;
      const st = xsStatus(P.model);
      sizeXS(P);
      paintXS(P, st, true);
      P.cap.textContent = (late && st === "ready" ? `hour ${M.xsect.steps[n - 1]}, the last cross section · ` : "")
        + xsCaption(P, st, true);
    }
    xsMs = performance.now() - t0;
    drawXSInk();
    if (xsHover) xsCard();
  }
  let xsMs = 0;

  function setLine(v) {
    if (v === "draw") {
      drawing = { a: null };
      xsText(); redraw(false);
      setTimeout(() => $("#maps").scrollIntoView({ block: "center" }), 0); // instant: a smooth scroll got cut short
      return;
    }
    drawing = null; state.line = v; xsGeom = null;
    loadXS(); drawXS(); redraw(false); text();
  }

  function pickPoint(lon, lat) {
    if (!drawing.a) { drawing.a = [lon, lat]; xsText(); redraw(false); return; }
    const a = drawing.a;
    if (km(a[0], a[1], lon, lat) < 32) { $("#draw-hint").textContent = "Pick an end at least 20 miles from the start."; return; }
    drawing = null;
    state.line = { a: a.map(v => +v.toFixed(2)), b: [lon, lat].map(v => +v.toFixed(2)) };
    xsGeom = null;
    loadXS(); drawXS(); redraw(false); text();
    setTimeout(() => $("#xs").scrollIntoView({ block: "start" }), 0);
  }

  function wireXS() {
    xsPanels = $$(".xs-panel").map(el => ({ el, model: el.dataset.model, frame: $(".xs-frame", el), base: $(".xs-base", el),
      ink: $(".xs-ink", el), cap: $(".xs-cap", el), W: 0, H: 0 }));
    Object.values(XS_VARS).forEach(buildLut);
    for (const b of $$("#xs-line button")) b.addEventListener("click", () => setLine(b.dataset.v));
    for (const b of $$("#xs-var button")) b.addEventListener("click", () => { state.xsVar = b.dataset.v; loadXS(); drawXS(); text(); });
    for (const P of xsPanels) {
      const move = e => {
        const r = P.frame.getBoundingClientRect(), B = box(P), x = e.clientX - r.left, y = e.clientY - r.top;
        const pw = P.W - B.l - B.r, ph = P.H - B.t - B.b;
        if (x < B.l || x > B.l + pw || y < B.t || y > B.t + ph || !xsGeom) { leave(); return; }
        const s = (x - B.l) / pw * (XSN - 1), p = Math.exp(lnTop + (y - B.t) / ph * (lnBot - lnTop));
        xsHover = { s, p, cx: e.clientX, cy: e.clientY, panel: P };
        const [lon, lat] = xsGeom.pts[Math.round(s)];
        hover = { lon, lat, x: null, y: null }; // the place on the maps too
        drawXSInk(); xsCard(); redraw(false);
      };
      const leave = () => { if (!xsHover) return; xsHover = null; hover = null; drawXSInk(); xsCard(); redraw(false); };
      P.frame.addEventListener("pointermove", e => { if (e.pointerType === "mouse") move(e); });
      P.frame.addEventListener("pointerdown", e => { if (e.pointerType !== "mouse") move(e); });
      P.frame.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") leave(); });
    }
    new IntersectionObserver(es => { // redraw only while on screen
      xsSeen = es.some(e => e.isIntersecting);
      if (xsSeen && xsOpen()) { loadXS(); drawXS(); }
    }, { rootMargin: "400px" }).observe($("#xs"));
    $("#xs").addEventListener("toggle", () => { // its files load the first time it opens
      if (xsOpen()) { xsGeom = null; loadXS(); drawXS(true); }
      else { drawing = null; xsHover = null; xsText(); }
      redraw(false); text();
    });
    let rt = 0;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => drawXS(), 80); }).observe($("#xs-panels"));
  }

  // ---- start -------------------------------------------------------------------------------------------------

  // ---- the upper-level map: 500 mb over the western US --------------------------------------------------------

  // Lambert conformal conic on a sphere, standard parallels 30° and 50° N, centered on 110° W (Snyder 1987, eqs 15-1
  // to 15-5): the one pair of functions in and out of this map's units
  const LCC = (() => {
    const d = Math.PI / 180, p1 = 30 * d, p2 = 50 * d, l0 = -110 * d, q = phi => Math.tan(Math.PI / 4 + phi / 2);
    const n = Math.log(Math.cos(p1) / Math.cos(p2)) / Math.log(q(p2) / q(p1));
    const F = Math.cos(p1) * Math.pow(q(p1), n) / n, rho = phi => F / Math.pow(q(phi), n), r0 = rho(40 * d);
    return {
      fwd: (lon, lat) => { const r = rho(lat * d), t = n * (lon * d - l0); return [r * Math.sin(t), r0 - r * Math.cos(t)]; },
      inv: (x, y) => {
        const dy = r0 - y, r = Math.hypot(x, dy), t = Math.atan2(x, dy);
        return [(l0 + t / n) / d, (2 * Math.atan(Math.pow(F / r, 1 / n)) - Math.PI / 2) / d];
      },
    };
  })();
  const UV = (() => { // the view: 133 to 87° W along 40° N, 27 to 52° N along 110° W (fetch.py's UPPER_BOX covers it)
    const [x0] = LCC.fwd(-133, 40), [x1] = LCC.fwd(-87, 40), [, y0] = LCC.fwd(-110, 27), [, y1] = LCC.fwd(-110, 52);
    return { x0, x1, y0, y1, aspect: (x1 - x0) / (y1 - y0) };
  })();
  const UA_WIND = { breaks: [30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150], colors: PAL.wind, floor: true,
    lut: [0, 300, 0.1], unit: "mph", digits: 0,
    title: "Lines: the height of the 500 mb level, about 18,000 ft up, every 60 m (labeled in tens of meters) · shading: the wind there, mph" };
  const UA = {};                        // model -> field -> Int16Array [step][row][col], or "failed"
  const uaCache = new Map();            // "model|field|step" -> Float32Array (NaN = no data)
  const uaIso = new Map();              // "model|step" -> height lines every 60 m in map units, by level
  let uaLoad = null, uaGeo = null, uaModel = null, uaSeen = false, uaDrawn = "", uaHover = null;
  let uaSize = { w: 0, h: 0, dpr: 0 }, uaPix = null;
  const uaModels = () => (M.upper && M.upper.files ? ["ecmwf", "gfs"].filter(m => M.upper.files[m] && M.models[m]) : []);
  const uaOpen = () => $("#ua").open;
  const uaShown = () => uaModel || (uaModels().includes(SHOWN[0]) ? SHOWN[0] : uaModels()[0]); // the main map's, until picked
  const uaK = () => M.upper.steps.indexOf(M.steps[state.k]);

  function loadUA() { // both models' files and the lines, the first time the map opens
    if (uaLoad || !uaModels().length) return uaLoad;
    const U = M.upper, n = U.steps.length * U.grid.nx * U.grid.ny;
    const bin = (m, f) => fetch(`data/${U.files[m][f]}`)
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then(b => { const a = new Int16Array(b); if (a.length !== n) throw new Error(`${a.length} values`); UA[m][f] = a; })
      .catch(err => { console.warn(`${m} upper-level ${f} didn't load:`, err.message); UA[m][f] = "failed"; });
    for (const m of uaModels()) UA[m] = {};
    uaLoad = Promise.all([
      fetch("data/geo-west.json").then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then(g => { uaGeo = projectGeo(g); })
        .catch(err => { console.warn("the western map's lines didn't load:", err.message); uaGeo = "failed"; }),
      ...uaModels().flatMap(m => U.fields.map(f => bin(m, f))),
    ]).then(() => drawUA(true));
    drawUA(true);
    return uaLoad;
  }

  function projectGeo(g) { // every line and city in map units, once
    const runs = list => list.map(r => {
      const out = new Float32Array(r.length * 2);
      r.forEach(([lon, lat], i) => { const [x, y] = LCC.fwd(lon, lat); out[2 * i] = x; out[2 * i + 1] = y; });
      return out;
    });
    return { coast: runs(g.coast), borders: runs(g.borders), states: runs(g.states), colorado: runs(g.colorado),
      cities: g.cities.map(c => ({ ...c, xy: LCC.fwd(c.lon, c.lat) })) };
  }

  function uaStatus(model) { // "ready", "loading" or "failed"
    const have = M.upper.fields.map(f => UA[model] && UA[model][f]);
    if (uaGeo === "failed" || have.some(x => x === "failed")) return "failed";
    return uaGeo && have.every(x => x instanceof Int16Array) ? "ready" : "loading";
  }

  const uaPx = (x, y) => [(x - UV.x0) / (UV.x1 - UV.x0) * uaSize.w, (UV.y1 - y) / (UV.y1 - UV.y0) * uaSize.h];

  function sizeUA() { // fit the column; each shading pixel's place on the data grid is worked out once per size
    const f = $("#ua-frame"), w = Math.max(260, Math.floor(f.clientWidth)), h = Math.round(w / UV.aspect);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (uaSize.w === w && uaSize.dpr === dpr) return false;
    uaSize = { w, h, dpr };
    f.style.height = `${h + 2 * f.clientTop}px`; // its border too, so the canvas inside is exactly w by h
    const base = $(".ua-base", f), ink = $(".ua-ink", f);
    base.width = w; base.height = h;                  // the shading is smooth: CSS pixels, scaled up by the browser
    ink.width = Math.round(w * dpr); ink.height = Math.round(h * dpr);
    const g = M.upper.grid;
    uaPix = new Float32Array(w * h * 2);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [lon, lat] = LCC.inv(UV.x0 + (x + 0.5) / w * (UV.x1 - UV.x0), UV.y1 - (y + 0.5) / h * (UV.y1 - UV.y0));
        uaPix[2 * (y * w + x)] = (lon - g.west) / g.dlon; uaPix[2 * (y * w + x) + 1] = (g.north - lat) / g.dlat;
      }
    }
    return true;
  }

  function uaField(model, f, ku) { // one step of a field (NaN = no data)
    const key = `${model}|${f}|${ku}`;
    if (uaCache.has(key)) return uaCache.get(key);
    const g = M.upper.grid, n = g.nx * g.ny, a = UA[model][f].subarray(ku * n, (ku + 1) * n), s = 1 / M.upper.scale[f];
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = a[i] === M.nodata ? NaN : a[i] * s;
    if (uaCache.size > 120) uaCache.clear();
    uaCache.set(key, out);
    return out;
  }

  function paintUA(model, ku, st) { // the wind shading
    const c = $("#ua-frame .ua-base"), ctx = c.getContext("2d"), W = c.width, H = c.height, g = M.upper.grid;
    const img = ctx.createImageData(W, H), px = new Uint32Array(img.data.buffer);
    if (st === "ready" && ku >= 0) {
      const v = uaField(model, "w500", ku), lut = UA_WIND.lutArr, lo = UA_WIND.lutLo, inv = UA_WIND.lutInv, top = UA_WIND.lutMax;
      for (let p = 0; p < W * H; p++) {
        const fi = uaPix[2 * p], fj = uaPix[2 * p + 1], i0 = Math.floor(fi), j0 = Math.floor(fj);
        if (i0 < 0 || j0 < 0 || i0 >= g.nx - 1 || j0 >= g.ny - 1) continue;
        const wx = fi - i0, wy = fj - j0, b0 = j0 * g.nx + i0, b1 = b0 + g.nx;
        const t = v[b0] + (v[b0 + 1] - v[b0]) * wx, u = v[b1] + (v[b1 + 1] - v[b1]) * wx, val = t + (u - t) * wy;
        if (!(val >= lo)) continue;
        let idx = ((val - lo) * inv + 0.5) | 0;
        if (idx > top) idx = top;
        px[p] = lut[idx];
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function heights(model, ku) { // the 500 mb height every 60 m, as segments in map units
    const key = `${model}|${ku}`;
    if (uaIso.has(key)) return uaIso.get(key);
    const g = M.upper.grid, a = uaField(model, "z500", ku), at = (i, j) => LCC.fwd(g.west + i * g.dlon, g.north - j * g.dlat);
    let lo = Infinity, hi = -Infinity;
    for (const v of a) if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const levels = [];
    for (let L = Math.ceil(lo / 60) * 60; L <= hi; L += 60) {
      const segs = contour(a, g.nx, g.ny, L).map(([p, q]) => [at(p[0], p[1]), at(q[0], q[1])]);
      if (segs.length) levels.push({ L, segs });
    }
    if (uaIso.size > 200) uaIso.clear();
    uaIso.set(key, levels);
    return levels;
  }

  function drawUAInk() { // lines, height labels, cities, the note and the crosshair
    const c = $("#ua-frame .ua-ink"), ctx = c.getContext("2d"), { w: W, h: H, dpr } = uaSize;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const model = uaShown(), ku = uaK(), st = uaStatus(model), geo = uaGeo && uaGeo !== "failed" ? uaGeo : null;
    const note = st === "loading" ? "Loading…" : st === "failed" ? "This map didn't load" : ku < 0 ? "No data at this hour" : "";
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    if (geo) {
      const lines = (runs, color, width) => {
        ctx.beginPath();
        for (const r of runs) for (let i = 0; i < r.length; i += 2) { const [x, y] = uaPx(r[i], r[i + 1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
      };
      lines(geo.states, "rgba(38,35,30,0.24)", 0.6);
      lines(geo.borders, "rgba(38,35,30,0.5)", 0.9);
      lines(geo.coast, "rgba(38,35,30,0.6)", 0.9);
      lines(geo.colorado, INK, 1.5);
    }
    ctx.font = `600 12px ${FACE}`;
    const cities = note || !geo ? [] : geo.cities.filter(t => W >= 560 || t.tier === 0).map(t => {
      const [x, y] = uaPx(t.xy[0], t.xy[1]), w = ctx.measureText(t.name).width;
      const left = t.side === "l" ? x - 8 - w > 4 : x + 8 + w > W - 4; // its own side, if there's room
      return { ...t, x, y, left, box: left ? [x - 8 - w - 4, y - 8, x + 4, y + 8] : [x - 4, y - 8, x + 8 + w + 4, y + 8] };
    }).filter(t => t.x > 4 && t.x < W - 4 && t.y > 8 && t.y < H - 8);
    if (!note) {
      const levels = heights(model, ku);
      ctx.strokeStyle = "rgba(38,35,30,0.8)"; ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const { segs } of levels) for (const [p, q] of segs) { const a = uaPx(p[0], p[1]), b = uaPx(q[0], q[1]); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      ctx.stroke();
      // labels in tens of meters (564 is 5,640 m), on each line about a third and two thirds of the way across, clear of
      // the cities and of each other
      ctx.font = `500 10.5px ${FACE}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const placed = cities.map(t => t.box);
      const clear = (x, y) => placed.every(([a, b, cc, d]) => x + 14 < a || x - 14 > cc || y + 7 < b || y - 7 > d);
      for (const { L, segs } of levels) {
        for (const tx of [W * 0.3, W * 0.72]) {
          let best = null, bd = Infinity;
          for (const [p, q] of segs) {
            const a = uaPx(p[0], p[1]), b = uaPx(q[0], q[1]), x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
            if (x < 16 || y < 10 || x > W - 16 || y > H - 10 || Math.abs(x - tx) > W * 0.14 || !clear(x, y)) continue;
            const dd = Math.abs(x - tx) + Math.abs(y - H / 2) * 0.2;
            if (dd < bd) { bd = dd; best = [x, y]; }
          }
          if (!best) continue;
          placed.push([best[0] - 14, best[1] - 7, best[0] + 14, best[1] + 7]);
          const label = String(Math.round(L / 10));
          ctx.lineWidth = 3.4; ctx.strokeStyle = "rgba(253,251,246,0.95)"; ctx.strokeText(label, best[0], best[1]);
          ctx.fillStyle = INK; ctx.fillText(label, best[0], best[1]);
        }
      }
    }
    ctx.font = `600 12px ${FACE}`; ctx.textBaseline = "middle";
    for (const t of cities) {
      ctx.beginPath(); ctx.arc(t.x, t.y, 2.7, 0, 2 * Math.PI);
      ctx.fillStyle = INK; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = PAPER; ctx.stroke();
      const tx = t.left ? t.x - 6 : t.x + 6;
      ctx.textAlign = t.left ? "right" : "left";
      ctx.lineWidth = 3.2; ctx.strokeStyle = "rgba(253,251,246,0.9)"; ctx.strokeText(t.name, tx, t.y);
      ctx.fillStyle = INK; ctx.fillText(t.name, tx, t.y);
    }
    if (note) { // nothing to show: say why, in a box in the middle
      ctx.font = `500 13px ${FACE}`; ctx.textAlign = "center";
      const w = Math.ceil(ctx.measureText(note).width) + 24, x0 = Math.round(W / 2 - w / 2), y0 = Math.round(H / 2 - 16);
      ctx.fillStyle = PAPER; ctx.fillRect(x0, y0, w, 32);
      ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, 31);
      ctx.fillStyle = INK; ctx.fillText(note, x0 + w / 2, y0 + 16.5);
    }
    if (uaHover) {
      const { x, y } = uaHover;
      ctx.beginPath();
      ctx.moveTo(x - 9, y); ctx.lineTo(x - 3, y); ctx.moveTo(x + 3, y); ctx.lineTo(x + 9, y);
      ctx.moveTo(x, y - 9); ctx.lineTo(x, y - 3); ctx.moveTo(x, y + 3); ctx.lineTo(x, y + 9);
      ctx.strokeStyle = PAPER; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }

  function uaCard() { // both models' height and wind at the place hovered
    const el = $("#ua-card"), ku = uaK(), g = M.upper.grid;
    const ready = uaModels().filter(m => uaStatus(m) === "ready");
    if (!uaHover || ku < 0 || !ready.length) { el.hidden = true; return; }
    const { lon, lat } = uaHover, shown = uaShown();
    if (!(sample(uaField(ready[0], "z500", ku), g, lon, lat) > 0)) { el.hidden = true; return; }
    let near = null, bd = 120; // a city within 120 km
    for (const t of uaGeo.cities) { const d = km(lon, lat, t.lon, t.lat); if (d < bd) { bd = d; near = t; } }
    const rows = ready.map(m => {
      const z = sample(uaField(m, "z500", ku), g, lon, lat), w = sample(uaField(m, "w500", ku), g, lon, lat);
      return `<div class="row${m === shown ? " on" : ""}"><span>${M.models[m].name}</span><b>${Math.round(z).toLocaleString("en-US")} m · ${Math.round(w)} mph</b></div>`;
    }).join("");
    el.innerHTML = `${near ? `<div class="place">near ${near.name}</div>` : ""}<div class="where">${latlon(lon, lat)}</div>${rows}`;
    el.hidden = false;
    const w = el.offsetWidth, h = el.offsetHeight;
    let x = uaHover.x + 16, y = uaHover.y + 16;
    if (x + w > uaSize.w) x = uaHover.x - w - 16;
    if (y + h > uaSize.h) y = uaHover.y - h - 16;
    el.style.left = `${Math.max(0, x)}px`; el.style.top = `${Math.max(0, y)}px`;
  }

  function drawUA(force) { // redraws only while open and on screen, and only when what it shows has changed
    if (!uaModels().length || !uaOpen()) return;
    const model = uaShown(), ku = uaK(), st = uaStatus(model);
    for (const b of $$("#ua-model button")) {
      b.setAttribute("aria-pressed", String(b.dataset.v === model));
      b.disabled = !uaModels().includes(b.dataset.v);
    }
    $("#ua-when").textContent = `${tFull.format(validTime(state.k))} · hour ${M.steps[state.k]}`;
    const resized = sizeUA();
    if (resized) $("#ua-legend").innerHTML = legendHTML(UA_WIND, "", wideLegend()); // as many numbers as fit
    const key = [model, ku, st, uaSize.w, uaSize.dpr].join("|");
    if (!force && !resized && (!uaSeen || key === uaDrawn)) return;
    uaDrawn = key;
    paintUA(model, ku, st);
    drawUAInk();
    $("#ua-frame .ua-base").setAttribute("aria-label",
      `${M.models[model].name} 500 mb heights and winds over the western US, ${tFull.format(validTime(state.k))}, hour ${M.steps[state.k]}`);
    if (uaHover) uaCard();
  }

  function wireUA() {
    buildLut(UA_WIND);
    for (const b of $$("#ua-model button")) b.addEventListener("click", () => { uaModel = b.dataset.v; drawUA(true); });
    const f = $("#ua-frame");
    const move = e => {
      const r = f.getBoundingClientRect(), x = e.clientX - r.left - f.clientLeft, y = e.clientY - r.top - f.clientTop; // inside the border
      if (x < 0 || y < 0 || x > uaSize.w || y > uaSize.h) { leave(); return; }
      const [lon, lat] = LCC.inv(UV.x0 + x / uaSize.w * (UV.x1 - UV.x0), UV.y1 - y / uaSize.h * (UV.y1 - UV.y0));
      uaHover = { x, y, lon, lat };
      drawUAInk(); uaCard();
    };
    const leave = () => { if (!uaHover) return; uaHover = null; drawUAInk(); uaCard(); };
    f.addEventListener("pointermove", e => { if (e.pointerType === "mouse") move(e); });
    f.addEventListener("pointerdown", e => { if (e.pointerType !== "mouse") move(e); });
    f.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") leave(); });
    new IntersectionObserver(es => { // redraw only while on screen
      uaSeen = es.some(e => e.isIntersecting);
      if (uaSeen && uaOpen()) { loadUA(); drawUA(); }
    }, { rootMargin: "400px" }).observe($("#ua"));
    $("#ua").addEventListener("toggle", () => { // its files load the first time it opens
      if (uaOpen()) { loadUA(); drawUA(true); } else { uaHover = null; uaCard(); }
      text();
    });
    let rt = 0;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => drawUA(), 80); }).observe(f);
  }

  async function init() {
    try {
      M = await (await fetch("data/manifest.json", { cache: "no-cache" })).json();
      if (!M.models.ecmwf.files) throw new Error("the page and its data are from different versions; reload in a few minutes");
      GEO = await (await fetch("data/geo.json")).json();
    } catch (err) {
      $("#note").textContent = `The forecast data didn't load (${err.message}).`;
      $("#note").hidden = false;
      return;
    }
    const G = M.grid; // ECMWF's and GFS's; a manifest from before HRRR and RRFS gives only this one
    MODELS = ORDER.filter(m => M.models[m] && M.models[m].files);
    for (const m of MODELS) {
      GR[m] = M.models[m].grid || { west: G.west, north: G.north, dlon: G.res, dlat: G.res, nx: G.nx, ny: G.ny };
      ST[m] = M.models[m].steps || M.steps;
      KI[m] = M.steps.map(h => ST[m].indexOf(h));
      DATA[m] = {};
    }
    XS_MODELS = M.xsect ? ORDER.filter(m => M.xsect.files && M.xsect.files[m]) : [];
    for (const m of XS_MODELS) XS[m] = {};
    Object.values(PRODUCTS).forEach(buildLut);
    for (const [key, p] of Object.entries(PRODUCTS)) { // a map's colors must match its bins, or its legend breaks
      if (p.draw !== "ptype" && p.colors.length !== p.breaks.length + (p.floor ? 0 : 1)) {
        console.warn(`${key}: ${p.colors.length} colors for ${p.breaks.length} breaks`);
      }
    }
    for (const b of $$(".pick button, .tabs button")) b.dataset.label = b.textContent.trim(); // see style.css
    for (const key of Object.keys(PRODUCTS)) if (!MODELS.some(m => has(m, key))) unavailable.add(key);
    const allGone = v => (GROUPS[v] ? GROUPS[v].items.map(i => i[0]) : [v]).every(q => unavailable.has(q));
    for (const b of $$("#product button")) if (allGone(b.dataset.v)) { b.disabled = true; b.title = "No model has this map this run"; }
    for (const o of $("#more").options) if (o.value && allGone(o.value)) o.disabled = true;
    maps = $$(".map").map(el => ({ el, model: null, frame: $(".frame", el), field: $("canvas.field", el), ink: $("canvas.ink", el), cream: {} }));
    const absent = m => (M.absent || {})[m] && M.absent[m] !== "not out yet" ? "is left out of this run" : "isn't out for this run yet";
    for (const b of $$(".map .tabs button")) {
      const m = b.dataset.v, on = MODELS.includes(m);
      b.disabled = !on;
      b.title = on ? M.models[m].about : `${m.toUpperCase()} ${absent(m)}`;
    }
    const gone = ORDER.filter(m => m !== ENS && !MODELS.includes(m)); // a quiet line only when a model is missing
    if (gone.length) { $("#note").textContent = gone.map(m => `${m.toUpperCase()} ${absent(m)}.`).join(" "); $("#note").hidden = false; }

    const run = runTime();
    const hh = `${String(run.getUTCHours()).padStart(2, "0")}z`;
    $("#run").innerHTML = `<span class="full">${hh} run · ${tRun.format(run)}</span><span class="brief">${hh} ${tRunBrief.format(run)}</span>`;
    $("#year").textContent = run.getUTCFullYear();
    $("#updated").textContent = `Data fetched ${tFull.format(new Date(M.updated))}.`;

    readHash();
    wire();
    if (XS_MODELS.length) wireXS(); else $("#xs").hidden = true;
    if (uaModels().length) wireUA(); else $("#ua").hidden = true;
    legend();
    setModels(state.models);
    if (hashLine && XS_MODELS.length) $("#xs").open = true;
    if (hashUpper && uaModels().length) $("#ua").open = true;
    for (const b of $$(".down button")) b.hidden = document.getElementById(b.dataset.open).hidden;
    loadTerrain();
  }

  init();
})();
