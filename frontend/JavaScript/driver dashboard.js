"use strict";
/* Driver Dashboard - University Bus Tracking
   All driver, bus, route, stop, trip and notification data comes from FastAPI.
   The JWT is read from localStorage ONLY to authenticate requests; it is never a data source.
   The selected trip id is kept in memory only. */

const API_BASE_URL = window.API_BASE_URL;
const LOGIN_PAGE = "login.html";
// Must match the key(s) your login page writes the JWT to.
const TOKEN_KEYS = ["token", "access_token", "accessToken", "jwt"];
const GPS_SEND_INTERVAL_MS = 5000;
let gpsPollTimer = null;
const GPS_RESUME_KEY = "driver_gps_sharing_requested";
function gpsResumeStorageKey() { return `${GPS_RESUME_KEY}:${state.profile?.driver_id ?? "unknown"}`; }

const ENDPOINTS = {
  profile: "/drivers/me",
  trip: "/drivers/me/trip",
  available: "/drivers/me/trips/available",
  history: "/drivers/me/trips/history",
  notifications: "/drivers/me/notifications",
  start: (id) => `/drivers/me/trips/${encodeURIComponent(id)}/start`,
  end: (id) => `/drivers/me/trips/${encodeURIComponent(id)}/end`,
  location: (id) => `/drivers/me/trips/${encodeURIComponent(id)}/location`,
  geofence: "/drivers/me/location"
};

const state = {
  profile: null,
  available: null, availableError: null, loadingTrips: true,
  serverTrip: null, serverTripError: null,
  selectedId: null,
  history: null, historyError: null,
  notifs: null, notifError: null, notificationPreferences: {},
  busy: false,
  gps: { status: "not_started", watchId: null, tripId: null, lastSent: 0, sending: false, lat: null, lng: null, time: null },
  maps: {}
};

/* ---------- helpers ---------- */
const $ = (id) => document.getElementById(id);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const setText = (id, v) => { const el = $(id); if (el) el.textContent = v; };
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dash = (v) => (v === null || v === undefined || v === "" ? "Not available" : v);
const toDate = (iso) => { const d = new Date(iso); return isNaN(d) ? null : d; };
const fmtDT = (iso) => { const d = iso ? toDate(iso) : null; return d ? d.toLocaleString() : "—"; };
const fmtTime = (iso) => { const d = iso ? toDate(iso) : null; return d ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"; };
const row = (l, v) => `<div class="info-row"><span>${esc(l)}</span><strong>${esc(dash(v))}</strong></div>`;
const emptyMsg = (t) => `<div class="empty">${esc(t)}</div>`;
const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null) return o[k]; return null; };
const BUS_TYPES = { ROUTE_BUS: "Route Bus", SHUTTLE_BUS: "Shuttle Bus" };
const busType = (t) => (t ? BUS_TYPES[t] || t : null);
const TRIP_BADGE = { SCHEDULED: ["info", "Scheduled"], ACTIVE: ["ok", "Active"], COMPLETED: ["", "Completed"], CANCELLED: ["bad", "Cancelled"] };
const statusLabel = (s) => (s ? (TRIP_BADGE[s] || ["", s])[1] : "No trip");
const statusBadge = (s) => `<span class="badge ${esc((TRIP_BADGE[s] || [""])[0])}">${esc(statusLabel(s))}</span>`;
const GPS_LABEL = {
  not_started: ["", "Not Started", "GPS Not Started"], requesting: ["warn", "Requesting Permission", "Requesting Permission"],
  active: ["ok", "Active", "GPS Active"], denied: ["bad", "Permission Denied", "Permission Denied"], error: ["bad", "Error", "GPS Error"]
};
function setMsg(id, text, kind) { const el = $(id); if (!el) return; el.textContent = text || ""; el.className = `msg${kind ? " " + kind : ""}`; }

/* ---------- auth + API ---------- */
class ApiError extends Error { constructor(status, message, detail) { super(message); this.status = status; this.detail = detail; } }
const getToken = () => {
  for (const storage of [localStorage, sessionStorage]) {
    for (const k of TOKEN_KEYS) {
      const v = storage.getItem(k);
      if (v) return v;
    }
  }
  return null;
};
const clearToken = () => {
  for (const storage of [localStorage, sessionStorage]) {
    TOKEN_KEYS.forEach((k) => storage.removeItem(k));
  }
};
const redirectLogin = () => window.location.replace(LOGIN_PAGE);
function friendly(status, detail) {
  if (status === 403) return "Access denied. This area is for driver accounts only.";
  if (status === 404) return detail && detail !== "Not Found" ? detail : "This feature is not available yet.";
  if (status === 409) return detail || "That action is not allowed right now.";
  if (status === 422) return "The submitted data was not valid.";
  if (status >= 500) return "Server error. Please try again shortly.";
  return "Something went wrong. Please try again.";
}
async function api(path, options = {}) {
  const token = getToken();
  if (!token) { redirectLogin(); throw new ApiError(401, "Please log in again."); }
  let res;
  try {
    res = await fetch(API_BASE_URL + path, { ...options, headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(options.body ? { "Content-Type": "application/json" } : {}) } });
  } catch (e) { throw new ApiError(0, "Cannot reach the server. Check your connection."); }
  if (res.status === 401) { clearToken(); redirectLogin(); throw new ApiError(401, "Your session has expired. Please log in again."); }
  if (!res.ok) {
    let detail = ""; try { const j = await res.json(); if (typeof j.detail === "string") detail = j.detail; } catch (e) { /* ignore */ }
    throw new ApiError(res.status, friendly(res.status, detail), detail);
  }
  return res.json();
}
function logout() { stopGps(true); clearToken(); redirectLogin(); }
function showBanner(text, isError) { const b = $("pageBanner"); b.textContent = text; b.className = `banner${isError ? " error" : ""}`; b.hidden = !text; }

