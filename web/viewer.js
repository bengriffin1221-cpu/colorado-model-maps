/* Colorado forecast maps. Reads data/manifest.json and data/geo.json, then both models' files for whichever map is
   picked (each field is its own file, fetched the first time a map needs it), and draws every map in the browser:
   the model grid, blended between grid points, onto one canvas; county lines, towns and a veil over the
   neighboring states onto a second canvas above it. Both maps share one view, one time and one hover point.
   Animation runs on setTimeout, not requestAnimationFrame (some embedded browser panes throttle frames). */
(() => {
  "use strict";

  const PAL = window.PALETTE;
  const TZ = "America/Denver";
  const HOME = { west: -109.95, east: -101.15, south: 36.55, north: 41.45 }; // the whole-state view
  const KX = Math.cos(39 * Math.PI / 180);   // a degree of longitude is this much of a degree of latitude here
  const ASPECT = ((HOME.east - HOME.west) * KX) / (HOME.north - HOME.south);
  const MAX_ZOOM = 6;
  const CO = { west: -109.06, east: -102.04, south: 36.99, north: 41.01 };
  const MAJOR = new Set(["Denver", "Colorado Springs", "Fort Collins", "Pueblo", "Grand Junction", "Durango",
    "Alamosa", "Steamboat Springs", "Lamar"]);   // the towns small maps keep
  const MODELS = ["ecmwf", "gfs"];
  const PAPER = "#f2f2ee", INK = "#0f0f0e";
  const DISPLAY = '"Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const MONO = '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

  const tempBreaks = [];
  for (let t = -30; t <= 95; t += 5) tempBreaks.push(t);

  // breaks are each color's lower edge. With floor, values under the first break are left clear.
  // caption: "max" = most in Colorado, "range" = lowest to highest, "mean" = Colorado's average.
  const PRODUCTS = {
    precip: { name: "Total precipitation", fields: ["precip"], kind: "total", unit: "in", digits: 2, floor: true,
      breaks: [0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8], colors: PAL.precip, lut: [0, 12, 0.001],
      title: "Inches of precipitation", caption: "max", none: "none in Colorado" },
    precip6: { name: "6-hour precipitation", fields: ["precip"], kind: "window", unit: "in", digits: 2, floor: true,
      breaks: [0.01, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2], colors: PAL.precip, lut: [0, 4, 0.001],
      title: "Inches of precipitation in 6 hours", caption: "max", none: "none in Colorado" },
    snow: { name: "Total snowfall", fields: ["snow"], kind: "total", unit: "in", digits: 1, floor: true,
      breaks: [0.1, 1, 2, 3, 4, 6, 8, 10, 12, 18, 24, 36, 48], colors: PAL.snow, lut: [0, 80, 0.01],
      title: "Inches of snow, at 10 inches of snow per inch of water", caption: "max", none: "no snow in Colorado",
      note: "GFS snowfall is an estimate; see How this works." },
    depth: { name: "Snow depth", fields: ["depth"], kind: "now", unit: "in", digits: 1, floor: true,
      breaks: [0.5, 1, 2, 4, 6, 8, 12, 18, 24, 36, 48, 60, 72], colors: PAL.snow, lut: [0, 200, 0.05],
      title: "Inches of snow on the ground", caption: "max", none: "no snow on the ground in Colorado",
      note: "Each model starts from its own estimate of the snow on the ground now; they can differ a lot in the mountains." },
    temp: { name: "Temperature", fields: ["temp"], kind: "now", unit: "°F", digits: 0, floor: false,
      breaks: tempBreaks, colors: [...PAL.cold].reverse().concat([PAL.neutral], PAL.warm), lut: [-60, 130, 0.1],
      title: "Degrees Fahrenheit, 2 m above ground", caption: "range", note: "Gray is 30–35°F, around freezing." },
    dewpt: { name: "Dew point", fields: ["dewpt"], kind: "now", unit: "°F", digits: 0, floor: false,
      breaks: [-10, 0, 10, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65], colors: PAL.moist, lut: [-70, 100, 0.1],
      title: "Dew point, °F, 2 m above ground", caption: "range" },
    rh: { name: "Humidity", fields: ["temp", "dewpt"], derive: "rh", kind: "now", unit: "%", digits: 0, floor: false,
      breaks: [10, 20, 30, 40, 60, 70, 80, 90], colors: [...PAL.dry].reverse().concat([PAL.neutral], PAL.wet),
      lut: [0, 100, 0.1], title: "Relative humidity, %", caption: "range",
      note: "Gray is 40–60%. Figured from temperature and dew point, over liquid water." },
    wind: { name: "Wind", fields: ["wind"], kind: "now", unit: "mph", digits: 0, floor: true,
      breaks: [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80], colors: PAL.wind, lut: [0, 160, 0.1],
      title: "Wind speed 10 m (33 ft) above ground, mph", caption: "max" },
    gust: { name: "Wind gusts", fields: ["gust"], kind: "now", unit: "mph", digits: 0, floor: true,
      breaks: [10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 90, 100], colors: PAL.wind, lut: [0, 200, 0.1],
      title: "Wind gusts, mph", caption: "max" },  // its note comes from the manifest's gust windows
    cloud: { name: "Cloud cover", fields: ["cloud"], kind: "now", unit: "%", digits: 0, floor: true,
      breaks: [10, 20, 30, 40, 50, 60, 70, 80, 90], colors: PAL.cloud, lut: [0, 100, 0.1],
      title: "Cloud cover, % of the sky", caption: "mean" },
    pwat: { name: "Precipitable water", fields: ["pwat"], kind: "now", unit: "in", digits: 2, floor: false,
      breaks: [0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.25, 1.5], colors: PAL.moist, lut: [0, 4, 0.001],
      title: "Precipitable water, inches", caption: "range" },
    cape: { name: "Instability", fields: ["cape"], kind: "now", unit: "J/kg", digits: 0, floor: true,
      breaks: [100, 250, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 3500, 4000, 5000], colors: PAL.warm,
      lut: [0, 8000, 1], title: "Instability (CAPE), joules per kilogram", caption: "max",
      none: "no instability in Colorado",
      note: "Under 250 J/kg storms are unlikely to grow; over 1,000 they can turn strong." },
  };

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  let M, G, GEO;                        // manifest, grid, geography
  const DATA = { ecmwf: {}, gfs: {} };  // model -> field -> Int16Array [step][row][col], a pending Promise, or "failed"
  const cache = new Map();              // "model|product|k" -> Float32Array (NaN = no data) or null
  const state = { product: "precip", model: "both", k: 40 };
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
    const [lo, hi, step] = p.lut, n = Math.round((hi - lo) / step) + 1, cols = p.colors.map(hexToU32);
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
    const want = M.steps.length * G.nx * G.ny;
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

  function ensure(product) { // fetch both models' files for a map (the hover card shows both), then draw it
    const jobs = MODELS.flatMap(m => PRODUCTS[product].fields.map(f => load(m, f))).filter(x => x instanceof Promise);
    if (jobs.length) Promise.all(jobs).then(() => { if (state.product === product) redraw(true); });
  }

  function status(model, product) { // "ready", "loading" or "failed"
    const have = PRODUCTS[product].fields.map(f => DATA[model][f]);
    if (have.some(x => x === "failed")) return "failed";
    return have.every(x => x instanceof Int16Array) ? "ready" : "loading";
  }

  function frame(model, product, k) { // Float32Array of the map's values at frame k (NaN = no data), null if the
    const st = status(model, product);  // frame has none at all, or the status string while its files aren't ready
    if (st !== "ready") return st;
    const key = `${model}|${product}|${k}`;
    if (cache.has(key)) return cache.get(key);
    const p = PRODUCTS[product], n = G.nx * G.ny, ND = M.nodata;
    const at = (f, kk) => DATA[model][f].subarray(kk * n, (kk + 1) * n);
    const sc = f => 1 / M.scale[f];
    let out = null;
    if (p.kind !== "window" || k > 0) {
      out = new Float32Array(n);
      if (p.derive === "rh") { // relative humidity over liquid water from temperature and dew point (Magnus)
        const t = at("temp", k), d = at("dewpt", k), st = sc("temp"), sd = sc("dewpt");
        for (let i = 0; i < n; i++) {
          if (t[i] === ND || d[i] === ND) { out[i] = NaN; continue; }
          const T = (t[i] * st - 32) * 5 / 9, D = (d[i] * sd - 32) * 5 / 9;
          out[i] = Math.min(100, 100 * Math.exp(17.625 * D / (243.04 + D) - 17.625 * T / (243.04 + T)));
        }
      } else if (p.kind === "window") {
        const f = p.fields[0], a = at(f, k), b = at(f, k - 1), s = sc(f);
        for (let i = 0; i < n; i++) out[i] = a[i] === ND || b[i] === ND ? NaN : Math.max(0, (a[i] - b[i]) * s);
      } else {
        const f = p.fields[0], a = at(f, k), s = sc(f);
        for (let i = 0; i < n; i++) out[i] = a[i] === ND ? NaN : a[i] * s;
      }
      if (!out.some(v => v === v)) out = null; // nothing but no-data at this hour
    }
    if (cache.size > 400) cache.clear();
    cache.set(key, out);
    return out;
  }

  function sample(vals, lon, lat) { // bilinear, as the map draws it
    const fi = (lon - G.west) / G.res, fj = (G.north - lat) / G.res;
    const i0 = Math.floor(fi), j0 = Math.floor(fj);
    if (!(vals instanceof Float32Array) || i0 < 0 || j0 < 0 || i0 >= G.nx - 1 || j0 >= G.ny - 1) return NaN;
    const wx = fi - i0, wy = fj - j0, b0 = j0 * G.nx + i0, b1 = b0 + G.nx;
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
  const tDay = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric" });
  const tHour = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", timeZoneName: "short" });
  const runTime = () => new Date(M.run);
  const validTime = k => new Date(runTime().getTime() + M.steps[k] * 3600e3);

  function whenText() {
    const p = PRODUCTS[state.product], t = tFull.format(validTime(state.k)), h = M.steps[state.k];
    if (p.kind === "window" && state.k === 0) return `Hour 0 · 6-hour totals start at hour 6`;
    const lead = p.kind === "total" ? "Through " : p.kind === "window" ? "6 hours to " : "";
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
    const east = G.west + (G.nx - 1) * G.res, south = G.north - (G.ny - 1) * G.res;
    view.cx = east - G.west < 2 * hw ? (east + G.west) / 2 : Math.min(east - hw, Math.max(G.west + hw, view.cx));
    view.cy = G.north - south < 2 * hh ? (G.north + south) / 2 : Math.min(G.north - hh, Math.max(south + hh, view.cy));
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

  function size() {
    const vis = visible();
    if (!vis.length) return;
    const tall = Math.max(560, Math.round((window.innerHeight - 160) * ASPECT)); // one map: keep it on screen
    for (const m of maps) m.el.style.maxWidth = vis.length === 1 ? `${tall}px` : "";
    const w = Math.max(200, Math.floor(vis[0].frame.clientWidth));
    const h = Math.round(w / ASPECT);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const m of maps) {
      m.frame.style.height = `${h}px`;
      for (const c of [m.field, m.ink]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    }
    const k = view.k, cx = view.cx, cy = view.cy;
    view.W = w; view.H = h; view.k = k; view.cx = cx; view.cy = cy;
    clampView();
  }

  function drawField(m) {
    const p = PRODUCTS[state.product], vals = frame(m.model, state.product, state.k);
    const c = m.field, ctx = c.getContext("2d"), W = c.width, H = c.height, d = W / view.W;
    const img = ctx.createImageData(W, H), px = new Uint32Array(img.data.buffer);
    if (vals instanceof Float32Array) {
      const ci = new Int32Array(W), cw = new Float32Array(W), rj = new Int32Array(H), rw = new Float32Array(H);
      for (let x = 0; x < W; x++) {
        const fi = (LON((x + 0.5) / d) - G.west) / G.res, i0 = Math.floor(fi);
        ci[x] = i0 >= 0 && i0 < G.nx - 1 ? i0 : -1; cw[x] = fi - i0;
      }
      for (let y = 0; y < H; y++) {
        const fj = (G.north - LAT((y + 0.5) / d)) / G.res, j0 = Math.floor(fj);
        rj[y] = j0 >= 0 && j0 < G.ny - 1 ? j0 : -1; rw[y] = fj - j0;
      }
      const lut = p.lutArr, lo = p.lutLo, inv = p.lutInv, top = p.lutMax, nx = G.nx;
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

  function drawInk(m) {
    const c = m.ink, ctx = c.getContext("2d"), d = c.width / view.W;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, view.W, view.H);

    ctx.beginPath(); ctx.rect(0, 0, view.W, view.H); trace(ctx, GEO.state, true);   // veil outside Colorado
    ctx.fillStyle = "rgba(242,242,238,0.62)"; ctx.fill("evenodd");
    stroke(ctx, GEO.neighbors, "rgba(15,15,14,0.42)", 0.8);
    stroke(ctx, GEO.counties, "rgba(15,15,14,0.24)", 0.6);
    stroke(ctx, GEO.state, INK, 1.5);

    ctx.font = `500 10px ${MONO}`; ctx.fillStyle = "rgba(85,85,78,0.95)";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    if ("letterSpacing" in ctx) ctx.letterSpacing = "1.5px";
    for (const s of GEO.states) {
      ctx.save(); ctx.translate(X(s.lon), Y(s.lat)); ctx.rotate((s.rot || 0) * Math.PI / 180);
      ctx.fillText(s.name, 0, 0); ctx.restore();
    }
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";

    const s = S(), tier = s < 80 ? 0 : s < 170 ? 1 : 2;
    ctx.font = `600 12px ${DISPLAY}`;
    for (const t of GEO.towns) {
      if (tier === 0 ? !MAJOR.has(t.name) : t.tier > tier) continue;
      const x = X(t.lon), y = Y(t.lat);
      if (x < -40 || x > view.W + 40 || y < -12 || y > view.H + 12) continue;
      ctx.beginPath(); ctx.arc(x, y, 2.7, 0, 2 * Math.PI);
      ctx.fillStyle = INK; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = PAPER; ctx.stroke();
      const side = t.side, tx = x + (side === "l" ? -6 : side === "r" ? 6 : 0), ty = y + (side === "a" ? -11 : side === "b" ? 11 : 0);
      ctx.textAlign = side === "l" ? "right" : side === "r" ? "left" : "center";
      ctx.lineWidth = 3.2; ctx.lineJoin = "round"; ctx.strokeStyle = "rgba(242,242,238,0.9)"; ctx.strokeText(t.name, tx, ty);
      ctx.fillStyle = INK; ctx.fillText(t.name, tx, ty);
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

  function extremes(vals) { // highest, lowest and average grid points inside Colorado; null if none has data
    let hi = -Infinity, lo = Infinity, hiAt = null, loAt = null, sum = 0, n = 0;
    for (let j = 0; j < G.ny; j++) {
      const lat = G.north - j * G.res;
      if (lat < CO.south || lat > CO.north) continue;
      for (let i = 0; i < G.nx; i++) {
        const lon = G.west + i * G.res;
        if (lon < CO.west || lon > CO.east) continue;
        const v = vals[j * G.nx + i];
        if (v !== v) continue;
        if (v > hi) { hi = v; hiAt = [lon, lat]; }
        if (v < lo) { lo = v; loAt = [lon, lat]; }
        sum += v; n++;
      }
    }
    return n ? { hi, lo, hiAt, loAt, mean: sum / n } : null;
  }

  function near(at) { // a grid point in words: a town within 30 km, else its county
    const t = nearestTown(at[0], at[1], 30);
    if (t) return `near ${t.name}`;
    const i = Math.round((at[0] - G.west) / G.res), j = Math.round((G.north - at[1]) / G.res);
    const county = GEO.gridCounty && GEO.gridCounty[j * G.nx + i];
    return county ? `${county} County` : latlon(at[0], at[1]);
  }

  function caption(m) {
    const p = PRODUCTS[state.product], vals = frame(m.model, state.product, state.k);
    if (vals === "loading") return "loading…";
    if (vals === "failed") return "this map didn't load";
    if (vals === null) return p.kind === "window" && state.k === 0 ? "6-hour totals start at hour 6" : "no data at this hour";
    const e = extremes(vals);
    if (!e) return "no data in Colorado";
    if (p.caption === "range") return `${fmt(p, e.lo)} (${near(e.loAt)}) to ${fmt(p, e.hi)} (${near(e.hiAt)})`;
    if (p.caption === "mean") return `Colorado average ${fmt(p, e.mean)}`;
    if (p.none && e.hi < p.breaks[0]) return p.none;
    return `most in Colorado ${fmt(p, e.hi)} · ${near(e.hiAt)}`;
  }

  function tag(m) { // the small gold label beside a map's name
    if (state.product === "snow" && m.model === "gfs") return "estimate";
    if (state.product !== "gust") return "";
    const w = (M.gustWindow && M.gustWindow[m.model] || [])[state.k] || 0;
    if (w) return `strongest in the ${w === 1 ? "hour" : `${w} hours`} before`;
    return m.model === "gfs" ? "at that hour" : "";
  }

  function gustNote() { // the gust windows, as the manifest gives them
    const w = (M.gustWindow && M.gustWindow.ecmwf) || [], s = M.steps, spans = [];
    for (let i = 0; i < w.length;) {
      let j = i;
      while (j + 1 < w.length && w[j + 1] === w[i]) j++;
      if (w[i]) spans.push(`${w[i] === 1 ? "the hour" : `the ${w[i]} hours`} before (hours ${s[i]}–${s[j]})`);
      i = j + 1;
    }
    return `ECMWF: the strongest gust in ${spans.join(", ")}. GFS: the gust at that hour.`;
  }

  let pending = 0, wantField = false;
  function redraw(field) {
    wantField = wantField || field;
    if (pending) return;
    pending = setTimeout(() => {
      pending = 0;
      const f = wantField; wantField = false;
      for (const m of visible()) { if (f) drawField(m); drawInk(m); }
      if (f) text();
    }, 0);
  }

  // ---- words around the maps -------------------------------------------------------------------------------

  function text() {
    const p = PRODUCTS[state.product];
    $("#when").textContent = whenText();
    for (const m of maps) {
      $(".map-cap", m.el).textContent = caption(m);
      const label = tag(m);
      $(".tag", m.el).textContent = label;
      $(".tag", m.el).hidden = !label;
      m.ink.setAttribute("aria-label", `${M.models[m.model].name} ${p.name.toLowerCase()}, ${whenText()}: ${caption(m)}`);
    }
    for (const b of $$("#product button")) b.setAttribute("aria-pressed", String(b.dataset.v === state.product));
    for (const b of $$("#model button")) b.setAttribute("aria-pressed", String(b.dataset.v === state.model));
    if (hover) card();
    towns();
    const hash = `#${state.product}/${state.model}/${M.steps[state.k]}`;
    if (location.hash !== hash) history.replaceState(null, "", hash); // not on every pan or zoom redraw
  }

  function legend() {
    const p = PRODUCTS[state.product], dense = p.colors.length > 16; // temperature: label every 10°
    const bins = p.colors.map((c, i) => {
      const edge = p.floor ? p.breaks[i] : i === 0 ? null : p.breaks[i - 1];
      const show = edge !== null && (!dense || edge % 10 === 0);
      const thin = !dense && i % 2 === 1;
      const label = show ? edge.toLocaleString("en-US") : "&nbsp;";
      return `<div class="lg-bin${thin ? " thin" : ""}"><i style="background:${c}"></i><span>${label}</span></div>`;
    });
    const words = state.product === "gust" ? gustNote() : p.note;
    const note = words ? `<div class="lg-note">${words}</div>` : "";
    $("#legend").innerHTML = `<div class="lg-title">${p.title}</div><div class="lg-row">${bins.join("")}</div>${note}`;
  }

  function card() {
    const el = $("#card");
    if (!hover) { el.hidden = true; return; }
    const p = PRODUCTS[state.product], t = nearestTown(hover.lon, hover.lat, 25);
    const rows = MODELS.map(model => {
      const v = sample(frame(model, state.product, state.k), hover.lon, hover.lat);
      const on = state.model === "both" || state.model === model;
      return `<div class="row${on ? " on" : ""}"><span>${M.models[model].name}</span><b>${fmt(p, v)}</b></div>`;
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
    const p = PRODUCTS[state.product];
    const rows = [...GEO.towns].sort((a, b) => a.name.localeCompare(b.name)).map(t => {
      const v = MODELS.map(model => fmt(p, sample(frame(model, state.product, state.k), t.lon, t.lat)));
      return `<tr><td>${t.name}</td><td>${v[0]}</td><td>${v[1]}</td></tr>`;
    });
    $("tbody", det).innerHTML = rows.join("");
  }

  // ---- controls ----------------------------------------------------------------------------------------------

  function setK(k) {
    state.k = Math.max(0, Math.min(M.steps.length - 1, k));
    $("#hour").value = state.k;
    redraw(true);
  }

  function setProduct(v) {
    state.product = v;
    if (PRODUCTS[v].kind === "window" && state.k === 0) state.k = 1;
    $("#hour").value = state.k;
    ensure(v); legend(); redraw(true);
  }

  function setModel(v) {
    state.model = v;
    for (const m of maps) m.el.hidden = !(v === "both" || v === m.model);
    $("#maps").classList.toggle("two", v === "both");
    size(); redraw(true);
  }

  function play(on) {
    playing = on;
    const b = $("#play");
    b.setAttribute("aria-pressed", String(on)); b.setAttribute("aria-label", on ? "Pause" : "Play");
    $("span", b).textContent = on ? "❚❚" : "▶";
    clearTimeout(timer);
    if (on) {
      if (state.k >= M.steps.length - 1) setK(PRODUCTS[state.product].kind === "window" ? 1 : 0);
      timer = setTimeout(tick, 500);
    }
  }

  function tick() {
    if (!playing) return;
    const last = M.steps.length - 1;
    if (state.k >= last) { setK(PRODUCTS[state.product].kind === "window" ? 1 : 0); timer = setTimeout(tick, 500); return; }
    setK(state.k + 1);
    timer = setTimeout(tick, state.k >= last ? 1400 : 380);
  }

  function readHash() {
    const [product, model, hour] = decodeURIComponent(location.hash.slice(1)).split("/");
    if (PRODUCTS[product]) state.product = product;
    if (model === "both" || MODELS.includes(model)) state.model = model;
    const k = M.steps.indexOf(Number(hour));
    if (hour !== undefined && k >= 0) state.k = k;
    else state.k = M.steps.length - 1;
    if (!location.hash && window.innerWidth < 760) state.model = "ecmwf";
    if (PRODUCTS[state.product].kind === "window" && state.k === 0) state.k = 1;
  }

  function wire() {
    for (const b of $$("#product button")) b.addEventListener("click", () => setProduct(b.dataset.v));
    for (const b of $$("#model button")) b.addEventListener("click", () => setModel(b.dataset.v));
    $("#hour").addEventListener("input", e => { play(false); setK(Number(e.target.value)); });
    $("#play").addEventListener("click", () => play(!playing));
    $("#towns").addEventListener("toggle", towns);
    window.addEventListener("hashchange", () => { // a link to another map on this page
      readHash(); play(false); $("#hour").value = state.k; ensure(state.product); legend(); setModel(state.model);
    });
    document.addEventListener("keydown", e => {
      if (e.target.closest("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight") { play(false); setK(state.k + 1); e.preventDefault(); }
      else if (e.key === "ArrowLeft") { play(false); setK(state.k - 1); e.preventDefault(); }
      else if (e.key === " " && !e.target.closest("button, summary")) { play(!playing); e.preventDefault(); }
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
        const [x, y] = local(e);
        hover = { lon: LON(x), lat: LAT(y), x: e.clientX, y: e.clientY };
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
        if (wasTap && e.type === "pointerup" && e.pointerType !== "mouse") setHover(e);
        if (pts.size === 0) { drag = null; f.classList.remove("dragging"); }
      };
      f.addEventListener("pointerup", end);
      f.addEventListener("pointercancel", end);
      f.addEventListener("pointerleave", e => { if (e.pointerType === "mouse" && !drag) { hover = null; card(); redraw(false); } });
    }

    let rt = 0;
    new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { size(); redraw(true); }, 60); }).observe($("#maps"));
  }

  // ---- start -------------------------------------------------------------------------------------------------

  async function init() {
    try {
      M = await (await fetch("data/manifest.json", { cache: "no-cache" })).json();
      G = M.grid;
      if (!M.models.ecmwf.files) throw new Error("the page and its data are from different versions; reload in a few minutes");
      GEO = await (await fetch("data/geo.json")).json();
    } catch (err) {
      $("#lede").textContent = `The forecast data didn't load (${err.message}).`;
      return;
    }
    Object.values(PRODUCTS).forEach(buildLut);
    maps = $$(".map").map(el => ({ el, model: el.dataset.model, frame: $(".frame", el), field: $("canvas.field", el), ink: $("canvas.ink", el) }));
    $("#hour").max = M.steps.length - 1;

    const run = runTime(), last = validTime(M.steps.length - 1);
    $("#lede").textContent = `ECMWF and GFS from their ${String(run.getUTCHours()).padStart(2, "0")}z runs of ${tDay.format(run)} `
      + `(${tHour.format(run)}), every 6 hours out to ${tDay.format(last)}.`;
    $("#year").textContent = run.getUTCFullYear();
    $("#updated").textContent = `Data fetched ${tFull.format(new Date(M.updated))}.`;

    readHash();
    wire();
    $("#hour").value = state.k;
    ensure(state.product);
    legend();
    setModel(state.model);
    if (document.fonts) document.fonts.ready.then(() => redraw(false));
  }

  init();
})();
