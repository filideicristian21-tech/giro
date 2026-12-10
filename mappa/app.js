/* Giro Mappe — mappa e navigatore.
 *
 * Servizi usati (gratuiti, senza chiave):
 *   - Mappa: OpenFreeMap (dati OpenStreetMap), satellite Esri
 *   - Ricerca: Photon (komoot), riserva Nominatim
 *   - Percorsi: OSRM (FOSSGIS routing.openstreetmap.de), riserva router.project-osrm.org
 *   - Autovelox fissi: OpenStreetMap via Overpass
 * Facoltativo con chiave TomTom gratuita: traffico in tempo reale sulla mappa
 * e percorsi che tengono conto delle code.
 * Segnalazioni stile Waze: condivise con Firestore se ../firebase-config.js è
 * compilato, altrimenti salvate sul telefono.
 */

/* =========================================================
 * Utilità
 * ======================================================= */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const R_EARTH = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;
function haversine(a, b) {
  const dLat = toRad(b[1] - a[1]), dLon = toRad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(s));
}
function bearing(a, b) {
  const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
  const x = Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}
function fmtDist(m) {
  if (m == null || !isFinite(m)) return "—";
  if (m < 1000) {
    const r = m < 100 ? 10 : 50;
    return `${Math.max(r === 10 ? 10 : 50, Math.round(m / r) * r)} m`;
  }
  const km = m / 1000;
  return `${km < 10 ? km.toFixed(1).replace(".", ",") : Math.round(km)} km`;
}
function voiceDist(m) {
  if (m < 1000) {
    const r = m < 200 ? 10 : 50;
    return `${Math.max(10, Math.round(m / r) * r)} metri`;
  }
  const km = Math.round(m / 100) / 10;
  if (km === 1) return "1 chilometro";
  return `${String(km < 10 ? km : Math.round(km)).replace(".", ",")} chilometri`;
}
function fmtDur(s) {
  if (s == null || !isFinite(s)) return "—";
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
const fmtClock = (d) => d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "adesso";
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h fa` : `${Math.round(h / 24)} g fa`;
}
async function fetchJSON(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || 12000);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), ms);
}
const devId = LS.get("gm.dev") || (() => { const id = Math.random().toString(36).slice(2, 10); LS.set("gm.dev", id); return id; })();

/* =========================================================
 * Impostazioni e stato
 * ======================================================= */
const settings = Object.assign({ tomtomKey: "", voice: true, style: "standard", traffic: true, cameras: true, reports: true, hazards: true, autoPark: true, carColor: "#1a73e8", fuel: "b", kmpl: 15, autoNight: true }, LS.get("gm.settings", {}));
const saveSettings = () => LS.set("gm.settings", settings);
const ttKey = () => (settings.tomtomKey || (window.GIRO_MAPPE && window.GIRO_MAPPE.tomtomKey) || "").trim();

const state = {
  me: null,           // { lon, lat, acc, speed (m/s), heading, t }
  mode: LS.get("gm.mode", "car"),
  place: null,        // luogo selezionato { name, sub, lon, lat }
  dest: null,
  origin: null,       // null = la mia posizione
  pickOrigin: false,
  routes: [],
  sel: 0,
  routeErr: null,
  loadingRoutes: false,
  nav: null,
  follow: true,
  view: "home",
  stop: null,         // tappa intermedia { name, sub, lon, lat, e }
  stopDone: false,
  list: null,         // elenco "vicino a te" / "lungo il percorso" / "parcheggi"
  wxTip: "",          // consiglio meteo per l'arrivo
  carSaved: false,
};

/* =========================================================
 * Mappa
 * ======================================================= */
const STYLE_URLS = {
  standard: "https://tiles.openfreemap.org/styles/liberty",
  scuro: "https://tiles.openfreemap.org/styles/dark",
};
const OSM_RASTER_STYLE = {
  version: 8,
  sources: { osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19, attribution: "© OpenStreetMap" } },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
};
const SAT_STYLE = {
  version: 8,
  sources: {
    sat: { type: "raster", tileSize: 256, maxzoom: 19, attribution: "Immagini © Esri, Maxar, Earthstar Geographics",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"] },
    roads: { type: "raster", tileSize: 256, maxzoom: 19,
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}"] },
    labels: { type: "raster", tileSize: 256, maxzoom: 19,
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"] },
  },
  layers: [
    { id: "sat", type: "raster", source: "sat" },
    { id: "sat-roads", type: "raster", source: "roads", paint: { "raster-opacity": 0.8 } },
    { id: "sat-labels", type: "raster", source: "labels" },
  ],
};
async function loadStyle(id) {
  if (id === "satellite") return SAT_STYLE;
  for (const url of [STYLE_URLS[id], STYLE_URLS.standard]) {
    if (!url) continue;
    try { return await fetchJSON(url, { timeout: 8000 }); } catch (e) { console.warn("Stile non disponibile", url, e); }
  }
  return OSM_RASTER_STYLE;
}

const savedView = LS.get("gm.view", null);
const map = new maplibregl.Map({
  container: "map",
  style: { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#e8eaed" } }] },
  center: savedView ? savedView.c : [12.5, 42.2],
  zoom: savedView ? savedView.z : 5.2,
  attributionControl: { compact: true },
  maxPitch: 70,
  dragRotate: true,
  pitchWithRotate: true,
});
map.touchZoomRotate.enableRotation();

// mappa scura in automatico di notte e nelle gallerie (solo se usi lo stile Standard)
let SUN = null; // { rise, set } in ms, dal meteo
const SUN_FALLBACK = { rise: [7.6, 7.1, 6.4, 6.6, 5.9, 5.6, 5.8, 6.3, 7.0, 7.5, 7.0, 7.4], set: [17.0, 17.6, 18.2, 19.8, 20.4, 20.9, 20.9, 20.3, 19.4, 18.4, 17.0, 16.7] };
function isNight() {
  const now = new Date();
  if (SUN && Math.abs(SUN.rise - now) < 36 * 3600000) return now < SUN.rise || now > SUN.set;
  const h = now.getHours() + now.getMinutes() / 60, m = now.getMonth();
  return h < SUN_FALLBACK.rise[m] || h > SUN_FALLBACK.set[m];
}
function effectiveStyle() {
  if (settings.style === "standard" && settings.autoNight && (isNight() || state.inTunnel)) return "scuro";
  return settings.style;
}
let styleNow = null;
function refreshStyle() { const s = effectiveStyle(); if (s !== styleNow) applyStyle(s); }
setInterval(refreshStyle, 60000);
async function applyStyle(id) {
  if (id === settings.style) id = effectiveStyle();
  styleNow = id;
  document.body.classList.toggle("night", id === "scuro");
  const style = await loadStyle(id);
  map.setStyle(style, { diff: false });
}
map.on("style.load", () => { addOverlayLayers(); drawRoutes(); });
applyStyle(settings.style);

function firstSymbolLayer() {
  const layers = map.getStyle().layers || [];
  const l = layers.find((x) => x.type === "symbol");
  return l ? l.id : undefined;
}
const EMPTY_FC = { type: "FeatureCollection", features: [] };

// traffico come dati (vettoriale): colori scelti da noi. Verde = scorrevole, giallo = un po' di traffico, rosso = tanto traffico
let flowVector = true;
const flowVecUrl = (key) => `https://api.tomtom.com/traffic/map/4/tile/flow/relative/{z}/{x}/{y}.pbf?key=${encodeURIComponent(key)}&tags=[traffic_level,road_closure,traffic_road_coverage,left_hand_traffic]&trafficLevelStep=0.05&t=${Math.floor(Date.now() / 120000)}`;
function addVectorFlow(key, before) {
  map.addSource("tt-flow", { type: "vector", tiles: [flowVecUrl(key)], minzoom: 0, maxzoom: 22, attribution: "Traffico © TomTom" });
  const lvl = ["to-number", ["get", "traffic_level"], 1];
  const closed = ["has", "road_closure"];
  const oneSide = ["==", ["get", "traffic_road_coverage"], "one_side"];
  map.addLayer({ id: "tt-flow", type: "line", source: "tt-flow", "source-layer": "Traffic flow", minzoom: 6,
    filter: ["any", closed, ["<", lvl, 0.98]],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["case", closed, "#a50e0e", ["<", lvl, 0.45], "#ea4335", ["<", lvl, 0.8], "#fbbc04", "#34a853"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.2, 10, 2.2, 14, 3.6, 17, 6],
      "line-opacity": ["case", closed, 1, ["<", lvl, 0.8], 0.95, 0.55],
      // strade a doppio senso: ogni direzione sul suo lato (lo zoom deve stare fuori, regola di MapLibre)
      "line-offset": ["interpolate", ["linear"], ["zoom"], 10, ["case", oneSide, 1, 0], 14, ["case", oneSide, 2.5, 0], 17, ["case", oneSide, 4.5, 0]],
    } }, before);
}
// se le tessere vettoriali non funzionano torno alle immagini di TomTom
map.on("error", (e) => {
  if (e && !e.sourceId && e.error) console.warn("Mappa", e.error.message || e.error);
  if (!flowVector || !e || e.sourceId !== "tt-flow") return;
  console.warn("Traffico vettoriale non disponibile, uso le immagini", e.error);
  flowVector = false;
  try { if (map.getLayer("tt-flow")) map.removeLayer("tt-flow"); if (map.getSource("tt-flow")) map.removeSource("tt-flow"); } catch {}
  const key = ttKey();
  if (key && settings.traffic) {
    map.addSource("tt-flow", { type: "raster", tileSize: 256, maxzoom: 22, attribution: "Traffico © TomTom",
      tiles: [`https://api.tomtom.com/traffic/map/4/tile/flow/${settings.style === "scuro" ? "relative0-dark" : "relative0"}/{z}/{x}/{y}.png?key=${encodeURIComponent(key)}&tileSize=256`] });
    map.addLayer({ id: "tt-flow", type: "raster", source: "tt-flow", minzoom: 6, paint: { "raster-opacity": 0.85 } }, map.getLayer("routes-alt") ? "route-alt-case" : firstSymbolLayer());
  }
});
function addOverlayLayers() {
  const before = firstSymbolLayer();
  // traffico TomTom
  const key = ttKey();
  if (key && settings.traffic) {
    const dark = settings.style === "scuro";
    if (flowVector) addVectorFlow(key, before);
    else {
      map.addSource("tt-flow", { type: "raster", tileSize: 256, maxzoom: 22, attribution: "Traffico © TomTom",
        tiles: [`https://api.tomtom.com/traffic/map/4/tile/flow/${dark ? "relative0-dark" : "relative0"}/{z}/{x}/{y}.png?key=${encodeURIComponent(key)}&tileSize=256`] });
      map.addLayer({ id: "tt-flow", type: "raster", source: "tt-flow", minzoom: 6, paint: { "raster-opacity": 0.85 } }, before);
    }
    // icone incidenti di TomTom solo se i pericoli automatici sono spenti (altrimenti li disegno io)
    if (!settings.hazards) {
      map.addSource("tt-inc", { type: "raster", tileSize: 256, maxzoom: 22,
        tiles: [`https://api.tomtom.com/traffic/map/4/tile/incidents/s3/{z}/{x}/{y}.png?key=${encodeURIComponent(key)}`] });
      map.addLayer({ id: "tt-inc", type: "raster", source: "tt-inc", minzoom: 9 }, before);
    }
  }
  map.addSource("routes-alt", { type: "geojson", data: EMPTY_FC });
  map.addSource("route", { type: "geojson", data: EMPTY_FC });
  map.addSource("route-traffic", { type: "geojson", data: EMPTY_FC });
  const lineLayout = { "line-cap": "round", "line-join": "round" };
  map.addLayer({ id: "route-alt-case", type: "line", source: "routes-alt", layout: lineLayout, paint: { "line-color": "#7b8696", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 6, 16, 13] } }, before);
  map.addLayer({ id: "route-alt", type: "line", source: "routes-alt", layout: lineLayout, paint: { "line-color": "#b6c2d4", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 16, 9] } }, before);
  map.addLayer({ id: "route-case", type: "line", source: "route", layout: lineLayout, paint: { "line-color": "#0b4cb4", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 7, 16, 15] } }, before);
  map.addLayer({ id: "route-line", type: "line", source: "route", layout: lineLayout, paint: { "line-color": "#1a73e8", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4.5, 16, 10] } }, before);
  map.addLayer({ id: "route-traffic", type: "line", source: "route-traffic", layout: lineLayout, paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4.5, 16, 10] } }, before);
}
// aggiorna le tessere del traffico ogni 2 minuti
setInterval(() => {
  const src = map.getSource && map.getSource("tt-flow");
  if (src && src.setTiles && ttKey()) {
    const dark = settings.style === "scuro";
    try {
      src.setTiles([flowVector ? flowVecUrl(ttKey()) : `https://api.tomtom.com/traffic/map/4/tile/flow/${dark ? "relative0-dark" : "relative0"}/{z}/{x}/{y}.png?key=${encodeURIComponent(ttKey())}&tileSize=256&t=${Date.now()}`]);
    } catch (e) { console.warn(e); }
  }
}, 120000);

/* ---------- altezza del pannello in basso ---------- */
const sheetEl = $("#sheet");
function sheetH() { return window.innerWidth < 760 ? sheetEl.offsetHeight : 0; }
new ResizeObserver(() => document.documentElement.style.setProperty("--sheet-h", sheetH() + "px")).observe(sheetEl);
window.addEventListener("resize", () => document.documentElement.style.setProperty("--sheet-h", sheetH() + "px"));
function mapPadding() {
  const desk = window.innerWidth >= 760;
  const h = window.innerHeight;
  return { top: desk ? 90 : 76, bottom: desk ? 40 : Math.min(sheetH() + 24, h * 0.6), left: desk ? 440 : 40, right: desk ? 80 : 70 };
}

/* ---------- bussola ---------- */
function updateCompass() {
  const b = map.getBearing(), p = map.getPitch();
  $("#compassBtn").classList.toggle("hidden", Math.abs(b) < 1 && p < 1 && !state.nav);
  $("#compassIcon").style.transform = `rotate(${-b}deg)`;
}
map.on("rotate", updateCompass);
map.on("pitch", updateCompass);
$("#compassBtn").onclick = () => {
  if (state.nav) { state.follow = false; $("#recenterBtn").classList.remove("hidden"); }
  map.easeTo({ bearing: 0, pitch: 0, duration: 400 });
};
map.on("moveend", () => { if (!state.nav) LS.set("gm.view", { c: map.getCenter().toArray(), z: map.getZoom() }); });

/* =========================================================
 * Marcatori
 * ======================================================= */
const meEl = document.createElement("div");
function setMeLook(nav) {
  meEl.innerHTML = nav
    ? `<svg class="me-nav" viewBox="0 0 46 46"><circle cx="23" cy="23" r="21" fill="#fff"/><path d="M23 7l11 29-11-6-11 6z" fill="#1a73e8" stroke="#0b4cb4" stroke-width="1.5" stroke-linejoin="round"/></svg>`
    : `<div class="me-dot"><svg class="me-cone" viewBox="0 0 60 60"><defs><radialGradient id="cg" cx="50%" cy="100%" r="100%"><stop offset="0" stop-color="#1a73e8" stop-opacity=".45"/><stop offset="1" stop-color="#1a73e8" stop-opacity="0"/></radialGradient></defs><path id="coneP" d="M30 30L18 4a28 28 0 0 1 24 0z" fill="url(#cg)" stroke="none"/></svg></div>`;
  meMarker.setPitchAlignment(nav ? "map" : "viewport");
}
const meMarker = new maplibregl.Marker({ element: meEl, rotationAlignment: "map", pitchAlignment: "viewport" });
setMeLook(false);
let meOnMap = false;
function placeMe(lon, lat, heading) {
  meMarker.setLngLat([lon, lat]);
  if (heading != null && isFinite(heading)) meMarker.setRotation(heading);
  const cone = meEl.querySelector("#coneP");
  if (cone) cone.style.display = heading != null && isFinite(heading) ? "" : "none";
  if (!meOnMap) { meMarker.addTo(map); meOnMap = true; }
}

function pinEl(color = "#d93025") {
  const el = document.createElement("div");
  el.innerHTML = `<svg class="pin" viewBox="0 0 34 44"><path d="M17 43s14-14.5 14-26A14 14 0 0 0 3 17c0 11.5 14 26 14 26z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="17" cy="17" r="5.5" fill="#fff" stroke="none"/></svg>`;
  return el;
}
const destMarker = new maplibregl.Marker({ element: pinEl(), anchor: "bottom" });
const originMarker = new maplibregl.Marker({ element: (() => { const e = document.createElement("div"); e.innerHTML = `<svg width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7" fill="#fff" stroke="#3c4043" stroke-width="3"/></svg>`; return e; })() });

/* =========================================================
 * GPS
 * ======================================================= */
let geoWatch = null, firstFix = true, lastMovePos = null;
function startGeo() {
  if (!("geolocation" in navigator)) { toast("Questo dispositivo non ha il GPS"); return; }
  if (geoWatch != null) return;
  geoWatch = navigator.geolocation.watchPosition(onPos, onGeoErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 25000 });
}
let geoLowAcc = false, geoErrCode = 0;
function onGeoErr(e) {
  geoErrCode = e.code;
  if (e.code === 1) {
    toast("Posizione bloccata: consentila nelle impostazioni (vedi il pannello)", 5000);
  } else if (!geoLowAcc) {
    // GPS preciso non disponibile (al chiuso, o segnale debole): riprovo con la posizione approssimata
    geoLowAcc = true;
    if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch);
    geoWatch = navigator.geolocation.watchPosition(onPos, onGeoErr, { enableHighAccuracy: false, maximumAge: 30000, timeout: 30000 });
  } else toast("Non riesco a trovare la posizione: controlla che la Localizzazione sia attiva", 5000);
  if (state.view === "route" && !state.me) calcRoutes();
}
function geoHelpHTML() {
  if (geoErrCode === 1) return `<div class="geo-help"><b>La posizione è bloccata per questo sito.</b>
    <ol><li>iPhone: <i>Impostazioni → Privacy e sicurezza → Localizzazione</i>: attivala e metti <i>Siti web di Safari</i> su «Mentre usi l'app».</li>
    <li>In Safari tocca <b>aA</b> nella barra dell'indirizzo → <i>Impostazioni sito web</i> → <i>Posizione</i> → <b>Consenti</b>.</li>
    <li>Ricarica la pagina.</li></ol></div>`;
  return `<div class="geo-help">Controlla che la <b>Localizzazione</b> del telefono sia attiva. Al chiuso il GPS può metterci qualche secondo.</div>`;
}
function onPos(p) {
  const c = p.coords;
  let heading = c.heading != null && isFinite(c.heading) && (c.speed || 0) > 0.8 ? c.heading : null;
  const cur = [c.longitude, c.latitude];
  if (heading == null && lastMovePos && haversine(lastMovePos, cur) > 6) heading = bearing(lastMovePos, cur);
  if (!lastMovePos || haversine(lastMovePos, cur) > 6) lastMovePos = cur;
  if (heading == null && state.me) heading = state.me.heading;
  state.me = { lon: c.longitude, lat: c.latitude, acc: c.accuracy || 30, speed: c.speed != null && c.speed >= 0 ? c.speed : null, heading, t: p.timestamp || Date.now() };
  if (state.nav && state.nav.sim) return; // durante la simulazione ignoro il GPS vero
  parkDetect(state.me);
  tripRecord(state.me);
  if (state.nav) navUpdate(state.me);
  else placeMe(state.me.lon, state.me.lat, heading);
  if (firstFix || !WXNOW.data) updateNowWeather();
  if (firstFix) {
    firstFix = false;
    if (!savedView && !state.place && !state.nav) map.flyTo({ center: cur, zoom: 15, duration: 1200 });
    if (state.view === "home") renderSheet();
  }
}
$("#locateBtn").onclick = () => {
  startGeo();
  if (state.nav) { recenter(); return; }
  if (state.me) map.flyTo({ center: [state.me.lon, state.me.lat], zoom: Math.max(map.getZoom(), 15.5), bearing: 0, pitch: 0, duration: 900 });
  else toast("Sto cercando la tua posizione…");
};

/* =========================================================
 * Ricerca
 * ======================================================= */