/* ---------- trip normalising (tolerates nested or flat API shapes) ---------- */
function normalizeTrip(r) {
  if (!r || typeof r !== "object") return null;
  const bus = r.bus || {}, route = r.route || {};
  const status = pick(r, "status", "trip_status");
  return {
    trip_id: pick(r, "trip_id", "id"), daily_trip_number: pick(r, "daily_trip_number"), trip_date: pick(r, "trip_date", "date"),
    start_time: pick(r, "start_time"), end_time: pick(r, "end_time"), status: status ? String(status).toUpperCase() : null,
    bus: {
      bus_id: pick(bus, "bus_id", "id") ?? pick(r, "bus_id"),
      bus_number: pick(bus, "bus_number") ?? pick(r, "bus_number"),
      bus_type: pick(bus, "bus_type") ?? pick(r, "bus_type"),
      capacity: pick(bus, "capacity") ?? pick(r, "capacity"),
      registration_number: pick(bus, "registration_number") ?? pick(r, "registration_number"),
      front_photo: pick(bus, "front_photo") ?? pick(r, "front_photo"),
      side_photo: pick(bus, "side_photo") ?? pick(r, "side_photo")
    },    
    route: { route_id: pick(route, "route_id") ?? pick(r, "route_id"), route_code: pick(route, "route_code") ?? pick(r, "route_code"), route_name: pick(route, "route_name") ?? pick(r, "route_name"),
      start_point: pick(route, "start_point") ?? pick(r, "start_point"), end_point: pick(route, "end_point") ?? pick(r, "end_point") },
    stops: Array.isArray(r.stops) ? r.stops : null,
    last_location: r.last_location || null,
    current_stop: r.current_stop || null,
    next_stop: r.next_stop || null,
    distance_to_next_stop_m: r.distance_to_next_stop_m ?? null,
    eta_minutes: r.eta_minutes ?? null
  };
}
const sameId = (a, b) => a !== null && b !== null && String(a) === String(b);

function dailyTripLabel(trip) {
  if (!trip) return "—";

  const status = String(trip.status || "").toUpperCase();
  if (!["ACTIVE", "COMPLETED"].includes(status)) return "—";

  if (Number(trip.daily_trip_number) > 0) {
    return "Trip " + String(trip.daily_trip_number).padStart(2, "0");
  }

  const all = [
    ...(state.history || []),
    ...(state.available || []),
    ...(state.serverTrip ? [state.serverTrip] : [])
  ];

  const unique = new Map();
  all.forEach(t => {
    if (t && t.trip_id != null) unique.set(String(t.trip_id), t);
  });

  const busKey = t => String(
    t.bus?.bus_id ?? t.bus_id ?? t.bus?.bus_number ?? t.bus_number ?? ""
  );
  const dateKey = t => String(t.trip_date || "").slice(0, 10);

  const ordered = [...unique.values()]
    .filter(t => ["ACTIVE", "COMPLETED"].includes(String(t.status || "").toUpperCase()))
    .sort((a, b) =>
      dateKey(a).localeCompare(dateKey(b)) ||
      busKey(a).localeCompare(busKey(b), undefined, { numeric: true }) ||
      String(a.start_time || "").localeCompare(String(b.start_time || "")) ||
      Number(a.trip_id) - Number(b.trip_id)
    );

  let serial = 0;
  let previousKey = "";

  for (const t of ordered) {
    const key = dateKey(t) + "|BUS|" + busKey(t);
    serial = key === previousKey ? serial + 1 : 1;
    previousKey = key;

    if (String(t.trip_id) === String(trip.trip_id)) {
      return "Trip " + String(serial).padStart(2, "0");
    }
  }

  return "—";
}

function selectedAvailable() { return state.available ? state.available.find((t) => sameId(t.trip_id, state.selectedId)) || null : null; }
/* The trip the dashboard works with: the selected trip (enriched with backend detail when
   GET /drivers/me/trip returned that same trip), otherwise the backend's own current trip. */
function currentTrip() {
  const srv = state.serverTrip;
  if (state.selectedId === null) return srv;
  const sel = selectedAvailable();
  if (sel) return srv && sameId(srv.trip_id, sel.trip_id) ? { ...sel, ...Object.fromEntries(Object.entries(srv).filter(([, v]) => v !== null)) } : sel;
  return srv && sameId(srv.trip_id, state.selectedId) ? srv : null;
}


const tripBus = () => {
  const t = currentTrip();
  const assigned = state.profile?.bus || null;
  const tripBusData = t?.bus;

  if (tripBusData && tripBusData.bus_number) {
    return {
      ...assigned,
      ...tripBusData,
      front_photo: tripBusData.front_photo || assigned?.front_photo,
      side_photo: tripBusData.side_photo || assigned?.side_photo
    };
  }

  return assigned;
};


