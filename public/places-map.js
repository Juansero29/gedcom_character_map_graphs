/* Real-place map for the companion. Leaflet + OpenStreetMap, no API key. */
(function () {
  const state = {
    places: [],
    map: null,
    layer: null,
    route: null,
    visible: false,
    focusPlace: null,
    markers: new Map(),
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
    state.map = L.map(host, { zoomControl: true, attributionControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(state.map);
    state.layer = L.layerGroup().addTo(state.map);
    return state.map;
  }

  function accuracyKm(place) {
    const km = Number(place && place.geo_accuracy_km);
    return Number.isFinite(km) && km > 0 ? km : 0;
  }

  function popupHtml(place) {
    const wiki = place.wikipedia_url
      ? `<a href="${place.wikipedia_url}" target="_blank" rel="noopener noreferrer">${t(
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
      document.querySelector("#graphContainer .place-bar:not(.is-hidden)"),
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

  function render() {
    const map = ensureMap();
    if (!map || !state.layer) return;
    state.layer.clearLayers();
    const places = mappedPlaces();
    const route = chapterRoute();
    const active = state.focusPlace || currentStop(route);
    const bounds = [];
    state.markers = new Map();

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
      const marker = L.circleMarker([lat, lon], {
        radius: isActive ? 10 : onRoute ? 8 : 6,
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

    const stops = chapterStops();
    for (let i = 1; i < stops.length; i++) {
      const from = stops[i - 1];
      const to = stops[i];
      const latlngs = [
        [Number(from.place.lat), Number(from.place.lon)],
        [Number(to.place.lat), Number(to.place.lon)],
      ];
      const moment = to.moment || from.moment;
      L.polyline(latlngs, {
        color: "#9a3412",
        weight: 3,
        opacity: 0.8,
        dashArray: "6 6",
        interactive: false,
      }).addTo(state.layer);
      const hit = L.polyline(latlngs, {
        color: "#9a3412",
        weight: 16,
        opacity: 0,
      });
      hit.bindPopup(travelPopupHtml(from.place, to.place, moment));
      hit.addTo(state.layer);
    }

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
          : t("placeMapEmpty", "No real places have coordinates yet. In X-Ray, use Locate real places.");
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
      centerMapOn(
        map,
        Number(active.lat),
        Number(active.lon),
        Math.max(map.getZoom() || 6, 7)
      );
    } else if (bounds.length) {
      map.fitBounds(bounds, {
        paddingTopLeft: [28, Math.max(28, insets.top)],
        paddingBottomRight: [28, Math.max(28, insets.bottom)],
        maxZoom: 8,
      });
    } else map.setView([46.6, 2.4], 5);
  }

  function findPlace(text) {
    const raw = String(text || "").trim();
    if (!raw) return null;
    const exact = mappedPlaces().find((place) => fold(place.name) === fold(raw));
    if (exact) return exact;
    return resolvePlace(raw);
  }

  window.PlacesMap = {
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
    clearFocus() {
      if (!state.focusPlace) return;
      state.focusPlace = null;
      if (state.visible) render();
    },
  };
})();