const searchInput = $("#searchInput");
const resultsEl = $("#searchResults");
let searchTimer, searchSeq = 0, results = [];
const ICON_PIN = `<svg viewBox="0 0 24 24"><path d="M12 21s7-6.6 7-12a7 7 0 0 0-14 0c0 5.4 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>`;
const ICON_CLOCK = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
const ICON_HOME = `<svg viewBox="0 0 24 24"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>`;
const ICON_WORK = `<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
const ICON_STAR = `<svg viewBox="0 0 24 24"><path d="M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.4l-5.6 2.9 1.1-6.2L3 9.7l6.2-.9z"/></svg>`;
const ICON_CAR = `<svg viewBox="0 0 24 24"><path d="M5 17h14v-5l-2-5H7l-2 5z"/><circle cx="7.5" cy="17" r="1.8"/><circle cx="16.5" cy="17" r="1.8"/><path d="M5 12h14"/></svg>`;

function biasPoint() {
  if (state.me) return [state.me.lon, state.me.lat];
  const c = map.getCenter();
  return [c.lng, c.lat];
}
function photonToPlace(f) {
  const p = f.properties || {};
  const street = [p.street, p.housenumber].filter(Boolean).join(" ");
  let name = p.name || street || p.city || p.county || p.state || "Luogo";
  const city = p.city || p.town || p.village || p.district || p.county;
  const sub = [p.name && street && street !== name ? street : "", [p.postcode, city].filter(Boolean).join(" "), p.state !== city ? p.state : "", p.country && p.countrycode !== "IT" ? p.country : ""]
    .filter((x) => x && x !== name).join(", ");
  return { name, sub, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], kind: p.osm_value || p.type };
}
function nominatimToPlace(r) {
  const a = r.address || {};
  const street = [a.road, a.house_number].filter(Boolean).join(" ");
  const name = r.name || street || (r.display_name || "").split(",")[0];
  const city = a.city || a.town || a.village || a.municipality || a.county;
  const sub = [r.name && street ? street : "", [a.postcode, city].filter(Boolean).join(" "), a.state].filter((x) => x && x !== name).join(", ");
  return { name, sub: sub || r.display_name, lon: +r.lon, lat: +r.lat, kind: r.type };
}
async function geocode(q) {
  const [lon, lat] = biasPoint();
  try {
    const j = await fetchJSON(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, { timeout: 7000 });
    return dedupe((j.features || []).map(photonToPlace));
  } catch (e) {
    console.warn("Photon", e);
    const j = await fetchJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&accept-language=it&q=${encodeURIComponent(q)}`);
    return dedupe(j.map(nominatimToPlace));
  }
}
function dedupe(list) {
  const seen = new Set();
  return list.filter((p) => { const k = p.name + "|" + p.sub; if (seen.has(k)) return false; seen.add(k); return true; });
}
async function reverseGeocode(lon, lat) {
  try {
    const j = await fetchJSON(`https://photon.komoot.io/reverse?lon=${lon}&lat=${lat}&limit=1`, { timeout: 6000 });
    if (j.features && j.features[0]) { const p = photonToPlace(j.features[0]); p.lon = lon; p.lat = lat; return p; }
  } catch {}
  try {
    const r = await fetchJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&accept-language=it&lat=${lat}&lon=${lon}`);
    const p = nominatimToPlace(r); p.lon = lon; p.lat = lat; return p;
  } catch {}
  return null;
}

function savedPlaces() {
  const out = [];
  const pl = LS.get("gm.places", {});
  if (pl.casa) out.push({ ...pl.casa, _ico: ICON_HOME, _label: "Casa" });
  if (pl.lavoro) out.push({ ...pl.lavoro, _ico: ICON_WORK, _label: "Lavoro" });
  for (const f of LS.get("gm.fav", [])) out.push({ ...f, _ico: ICON_STAR });
  return out;
}
function renderResults(list, emptyMsg) {
  results = list;
  if (!list.length) { resultsEl.innerHTML = emptyMsg ? `<div class="res-empty">${esc(emptyMsg)}</div>` : ""; resultsEl.classList.toggle("hidden", !emptyMsg); return; }
  const here = state.me ? [state.me.lon, state.me.lat] : null;
  resultsEl.innerHTML = list.map((p, i) => `
    <button class="res" data-i="${i}">
      <span class="res-ico">${p._ico || ICON_PIN}</span>
      <span class="res-txt"><div class="res-name">${esc(p._label || p.name)}</div><div class="res-sub">${esc(p._label ? p.name + (p.sub ? ", " + p.sub : "") : p.sub)}</div></span>
      ${here ? `<span class="res-dist">${fmtDist(haversine(here, [p.lon, p.lat]))}</span>` : ""}
    </button>`).join("");
  resultsEl.classList.remove("hidden");
}
function showSuggestions() {
  const q = searchInput.value.trim();
  if (q) return;
  const recent = LS.get("gm.recent", []).map((p) => ({ ...p, _ico: ICON_CLOCK }));
  const list = [];
  if (state.pickOrigin && state.me) list.push({ name: "La mia posizione", sub: "Usa il GPS", lon: state.me.lon, lat: state.me.lat, _ico: ICON_PIN, _me: true });
  list.push(...savedPlaces(), ...recent);
  renderResults(list.slice(0, 10));
}
searchInput.addEventListener("focus", showSuggestions);
searchInput.addEventListener("input", () => {
  const q = searchInput.value.trim();
  $("#searchClear").classList.toggle("hidden", !searchInput.value);
  clearTimeout(searchTimer);
  if (!q) { showSuggestions(); return; }
  // coordinate scritte a mano: "45.46, 9.19"
  const m = q.match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (m) { renderResults([{ name: `${m[1]}, ${m[2]}`, sub: "Coordinate", lat: +m[1], lon: +m[2] }]); return; }
  const local = savedPlaces().filter((p) => (p._label + " " + p.name).toLowerCase().includes(q.toLowerCase()));
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    try {
      const list = await geocode(q);
      if (seq !== searchSeq) return;
      renderResults([...local, ...list], "Nessun risultato");
    } catch (e) {
      if (seq === searchSeq) renderResults(local, "Ricerca non disponibile: controlla la connessione");
    }
  }, 280);
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && results.length) { e.preventDefault(); pickResult(0); }
  if (e.key === "Escape") closeSearch();
});
resultsEl.addEventListener("click", (e) => {
  const b = e.target.closest(".res");
  if (b) pickResult(+b.dataset.i);
});
$("#searchClear").onclick = () => {
  searchInput.value = "";
  $("#searchClear").classList.add("hidden");
  if (state.pickOrigin) { state.pickOrigin = false; searchInput.placeholder = "Cerca un luogo o un indirizzo"; }
  if (state.view === "place" || state.view === "route") goHome();
  searchInput.focus();
  showSuggestions();
};
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#searchWrap")) resultsEl.classList.add("hidden");
});
function closeSearch() { resultsEl.classList.add("hidden"); searchInput.blur(); }
function pickResult(i) {
  const p = results[i];
  if (!p) return;
  closeSearch();
  const place = { name: p.name, sub: p.sub || "", lon: p.lon, lat: p.lat };
  if (state.pickOrigin) {
    state.pickOrigin = false;
    searchInput.placeholder = "Cerca un luogo o un indirizzo";
    searchInput.value = state.dest ? state.dest.name : "";
    state.origin = p._me ? null : place;
    calcRoutes();
    return;
  }
  addRecent(place);
  showPlace(place, true);
}
function addRecent(p) {
  const r = LS.get("gm.recent", []).filter((x) => !(Math.abs(x.lat - p.lat) < 1e-5 && Math.abs(x.lon - p.lon) < 1e-5));
  r.unshift({ name: p.name, sub: p.sub, lon: p.lon, lat: p.lat });
  LS.set("gm.recent", r.slice(0, 12));
}

/* =========================================================
 * Pannello in basso: home, luogo, percorso, navigazione
 * ======================================================= */
const body = $("#sheetBody");
function renderSheet() {
  const v = state.view;
  document.body.dataset.view = v;
  if (v === "home") body.innerHTML = homeHTML();
  else if (v === "place") body.innerHTML = placeHTML();
  else if (v === "route") body.innerHTML = routeHTML();
  else if (v === "nav") body.innerHTML = navHTML();
  else if (v === "arrived") body.innerHTML = arrivedHTML();
  else if (v === "list") body.innerHTML = listHTML();
  afterRender(v);
}
function homeHTML() {
  const pl = LS.get("gm.places", {});
  const fav = LS.get("gm.fav", []);
  const recent = LS.get("gm.recent", []).slice(0, 4);
  const here = state.me ? [state.me.lon, state.me.lat] : null;
  const car = LS.get("gm.car", null);
  return `
    <div class="chips">
      <button class="chip" data-act="go-casa">${ICON_HOME}<b>Casa</b>${pl.casa && here ? `<span data-eta="casa" style="color:var(--muted)">${fmtDist(haversine(here, [pl.casa.lon, pl.casa.lat]))}</span>` : pl.casa ? "" : `<span style="color:var(--muted)">Imposta</span>`}</button>
      <button class="chip" data-act="go-lavoro">${ICON_WORK}<b>Lavoro</b>${pl.lavoro && here ? `<span data-eta="lavoro" style="color:var(--muted)">${fmtDist(haversine(here, [pl.lavoro.lon, pl.lavoro.lat]))}</span>` : pl.lavoro ? "" : `<span style="color:var(--muted)">Imposta</span>`}</button>
      ${car ? `<button class="chip" data-act="car">${ICON_CAR}<b>Auto</b>${here ? `<span style="color:var(--muted)">${fmtDist(haversine(here, [car.lon, car.lat]))}</span>` : ""}</button>` : ""}
      ${fav.map((f, i) => `<button class="chip" data-act="fav" data-i="${i}">${ICON_STAR}${esc(f.name)}</button>`).join("")}
    </div>
    <div class="section-t">Vicino a te</div>
    <div class="chips">
      ${CATS.map((c) => `<button class="chip" data-act="cat" data-c="${c.id}"><span class="emo">${c.e}</span>${c.label}</button>`).join("")}
      ${!car && here ? `<button class="chip" data-act="car-here"><span class="emo">🅿️</span>Ho parcheggiato qui</button>` : ""}
    </div>
    ${recent.length ? `<div class="section-t">Recenti</div>` + recent.map((p, i) => `
      <button class="list-item" data-act="recent" data-i="${i}">
        <span class="res-ico">${ICON_CLOCK}</span>
        <span class="res-txt"><div class="res-name">${esc(p.name)}</div><div class="res-sub">${esc(p.sub)}</div></span>
        ${here ? `<span class="res-dist">${fmtDist(haversine(here, [p.lon, p.lat]))}</span>` : ""}
      </button>`).join("") : `<div class="sh-sub" style="margin:12px 0 0">Cerca un indirizzo, tocca un punto della mappa o tieni premuto per mettere una puntina.</div>`}`;
}
function placeHTML() {
  const p = state.place;
  const here = state.me ? [state.me.lon, state.me.lat] : null;
  const fav = LS.get("gm.fav", []);
  const isFav = fav.some((f) => Math.abs(f.lat - p.lat) < 1e-5 && Math.abs(f.lon - p.lon) < 1e-5);
  return `
    <div class="row" style="align-items:flex-start">
      <div style="flex:1;min-width:0">
        <div class="sh-title">${esc(p.name)}</div>
        <div class="sh-sub">${esc(p.sub || "")}${here ? `${p.sub ? " · " : ""}${fmtDist(haversine(here, [p.lon, p.lat]))} da te` : ""}</div>
      </div>
      <button class="icon-btn" data-act="close" aria-label="Chiudi"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>
    <div id="wxLine" class="wx-line"></div>
    ${p.car ? carExtraHTML() : ""}
    ${p.extra ? `<div class="place-extra">${p.extra}</div>` : ""}
    ${p.link ? `<a class="btn primary" style="width:100%;margin-bottom:10px;text-decoration:none;justify-content:center" href="${esc(p.link)}" target="_blank" rel="noopener">Apri ${esc(p.linkName || "l'app")}</a>` : ""}
    <div class="row wrap">
      <button class="btn primary" data-act="directions"><svg viewBox="0 0 24 24"><path d="M12 2l10 10-10 10L2 12z"/><path d="M9 14v-3h5M12 8.5L14.5 11 12 13.5"/></svg>Indicazioni</button>
      ${p.car ? "" : `<button class="btn" data-act="fav-toggle">${ICON_STAR}${isFav ? "Salvato" : "Salva"}</button>`}
      <button class="btn" data-act="share"><svg viewBox="0 0 24 24"><path d="M12 3v13M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>Condividi</button>
    </div>
    ${p.car ? "" : `<div class="row wrap" style="margin-top:10px">
      <button class="btn small" data-act="set-casa">${ICON_HOME}Imposta come Casa</button>
      <button class="btn small" data-act="set-lavoro">${ICON_WORK}Imposta come Lavoro</button>
    </div>`}`;
}
const MODE_ICONS = {
  car: `<svg viewBox="0 0 24 24"><path d="M5 17h14v-5l-2-5H7l-2 5z"/><circle cx="7.5" cy="17" r="1.8"/><circle cx="16.5" cy="17" r="1.8"/><path d="M5 12h14"/></svg>`,
  bike: `<svg viewBox="0 0 24 24"><circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-8h5l3 8M10 8l2 8h-6M14 5h2"/></svg>`,
  foot: `<svg viewBox="0 0 24 24"><circle cx="13" cy="4.5" r="1.8"/><path d="M10 21l2-6 3 3v3M9 12l2-5 3 2 2 3M11 7l-3 3-1 3"/></svg>`,
};
const MODE_NAMES = { car: "Auto", bike: "Bici", foot: "A piedi", transit: "Mezzi" };
MODE_ICONS.transit = `<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 11h14M8 21l2-4M16 21l-2-4"/><circle cx="8.5" cy="14" r=".9" fill="currentColor"/><circle cx="15.5" cy="14" r=".9" fill="currentColor"/></svg>`;
function routeHTML() {
  const d = state.dest;
  const from = state.origin ? state.origin.name : state.me ? "La tua posizione" : "Scegli la partenza";
  let list = "";
  if (state.loadingRoutes) list = `<div class="sh-sub" style="padding:18px 0">Calcolo del percorso…</div>`;
  else if (state.routeErr) list = `<div class="sh-sub" style="padding:12px 0;color:var(--red)">${esc(state.routeErr)}</div>${!state.me && !state.origin ? geoHelpHTML() : ""}<button class="btn" data-act="retry">Riprova</button>`;
  else if (state.routes.length) {
    const best = Math.min(...state.routes.map((r) => r.duration));
    list = state.routes.map((r, i) => {
      if (r.transit) return transitOptHTML(r, i);
      const ratio = r.baseDuration ? r.duration / r.baseDuration : 1;
      const cls = state.mode !== "car" ? "t-ok" : ratio > 1.3 ? "t-bad" : ratio > 1.1 ? "t-mid" : "t-ok";
      const delay = r.duration - r.baseDuration;
      return `<button class="route-opt ${i === state.sel ? "on" : ""}" data-act="sel-route" data-i="${i}">
        <div style="min-width:0;flex:1">
          <div class="route-time ${cls}">${fmtDur(r.duration)}</div>
          <div class="route-meta">${fmtDist(r.distance)}${r.via ? " · via " + esc(r.via) : ""}</div>
          ${state.mode === "car" && delay > 90 ? `<div class="route-meta">${r.live ? "+" + fmtDur(delay) + " per traffico" : "≈ +" + fmtDur(delay) + " traffico stimato"}</div>` : ""}
          ${state.mode === "car" ? tripCostHTML(r) : ""}
        </div>
        ${r.duration === best && state.routes.length > 1 ? `<span class="route-tag">Più veloce</span>` : ""}
      </button>`;
    }).join("");
    if (state.mode === "car") {
      const live = state.routes[0].live;
      list += `<div class="traffic-note"><span class="dot" style="background:${live ? "#1e8e3e" : "#9aa0a6"}"></span>${live ? "Traffico in tempo reale (TomTom)" : `Traffico stimato in base all'orario · <a href="#" data-act="settings" style="color:var(--blue)">attiva tempo reale</a>`}</div>`;
    }
    const r = state.routes[state.sel];
    if (r.transit) list += transitDetailHTML(r);
    else list += `${state.mode === "car" && r.distance > 120000 ? longTripHTML(r) : ""}<div class="row"><button class="btn go" data-act="start">Avvia</button><button class="btn" data-act="sim" title="Prova il percorso senza muoverti">Simula</button></div>
      <div class="sh-sub" style="margin:10px 0 0;text-align:center">Arrivo previsto alle ${fmtClock(new Date(Date.now() + r.duration * 1000))}</div>
      <div id="wxLine" class="wx-line center"></div>
      <div id="rwx" class="rwx"></div>`;
  }
  const nAv = avoidList().length;
  const smart = state.mode === "car" ? `
    <div class="chips smart-chips">
      ${ttKey() ? `<button class="chip" data-act="when"><span class="emo">⏱️</span>Quando partire</button>` : ""}
      <button class="chip" data-act="add-via"><span class="emo">➕</span>${state.stop ? "Cambia tappa" : "Aggiungi tappa"}</button>
      <button class="chip" data-act="park-dest"><span class="emo">🅿️</span>Parcheggi all'arrivo</button>
      <button class="chip ${nAv ? "on" : ""}" data-act="route-opts"><span class="emo">⚙️</span>Evita${nAv ? " (" + nAv + ")" : ""}</button>
    </div>` : "";
  const stopRow = state.stop ? `<div class="ft-row"><span class="emo" style="width:16px;text-align:center;flex:none">${state.stop.e || "📍"}</span><span style="flex:1">Tappa: ${esc(state.stop.name)}</span><button class="icon-btn" data-act="via-remove" aria-label="Togli tappa" style="width:30px;height:30px"><svg viewBox="0 0 24 24" style="width:16px;height:16px"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>` : "";
  return `
    <div class="row" style="justify-content:space-between">
      <div class="sh-title" style="font-size:18px">Indicazioni</div>
      <button class="icon-btn" data-act="route-close" aria-label="Chiudi"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>
    <div class="from-to">
      <button class="ft-row" data-act="pick-origin" style="width:100%;text-align:left"><svg width="16" height="16" viewBox="0 0 20 20" style="flex:none"><circle cx="10" cy="10" r="6" fill="#fff" stroke="#1a73e8" stroke-width="3"/></svg><span style="color:${state.origin || state.me ? "inherit" : "var(--blue)"}">${esc(from)}</span></button>
      ${stopRow}
      <div class="ft-row"><svg width="16" height="16" viewBox="0 0 34 44" style="flex:none"><path d="M17 43s14-14.5 14-26A14 14 0 0 0 3 17c0 11.5 14 26 14 26z" fill="#d93025"/></svg><span>${esc(d.name)}</span></div>
    </div>
    <div class="modes">${["car", "bike", "foot", "transit"].map((m) => `<button class="mode ${state.mode === m ? "on" : ""}" data-act="mode" data-m="${m}">${MODE_ICONS[m]}${MODE_NAMES[m]}</button>`).join("")}</div>
    ${smart}
    ${state.mode === "car" ? `<div id="ztlWarn"></div>` : ""}
    ${list}`;
}
function navHTML() {
  return `
    ${musicSlotHTML()}
    <div class="nav-bottom">
      <button class="round-btn end" data-act="stop" aria-label="Termina"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="nav-eta">
        <div class="nav-eta-big" id="etaBig">—</div>
        <div class="nav-eta-sub" id="etaSub">—</div>
      </div>
      <button class="round-btn" data-act="nav-via" aria-label="Aggiungi una tappa lungo il percorso"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      <button class="round-btn" data-act="share-eta" aria-label="Condividi l'orario di arrivo"><svg viewBox="0 0 24 24"><path d="M12 3v13M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg></button>
      <button class="round-btn" data-act="voice" aria-label="Voce" id="voiceBtn">${voiceIcon()}</button>
      ${state.nav && state.nav.sim ? `<button class="round-btn" data-act="sim-speed" aria-label="Velocità simulazione" id="simSpeedBtn" style="font-weight:700;font-size:14px">×${state.nav.simMult}</button>` : ""}
    </div>`;
}
function arrivedHTML() {
  return `
    <div class="sh-title">Sei arrivato</div>
    <div class="sh-sub">${esc(state.dest ? state.dest.name : "")}</div>
    ${state.carSaved ? `<div class="sh-sub">🅿️ Ho salvato dove hai lasciato l'auto: la ritrovi nella schermata iniziale.</div>` : ""}
    ${tripSummaryHTML()}
    <button class="btn primary" data-act="stop" style="width:100%">Fine</button>`;
}
const voiceIcon = () => settings.voice
  ? `<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>`
  : `<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9l5 6M21 9l-5 6"/></svg>`;

sheetEl.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  e.preventDefault();
  const act = b.dataset.act;
  const pl = LS.get("gm.places", {});
  switch (act) {
    case "go-casa": case "go-lavoro": {
      const k = act.slice(3);
      if (pl[k]) { state.place = pl[k]; startDirections(pl[k]); }
      else { toast(`Cerca l'indirizzo e tocca «Imposta come ${k === "casa" ? "Casa" : "Lavoro"}»`, 3500); searchInput.focus(); }
      break;
    }
    case "fav": showPlace(LS.get("gm.fav", [])[+b.dataset.i], true); break;
    case "recent": showPlace(LS.get("gm.recent", [])[+b.dataset.i], true); break;
    case "close": goHome(); break;
    case "directions":
      if (state.place && state.place.car) state.mode = "foot"; // all'auto si va a piedi
      startDirections(state.place); break;
    case "fav-toggle": {
      const p = state.place;
      let fav = LS.get("gm.fav", []);
      const i = fav.findIndex((f) => Math.abs(f.lat - p.lat) < 1e-5 && Math.abs(f.lon - p.lon) < 1e-5);
      if (i >= 0) fav.splice(i, 1); else fav.unshift({ name: p.name, sub: p.sub, lon: p.lon, lat: p.lat });
      LS.set("gm.fav", fav.slice(0, 20));
      toast(i >= 0 ? "Rimosso dai salvati" : "Salvato");
      renderSheet();
      break;
    }
    case "share": {
      const p = state.place;
      const url = `${location.origin}${location.pathname}#${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
      if (navigator.share) navigator.share({ title: p.name, text: p.name, url }).catch(() => {});
      else { try { await navigator.clipboard.writeText(url); toast("Link copiato"); } catch { prompt("Copia il link", url); } }
      break;
    }
    case "set-casa": case "set-lavoro": {
      const k = act.slice(4);
      pl[k] = { name: state.place.name, sub: state.place.sub, lon: state.place.lon, lat: state.place.lat };
      LS.set("gm.places", pl);
      toast(`Impostato come ${k === "casa" ? "Casa" : "Lavoro"}`);
      break;
    }
    case "route-close":
      state.stop = null; state.stopDone = false;
      clearRoutes();
      if (state.place) showPlace(state.place, false); else goHome();
      break;
    case "mode":
      state.mode = b.dataset.m; LS.set("gm.mode", state.mode); calcRoutes(); break;
    case "sel-route": selectRoute(+b.dataset.i); break;
    case "retry":
      // riprovo anche ad accendere il GPS (dopo che hai dato il permesso)
      if (!state.me) { if (geoWatch != null) navigator.geolocation.clearWatch(geoWatch); geoWatch = null; geoLowAcc = false; startGeo(); }
      calcRoutes(); break;
    case "pick-origin":
      state.pickOrigin = true;
      searchInput.value = "";
      searchInput.placeholder = "Scegli il punto di partenza";
      searchInput.focus();
      showSuggestions();
      break;
    case "start": startNav(false); break;
    case "sim": startNav(true); break;
    case "stop": stopNav(); break;
    case "voice":
      settings.voice = !settings.voice; saveSettings();
      if (!settings.voice) speechSynthesis && speechSynthesis.cancel();
      $("#voiceBtn").innerHTML = voiceIcon();
      toast(settings.voice ? "Voce attiva" : "Voce disattivata");
      break;
    case "sim-speed":
      if (state.nav) { state.nav.simMult = state.nav.simMult >= 8 ? 1 : state.nav.simMult * 2; b.textContent = "×" + state.nav.simMult; }
      break;
    case "settings": openSettings(); break;
    /* ---- funzioni intelligenti ---- */
    case "cat": openCategory(CATS.find((c) => c.id === b.dataset.c), "near"); break;
    case "car": showCarPlace(); break;
    case "car-here":
      if (state.me) { parkHere(state.me, "", "manual"); renderSheet(); }
      break;
    case "car-forget": LS.set("gm.car", null); drawCar(); toast("Ok, auto ripresa"); goHome(); break;
    case "car-color": settings.carColor = b.dataset.c; saveSettings(); drawCar(); renderSheet(); break;
    case "car-move":
      if (state.me) { const c = LS.get("gm.car", null); parkHere(state.me, c && c.near, "manual", c && c.note); showCarPlace(); }
      break;
    case "when": whenToLeave(); break;
    case "add-via": openViaPicker(); break;
    case "via-remove": state.stop = null; state.stopDone = false; calcRoutes(); break;
    case "park-dest": openCategory(CATS.find((c) => c.id === "parcheggio"), "park"); break;
    case "route-opts": openRouteOptions(); break;
    case "list-close": closeList(); break;
    case "list-pick": pickListItem(+b.dataset.i); break;
    case "nav-via": openViaPicker(); break;
    case "share-eta": shareEta(); break;
  }
});

function goHome() {
  state.view = "home"; state.place = null; state.dest = null; state.origin = null;
  state.stop = null; state.stopDone = false; state.list = null;
  destMarker.remove(); originMarker.remove();
  clearRoutes();
  searchInput.value = ""; $("#searchClear").classList.add("hidden");
  renderSheet();
}
function showPlace(p, fly) {
  if (!p) return;
  state.place = { name: p.name, sub: p.sub || "", lon: p.lon, lat: p.lat, car: !!p.car, link: p.link || "", linkName: p.linkName || "", extra: p.extra || "" };
  state.view = "place";
  clearRoutes();
  originMarker.remove();
  if (p.car) destMarker.remove(); else destMarker.setLngLat([p.lon, p.lat]).addTo(map); // l'auto ha già il suo sticker
  searchInput.value = p.name;
  $("#searchClear").classList.remove("hidden");
  renderSheet();
  if (fly) map.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 15), padding: mapPadding(), duration: 1000 });
}

/* ---------- tocchi sulla mappa ---------- */
let pressTimer = null, pressStart = null;
function dropPin(lngLat) {
  if (state.nav) return;
  const p = { name: "Punto selezionato", sub: `${lngLat.lat.toFixed(5)}, ${lngLat.lng.toFixed(5)}`, lon: lngLat.lng, lat: lngLat.lat };
  showPlace(p, false);
  reverseGeocode(p.lon, p.lat).then((r) => {
    if (r && state.place && state.place.lon === p.lon && state.place.lat === p.lat) {
      state.place.name = r.name; state.place.sub = r.sub;
      searchInput.value = r.name;
      if (state.view === "place") renderSheet();
    }
  });
}
map.on("contextmenu", (e) => dropPin(e.lngLat));
map.on("touchstart", (e) => {
  if (e.originalEvent.touches.length !== 1) { clearTimeout(pressTimer); return; }
  pressStart = e.point;
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => dropPin(e.lngLat), 600);
});
map.on("touchmove", (e) => { if (pressStart && (Math.abs(e.point.x - pressStart.x) > 8 || Math.abs(e.point.y - pressStart.y) > 8)) clearTimeout(pressTimer); });
map.on("touchend", () => clearTimeout(pressTimer));
map.on("touchcancel", () => clearTimeout(pressTimer));
map.on("click", (e) => {
  if (state.nav) return;
  if (map.getLayer("route-alt") && map.queryRenderedFeatures(e.point, { layers: ["route-alt", "route-alt-case"] }).length) return;
  const feats = map.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]])
    .filter((f) => f.layer.type === "symbol" && f.properties && (f.properties.name || f.properties["name:it"]) && f.geometry.type === "Point");
  if (!feats.length) return;
  const f = feats[0];
  const [lon, lat] = f.geometry.coordinates;
  const p = { name: f.properties["name:it"] || f.properties.name, sub: "", lon, lat };
  showPlace(p, false);
  reverseGeocode(lon, lat).then((r) => {
    if (r && state.place && state.place.lon === lon && state.place.lat === lat) {
      state.place.sub = [r.name !== p.name ? r.name : "", r.sub].filter(Boolean).join(", ");
      if (state.view === "place") renderSheet();
    }
  });
});
map.on("mouseenter", "route-alt", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "route-alt", () => (map.getCanvas().style.cursor = ""));
map.on("click", "route-alt", (e) => { if (!state.nav && e.features[0]) selectRoute(e.features[0].properties.idx); });

/* =========================================================
 * Percorsi
 * ======================================================= */
const ORD = ["", "prima", "seconda", "terza", "quarta", "quinta", "sesta", "settima", "ottava", "nona", "decima"];
const DIR_IT = { left: "a sinistra", right: "a destra", "slight left": "leggermente a sinistra", "slight right": "leggermente a destra", "sharp left": "decisamente a sinistra", "sharp right": "decisamente a destra", straight: "dritto", uturn: "inversione a U" };
const sideOf = (mod) => (mod && mod.includes("left") ? "sinistra" : "destra");

function osrmText(s) {
  const m = s.maneuver || {}, mod = m.modifier, type = m.type;
  const road = s.name || s.ref || "";
  const onto = road ? ` su ${road}` : "";
  const into = road ? ` in ${road}` : "";
  const toward = s.destinations ? ` verso ${s.destinations.split(/[,;]/)[0].replace(/^[A-Z0-9]+:\s*/, "")}` : "";
  const turnish = () => {
    if (!mod || mod === "straight") return `Prosegui dritto${onto}`;
    if (mod === "uturn") return "Fai inversione a U";
    if (mod.startsWith("slight")) return `Tieni la ${sideOf(mod)}${onto}`;
    return `Svolta ${DIR_IT[mod]}${into}`;
  };
  switch (type) {
    case "depart": return road ? `Procedi su ${road}` : "Procedi lungo il percorso";
    case "arrive": return mod && (mod.includes("left") || mod.includes("right")) ? `Sei arrivato: la destinazione è sulla ${sideOf(mod)}` : "Sei arrivato a destinazione";
    case "roundabout": case "rotary":
      return m.exit ? `Alla rotonda prendi la ${ORD[m.exit] || m.exit + "ª"} uscita${onto}` : `Entra nella rotonda${onto}`;
    case "roundabout turn": return turnish();
    case "exit roundabout": case "exit rotary": return `Esci dalla rotonda${onto}`;
    case "merge": return `Immettiti ${mod && mod.includes("left") ? "a sinistra" : "a destra"}${onto}`;
    case "on ramp": return `Prendi la rampa${mod ? " sulla " + sideOf(mod) : ""}${toward || onto}`;
    case "off ramp": return `Prendi l'uscita${s.exits ? " " + s.exits.split(";")[0] : ""}${toward || onto}`;
    case "fork": return `Al bivio tieni la ${sideOf(mod)}${toward || onto}`;
    case "end of road": return `Alla fine della strada svolta ${sideOf(mod) === "sinistra" ? "a sinistra" : "a destra"}${into}`;
    case "new name": return road ? `Prosegui su ${road}` : "Prosegui dritto";
    default: return turnish();
  }
}
function cumDist(coords) {
  const c = [0];
  for (let i = 1; i < coords.length; i++) c.push(c[i - 1] + haversine(coords[i - 1], coords[i]));
  return c;
}
function viaOf(steps, total) {
  const byName = {};
  steps.forEach((s, i) => {
    const len = (steps[i + 1] ? steps[i + 1].startDist : total) - s.startDist;
    const n = s.road;
    if (n) byName[n] = (byName[n] || 0) + len;
  });
  return Object.entries(byName).sort((a, b) => b[1] - a[1]).slice(0, 2).map((x) => x[0]).join(" e ");
}
// fattore di traffico stimato in base a giorno e ora (quando manca il traffico in tempo reale)
function trafficFactor(d = new Date()) {
  const h = d.getHours() + d.getMinutes() / 60, wd = d.getDay();
  const weekend = wd === 0 || wd === 6;
  if (h < 6 || h >= 22) return 1.0;
  if (weekend) return h >= 10 && h < 20 ? 1.08 : 1.02;
  if ((h >= 7 && h < 9.5) || (h >= 17 && h < 19.5)) return 1.3;
  if (h >= 12 && h < 14.5) return 1.14;
  if (h >= 9.5 && h < 17) return 1.1;
  return 1.05;
}
function normOsrm(r, mode) {
  const coords = r.geometry.coordinates;
  const cum = cumDist(coords);
  const total = cum[cum.length - 1];
  const nLegs = r.legs.length;
  const raw = r.legs.flatMap((l, li) => l.steps.map((s) => ({ ...s, _leg: li })));
  const scale = r.distance ? total / r.distance : 1;
  let d = 0, t = 0;
  const steps = raw.map((s) => {
    const m = s.maneuver || {};
    // con una tappa: l'arrivo intermedio non è la destinazione
    const midArrive = m.type === "arrive" && s._leg < nLegs - 1;
    const silent = midArrive || m.type === "new name" || m.type === "notification" || (m.type === "continue" && (!m.modifier || m.modifier === "straight")) || m.type === "depart";
    const st = { startDist: d * scale, startTime: t, type: midArrive ? "notification" : m.type, modifier: m.modifier, exit: m.exit, road: s.name || s.ref || "", text: midArrive ? "Tappa raggiunta" : osrmText(s), silent };
    d += s.distance; t += s.duration;
    return st;
  });
  const factor = mode === "car" ? trafficFactor() : 1;
  return { coords, cum, distance: total, rawDuration: t || r.duration, factor, duration: (t || r.duration) * factor, baseDuration: t || r.duration,
    steps, traffic: [], live: false, source: "osrm", via: viaOf(steps, total) };
}
const OSRM_HOSTS = {
  car: ["https://routing.openstreetmap.de/routed-car/route/v1/driving/", "https://router.project-osrm.org/route/v1/driving/"],
  bike: ["https://routing.openstreetmap.de/routed-bike/route/v1/driving/"],
  foot: ["https://routing.openstreetmap.de/routed-foot/route/v1/driving/"],
};
async function osrmRoutes(a, b, mode, via, noExclude) {
  let lastErr;
  const pts = [a, ...(via ? [via] : []), b].map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(";");
  const ex = mode === "car" && !noExclude ? [settings.avoidTolls && "toll", settings.avoidMotorways && "motorway", settings.avoidFerries && "ferry"].filter(Boolean) : [];
  for (const host of OSRM_HOSTS[mode]) {
    try {
      const j = await fetchJSON(`${host}${pts}?overview=full&geometries=geojson&steps=true&alternatives=${via ? "false" : "true"}${ex.length ? "&exclude=" + ex.join(",") : ""}`, { timeout: 15000 });
      if (j.code !== "Ok" || !j.routes || !j.routes.length) throw new Error(j.code === "NoRoute" ? "Nessun percorso trovato tra questi due punti" : j.message || j.code);
      return j.routes.slice(0, 3).map((r) => normOsrm(r, mode));
    } catch (e) { lastErr = e; console.warn("OSRM", host, e); }
  }
  // se il servizio non accetta "evita pedaggi/autostrade", riprovo senza
  if (ex.length) { toast("Opzioni «evita» non disponibili per questo percorso", 3500); return osrmRoutes(a, b, mode, via, true); }
  throw lastErr;
}
const TT_MAN = {
  ARRIVE: ["arrive"], ARRIVE_LEFT: ["arrive", "left"], ARRIVE_RIGHT: ["arrive", "right"], DEPART: ["depart"],
  STRAIGHT: ["continue", "straight"], FOLLOW: ["continue", "straight"],
  KEEP_RIGHT: ["fork", "slight right"], KEEP_LEFT: ["fork", "slight left"],
  BEAR_RIGHT: ["turn", "slight right"], BEAR_LEFT: ["turn", "slight left"],
  TURN_RIGHT: ["turn", "right"], TURN_LEFT: ["turn", "left"],
  SHARP_RIGHT: ["turn", "sharp right"], SHARP_LEFT: ["turn", "sharp left"],
  MAKE_UTURN: ["turn", "uturn"], TRY_MAKE_UTURN: ["turn", "uturn"],
  ENTER_MOTORWAY: ["on ramp", "slight right"], ENTER_FREEWAY: ["on ramp", "slight right"], ENTER_HIGHWAY: ["on ramp", "slight right"], ENTRANCE_RAMP: ["on ramp", "slight right"],
  TAKE_EXIT: ["off ramp", "slight right"], MOTORWAY_EXIT_LEFT: ["off ramp", "slight left"], MOTORWAY_EXIT_RIGHT: ["off ramp", "slight right"],
  ROUNDABOUT_CROSS: ["roundabout", "straight"], ROUNDABOUT_RIGHT: ["roundabout", "right"], ROUNDABOUT_LEFT: ["roundabout", "left"], ROUNDABOUT_BACK: ["roundabout", "uturn"],
  SWITCH_PARALLEL_ROAD: ["fork", "slight right"], SWITCH_MAIN_ROAD: ["fork", "slight left"], TAKE_FERRY: ["notification"],
  WAYPOINT_LEFT: ["notification"], WAYPOINT_RIGHT: ["notification"], WAYPOINT_REACHED: ["notification"],
};
// un po' di traffico = giallo, tanto traffico = rosso, strada chiusa = rosso scuro
const TRAFFIC_COLORS = { 1: "#fbbc04", 2: "#fbbc04", 3: "#ea4335", 4: "#a50e0e" };
function normTomTom(r) {
  const coords = r.legs.flatMap((l) => l.points.map((p) => [p.longitude, p.latitude]));
  const cum = cumDist(coords);
  const total = cum[cum.length - 1];
  const sum = r.summary;
  const scale = sum.lengthInMeters ? total / sum.lengthInMeters : 1;
  const ins = (r.guidance && r.guidance.instructions) || [];
  const steps = ins.map((x) => {
    const [type, modifier] = TT_MAN[x.maneuver] || ["turn", undefined];
    return { startDist: (x.routeOffsetInMeters || 0) * scale, startTime: x.travelTimeInSeconds || 0, type, modifier, exit: x.roundaboutExitNumber,
      road: x.street || (x.roadNumbers || [])[0] || "", text: x.message || x.combinedMessage || "", silent: type === "depart" || type === "notification" || (type === "continue") };
  });
  const traffic = (r.sections || []).filter((s) => s.sectionType === "TRAFFIC").map((s) => ({
    from: s.startPointIndex, to: s.endPointIndex,
    level: s.simpleCategory === "ROAD_CLOSURE" ? 4 : clamp(s.magnitudeOfDelay || 1, 1, 4),
  }));
  // tratti a pedaggio, gallerie e corsie (per costo del viaggio, modalità notte e frecce delle corsie)
  const secs = (t) => (r.sections || []).filter((s) => s.sectionType === t);
  const tolls = secs("TOLL_ROAD").map((s) => ({ from: s.startPointIndex, to: s.endPointIndex, m: (cum[s.endPointIndex] || 0) - (cum[s.startPointIndex] || 0) }));
  const tunnels = secs("TUNNEL").map((s) => ({ a: cum[s.startPointIndex] || 0, b: cum[s.endPointIndex] || 0 }));
  const lanes = secs("LANES").filter((s) => Array.isArray(s.lanes) && s.lanes.length > 1)
    .map((s) => ({ a: cum[s.startPointIndex] || 0, b: cum[s.endPointIndex] || 0, lanes: s.lanes.map((l) => ({ d: l.directions || [], f: l.follow || null })) }));
  return { coords, cum, distance: total, rawDuration: sum.travelTimeInSeconds, factor: 1, duration: sum.travelTimeInSeconds,
    baseDuration: sum.noTrafficTravelTimeInSeconds || sum.travelTimeInSeconds - (sum.trafficDelayInSeconds || 0),
    steps, traffic, tolls, tollM: tolls.reduce((a, t) => a + t.m, 0), tunnels, lanes, live: true, source: "tomtom", via: viaOf(steps, total) };
}
let ttLanes = !(Date.now() - (LS.get("gm.noLanes", 0) || 0) < 7 * 86400000);
// cosa evitare nei percorsi in auto (impostazioni)
function avoidList() {
  return [settings.avoidTolls && "tollRoads", settings.avoidMotorways && "motorways", settings.avoidFerries && "ferries"].filter(Boolean);
}
// opt.via = tappa [lon, lat]; opt.summary = solo tempi (per "Quando partire" e Casa/Lavoro); opt.departAt = orario di partenza
async function tomtomRoutes(a, b, key, opt = {}) {
  const pts = [a, ...(opt.via ? [opt.via] : []), b].map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(":");
  const avoid = avoidList().map((x) => `&avoid=${x}`).join("");
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${pts}/json` +
    `?key=${encodeURIComponent(key)}&traffic=true&travelMode=car&routeType=fastest&language=it-IT${avoid}` +
    `&maxAlternatives=${opt.via || opt.summary ? 0 : 2}` +
    (opt.summary
      ? `&routeRepresentation=summaryOnly&departAt=${encodeURIComponent(opt.departAt || "now")}`
      : `&instructionsType=text&sectionType=traffic&sectionType=tollRoad&sectionType=tunnel${ttLanes ? "&sectionType=lanes" : ""}&computeTravelTimeFor=all&routeRepresentation=polyline`);
  let j;
  try { j = await fetchJSON(url, { timeout: 15000 }); }
  catch (e) {
    // le corsie richiedono la guida "estesa": se la chiave non la include riprovo senza
    if (!opt.summary && ttLanes && /HTTP 4/.test(String(e && e.message))) { ttLanes = false; LS.set("gm.noLanes", Date.now()); return tomtomRoutes(a, b, key, opt); }
    throw e;
  }
  if (!j.routes || !j.routes.length) throw new Error("Nessun percorso");
  return opt.summary ? j.routes.map((r) => r.summary) : j.routes.map(normTomTom);
}
async function getRoutes(a, b, mode) {
  if (mode === "transit") return transitRoutes(a, b);
  const key = ttKey();
  const via = state.stop && !state.stopDone ? [state.stop.lon, state.stop.lat] : null;
  if (key && mode === "car") {
    try { return await tomtomRoutes(a, b, key, { via }); } catch (e) { console.warn("TomTom", e); }
  }
  return await osrmRoutes(a, b, mode, via);
}

function startDirections(p) {
  state.dest = { name: p.name, sub: p.sub, lon: p.lon, lat: p.lat };
  state.stop = null; state.stopDone = false; state.wxTip = "";
  state.view = "route";
  startGeo();
  calcRoutes();
}
let routeSeq = 0;
async function calcRoutes() {
  const d = state.dest;
  if (!d) return;
  state.view = "route";
  destMarker.setLngLat([d.lon, d.lat]).addTo(map);
  const from = state.origin ? [state.origin.lon, state.origin.lat] : state.me ? [state.me.lon, state.me.lat] : null;
  if (state.origin) originMarker.setLngLat(from).addTo(map); else originMarker.remove();
  state.routes = []; state.routeErr = null; drawRoutes();
  if (!from) {
    state.loadingRoutes = false;
    state.routeErr = geoErrCode === 1 ? "Posizione bloccata per questo sito." : "Sto cercando la tua posizione… Se non arriva, attiva il GPS oppure tocca «Scegli la partenza».";
    renderSheet();
    // riprova appena arriva la posizione
    const seq = ++routeSeq;
    const wait = setInterval(() => { if (seq !== routeSeq || state.view !== "route") return clearInterval(wait); if (state.me) { clearInterval(wait); calcRoutes(); } }, 1000);
    return;
  }
  state.loadingRoutes = true; renderSheet();
  const seq = ++routeSeq;
  try {
    const routes = await getRoutes(from, [d.lon, d.lat], state.mode);
    if (seq !== routeSeq) return;
    state.routes = routes; state.sel = 0;
    state.loadingRoutes = false;
    renderSheet();
    drawRoutes();
    fitRoute(routes[0]);
  } catch (e) {
    if (seq !== routeSeq) return;
    state.loadingRoutes = false;
    state.routeErr = e.name === "AbortError" ? "Il servizio percorsi non risponde. Riprova." : e.message && !e.message.startsWith("HTTP") && e.message !== "Failed to fetch" ? e.message : "Impossibile calcolare il percorso: controlla la connessione.";
    renderSheet();
  }
}
function fitRoute(r) {
  const b = new maplibregl.LngLatBounds();
  r.coords.forEach((c) => b.extend(c));
  requestAnimationFrame(() => { map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); map.fitBounds(b, { padding: mapPadding(), duration: 900, bearing: 0, pitch: 0, maxZoom: 17 }); });
}
function selectRoute(i) {
  state.sel = i;
  renderSheet();
  drawRoutes();
}
function clearRoutes() {
  routeSeq++;
  state.routes = []; state.routeErr = null; state.loadingRoutes = false;
  drawRoutes();
}
function trafficFC(r, fromIdx = 0) {
  return {
    type: "FeatureCollection",
    features: (r.traffic || []).filter((t) => t.to > fromIdx).map((t) => ({
      type: "Feature", properties: { color: TRAFFIC_COLORS[t.level] || TRAFFIC_COLORS[1] },
      geometry: { type: "LineString", coordinates: r.coords.slice(Math.max(t.from, fromIdx), t.to + 1) },
    })).filter((f) => f.geometry.coordinates.length > 1),
  };
}
function lineFC(coords) {
  return coords.length > 1 ? { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }] } : EMPTY_FC;
}
function drawRoutes() {
  if (!map.getSource("route")) return;
  // mezzi pubblici: disegno le singole tratte colorate al posto della linea blu
  if (!state.nav && state.mode === "transit" && state.routes.length && state.routes[0].transit) {
    map.getSource("route").setData(EMPTY_FC); map.getSource("routes-alt").setData(EMPTY_FC); map.getSource("route-traffic").setData(EMPTY_FC);
    drawTransitLegs(); return;
  }
  drawTransitLegs();
  if (state.nav) {
    const nv = state.nav, r = nv.route;
    const rest = nv.snapPt ? [nv.snapPt, ...r.coords.slice(nv.idx + 1)] : r.coords;
    map.getSource("route").setData(lineFC(rest));
    map.getSource("routes-alt").setData(EMPTY_FC);
    map.getSource("route-traffic").setData(trafficFC(r, nv.idx));
    return;
  }
  const rs = state.routes;
  const sel = rs[state.sel];
  map.getSource("route").setData(sel ? lineFC(sel.coords) : EMPTY_FC);
  map.getSource("route-traffic").setData(sel ? trafficFC(sel) : EMPTY_FC);
  map.getSource("routes-alt").setData({
    type: "FeatureCollection",
    features: rs.map((r, i) => ({ type: "Feature", properties: { idx: i }, geometry: { type: "LineString", coordinates: r.coords } })).filter((_, i) => i !== state.sel),
  });
}

/* =========================================================
 * Navigazione
 * ======================================================= */
// coordinate locali in metri attorno a una latitudine
function snapToRoute(r, p, hint) {
  const c = r.coords;
  const kx = Math.cos(toRad(p[1])) * 111320, ky = 110574;
  const search = (lo, hi) => {
    let best = { d2: Infinity };
    for (let i = Math.max(0, lo); i < Math.min(c.length - 1, hi); i++) {
      const ax = (c[i][0] - p[0]) * kx, ay = (c[i][1] - p[1]) * ky;
      const bx = (c[i + 1][0] - p[0]) * kx, by = (c[i + 1][1] - p[1]) * ky;
      const dx = bx - ax, dy = by - ay;
      const L = dx * dx + dy * dy;
      let t = L ? -(ax * dx + ay * dy) / L : 0;
      t = clamp(t, 0, 1);
      const x = ax + t * dx, y = ay + t * dy;
      const d2 = x * x + y * y;
      if (d2 < best.d2) best = { d2, i, t };
    }
    return best;
  };
  let best = hint != null ? search(hint - 5, hint + 400) : { d2: Infinity };
  if (best.d2 > 80 * 80) { const all = search(0, c.length); if (all.d2 < best.d2) best = all; }
  if (best.i == null) return null;
  const i = best.i, t = best.t;
  const pt = [c[i][0] + (c[i + 1][0] - c[i][0]) * t, c[i][1] + (c[i + 1][1] - c[i][1]) * t];
  return { idx: i, t, point: pt, dist: Math.sqrt(best.d2), along: r.cum[i] + (r.cum[i + 1] - r.cum[i]) * t };
}
function pointAtAlong(r, along) {
  const c = r.coords, cum = r.cum;
  if (along <= 0) return { pt: c[0], idx: 0 };
  if (along >= cum[cum.length - 1]) return { pt: c[c.length - 1], idx: c.length - 2 };
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= along) lo = m; else hi = m; }
  const seg = cum[hi] - cum[lo] || 1, t = (along - cum[lo]) / seg;
  return { pt: [c[lo][0] + (c[hi][0] - c[lo][0]) * t, c[lo][1] + (c[hi][1] - c[lo][1]) * t], idx: lo };
}
function timeAtAlong(r, along) {
  const s = r.steps;
  if (!s.length) return (along / r.distance) * r.rawDuration;
  let i = 0;
  while (i + 1 < s.length && s[i + 1].startDist <= along) i++;
  const nextD = s[i + 1] ? s[i + 1].startDist : r.distance;
  const nextT = s[i + 1] ? s[i + 1].startTime : r.rawDuration;
  const f = nextD > s[i].startDist ? (along - s[i].startDist) / (nextD - s[i].startDist) : 0;
  return s[i].startTime + clamp(f, 0, 1) * (nextT - s[i].startTime);
}
function remainingTime(r, along) { return Math.max(0, (r.rawDuration - timeAtAlong(r, along)) * r.factor); }

/* ---------- frecce delle manovre ---------- */
function arrowSVG(st) {
  if (!st) return "";
  const head = (d) => `<path d="${d}" stroke-width="3.2"/>`;
  if (st.type === "arrive") return `<svg viewBox="0 0 48 48"><path d="M14 43V7" stroke-width="3.4"/><path d="M14 8h20l-5 7 5 7H14z" fill="currentColor"/></svg>`;
  const mod = st.modifier || "straight";
  const mirror = mod.includes("left") ? ` transform="translate(48 0) scale(-1 1)"` : "";
  if (st.type === "roundabout" || st.type === "rotary") {
    const exitAng = { straight: 0, "slight right": 45, right: 90, "sharp right": 135, uturn: 180, "slight left": -45, left: -90, "sharp left": -135 }[mod] ?? 0;
    return `<svg viewBox="0 0 48 48"><circle cx="24" cy="22" r="8" stroke-width="3.2"/><path d="M24 44V30" stroke-width="3.4"/><g transform="rotate(${exitAng} 24 22)"><path d="M24 14V4" stroke-width="3.4"/><path d="M18 9l6-6 6 6" stroke-width="3.2"/></g></svg>`;
  }
  let d;
  switch (mod) {
    case "uturn": d = `<path d="M30 44V20a8 8 0 0 0-16 0v14"/>${head("M8 28l6 7 6-7")}`; break;
    case "right": case "left": d = `<path d="M17 44V26a8 8 0 0 1 8-8h14"/>${head("M33 11l7 7-7 7")}`; break;
    case "slight right": case "slight left": d = `<path d="M18 44V28l16-16"/>${head("M24 11h11v11")}`; break;
    case "sharp right": case "sharp left": d = `<path d="M18 44V14l16 18"/>${head("M35 21v12H23")}`; break;
    default: d = `<path d="M24 44V6"/>${head("M14 16l10-10 10 10")}`;
  }
  return `<svg viewBox="0 0 48 48"><g${mirror} stroke-width="3.4">${d}</g></svg>`;
}

/* ---------- voce ---------- */
let itVoice = null;
function pickVoice() {
  if (!("speechSynthesis" in window)) return;
  const vs = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith("it"));
  itVoice = vs.find((v) => /premium|enhanced|natural|google/i.test(v.name)) || vs[0] || null;
}
if ("speechSynthesis" in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function speak(text, urgent = true) {
  if (!settings.voice || !("speechSynthesis" in window) || !text) return;
  if (urgent) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "it-IT";
  if (itVoice) u.voice = itVoice;
  u.rate = 1.02;
  speechSynthesis.speak(u);
}

/* ---------- schermo sempre acceso ---------- */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && "wakeLock" in navigator) { wakeLock = await navigator.wakeLock.request("screen"); }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (state.nav && document.visibilityState === "visible") keepAwake(true); });

function startNav(sim) {
  const r = state.routes[state.sel];
  if (!r) return;
  state.nav = {
    route: r, idx: 0, along: 0, snapPt: null, offCount: 0, lastReroute: 0, lastFaster: Date.now(),
    announced: {}, alerted: {}, sim, simAlong: 0, simMult: 1, simTimer: null, arrived: false,
    curStep: -1, heading: null, lastCamFetch: null, lastPos: null,
  };
  state.view = "nav";
  state.follow = true;
  document.body.classList.add("navigating");
  $("#navBanner").classList.remove("hidden");
  $("#speedBubble").classList.remove("hidden");
  $("#recenterBtn").classList.add("hidden");
  closeSearch();
  setMeLook(true);
  originMarker.remove();
  renderSheet();
  drawRoutes();
  keepAwake(true);
  const first = r.steps.find((s) => !s.silent && s.startDist > 1) || r.steps[r.steps.length - 1];
  speak(`${sim ? "Simulazione avviata. " : "Partiamo. "}${r.steps[0] && r.steps[0].type === "depart" ? r.steps[0].text + ". " : ""}${first && first.startDist > 30 ? "Tra " + voiceDist(first.startDist) + ", " + first.text.charAt(0).toLowerCase() + first.text.slice(1) : first ? first.text : ""}`);
  if (first) state.nav.announced[r.steps.indexOf(first) + ":far"] = true;
  if (state.wxTip && !sim) speak(state.wxTip, false);
  if (sim) startSim();
  else if (state.me) navUpdate(state.me);
  else { $("#navDist").textContent = "GPS…"; $("#navStreet").textContent = "In attesa della posizione"; startGeo(); }
  refreshNavAlerts();
  navExtras(true);
}
function stopNav() {
  const nv = state.nav;
  setTimeout(() => navExtras(false), 0);
  if (nv && nv.simTimer) clearInterval(nv.simTimer);
  // fermi la guida prima di arrivare: se eri in auto e ti sei fermato, ricordo dove
  if (nv && !nv.sim && !nv.arrived && state.mode === "car") parkHere(nv.lastPos || state.me, state.dest && state.dest.name, "stop");
  state.nav = null;
  keepAwake(false);
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  document.body.classList.remove("navigating");
  $("#navBanner").classList.add("hidden");
  $("#speedBubble").classList.add("hidden");
  $("#speedBubble").classList.remove("over");
  speedLimitReset();
  navLanesEl.classList.add("hidden");
  if (state.inTunnel) { state.inTunnel = false; refreshStyle(); }
  $("#recenterBtn").classList.add("hidden");
  $("#navAlert").classList.add("hidden");
  setMeLook(false);
  if (state.me) placeMe(state.me.lon, state.me.lat, state.me.heading); else { meMarker.remove(); meOnMap = false; }
  map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, zoom: Math.min(map.getZoom(), 15), duration: 700 });
  const dest = state.dest;
  state.routes = [];
  drawRoutes();
  if (dest) showPlace(dest, false); else goHome();
}

function startSim() {
  const nv = state.nav;
  let last = performance.now();
  nv.simTimer = setInterval(() => {
    if (!state.nav || state.nav !== nv) return;
    const now = performance.now(), dt = (now - last) / 1000; last = now;
    const r = nv.route;
    // velocità del tratto attuale ricavata dai tempi del percorso
    const s = r.steps;
    let i = 0;
    while (i + 1 < s.length && s[i + 1].startDist <= nv.simAlong) i++;
    const segD = (s[i + 1] ? s[i + 1].startDist : r.distance) - (s[i] ? s[i].startDist : 0);
    const segT = (s[i + 1] ? s[i + 1].startTime : r.rawDuration) - (s[i] ? s[i].startTime : 0);
    const v = clamp(segT > 0 ? segD / segT : 13, 1.2, 36);
    nv.simAlong = Math.min(r.distance, nv.simAlong + v * dt * nv.simMult);
    const { pt, idx } = pointAtAlong(r, nv.simAlong);
    const b = bearing(r.coords[idx], r.coords[Math.min(idx + 1, r.coords.length - 1)]);
    navUpdate({ lon: pt[0], lat: pt[1], acc: 5, speed: v, heading: b, t: Date.now(), sim: true });
  }, 1000);
}

function stepThresholds(speed) {
  const v = speed || (state.mode === "car" ? 13 : state.mode === "bike" ? 5 : 1.4);
  if (state.mode === "foot") return { far: 150, near: 40, now: 12 };
  if (state.mode === "bike") return { far: 250, near: 80, now: 20 };
  if (v > 22) return { far: 1500, near: 450, now: Math.max(40, v * 4) };
  if (v > 14) return { far: 700, near: 220, now: Math.max(30, v * 3.5) };
  return { far: 350, near: 110, now: Math.max(25, v * 3) };
}
function lcFirst(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }

function navUpdate(pos) {
  const nv = state.nav;
  if (!nv || nv.arrived) return;
  const r = nv.route;
  const here = [pos.lon, pos.lat];
  if (state.stop && !state.stopDone && haversine(here, [state.stop.lon, state.stop.lat]) < (state.mode === "car" ? 60 : 25)) {
    state.stopDone = true;
    speak(`Hai raggiunto la tappa: ${state.stop.name}. Quando riparti ti porto a ${state.dest.name}.`);
    toast(`Tappa raggiunta: ${state.stop.name}`);
  }
  const snap = snapToRoute(r, here, nv.idx);
  if (!snap) return;
  const offLimit = state.mode === "foot" ? 35 : Math.max(45, Math.min(120, (pos.acc || 20) * 1.5));
  if (snap.dist > offLimit && !pos.sim) {
    nv.offCount++;
    if (nv.offCount >= 3 && Date.now() - nv.lastReroute > 8000 && !nv.rerouting) reroute(pos);
  } else {
    nv.offCount = 0;
    // non torno indietro di molto lungo il percorso (evita salti all'indietro per GPS impreciso)
    if (snap.along >= nv.along - 40 || snap.dist < 15) { nv.idx = snap.idx; nv.along = snap.along; nv.snapPt = snap.point; }
  }
  const onRoute = nv.offCount === 0 && snap.dist <= offLimit;
  const shown = onRoute && snap.dist < 35 ? nv.snapPt || snap.point : here;
  const segB = bearing(r.coords[nv.idx], r.coords[Math.min(nv.idx + 1, r.coords.length - 1)]);
  let heading = onRoute ? segB : pos.heading != null ? pos.heading : nv.heading;
  if (heading == null) heading = segB;
  // ammorbidisco la rotazione
  if (nv.heading != null) {
    let diff = ((heading - nv.heading + 540) % 360) - 180;
    heading = (nv.heading + diff * (Math.abs(diff) > 60 ? 1 : 0.6) + 360) % 360;
  }
  nv.heading = heading;
  nv.lastPos = pos;
  placeMe(shown[0], shown[1], heading);
  drawRoutes();

  const remaining = Math.max(0, r.distance - nv.along);
  const arriveR = state.mode === "car" ? 30 : 15;
  if (remaining < arriveR || (haversine(here, [state.dest.lon, state.dest.lat]) < arriveR && nv.along > r.distance * 0.5)) { arrive(); return; }

  // prossima manovra
  let k = r.steps.findIndex((s, i) => i > 0 && !s.silent && s.startDist > nv.along + 3);
  if (k < 0) k = r.steps.length - 1;
  const st = r.steps[k];
  const dNext = Math.max(0, st.startDist - nv.along);
  $("#navArrow").innerHTML = arrowSVG(st);
  $("#navDist").textContent = fmtDist(dNext);
  $("#navStreet").textContent = st.text;
  // "Poi" se la manovra successiva è vicina
  const k2 = r.steps.findIndex((s, i) => i > k && !s.silent);
  const then = $("#navThen");
  if (k2 > 0 && r.steps[k2].startDist - st.startDist < 250 && st.type !== "arrive") {
    then.innerHTML = `Poi ${arrowSVG(r.steps[k2])}`;
    then.classList.remove("hidden");
  } else then.classList.add("hidden");

  // annunci vocali
  if (nv.curStep !== k) {
    if (nv.curStep >= 0 && dNext > 2000 && state.mode === "car") speak(`Prosegui per ${voiceDist(dNext)}`);
    nv.curStep = k;
  }
  const th = stepThresholds(pos.speed);
  const key = (lvl) => `${k}:${lvl}`;
  const nextClose = k2 > 0 && r.steps[k2].startDist - st.startDist < 120 ? `, poi ${lcFirst(r.steps[k2].text)}` : "";
  if (dNext <= th.now) {
    if (!nv.announced[key("now")]) { nv.announced[key("now")] = nv.announced[key("near")] = nv.announced[key("far")] = true; speak(st.type === "arrive" ? st.text : st.text + nextClose); }
  } else if (dNext <= th.near) {
    if (!nv.announced[key("near")]) { nv.announced[key("near")] = nv.announced[key("far")] = true; speak(st.type === "arrive" ? `La destinazione è tra ${voiceDist(dNext)}` : `Tra ${voiceDist(dNext)}, ${lcFirst(st.text)}${nextClose}`); }
  } else if (dNext <= th.far) {
    if (!nv.announced[key("far")]) { nv.announced[key("far")] = true; speak(st.type === "arrive" ? `La destinazione è tra ${voiceDist(dNext)}` : `Tra ${voiceDist(dNext)}, ${lcFirst(st.text)}`); }
  }

  // tempo e arrivo
  const remT = remainingTime(r, nv.along);
  const eb = $("#etaBig"), es = $("#etaSub");
  if (eb) eb.textContent = fmtDur(remT);
  if (es) es.textContent = `${fmtDist(remaining)} · arrivo ${fmtClock(new Date(Date.now() + remT * 1000))}`;
  const sp = pos.speed != null ? Math.round(pos.speed * 3.6) : 0;
  $("#speedVal").textContent = sp;
  speedLimitUpdate(pos);
  navLanes(nv);
  const inT = !pos.sim && (r.tunnels || []).some((t) => t.b - t.a > 300 && nv.along >= t.a - 20 && nv.along <= t.b);
  if (inT !== !!state.inTunnel) { state.inTunnel = inT; refreshStyle(); }

  // telecamera che segue
  if (state.follow) {
    const v = pos.speed || 0;
    const zoom = state.mode === "foot" ? 18 : v > 25 ? 15.3 : v > 16 ? 16 : v > 8 ? 16.7 : 17.3;
    map.easeTo({ center: shown, bearing: heading, pitch: 55, zoom, duration: 950, easing: (t) => t,
      padding: { top: Math.round(window.innerHeight * 0.38), bottom: sheetH() + 20, left: 0, right: 0 } });
  }
  navAlerts(here);
  // autovelox: aggiorno ogni ~10 km
  if (settings.cameras && (!nv.lastCamFetch || haversine(nv.lastCamFetch, here) > 10000)) { nv.lastCamFetch = here; loadCameras(here); }
  // pericoli e strade chiuse lungo il percorso
  navIncidents(here);
  // maltempo più avanti sul percorso
  try { rwxNav(nv); } catch {}
  // ZTL della zona in cui stai guidando
  if (state.mode === "car" && !ZTL.busy && (!ZTL.center || haversine(ZTL.center, here) > 8000)) loadZTL(here);
  // traffico in tempo reale: cerco un percorso più veloce ogni 4 minuti
  if (r.live && !pos.sim && Date.now() - nv.lastFaster > 240000 && !nv.rerouting) { nv.lastFaster = Date.now(); checkFaster(here, remT); }
}
async function reroute(pos) {
  const nv = state.nav;
  nv.rerouting = true; nv.lastReroute = Date.now();
  speak("Ricalcolo del percorso");
  $("#navStreet").textContent = "Ricalcolo del percorso…";
  try {
    const rs = await getRoutes([pos.lon, pos.lat], [state.dest.lon, state.dest.lat], state.mode);
    if (state.nav !== nv) return;
    setNavRoute(rs[0]);
  } catch (e) { toast("Ricalcolo non riuscito, riprovo"); }
  finally { nv.rerouting = false; nv.lastReroute = Date.now(); }
}
async function checkFaster(here, remT) {
  const nv = state.nav;
  try {
    const rs = await getRoutes(here, [state.dest.lon, state.dest.lat], state.mode);
    if (state.nav !== nv || !rs[0]) return;
    const saved = remT - rs[0].duration;
    if (saved > 120) {
      setNavRoute(rs[0]);
      speak(`Ho trovato un percorso più veloce. Risparmi ${Math.round(saved / 60)} minuti.`);
      toast(`Percorso più veloce: −${fmtDur(saved)}`);
    }
  } catch {}
}
function setNavRoute(r) {
  const nv = state.nav;
  nv.route = r; nv.idx = 0; nv.along = 0; nv.snapPt = null; nv.offCount = 0; nv.announced = {}; nv.curStep = -1; nv.simAlong = 0;
  state.routes = [r]; state.sel = 0;
  drawRoutes();
  if (nv.lastPos && !nv.sim) navUpdate(nv.lastPos);
}
function arrive() {
  const nv = state.nav;
  nv.arrived = true;
  if (nv.simTimer) clearInterval(nv.simTimer);
  speak("Sei arrivato a destinazione");
  // salvo da solo dove resta l'auto
  state.carSaved = false;
  if (!nv.sim && state.mode === "car") state.carSaved = parkHere(nv.lastPos || state.me, state.dest.name, "arrive");
  $("#navArrow").innerHTML = arrowSVG({ type: "arrive" });
  $("#navDist").textContent = "Arrivato";
  $("#navStreet").textContent = state.dest.name;
  $("#navThen").classList.add("hidden");
  state.view = "arrived";
  renderSheet();
  map.getSource("route") && map.getSource("route").setData(EMPTY_FC);
  map.getSource("route-traffic") && map.getSource("route-traffic").setData(EMPTY_FC);
}
function recenter() {
  state.follow = true;
  $("#recenterBtn").classList.add("hidden");
  if (state.nav && state.nav.lastPos) navUpdate(state.nav.lastPos);
}
$("#recenterBtn").onclick = recenter;
map.on("dragstart", (e) => {
  if (state.nav && e.originalEvent) { state.follow = false; $("#recenterBtn").classList.remove("hidden"); }
});
map.on("zoomstart", (e) => {
  if (state.nav && e.originalEvent) { state.follow = false; $("#recenterBtn").classList.remove("hidden"); }
});

/* =========================================================
 * Segnalazioni (stile Waze) e autovelox
 * ======================================================= */
const REP = {
  traffico: { label: "Traffico", e: "🚗", c: "#e8710a", ttl: 60, say: "traffico" },
  polizia: { label: "Polizia", e: "👮", c: "#1a73e8", ttl: 90, say: "polizia" },
  incidente: { label: "Incidente", e: "💥", c: "#d93025", ttl: 120, say: "incidente" },
  pericolo: { label: "Pericolo", e: "⚠️", c: "#f9ab00", ttl: 120, say: "pericolo" },
  lavori: { label: "Lavori", e: "🚧", c: "#f57c00", ttl: 60 * 24 * 3, say: "lavori in corso" },
  autovelox: { label: "Autovelox", e: "📷", c: "#5f6368", ttl: 60 * 24 * 2, say: "autovelox mobile" },
  chiusa: { label: "Strada chiusa", e: "⛔", c: "#8b0000", ttl: 60 * 12, say: "strada chiusa" },
  meteo: { label: "Meteo", e: "🌧️", c: "#4285f4", ttl: 180, say: "maltempo" },
  ostacolo: { label: "Ostacolo", e: "🪨", c: "#795548", ttl: 120, say: "oggetto sulla strada" },
};
const Reports = {
  list: [], shared: false, fs: null, markers: new Map(),
  api: null,
  async init() {
    const api = window.GIRO_MAPPE && window.GIRO_MAPPE.api;
    if (api) {
      this.api = api.replace(/\/$/, "");
      const ok = await this.pull();
      if (ok) {
        this.shared = true;
        setInterval(() => { if (!document.hidden) this.pull(); }, 30000);
        document.addEventListener("visibilitychange", () => { if (!document.hidden) this.pull(); });
        return;
      }
      this.api = null;
    }
    const cfg = window.GIRO_FIREBASE;
    const ok = cfg && cfg.apiKey && cfg.projectId && !/YOUR_/.test(cfg.apiKey + cfg.projectId);
    if (ok) {
      try {
        const v = "13.3.0";
        const appMod = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-app.js`);
        const fsMod = await import(`https://www.gstatic.com/firebasejs/${v}/firebase-firestore.js`);
        const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(cfg);
        const db = fsMod.getFirestore(app);
        const col = fsMod.collection(db, "giro_segnalazioni");
        this.fs = { ...fsMod, db, col };
        fsMod.onSnapshot(fsMod.query(col, fsMod.where("exp", ">", Date.now())), (snap) => {
          this.list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          this.render();
        }, (err) => { console.warn("Firestore", err); this.fallback(); });
        this.shared = true;
        return;
      } catch (e) { console.warn("Firestore non disponibile", e); }
    }
    this.fallback();
  },
  fallback() {
    this.shared = false; this.fs = null;
    this.list = LS.get("gm.reports", []).filter((r) => r.exp > Date.now());
    this.render();
  },
  async pull() {
    try {
      const j = await fetchJSON(this.api + "/api/segnalazioni", { timeout: 10000 });
      const pending = this.list.filter((r) => r.pending && !j.list.some((x) => x.id === r.id));
      this.list = j.list.concat(pending);
      this.render();
      return true;
    } catch (e) { console.warn("Segnalazioni", e); return false; }
  },
  async post(body) {
    // testo semplice: niente richiesta preliminare CORS, più veloce
    const r = await fetch(this.api + "/api/segnalazioni", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ ...body, by: devId }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    return j;
  },
  visible() { return this.list.filter((r) => r.exp > Date.now() && (r.gone || 0) < Math.max(2, (r.up || 0) + 1)); },
  async add(type, lon, lat) {
    const t = Date.now();
    const rep = { type, lon: +lon.toFixed(6), lat: +lat.toFixed(6), t, exp: t + REP[type].ttl * 60000, by: devId, up: 0, gone: 0 };
    if (this.api) {
      try {
        const j = await this.post({ action: "add", type, lon: rep.lon, lat: rep.lat });
        const i = this.list.findIndex((x) => x.id === j.rep.id);
        if (i >= 0) this.list[i] = j.rep; else this.list.push(j.rep);
        toast(j.merged ? "C'era già: l'ho confermata · +3 punti 🏆" : "Segnalazione inviata a tutti · +10 punti 🏆");
        this.render();
        return;
      } catch (e) { console.warn(e); toast(String(e.message) === "troppe" ? "Troppe segnalazioni in poco tempo" : "Invio non riuscito: salvata solo su questo telefono"); }
    }
    if (this.fs) {
      try { await this.fs.addDoc(this.fs.col, rep); return; } catch (e) { console.warn(e); toast("Invio non riuscito: salvata solo su questo telefono"); }
    }
    rep.id = "l" + t;
    this.list.push(rep);
    LS.set("gm.reports", this.list.filter((r) => String(r.id).startsWith("l")));
    this.render();
  },
  async vote(id, still) {
    const r = this.list.find((x) => x.id === id);
    if (!r) return;
    if (this.api && !String(id).startsWith("l")) {
      try { const j = await this.post({ action: "vote", id, still }); Object.assign(r, j.rep); this.render(); } catch (e) { console.warn(e); toast("Non riesco a inviare il voto"); }
      return;
    }
    if (this.fs && !String(id).startsWith("l")) {
      try {
        const f = this.fs;
        await f.updateDoc(f.doc(f.db, "giro_segnalazioni", id), still ? { up: f.increment(1), exp: Math.max(r.exp, Date.now() + REP[r.type].ttl * 30000) } : { gone: f.increment(1) });
      } catch (e) { console.warn(e); }
      return;
    }
    if (still) { r.up = (r.up || 0) + 1; r.exp = Math.max(r.exp, Date.now() + REP[r.type].ttl * 30000); }
    else r.gone = 99;
    LS.set("gm.reports", this.list.filter((x) => String(x.id).startsWith("l")));
    this.render();
  },
  render() {
    const vis = settings.reports ? this.visible() : [];
    const ids = new Set(vis.map((r) => r.id));
    for (const [id, m] of this.markers) if (!ids.has(id)) { m.remove(); this.markers.delete(id); }
    for (const r of vis) {
      if (this.markers.has(r.id)) continue;
      const def = REP[r.type] || REP.pericolo;
      const el = document.createElement("div");
      el.className = "rep-mk";
      el.style.background = def.c;
      el.textContent = def.e;
      el.title = def.label;
      el.addEventListener("click", (ev) => { ev.stopPropagation(); openReportInfo(r.id); });
      this.markers.set(r.id, new maplibregl.Marker({ element: el }).setLngLat([r.lon, r.lat]).addTo(map));
    }
    refreshNavAlerts();
  },
};