/* ---------- data loading ---------- */
async function fetchServerTrip() {
  const q = state.selectedId !== null ? `?trip_id=${encodeURIComponent(state.selectedId)}` : "";
  try { state.serverTrip = normalizeTrip(await api(ENDPOINTS.trip + q)); state.serverTripError = null; }
  catch (e) { state.serverTrip = null; state.serverTripError = e; }
}
async function fetchAvailable() {
  try {
    const d = await api(ENDPOINTS.available);
    const list = Array.isArray(d) ? d : (d && Array.isArray(d.trips) ? d.trips : []);
    state.available = list.map(normalizeTrip).filter((t) => t && t.trip_id !== null); state.availableError = null;
  } catch (e) { state.available = null; state.availableError = e; }
}
async function fetchHistory() {
  try {
    const d = await api(ENDPOINTS.history);
    state.history = (Array.isArray(d) ? d : (d && Array.isArray(d.trips) ? d.trips : [])).map(normalizeTrip).filter(Boolean); state.historyError = null;
  } catch (e) { state.history = null; state.historyError = e; }
}
async function fetchNotifs() {
  try {
    const d = await api("/notifications/");
    state.notifs = Array.isArray(d.notifications) ? d.notifications : [];
    state.unreadCount = Number(d.unread_count || 0);
    state.notifError = null;
  } catch (e) { state.notifs = null; state.notifError = e; }
}
async function loadNotificationPreferences() {
  try {
    const d = await api("/notifications/preferences");
    state.notificationPreferences = d.preferences || {};
    document.querySelectorAll("#settingsSection [data-setting]").forEach(input => {
      input.checked = Boolean(state.notificationPreferences[input.dataset.setting]);
    });
  } catch (e) { showBanner("Could not load notification preferences: " + e.message, true); }
}
async function saveNotificationPreferences() {
  const preferences = { ...state.notificationPreferences };
  document.querySelectorAll("#settingsSection [data-setting]").forEach(input => {
    preferences[input.dataset.setting] = input.checked;
  });
  try {
    const d = await api("/notifications/preferences", {
      method: "PUT", body: JSON.stringify(preferences)
    });
    state.notificationPreferences = d.preferences || preferences;
    showBanner("Notification preferences saved.", false);
  } catch (e) {
    showBanner("Could not save preferences: " + e.message, true);
    await loadNotificationPreferences();
  }
}
async function markDriverNotificationRead(id) {
  await api(`/notifications/${encodeURIComponent(id)}/read`, { method: "PATCH" });
  await fetchNotifs();
  renderNotifications();
}
async function markAllDriverNotificationsRead() {
  await api("/notifications/read-all", { method: "PATCH" });
  await fetchNotifs();
  renderNotifications();
}
async function loadTripData() {
  state.loadingTrips = true; renderTrips();
  await Promise.all([fetchAvailable(), fetchServerTrip(), fetchHistory()]);
  state.loadingTrips = false;
}
async function initialLoad() {
  await Promise.all([loadTripData(), fetchNotifs()]);
  // Default selection: backend's current trip if it is available, otherwise an active available trip.
  if (state.selectedId === null && state.available && state.available.length) {
    const srv = state.serverTrip;
    const pickTrip = (srv && state.available.find((t) => sameId(t.trip_id, srv.trip_id))) || state.available.find((t) => t.status === "ACTIVE");
    if (pickTrip) { state.selectedId = pickTrip.trip_id; if (!srv || !sameId(srv.trip_id, pickTrip.trip_id)) await fetchServerTrip(); }
  }
}



/* ---------- rendering ---------- */
function renderHeader() {
  const p = state.profile;
  setText("hdrName", p.name || "Driver"); setText("hdrRole", p.role || "DRIVER");
  setText("hdrAvatar", (p.name || "D").charAt(0).toUpperCase()); setText("welcomeMsg", `Welcome back, ${p.name || "Driver"}`);
}



function renderBusPhotos(bus) {
  const photos = {
    front: bus?.front_photo,
    side: bus?.side_photo
  };

  Object.entries(photos).forEach(([type, path]) => {
    document.querySelectorAll(
      `.bus-photo-item img[data-bus-photo="${type}"]`
    ).forEach((img) => {
      const fallback = img.parentElement.querySelector(".photo-fallback");

      if (!path) {
        img.hidden = true;
        img.removeAttribute("src");
        if (fallback) fallback.hidden = false;
        return;
      }

      const photoUrl = path.startsWith("http")
        ? path
        : `${API_BASE_URL}${path.startsWith("/") ? "" : "/"}${path}`;

      if (img.src !== photoUrl) {
        img.src = photoUrl;
      }

      img.hidden = false;
      if (fallback) fallback.hidden = true;
    });
  });
}


function renderDashboard() {
  const t = currentTrip(), bus = tripBus(), stops = t && t.stops;
  renderBusPhotos(bus);

  setText("cBusNumber", bus ? dash(bus.bus_number) : "No bus assigned");
  setText("cBusMeta", bus ? `${dash(busType(bus.bus_type))} · ${dash(bus.registration_number)}` : "Ask the transport office");
  setText("cRouteCode", t ? dash(t.route.route_code) : "—"); setText("cRouteName", t ? dash(t.route.route_name) : "No trip selected");
  setText("cRoutePoints", t ? `${dash(t.route.start_point)} → ${dash(t.route.end_point)}` : "");
  setText("cTripStatus", t ? statusLabel(t.status) : "No trip"); setText("cTripSub", t ? `${dailyTripLabel(t)} · ${dash(t.trip_date)}` : "Select a trip to begin");
  const g = GPS_LABEL[state.gps.status];
  setText("cGpsStatus", g[2]); setText("cGpsSub", state.gps.time ? `Updated ${fmtTime(state.gps.time)}` : "Not sharing location");
  setText("cNextStop", t?.next_stop || "No upcoming stop");

  const progressDetails = [];
  if (t?.current_stop) progressDetails.push(`Current: ${t.current_stop}`);
  if (t?.distance_to_next_stop_m != null) {
    const distance = Number(t.distance_to_next_stop_m);
    if (Number.isFinite(distance)) {
      progressDetails.push(distance >= 1000
        ? `${(distance / 1000).toFixed(1)} km away`
        : `${Math.round(distance)} m away`);
    }
  }
  if (t?.eta_minutes != null && Number.isFinite(Number(t.eta_minutes))) {
    progressDetails.push(`ETA: ${Math.round(Number(t.eta_minutes))} min`);
  }
  setText("cNextSub", progressDetails.join(" · ") || "Waiting for route progress data");

  setText("cProgress", stops ? `${stops.length} stops` : "—");
  setText("cProgressSub", t?.current_stop
    ? `Current stop: ${t.current_stop}`
    : (stops ? "Waiting for GPS-based stop progress" : (t ? "Stop list not available for this trip" : "—")));
  
  $("dashBus").innerHTML = bus ? row("Bus number", bus.bus_number) + row("Bus type", busType(bus.bus_type)) + row("Registration number", bus.registration_number) +
    row("Capacity", bus.capacity ? `${bus.capacity} seats` : null) + row("Assignment", t ? `${dailyTripLabel(t)} · ${statusLabel(t.status)}` : "No trip selected") : emptyMsg("No bus is assigned to you yet.");
}
function renderDriverJourneyTimeline(t, targetId) {
  const box = $(targetId);
  if (!box) return;

  if (!t) {
    box.innerHTML = emptyMsg("Select a trip to view its journey timeline.");
    return;
  }

  const stops = Array.isArray(t.stops)
    ? [...t.stops].sort((a, b) => Number(a.stop_order || 0) - Number(b.stop_order || 0))
    : [];

  if (!stops.length) {
    box.innerHTML = emptyMsg("Journey stop timings are not available for this trip.");
    return;
  }

  const showTime = (value) => {
    if (!value) return "Not available";
    const time = String(value);
    return time.length >= 5 ? time.slice(0, 5) : time;
  };

  box.innerHTML = `<div class="driver-journey-list">
    ${stops.map((stop, index) => {
      const pickup = stop.pickup_time
        ? `<div class="driver-journey-time"><span>Pickup</span><strong>${esc(showTime(stop.pickup_time))}</strong></div>`
        : "";
      const drop = stop.drop_time
        ? `<div class="driver-journey-time"><span>Drop</span><strong>${esc(showTime(stop.drop_time))}</strong></div>`
        : "";
      const timing = pickup || drop
        ? pickup + drop
        : `<div class="driver-journey-time"><span>Schedule</span><strong>Not available</strong></div>`;

      return `<div class="driver-journey-stop">
        <div class="driver-journey-marker-column">
          <span class="driver-journey-marker"></span>
          ${index < stops.length - 1 ? '<span class="driver-journey-line"></span>' : ""}
        </div>
        <div class="driver-journey-content">
          <strong>${esc(stop.stop_name || "Unnamed stop")}</strong>
          <span class="driver-journey-status">Scheduled stop · Order ${esc(String(stop.stop_order ?? index + 1))}</span>
          <div class="driver-journey-times">${timing}</div>
        </div>
      </div>`;
    }).join("")}
  </div>`;
}

