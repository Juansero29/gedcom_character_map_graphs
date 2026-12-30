/* Real-place map for the companion. Leaflet + OpenStreetMap, no API key. */
(function () {
  const state = {
    places: [],
    map: null,
    layer: null,
    route: null,
    visible: false,
    focusPlace: null,
    guest: null, // a place shown on request that the chapter does not have
    framedRoute: "",
    markers: new Map(),
    labels: null,
    stopMotion: null, // ends the animation of the lines
    labelled: [], // what drawLabels() has to name: { place, kind, radius }
  };

  function t(key, fallback) {
    if (window.t) {
      const value = window.t(key);
      if (value && value !== key) return value;
    }
    return fallback;
  }

  function fold(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function mappedPlaces() {
    return (state.places || []).filter(
      (place) => Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
    );
  }

  /** Those of the chapter, and the one shown on request. */
  function shownPlaces() {
    const places = mappedPlaces();
    return state.guest ? places.concat(state.guest) : places;
  }

  function resolvePlace(text) {
    const hay = fold(text);
    if (!hay) return null;
    let best = null;
    mappedPlaces().forEach((place) => {
      const names = [place.name].concat(place.aliases || []);
      names.forEach((name) => {
        const needle = fold(name);
        if (needle.length < 4) return;
        const index = hay === needle ? 0 : hay.indexOf(needle);
        if (index < 0) return;
        if (
          !best ||
          index < best.index ||
          (index === best.index && needle.length > best.length)
        ) {
          best = { place, length: needle.length, index };
        }
      });
    });
    return best ? best.place : null;
  }

  function chapterStops() {
    const narrative = window.__chapterNarrative;
    if (!narrative) return [];
    const stops = [];
    const push = (place, moment) => {
      if (!place) return;
      const prev = stops[stops.length - 1];
      if (prev && prev.place.name === place.name) return;
      stops.push({ place, moment: moment || null });
    };
    push(resolvePlace(narrative.location || narrative.place || ""), null);
    const travels = Array.isArray(narrative.travels) ? narrative.travels : [];
    travels.forEach((travel) => {
      push(resolvePlace(travel.from || travel.from_place || ""), travel);
      push(resolvePlace(travel.to || travel.to_place || ""), travel);
    });
    const moments = Array.isArray(narrative.moments) ? narrative.moments : [];
    moments.forEach((moment) => {
      push(
        resolvePlace(moment.place || moment.location || "") ||
          resolvePlace([moment.label, moment.summary].filter(Boolean).join(" ")),
        moment
      );
    });
    return stops;
  }

  function chapterRoute() {
    return chapterStops().map((stop) => stop.place);
  }

  function characterNames(ids) {
    const nodes = window.allNodes || [];
    return (Array.isArray(ids) ? ids : [])
      .map((raw) => {
        const id = String(raw || "").trim();
        const hit = nodes.find(
          (node) => node.id === id || node.id === `@${String(id).replace(/@/g, "")}@`
        );
        return hit?.name || "";
      })
      .filter(Boolean);
  }

  function travelPopupHtml(fromPlace, toPlace, moment) {
    const who = characterNames(moment?.characters);
    const label = String(moment?.label || "").replace(/</g, "&lt;");
    const summary = String(moment?.summary || "").replace(/</g, "&lt;");
    const fromName = String(fromPlace?.name || "").replace(/</g, "&lt;");
    const toName = String(toPlace?.name || "").replace(/</g, "&lt;");
    return [
      `<strong>${t("placeTravelTitle", "Movement")}</strong>`,
      `<p>${t("placeTravelFromTo", "From {from} to {to}")
        .replace("{from}", fromName)
        .replace("{to}", toName)}</p>`,
      label ? `<p>${label}</p>` : "",
      summary ? `<p>${summary}</p>` : "",
      `<p>${
        who.length
          ? t("placeTravelWho", "Who: {who}").replace("{who}", who.join(", ").replace(/</g, "&lt;"))
          : t("placeTravelUnknownWho", "The people involved are not named.")
      }</p>`,
    ].join("");
  }

  function syncLegend(mode) {
    const graphList = document.getElementById("legendGraphList");
    const mapList = document.getElementById("legendMapList");
    const showMap = mode === "map";
    if (graphList) graphList.hidden = showMap;
    if (mapList) mapList.hidden = !showMap;
  }

  function currentStop(route) {
    const narrative = window.__chapterNarrative;
    if (!narrative || !route.length) return route[route.length - 1] || null;
    const time = window.__narrativeTime ? +new Date(window.__narrativeTime) : NaN;
    const moments = Array.isArray(narrative.moments) ? narrative.moments.slice() : [];
    moments.sort((a, b) => +new Date(a.at) - +new Date(b.at));
    let active = null;
    moments.forEach((moment) => {
      const at = +new Date(moment.at);
      if (!Number.isNaN(time) && !Number.isNaN(at) && at > time) return;
      active =
        resolvePlace(moment.place || moment.location || "") ||
        resolvePlace([moment.label, moment.summary].filter(Boolean).join(" ")) ||
        active;
    });
    return active || resolvePlace(narrative.location || "") || route[route.length - 1];
  }

  function ensureMap() {
    const host = document.getElementById("placesMap");
    if (!host || !window.L) return null;
    if (state.map) return state.map;
    state.map = L.map(host, { zoomControl: false, attributionControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(state.map);
    state.layer = L.layerGroup().addTo(state.map);
    state.labels = L.layerGroup().addTo(state.map);
    state.map.on("zoomend", drawLabels);
    return state.map;
  }

  const LABEL_MAX_WIDTH = 170;
  let labelPen = null;

  /** Size of a name on the map; the styles of .place-label use the same font and limits. */
  function labelWidth(name, strong) {
    labelPen = labelPen || document.createElement("canvas").getContext("2d");
    const family = getComputedStyle(document.body).fontFamily || "sans-serif";
    labelPen.font = `${strong ? 700 : 600} 12px ${family}`;
    return Math.min(LABEL_MAX_WIDTH, Math.ceil(labelPen.measureText(name).width) + (strong ? 14 : 4));
  }

  /** Write the names that fit at this zoom. They stay right while the map is only moved. */
  function drawLabels() {
    if (!state.map || !state.labels) return;
    state.labels.clearLayers();
    if (state.map.getZoom() == null) return;
    const items = state.labelled.map(({ place, kind, radius }, index) => {
      const pin = state.map.project([Number(place.lat), Number(place.lon)]);
      const strong = kind !== "other";
      const name = String(place.name || "");
      return { id: String(index), place, kind, radius, name, x: pin.x, y: pin.y, width: labelWidth(name, strong), height: strong ? 20 : 16 };
    });
    // First come, first served: a town before the approximate places and the long names around it
    const order = items
      .filter((item) => item.name)
      .sort((a, b) => Math.sign(accuracyKm(a.place)) - Math.sign(accuracyKm(b.place)) || a.name.length - b.name.length);
    const spots = PlaceLabels.arrange(order);
    items.forEach((item) => {
      const spot = spots.get(item.id);
      if (!spot) return;
      const text = document.createElement("span");
      text.textContent = item.name; // book data, never read as HTML
      const label = L.marker([Number(item.place.lat), Number(item.place.lon)], {
        icon: L.divIcon({
          className: `place-label is-${item.kind}`,
          html: text,
          iconSize: [item.width, item.height],
          iconAnchor: [item.x - spot.left, item.y - spot.top],
        }),
        keyboard: false,
        zIndexOffset: item.kind === "active" ? 2000 : item.kind === "route" ? 1000 : 0,
      });
      label.on("click", () => window.PlacesMap.focusPlace(item.place));
      label.addTo(state.labels);
    });
  }

  function accuracyKm(place) {
    const km = Number(place && place.geo_accuracy_km);
    return Number.isFinite(km) && km > 0 ? km : 0;
  }

  /** The address when it is one of Wikipedia, safe to put in HTML; otherwise "". */
  function wikipediaLink(raw) {
    try {
      const url = new URL(String(raw || ""));
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      if (!/(^|\.)wikipedia\.org$/i.test(url.hostname)) return "";
      return url.href.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    } catch (_) {
      return "";
    }
  }

  function popupHtml(place) {
    const link = wikipediaLink(place.wikipedia_url);
    const wiki = link
      ? `<a href="${link}" target="_blank" rel="noopener noreferrer">${t(
          "placeWikipedia",
          "Wikipedia"
        )}</a>`
      : "";
    const desc = place.description
      ? `<p>${String(place.description).replace(/</g, "&lt;")}</p>`
      : "";
    const km = accuracyKm(place);
    const approx = km
      ? `<p>${t("placeApprox", "Approximate position, within about {km} km").replace(
          "{km}",
          String(km)
        )}</p>`
      : "";
    return `<strong>${String(place.name || "").replace(/</g, "&lt;")}</strong>${approx}${desc}${wiki}`;
  }

  function focusZoom(place) {
    const km = accuracyKm(place);
    if (km >= 25) return 8;
    if (km >= 8) return 10;
    if (km > 0) return 11;
    return 12;
  }

  function visibleMapInsets(map) {
    const host = map.getContainer();
    const box = host.getBoundingClientRect();
    let top = 0;
    let bottom = 0;
    const chrome = [
      document.querySelector("#graphContainer .stage-topbar"),
    ];
    chrome.forEach((el) => {
      if (!el || el.hidden) return;
      const rect = el.getBoundingClientRect();
      if (rect.height < 2 || rect.bottom <= box.top || rect.top >= box.bottom) return;
      top = Math.max(top, rect.bottom - box.top + 8);
    });
    const panel = document.getElementById("narrativePanel");
    if (panel && !panel.classList.contains("is-hidden")) {
      const face = panel.classList.contains("is-collapsed")
        ? panel
        : document.getElementById("narrativeBody") || panel;
      const rect = face.getBoundingClientRect();
      if (rect.height > 2) bottom = Math.max(bottom, box.bottom - rect.top + 8);
    }
    if (box.height - top - bottom < 80) return { top: 0, bottom: 0, box };
    return { top, bottom, box };
  }

  function centerMapOn(map, lat, lon, zoom) {
    map.setView([lat, lon], zoom, { animate: false });
    const insets = visibleMapInsets(map);
    const mapCenterY = insets.box.top + insets.box.height / 2;
    const visibleCenterY = insets.box.top + insets.top + (insets.box.height - insets.top - insets.bottom) / 2;
    const dy = mapCenterY - visibleCenterY;
    // Instant pan: a Leaflet popup stops an in-flight pan animation and pulls the place back.
    if (Math.abs(dy) > 1) map.panBy([0, dy], { animate: false });
  }

  /** The journeys of the chapter as RouteMotion wants them, with the places and texts found. */
  function chapterJourneys() {
    const narrative = window.__chapterNarrative || {};
    const list = (value) => (Array.isArray(value) ? value : []);
    const moments = list(narrative.moments).slice().sort((a, b) => +new Date(a.at) - +new Date(b.at));
    const time = window.__narrativeTime ? +new Date(window.__narrativeTime) : NaN;
    let current = moments.length ? 0 : -1;
    moments.forEach((moment, index) => {
      if (+new Date(moment.at) <= time) current = index;
    });
    const events = moments.map((moment) => ({
      place: resolvePlace(moment.place || moment.location || "")?.name || "",
      label: moment.label,
      text: [moment.label, moment.summary].filter((text) => typeof text === "string").join(" "),
    }));
    const travels = list(narrative.travels);
    const named = travels.map((travel) => ({
      from: resolvePlace(travel.from || travel.from_place || "")?.name || "",
      to: resolvePlace(travel.to || travel.to_place || "")?.name || "",
      label: travel.label,
    }));
    return RouteMotion.lines(named, events, current).map((line) => ({
      ...line,
      moment: line.travel == null ? moments[line.event] : travels[line.travel],
    }));
  }

  const LINE = { color: "#9a3412", weight: 3, dashArray: "6 6", interactive: false };
  const FRAME_MS = 66; // enough for a slow line, and spares the battery and an e-ink screen

  /** Lines of the journeys. Those of the current event draw themselves, from start to end, in a loop. */
  function drawRoute(map) {
    const places = new Map(mappedPlaces().map((place) => [place.name, place]));
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const moving = [];
    chapterJourneys().forEach((line) => {
      const from = places.get(line.from);
      const to = places.get(line.to);
      if (!from || !to) return;
      const ends = [
        [Number(from.lat), Number(from.lon)],
        [Number(to.lat), Number(to.lon)],
      ];
      const animated = line.moving && !calm;
      // Under a moving line, its whole way stays faintly visible
      L.polyline(ends, { ...LINE, opacity: animated ? 0.25 : 0.8 }).addTo(state.layer);
      if (animated) {
        const drawn = L.polyline([ends[0], ends[0]], { ...LINE, weight: 4, opacity: 0.95 }).addTo(state.layer);
        moving.push({ drawn, start: map.project(ends[0], 0), end: map.project(ends[1], 0), from: ends[0] });
      }
      const hit = L.polyline(ends, { color: LINE.color, weight: 16, opacity: 0 });
      hit.bindPopup(travelPopupHtml(from, to, line.moment));
      hit.addTo(state.layer);
    });
    if (!moving.length) return;
    let frame = 0;
    let began = null;
    let painted = -Infinity;
    let shown = -1;
    const step = (now) => {
      frame = requestAnimationFrame(step);
      if (began === null) began = now;
      if (now - painted < FRAME_MS) return;
      painted = now;
      const part = RouteMotion.progress(now - began);
      if (part === shown) return; // the pause at the end
      shown = part;
      moving.forEach(({ drawn, start, end, from }) => {
        const tip = L.point(start.x + (end.x - start.x) * part, start.y + (end.y - start.y) * part);
        drawn.setLatLngs([from, map.unproject(tip, 0)]);
      });
    };
    frame = requestAnimationFrame(step);
    state.stopMotion = () => cancelAnimationFrame(frame);
  }

  function stopMotion() {
    state.stopMotion?.();
    state.stopMotion = null;
  }

  function render() {
    const map = ensureMap();
    if (!map || !state.layer) return;
    stopMotion();
    state.layer.clearLayers();
    const places = shownPlaces();
    const route = chapterRoute();
    const active = state.focusPlace || currentStop(route);
    const bounds = [];
    state.markers = new Map();
    state.labelled = [];

    places.forEach((place) => {
      const lat = Number(place.lat);
      const lon = Number(place.lon);
      const isActive = active && active.name === place.name;
      const onRoute = route.some((stop) => stop.name === place.name);
      const km = accuracyKm(place);
      const token = (name, fallback) =>
        getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
      const stroke = isActive
        ? token("--place-active", "#0e4f63")
        : onRoute
          ? token("--place-route", "#0f6f8c")
          : token("--place-muted", "#5f7180");
      const fill = isActive
        ? token("--place-active-fill", "#d7eef5")
        : onRoute
          ? token("--place-route-fill", "#1aa3c4")
          : token("--place-muted-fill", "transparent");
      const openPlace = () => {
        window.PlacesMap.focusPlace(place);
      };
      if (km) {
        const area = L.circle([lat, lon], {
          radius: km * 1000,
          color: stroke,
          weight: 1,
          dashArray: "5 5",
          fillColor: fill,
          fillOpacity: onRoute || isActive ? 0.16 : 0.06,
        });
        area.on("click", (event) => {
          L.DomEvent.stopPropagation(event);
          openPlace();
        });
        area.addTo(state.layer);
      }
      const radius = isActive ? 10 : onRoute ? 8 : 6;
      state.labelled.push({ place, kind: isActive ? "active" : onRoute ? "route" : "other", radius });
      const marker = L.circleMarker([lat, lon], {
        radius,
        color: stroke,
        weight: 2,
        dashArray: km ? "3 3" : null,
        fillColor: fill,
        fillOpacity: isActive || onRoute ? (km ? 0.72 : 0.95) : 0.08,
      });
      marker.bindPopup(popupHtml(place), { autoPan: false });
      marker.on("click", () => {
        if (state.focusPlace && state.focusPlace.name === place.name) return;
        openPlace();
      });
      marker.addTo(state.layer);
      state.markers.set(place.name, marker);
      bounds.push([lat, lon]);
    });

    drawRoute(map);

    const status = document.getElementById("placesMapStatus");
    if (status) {
      if (state.focusPlace) {
        const desc = String(state.focusPlace.description || "").replace(/\s+/g, " ").trim();
        const km = accuracyKm(state.focusPlace);
        const approx = km
          ? t("placeApprox", "Approximate position, within about {km} km").replace("{km}", String(km))
          : "";
        const detail = [approx, desc].filter(Boolean).join(" — ");
        status.textContent = detail
          ? `${state.focusPlace.name} — ${detail.slice(0, 160)}${detail.length > 160 ? "…" : ""}`
          : state.focusPlace.name;
      } else {
        status.textContent = places.length
          ? t("placeMapCount", "{n} places on the map").replace("{n}", String(places.length))
          : t("placeMapEmpty", "No real places have coordinates yet. In X-Ray, open the list of places and use Get missing coordinates.");
      }
    }

    map.invalidateSize();
    const insets = visibleMapInsets(map);
    if (state.focusPlace) {
      centerMapOn(
        map,
        Number(state.focusPlace.lat),
        Number(state.focusPlace.lon),
        Math.max(map.getZoom() || 6, focusZoom(state.focusPlace))
      );
      const marker = state.markers.get(state.focusPlace.name);
      if (marker) marker.openPopup();
    } else if (active) {
      let zoom = Math.max(map.getZoom() || 6, 7);
      // A new route starts close enough to see each of its places; then the reader's zoom stays
      const signature = route.map((place) => place.name).join("|");
      if (signature !== state.framedRoute) {
        state.framedRoute = signature;
        const stops = [...new Set(route)].map((place) => [Number(place.lat), Number(place.lon)]);
        // ...but not so close that some of them leave the view, with the current place in its middle
        const around = L.latLngBounds([[Number(active.lat), Number(active.lon)]]);
        stops.forEach(([lat, lon]) => {
          around.extend([lat, lon]);
          around.extend([2 * Number(active.lat) - lat, 2 * Number(active.lon) - lon]);
        });
        const whole = map.getBoundsZoom(around, false, L.point(120, 60 + insets.top + insets.bottom));
        const pins = stops.map((stop) => map.project(stop, 0));
        zoom = PlaceLabels.zoomToTellApart(pins, { gap: 90, min: Math.min(7, whole), max: Math.min(whole, 12) });
      }
      centerMapOn(map, Number(active.lat), Number(active.lon), zoom);
    } else if (bounds.length) {
      map.fitBounds(bounds, {
        paddingTopLeft: [28, Math.max(28, insets.top)],
        paddingBottomRight: [28, Math.max(28, insets.bottom)],
        maxZoom: 8,
      });
    } else map.setView([46.6, 2.4], 5);
    drawLabels();
  }

  function findPlace(text) {
    const raw = String(text || "").trim();
    if (!raw) return null;
    const exact = mappedPlaces().find((place) => fold(place.name) === fold(raw));
    if (exact) return exact;
    return resolvePlace(raw);
  }

  window.PlacesMap = {
    /** One step closer (1) or farther (-1). False when the map is not shown. */
    zoomBy(step) {
      if (!state.visible || !state.map) return false;
      state.map.setZoom(state.map.getZoom() + step);
      return true;
    },
    setPlaces(places) {
      state.places = Array.isArray(places) ? places : [];
      if (state.visible) render();
    },
    show() {
      const host = document.getElementById("placesMap");
      const svg = document.querySelector("#graphContainer > svg");
      const status = document.getElementById("placesMapStatus");
      if (host) host.hidden = false;
      if (status) status.hidden = false;
      if (svg) svg.style.display = "none";
      state.visible = true;
      syncLegend("map");
      render();
      if (state.map) state.map.invalidateSize();
    },
    hide() {
      const host = document.getElementById("placesMap");
      const status = document.getElementById("placesMapStatus");
      const svg = document.querySelector("#graphContainer > svg");
      if (host) host.hidden = true;
      if (status) status.hidden = true;
      if (svg) svg.style.display = "";
      state.visible = false;
      stopMotion();
      syncLegend("graph");
    },
    refresh() {
      if (state.visible) render();
    },
    isVisible() {
      return state.visible;
    },
    places() {
      return mappedPlaces();
    },
    findPlace,
    focusPlace(placeOrName) {
      const place = typeof placeOrName === "string" ? findPlace(placeOrName) : placeOrName;
      if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lon))) {
        return null;
      }
      state.focusPlace = place;
      if (state.visible) render();
      return place;
    },
    /** Show a place on request, whether the chapter has it or not. */
    showPlace(raw) {
      const place = { ...raw, lat: Number(raw?.lat), lon: Number(raw?.lon) };
      const known = mappedPlaces().find((item) => fold(item.name) === fold(place.name));
      state.guest = known ? null : place;
      return this.focusPlace(known || place);
    },
    clearFocus() {
      if (!state.focusPlace) return;
      state.focusPlace = null;
      state.guest = null;
      if (state.visible) render();
    },
  };
})();