const Cameras = { list: [], markers: [], loadedAround: null };
async function loadCameras(center) {
  if (!settings.cameras) return;
  const q = `[out:json][timeout:20];(node["highway"="speed_camera"](around:20000,${center[1].toFixed(5)},${center[0].toFixed(5)});node["enforcement"="maxspeed"](around:20000,${center[1].toFixed(5)},${center[0].toFixed(5)}););out body 400;`;
  try {
    const j = await fetchJSON("https://overpass-api.de/api/interpreter", { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 25000 });
    const seen = new Set(Cameras.list.map((c) => c.id));
    for (const n of j.elements || []) {
      if (n.type !== "node" || seen.has(n.id)) continue;
      seen.add(n.id);
      const c = { id: n.id, lon: n.lon, lat: n.lat, max: (n.tags && n.tags.maxspeed) || "" };
      Cameras.list.push(c);
      const el = document.createElement("div");
      el.className = "cam-mk"; el.textContent = "📷"; el.title = "Autovelox" + (c.max ? ` ${c.max} km/h` : "");
      Cameras.markers.push(new maplibregl.Marker({ element: el }).setLngLat([c.lon, c.lat]).addTo(map));
    }
    refreshNavAlerts();
  } catch (e) { console.warn("Overpass", e); }
}
function clearCameras() { Cameras.markers.forEach((m) => m.remove()); Cameras.markers = []; Cameras.list = []; Cameras.loadedAround = null; }