function renderBus() {
  const bus = tripBus(), t = currentTrip();
  renderBusPhotos(bus);
  renderDriverJourneyTimeline(t, "driverBusJourneyTimeline");

  $("busDetails").innerHTML = bus ? row("Bus number", bus.bus_number) + row("Bus type", busType(bus.bus_type)) + row("Registration number", bus.registration_number) +
    row("Capacity", bus.capacity ? `${bus.capacity} seats` : null) + row("Driver", state.profile.name) +
    row("Current trip", t ? dailyTripLabel(t) : "No trip selected") + row("Bus status", t ? statusLabel(t.status) : "No trip selected") : emptyMsg("No bus is assigned to you yet.");
}
function stopsMissingText(t) { return t ? "Stops for this trip are not available. If you selected a trip other than the server's current one, the backend needs the optional trip_id support on GET /drivers/me/trip." : "Select a trip to see its route."; }
function renderRoute() {
  const t = currentTrip();
  renderDriverJourneyTimeline(t, "driverRouteJourneyTimeline");
  $("routeInfo").innerHTML = t ? row("Route ID", t.route.route_id) + row("Route code", t.route.route_code) + row("Route name", t.route.route_name) + row("Start point", t.route.start_point) + row("End point", t.route.end_point)
    : emptyMsg(state.serverTripError && state.selectedId === null ? state.serverTripError.message : "No trip selected.");
  $("stopsList").innerHTML = t && t.stops && t.stops.length ? t.stops.map((s) => {
    const lat = Number(s.latitude), lng = Number(s.longitude);
    return `<div class="stop-item"><span class="stop-no">${esc(String(s.stop_order ?? "").padStart(2, "0"))}</span><strong>${esc(s.stop_name)}</strong>
      <span class="stop-coords">${isFinite(lat) && isFinite(lng) ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : "—"}</span></div>`;
  }).join("") : emptyMsg(t && t.stops ? "No stops found for this route." : stopsMissingText(t));
  renderMaps();
}
function renderTrips() {
  const box = $("tripsList"), list = state.available;
  $("refreshTripsBtn").disabled = state.loadingTrips; $("refreshTripsBtn").classList.toggle("busy", state.loadingTrips);
  if (state.loadingTrips && !list) { box.innerHTML = `<div class="skeleton" style="height:170px"></div><div class="skeleton" style="height:170px"></div>`; return; }
  if (!list) { box.innerHTML = ""; setMsg("tripsMsg", state.availableError ? state.availableError.message : "Could not load trips.", "error"); return; }
  setMsg("tripsMsg", "", "");
  if (!list.length) { box.innerHTML = `<div class="empty" style="grid-column:1/-1">No trips are assigned to you right now.</div>`; return; }
  box.innerHTML = list.map((t) => {
    const sel = sameId(t.trip_id, state.selectedId);
    return `<article class="trip-card${sel ? " selected" : ""}">
      <div class="trip-card-top"><strong>${esc(dailyTripLabel(t))}</strong>${statusBadge(t.status)}</div>
      <div class="trip-meta">
        <div><span>Bus</span><b>${esc(dash(t.bus.bus_number))}</b></div><div><span>Date</span><b>${esc(dash(t.trip_date))}</b></div>
        <div class="full"><span>Route</span><b>ID: ${esc(dash(t.route.route_id))} · ${esc(dash(t.route.route_code))} · ${esc(dash(t.route.route_name))}</b></div>
        <div class="full"><span>From → To</span><b>${esc(dash(t.route.start_point))} → ${esc(dash(t.route.end_point))}</b></div>
        <div><span>Start time</span><b>${esc(t.start_time ? fmtTime(t.start_time) : "Not started")}</b></div>
      </div>
      <button class="btn ${sel ? "outline" : "primary"}" type="button" data-select-trip="${esc(t.trip_id)}" aria-pressed="${sel}" ${state.busy ? "disabled" : ""}>${sel ? "Selected" : "Select Trip"}</button></article>`;
  }).join("");
}
function renderTrip() {
  const t = currentTrip();
  $("tripBadge").className = `badge ${t ? (TRIP_BADGE[t.status] || [""])[0] : ""}`; setText("tripBadge", t ? statusLabel(t.status) : "No trip");
  $("tripDetails").innerHTML = t ? row("Trip number", dailyTripLabel(t)) + row("Bus number", t.bus.bus_number) + row("Route ID", t.route.route_id) + row("Route code", t.route.route_code) + row("Route name", t.route.route_name) +
    row("Driver", state.profile.name) + row("Trip date", t.trip_date) + row("Start time", fmtDT(t.start_time)) + row("End time", fmtDT(t.end_time)) + row("Status", statusLabel(t.status))
    : emptyMsg(state.selectedId === null && state.serverTripError ? state.serverTripError.message : "No trip selected. Choose one under Available Trips.");
  $("startTripBtn").disabled = state.busy || !(t && t.status === "SCHEDULED");
  $("endTripBtn").disabled = state.busy || !(t && t.status === "ACTIVE");
}
function renderGps() {
  const g = state.gps, [cls, label] = GPS_LABEL[g.status], t = currentTrip();
  $("gpsBadge").className = `badge ${cls}`; setText("gpsBadge", label);
  setText("gpsLat", g.lat !== null ? g.lat.toFixed(6) : "—"); setText("gpsLng", g.lng !== null ? g.lng.toFixed(6) : "—"); setText("gpsUpdated", g.time ? fmtDT(g.time) : "—");
  const running = g.status === "active" || g.status === "requesting";
  $("startGpsBtn").disabled = running || !state.profile?.bus; $("stopGpsBtn").disabled = !running;
  renderDashboard();
}
function renderTripStats() {
  const history = state.history;
  if (!Array.isArray(history)) {
    setText("cTodayTrips", "—");
    setText("cTotalTrips", "—");
    return;
  }

  const actualTrips = history.filter(t =>
    ["ACTIVE", "COMPLETED"].includes(String(t.status || "").toUpperCase())
  );

  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");

  const todayCount = actualTrips.filter(t =>
    String(t.trip_date || "").slice(0, 10) === today
  ).length;

  setText("cTodayTrips", todayCount);
  setText("cTotalTrips", actualTrips.length);
}