/* ---------- Pericoli automatici (TomTom Traffic Incidents) ---------- */
// iconCategory TomTom → [emoji, nome, frase per la voce, colore]
const INC = {
  1: ["💥", "Incidente", "incidente", "#d93025"], 2: ["🌫️", "Nebbia", "nebbia", "#80868b"], 3: ["⚠️", "Pericolo", "pericolo sulla strada", "#f9ab00"],
  4: ["🌧️", "Pioggia forte", "pioggia forte", "#4285f4"], 5: ["🧊", "Ghiaccio", "ghiaccio sulla strada", "#4fc3f7"], 7: ["🚧", "Corsia chiusa", "corsia chiusa", "#f57c00"],
  8: ["⛔", "Strada chiusa", "strada chiusa", "#8b0000"], 9: ["🚧", "Lavori", "lavori in corso", "#f57c00"], 10: ["💨", "Vento forte", "vento forte", "#80868b"],
  11: ["🌊", "Allagamento", "strada allagata", "#1565c0"], 14: ["🚙", "Veicolo fermo", "veicolo fermo", "#e8710a"],
};
const Incidents = { list: [], markers: new Map(), box: null, t: 0, busy: false };
function clampBox(b) {
  // TomTom accetta al massimo ~10.000 km²: se serve stringo attorno al centro
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const kmX = 111 * Math.cos(cy * Math.PI / 180), kmY = 111;
  const w = Math.min(b[2] - b[0], 90 / kmX), h = Math.min(b[3] - b[1], 90 / kmY);
  return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
}
async function loadIncidents(box) {
  const key = ttKey();
  if (!key || !settings.hazards || Incidents.busy) return;
  box = clampBox(box);
  Incidents.busy = true;
  const fields = "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,magnitudeOfDelay,events{description,iconCategory},startTime,endTime,from,to,length,delay}}}";
  try {
    const j = await fetchJSON(`https://api.tomtom.com/traffic/services/5/incidentDetails?key=${encodeURIComponent(key)}&bbox=${box.map((x) => x.toFixed(5)).join(",")}&fields=${encodeURIComponent(fields)}&language=it-IT&timeValidityFilter=present`, { timeout: 15000 });
    const list = [];
    for (const f of j.incidents || []) {
      const p = f.properties || {};
      const def = INC[p.iconCategory];
      if (!def || !f.geometry) continue; // le code normali le mostra già la linea del traffico
      const g = f.geometry;
      const line = g.type === "Point" ? [g.coordinates] : g.type === "LineString" ? g.coordinates : [];
      if (!line.length) continue;
      list.push({ id: p.id, cat: p.iconCategory, e: def[0], label: def[1], say: def[2], c: def[3], line, lon: line[0][0], lat: line[0][1],
        desc: (p.events && p.events[0] && p.events[0].description) || "", from: p.from || "", to: p.to || "", delay: p.delay || 0, end: p.endTime || "" });
    }
    Incidents.list = list; Incidents.box = box; Incidents.t = Date.now();
    renderIncidents();
    refreshNavAlerts();
  } catch (e) { console.warn("Incidenti TomTom", e); }
  finally { Incidents.busy = false; }
}
function renderIncidents() {
  const vis = settings.hazards ? Incidents.list : [];
  const ids = new Set(vis.map((i) => i.id));
  for (const [id, m] of Incidents.markers) if (!ids.has(id)) { m.remove(); Incidents.markers.delete(id); }
  for (const it of vis) {
    if (Incidents.markers.has(it.id)) continue;
    const el = document.createElement("div");
    el.className = "rep-mk inc-mk"; el.style.background = it.c; el.textContent = it.e; el.title = it.label;
    el.addEventListener("click", (ev) => { ev.stopPropagation(); openIncidentInfo(it.id); });
    Incidents.markers.set(it.id, new maplibregl.Marker({ element: el }).setLngLat([it.lon, it.lat]).addTo(map));
  }
}
function clearIncidents() { Incidents.list = []; Incidents.box = null; renderIncidents(); }
function openIncidentInfo(id) {
  const it = Incidents.list.find((x) => x.id === id);
  if (!it) return;
  const end = it.end ? new Date(it.end) : null;
  const endTxt = end && !isNaN(end) && end - Date.now() < 30 * 86400000 ? (end.toDateString() === new Date().toDateString() ? `fino alle ${fmtClock(end)}` : `fino al ${end.toLocaleDateString("it-IT", { day: "numeric", month: "long" })}`) : "";
  openModal(`<h2>${it.e} ${esc(it.label)}</h2>
    ${it.desc && it.desc.toLowerCase() !== it.label.toLowerCase() ? `<p style="color:var(--text)">${esc(it.desc)}</p>` : ""}
    ${it.from || it.to ? `<p>${esc([it.from, it.to].filter(Boolean).join(" → "))}</p>` : ""}
    <p>${[it.delay > 60 ? `Ritardo circa ${fmtDur(it.delay)}` : "", endTxt].filter(Boolean).map(esc).join(" · ") || "Informazione in tempo reale"}</p>
    <p style="font-size:12px">Fonte: TomTom Traffic, aggiornato automaticamente.</p>
    <button class="btn" style="width:100%" data-close>Chiudi</button>`);
}
// fuori dalla guida: carico pericoli e autovelox della zona che stai guardando
let areaT = 0;
map.on("moveend", () => {
  clearTimeout(areaT);
  areaT = setTimeout(() => {
    if (state.nav) return;
    const z = map.getZoom(), c = map.getCenter(), center = [c.lng, c.lat];
    if (settings.hazards && z >= 9.5 && ttKey()) {
      const b = map.getBounds(), box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      const inside = Incidents.box && box[0] >= Incidents.box[0] && box[1] >= Incidents.box[1] && box[2] <= Incidents.box[2] && box[3] <= Incidents.box[3];
      if (!inside || Date.now() - Incidents.t > 180000) {
        // allargo un po' così spostando la mappa non ricarico subito
        const pw = (box[2] - box[0]) * 0.5, ph = (box[3] - box[1]) * 0.5;
        loadIncidents([box[0] - pw, box[1] - ph, box[2] + pw, box[3] + ph]);
      }
    }
    if (settings.cameras && z >= 11 && (!Cameras.loadedAround || haversine(Cameras.loadedAround, center) > 12000)) { Cameras.loadedAround = center; loadCameras(center); }
  }, 700);
});
// durante la guida: pericoli sui prossimi ~40 km del percorso, ogni 3 minuti
function navIncidents(here) {
  const nv = state.nav;
  if (!settings.hazards || !ttKey() || nv.sim && nv.incDone) return;
  if (nv.lastIncFetch && Date.now() - nv.lastIncT < 180000 && haversine(nv.lastIncFetch, here) < 8000) return;
  nv.lastIncFetch = here; nv.lastIncT = Date.now(); nv.incDone = true;
  const c = nv.route.coords;
  let d = 0, b = [here[0], here[1], here[0], here[1]];
  for (let i = Math.max(1, nv.idx); i < c.length && d < 40000; i++) {
    d += haversine(c[i - 1], c[i]);
    b = [Math.min(b[0], c[i][0]), Math.min(b[1], c[i][1]), Math.max(b[2], c[i][0]), Math.max(b[3], c[i][1])];
  }
  loadIncidents([b[0] - 0.02, b[1] - 0.02, b[2] + 0.02, b[3] + 0.02]);
}

// posizioni lungo il percorso delle cose da segnalare durante la guida
function refreshNavAlerts() {
  const nv = state.nav;
  if (!nv) return;
  const r = nv.route;
  const items = [];
  for (const rep of Reports.visible()) items.push({ key: "r" + rep.id, lon: rep.lon, lat: rep.lat, e: (REP[rep.type] || REP.pericolo).e, label: (REP[rep.type] || REP.pericolo).label, say: (REP[rep.type] || REP.pericolo).say });
  for (const c of Cameras.list) items.push({ key: "c" + c.id, lon: c.lon, lat: c.lat, e: "📷", label: "Autovelox" + (c.max ? ` · limite ${c.max}` : ""), say: "autovelox" + (c.max && /^\d+$/.test(c.max) ? `, limite ${c.max}` : ""), max: /^\d+$/.test(c.max) ? +c.max : 0 });
  nv.alertItems = items.map((it) => {
    const s = snapToRoute(r, [it.lon, it.lat], null);
    return s && s.dist < 40 ? { ...it, along: s.along } : null;
  }).filter(Boolean);
  // pericoli TomTom: possono essere tratti lunghi, prendo il primo punto che tocca il percorso
  if (settings.hazards) for (const inc of Incidents.list) {
    const step = Math.max(1, Math.ceil(inc.line.length / 12));
    let best = null;
    for (let i = 0; i < inc.line.length; i += step) {
      const s = snapToRoute(r, inc.line[i], null);
      if (s && s.dist < 35 && (!best || s.along < best)) best = s.along;
    }
    if (best != null) nv.alertItems.push({ key: "t" + inc.id, lon: inc.lon, lat: inc.lat, e: inc.e, label: inc.label + (inc.delay > 60 ? ` · +${fmtDur(inc.delay)}` : ""), say: inc.say, along: best, closed: inc.cat === 8, incId: inc.id });
  }
  if (state.mode === "car") for (const z of ztlOnRoute(r)) nv.alertItems.push({ key: "z" + z.id, lon: z.lon, lat: z.lat, e: "🚫", label: "ZTL " + (z.name || ""), say: `zona a traffico limitato${z.name ? " " + z.name : ""}`, along: z.along, closed: false, ztl: true });
  nv.alertRoute = r;
  nv.alertN = Incidents.list.length + Cameras.list.length + Reports.list.length;
}
function navAlerts() {
  const nv = state.nav;
  if (!nv) return;
  if (nv.alertRoute !== nv.route) refreshNavAlerts();
  const ahead = (nv.alertItems || []).map((a) => ({ ...a, d: a.along - nv.along })).filter((a) => a.d > -20).sort((a, b) => a.d - b.d);
  // strada chiusa sul percorso: con il traffico in tempo reale cerco subito un'alternativa
  const closed = ahead.find((x) => x.closed && x.d > 150 && x.d < 25000);
  nv.closedSeen = nv.closedSeen || {};
  if (closed && !nv.closedSeen[closed.key] && !nv.rerouting && nv.lastPos) {
    nv.closedSeen[closed.key] = true;
    if (nv.route.live && !nv.sim) { speak(`Strada chiusa sul percorso tra ${voiceDist(closed.d)}. Cerco un'alternativa.`); nv.alerted[closed.key] = true; reroute(nv.lastPos); return; }
  }
  const warnAt = state.mode === "car" ? (nv.lastPos && (nv.lastPos.speed || 0) > 25 ? 1000 : 600) : 150;
  const a = ahead.find((x) => x.d < (x.closed ? 2500 : x.ztl ? Math.max(warnAt, 900) : warnAt));
  const box = $("#navAlert");
  if (a) {
    const kmh = nv.lastPos && nv.lastPos.speed != null ? nv.lastPos.speed * 3.6 : 0;
    const fast = a.max && kmh > a.max + 4;
    box.innerHTML = `<span class="al-ico">${a.e}</span><span>${esc(a.label)}${fast ? ` · <b>rallenta</b>` : ""}</span><span style="margin-left:auto;color:var(--muted)">${a.d > 0 ? fmtDist(a.d) : "qui"}</span>`;
    box.classList.remove("hidden");
    box.classList.toggle("danger", !!(fast || a.closed || a.ztl));
    if (!nv.alerted[a.key] && a.d > 0) {
      nv.alerted[a.key] = true;
      setTimeout(() => speak(`Attenzione, ${a.say} tra ${voiceDist(a.d)}`, false), 1200);
    }
    // autovelox e stai andando troppo forte: avviso deciso, una volta sola
    if (fast && a.d < 400 && !nv.alerted[a.key + ":fast"]) {
      nv.alerted[a.key + ":fast"] = true;
      speak(`Rallenta! Autovelox, limite ${a.max}. Stai andando a ${Math.round(kmh)}.`, false);
    }
  } else { box.classList.add("hidden"); box.classList.remove("danger"); }
}

/* ---------- modale ---------- */
function openModal(html) {
  $("#modal").innerHTML = html;
  $("#modalBack").classList.remove("hidden");
}
function closeModal() { $("#modalBack").classList.add("hidden"); }
$("#modalBack").addEventListener("click", (e) => { if (e.target.id === "modalBack") closeModal(); });

$("#reportBtn").onclick = () => {
  startGeo();
  const where = state.me ? "nella tua posizione" : "al centro della mappa (GPS non disponibile)";
  openModal(`
    <h2>Cosa vedi?</h2>
    <p>La segnalazione verrà messa ${where}. ${Reports.shared ? "Sarà visibile a tutti gli utenti di Giro Mappe." : "Per ora resta su questo telefono (vedi menu ☰ per condividerle con tutti)."}</p>
    <div class="rep-grid">
      ${Object.entries(REP).map(([k, v]) => `<button class="rep-opt" data-rep="${k}"><span class="e" style="background:${v.c}22">${v.e}</span>${v.label}</button>`).join("")}
    </div>
    <button class="btn" style="width:100%" data-close>Annulla</button>`);
};
$("#modal").addEventListener("click", async (e) => {
  const rep = e.target.closest("[data-rep]");
  if (rep) {
    const p = state.nav && state.nav.lastPos ? [state.nav.lastPos.lon, state.nav.lastPos.lat] : state.me ? [state.me.lon, state.me.lat] : map.getCenter().toArray();
    closeModal();
    await Reports.add(rep.dataset.rep, p[0], p[1]);
    toast(`Grazie! ${REP[rep.dataset.rep].label} segnalato`);
    return;
  }
  const v = e.target.closest("[data-vote]");
  if (v) { closeModal(); await Reports.vote(v.dataset.id, v.dataset.vote === "1"); toast("Grazie per la conferma"); return; }
  if (e.target.closest("[data-close]")) closeModal();
});
function openReportInfo(id) {
  const r = Reports.list.find((x) => x.id === id);
  if (!r) return;
  const def = REP[r.type] || REP.pericolo;
  const here = state.me ? [state.me.lon, state.me.lat] : null;
  openModal(`
    <div class="row" style="gap:14px"><span class="rep-mk" style="background:${def.c};width:52px;height:52px;font-size:26px;cursor:default">${def.e}</span>
      <div><h2>${def.label}</h2><p style="margin:0">Segnalato ${ago(r.t)}${here ? " · " + fmtDist(haversine(here, [r.lon, r.lat])) + " da te" : ""}${r.up ? ` · confermato da ${r.up}` : ""}</p></div></div>
    <div class="row" style="margin-top:18px">
      <button class="btn primary" style="flex:1" data-vote="1" data-id="${esc(id)}">👍 Ancora lì</button>
      <button class="btn" style="flex:1" data-vote="0" data-id="${esc(id)}">👎 Non c'è più</button>
    </div>`);
}

/* ---------- livelli ---------- */
$("#layersBtn").onclick = () => {
  const key = ttKey();
  openModal(`
    <h2>Mappa</h2>
    <div class="style-opts">
      ${[["standard", "Standard", "linear-gradient(135deg,#f2efe9 0 40%,#aad3df 40% 55%,#fff 55% 60%,#cdebb0 60%)"],
         ["scuro", "Scuro", "linear-gradient(135deg,#1d2733 0 45%,#2c3e50 45% 55%,#56606b 55% 60%,#1d2733 60%)"],
         ["satellite", "Satellite", "linear-gradient(135deg,#3d5a3a 0 35%,#6b7b4f 35% 60%,#8a7f68 60%)"]]
        .map(([id, n, bg]) => `<button class="style-opt ${settings.style === id ? "on" : ""}" data-style="${id}"><div class="sw" style="background:${bg}"></div>${n}</button>`).join("")}
    </div>
    <label class="switch-row"><span>Scura di notte e in galleria<small>Con lo stile Standard la mappa diventa scura da sola al tramonto</small></span><span class="switch"><input type="checkbox" data-set="autoNight" ${settings.autoNight ? "checked" : ""}><i></i></span></label>
    <label class="switch-row"><span>Traffico in tempo reale<small>${key ? `<span class="tr-leg"><i style="background:#34a853"></i>scorrevole <i style="background:#fbbc04"></i>un po' di traffico <i style="background:#ea4335"></i>tanto traffico</span>` : "Richiede una chiave TomTom gratuita (menu ☰)"}</small></span><span class="switch"><input type="checkbox" data-set="traffic" ${settings.traffic && key ? "checked" : ""} ${key ? "" : "disabled"}><i></i></span></label>
    <label class="switch-row"><span>Segnalazioni<small>Polizia, incidenti, pericoli…</small></span><span class="switch"><input type="checkbox" data-set="reports" ${settings.reports ? "checked" : ""}><i></i></span></label>
    <label class="switch-row"><span>Pericoli e strade chiuse<small>${key ? "Incidenti, lavori, veicoli fermi, nebbia, ghiaccio (TomTom, automatico)" : "Richiede la chiave TomTom"}</small></span><span class="switch"><input type="checkbox" data-set="hazards" ${settings.hazards && key ? "checked" : ""} ${key ? "" : "disabled"}><i></i></span></label>
    <label class="switch-row" style="border:0"><span>Autovelox fissi<small>Sulla mappa e avvisi in guida, con «rallenta» se superi il limite</small></span><span class="switch"><input type="checkbox" data-set="cameras" ${settings.cameras ? "checked" : ""}><i></i></span></label>
    ${key ? "" : `<button class="btn" style="width:100%;margin-top:8px" data-open-settings>Attiva il traffico in tempo reale</button>`}`);
};
$("#modal").addEventListener("change", (e) => {
  const s = e.target.dataset.set;
  if (!s) return;
  settings[s] = e.target.checked; saveSettings();
  if (s === "traffic" || s === "autoNight" || s === "build3d") applyStyle(settings.style);
  if (s === "handsFree") handsFreeUpdate();
  if (s === "reports") Reports.render();
  if (s === "cameras" && !settings.cameras) clearCameras();
  if (s === "cameras" && settings.cameras) map.fire("moveend");
  if (s === "hazards") { if (settings.hazards) { Incidents.t = 0; map.fire("moveend"); } else clearIncidents(); refreshNavAlerts(); applyStyle(settings.style); }
  if (s.startsWith("avoid")) { homeEta.clear(); if (state.view === "route") calcRoutes(); }
});
$("#modal").addEventListener("click", (e) => {
  const st = e.target.closest("[data-style]");
  if (st) {
    settings.style = st.dataset.style; saveSettings();
    document.querySelectorAll(".style-opt").forEach((x) => x.classList.toggle("on", x === st));
    applyStyle(settings.style);
  }
  if (e.target.closest("[data-open-settings]")) openSettings();
});

/* ---------- impostazioni ---------- */
function openSettings() {
  const key = ttKey();
  const pl = LS.get("gm.places", {});
  openModal(`
    <h2>Impostazioni</h2>
    <div class="set-tiles">
      <button class="set-tile" data-open="stats"><span class="emo">📊</span>Statistiche di guida</button>
      <button class="set-tile" data-open="board"><span class="emo">🏆</span>Punti e classifica</button>
      <button class="set-tile" data-open="music"><span class="emo">🎵</span>Musica Spotify</button>
      <button class="set-tile" data-open="sos"><span class="emo">🚨</span>SOS incidente</button>
    </div>
    <div class="section-t">Assistente vocale</div>
    <label class="switch-row"><span>«Ehi Giro» a mani libere<small>Durante la guida ascolta finché l'app è aperta: di' «Ehi Giro» e poi la richiesta</small></span><span class="switch"><input type="checkbox" data-set="handsFree" ${settings.handsFree ? "checked" : ""}><i></i></span></label>
    <label class="switch-row"><span>Edifici in 3D<small>In guida e quando inclini la mappa</small></span><span class="switch"><input type="checkbox" data-set="build3d" ${settings.build3d !== false ? "checked" : ""}><i></i></span></label>
    <div class="section-t">Traffico in tempo reale <span class="badge ${key ? "" : "off"}">${key ? "ATTIVO" : "SPENTO"}</span></div>
    <p>Per vedere le code sulla mappa e avere percorsi e orari che tengono conto del traffico, crea una chiave gratuita su <b>developer.tomtom.com</b> (2.500 richieste al giorno gratis) e incollala qui. Senza chiave il tempo di viaggio viene stimato in base all'orario.</p>
    <label class="field"><span>Chiave API TomTom</span><input type="password" id="ttKeyInput" value="${esc(settings.tomtomKey)}" placeholder="${window.GIRO_MAPPE && window.GIRO_MAPPE.tomtomKey ? "Impostata in config.js" : "Incolla la chiave"}" autocomplete="off" spellcheck="false"></label>
    <button class="btn primary" id="ttSave" style="width:100%">Salva chiave</button>
    <div class="section-t">Guida</div>
    <label class="switch-row"><span>Indicazioni vocali</span><span class="switch"><input type="checkbox" data-set="voice" ${settings.voice ? "checked" : ""}><i></i></span></label>
    <label class="switch-row"><span>Ricorda dove parcheggi<small>Quando smetti di guidare salvo da solo la posizione dell'auto</small></span><span class="switch"><input type="checkbox" data-set="autoPark" ${settings.autoPark ? "checked" : ""}><i></i></span></label>
    <div class="section-t">Percorsi in auto</div>
    ${avoidSwitches()}
    <div class="section-t">Segnalazioni</div>
    <p style="margin-top:0">${Reports.shared ? "✅ Condivise con tutti gli utenti di Giro Mappe: polizia, incidenti e autovelox mobili segnalati dagli altri li vedi anche tu." : "Ora restano solo su questo telefono: il server delle segnalazioni non risponde."}</p>
    <div class="section-t">La tua auto</div>
    <div class="fuel-opts">${Object.entries(FUEL_NAMES).map(([k, n]) => `<button class="chip ${settings.fuel === k ? "on" : ""}" data-fuel="${k}">${n}</button>`).join("")}</div>
    <label class="field"><span>${settings.fuel === "e" ? "Consumo (kWh ogni 100 km)" : "Consumo (km con un litro" + (settings.fuel === "m" ? "/kg" : "") + ")"}</span><input type="number" inputmode="decimal" id="kmplInput" min="1" max="60" step="0.5" value="${settings.fuel === "e" ? (settings.kwh100 || 17) : settings.kmpl}"></label>
    <p style="margin-top:0;font-size:12px">Serve per stimare quanto spendi a viaggio e per i prezzi dei distributori.</p>
    <div class="section-t">Luoghi salvati</div>
    <div class="row wrap">
      ${pl.casa ? `<button class="btn small" data-clear-place="casa">Rimuovi Casa</button>` : ""}
      ${pl.lavoro ? `<button class="btn small" data-clear-place="lavoro">Rimuovi Lavoro</button>` : ""}
      <button class="btn small" data-clear-recent>Cancella cronologia</button>
    </div>
    <p style="margin-top:18px;font-size:12px">Giro Mappe · dati © OpenStreetMap · mappe OpenFreeMap · percorsi OSRM · ricerca Photon${key ? " · traffico TomTom" : ""}</p>
    <button class="btn" style="width:100%" data-close>Chiudi</button>`);
  $("#kmplInput").onchange = (e) => {
    const v = parseFloat(String(e.target.value).replace(",", "."));
    if (!(v > 0 && v < 100)) return;
    if (settings.fuel === "e") settings.kwh100 = v; else settings.kmpl = v;
    saveSettings(); if (state.view === "route") renderSheet();
  };
  document.querySelectorAll("[data-fuel]").forEach((b) => b.onclick = () => { settings.fuel = b.dataset.fuel; saveSettings(); fuelNat = null; openSettings(); if (state.view === "route") renderSheet(); });
  $("#ttSave").onclick = async () => {
    const v = $("#ttKeyInput").value.trim();
    if (v) {
      $("#ttSave").textContent = "Verifica…";
      try {
        await fetchJSON(`https://api.tomtom.com/routing/1/calculateRoute/45.4642,9.19:45.4781,9.2256/json?key=${encodeURIComponent(v)}&traffic=true`, { timeout: 10000 });
      } catch (e) {
        $("#ttSave").textContent = "Salva chiave";
        toast(String(e.message).includes("403") || String(e.message).includes("401") ? "Chiave non valida" : "Impossibile verificare la chiave ora: la salvo comunque", 3500);
        if (String(e.message).includes("403") || String(e.message).includes("401")) return;
      }
    }
    settings.tomtomKey = v; saveSettings();
    closeModal();
    toast(v ? "Traffico in tempo reale attivo" : "Chiave rimossa");
    applyStyle(settings.style);
    if (state.view === "route") calcRoutes();
  };
}
$("#menuBtn").onclick = openSettings;
$("#modal").addEventListener("click", (e) => {
  const cp = e.target.closest("[data-clear-place]");
  if (cp) { const pl = LS.get("gm.places", {}); delete pl[cp.dataset.clearPlace]; LS.set("gm.places", pl); cp.remove(); toast("Rimosso"); if (state.view === "home") renderSheet(); }
  if (e.target.closest("[data-clear-recent]")) { LS.set("gm.recent", []); toast("Cronologia cancellata"); if (state.view === "home") renderSheet(); }
});

/* =========================================================
 * Funzioni intelligenti
 *   - Vicino a te / lungo il percorso / parcheggi all'arrivo (TomTom Search)
 *   - Quando partire: traffico previsto nelle prossime 3 ore
 *   - Meteo all'arrivo (Open-Meteo, gratis senza chiave) con consigli
 *   - Tempi in tempo reale per Casa e Lavoro
 *   - Evita pedaggi / autostrade / traghetti
 *   - Condividi l'orario di arrivo
 *   - Comandi vocali ("portami a casa", "benzinaio", "dov'è la mia auto")
 * ======================================================= */
const CATS = [
  { id: "benzina", label: "Benzina", e: "⛽", set: "7311", q: "distributore benzina", words: /benzin|distributor|carburant|gasolio|diesel|rifornim/ },
  { id: "ricarica", label: "Ricarica", e: "⚡", set: "7309", q: "colonnina ricarica", words: /ricaric|colonnin/ },
  { id: "parcheggio", label: "Parcheggi", e: "🅿️", set: "7369,7313", q: "parcheggio", words: /parchegg/ },
  { id: "bar", label: "Bar", e: "☕", set: "9376", q: "bar caffè", words: /\bbar\b|caff[eè]|colazione/ },
  { id: "cibo", label: "Ristoranti", e: "🍝", set: "7315", q: "ristorante", words: /mangiar|ristorant|pizzer|trattori|pranzo|cena/ },
  { id: "spesa", label: "Supermercati", e: "🛒", set: "7332", q: "supermercato", words: /supermercat|spesa|alimentari/ },
  { id: "farmacia", label: "Farmacie", e: "💊", set: "7326", q: "farmacia", words: /farmaci/ },
  { id: "sharing", label: "Monopattini e bici", e: "🛴", set: "", q: "", words: /monopattin|sharing|bici a noleggio|noleggio bici|scooter elettric/ },
];
const ttPlace = (r, e) => {
  const p = r.poi || {}, a = r.address || {};
  const brand = p.brands && p.brands[0] && p.brands[0].name;
  const name = p.name || a.streetName || a.freeformAddress || "Luogo";
  return { name, sub: [brand && !name.toLowerCase().includes(brand.toLowerCase()) ? brand : "", a.streetName ? [a.streetName, a.streetNumber].filter(Boolean).join(" ") : "", a.municipality].filter(Boolean).join(", "),
    lon: r.position.lon, lat: r.position.lat, e, detour: r.detourTime, dist: r.dist };
};
async function ttNearby(cat, center, radius) {
  const key = ttKey();
  if (key) {
    const j = await fetchJSON(`https://api.tomtom.com/search/2/nearbySearch/.json?key=${encodeURIComponent(key)}&lat=${center[1].toFixed(5)}&lon=${center[0].toFixed(5)}&radius=${radius}&limit=15&categorySet=${cat.set}&language=it-IT`, { timeout: 10000 });
    return (j.results || []).map((r) => ttPlace(r, cat.e));
  }
  // senza chiave: ricerca libera vicino al punto
  return (await geocode(cat.q)).map((p) => ({ ...p, e: cat.e }));
}
async function ttAlongRoute(cat, coords) {
  const key = ttKey();
  if (!key) throw new Error("Serve la chiave TomTom");
  // al massimo ~800 punti: tengo il percorso leggero
  const step = Math.max(1, Math.ceil(coords.length / 800));
  const pts = coords.filter((_, i) => i % step === 0 || i === coords.length - 1).map((c) => ({ lat: +c[1].toFixed(5), lon: +c[0].toFixed(5) }));
  const j = await fetchJSON(`https://api.tomtom.com/search/2/searchAlongRoute/${encodeURIComponent(cat.q)}.json?key=${encodeURIComponent(key)}&maxDetourTime=900&limit=15&categorySet=${cat.set}&language=it-IT&spreadingMode=auto`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ route: { points: pts } }), timeout: 15000 });
  return (j.results || []).map((r) => ttPlace(r, cat.e)).sort((a, b) => (a.detour || 0) - (b.detour || 0));
}

/* ---------- elenco risultati (pannello "list") ---------- */
let listMarkers = [];
function clearListMarkers() { listMarkers.forEach((m) => m.remove()); listMarkers = []; }
function listHTML() {
  const L = state.list;
  const here = state.me ? [state.me.lon, state.me.lat] : null;
  const rows = L.loading ? `<div class="sh-sub" style="padding:16px 0">Cerco…</div>`
    : L.error ? `<div class="sh-sub" style="padding:12px 0;color:var(--red)">${esc(L.error)}</div>`
    : !L.items.length ? `<div class="sh-sub" style="padding:12px 0">Nessun risultato qui vicino.</div>`
    : L.items.map((p, i) => {
      if (p.price != null) {
        const where = L.kind === "along" ? (p.off != null ? (p.off < 150 ? "sul percorso" : fmtDist(p.off) + " dal percorso") : "") : here ? fmtDist(haversine(here, [p.lon, p.lat])) : p.dist != null ? fmtDist(p.dist) : "";
        return `<button class="list-item" data-act="list-pick" data-i="${i}">
          <span class="res-ico emo">${p.e}</span>
          <span class="res-txt"><div class="res-name">${esc(p.name)}${i === L.cheapest ? ' <span class="cheap">Più economico</span>' : ""}</div><div class="res-sub">${esc(p.sub)}</div></span>
          <span class="res-dist price"><b>${p.price.toLocaleString("it-IT", { minimumFractionDigits: 3 })} €</b><small>${esc(p.selfTxt)}${where ? " · " + esc(where) : ""}</small></span></button>`;
      }
      const extra = L.kind === "along" ? (p.detour != null ? (p.detour < 60 ? "sul percorso" : `+${fmtDur(p.detour)}`) : "")
        : L.kind === "park" ? fmtDist(haversine([state.dest.lon, state.dest.lat], [p.lon, p.lat])) + " a piedi"
        : here ? fmtDist(haversine(here, [p.lon, p.lat])) : p.dist != null ? fmtDist(p.dist) : "";
      return `<button class="list-item" data-act="list-pick" data-i="${i}">
        <span class="res-ico emo">${p.e}</span>
        <span class="res-txt"><div class="res-name">${esc(p.name)}</div><div class="res-sub">${esc(p.sub)}</div></span>
        <span class="res-dist">${esc(extra)}</span></button>`;
    }).join("");
  return `
    <div class="row" style="justify-content:space-between;align-items:flex-start">
      <div style="min-width:0"><div class="sh-title" style="font-size:18px">${esc(L.title)}</div><div class="sh-sub" style="margin-bottom:4px">${esc(L.sub)}</div></div>
      <button class="icon-btn" data-act="list-close" aria-label="Chiudi"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>${rows}`;
}
function drawListMarkers() {
  clearListMarkers();
  const L = state.list;
  if (!L || !L.items.length) return;
  const b = new maplibregl.LngLatBounds();
  L.items.forEach((p, i) => {
    const el = document.createElement("button");
    el.className = "poi-mk"; el.textContent = p.e; el.setAttribute("aria-label", p.name);
    el.addEventListener("click", (ev) => { ev.stopPropagation(); pickListItem(i); });
    listMarkers.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
    b.extend([p.lon, p.lat]);
  });
  if (L.kind !== "along") { if (state.me && L.kind === "near") b.extend([state.me.lon, state.me.lat]); if (L.kind === "park") b.extend([state.dest.lon, state.dest.lat]); }
  map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); // il margine rimasto da altri movimenti si sommerebbe
  map.fitBounds(b, { padding: mapPadding(), maxZoom: 16, duration: 800 });
}
async function openCategory(cat, kind) {
  if (!cat) return;
  if (cat.id === "sharing") return openSharing();
  const back = state.view === "list" ? state.list.back : state.view;
  const center = kind === "park" ? [state.dest.lon, state.dest.lat] : biasPoint();
  state.list = { kind, cat, back, loading: true, items: [],
    title: kind === "park" ? "Parcheggi all'arrivo" : kind === "along" ? `${cat.label} lungo il percorso` : `${cat.label} vicino a te`,
    sub: kind === "park" ? `Vicino a ${state.dest.name}` : kind === "along" ? "Tocca per aggiungerla come tappa" : state.me ? "In ordine di distanza" : "Vicino al centro della mappa" };
  if (state.nav) return openNavList();
  state.view = "list"; renderSheet();
  const L = state.list;
  try {
    let items;
    let fr = null;
    if (cat.id === "benzina" && fuelApiOn()) {
      try { fr = kind === "along" ? await fuelAlong((state.routes[state.sel] || {}).coords || []) : await fuelNear(center, 5); }
      catch (e) { console.warn("Prezzi carburante non disponibili, uso TomTom", e); }
    }
    if (fr) {
      items = fr.items;
      L.sub = `Prezzi ${fr.name} self del Ministero${fr.date ? " · dati del " + fr.date.split("-").reverse().join("/") : ""}`;
      L.title = kind === "along" ? `${fr.name} lungo il percorso` : `${fr.name}: i più economici vicino a te`;
    } else if (kind === "along") { const r = state.routes[state.sel]; items = r ? await ttAlongRoute(cat, r.coords) : []; }
    else if (kind === "park") { items = await osmParking(center).catch(() => []); if (items.length < 3) items = items.concat(await ttNearby(cat, center, 1000)); else L.sub = `Vicino a ${state.dest.name} · tariffe e posti da OpenStreetMap`; }
    else items = await ttNearby(cat, center, 4000);
    if (state.list !== L) return;
    L.items = items;
    if (items.length && items[0].price != null) L.cheapest = 0;
  } catch (e) { if (state.list !== L) return; L.error = "Ricerca non disponibile ora: controlla la connessione."; }
  L.loading = false;
  renderSheet();
  drawListMarkers();
}
function closeList() {
  const L = state.list;
  state.list = null; clearListMarkers();
  if (L && L.back === "route" && state.dest) { state.view = "route"; renderSheet(); drawRoutes(); if (state.routes[state.sel]) fitRoute(state.routes[state.sel]); }
  else goHome();
}
function pickListItem(i) {
  const L = state.list;
  const p = L && L.items[i];
  if (!p) return;
  closeModal();
  if (L.kind === "near") { state.list = null; clearListMarkers(); addRecent(p); showPlace(p, true); return; }
  if (L.kind === "along") {
    state.stop = { name: p.name, sub: p.sub, lon: p.lon, lat: p.lat, e: p.e }; state.stopDone = false;
    state.list = null; clearListMarkers();
    toast(`Tappa aggiunta: ${p.name}`);
    if (state.nav) { const pos = state.nav.lastPos || state.me; if (pos) reroute(pos); speak(`Ti porto prima a ${p.name}`); }
    else calcRoutes();
    return;
  }
  if (L.kind === "park") {
    const orig = state.dest;
    const walk = haversine([orig.lon, orig.lat], [p.lon, p.lat]);
    state.list = null; clearListMarkers();
    state.dest = { name: p.name, sub: `Parcheggio · ${fmtDist(walk)} a piedi da ${orig.name}`, lon: p.lon, lat: p.lat };
    toast(`Ti porto al parcheggio: poi ${fmtDist(walk)} a piedi`, 3500);
    calcRoutes();
  }
}
// durante la guida l'elenco va in una finestra, così la navigazione resta visibile
async function openNavList() {
  const L = state.list;
  openModal(`<h2>${esc(L.title)}</h2><p>Cerco lungo il percorso…</p>`);
  try {
    const nv = state.nav;
    let fr = null;
    if (L.cat.id === "benzina" && fuelApiOn()) { try { fr = await fuelAlong(nv.route.coords.slice(nv.idx)); } catch (e) { console.warn(e); } }
    if (fr) { L.items = fr.items; L.title = `${fr.name} lungo il percorso`; }
    else L.items = await ttAlongRoute(L.cat, nv.route.coords.slice(nv.idx));
  } catch (e) { L.error = "Ricerca non disponibile ora."; }
  if (state.list !== L) return;
  openModal(`<h2>${esc(L.title)}</h2><p>${L.error ? esc(L.error) : L.items.length ? "Tocca per aggiungerla come tappa" : "Nessun risultato lungo il percorso."}</p>
    ${L.items.map((p, i) => `<button class="list-item" data-list-pick="${i}"><span class="res-ico emo">${p.e}</span><span class="res-txt"><div class="res-name">${esc(p.name)}</div><div class="res-sub">${esc(p.sub)}</div></span><span class="res-dist">${p.price != null ? `<b>${p.price.toLocaleString("it-IT", { minimumFractionDigits: 3 })} €</b>` : p.detour != null ? (p.detour < 60 ? "sul percorso" : "+" + fmtDur(p.detour)) : ""}</span></button>`).join("")}
    <button class="btn" style="width:100%;margin-top:10px" data-close>Chiudi</button>`);
}
function openViaPicker() {
  if (!ttKey()) { toast("Serve la chiave TomTom (menu ☰)"); return; }
  if (!state.nav && !state.routes.length) { toast("Aspetta che il percorso sia pronto"); return; }
  openModal(`<h2>Aggiungi una tappa</h2><p>Cerco lungo il percorso e ti dico quanti minuti di deviazione costa.</p>
    <div class="rep-grid">${CATS.filter((c) => c.id !== "parcheggio" && c.id !== "sharing").map((c) => `<button class="rep-opt" data-via-cat="${c.id}"><span class="e" style="background:#e8f0fe">${c.e}</span>${c.label}</button>`).join("")}</div>
    <button class="btn" style="width:100%" data-close>Annulla</button>`);
}
$("#modal").addEventListener("click", (e) => {
  const vc = e.target.closest("[data-via-cat]");
  if (vc) { closeModal(); openCategory(CATS.find((c) => c.id === vc.dataset.viaCat), "along"); return; }
  const lp = e.target.closest("[data-list-pick]");
  if (lp) { pickListItem(+lp.dataset.listPick); return; }
  const wp = e.target.closest("[data-when-go]");
  if (wp) { closeModal(); startNav(false); }
});

/* ---------- opzioni "evita" ---------- */
function avoidSwitches() {
  return [["avoidTolls", "Evita pedaggi", "Niente caselli autostradali"], ["avoidMotorways", "Evita autostrade", "Strade normali, spesso più lente"], ["avoidFerries", "Evita traghetti", ""]]
    .map(([k, t, s], i, a) => `<label class="switch-row"${i === a.length - 1 ? ' style="border:0"' : ""}><span>${t}${s ? `<small>${s}</small>` : ""}</span><span class="switch"><input type="checkbox" data-set="${k}" ${settings[k] ? "checked" : ""}><i></i></span></label>`).join("");
}
function openRouteOptions() {
  openModal(`<h2>Percorsi in auto</h2><p>Le scelte restano salvate anche per i prossimi viaggi.</p>${avoidSwitches()}<button class="btn primary" style="width:100%;margin-top:10px" data-close>Fatto</button>`);
}

/* ---------- Quando partire ---------- */
async function whenToLeave() {
  const key = ttKey();
  const d = state.dest;
  const from = state.origin ? [state.origin.lon, state.origin.lat] : state.me ? [state.me.lon, state.me.lat] : null;
  if (!key || !d || !from) { toast("Serve la posizione di partenza"); return; }
  const via = state.stop ? [state.stop.lon, state.stop.lat] : null;
  openModal(`<h2>Quando conviene partire?</h2><p>Calcolo il traffico previsto nelle prossime 3 ore…</p><div class="when-skel"></div>`);
  const now = Date.now();
  const offs = [0, 15, 30, 45, 60, 90, 120, 180];
  // a gruppi di 4 per non superare il limite di richieste al secondo del piano gratuito
  const res = [];
  for (let i = 0; i < offs.length; i += 4) {
    res.push(...await Promise.all(offs.slice(i, i + 4).map((m) =>
      tomtomRoutes(from, [d.lon, d.lat], key, { via, summary: true, departAt: m ? new Date(now + m * 60000).toISOString().slice(0, 19) + "Z" : "now" })
        .then((s) => ({ m, s: s[0] })).catch(() => null))));
    if (!$("#modalBack") || $("#modalBack").classList.contains("hidden")) return; // finestra chiusa
  }
  const ok = res.filter(Boolean);
  if (!ok.length) { openModal(`<h2>Quando conviene partire?</h2><p>Non riesco a calcolare le previsioni adesso. Riprova tra poco.</p><button class="btn" style="width:100%" data-close>Chiudi</button>`); return; }
  const tt = (x) => x.s.travelTimeInSeconds;
  const best = ok.reduce((a, b) => (tt(b) < tt(a) ? b : a));
  const nowR = ok.find((x) => x.m === 0) || ok[0];
  const max = Math.max(...ok.map(tt)), min = tt(best);
  const saved = tt(nowR) - tt(best);
  const tip = best.m === 0 || saved < 180
    ? `<b>Parti adesso.</b> Aspettando non risparmi tempo: il viaggio dura circa ${fmtDur(tt(nowR))}.`
    : `<b>Conviene partire alle ${fmtClock(new Date(now + best.m * 60000))}.</b> Ci metti ${fmtDur(tt(best))} invece di ${fmtDur(tt(nowR))}: risparmi ${fmtDur(saved)} di coda.`;
  const rows = ok.map((x) => {
    const dep = new Date(now + x.m * 60000), arr = new Date(dep.getTime() + tt(x) * 1000);
    const w = max > min ? 35 + 65 * (tt(x) - min) / (max - min) : 60;
    const lvl = tt(x) - min < 120 ? "ok" : tt(x) - min < 600 ? "mid" : "bad";
    return `<div class="when-row ${x === best ? "best" : ""}"><span class="when-t">${x.m === 0 ? "Ora" : fmtClock(dep)}</span><span class="when-bar"><i class="${lvl}" style="width:${w.toFixed(0)}%"></i></span><span class="when-d">${fmtDur(tt(x))}<small>arrivo ${fmtClock(arr)}</small></span></div>`;
  }).join("");
  openModal(`<h2>Quando conviene partire?</h2><p>${tip}</p><div class="when">${rows}</div>
    <p style="font-size:12px">Previsioni TomTom basate sul traffico di adesso e su quello tipico di quest'ora.</p>
    <div class="row"><button class="btn" style="flex:1" data-close>Chiudi</button>${best.m === 0 || saved < 180 ? `<button class="btn go" data-when-go>Parti ora</button>` : ""}</div>`);
}

/* ---------- Meteo (Open-Meteo) ---------- */
const WX = new Map();
const WMO = (c) => c === 0 ? ["☀️", "sereno"] : c <= 2 ? ["🌤️", "poco nuvoloso"] : c === 3 ? ["☁️", "nuvoloso"] : c === 45 || c === 48 ? ["🌫️", "nebbia"]
  : c >= 51 && c <= 57 ? ["🌦️", "pioggerella"] : (c >= 61 && c <= 67) || (c >= 80 && c <= 82) ? ["🌧️", "pioggia"] : (c >= 71 && c <= 77) || c === 85 || c === 86 ? ["❄️", "neve"] : c >= 95 ? ["⛈️", "temporale"] : ["🌡️", ""];
async function weatherAt(lon, lat, when) {
  const k = `${lon.toFixed(2)},${lat.toFixed(2)}`;
  let j = WX.get(k);
  if (!j || Date.now() - j._t > 30 * 60000) {
    j = await fetchJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&hourly=temperature_2m,precipitation_probability,weather_code&timezone=auto&forecast_days=3`, { timeout: 8000 });
    j._t = Date.now(); WX.set(k, j);
  }
  // orari locali del posto: confronto come "ora del luogo"
  const target = when.getTime() + (j.utc_offset_seconds || 0) * 1000;
  let bi = 0, bd = Infinity;
  j.hourly.time.forEach((t, i) => { const dd = Math.abs(Date.parse(t + ":00Z") - target); if (dd < bd) { bd = dd; bi = i; } });
  const h = j.hourly;
  return { temp: Math.round(h.temperature_2m[bi]), pop: h.precipitation_probability ? h.precipitation_probability[bi] : null, code: h.weather_code[bi] };
}
function wxAdvice(w) {
  const [, txt] = WMO(w.code);
  if (txt === "neve") return "Possibile neve all'arrivo: controlla gomme o catene.";
  if (txt === "temporale") return "Temporale previsto all'arrivo: guida con prudenza.";
  if (txt === "nebbia") return "Nebbia prevista: accendi i fendinebbia e tieni la distanza.";
  if (w.temp <= 1) return "Temperature vicino allo zero: attenzione al ghiaccio.";
  if (txt === "pioggia" || (w.pop != null && w.pop >= 60)) return "Probabile pioggia all'arrivo: porta l'ombrello.";
  return "";
}
async function fillWeather(lon, lat, when, label) {
  const el = $("#wxLine");
  if (!el) return;
  try {
    const w = await weatherAt(lon, lat, when);
    const el2 = $("#wxLine");
    if (!el2) return;
    const [ico, txt] = WMO(w.code);
    const tip = label === "Adesso" ? wxAdvice(w).replace(/ all'arrivo/g, "").replace("Possibile neve:", "Neve:") : wxAdvice(w);
    el2.innerHTML = `${ico} ${esc(label)}: <b>${w.temp}°</b>${txt ? ", " + txt : ""}${w.pop != null && w.pop >= 30 ? (/pioggi|temporale/.test(txt) ? ` · probabilità ${w.pop}%` : ` · pioggia ${w.pop}%`) : ""}${tip ? `<div class="wx-tip">${esc(tip)}</div>` : ""}`;
    if (state.view === "route") state.wxTip = tip ? tip.replace("all'arrivo", "a destinazione") : "";
  } catch {}
}

/* ---------- tempi in tempo reale per Casa e Lavoro ---------- */
const homeEta = new Map();
async function homeEtas() {
  const key = ttKey();
  if (!key || !state.me) return;
  const me = [state.me.lon, state.me.lat];
  const pl = LS.get("gm.places", {});
  for (const k of ["casa", "lavoro"]) {
    const p = pl[k];
    if (!p) continue;
    const dist = haversine(me, [p.lon, p.lat]);
    if (dist < 400 || dist > 250000) continue;
    let c = homeEta.get(k);
    if (!c || Date.now() - c.t > 180000 || haversine(c.from, me) > 600) {
      try {
        const s = (await tomtomRoutes(me, [p.lon, p.lat], key, { summary: true }))[0];
        c = { t: Date.now(), from: me, dur: s.travelTimeInSeconds, delay: s.trafficDelayInSeconds || 0 };
        homeEta.set(k, c);
      } catch { continue; }
    }
    const el = body.querySelector(`[data-eta="${k}"]`);
    if (el) { el.textContent = fmtDur(c.dur); el.style.color = c.delay > 600 ? "var(--red)" : c.delay > 180 ? "#b08300" : "var(--green)"; el.title = c.delay > 60 ? `+${fmtDur(c.delay)} per traffico` : "Traffico scorrevole"; }
  }
}

/* ---------- dopo ogni aggiornamento del pannello ---------- */
function afterRender(v) {
  if (v !== "list") clearListMarkers();
  if (v === "nav") renderMusicBar();
  if (v === "home") homeEtas();
  if (v === "place" && state.place) fillWeather(state.place.lon, state.place.lat, new Date(), "Adesso");
  if (v === "route" && state.mode === "car") { ztlRouteCheck(); ensureFuelPrice(); }
  if (v === "route" && state.routes.length && state.dest) {
    const r = state.routes[state.sel];
    const arr = new Date(Date.now() + r.duration * 1000);
    fillWeather(state.dest.lon, state.dest.lat, arr, `All'arrivo (${fmtClock(arr)})`);
    if (!r.transit) routeWeather(r); else rwxClear();
  } else if (v !== "nav") { rwxClear(); RWX.busy = ""; }
}

/* ---------- Meteo sul percorso: previsioni nel punto e all'ora in cui ci passi ---------- */
const RWX = { key: "", data: null, busy: "", markers: [] };
const rwxKey = (r) => r && r.coords && r.coords.length ? `${r.coords.length}|${r.coords[0].join()}|${r.coords[r.coords.length - 1].join()}|${Math.round(r.distance)}` : "";
// livello 0 = niente, 1 = attenzione, 2 = brutto, 3 = pericoloso
function rwxLevel(h) {
  const c = h.code, p = h.prec || 0;
  if (c >= 95) return { lvl: 3, e: "⛈️", txt: "temporale", tip: "rallenta e tieni più distanza" };
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { lvl: 3, e: "❄️", txt: "neve", tip: "servono gomme invernali o catene" };
  if ([56, 57, 66, 67].includes(c)) return { lvl: 3, e: "🧊", txt: "pioggia gelata", tip: "strada scivolosa, vai piano" };
  if (h.temp != null && h.temp <= 1 && (p > 0 || c >= 51)) return { lvl: 3, e: "🧊", txt: "ghiaccio", tip: "strada scivolosa, vai piano" };
  if (c === 45 || c === 48 || (h.vis != null && h.vis < 1000)) return { lvl: 2, e: "🌫️", txt: "nebbia", tip: "accendi i fendinebbia e tieni la distanza" };
  if (c === 65 || c === 82 || p >= 4) return { lvl: 2, e: "🌧️", txt: "pioggia forte", tip: "rallenta, rischio aquaplaning" };
  if (h.gust != null && h.gust >= 70) return { lvl: 2, e: "💨", txt: "vento forte", tip: "attenzione alle raffiche" };
  if ([61, 63, 80, 81].includes(c) || p >= 0.5) return { lvl: 1, e: "🌧️", txt: "pioggia", tip: "strada bagnata" };
  if (c >= 51 && c <= 55) return { lvl: 1, e: "🌦️", txt: "pioggerella", tip: "strada bagnata" };
  if (h.gust != null && h.gust >= 50) return { lvl: 1, e: "💨", txt: "raffiche di vento", tip: "attenzione alle raffiche" };
  if (h.temp != null && h.temp <= 1) return { lvl: 1, e: "🥶", txt: "possibile ghiaccio", tip: "attenzione nei tratti in ombra" };
  return { lvl: 0, e: WMO(c)[0], txt: WMO(c)[1] || "", tip: "" };
}
async function routeWeather(r, opt = {}) {
  const key = rwxKey(r);
  if (!key || r.distance < 3000) { RWX.key = key; RWX.data = null; rwxRender(); return; }
  const fresh = RWX.data && RWX.key === key && Date.now() - RWX.data.t < 10 * 60000;
  if (fresh) { rwxRender(); return; }
  if (RWX.busy === key) return;
  RWX.busy = key;
  rwxRender();
  try {
    const n = clamp(Math.ceil(r.distance / 8000), 2, 14);
    const start = opt.start || Date.now(), dur = r.duration;
    const pts = [];
    for (let k = 0; k <= n; k++) {
      const along = (k / n) * r.distance;
      pts.push({ along, pt: pointAtAlong(r, along).pt, t: start + (along / r.distance) * dur * 1000 });
    }
    const lat = pts.map((p) => p.pt[1].toFixed(3)).join(","), lon = pts.map((p) => p.pt[0].toFixed(3)).join(",");
    let j = await fetchJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m,precipitation,precipitation_probability,weather_code,wind_gusts_10m,visibility&timeformat=unixtime&timezone=GMT&forecast_days=3`, { timeout: 10000 });
    if (!Array.isArray(j)) j = [j];
    pts.forEach((p, i) => {
      const h = j[i] && j[i].hourly;
      if (!h || !h.time) return;
      let bi = 0, bd = Infinity;
      h.time.forEach((t, x) => { const dd = Math.abs(t * 1000 - p.t); if (dd < bd) { bd = dd; bi = x; } });
      const v = (a) => (a && a[bi] != null ? a[bi] : null);
      p.w = { code: v(h.weather_code) ?? 0, temp: v(h.temperature_2m), prec: v(h.precipitation), pop: v(h.precipitation_probability), gust: v(h.wind_gusts_10m), vis: v(h.visibility) };
      p.l = rwxLevel(p.w);
    });
    // tratti consecutivi con lo stesso maltempo
    const sec = [];
    pts.forEach((p, i) => {
      if (!p.l || !p.l.lvl) return;
      const last = sec[sec.length - 1];
      const half = r.distance / n / 2;
      if (last && last.txt === p.l.txt && last.lastI === i - 1) { last.to = Math.min(r.distance, p.along + half); last.lastI = i; last.toT = p.t; return; }
      sec.push({ ...p.l, from: Math.max(0, p.along - half), to: Math.min(r.distance, p.along + half), fromT: p.t, toT: p.t, lastI: i, mid: p.pt, name: "" });
    });
    sec.forEach((s) => { s.mid = pointAtAlong(r, (s.from + s.to) / 2).pt; });
    sec.sort((a, b) => a.from - b.from);
    if (RWX.busy !== key) return;
    RWX.key = key; RWX.data = { t: Date.now(), pts, sec, dist: r.distance };
    rwxRender();
    // nome del paese per i tratti più brutti
    const worst = [...sec].sort((a, b) => b.lvl - a.lvl).slice(0, 2);
    for (const s of worst) placeName(s.mid).then((nm) => { if (nm && RWX.data && RWX.data.sec.includes(s)) { s.name = nm; rwxRender(); } }).catch(() => {});
  } catch { if (RWX.busy === key) { RWX.busy = ""; rwxRender(true); } }
  finally { if (RWX.busy === key) RWX.busy = ""; }
}
function rwxClear() { RWX.markers.forEach((m) => m.remove()); RWX.markers = []; }
const kmTxt = (m) => (m < 1000 ? "subito" : `km ${Math.round(m / 1000)}`);
function rwxSecText(s, total) {
  const where = s.from < 800 ? (s.to >= total - 800 ? "su tutto il percorso" : `fino al km ${Math.round(s.to / 1000)}`) : s.to >= total - 800 ? `dal km ${Math.round(s.from / 1000)} all'arrivo` : `dal km ${Math.round(s.from / 1000)} al ${Math.round(s.to / 1000)}`;
  return `${where}${s.name ? ", zona " + s.name : ""} · verso le ${fmtClock(new Date(s.fromT))}`;
}
function rwxRender(failed) {
  const el = $("#rwx");
  const cur = state.nav ? state.nav.route : state.routes[state.sel];
  const d = cur && !cur.transit && rwxKey(cur) === RWX.key ? RWX.data : null;
  rwxClear();
  if (state.view === "route" || state.nav) {
    const passed = state.nav ? state.nav.along : -1;
    if (d && d.sec) for (const s of d.sec) {
      if (s.to < passed) continue;
      const mk = document.createElement("div");
      mk.className = "rwx-mk lvl" + s.lvl;
      mk.innerHTML = `<span class="emo">${s.e}</span>`;
      mk.title = s.txt;
      RWX.markers.push(new maplibregl.Marker({ element: mk }).setLngLat(s.mid).addTo(map));
    }
  }
  if (!el) return;
  if (!d) { el.innerHTML = failed ? "" : RWX.busy ? `<div class="rwx-load">Controllo il meteo lungo la strada…</div>` : ""; return; }
  const strip = d.pts.slice(0, -1).map((p, i) => { const q = d.pts[i + 1], l = [p.l, q.l].filter(Boolean).sort((a, b) => b.lvl - a.lvl)[0]; return `<span class="rwx-seg lvl${l ? l.lvl : 0}"></span>`; }).join("");
  const icons = d.pts.map((p, i) => p.l ? `<span class="rwx-ic" style="left:${(i / (d.pts.length - 1)) * 100}%">${p.l.lvl || i === 0 || i === d.pts.length - 1 ? p.l.e : ""}</span>` : "").join("");
  const temps = d.pts.filter((p) => p.w && p.w.temp != null).map((p) => p.w.temp);
  const tMin = temps.length ? Math.round(Math.min(...temps)) : null, tMax = temps.length ? Math.round(Math.max(...temps)) : null;
  const tr = tMin == null ? "" : tMin === tMax ? `${tMin}°` : `${tMin}°–${tMax}°`;
  const lines = d.sec.length
    ? d.sec.slice(0, 3).map((s) => `<div class="rwx-row lvl${s.lvl}"><span class="emo">${s.e}</span><div><b>${esc(s.txt.charAt(0).toUpperCase() + s.txt.slice(1))}</b> ${esc(rwxSecText(s, d.dist))}${state.mode === "car" && s.tip ? `<small>${esc(s.tip.charAt(0).toUpperCase() + s.tip.slice(1))}</small>` : ""}</div></div>`).join("") + (d.sec.length > 3 ? `<div class="rwx-more">+${d.sec.length - 3} altri tratti</div>` : "")
    : `<div class="rwx-row ok"><span class="emo">✅</span><div><b>Niente maltempo</b> lungo il percorso${tr ? ` · ${tr}` : ""}</div></div>`;
  el.innerHTML = `<div class="rwx-head"><span>Meteo sul percorso</span>${d.sec.length && tr ? `<small>${tr}</small>` : ""}</div>
    <div class="rwx-bar">${strip}${icons}</div><div class="rwx-ends"><small>Partenza</small><small>Arrivo</small></div>${lines}`;
}
// durante la guida: avviso a voce poco prima di entrare nel maltempo
function rwxNav(nv) {
  const r = nv.route;
  if (rwxKey(r) !== RWX.key) { if (!RWX.busy && !nv.sim) routeWeather(r, { start: Date.now() - (r.duration - remainingTime(r, nv.along)) * 1000 }); return; }
  const d = RWX.data;
  if (!d) return;
  const ahead = state.mode === "car" ? 6000 : 1500;
  d.sec.forEach((s, i) => {
    const k = "wx" + i + s.txt;
    if (nv.alerted[k] || s.to < nv.along) return;
    const dist = s.from - nv.along;
    if (dist > ahead) return;
    nv.alerted[k] = true;
    if (nv.sim && i > 2) return;
    const tra = dist < 300 ? "Qui" : `Tra ${voiceDist(dist)}`;
    speak(`${tra}, ${s.txt}${s.name ? " verso " + s.name : ""}.${state.mode === "car" && s.tip ? " " + s.tip.charAt(0).toUpperCase() + s.tip.slice(1) + "." : ""}`, false);
    toast(`${s.e} ${s.txt.charAt(0).toUpperCase() + s.txt.slice(1)} ${dist < 300 ? "adesso" : "tra " + fmtDist(dist)}`, 4500);
  });
  const passed = d.sec.filter((s) => s.to < nv.along).length;
  if (passed !== (nv.rwxPassed || 0)) { nv.rwxPassed = passed; rwxRender(); }
}

/* ---------- condividi l'orario di arrivo ---------- */
async function shareEta() {
  const nv = state.nav;
  if (!nv || !state.dest) return;
  const remT = remainingTime(nv.route, nv.along);
  const arr = new Date(Date.now() + remT * 1000);
  const text = `Sto arrivando a ${state.dest.name}: arrivo previsto alle ${fmtClock(arr)} (tra ${fmtDur(remT)}).`;
  const url = `${location.origin}${location.pathname}#${state.dest.lat.toFixed(6)},${state.dest.lon.toFixed(6)}`;
  if (navigator.share) navigator.share({ title: "Giro Mappe", text, url }).catch(() => {});
  else { try { await navigator.clipboard.writeText(`${text} ${url}`); toast("Messaggio copiato"); } catch { toast(text, 5000); } }
}

/* ---------- comandi vocali ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const micBtn = $("#micBtn");
async function voiceCommand(raw) {
  const t = raw.toLowerCase().replace(/^(ehi|hey|ok)\s+giro[,\s]*/, "").trim();
  if (await voiceQA(t)) { searchInput.value = ""; return; }
  const go = /^(portami|vai|andiamo|naviga|guidami|accompagnami|voglio andare|devo andare|fammi andare)\b/.test(t);
  const pl = LS.get("gm.places", {});
  // casa / lavoro
  if (/\bcasa\b/.test(t) && (go || /torn|casa$/.test(t))) { searchInput.value = ""; if (pl.casa) { speak("Ti porto a casa"); startDirections(pl.casa); } else toast("Imposta prima l'indirizzo di Casa"); return; }
  if (/\b(lavoro|ufficio)\b/.test(t) && (go || /(lavoro|ufficio)$/.test(t))) { searchInput.value = ""; if (pl.lavoro) { speak("Ti porto al lavoro"); startDirections(pl.lavoro); } else toast("Imposta prima l'indirizzo del Lavoro"); return; }
  // dov'è la mia auto
  if (/(auto|macchina)/.test(t) && /(dove|trova|parchegg|lasciat)/.test(t)) {
    searchInput.value = "";
    const car = LS.get("gm.car", null);
    if (car) { speak("Ecco dove hai lasciato l'auto"); showCarPlace(); }
    else speak("Non ho un parcheggio salvato");
    return;
  }
  // categorie: lungo il percorso se stai andando da qualche parte, altrimenti vicino a te
  const cat = CATS.find((c) => c.words.test(t));
  if (cat) {
    searchInput.value = "";
    if (state.nav || (state.view === "route" && state.routes.length && cat.id !== "parcheggio")) { speak(`Cerco ${cat.label.toLowerCase()} lungo il percorso`); openCategory(cat, "along"); }
    else if (state.view === "route" && cat.id === "parcheggio") { speak("Cerco parcheggi vicino all'arrivo"); openCategory(cat, "park"); }
    else { speak(`Cerco ${cat.label.toLowerCase()} vicino a te`); openCategory(cat, "near"); }
    return;
  }
  // un indirizzo o un luogo
  const q = t.replace(/^(portami|vai|andiamo|naviga|guidami|accompagnami|voglio andare|devo andare|fammi andare)\s*(verso|fino a|fino al|alla|allo|alle|all'|al|ai|a|in|dalla|dal|da)?\s+/, "").replace(/^(verso|fino a|alla|allo|alle|all'|al|ai|a|in|dalla|dal|da)$/, "").trim();
  if (!q) return;
  searchInput.value = q;
  $("#searchClear").classList.remove("hidden");
  try {
    const list = await geocode(q);
    if (go && list[0]) { closeSearch(); addRecent(list[0]); speak(`Ti porto a ${list[0].name}`); startDirections(list[0]); }
    else { searchInput.focus(); renderResults(list, "Nessun risultato"); }
  } catch { toast("Ricerca non disponibile"); }
}