function renderHistory() {
  const body = $("historyBody"), empty = $("historyEmpty"), h = state.history;

  if (state.loadingTrips && !h) {
    body.innerHTML = "";
    empty.hidden = false;
    empty.textContent = "Loading trip history…";
    return;
  }

  if (!h) {
    body.innerHTML = "";
    empty.hidden = false;
    empty.textContent = state.historyError ? state.historyError.message : "No trip history.";
    return;
  }

  if (!h.length) {
    body.innerHTML = "";
    empty.hidden = false;
    empty.textContent = "No trips recorded yet.";
    return;
  }

  empty.hidden = true;
  const grouped = {};

  h.forEach(t => {
    const date = String(t.trip_date || "Unknown date").slice(0, 10);
    if (!grouped[date]) grouped[date] = [];
    grouped[date].push(t);
  });

  body.innerHTML = Object.entries(grouped)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, trips]) => {
      trips.sort((a, b) => String(a.start_time || "").localeCompare(String(b.start_time || "")) || Number(a.trip_id) - Number(b.trip_id));
      const numberedTrips = trips.map(t => ({ ...t, dailySerial: dailyTripLabel(t) }));

      const completed = trips.filter(t =>
        String(t.status).toUpperCase() === "COMPLETED"
      ).length;
      const active = trips.filter(t =>
        String(t.status).toUpperCase() === "ACTIVE"
      ).length;

      const rows = numberedTrips.map(t => `<tr>
        <td>${t.dailySerial}</td>
        <td>${esc(dash(t.trip_date))}</td>
        <td>${esc(dash(t.bus.bus_number))}</td>
        <td>${esc(dash(t.route.route_code))}</td>
        <td>${esc(fmtTime(t.start_time))}</td>
        <td>${esc(fmtTime(t.end_time))}</td>
        <td>${statusBadge(t.status)}</td>
      </tr>`).join("");

      return `<tr><td colspan="7" style="font-weight:700;background:var(--surface-2,#eef2f7);padding:12px">
        ${esc(date)} — Total: ${completed + active} | Completed: ${completed} | Active: ${active}
      </td></tr>${rows}`;
    }).join("");
}
function renderNotifications() {
  const n = state.notifs;
  $("notifDot").hidden = !(n && n.some(x => !x.is_read));
  const markAll = n && n.some(x => !x.is_read)
    ? '<button class="btn outline" id="driverMarkAllRead" type="button">Mark all as read</button>' : "";
  $("notifList").innerHTML = !n
    ? emptyMsg(state.notifError ? state.notifError.message : "No notifications available yet.")
    : markAll + (n.length ? n.map(x => `<div class="notif-item ${x.is_read ? "" : "unread"}">
        <div><strong>${esc(x.title)}</strong><p>${esc(x.message)}</p>
        <small>${esc(fmtDT(x.created_at))} · ${x.is_read ? "Read" : "Unread"}</small>
        ${x.is_read ? "" : `<button class="btn outline" type="button" data-driver-read="${esc(x.notification_id)}">Mark as read</button>`}
        </div></div>`).join("") : emptyMsg("No notifications available yet."));
}
function renderProfile() {
  const p = state.profile, bus = p.bus;
  $("profileInfo").innerHTML = row("Full name", p.name) + row("Email", p.email) + row("Role", p.role) + row("Driver ID", p.driver_id) +
    row("License number", p.license_number) + row("Phone number", p.phone) + row("Assigned bus", bus ? bus.bus_number : null);
  $("setInfo").innerHTML = row("Name", p.name) + row("Email", p.email) + row("Role", p.role) + row("Account active", p.is_active === undefined ? null : (p.is_active ? "Yes" : "No"));
}
function renderAll() { renderHeader(); renderDashboard(); renderBus(); renderRoute(); renderTrips(); renderTrip(); renderGps(); renderTripStats(); renderHistory(); renderNotifications(); renderProfile(); }