/* ---------- Temperatura in tempo reale ---------- */
// se il telefono ha ancora la pagina vecchia in memoria, creo io gli elementi nuovi (così l'app non si blocca)
function ensureEl(id, tag, cls, html) {
  let el = document.getElementById(id);
  if (!el) { el = document.createElement(tag); el.id = id; el.className = cls; if (html) el.innerHTML = html; document.body.appendChild(el); }
  return el;
}
const wxChip = ensureEl("wxChip", "button", "wx-chip hidden");
const WXNOW = { data: null, at: null, t: 0, busy: false };
function wxIcon(code, day) { const [ico] = WMO(code); return !day && (code <= 2) ? "🌙" : ico; }
async function updateNowWeather(force) {
  const p = state.me ? [state.me.lon, state.me.lat] : (map.getZoom() >= 8 ? [map.getCenter().lng, map.getCenter().lat] : null);
  if (!p || WXNOW.busy) return;
  if (!force && WXNOW.data && Date.now() - WXNOW.t < 10 * 60000 && haversine(WXNOW.at, p) < 5000) return;
  WXNOW.busy = true;
  try {
    const j = await fetchJSON(`https://api.open-meteo.com/v1/forecast?latitude=${p[1].toFixed(3)}&longitude=${p[0].toFixed(3)}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day,relative_humidity_2m&hourly=temperature_2m,precipitation_probability,weather_code&daily=sunrise,sunset&forecast_days=2&timezone=auto`, { timeout: 8000 });
    WXNOW.data = j; WXNOW.at = p; WXNOW.t = Date.now();
    // alba e tramonto (ora locale del posto → istante vero)
    if (j.daily && j.daily.sunrise && j.daily.sunrise[0]) {
      const off = (j.utc_offset_seconds || 0) * 1000;
      SUN = { rise: new Date(Date.parse(j.daily.sunrise[0] + ":00Z") - off), set: new Date(Date.parse(j.daily.sunset[0] + ":00Z") - off) };
      refreshStyle();
    }
    const c = j.current;
    wxChip.innerHTML = `<span class="emo">${wxIcon(c.weather_code, c.is_day)}</span><b>${Math.round(c.temperature_2m)}°</b>`;
    wxChip.classList.remove("hidden");
    // con ghiaccio possibile lo dico anche in guida
    if (state.nav && !state.nav.sim && c.temperature_2m <= 1 && !state.nav.iceSaid) { state.nav.iceSaid = true; speak(`Fuori ci sono ${Math.round(c.temperature_2m)} gradi: attenzione al ghiaccio.`, false); }
  } catch (e) { console.warn("Meteo", e); }
  finally { WXNOW.busy = false; }
}
wxChip.onclick = () => {
  const j = WXNOW.data;
  if (!j) return;
  const c = j.current, [ico, txt] = WMO(c.weather_code);
  const nowIdx = Math.max(0, j.hourly.time.findIndex((t) => t >= c.time.slice(0, 13)));
  const hours = j.hourly.time.slice(nowIdx + 1, nowIdx + 9).map((t, k) => {
    const i = nowIdx + 1 + k, pop = j.hourly.precipitation_probability ? j.hourly.precipitation_probability[i] : null;
    return `<div class="wx-h"><small>${t.slice(11, 16)}</small><span class="emo">${WMO(j.hourly.weather_code[i])[0]}</span><b>${Math.round(j.hourly.temperature_2m[i])}°</b>${pop != null && pop >= 20 ? `<small class="pop">${pop}%</small>` : "<small>&nbsp;</small>"}</div>`;
  }).join("");
  const tip = wxAdvice({ temp: c.temperature_2m, code: c.weather_code, pop: j.hourly.precipitation_probability ? j.hourly.precipitation_probability[nowIdx] : null });
  openModal(`<div class="wx-big"><span class="emo">${wxIcon(c.weather_code, c.is_day)}</span><div><b>${Math.round(c.temperature_2m)}°</b><span>${esc(txt.charAt(0).toUpperCase() + txt.slice(1))}</span></div></div>
    <p>Percepita ${Math.round(c.apparent_temperature)}° · vento ${Math.round(c.wind_speed_10m)} km/h · umidità ${Math.round(c.relative_humidity_2m)}%${tip ? `<br><b style="color:#b06000">${esc(tip.replace(/ all'arrivo/g, "").replace("Possibile neve:", "Neve:"))}</b>` : ""}</p>
    <div class="wx-hours">${hours}</div>
    <p style="font-size:12px">Aggiornato alle ${fmtClock(new Date(WXNOW.t))} · Open-Meteo</p>
    <button class="btn" style="width:100%" data-close>Chiudi</button>`);
};
setInterval(() => { if (!document.hidden) updateNowWeather(); }, 60000);
map.on("moveend", () => { if (!state.me) updateNowWeather(); });

/* ---------- Limite di velocità della strada (OpenStreetMap) ---------- */
const SL = { ways: [], center: null, radius: 0, busy: false, cur: null, cand: null, candN: 0, lastMatch: 0, overSince: 0, said: {} };
const limitSign = ensureEl("limitSign", "div", "limit-sign hidden", `<span id="limitVal"></span>`);
function parseMaxspeed(v) {
  if (!v) return null;
  v = String(v).trim().toLowerCase();
  const zone = { "it:urban": 50, "it:rural": 90, "it:trunk": 110, "it:motorway": 130, "it:living_street": 10, "it:bicycle_road": 30, "it:zone30": 30, "it:school": 30 };
  if (zone[v]) return zone[v];
  const m = v.match(/^(\d+)\s*(mph)?/);
  if (!m) return null;
  return m[2] ? Math.round(+m[1] * 1.609) : +m[1];
}
const HW_DEFAULT = { motorway: 130, motorway_link: 80, living_street: 10 };
async function loadSpeedWays(here, speed) {
  if (SL.busy) return;
  SL.busy = true;
  const r = clamp((speed || 14) * 100, 1200, 4500); // più vai veloce, più strada carico
  const dLat = r / 111000, dLon = r / (111000 * Math.cos(here[1] * Math.PI / 180));
  const bb = `${(here[1] - dLat).toFixed(5)},${(here[0] - dLon).toFixed(5)},${(here[1] + dLat).toFixed(5)},${(here[0] + dLon).toFixed(5)}`;
  const hw = "motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service";
  const q = `[out:json][timeout:20];(way["highway"~"^(${hw})$"]["maxspeed"](${bb});way["highway"~"^(${hw})$"]["maxspeed:forward"](${bb});way["highway"~"^(${hw})$"]["maxspeed:type"](${bb});way["highway"~"^(motorway|motorway_link|living_street)$"](${bb}););out tags geom;`;
  for (const host of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try {
      const j = await fetchJSON(host, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 20000 });
      SL.ways = (j.elements || []).filter((w) => w.type === "way" && w.geometry && w.geometry.length > 1).map((w) => {
        const t = w.tags || {};
        const def = HW_DEFAULT[t.highway] || null;
        return { id: w.id, hw: t.highway, oneway: t.oneway === "yes" || t.highway === "motorway" || t.junction === "roundabout",
          max: parseMaxspeed(t.maxspeed) || parseMaxspeed(t["maxspeed:type"]) || def,
          fwd: parseMaxspeed(t["maxspeed:forward"]), bwd: parseMaxspeed(t["maxspeed:backward"]),
          name: t.name || t.ref || "", g: w.geometry.map((p) => [p.lon, p.lat]) };
      }).filter((w) => w.max || w.fwd || w.bwd);
      SL.center = here; SL.radius = r;
      break;
    } catch (e) { console.warn("Limiti di velocità", host, e); }
  }
  SL.busy = false;
}
// distanza (m) dal punto al segmento a-b, in metri locali
function segDist(p, a, b) {
  const kx = 111320 * Math.cos(p[1] * Math.PI / 180), ky = 110540;
  const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? clamp(-(ax * dx + ay * dy) / L, 0, 1) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function matchLimit(here, heading) {
  let best = null;
  for (const w of SL.ways) {
    for (let i = 1; i < w.g.length; i++) {
      const d = segDist(here, w.g[i - 1], w.g[i]);
      if (d > 22) continue;
      let dir = 0, pen = 0;
      if (heading != null) {
        const sb = bearing(w.g[i - 1], w.g[i]);
        const diff = Math.abs(((heading - sb + 540) % 360) - 180); // 0 = stesso verso
        dir = diff < 90 ? 1 : -1;
        const along = Math.min(diff, 180 - diff); // quanto la strada è allineata a dove vai
        pen = along > 50 ? 30 : along / 3;
        if (w.oneway && dir < 0) pen += 30;
      }
      const score = d + pen;
      if (!best || score < best.score) best = { score, w, dir };
    }
  }
  if (!best || best.score > 40) return null;
  const w = best.w;
  return { id: w.id + (best.dir < 0 ? "b" : "f"), max: (best.dir < 0 ? w.bwd : w.fwd) || w.max, name: w.name };
}
function speedLimitUpdate(pos) {
  if (state.mode !== "car") { limitSign.classList.add("hidden"); return; }
  const here = [pos.lon, pos.lat];
  if (!SL.busy && (!SL.center || haversine(SL.center, here) > SL.radius * 0.6)) loadSpeedWays(here, pos.speed);
  const m = SL.ways.length ? matchLimit(here, state.nav && state.nav.heading != null ? state.nav.heading : pos.heading) : null;
  // cambio limite solo dopo 2 conferme di fila (evito salti agli incroci)
  if (m) {
    if (SL.cand && SL.cand.id === m.id) SL.candN++; else { SL.cand = m; SL.candN = 1; }
    if (SL.candN >= 2 || !SL.cur) SL.cur = SL.cand;
    SL.lastMatch = Date.now();
  } else if (SL.cur && Date.now() - SL.lastMatch > 25000) SL.cur = null;
  const lim = SL.cur && SL.cur.max;
  limitSign.classList.toggle("hidden", !lim);
  if (lim) $("#limitVal").textContent = lim;
  const kmh = pos.speed != null ? pos.speed * 3.6 : 0;
  const over = lim && kmh > lim + Math.max(5, lim * 0.05);
  $("#speedBubble").classList.toggle("over", !!over);
  limitSign.classList.toggle("blink", !!over);
  if (over) {
    if (!SL.overSince) SL.overSince = Date.now();
    const key = SL.cur.id + ":" + lim;
    if (Date.now() - SL.overSince > 4000 && !SL.said[key]) {
      SL.said[key] = true;
      speak(`Attenzione, limite ${lim}. Stai andando a ${Math.round(kmh)}.`, false);
    }
  } else SL.overSince = 0;
}
function speedLimitReset() { SL.cur = null; SL.cand = null; SL.said = {}; SL.overSince = 0; limitSign.classList.add("hidden"); limitSign.classList.remove("blink"); }

/* ---------- Carburante: prezzi ufficiali (Ministero) e costo del viaggio ---------- */
const FUEL_NAMES = { b: "Benzina", g: "Diesel", l: "GPL", m: "Metano", e: "Elettrica" };
const FUEL_API = { b: "b", g: "g", l: "l", m: "m" };
const FUEL_DEFAULT = { b: 1.80, g: 1.70, l: 0.72, m: 1.45, e: 0.55 };
let fuelNat = LS.get("gm.fuelNat", null);
const apiBase = () => ((window.GIRO_MAPPE && window.GIRO_MAPPE.api) || "").replace(/\/$/, "");
const fuelApiOn = () => !!apiBase() && !!FUEL_API[settings.fuel];
const titleCase = (t) => String(t || "").toLowerCase().replace(/(^|[\s'’.-])(\p{L})/gu, (m, a, c) => a + c.toUpperCase());
const eur = (x) => x.toLocaleString("it-IT", { style: "currency", currency: "EUR", minimumFractionDigits: x < 10 ? 2 : 0, maximumFractionDigits: x < 10 ? 2 : 0 });
function fuelPrice() {
  return fuelNat && fuelNat.fuel === settings.fuel && Date.now() - fuelNat.t < 24 * 3600000 ? fuelNat.price : FUEL_DEFAULT[settings.fuel] || 1.8;
}
function tripCostValue(m) {
  const km = m / 1000;
  return settings.fuel === "e" ? km * (settings.kwh100 || 17) / 100 * fuelPrice() : km / (settings.kmpl || 15) * fuelPrice();
}
function tripCostHTML(r) {
  const cost = tripCostValue(r.distance);
  // pedaggio stimato: tariffa media autostradale italiana per le auto (circa 7,8 centesimi al km)
  const toll = r.tollM ? r.tollM / 1000 * 0.078 : 0;
  return `<div class="route-meta cost">💶 ≈ ${eur(cost)} di ${FUEL_NAMES[settings.fuel].toLowerCase()}${toll >= 0.5 ? ` + ~${eur(toll)} di pedaggio` : ""}</div>`;
}
function fuelItem(x) {
  const brand = titleCase(x.brand), name = titleCase(x.name);
  const price = x.self != null ? x.self : x.servito;
  return { name: brand && brand !== "Pompe Bianche" ? brand : name || "Distributore", sub: [brand && name && !name.toLowerCase().includes(brand.toLowerCase()) ? name : "", titleCase(x.addr), titleCase(x.city)].filter(Boolean).join(", "),
    price, selfTxt: x.self != null ? "self" : "servito", lon: x.lon, lat: x.lat, dist: x.dist, off: x.off, at: x.at, e: "⛽" };
}
async function fuelNear(center, rKm) {
  const j = await fetchJSON(`${apiBase()}/api/benzina?lat=${center[1].toFixed(4)}&lon=${center[0].toFixed(4)}&r=${rKm}&fuel=${FUEL_API[settings.fuel]}`, { timeout: 30000 });
  saveFuelNat(j);
  return { items: j.list.map(fuelItem), name: FUEL_NAMES[settings.fuel], date: j.date };
}
async function fuelAlong(coords) {
  const step = Math.max(1, Math.ceil(coords.length / 800));
  const points = coords.filter((_, i) => i % step === 0 || i === coords.length - 1).map((c) => [+c[0].toFixed(5), +c[1].toFixed(5)]);
  const r = await fetch(`${apiBase()}/api/benzina`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ points, fuel: FUEL_API[settings.fuel] }) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  saveFuelNat(j);
  return { items: j.list.map(fuelItem), name: FUEL_NAMES[settings.fuel], date: j.date };
}
function saveFuelNat(j) {
  const price = j.count >= 3 && j.avg ? j.avg : j.national;
  if (!price) return;
  fuelNat = { fuel: settings.fuel, price, t: Date.now() };
  LS.set("gm.fuelNat", fuelNat);
}
async function ensureFuelPrice() {
  if (!fuelApiOn() || ensureFuelPrice.busy) return;
  if (fuelNat && fuelNat.fuel === settings.fuel && Date.now() - fuelNat.t < 12 * 3600000) return;
  ensureFuelPrice.busy = true;
  try {
    const c = state.me ? [state.me.lon, state.me.lat] : biasPoint();
    const j = await fetchJSON(`${apiBase()}/api/benzina?lat=${c[1].toFixed(3)}&lon=${c[0].toFixed(3)}&r=5&fuel=${FUEL_API[settings.fuel]}`, { timeout: 30000 });
    saveFuelNat(j);
    if (state.view === "route") renderSheet();
  } catch (e) { console.warn("Prezzi carburante", e); }
  finally { ensureFuelPrice.busy = false; }
}

/* ---------- ZTL (zone a traffico limitato, da OpenStreetMap) ---------- */
const ZTL = { polys: [], center: null, busy: null, v: 0 };
function ringsFromRelation(members) {
  const segs = members.filter((m) => m.type === "way" && m.geometry && (m.role === "outer" || m.role === "")).map((m) => m.geometry.map((p) => [p.lon, p.lat]));
  const rings = [];
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
  while (segs.length) {
    let ring = segs.shift();
    let grew = true;
    while (!same(ring[0], ring[ring.length - 1]) && grew) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i], end = ring[ring.length - 1];
        if (same(s[0], end)) ring = ring.concat(s.slice(1));
        else if (same(s[s.length - 1], end)) ring = ring.concat(s.slice(0, -1).reverse());
        else continue;
        segs.splice(i, 1); grew = true; break;
      }
    }
    if (ring.length > 3) rings.push(ring);
  }
  return rings;
}
async function loadZTL(center) {
  if (ZTL.busy) return ZTL.busy;
  ZTL.busy = (async () => {
    const q = `[out:json][timeout:25];(way["boundary"="limited_traffic_zone"](around:15000,${center[1].toFixed(5)},${center[0].toFixed(5)});relation["boundary"="limited_traffic_zone"](around:15000,${center[1].toFixed(5)},${center[0].toFixed(5)}););out geom;`;
    for (const host of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
      try {
        const j = await fetchJSON(host, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 30000 });
        const seen = new Set(ZTL.polys.map((p) => p.id));
        for (const el of j.elements || []) {
          const id = el.type[0] + el.id;
          if (seen.has(id)) continue;
          const t = el.tags || {};
          const rings = el.type === "way" ? (el.geometry ? [el.geometry.map((p) => [p.lon, p.lat])] : []) : ringsFromRelation(el.members || []);
          if (!rings.length) continue;
          const all = rings.flat();
          ZTL.polys.push({ id, name: t.name || t["name:it"] || "", hours: t.opening_hours || t["motor_vehicle:conditional"] || t["access:conditional"] || t["description"] || "",
            rings, bbox: [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))] });
        }
        ZTL.center = center; ZTL.v++;
        drawZTL();
        refreshNavAlerts();
        break;
      } catch (e) { console.warn("ZTL", host, e); }
    }
    ZTL.busy = null;
  })();
  return ZTL.busy;
}
function drawZTL() {
  const src = map.getSource("ztl");
  if (!src) return;
  src.setData({ type: "FeatureCollection", features: ZTL.polys.map((z) => ({ type: "Feature", properties: { name: z.name }, geometry: { type: "Polygon", coordinates: z.rings.map((r) => (r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) ? r : r.concat([r[0]])) } })) });
}
map.on("style.load", () => {
  map.addSource("ztl", { type: "geojson", data: EMPTY_FC });
  const before = map.getLayer("route-alt-case") ? "route-alt-case" : undefined;
  map.addLayer({ id: "ztl-fill", type: "fill", source: "ztl", minzoom: 11, paint: { "fill-color": "#d93025", "fill-opacity": 0.07 } }, before);
  map.addLayer({ id: "ztl-line", type: "line", source: "ztl", minzoom: 11, paint: { "line-color": "#d93025", "line-width": 2, "line-opacity": 0.75, "line-dasharray": [2, 1.5] } }, before);
  drawZTL();
});
map.on("moveend", () => {
  if (map.getZoom() < 11) return;
  const c = [map.getCenter().lng, map.getCenter().lat];
  if (!ZTL.center || haversine(ZTL.center, c) > 10000) loadZTL(c);
});
function inRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inZTL = (z, p) => p[0] >= z.bbox[0] && p[0] <= z.bbox[2] && p[1] >= z.bbox[1] && p[1] <= z.bbox[3] && z.rings.some((r) => inRing(p, r));
// dove il percorso entra in una ZTL (se parti già dentro non conta)
function ztlOnRoute(r) {
  if (!r || !ZTL.polys.length) return [];
  if (r._ztlV === ZTL.v) return r._ztl;
  const out = [];
  for (const z of ZTL.polys) {
    let prev = null;
    for (let i = 0; i < r.coords.length; i++) {
      const c = r.coords[i];
      const ins = inZTL(z, c);
      if (ins && prev === false) { out.push({ id: z.id, name: z.name, hours: z.hours, along: r.cum ? r.cum[i] : 0, lon: c[0], lat: c[1] }); break; }
      prev = ins;
    }
  }
  r._ztl = out.sort((a, b) => a.along - b.along); r._ztlV = ZTL.v;
  return r._ztl;
}
function ztlRouteCheck() {
  const el = $("#ztlWarn");
  const r = state.routes[state.sel];
  if (!el || !r) return;
  const d = state.dest;
  if (d && (!ZTL.center || haversine(ZTL.center, [d.lon, d.lat]) > 8000) && !ZTL.busy) { loadZTL([d.lon, d.lat]).then(() => { if (state.view === "route") ztlRouteCheck(); }); return; }
  const z = ztlOnRoute(r)[0];
  el.innerHTML = z ? `<div class="ztl-warn"><span class="emo">🚫</span><div><b>Il percorso entra nella ZTL${z.name ? " «" + esc(z.name) + "»" : ""}</b>
    <small>${z.hours ? "Orari/regole: " + esc(z.hours.slice(0, 90)) : "Senza permesso rischi la multa: controlla orari e varchi."}</small>
    <button class="btn small" data-act="park-dest">🅿️ Parcheggi fuori</button></div></div>` : "";
}

/* ---------- Corsie agli svincoli (TomTom) ---------- */
const navLanesEl = (() => {
  let el = document.getElementById("navLanes");
  if (!el) { el = document.createElement("div"); el.id = "navLanes"; el.className = "nav-lanes hidden"; (document.getElementById("navBanner") || document.body).appendChild(el); }
  return el;
})();
const DIR_ANG = { STRAIGHT: 0, SLIGHT_RIGHT: 45, RIGHT: 90, SHARP_RIGHT: 135, LEFT: -90, SLIGHT_LEFT: -45, SHARP_LEFT: -135, U_TURN: -180, U_TURN_LEFT: -180, U_TURN_RIGHT: 180 };
function laneArrow(dir, color) {
  const a = (DIR_ANG[dir] ?? 0) * Math.PI / 180;
  const ex = 12 + 8 * Math.sin(a), ey = 12 - 8 * Math.cos(a);
  const h1 = a + 2.5, h2 = a - 2.5; // punte della freccia
  return `<path d="M12 22V12L${ex.toFixed(1)} ${ey.toFixed(1)}M${ex.toFixed(1)} ${ey.toFixed(1)}L${(ex + 4.5 * Math.sin(h1)).toFixed(1)} ${(ey - 4.5 * Math.cos(h1)).toFixed(1)}M${ex.toFixed(1)} ${ey.toFixed(1)}L${(ex + 4.5 * Math.sin(h2)).toFixed(1)} ${(ey - 4.5 * Math.cos(h2)).toFixed(1)}" stroke="${color}" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
}
function navLanes(nv) {
  const L = nv.route.lanes;
  const sec = L && L.find((x) => x.a - nv.along < 600 && x.b > nv.along - 10 && x.lanes.some((l) => l.f));
  if (!sec) { navLanesEl.classList.add("hidden"); nv.laneKey = null; return; }
  const key = sec.a + ":" + sec.b;
  if (nv.laneKey !== key) {
    nv.laneKey = key;
    navLanesEl.innerHTML = sec.lanes.map((l) => `<span class="lane ${l.f ? "on" : ""}"><svg viewBox="0 0 24 24">${l.d.filter((d) => d !== l.f).map((d) => laneArrow(d, l.f ? "rgba(255,255,255,.45)" : "rgba(255,255,255,.35)")).join("")}${l.f ? laneArrow(l.f, "#fff") : ""}</svg></span>`).join("");
  }
  navLanesEl.classList.remove("hidden");
}

/* ---------- Dov'è la mia auto: sticker sulla mappa e parcheggio automatico ---------- */
const CAR_COLORS = ["#1a73e8", "#d93025", "#188038", "#f9ab00", "#202124", "#ffffff", "#9334e6"];
function carStickerSVG(color) {
  const body = "M5 27c0-4 2.5-6 6-6.6l8.5-1.4 7.2-7.6c1.5-1.6 3.4-2.4 5.6-2.4h11.2c2.6 0 4.8 1.2 6.2 3.3l4.6 6.9 4.2.9c3.1.7 4.5 2.8 4.5 5.4v4.6c0 1.6-1.3 2.9-2.9 2.9H7.9C6.3 33 5 31.7 5 30.1z";
  return `<svg viewBox="0 0 68 46" aria-hidden="true">
    <g transform="rotate(-7 34 23)">
      <path d="${body}" fill="#fff" stroke="#fff" stroke-width="7" stroke-linejoin="round"/>
      <circle cx="19" cy="33" r="8.5" fill="#fff"/><circle cx="50" cy="33" r="8.5" fill="#fff"/>
      <path d="${body}" fill="${color}" stroke="rgba(0,0,0,.28)" stroke-width="1"/>
      <path d="M28.5 18.6l5.3-5.6c.9-.9 2-1.4 3.2-1.4h4.3v7z" fill="#cfe3ff" opacity=".95"/>
      <path d="M44.5 11.6h3c1.6 0 3 .8 3.9 2.1l3.3 4.9h-10.2z" fill="#cfe3ff" opacity=".95"/>
      <path d="M8 24.5h5" stroke="#fff3b0" stroke-width="2.4" stroke-linecap="round"/>
      <circle cx="19" cy="33" r="5.6" fill="#202124"/><circle cx="19" cy="33" r="2.2" fill="#bdc1c6"/>
      <circle cx="50" cy="33" r="5.6" fill="#202124"/><circle cx="50" cy="33" r="2.2" fill="#bdc1c6"/>
    </g>
    <circle cx="58" cy="9" r="8" fill="#1a73e8" stroke="#fff" stroke-width="2.5"/>
    <text x="58" y="13" text-anchor="middle" font-size="11" font-weight="800" style="fill:#fff;stroke:none" font-family="system-ui,sans-serif">P</text>
  </svg>`;
}
let carMk = null;
function drawCar() {
  const car = LS.get("gm.car", null);
  if (!car) { if (carMk) { carMk.remove(); carMk = null; } return; }
  if (!carMk) {
    const el = document.createElement("button");
    el.className = "car-sticker"; el.setAttribute("aria-label", "La tua auto");
    el.addEventListener("click", (ev) => { ev.stopPropagation(); showCarPlace(); });
    carMk = new maplibregl.Marker({ element: el, anchor: "bottom" });
  }
  carMk.getElement().innerHTML = carStickerSVG(settings.carColor);
  carMk.setLngLat([car.lon, car.lat]).addTo(map);
}
function showCarPlace() {
  const car = LS.get("gm.car", null);
  if (!car) { toast("Non ho un parcheggio salvato"); return; }
  showPlace({ name: "La tua auto", sub: `Parcheggiata ${ago(car.t)}${car.near ? " · vicino a " + car.near : ""}`, lon: car.lon, lat: car.lat, car: true }, true);
}
function carExtraHTML() {
  const car = LS.get("gm.car", null);
  if (!car) return "";
  const d = state.me ? haversine([state.me.lon, state.me.lat], [car.lon, car.lat]) : null;
  const why = { arrive: "Salvata quando sei arrivato", stop: "Salvata quando hai chiuso la guida", auto: "Riconosciuta da sola quando ti sei fermato", manual: "Salvata da te" }[car.why] || "Salvata";
  return `<div class="car-card">${carStickerSVG(settings.carColor)}
      <div><b>${d != null ? (d < 25 ? "Sei vicino all'auto" : `${fmtDist(d)} · circa ${fmtDur(d / 1.3)} a piedi`) : "Posizione salvata"}</b><small>${why} alle ${fmtClock(new Date(car.t))}</small></div></div>
    ${parkTimerHTML(car)}
    <input class="car-note" id="carNote" placeholder="Nota: es. piano -2, posto 45" value="${esc(car.note || "")}" maxlength="80" autocomplete="off">
    <div class="car-colors"><span>Sticker</span>${CAR_COLORS.map((c) => `<button class="car-col ${settings.carColor === c ? "on" : ""}" data-act="car-color" data-c="${c}" style="background:${c}" aria-label="Colore ${c}"></button>`).join("")}</div>
    <div class="row" style="margin-bottom:10px"><button class="btn small" data-act="car-move">📍 L'auto è qui</button><button class="btn small" data-act="car-forget">Ho ripreso l'auto</button></div>`;
}
body.addEventListener("input", (e) => {
  if (e.target.id !== "carNote") return;
  const c = LS.get("gm.car", null);
  if (c) { c.note = e.target.value.slice(0, 80); LS.set("gm.car", c); }
});
// salva il parcheggio; why = arrive | stop | auto | manual
function parkHere(p, near, why, note) {
  if (!p) return false;
  // chiudi la guida mentre sei ancora in movimento: non è un parcheggio (lo riconosco dopo, quando ti fermi)
  if (why === "stop" && p.speed != null && p.speed > 3) return false;
  const old = LS.get("gm.car", null);
  LS.set("gm.car", { lon: p.lon, lat: p.lat, t: Date.now(), near: near || "", note: note != null ? note : "", why });
  PARK.done = true;
  tripEnd();
  drawCar();
  if (why === "auto" || why === "stop") toast("🅿️ Ho salvato dove hai lasciato l'auto", 3500);
  else if (why === "manual") toast(old ? "Posizione dell'auto aggiornata 🅿️" : "Parcheggio salvato 🅿️");
  if (state.view === "home") renderSheet();
  return true;
}
// riconosce da solo quando smetti di guidare: eri sopra i 25 km/h e ti fermi (o ti allontani a piedi)
const PARK = { driveSince: 0, lastDrive: 0, stopAt: 0, stopPos: null, last: null, done: true };
function parkDetect(me) {
  if (!settings.autoPark) return;
  const now = me.t || Date.now();
  let v = me.speed;
  if (v == null && PARK.last) { const dt = (now - PARK.last.t) / 1000; if (dt > 0.8) v = haversine([PARK.last.lon, PARK.last.lat], [me.lon, me.lat]) / dt; }
  PARK.last = { lon: me.lon, lat: me.lat, t: now };
  if (v == null || me.acc > 60) return;
  if (v > 7) {
    if (!PARK.driveSince || now - PARK.lastDrive > 120000) PARK.driveSince = now;
    PARK.lastDrive = now; PARK.stopAt = 0; PARK.stopPos = null; PARK.done = false;
    return;
  }
  if (PARK.done || now - PARK.driveSince < 90000) return; // almeno un minuto e mezzo di guida
  if (v < 1.2 && !PARK.stopAt) { PARK.stopAt = now; PARK.stopPos = { lon: me.lon, lat: me.lat, speed: 0 }; }
  if (!PARK.stopAt) return;
  const walked = haversine([PARK.stopPos.lon, PARK.stopPos.lat], [me.lon, me.lat]) > 40 && v < 2.5;
  if (now - PARK.stopAt > 240000 || walked) {
    PARK.done = true;
    if (state.nav && !state.nav.arrived) return; // in navigazione ci pensano l'arrivo o la fine della guida
    parkHere(PARK.stopPos, "", "auto");
  }
}
// chiudi l'app (o blocchi il telefono) appena dopo aver guidato e sei fermo: salvo lì
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden" || !settings.autoPark || PARK.done || !state.me) return;
  if (state.nav && state.nav.sim) return;
  const stopped = state.me.speed == null ? PARK.stopAt : state.me.speed < 2;
  if (Date.now() - PARK.lastDrive < 180000 && Date.now() - PARK.driveSince > 90000 && stopped) parkHere(state.me, state.dest && state.dest.name, "auto");
});
drawCar();

/* =========================================================
 * Funzioni in più: 3D, mezzi pubblici, sharing, viaggio lungo, statistiche,
 * parcheggi e sosta, SOS, assistente vocale, classifica, Spotify
 * ======================================================= */
const sayIt = (x) => { speak(x, true); toast(x, 4500); };
const spokenDur = (s) => { const m = Math.max(1, Math.round(s / 60)); if (m < 60) return `${m} minut${m === 1 ? "o" : "i"}`; const h = Math.floor(m / 60), r = m % 60; return `${h} or${h === 1 ? "a" : "e"}${r ? ` e ${r} minuti` : ""}`; };
async function overpassQuery(q) {
  let last;
  for (const host of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try { return await fetchJSON(host, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 25000 }); }
    catch (e) { last = e; }
  }
  throw last;
}
async function placeName(c) {
  const key = ttKey();
  if (!key) return "";
  const j = await fetchJSON(`https://api.tomtom.com/search/2/reverseGeocode/${c[1].toFixed(5)},${c[0].toFixed(5)}.json?key=${encodeURIComponent(key)}&language=it-IT`, { timeout: 8000 });
  const a = j.addresses && j.addresses[0] && j.addresses[0].address;
  return a ? a.municipality || a.municipalitySubdivision || a.countrySecondarySubdivision || "" : "";
}

/* ---------- Edifici 3D e tratte dei mezzi sulla mappa ---------- */
map.on("style.load", () => {
  try {
    const st = map.getStyle();
    const ext = st.layers.filter((l) => l.type === "fill-extrusion");
    const bl = st.layers.find((l) => l["source-layer"] === "building");
    if (settings.build3d === false) ext.forEach((l) => map.setLayoutProperty(l.id, "visibility", "none"));
    else if (!ext.length && bl) {
      const dark = styleNow === "scuro";
      map.addLayer({ id: "giro-3d", type: "fill-extrusion", source: bl.source, "source-layer": "building", minzoom: 14.5,
        paint: { "fill-extrusion-color": dark ? "#2b3441" : "#ddd7cd",
          "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], 14.5, 0, 15.5, ["coalesce", ["get", "render_height"], ["get", "height"], 8]],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0], "fill-extrusion-opacity": 0.82 } },
        map.getLayer("ztl-fill") ? "ztl-fill" : map.getLayer("route-alt-case") ? "route-alt-case" : undefined);
    }
  } catch (e) { console.warn("3D", e); }
  map.addSource("transit-legs", { type: "geojson", data: EMPTY_FC });
  map.addLayer({ id: "transit-ride-case", type: "line", source: "transit-legs", filter: ["!=", ["get", "walk"], true], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#fff", "line-width": 10 } });
  map.addLayer({ id: "transit-ride", type: "line", source: "transit-legs", filter: ["!=", ["get", "walk"], true], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 6.5 } });
  map.addLayer({ id: "transit-walk", type: "line", source: "transit-legs", filter: ["==", ["get", "walk"], true], layout: { "line-cap": "round" }, paint: { "line-color": "#5f6368", "line-width": 4.5, "line-dasharray": [0.1, 1.8] } });
  drawTransitLegs();
});

/* ---------- Mezzi pubblici (Transitous) ---------- */
const TRANSIT_ICON = { BUS: "🚌", COACH: "🚌", TRAM: "🚋", SUBWAY: "🚇", METRO: "🚇", RAIL: "🚆", REGIONAL_RAIL: "🚆", REGIONAL_FAST_RAIL: "🚆", HIGHSPEED_RAIL: "🚄", LONG_DISTANCE: "🚄", NIGHT_RAIL: "🚆", SUBURBAN: "🚈", FERRY: "⛴️", FUNICULAR: "🚞", AERIAL_LIFT: "🚡", AREAL_LIFT: "🚡", CABLE_CAR: "🚡", AIRPLANE: "✈️", WALK: "🚶", BIKE: "🚲", RENTAL: "🛴", CAR: "🚗", OTHER: "🚐" };
const MODE_COLOR = { BUS: "#1a73e8", COACH: "#1a73e8", TRAM: "#e37400", SUBWAY: "#d93025", METRO: "#d93025", SUBURBAN: "#188038", FERRY: "#007b83", RENTAL: "#9334e6" };
const lineColor = (l) => { const c = l.routeColor; return c ? (c[0] === "#" ? c : "#" + c) : MODE_COLOR[l.mode] || "#188038"; };
const lineText = (l) => { const c = l.routeTextColor; return c ? (c[0] === "#" ? c : "#" + c) : "#fff"; };
function decodePoly(str, prec) {
  const f = Math.pow(10, prec || 6), out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => { let r = 0, sh = 1, b; do { b = str.charCodeAt(i++) - 63; r += (b & 31) * sh; sh *= 32; } while (b >= 32 && i <= str.length); return r % 2 ? -(r + 1) / 2 : r / 2; };
  while (i < str.length) { lat += next(); lon += next(); out.push([lon / f, lat / f]); }
  return out;
}
async function transitRoutes(a, b) {
  if (!apiBase()) throw new Error("Mezzi pubblici non disponibili su questo sito");
  let j;
  try { j = await fetchJSON(`${apiBase()}/api/mezzi?from=${a[1].toFixed(5)},${a[0].toFixed(5)}&to=${b[1].toFixed(5)},${b[0].toFixed(5)}`, { timeout: 30000 }); }
  catch (e) { throw new Error("Il servizio dei mezzi pubblici non risponde. Riprova tra poco."); }
  const its = (j.itineraries || []).filter((it) => it.legs && it.legs.some((l) => l.mode !== "WALK"));
  if (!its.length) throw new Error("Nessun collegamento con i mezzi pubblici trovato adesso (o i dati di questa zona non sono disponibili).");
  return its.slice(0, 5).map((it) => {
    const legs = it.legs.map((l) => ({ ...l, coords: l.geo && l.geo.p ? decodePoly(l.geo.p, l.geo.n) : [[l.from.lon, l.from.lat], [l.to.lon, l.to.lat]] }));
    const coords = legs.flatMap((l) => l.coords);
    const cum = cumDist(coords);
    return { coords, cum, distance: cum[cum.length - 1], duration: it.duration, baseDuration: it.duration, rawDuration: it.duration, factor: 1,
      steps: [], traffic: [], live: false, source: "transit", transit: { ...it, legs }, via: "" };
  });
}
function lineChip(l) {
  if (l.mode === "WALK") return `<span class="tl walk">🚶 ${Math.max(1, Math.round(l.duration / 60))}′</span>`;
  return `<span class="tl" style="background:${esc(lineColor(l))};color:${esc(lineText(l))}">${TRANSIT_ICON[l.mode] || "🚌"} ${esc(l.routeShortName || l.displayName || (l.rental && l.rental.systemName) || "")}</span>`;
}
function transitOptHTML(r, i) {
  const it = r.transit, dep = new Date(it.startTime), arr = new Date(it.endTime);
  const wait = Math.round((dep - Date.now()) / 60000);
  const chips = it.legs.filter((l) => !(l.mode === "WALK" && l.duration < 90)).map(lineChip).join(`<span class="tl-sep">›</span>`);
  return `<button class="route-opt ${i === state.sel ? "on" : ""}" data-act="sel-route" data-i="${i}">
    <div style="min-width:0;flex:1">
      <div class="route-time t-ok">${fmtDur(it.duration)}</div>
      <div class="route-meta">${fmtClock(dep)} → ${fmtClock(arr)} · ${it.transfers ? `${it.transfers} camb${it.transfers > 1 ? "i" : "io"}` : "diretto"}${wait > 1 && wait < 180 ? ` · parti tra ${wait} min` : ""}</div>
      <div class="tl-row">${chips}</div>
    </div></button>`;
}
function transitDetailHTML(r) {
  const it = r.transit;
  const firstRide = it.legs.find((l) => l.mode !== "WALK");
  return `<div class="tt-legs">${it.legs.map((l) => {
    const dep = new Date(l.startTime), arr = new Date(l.endTime);
    if (l.mode === "WALK") return `<div class="tt-leg walk"><span class="tt-ico">🚶</span><div>A piedi ${fmtDur(l.duration)}${l.distance ? " · " + fmtDist(l.distance) : ""}<small>fino a ${esc(l.to.name || "destinazione")}</small></div></div>`;
    return `<div class="tt-leg"><span class="tt-badge" style="background:${esc(lineColor(l))};color:${esc(lineText(l))}">${TRANSIT_ICON[l.mode] || "🚌"} ${esc(l.routeShortName || l.displayName || "")}</span>
      <div><b>${fmtClock(dep)} · ${esc(l.from.name || "")}</b>${l.from.track ? ` · binario ${esc(l.from.track)}` : ""}
      <small>${l.headsign ? "direzione " + esc(l.headsign) + " · " : ""}${l.stops + 1} fermat${l.stops ? "e" : "a"} · ${fmtDur(l.duration)}${l.realTime ? ` · <span class="live">in tempo reale</span>` : ""}${l.agencyName ? " · " + esc(l.agencyName) : ""}</small>
      <b>${fmtClock(arr)} · ${esc(l.to.name || "")}</b></div></div>`;
  }).join("")}</div>
  ${firstRide && it.legs[0].mode === "WALK" ? `<div class="row"><button class="btn go" data-act="transit-walk">🚶 Portami alla fermata</button></div>` : ""}
  <div class="sh-sub" style="font-size:12px;margin:8px 0 0">Linee e orari: <a href="https://transitous.org/sources/" target="_blank" rel="noopener" style="color:var(--blue)">Transitous</a> e aziende di trasporto · © OpenStreetMap. Controlla sempre gli avvisi dell'azienda.</div>`;
}
function drawTransitLegs() {
  const src = map.getSource && map.getSource("transit-legs");
  if (!src) return;
  const r = !state.nav && state.mode === "transit" && state.view === "route" && state.routes[state.sel];
  if (!r || !r.transit) { src.setData(EMPTY_FC); return; }
  src.setData({ type: "FeatureCollection", features: r.transit.legs.filter((l) => l.coords.length > 1).map((l) => ({ type: "Feature", properties: { walk: l.mode === "WALK", color: lineColor(l) }, geometry: { type: "LineString", coordinates: l.coords } })) });
}

/* ---------- Monopattini e bici in sharing ---------- */
const FORM = { BICYCLE: ["🚲", "Bici"], CARGO_BICYCLE: ["🚲", "Bici cargo"], SCOOTER_STANDING: ["🛴", "Monopattino"], SCOOTER: ["🛴", "Monopattino"], SCOOTER_SEATED: ["🛵", "Scooter"], MOPED: ["🛵", "Scooter"], CAR: ["🚗", "Auto"], OTHER: ["🛺", "Mezzo"] };
async function openSharing() {
  const center = biasPoint();
  const back = state.view === "list" && state.list ? state.list.back : state.view;
  state.list = { kind: "near", cat: { id: "sharing" }, back, loading: true, items: [], title: "Monopattini e bici in sharing", sub: "Mezzi liberi vicino a te" };
  state.view = "list"; renderSheet();
  const L = state.list;
  try {
    if (!apiBase()) throw new Error("no api");
    const j = await fetchJSON(`${apiBase()}/api/mezzi?rentals=1&lat=${center[1].toFixed(5)}&lon=${center[0].toFixed(5)}&r=700`, { timeout: 25000 });
    const prov = Object.fromEntries((j.providers || []).map((p) => [p.id, p]));
    const items = [];
    for (const v of j.vehicles || []) {
      const f = FORM[v.formFactor] || FORM.OTHER, p = prov[v.providerId] || {};
      items.push({ e: f[0], name: `${f[1]}${p.name ? " " + p.name : ""}`, sub: /ELECTRIC/i.test(v.propulsionType || "") ? "Elettrico · libero adesso" : "Libero adesso",
        lon: v.lon, lat: v.lat, link: v.rentalUriIOS || v.rentalUriWeb || p.url || "", linkName: p.name || "l'app", dist: haversine(center, [v.lon, v.lat]) });
    }
    for (const s of j.stations || []) {
      const p = prov[s.providerId] || {};
      const n = s.numVehiclesAvailable ?? s.vehiclesAvailable ?? s.numBikesAvailable ?? null;
      if (n === 0) continue;
      items.push({ e: "🚉", name: s.name ? `Stazione ${s.name}` : `Stazione ${p.name || ""}`, sub: `${p.name ? p.name + " · " : ""}${n != null ? n + " mezzi disponibili" : "stazione di noleggio"}`,
        lon: s.lon, lat: s.lat, link: s.rentalUriIOS || s.rentalUriWeb || p.url || "", linkName: p.name || "l'app", dist: haversine(center, [s.lon, s.lat]) });
    }
    items.sort((a, b) => a.dist - b.dist);
    if (state.list !== L) return;
    L.items = items.slice(0, 40);
    const provs = [...new Set(items.map((i) => i.linkName).filter((x) => x && x !== "l'app"))];
    L.sub = items.length ? `${items.length} mezzi entro 700 m${provs.length ? " · " + provs.slice(0, 4).join(", ") : ""} · dati Transitous/operatori` : "Nessun mezzo libero qui vicino, oppure gli operatori di questa città non pubblicano i dati.";
  } catch (e) { if (state.list !== L) return; L.error = "Sharing non disponibile ora."; }
  L.loading = false; renderSheet(); drawListMarkers();
}

/* ---------- Viaggio lungo: soste ogni 2 ore e meteo lungo la strada ---------- */
let tripPlan = null;
function longTripHTML(r) {
  const n = Math.floor(r.duration / 7200);
  return `<div class="trip-card"><span class="emo">🛣️</span><div><b>Viaggio lungo · ${fmtDur(r.duration)}</b>
    <small>${n ? `Ti consiglio ${n === 1 ? "una sosta" : n + " soste"} (una ogni 2 ore). ` : ""}Aree di servizio e meteo lungo la strada.</small>
    <button class="btn small" data-act="trip-plan">Pianifica il viaggio</button></div></div>`;
}
async function planTrip() {
  const r = state.routes[state.sel];
  if (!r) return;
  openModal(`<h2>Il tuo viaggio</h2><p>Cerco aree di servizio e meteo lungo la strada…</p><div class="when-skel"></div>`);
  const start = Date.now(), dur = r.duration, total = r.distance;
  const at = (frac) => { const target = frac * total; let i = r.cum.findIndex((c) => c >= target); if (i < 0) i = r.coords.length - 1; return i; };
  const jobs = [];
  const n = Math.min(4, Math.floor(dur / 7200));
  for (let k = 1; k <= n; k++) {
    const frac = (k * 7200 - 600) / dur;
    if (frac >= 0.93) break;
    const i = at(frac);
    const seg = r.coords.filter((_, j) => r.cum[j] >= r.cum[i] - 25000 && r.cum[j] <= r.cum[i] + 10000);
    const t = new Date(start + frac * dur * 1000);
    jobs.push((ttKey() ? ttAlongRoute({ q: "area di servizio", set: "7395", e: "☕" }, seg) : Promise.resolve([])).then((list) => ({ k, t, list })).catch(() => ({ k, t, list: [] })));
  }
  const wxJobs = [0.25, 0.5, 0.75, 1].map(async (f) => {
    const c = r.coords[at(f)], when = new Date(start + f * dur * 1000);
    const [w, name] = await Promise.all([weatherAt(c[0], c[1], when).catch(() => null), placeName(c).catch(() => "")]);
    return { f, when, w, name };
  });
  const [stops, wx] = await Promise.all([Promise.all(jobs), Promise.all(wxJobs)]);
  tripPlan = stops;
  const stopsHTML = stops.length ? stops.map((s) => {
    const best = s.list[0];
    return `<div class="tp-row"><span class="tp-t">${fmtClock(s.t)}</span><div><b>Sosta ${s.k}</b><small>${best ? esc(best.name) + (best.detour != null && best.detour > 60 ? ` · +${fmtDur(best.detour)}` : "") : "Nessuna area di servizio trovata in quel tratto"}</small></div>${best ? `<button class="btn small" data-trip-stop="${s.k}">Aggiungi</button>` : ""}</div>`;
  }).join("") : `<p>Viaggio sotto le 2 ore e mezza: nessuna sosta necessaria.</p>`;
  const wxHTML = wx.map((x) => {
    if (!x.w) return "";
    const [ico, txt] = WMO(x.w.code), tip = wxAdvice(x.w);
    return `<div class="tp-row"><span class="tp-t">${fmtClock(x.when)}</span><div><b>${esc(x.name || (x.f === 1 ? state.dest.name : "Lungo la strada"))}</b><small>${ico} ${x.w.temp}°${txt ? " · " + txt : ""}${x.w.pop != null && x.w.pop >= 30 ? ` · pioggia ${x.w.pop}%` : ""}${tip ? `<br><span style="color:#b06000">${esc(tip.replace(/ all'arrivo/g, ""))}</span>` : ""}</small></div></div>`;
  }).join("");
  openModal(`<h2>Il tuo viaggio · ${fmtDur(dur)}</h2>
    <p>${fmtDist(total)} · arrivo verso le ${fmtClock(new Date(start + dur * 1000))}${r.tollM > 1000 ? ` · pedaggio stimato ~${eur(r.tollM / 1000 * 0.078)}` : ""}</p>
    <div class="section-t">Soste consigliate</div>${stopsHTML}
    <div class="section-t">Meteo lungo la strada</div>${wxHTML || "<p>Meteo non disponibile ora.</p>"}
    <button class="btn" style="width:100%;margin-top:10px" data-close>Chiudi</button>`);
}

/* ---------- Statistiche e punteggio di guida ---------- */
const TRIP = { cur: null, last: null };
function tripRecord(me) {
  if (!me || (state.nav && state.nav.sim)) return;
  const v = me.speed, t = me.t || Date.now();
  let c = TRIP.cur;
  if (!c) {
    if (v != null && v > 7 && (!state.nav || state.mode === "car")) TRIP.cur = { start: t, last: { lon: me.lon, lat: me.lat, t, v }, km: 0, moving: 0, slow: 0, brakes: 0, fast: 0, max: 0, still: 0 };
    return;
  }
  const p = c.last, dt = (t - p.t) / 1000;
  if (dt <= 0) return;
  if (me.acc < 40) { const d = haversine([p.lon, p.lat], [me.lon, me.lat]); if (d < 70 * dt) c.km += d / 1000; }
  const vv = v != null ? v : 0;
  if (vv > 1.5) { c.moving += dt; c.still = 0; } else if (!c.still) c.still = t;
  if (vv > 0.5 && vv < 4) c.slow += dt; // a passo d'uomo: coda
  if (p.v != null && v != null && dt >= 0.8 && dt < 4 && p.v > 8 && (p.v - v) / dt > 3.5) c.brakes++; // frenata brusca
  const lim = SL.cur && SL.cur.max;
  if (lim && vv * 3.6 > lim + 5) c.fast += dt;
  c.max = Math.max(c.max, vv * 3.6);
  c.last = { lon: me.lon, lat: me.lat, t, v };
  if (c.still && t - c.still > 10 * 60000) tripEnd();
}
function tripScore(t) {
  const brakes100 = t.brakes / Math.max(t.km, 10) * 100;
  const fastPct = t.fast / Math.max(t.min * 60, 60) * 100;
  return Math.round(clamp(100 - Math.min(45, brakes100 * 1.5) - Math.min(45, fastPct * 1.2), 0, 100));
}
function tripEnd() {
  const c = TRIP.cur;
  TRIP.cur = null;
  if (!c || c.km < 0.5) return;
  const trip = { start: c.start, end: c.last.t, km: +c.km.toFixed(2), min: Math.max(1, Math.round((c.last.t - c.start) / 60000)), slow: Math.round(c.slow / 60), brakes: c.brakes, fast: Math.round(c.fast), max: Math.round(c.max), cost: +tripCostValue(c.km * 1000).toFixed(2) };
  trip.score = tripScore(trip);
  const all = LS.get("gm.trips", []);
  all.push(trip);
  LS.set("gm.trips", all.slice(-300));
  TRIP.last = trip;
}
const scoreCls = (s) => (s >= 85 ? "good" : s >= 65 ? "mid" : "bad");
function tripSummaryHTML() {
  const t = TRIP.last;
  if (!t || Date.now() - t.end > 5 * 60000) return "";
  return `<div class="trip-sum"><span class="score ${scoreCls(t.score)}">${t.score}</span><div><b>Viaggio: ${t.km.toLocaleString("it-IT", { maximumFractionDigits: 1 })} km · ${fmtDur(t.min * 60)}</b>
    <small>${t.slow ? `${t.slow} min in coda · ` : ""}${t.brakes ? `${t.brakes} frenat${t.brakes > 1 ? "e" : "a"} brusc${t.brakes > 1 ? "he" : "a"} · ` : ""}≈ ${eur(t.cost)}</small></div></div>`;
}
function openStats() {
  const all = LS.get("gm.trips", []);
  const now = new Date(), m0 = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const month = all.filter((t) => t.start >= m0);
  const sum = (a, k) => a.reduce((s, t) => s + (t[k] || 0), 0);
  const km = sum(month, "km"), min = sum(month, "min");
  const score = month.length ? Math.round(month.reduce((s, t) => s + t.score * t.km, 0) / Math.max(km, 0.1)) : null;
  const brakes = sum(month, "brakes"), fastMin = Math.round(sum(month, "fast") / 60);
  const tips = [];
  if (month.length && brakes / Math.max(km, 10) * 100 > 5) tips.push("Molte frenate brusche: tieni più distanza da chi ti precede e anticipa i semafori.");
  if (fastMin > 5) tips.push(`Sei stato sopra il limite per ${fastMin} minuti questo mese: attenzione agli autovelox.`);
  if (sum(month, "slow") > 60) tips.push(`Hai passato ${Math.round(sum(month, "slow") / 60)} ore in coda: prova «Quando partire» prima dei viaggi abituali.`);
  const last = all.slice(-10);
  openModal(`<h2>📊 Le tue statistiche</h2>
    ${month.length ? `<div class="st-hero"><span class="score big ${scoreCls(score)}">${score}</span><div><b>Punteggio di guida del mese</b><small>${score >= 85 ? "Guida molto fluida e sicura 👏" : score >= 65 ? "Buona guida, si può migliorare" : "Guida un po' nervosa: occhio a frenate e velocità"}</small></div></div>
    <div class="stats"><div><small>Km</small><b>${km.toLocaleString("it-IT", { maximumFractionDigits: 0 })}</b></div><div><small>Alla guida</small><b>${fmtDur(min * 60)}</b></div><div><small>In coda</small><b>${fmtDur(sum(month, "slow") * 60)}</b></div><div><small>Viaggi</small><b>${month.length}</b></div><div><small>Spesa stimata</small><b>${eur(sum(month, "cost"))}</b></div><div><small>Frenate brusche</small><b>${brakes}</b></div></div>
    ${tips.length ? `<div class="section-t">Consigli</div>${tips.map((t) => `<p style="margin:4px 0">• ${esc(t)}</p>`).join("")}` : ""}
    <div class="section-t">Ultimi viaggi</div>
    ${last.slice().reverse().map((t) => `<div class="tp-row"><span class="score ${scoreCls(t.score)}">${t.score}</span><div><b>${new Date(t.start).toLocaleDateString("it-IT", { day: "numeric", month: "short" })} · ${fmtClock(new Date(t.start))}</b><small>${t.km.toLocaleString("it-IT", { maximumFractionDigits: 1 })} km · ${fmtDur(t.min * 60)} · max ${t.max} km/h${t.slow ? ` · ${t.slow} min in coda` : ""}</small></div></div>`).join("")}`
    : `<p>Ancora nessun viaggio registrato questo mese. Le statistiche si raccolgono da sole quando guidi con l'app aperta (anche senza navigatore).</p>`}
    <p style="font-size:12px">Calcolate dal GPS del telefono, restano solo su questo telefono. La spesa usa il consumo impostato in «La tua auto».</p>
    <button class="btn" style="width:100%" data-close>Chiudi</button>`);
}

/* ---------- Parcheggi con tariffe (OpenStreetMap) e promemoria della sosta ---------- */
async function osmParking(center) {
  const q = `[out:json][timeout:20];nwr["amenity"="parking"]["access"!~"^(private|customers|no|permit)$"](around:800,${center[1].toFixed(5)},${center[0].toFixed(5)});out center tags 80;`;
  const j = await overpassQuery(q);
  const KIND = { underground: "Sotterraneo", "multi-storey": "Multipiano", surface: "All'aperto", street_side: "Su strada", lane: "Su strada", rooftop: "Sul tetto" };
  return (j.elements || []).map((e) => {
    const t = e.tags || {}, lat = e.lat ?? (e.center && e.center.lat), lon = e.lon ?? (e.center && e.center.lon);
    if (lat == null) return null;
    const fee = t.fee === "yes" ? (t.charge ? `A pagamento · ${t.charge}` : "A pagamento") : t.fee === "no" ? "Gratis" : "";
    const kind = KIND[t.parking] || "";
    return { e: t.fee === "no" ? "🆓" : "🅿️", name: t.name || kind || "Parcheggio", sub: [fee, t.capacity ? `${t.capacity} posti` : "", t.name && kind ? kind : "", t.opening_hours ? "orari " + t.opening_hours : ""].filter(Boolean).join(" · ") || "Parcheggio", lon, lat, cap: +t.capacity || 0 };
  }).filter(Boolean)
    .filter((p) => p.cap === 0 || p.cap >= 5)
    .sort((a, b) => haversine(center, [a.lon, a.lat]) - haversine(center, [b.lon, b.lat])).slice(0, 25);
}
function parkTimerHTML(car) {
  const left = car.until ? car.until - Date.now() : 0;
  return `<div class="park-timer">
    <div>${car.until ? (left > 0 ? `⏱️ Sosta pagata fino alle <b>${fmtClock(new Date(car.until))}</b> · mancano ${fmtDur(left / 1000)}` : `⏰ <b style="color:var(--red)">Sosta scaduta alle ${fmtClock(new Date(car.until))}</b>`) : "⏱️ Hai pagato la sosta? Ti avviso 10 minuti prima della scadenza."}</div>
    <div class="chips" style="margin-top:8px">
      <button class="chip" data-act="park-add" data-m="30">+30 min</button><button class="chip" data-act="park-add" data-m="60">+1 ora</button><button class="chip" data-act="park-add" data-m="120">+2 ore</button>
      <label class="chip" style="gap:6px">alle <input type="time" id="parkUntil" class="park-time" value="${car.until ? new Date(car.until).toTimeString().slice(0, 5) : ""}"></label>
      ${car.until ? `<button class="chip" data-act="park-ics">📅 Calendario</button><button class="chip" data-act="park-clear">Togli</button>` : ""}
    </div></div>`;
}
function setParkUntil(ts) {
  const c = LS.get("gm.car", null);
  if (!c) return;
  c.until = ts; c.w10 = false; c.wEnd = false;
  LS.set("gm.car", c);
  try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch {}
  toast(`Ti avviso alle ${fmtClock(new Date(ts - 600000))}, 10 minuti prima`);
  showCarPlace();
}
function notifyLocal(title, body) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    if (navigator.serviceWorker && navigator.serviceWorker.ready) navigator.serviceWorker.ready.then((r) => r.showNotification(title, { body, icon: "icons/icon-192.png", tag: "giro-sosta" })).catch(() => new Notification(title, { body }));
    else new Notification(title, { body });
  } catch {}
}
setInterval(() => {
  const c = LS.get("gm.car", null);
  if (!c || !c.until) return;
  const left = c.until - Date.now();
  if (left <= 600000 && left > 0 && !c.w10) { c.w10 = true; LS.set("gm.car", c); sayIt("La sosta scade tra 10 minuti"); notifyLocal("🅿️ La sosta scade tra 10 minuti", `Alle ${fmtClock(new Date(c.until))}${c.note ? " · " + c.note : ""}`); }
  if (left <= 0 && !c.wEnd) { c.wEnd = true; LS.set("gm.car", c); sayIt("La sosta è scaduta"); notifyLocal("⏰ Sosta scaduta", "Rinnova la sosta o sposta l'auto"); }
}, 20000);
function parkICS() {
  const c = LS.get("gm.car", null);
  if (!c || !c.until) return;
  const z = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Giro Mappe//IT", "BEGIN:VEVENT", `UID:sosta-${c.t}@giro-mappe`, `DTSTAMP:${z(Date.now())}`, `DTSTART:${z(c.until)}`, `DTEND:${z(c.until + 300000)}`,
    "SUMMARY:🅿️ Scade la sosta", `DESCRIPTION:Auto parcheggiata${c.note ? " - " + c.note.replace(/[\r\n,;]/g, " ") : ""}. https://maps.apple.com/?ll=${c.lat},${c.lon}`,
    "BEGIN:VALARM", "TRIGGER:-PT10M", "ACTION:DISPLAY", "DESCRIPTION:La sosta scade tra 10 minuti", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  a.download = "sosta.ics";
  document.body.appendChild(a); a.click(); a.remove();
}
body.addEventListener("change", (e) => {
  if (e.target.id !== "parkUntil" || !e.target.value) return;
  const [h, m] = e.target.value.split(":").map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d < Date.now() - 60000) d.setDate(d.getDate() + 1);
  setParkUntil(d.getTime());
});

/* ---------- SOS incidente ---------- */
let sosHit = 0, sosOn = false, sosTimer = null;
function sosStart() {
  if (sosOn || !settings.sosOn) return;
  sosOn = true;
  window.addEventListener("devicemotion", onMotion);
}
function onMotion(e) {
  const a = e.acceleration && e.acceleration.x != null ? e.acceleration : null;
  const g = a ? Math.hypot(a.x || 0, a.y || 0, a.z || 0) : e.accelerationIncludingGravity ? Math.abs(Math.hypot(e.accelerationIncludingGravity.x || 0, e.accelerationIncludingGravity.y || 0, e.accelerationIncludingGravity.z || 0) - 9.81) : 0;
  if (g < 30) return; // circa 3 g: un urto forte, non una buca
  const v = state.me && state.me.speed;
  const driving = (v != null && v > 7) || Date.now() - PARK.lastDrive < 6000;
  if (!driving || Date.now() - sosHit < 90000) return;
  sosHit = Date.now();
  // se dopo l'urto l'auto è ferma, chiedo se va tutto bene
  setTimeout(() => { const v2 = state.me && state.me.speed; if (v2 == null || v2 < 3) sosAlert(false); }, 4000);
}
function sosAlert(test) {
  const el = ensureEl("sosScreen", "div", "sos-screen hidden");
  const p = state.me;
  const link = p ? `https://maps.apple.com/?ll=${p.lat.toFixed(6)},${p.lon.toFixed(6)}` : "";
  const msg = `Ho avuto un possibile incidente stradale.${p ? " Sono qui: " + link : ""} (messaggio da Giro Mappe)`;
  const phone = (settings.sosPhone || "").replace(/[^\d+]/g, "");
  let left = 30;
  const draw = () => {
    el.innerHTML = `<div class="sos-box">
      <div class="sos-ico">🚨</div>
      <h2>${test ? "Prova SOS" : "Hai avuto un incidente?"}</h2>
      <p>${left > 0 ? `Se non rispondi, tra <b>${left}</b> secondi ti preparo le chiamate di emergenza.` : "Tocca un pulsante: il telefono non può chiamare o scrivere da solo, serve il tuo tocco."}</p>
      <button class="btn sos-ok" data-sos="ok">Sto bene</button>
      <a class="btn sos-call" href="tel:112">📞 Chiama il 112</a>
      ${phone ? `<a class="btn sos-msg" href="sms:${esc(phone)}&body=${encodeURIComponent(msg)}">💬 Avvisa ${esc(settings.sosName || "il contatto")}</a>` : `<p style="font-size:13px">Aggiungi un contatto di emergenza in ☰ → SOS incidente.</p>`}
      ${p ? `<p style="font-size:13px">La tua posizione: ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</p>` : ""}</div>`;
  };
  draw();
  el.classList.remove("hidden");
  sayIt(test ? "Prova SOS. Tocca Sto bene per chiudere." : "Ho rilevato un urto forte. Stai bene? Tocca Sto bene, oppure chiama il 112.");
  clearInterval(sosTimer);
  sosTimer = setInterval(() => {
    left--;
    if (left <= 0) { clearInterval(sosTimer); left = 0; speak("Possibile incidente. Tocca Chiama il 112 se hai bisogno di aiuto.", true); }
    draw();
  }, 1000);
  el.onclick = (e) => { if (e.target.closest("[data-sos=ok]")) { clearInterval(sosTimer); el.classList.add("hidden"); toast("Ok, meno male 🙂"); } };
}
function openSosSettings() {
  openModal(`<h2>🚨 SOS incidente</h2>
    <p>Mentre guidi, se il telefono sente un urto forte e l'auto si ferma, Giro ti chiede se stai bene. Se non rispondi ti mette davanti i pulsanti per chiamare il <b>112</b> e per mandare la tua posizione al tuo contatto.</p>
    <p style="font-size:13px">Funziona con l'app aperta. Il telefono non può chiamare o inviare messaggi da solo: serve sempre il tuo tocco. Non sostituisce l'eCall dell'auto.</p>
    <label class="switch-row"><span>Rileva incidenti<small>${settings.sosOn ? "Attivo" : "Su iPhone serve il permesso «Movimento e orientamento»"}</small></span><span class="switch"><input type="checkbox" id="sosToggle" ${settings.sosOn ? "checked" : ""}><i></i></span></label>
    <label class="field"><span>Contatto di emergenza (nome)</span><input id="sosName" value="${esc(settings.sosName || "")}" placeholder="es. Mamma"></label>
    <label class="field"><span>Numero di telefono</span><input id="sosPhone" type="tel" inputmode="tel" value="${esc(settings.sosPhone || "")}" placeholder="+39 …"></label>
    <div class="row"><button class="btn" style="flex:1" id="sosTest">Prova</button><button class="btn primary" style="flex:1" data-close>Fatto</button></div>`);
  $("#sosName").onchange = (e) => { settings.sosName = e.target.value.trim().slice(0, 30); saveSettings(); };
  $("#sosPhone").onchange = (e) => { settings.sosPhone = e.target.value.trim().slice(0, 20); saveSettings(); };
  $("#sosTest").onclick = () => { closeModal(); sosAlert(true); };
  $("#sosToggle").onchange = async (e) => {
    if (e.target.checked) {
      try {
        if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function") {
          const r = await DeviceMotionEvent.requestPermission();
          if (r !== "granted") { e.target.checked = false; toast("Permesso movimento negato"); return; }
        }
      } catch { e.target.checked = false; toast("Il permesso va chiesto da un tocco: riprova"); return; }
      settings.sosOn = true; saveSettings(); sosStart(); toast("SOS attivo 🚨");
    } else { settings.sosOn = false; saveSettings(); window.removeEventListener("devicemotion", onMotion); sosOn = false; }
  };
}

/* ---------- Punti e classifica ---------- */
async function openBoard() {
  if (!apiBase()) { openModal(`<h2>🏆 Classifica</h2><p>Non disponibile su questo sito.</p><button class="btn" style="width:100%" data-close>Chiudi</button>`); return; }
  openModal(`<h2>🏆 Punti e classifica</h2><p>Carico la classifica…</p>`);
  let j;
  try { j = await fetchJSON(`${apiBase()}/api/segnalazioni?classifica=1&by=${devId}`, { timeout: 12000 }); }
  catch { openModal(`<h2>🏆 Punti e classifica</h2><p>Classifica non disponibile ora.</p><button class="btn" style="width:100%" data-close>Chiudi</button>`); return; }
  const me = j.me;
  openModal(`<h2>🏆 Punti e classifica</h2>
    <div class="st-hero"><span class="score big good">${me ? me.p : 0}</span><div><b>${me ? `Sei ${me.rank}° su ${j.total || 1}` : "Non hai ancora punti"}</b><small>Segnalazione nuova +10 · conferma +3 · voto +2 · quando altri confermano la tua +5</small></div></div>
    <label class="field"><span>Il tuo nome in classifica</span><input id="boardName" maxlength="20" value="${esc(me ? me.name : "")}" placeholder="es. Cristian"></label>
    <button class="btn primary" id="boardSave" style="width:100%">Salva nome</button>
    <div class="section-t">I migliori</div>
    ${(j.top || []).length ? j.top.map((u) => `<div class="tp-row ${u.me ? "me" : ""}"><span class="tp-t">${u.rank <= 3 ? ["🥇", "🥈", "🥉"][u.rank - 1] : u.rank + "°"}</span><div><b>${esc(u.name)}${u.me ? " (tu)" : ""}</b><small>${u.n} segnalazioni e voti</small></div><b>${u.p}</b></div>`).join("") : "<p>Ancora nessuno: fai la prima segnalazione!</p>"}
    <button class="btn" style="width:100%;margin-top:10px" data-close>Chiudi</button>`);
  $("#boardSave").onclick = async () => {
    const name = $("#boardName").value.trim();
    try { await Reports.post({ action: "name", name }); toast("Nome salvato"); openBoard(); } catch { toast("Non riesco a salvare il nome"); }
  };
}

/* ---------- Musica: Spotify ---------- */
const SPOT = { tok: LS.get("gm.spot", null), now: null, timer: null };
const spRedirect = () => location.origin + location.pathname;
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function spLogin() {
  const id = (settings.spotifyId || "").trim();
  if (!id) { toast("Inserisci prima il Client ID"); return; }
  const ver = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const chal = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ver)));
  LS.set("gm.spotV", ver);
  location.href = `https://accounts.spotify.com/authorize?response_type=code&client_id=${encodeURIComponent(id)}&scope=${encodeURIComponent("user-read-playback-state user-modify-playback-state user-read-currently-playing")}&code_challenge_method=S256&code_challenge=${chal}&redirect_uri=${encodeURIComponent(spRedirect())}&state=giro`;
}
function spSave(j) { SPOT.tok = { at: j.access_token, rt: j.refresh_token || (SPOT.tok && SPOT.tok.rt), exp: Date.now() + ((j.expires_in || 3600) - 60) * 1000 }; LS.set("gm.spot", SPOT.tok); }
async function spHandleRedirect() {
  const u = new URL(location.href);
  const code = u.searchParams.get("code");
  if (!code || u.searchParams.get("state") !== "giro") return;
  history.replaceState(null, "", spRedirect() + location.hash);
  try {
    const r = await fetch("https://accounts.spotify.com/api/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: spRedirect(), client_id: settings.spotifyId || "", code_verifier: LS.get("gm.spotV", "") }) });
    if (!r.ok) throw new Error(r.status);
    spSave(await r.json());
    toast("Spotify collegato 🎵");
  } catch { toast("Collegamento a Spotify non riuscito"); }
}
async function spToken() {
  if (!SPOT.tok) return null;
  if (Date.now() < SPOT.tok.exp) return SPOT.tok.at;
  const r = await fetch("https://accounts.spotify.com/api/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: SPOT.tok.rt || "", client_id: settings.spotifyId || "" }) });
  if (!r.ok) { SPOT.tok = null; LS.set("gm.spot", null); return null; }
  spSave(await r.json());
  return SPOT.tok.at;
}
async function sp(method, path) {
  const t = await spToken();
  if (!t) throw new Error("login");
  const r = await fetch("https://api.spotify.com/v1" + path, { method, headers: { Authorization: "Bearer " + t } });
  if (r.status === 204 || r.status === 202) return null;
  if (r.status === 404) throw new Error("device");
  if (!r.ok) throw new Error("sp " + r.status);
  return r.json().catch(() => null);
}
async function spNow() {
  if (!SPOT.tok) return;
  try {
    const j = await sp("GET", "/me/player/currently-playing");
    SPOT.now = j && j.item ? { title: j.item.name, artist: (j.item.artists || []).map((a) => a.name).join(", "), playing: !!j.is_playing } : null;
  } catch { SPOT.now = null; }
  renderMusicBar();
}
async function spCmd(c) {
  try {
    if (c === "next") await sp("POST", "/me/player/next");
    else if (c === "prev") await sp("POST", "/me/player/previous");
    else if (c === "toggle") await sp("PUT", SPOT.now && SPOT.now.playing ? "/me/player/pause" : "/me/player/play");
    setTimeout(spNow, 600);
  } catch (e) {
    toast(String(e.message) === "device" ? "Apri Spotify sul telefono e fai partire un brano" : String(e.message) === "sp 403" ? "I comandi di Spotify richiedono Spotify Premium" : "Spotify non risponde");
  }
}
function musicSlotHTML() { return `<div id="musicBar" class="music-bar"></div>`; }
function renderMusicBar() {
  const el = $("#musicBar");
  if (!el) return;
  if (!SPOT.tok) { el.innerHTML = `<a class="mb-open" href="spotify:" rel="noopener">🎵 Apri Spotify</a><button class="mb-btn" data-music="setup" aria-label="Collega Spotify">⚙️</button>`; return; }
  const n = SPOT.now;
  el.innerHTML = `<span class="mb-ico">🎵</span><div class="mb-txt">${n ? `<b>${esc(n.title)}</b><small>${esc(n.artist)}</small>` : `<b>Spotify</b><small>Niente in riproduzione</small>`}</div>
    <button class="mb-btn" data-music="prev" aria-label="Brano precedente">⏮</button><button class="mb-btn" data-music="toggle" aria-label="Play o pausa">${n && n.playing ? "⏸" : "▶️"}</button><button class="mb-btn" data-music="next" aria-label="Brano successivo">⏭</button>`;
}
body.addEventListener("click", (e) => {
  const b = e.target.closest("[data-music]");
  if (!b) return;
  if (b.dataset.music === "setup") openMusic(); else spCmd(b.dataset.music);
});
function openMusic() {
  const red = spRedirect();
  openModal(`<h2>🎵 Musica Spotify</h2>
    ${SPOT.tok ? `<p>✅ Spotify collegato. In guida vedi il brano e i comandi ⏮ ⏯ ⏭; puoi anche dire «Ehi Giro, prossima canzone».</p><p style="font-size:13px">I comandi richiedono Spotify Premium e Spotify aperto sul telefono.</p>
      <button class="btn" id="spOff" style="width:100%">Scollega Spotify</button>`
    : `<p>Per comandare Spotify da Giro serve un collegamento gratuito (una volta sola, 3 minuti):</p>
      <ol class="steps"><li>Vai su <b>developer.spotify.com/dashboard</b> e accedi con il tuo account Spotify.</li>
      <li>Premi <b>Create app</b>: nome «Giro Mappe», descrizione a piacere.</li>
      <li>In <b>Redirect URI</b> incolla questo indirizzo:<br><code id="spRed">${esc(red)}</code> <button class="btn small" id="spCopy">Copia</button></li>
      <li>Spunta <b>Web API</b>, salva, apri <b>Settings</b> e copia il <b>Client ID</b>.</li></ol>
      <label class="field"><span>Client ID di Spotify</span><input id="spId" value="${esc(settings.spotifyId || "")}" placeholder="32 lettere e numeri" autocomplete="off"></label>
      <button class="btn primary" id="spGo" style="width:100%">Collega Spotify</button>
      <p style="font-size:12px">Senza collegamento in guida trovi comunque il pulsante per aprire Spotify.</p>`}
    <button class="btn" style="width:100%;margin-top:8px" data-close>Chiudi</button>`);
  if ($("#spOff")) $("#spOff").onclick = () => { SPOT.tok = null; LS.set("gm.spot", null); toast("Spotify scollegato"); openMusic(); renderMusicBar(); };
  if ($("#spCopy")) $("#spCopy").onclick = async () => { try { await navigator.clipboard.writeText(red); toast("Copiato"); } catch { toast(red, 5000); } };
  if ($("#spGo")) $("#spGo").onclick = () => { settings.spotifyId = $("#spId").value.trim(); saveSettings(); spLogin(); };
}
async function musicVoice(t) {
  if (!SPOT.tok) { sayIt("Collega Spotify dalle impostazioni per comandare la musica"); return; }
  if (/prossim|successiv|salta|avanti/.test(t)) await spCmd("next");
  else if (/precedent|indietro/.test(t)) await spCmd("prev");
  else if (/pausa|ferma la musica|stop musica/.test(t)) { await sp("PUT", "/me/player/pause").catch(() => {}); setTimeout(spNow, 600); }
  else { await sp("PUT", "/me/player/play").catch(() => toast("Apri Spotify sul telefono")); setTimeout(spNow, 600); }
}

/* ---------- Assistente vocale: domande e «Ehi Giro» a mani libere ---------- */
async function voiceQA(t) {
  const nv = state.nav, me = state.me;
  if (/quanto manca|a che ora arriv|quando arriv|tra quanto arriv|orario di arrivo/.test(t)) {
    if (nv && state.dest) { const rem = remainingTime(nv.route, nv.along); sayIt(`Mancano ${spokenDur(rem)}: arrivi alle ${fmtClock(new Date(Date.now() + rem * 1000))}`); }
    else sayIt("Non stai navigando: dimmi dove vuoi andare");
    return true;
  }
  if (/traffico/.test(t) && !/segnal/.test(t)) {
    const pl = LS.get("gm.places", {});
    const target = /casa/.test(t) ? pl.casa : /lavoro|ufficio/.test(t) ? pl.lavoro : null;
    if (target && me && ttKey()) {
      try { const s = (await tomtomRoutes([me.lon, me.lat], [target.lon, target.lat], ttKey(), { summary: true }))[0]; const d = s.trafficDelayInSeconds || 0;
        sayIt(`Verso ${/casa/.test(t) ? "casa" : "il lavoro"} ci metti ${spokenDur(s.travelTimeInSeconds)}${d > 120 ? `, con ${spokenDur(d)} di ritardo per il traffico` : ", il traffico è scorrevole"}`); }
      catch { sayIt("Non riesco a controllare il traffico adesso"); }
    } else if (nv) { const d = nv.route.duration - (nv.route.baseDuration || nv.route.duration); sayIt(d > 120 ? `Sul percorso c'è traffico: circa ${spokenDur(d)} di ritardo` : "Sul percorso il traffico è scorrevole"); }
    else sayIt("Chiedimi per esempio: c'è traffico verso casa?");
    return true;
  }
  if (/che tempo|meteo|quanti gradi|temperatura|piove/.test(t)) {
    await updateNowWeather(true);
    const c = WXNOW.data && WXNOW.data.current;
    sayIt(c ? `Adesso ci sono ${Math.round(c.temperature_2m)} gradi, ${WMO(c.weather_code)[1] || "cielo variabile"}` : "Meteo non disponibile ora");
    return true;
  }
  if (/dove (sono|mi trovo|siamo)/.test(t)) {
    if (!me) { sayIt("Non ho ancora la tua posizione"); return true; }
    try {
      const j = await fetchJSON(`https://api.tomtom.com/search/2/reverseGeocode/${me.lat},${me.lon}.json?key=${encodeURIComponent(ttKey())}&language=it-IT`, { timeout: 8000 });
      const a = j.addresses[0].address;
      sayIt(`Sei in ${a.streetName || "una strada senza nome"}${a.municipality ? ", a " + a.municipality : ""}`);
    } catch { sayIt("Non riesco a capire la via in cui sei"); }
    return true;
  }
  if (/\blimite\b/.test(t)) { sayIt(SL.cur && SL.cur.max ? `Il limite qui è ${SL.cur.max} chilometri orari` : "Non conosco il limite di questa strada"); return true; }
  const rep = t.match(/segnala(?:re)?\s+(?:la |una |un |il |lo )?(polizia|posto di blocco|incidente|traffico|coda|autovelox|lavori|pericolo|strada chiusa|ostacolo|buca)/);
  if (rep) {
    const type = { polizia: "polizia", "posto di blocco": "polizia", incidente: "incidente", traffico: "traffico", coda: "traffico", autovelox: "autovelox", lavori: "lavori", pericolo: "pericolo", "strada chiusa": "chiusa", ostacolo: "ostacolo", buca: "pericolo" }[rep[1]];
    const p = me || { lon: map.getCenter().lng, lat: map.getCenter().lat };
    await Reports.add(type, p.lon, p.lat);
    speak(`Segnalazione di ${REP[type].label.toLowerCase()} inviata, grazie`, true);
    return true;
  }
  const av = t.match(/(evita|niente|senza|togli)\s+(le |gli |i )?(autostrad|pedagg|traghett)/);
  if (av) {
    const k = av[3].startsWith("autostrad") ? "avoidMotorways" : av[3].startsWith("pedagg") ? "avoidTolls" : "avoidFerries";
    settings[k] = !/togli/.test(t); saveSettings(); homeEta.clear();
    sayIt(settings[k] ? `Ok, evito ${av[3].startsWith("autostrad") ? "le autostrade" : av[3].startsWith("pedagg") ? "i pedaggi" : "i traghetti"}` : "Ok, tolto");
    if (nv && nv.lastPos) reroute(nv.lastPos); else if (state.view === "route") calcRoutes();
    return true;
  }
  if (/(ferma|termina|chiudi|interrompi|stop)\s*(la )?(navigazione|guida)|^stop$|^basta$/.test(t)) { if (nv) { stopNav(); speak("Navigazione terminata", true); } return true; }
  if (/(canzone|brano|musica|spotify)|^(pausa|play)$/.test(t)) { await musicVoice(t); return true; }
  if (/quanto (costa|spendo)|costo del viaggio|quanto pago/.test(t)) {
    const r = nv ? nv.route : state.routes[state.sel];
    if (r) { const c = tripCostValue(r.distance), toll = r.tollM ? r.tollM / 1000 * 0.078 : 0; sayIt(`Circa ${eur(c)} di ${FUEL_NAMES[settings.fuel].toLowerCase()}${toll >= 0.5 ? ` e ${eur(toll)} di pedaggio` : ""}`); }
    else sayIt("Prima scegli una destinazione");
    return true;
  }
  if (/statistich|punteggio/.test(t)) { openStats(); return true; }
  if (/classifica|quanti punti/.test(t)) { openBoard(); return true; }
  if (/parchegg/.test(t) && /(vicino|all'arrivo|arrivo|trova|cerca)/.test(t) && state.dest) { sayIt("Cerco parcheggi vicino all'arrivo"); openCategory(CATS.find((c) => c.id === "parcheggio"), "park"); return true; }
  if (/(mezzi|autobus|bus|metro|treno)/.test(t) && /(come (ci )?arrivo|con i mezzi|prendo)/.test(t) && state.dest) { state.mode = "transit"; calcRoutes(); sayIt("Cerco i mezzi pubblici"); return true; }
  return false;
}
let rec1 = null, hfRec = null, hfArmed = 0;
const MIC_SVG = `<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>`;
function listenOnce(btn, toSearch) {
  if (rec1) { rec1.stop(); return; }
  if (hfRec) { try { hfRec.abort(); } catch {} hfRec = null; }
  const r = new SR();
  rec1 = r;
  r.lang = "it-IT"; r.interimResults = true; r.maxAlternatives = 1;
  btn.classList.add("listening");
  const prev = searchInput.placeholder;
  if (toSearch) searchInput.placeholder = "Ti ascolto… es. «portami a casa»";
  else toast("Ti ascolto…", 2500);
  let final = "", last = "";
  r.onresult = (e) => {
    last = Array.from(e.results).map((x) => x[0].transcript).join(" ");
    if (toSearch) searchInput.value = last;
    if (e.results[e.results.length - 1].isFinal) final = last;
  };
  r.onerror = (e) => { if (e.error === "not-allowed") toast("Consenti il microfono per usare i comandi vocali", 3500); };
  r.onend = () => {
    btn.classList.remove("listening"); searchInput.placeholder = prev; rec1 = null;
    const txt = (final || last).trim();
    if (txt) { if (!toSearch) toast("«" + txt + "»", 2500); voiceCommand(txt); } else if (toSearch) searchInput.value = "";
    setTimeout(handsFreeUpdate, 800);
  };
  try { r.start(); } catch { btn.classList.remove("listening"); rec1 = null; }
}
function handsFreeUpdate() {
  const want = !!(SR && settings.handsFree && state.nav && !state.nav.sim && !rec1);
  if (want && !hfRec) {
    const r = new SR();
    r.lang = "it-IT"; r.continuous = true; r.interimResults = false;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (!e.results[i].isFinal) continue;
        const tx = e.results[i][0].transcript.toLowerCase().trim();
        const m = tx.match(/(?:ehi|hey|ei|ok|ciao)\s+giro[,.!\s]*(.*)$/);
        if (m) { if (m[1].trim().length > 2) voiceCommand(m[1]); else { hfArmed = Date.now(); speak("Dimmi", true); } }
        else if (hfArmed && Date.now() - hfArmed < 8000) { hfArmed = 0; voiceCommand(tx); }
      }
    };
    r.onerror = (e) => { if (e.error === "not-allowed") { settings.handsFree = false; saveSettings(); toast("Consenti il microfono per «Ehi Giro»"); } };
    r.onend = () => { if (hfRec === r) { hfRec = null; setTimeout(handsFreeUpdate, 500); } };
    try { r.start(); hfRec = r; } catch {}
  } else if (!want && hfRec) { const r = hfRec; hfRec = null; try { r.abort(); } catch {} }
}
function setupVoice() {
  if (!SR) return;
  if (micBtn) { micBtn.classList.remove("hidden"); micBtn.onclick = () => listenOnce(micBtn, true); }
  const fab = ensureEl("micFab", "button", "mic-fab", MIC_SVG);
  fab.setAttribute("aria-label", "Parla con Giro");
  fab.onclick = () => listenOnce(fab, false);
}

/* ---------- avvio/fine guida ---------- */
function navExtras(on) {
  handsFreeUpdate();
  clearInterval(SPOT.timer);
  if (on && SPOT.tok) { spNow(); SPOT.timer = setInterval(() => { if (!document.hidden) spNow(); }, 12000); }
}

/* ---------- pulsanti nuovi nei pannelli e nelle finestre ---------- */
body.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  switch (b.dataset.act) {
    case "trip-plan": planTrip(); break;
    case "transit-walk": {
      const r = state.routes[state.sel], leg = r && r.transit && r.transit.legs.find((l) => l.mode !== "WALK");
      if (leg) { const stop = { name: "Fermata " + (leg.from.name || ""), sub: (leg.routeShortName ? "Linea " + leg.routeShortName : "") , lon: leg.from.lon, lat: leg.from.lat }; state.mode = "foot"; startDirections(stop); }
      break;
    }
    case "park-add": { const c = LS.get("gm.car", null); if (c) setParkUntil(Math.max(Date.now(), c.until || Date.now()) + (+b.dataset.m) * 60000); break; }
    case "park-clear": { const c = LS.get("gm.car", null); if (c) { delete c.until; LS.set("gm.car", c); showCarPlace(); } break; }
    case "park-ics": parkICS(); break;
  }
});
$("#modal").addEventListener("click", (e) => {
  const o = e.target.closest("[data-open]");
  if (o) { ({ stats: openStats, board: openBoard, music: openMusic, sos: openSosSettings })[o.dataset.open](); return; }
  const ts = e.target.closest("[data-trip-stop]");
  if (ts && tripPlan) {
    const s = tripPlan.find((x) => x.k === +ts.dataset.tripStop), best = s && s.list[0];
    if (best) { state.stop = { name: best.name, sub: best.sub, lon: best.lon, lat: best.lat, e: "☕" }; state.stopDone = false; closeModal(); toast(`Tappa aggiunta: ${best.name}`); calcRoutes(); }
  }
});
if (settings.sosOn) sosStart();
setupVoice();
spHandleRedirect();

/* =========================================================
 * Avvio
 * ======================================================= */
renderSheet();
Reports.init();
// link condiviso: #lat,lon
(function fromHash() {
  const m = decodeURIComponent(location.hash.slice(1)).match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (!m) return;
  const lat = +m[1], lon = +m[2];
  const p = { name: "Posizione condivisa", sub: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lon, lat };
  map.once("load", () => {
    showPlace(p, true);
    reverseGeocode(lon, lat).then((r) => { if (r && state.place && state.place.lat === lat) { state.place.name = r.name; state.place.sub = r.sub; searchInput.value = r.name; renderSheet(); } });
  });
})();
// il GPS parte subito se il permesso è già stato dato, altrimenti al primo tocco su "posizione"
if (navigator.permissions && navigator.permissions.query) {
  navigator.permissions.query({ name: "geolocation" }).then((p) => { if (p.state !== "denied") startGeo(); }).catch(() => startGeo());
} else startGeo();
// tolgo le segnalazioni scadute ogni minuto
setInterval(() => Reports.render(), 60000);
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

// per i test automatici
window.__giro = { state, map, settings, Reports, snapToRoute, normOsrm, osrmText, voiceCommand, parkDetect, Incidents, Cameras, SL, WXNOW, RWX, stopNav };