/* ---------- maps (Leaflet + OpenStreetMap) ---------- */
const MAP_TARGETS = { dash: ["dashMap", "dashMapNote", "dashMapLabel"], route: ["routeMap", "routeMapNote", null] };
function ensureMap(key) {
  if (state.maps[key] || typeof L === "undefined") return state.maps[key] || null;
  const el = $(MAP_TARGETS[key][0]); if (!el) return null;
  const map = L.map(el, { zoomControl: true }).setView([20.5937, 78.9629], 5);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap contributors" }).addTo(map);
  state.maps[key] = { map, layer: L.layerGroup().addTo(map), me: null };
  return state.maps[key];
}
function renderMaps() { Object.keys(MAP_TARGETS).forEach(renderMap); }

function validMapPoint(latValue, lngValue) {
  if (
    latValue === null || latValue === undefined || String(latValue).trim() === "" ||
    lngValue === null || lngValue === undefined || String(lngValue).trim() === ""
  ) return null;

  const lat = Number(latValue);
  const lng = Number(lngValue);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180 ||
      (lat === 0 && lng === 0)) return null;

  return [lat, lng];
}

function renderMap(key) {
  const m = ensureMap(key); if (!m) return;
  m.layer.clearLayers(); m.me = null;
  const t = currentTrip(), pts = [], stops = (t && t.stops) || [];
  stops.forEach((s) => {
    const point = validMapPoint(s.latitude, s.longitude);
    if (!point) return;

    pts.push(point);
    L.marker(point, { icon: L.divIcon({ className: "", html: `<div class="num-pin">${esc(s.stop_order)}</div>`, iconSize: [26, 26] }) }).bindPopup(esc(s.stop_name)).addTo(m.layer);
  });
  if (pts.length > 1) {
    const routeLine = L.polyline(pts, {
      color: "#1d4ed8", weight: 3, dashArray: "6 8"
    }).addTo(m.layer);

    const coords = pts.map(([lat, lng]) => `${lng},${lat}`).join(";");

    fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`)
      .then(r => {
        if (!r.ok) throw new Error("Routing unavailable");
        return r.json();
      })
      .then(data => {
        const road = data.routes?.[0]?.geometry?.coordinates;
        if (!road?.length) return;
        m.layer.removeLayer(routeLine);
        L.polyline(road.map(([lng, lat]) => [lat, lng]), {
          color: "#1d4ed8", weight: 4, opacity: 0.85
        }).addTo(m.layer);
      })
      .catch(err => console.warn("Driver road routing:", err));
  }
  const ll = t && t.last_location;
  const lastPoint = ll ? validMapPoint(ll.latitude, ll.longitude) : null;
  if (lastPoint) {
    pts.push(lastPoint);
    L.circleMarker(lastPoint, { radius: 9, color: "#15803d", fillColor: "#22c55e", fillOpacity: 0.9 }).bindPopup(`Last stored bus position<br>${esc(fmtDT(ll.recorded_at))}`).addTo(m.layer);
  }

  const gpsPoint = validMapPoint(state.gps.lat, state.gps.lng);
  if (gpsPoint) {
    pts.push(gpsPoint);
    placeDeviceMarker(m);
  }
  if (pts.length) m.map.fitBounds(pts, { padding: [30, 30], maxZoom: 16 });
  const [, noteId, labelId] = MAP_TARGETS[key];
  if (labelId) setText(labelId, t ? `${dash(t.route.route_code)} · ${dash(t.route.start_point)} → ${dash(t.route.end_point)}` : "");
  setText(noteId, !t ? "No trip selected, so there is no route to show."
    : !stops.length ? "Stops for this trip are not available."
    : state.gps.status === "active" ? "Your live bus position is shown with the bus icon. The dashed line joins stops in order; it is not the road path."
    : ll ? "Green marker: last bus position stored by the backend. The dashed line joins stops in order; it is not the road path."
    : "GPS not started. No bus position available yet. The dashed line joins stops in order; it is not the road path.");
}
function placeDeviceMarker(m) {
  const p = [state.gps.lat, state.gps.lng];

  const busIcon = L.divIcon({
    className: "driver-live-bus-icon",
    html: `<div style="width:44px;height:44px;border:3px solid #ffffff;border-radius:50%;background:#ffffff;display:flex;align-items:center;justify-content:center;font-size:27px;box-shadow:0 3px 12px rgba(15,23,42,0.35);">🚌</div>`,
    iconSize: [48, 48],
    iconAnchor: [24, 24],
    popupAnchor: [0, -24]
  });

  if (!m.me) {
    m.me = L.marker(p, {
      icon: busIcon,
      title: "Live bus location",
      zIndexOffset: 1000
    }).bindPopup("Live bus location").addTo(m.layer);
  } else {
    m.me.setLatLng(p);
    m.me.setIcon(busIcon);
  }
}
function updateDeviceMarkers() { Object.values(state.maps).forEach(placeDeviceMarker); }

/* ---------- trip selection + actions (backend decides every status) ---------- */
async function selectTrip(id) {
  if (state.busy) return;
  const trip = state.available && state.available.find((t) => sameId(t.trip_id, id)); if (!trip) return;
  if (sameId(state.selectedId, id)) return;
  if (state.gps.watchId !== null) { stopGps(false); setMsg("gpsNote", "GPS sharing stopped because you selected a different trip.", ""); }
  state.selectedId = trip.trip_id; state.busy = true; renderAll();
  await fetchServerTrip();
  state.busy = false; renderAll();
  setMsg("tripsMsg", "Trip selected successfully.", "ok");
}
async function refreshTrips() {
  if (state.busy || state.loadingTrips) return;
  const before = state.selectedId; await loadTripData();
  if (before !== null && !selectedAvailable() && !(state.serverTrip && sameId(state.serverTrip.trip_id, before))) state.selectedId = null;
  renderAll();
}
async function tripAction(kind) {
  const t = currentTrip(); if (!t || state.busy) return;
  state.busy = true; const btn = $(kind === "start" ? "startTripBtn" : "endTripBtn");
  renderAll(); btn.classList.add("busy"); setMsg("tripMsg", kind === "start" ? "Starting trip…" : "Ending trip…", "");
  try {
    await api(kind === "start" ? ENDPOINTS.start(t.trip_id) : ENDPOINTS.end(t.trip_id), { method: "POST" });
    if (kind === "end") stopGps(false);
    state.selectedId = t.trip_id;
    await loadTripData();   // re-read the real state from the database
    setMsg("tripMsg", kind === "start" ? "Trip started. You can now start GPS sharing." : "Trip ended. GPS sharing has stopped.", "ok");
  } catch (e) { setMsg("tripMsg", e.message, "error"); await loadTripData().catch(() => {}); }
  state.busy = false; btn.classList.remove("busy"); renderAll();
}

/* ---------- GPS (browser Geolocation API -> FastAPI -> Kafka -> PostgreSQL) ---------- */
function ensureGpsPolling() {
  if (gpsPollTimer !== null) return;

  gpsPollTimer = setInterval(() => {
    if (state.gps.watchId === null) return;

    navigator.geolocation.getCurrentPosition(
      onGpsSuccess,
      onGpsError,
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
  }, GPS_SEND_INTERVAL_MS);
}

function ensureGpsSharing() {
  if (
    localStorage.getItem(gpsResumeStorageKey()) !== "true" ||
    !state.profile?.bus
  ) return;

  if (state.gps.watchId === null) {
    startGps();
    return;
  }

  ensureGpsPolling();
}

function startGps() {
  if (!state.profile?.bus) { setMsg("gpsNote", "No bus is assigned to your driver account.", "error"); return; }
  if (!("geolocation" in navigator)) { state.gps.status = "error"; setMsg("gpsNote", "This device or browser does not support GPS.", "error"); renderGps(); return; }
  if (state.gps.watchId !== null) return;
  if (!window.isSecureContext) { setMsg("gpsNote", "GPS requires HTTPS. Open the driver dashboard using a secure HTTPS connection.", "error"); return; }
  localStorage.setItem(gpsResumeStorageKey(), "true");
  setMsg("gpsNote", "Waiting for location permission…", "");
  state.gps.status = "requesting"; state.gps.tripId = null; renderGps();
  state.gps.watchId = navigator.geolocation.watchPosition(onGpsSuccess, onGpsError, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });

  // Keep polling active even if the browser stops delivering watchPosition callbacks.
  ensureGpsPolling();
}
function stopGps(silent, preservePreference = false) {
  if (gpsPollTimer !== null) {
    clearInterval(gpsPollTimer);
    gpsPollTimer = null;
  }
  if (state.gps.watchId !== null && "geolocation" in navigator) navigator.geolocation.clearWatch(state.gps.watchId);
  state.gps.watchId = null; state.gps.tripId = null; state.gps.status = "not_started";
  if (!preservePreference) localStorage.removeItem(gpsResumeStorageKey());
  if (!silent) { setMsg("gpsNote", "GPS sharing stopped.", ""); renderGps(); }
}
function onGpsSuccess(pos) {
  const g = state.gps; g.status = "active"; g.lat = pos.coords.latitude; g.lng = pos.coords.longitude; g.time = new Date(pos.timestamp).toISOString();
  updateDeviceMarkers(); renderGps();
  if (Date.now() - g.lastSent >= GPS_SEND_INTERVAL_MS) {
    g.lastSent = Date.now();
    sendLocation(pos.coords, pos.timestamp);
  }
}
function onGpsError(err) {
  const g = state.gps;

  if (err.code === 1) {
    // Permission denied: stop sharing until the driver enables permission.
    g.status = "denied";
    if (g.watchId !== null) navigator.geolocation.clearWatch(g.watchId);
    g.watchId = null;

    if (gpsPollTimer !== null) {
      clearInterval(gpsPollTimer);
      gpsPollTimer = null;
    }

    localStorage.removeItem(gpsResumeStorageKey());
    setMsg("gpsNote", "Location permission denied. Allow browser location permission and start GPS again.", "error");
  } else {
    // Temporary GPS unavailable/timeout: keep polling and retry.
    g.status = "requesting";
    setMsg("gpsNote", "GPS signal temporarily unavailable. Retrying automatically...", "");
  }

  renderGps();
}
async function sendLocation(c, timestamp) {
  const g = state.gps;
  if (g.sending) return;
  g.sending = true;
  const speed = typeof c.speed === "number" && c.speed >= 0 ? Number((c.speed * 3.6).toFixed(2)) : null;
  try {
    const result = await api(ENDPOINTS.geofence, {
      method: "POST",
      body: JSON.stringify({
        latitude: c.latitude,
        longitude: c.longitude,
        speed,
        recorded_at: new Date(timestamp).toISOString()
      })
    });
    const action = result.trip_action;
    setMsg("gpsNote",
      action === "TRIP_STARTED" ? `Automatic trip ${result.trip_id} started. GPS is being shared.` :
      action === "TRIP_COMPLETED" ? `Trip ${result.trip_id} completed automatically.` :
      result.inside_campus ? "GPS active: bus is inside campus geofence." : "GPS active: monitoring bus outside campus.",
      "ok"
    );
    if (action === "TRIP_STARTED" || action === "TRIP_COMPLETED") {
      await loadTripData();
      renderAll();
    }
  } catch (e) {
    // Retry on the next GPS sample after a temporary network/API failure.
    g.lastSent = 0;
    setMsg("gpsNote", e.message || "Could not send GPS location. Retrying...", "error");
  } finally {
    g.sending = false;
  }
}

/* ---------- navigation + events (bound once) ---------- */
const TITLES = { dashboard: "Driver Dashboard", available: "Available Trips", bus: "My Bus", route: "My Route", trip: "Current Trip", gps: "GPS Tracking", history: "Trip History", notifications: "Notifications", profile: "My Profile", settings: "Settings" };
function closeDrawer() { $("sidebar").classList.remove("open"); $("sidebarOverlay").classList.remove("show"); $("mobileMenuBtn").setAttribute("aria-expanded", "false"); }
function toggleDrawer() { const open = $("sidebar").classList.toggle("open"); $("sidebarOverlay").classList.toggle("show", open); $("mobileMenuBtn").setAttribute("aria-expanded", String(open)); }
function showSection(page) {
  if (!TITLES[page]) page = "dashboard";
  $$(".page-section").forEach((s) => s.classList.toggle("active", s.id === `${page}Section`));
  $$(".menu-item[data-page]").forEach((m) => m.classList.toggle("active", m.dataset.page === page));
  setText("pageTitle", TITLES[page]); closeDrawer(); window.scrollTo({ top: 0 });

  // Keep GPS sharing and its polling timer alive across sidebar sections.
  ensureGpsSharing();
  if (page === "dashboard" || page === "route") { renderMaps(); setTimeout(() => Object.values(state.maps).forEach((m) => m.map.invalidateSize()), 120); }
  if (page === "settings") {
    showGpsPermission();
    loadNotificationPreferences();
  }
}
async function showGpsPermission() {
  let text = "Your browser will ask for location permission when you start GPS sharing.";
  try { if (navigator.permissions) { const p = await navigator.permissions.query({ name: "geolocation" }); text = `Location permission: ${p.state}. Change it in your browser's site settings.`; } } catch (e) { /* unsupported */ }
  setText("setGpsPerm", text);
}
function bindEvents() {
  $$(".menu-item[data-page]").forEach((m) => m.addEventListener("click", (e) => { e.preventDefault(); showSection(m.dataset.page); }));
  document.addEventListener("click", (e) => {
    const open = e.target.closest("[data-open-page]"); if (open) showSection(open.dataset.openPage);
    const sel = e.target.closest("[data-select-trip]"); if (sel) selectTrip(sel.dataset.selectTrip);
  });
  $("mobileMenuBtn").addEventListener("click", toggleDrawer); $("sidebarOverlay").addEventListener("click", closeDrawer);
  $("notifBtn").addEventListener("click", () => { showSection("notifications"); fetchNotifs().then(renderNotifications); });
  $("notifList").addEventListener("click", async e => {
    const readButton = e.target.closest("[data-driver-read]");
    if (readButton) {
      try { await markDriverNotificationRead(readButton.dataset.driverRead); }
      catch (err) { showBanner(err.message, true); }
    }
    if (e.target.closest("#driverMarkAllRead")) {
      try { await markAllDriverNotificationsRead(); }
      catch (err) { showBanner(err.message, true); }
    }
  });
  document.querySelectorAll("#settingsSection [data-setting]").forEach(input => {
    input.addEventListener("change", saveNotificationPreferences);
  });
  $("profileBtn").addEventListener("click", () => showSection("profile"));
  [$("logoutTop"), $("logoutSide"), $("logoutSettings")].forEach((b) => b.addEventListener("click", logout));
  $("refreshTripsBtn").addEventListener("click", refreshTrips);
  $("startTripBtn").addEventListener("click", () => tripAction("start"));
  $("endTripBtn").addEventListener("click", () => { if (confirm("End this trip? GPS sharing will stop.")) tripAction("end"); });
  $("startGpsBtn").addEventListener("click", startGps); $("stopGpsBtn").addEventListener("click", () => stopGps(false));
  window.addEventListener("resize", () => { if (window.innerWidth > 900) closeDrawer(); Object.values(state.maps).forEach((m) => m.map.invalidateSize()); });
  window.addEventListener("pagehide", () => stopGps(true, true));

  // Resume GPS when a page is restored from the browser back-forward cache.
  window.addEventListener("pageshow", () => {
    if (
      localStorage.getItem(gpsResumeStorageKey()) === "true" &&
      state.profile?.bus &&
      state.gps.watchId === null
    ) {
      startGps();
    }
  });

  // Resume GPS when the driver returns to this dashboard.
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      localStorage.getItem(gpsResumeStorageKey()) === "true" &&
      state.profile?.bus &&
      state.gps.watchId === null
    ) {
      startGps();
    }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
  document.addEventListener("error", (e) => { // missing bus photo -> show text fallback instead of a broken image
    const img = e.target;
    if (img && img.tagName === "IMG" && img.hasAttribute("data-fallback")) { img.hidden = true; const f = img.parentElement.querySelector(".photo-fallback"); if (f) f.hidden = false; }
  }, true);
}

async function init() {
  if (!getToken()) { redirectLogin(); return; }
  bindEvents();
  try { state.profile = await api(ENDPOINTS.profile); }  // the backend confirms the DRIVER role (403 otherwise)
  catch (e) {
    $("bootSkeleton").hidden = true;
    if (e.status === 403) { $("deniedPanel").hidden = false; return; }
    showBanner(e.message, true); return;
  }
  $("bootSkeleton").hidden = true; $("appContent").hidden = false;
  renderHeader(); renderProfile(); renderTrips(); renderTrip(); renderDashboard(); renderMaps();
  await initialLoad();
  renderAll();

  // Resume GPS for every driver who previously enabled sharing.
  // Active trip is not required; geofence will start trips automatically.
  if (localStorage.getItem(gpsResumeStorageKey()) === "true" && state.profile?.bus) {
    startGps();
  }
}
document.addEventListener("DOMContentLoaded", init);

/* ---------- PWA service worker registration ---------- */
async function registerDriverServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    console.warn("Service Worker is not supported by this browser.");
    return;
  }

  try {
    const registration = await navigator.serviceWorker.register(
      "../service-worker.js",
      { scope: "../" }
    );
    console.log("Driver PWA Service Worker registered:", registration.scope);
  } catch (error) {
    console.error("Driver PWA Service Worker registration failed:", error);
  }
}

registerDriverServiceWorker();
