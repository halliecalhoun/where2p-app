(function () {
  "use strict";

  var REFUGE_ENDPOINT = "https://www.refugerestrooms.org/api/v1/restrooms/by_location";
  // Nominatim is first because Photon was taking about 19s, and search gave up
  // at 12s. Nominatim's usage policy: at most one request per second, no
  // autocomplete, cache repeats, and say the data is from OpenStreetMap.
  // Photon is only used when Nominatim does not answer.
  var NOMINATIM_ENDPOINT = "https://nominatim.openstreetmap.org/search";
  var PHOTON_ENDPOINT = "https://photon.komoot.io/api/";
  var GEOCODE_CACHE_KEY = "where2p:geocode-cache";
  var NOMINATIM_GAP_MS = 1000;
  var NOMINATIM_TIMEOUT_MS = 8000;
  var PHOTON_TIMEOUT_MS = 22000;
  var STORAGE_KEY = "where2p:last-query";
  var HIDDEN_REVIEWS_KEY = "where2p:hidden-reviews";
  var BLOCKED_NAMES_KEY = "where2p:blocked-names";
  var HIDDEN_CODES_KEY = "where2p:hidden-codes";
  var CODE_VOTES_KEY = "where2p:code-votes";
  var CODE_SUBMITS_KEY = "where2p:code-submits";
  var REVIEW_VOTES_KEY = "where2p:review-votes";
  var REVIEW_VOTE_AT_KEY = "where2p:review-vote-at";
  var AUTHOR_NAME_KEY = "where2p:author-name";
  var SAVED_KEY = "where2p:saved";
  var CLOSURE_VOTES_KEY = "where2p:closure-votes";
  var CLEAN_RATINGS_KEY = "where2p:clean-ratings";
  var EASY_PARKING_KEY = "where2p:easy-parking";
  var ADD_AT_KEY = "where2p:restroom-add-at";
  var PLACES_CACHE_KEY = "where2p:places-hours";

  var map = null;
  var restroomLayer = null;
  var originMarker = null;
  var originIcon = null;
  var restroomIcon = null;
  var markerById = {};
  var database = null;
  var requestId = 0;
  var busyId = 0;
  var activeReview = null;
  var loadedReviews = { restroomId: "", entries: [], helpful: {} };
  var lastHelpfulVoteAt = 0;
  var hiddenReviewIds = readJsonList(HIDDEN_REVIEWS_KEY);
  var blockedNames = readJsonList(BLOCKED_NAMES_KEY);
  var hiddenCodeKeys = readJsonList(HIDDEN_CODES_KEY);
  var currentCode = null;
  var codeViewedKey = "";
  var lastFocus = null;
  var online = navigator.onLine !== false;
  var currentPlaces = [];
  var currentLabel = "";
  var originPoint = null;
  var detailsId = "";
  var hoursAbort = null;
  var hoursWatchdog = null;
  var nominatimNotBefore = 0;
  var codeHasText = {};
  var reviewCounts = {};
  var closureById = {};
  var cleanlinessById = {};
  var parkingById = {};
  var savedIds = {};
  var pinning = false;
  var pinPoint = null;
  var pinMarker = null;
  var placesQueue = 0;
  var statsToken = 0;
  var filters = {
    accessible: false,
    unisex: false,
    changing_table: false,
    open_now: false,
    hide_unknown: false,
    driver_friendly: false,
    saved: false
  };

  function init() {
    bindSkipLink();
    initMap();
    initFirebase();
    bindUi();
    bindNetwork();
    setListMessage("Restrooms will show up here after you share your location or search.");
    var ready = window.Where2PNative && window.Where2PNative.ready;
    if (ready && typeof ready.then === "function") {
      ready.then(restoreOrLocate);
    } else {
      restoreOrLocate();
    }
    rebuildSavedIds();
    bindChipRows();
    syncChipRows();
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
      document.fonts.ready.then(syncChipRows);
    }
    window.addEventListener("resize", function () {
      if (map) {
        map.invalidateSize();
      }
      syncChipRows();
    });
  }

  function bindChipRows() {
    document.querySelectorAll(".chip-row").forEach(function (row) {
      row.addEventListener("scroll", syncChipRows, { passive: true });
    });
  }

  function syncChipRows() {
    document.querySelectorAll(".chip-fade").forEach(function (fade) {
      var row = fade.querySelector(".chip-row");
      if (!row) {
        return;
      }
      var overflow = row.scrollWidth - row.clientWidth > 2;
      var maxScroll = row.scrollWidth - row.clientWidth;
      var atEnd = !overflow || row.scrollLeft >= maxScroll - 2;
      fade.classList.toggle("can-scroll", overflow && !atEnd);
    });
  }

  // Nothing in this file focuses the skip link. WKWebView can still focus the
  // first link on launch, and some engines treat that as :focus-visible, so
  // the pill stays clipped unless Tab moved focus here. Drop that launch focus.
  function bindSkipLink() {
    var skip = document.querySelector(".skip-link");
    if (!skip) {
      return;
    }
    var fromTab = false;
    var blockAutofocus = true;
    window.setTimeout(function () {
      blockAutofocus = false;
    }, 1000);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Tab") {
        fromTab = true;
        blockAutofocus = false;
      }
    }, true);
    function dropLaunchFocus() {
      skip.classList.remove("is-keyboard-focus");
      // blur() alone leaves the skip link as the next Tab start, so the
      // first real Tab would skip past it. Park focus on the body instead.
      if (!document.body.hasAttribute("tabindex")) {
        document.body.setAttribute("tabindex", "-1");
        document.body.focus();
        document.body.removeAttribute("tabindex");
      } else {
        skip.blur();
      }
    }
    document.addEventListener("focusin", function (event) {
      if (event.target === skip && fromTab) {
        skip.classList.add("is-keyboard-focus");
      } else if (event.target === skip && blockAutofocus) {
        dropLaunchFocus();
      } else if (event.target !== skip) {
        skip.classList.remove("is-keyboard-focus");
      }
      fromTab = false;
    }, true);
    skip.addEventListener("blur", function () {
      skip.classList.remove("is-keyboard-focus");
    });
    if (document.activeElement === skip) {
      dropLaunchFocus();
    }
  }

  function initMap() {
    if (!window.L) {
      return;
    }

    map = L.map("map", { scrollWheelZoom: true }).setView([39.5, -98.35], 4);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);

    restroomLayer = L.layerGroup().addTo(map);
    originIcon = L.divIcon({
      className: "pin pin-origin",
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      popupAnchor: [0, -12]
    });
    restroomIcon = L.divIcon({
      className: "pin pin-restroom",
      iconSize: [18, 18],
      iconAnchor: [9, 9],
      popupAnchor: [0, -10]
    });
    map.on("click", function (event) {
      if (!pinning || !event || !event.latlng) {
        return;
      }
      setPin(event.latlng.lat, event.latlng.lng);
    });
  }

  function initFirebase() {
    var config = window.WHERE2P_CONFIG && window.WHERE2P_CONFIG.firebase;
    if (!config || !window.firebase || !config.databaseURL) {
      return;
    }
    if (!config.apiKey || config.apiKey.indexOf("YOUR_") === 0) {
      return;
    }

    try {
      if (!firebase.apps.length) {
        firebase.initializeApp(config);
      }
      database = firebase.database();
      if (window.WHERE2P_CONFIG && window.WHERE2P_CONFIG.useEmulator && typeof database.useEmulator === "function") {
        database.useEmulator("127.0.0.1", 9000);
      }
    } catch (error) {
      database = null;
    }
  }

  function bindUi() {
    document.getElementById("search-form").addEventListener("submit", function (event) {
      event.preventDefault();
      var query = document.getElementById("place-query").value.trim();
      if (!query) {
        setStatus("Enter a city or address to search.");
        return;
      }
      searchPlace(query);
    });

    document.getElementById("locate").addEventListener("click", locate);

    document.querySelector(".suggestions").addEventListener("click", function (event) {
      var chip = event.target.closest(".chip");
      if (!chip) {
        return;
      }
      document.getElementById("place-query").value = chip.getAttribute("data-query");
      searchPlace(chip.getAttribute("data-query"));
    });

    document.getElementById("results-list").addEventListener("click", function (event) {
      var card = event.target.closest(".restroom-card");
      if (!card || event.target.closest("a")) {
        return;
      }
      var id = card.getAttribute("data-id");
      var name = card.getAttribute("data-name");
      if (event.target.closest("[data-action='reviews']")) {
        openReviews(id, name);
        return;
      }
      if (event.target.closest("[data-action='add']")) {
        openAddReview(id, name);
        return;
      }
      if (event.target.closest("[data-action='directions']")) {
        openDirections(id);
        return;
      }
      if (event.target.closest("[data-action='code']")) {
        openDetails(id, true);
        return;
      }
      if (event.target.closest("[data-action='save']")) {
        toggleSavedPlace(id);
        return;
      }
      if (event.target.closest("[data-action='more']")) {
        toggleCardMenu(card);
        return;
      }
      if (event.target.closest(".card-menu")) {
        onCardMenu(event, id, card);
        return;
      }
      openDetails(id);
    });

    var filtersEl = document.querySelector(".filters");
    if (filtersEl) {
      filtersEl.addEventListener("click", onFilterClick);
    }
    var detailsBody = document.getElementById("details-body");
    if (detailsBody) {
      detailsBody.addEventListener("click", onDetailsClick);
    }
    var mapEl = document.getElementById("map");
    if (mapEl) {
      mapEl.addEventListener("click", function (event) {
        var button = event.target.closest("[data-popup-details]");
        if (!button) {
          return;
        }
        openDetails(button.getAttribute("data-popup-details"));
      });
    }
    loadFilters();
    bindDoorCode();
    document.getElementById("add-restroom").addEventListener("click", openAddRestroom);
    document.getElementById("add-form").addEventListener("submit", submitAddRestroom);
    document.getElementById("add-pin").addEventListener("click", beginPin);
    document.getElementById("pin-cancel").addEventListener("click", cancelPin);
    document.addEventListener("click", function (event) {
      if (!event.target.closest(".card-menu") && !event.target.closest("[data-action='more']")) {
        closeCardMenus();
      }
    });

    document.getElementById("review-form").addEventListener("submit", submitReview);
    document.getElementById("reviews-list").addEventListener("click", onReviewClick);
    document.getElementById("reviews-list").addEventListener("submit", onReportSubmit);
    document.getElementById("reset-hidden").addEventListener("click", resetHiddenReviews);

    document.querySelectorAll("[data-close]").forEach(function (button) {
      button.addEventListener("click", function () {
        closeModal(button.getAttribute("data-close"));
      });
    });

    document.querySelectorAll(".modal").forEach(function (modal) {
      modal.addEventListener("click", function (event) {
        if (event.target === modal) {
          closeModal(modal.id);
        }
      });
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        closeModal("review-modal");
        closeModal("reviews-modal");
        closeModal("details-modal");
        closeModal("add-modal");
      }
    });
  }

  function restoreOrLocate() {
    var saved = "";
    try {
      saved = sessionStorage.getItem(STORAGE_KEY) || "";
    } catch (error) {
      saved = "";
    }

    if (saved) {
      document.getElementById("place-query").value = saved;
      searchPlace(saved);
      return;
    }

    locate();
  }

  function locate() {
    var id = ++requestId;
    if (!canLocate()) {
      setStatus("This browser can't share location. Search for a city or address instead.");
      return;
    }
    if (!isOnline()) {
      setStatus("You're offline. Reconnect, then try location again.");
      return;
    }

    track("search", { method: "current_location" });
    setStatus("Finding your location…");
    setOriginLegend("You");

    requestPosition().then(function (position) {
      if (id !== requestId) {
        return;
      }
      var coords = position && position.coords;
      if (!coords || !isFinite(coords.latitude) || !isFinite(coords.longitude)) {
        setStatus(locationErrorMessage({ code: 2 }));
        return;
      }
      setBusy(true, id);
      loadRestrooms(coords.latitude, coords.longitude, "you", id);
    }).catch(function (error) {
      if (id !== requestId) {
        return;
      }
      setStatus(locationErrorMessage(error));
      if (!document.querySelector(".restroom-card")) {
        setListMessage("Search for a city or address and restrooms will be listed here.");
      }
    });
  }

  function canLocate() {
    var native = window.Where2PNative;
    if (native && native.isNative && typeof native.getCurrentPosition === "function") {
      return true;
    }
    return !!navigator.geolocation;
  }

  function requestPosition() {
    var native = window.Where2PNative;
    var options = {
      enableHighAccuracy: false,
      timeout: 20000,
      maximumAge: 60000
    };
    if (native && native.isNative && typeof native.getCurrentPosition === "function") {
      return native.getCurrentPosition(options);
    }
    return new Promise(function (resolve, reject) {
      navigator.geolocation.getCurrentPosition(resolve, reject, options);
    });
  }

  function locationErrorMessage(error) {
    var native = window.Where2PNative && window.Where2PNative.isNative;
    var code = error && error.code;
    var message = error && error.message ? String(error.message) : "";
    var blob = String(code == null ? "" : code) + " " + message;
    var lower = blob.toLowerCase();
    if (code === "unsupported" || lower.indexOf("not implemented") !== -1) {
      return "This device can't share location. Search for a city or address instead.";
    }
    if (lower.indexOf("not enabled") !== -1 || lower.indexOf("disabled") !== -1 || lower.indexOf("0007") !== -1) {
      return "Location services are turned off. Search for a city or address instead.";
    }
    if (code === 1 || lower.indexOf("denied") !== -1 || lower.indexOf("restricted") !== -1 || lower.indexOf("0003") !== -1 || lower.indexOf("0008") !== -1) {
      return native
        ? "Location is blocked. Allow location for Where2P in Settings, or search for a city or address."
        : "Location is blocked or unavailable. Search for a city or address instead.";
    }
    if (code === 3 || lower.indexOf("timeout") !== -1 || lower.indexOf("0010") !== -1) {
      return "Couldn't get a location in time. Search for a city or address instead.";
    }
    return "Location is unavailable. Search for a city or address instead.";
  }

  function searchPlace(query) {
    var id = ++requestId;
    if (!isOnline()) {
      setStatus("You're offline. Reconnect, then try that search again.");
      return;
    }
    track("search", { method: "address" });
    setBusy(true, id);
    setStatus("Looking up " + query + "…");
    setOriginLegend("Searched spot");

    geocodeQuery(query, function () {
      if (id === requestId) {
        setStatus("Still looking up " + query + "…");
      }
    })
      .then(function (point) {
        if (id !== requestId) {
          setBusy(false, id);
          return null;
        }
        if (!point) {
          setBusy(false, id);
          setStatus("No place matched \"" + query + "\". Try a city or a street address.");
          return null;
        }
        try {
          sessionStorage.setItem(STORAGE_KEY, query);
        } catch (error) {
          // Ignore storage failures. Search still works.
        }
        writeGeocodeCache(query, point);
        return loadRestrooms(point.lat, point.lng, point.label || query, id);
      })
      .catch(function () {
        if (id !== requestId) {
          setBusy(false, id);
          return;
        }
        setBusy(false, id);
        setStatus(isOnline()
          ? "That search didn't go through. Check your connection and try again."
          : "You're offline. Reconnect, then try that search again.");
      });
  }

  function loadRestrooms(lat, lng, label, id) {
    var where = label === "you" ? "you" : label;
    originPoint = { lat: lat, lng: lng };
    setHoursNote("");
    setStatus("Finding restrooms near " + where + "…");
    setListMessage("Looking for restrooms…");
    showOrigin(lat, lng, label === "you" ? "You are here" : label);

    var url = REFUGE_ENDPOINT + "?lat=" + encodeURIComponent(lat) + "&lng=" + encodeURIComponent(lng) + "&per_page=20";
    return fetchJsonRetry(url, 20000).then(function (places) {
      if (id !== requestId) {
        setBusy(false, id);
        return;
      }
      if (!Array.isArray(places)) {
        throw new Error("directory");
      }

      var cleaned = places.filter(function (place) {
        return isFinite(place.latitude) && isFinite(place.longitude);
      }).map(function (place) {
        return Object.assign({}, place, {
          distanceMiles: milesBetween(lat, lng, Number(place.latitude), Number(place.longitude))
        });
      }).sort(function (a, b) {
        return a.distanceMiles - b.distanceMiles;
      });

      return Promise.all([
        fetchDriverPlaces(cleaned),
        fetchCommunityPlaces(lat, lng, cleaned)
      ]).then(function (extras) {
        if (id !== requestId) {
          setBusy(false, id);
          return;
        }
        var hoursApi = window.Where2PHours;
        var merged = hoursApi
          ? hoursApi.mergeExtraPlaces(dedupe(cleaned), (extras[0] || []).concat(extras[1] || []))
          : dedupe(cleaned).concat(extras[0] || [], extras[1] || []);
        currentPlaces = merged.map(function (place) {
          var copy = Object.assign({}, place);
          copy.distanceMiles = milesBetween(lat, lng, Number(place.latitude), Number(place.longitude));
          if (copy.source !== "osm") {
            delete copy.openingHours;
            copy.hoursMatchName = "";
            if (copy.hoursSource !== "google") {
              copy.hoursSource = "";
            }
          }
          var flags = window.Where2PHours && window.Where2PHours.amenityFlags(place);
          if (flags) {
            copy.accessible = flags.accessible;
            copy.unisex = flags.unisex;
            copy.changing_table = flags.changing_table;
          } else {
            copy.accessible = place.accessible === true;
            copy.unisex = place.unisex === true;
            copy.changing_table = place.changing_table === true;
          }
          return copy;
        }).sort(function (a, b) {
          return a.distanceMiles - b.distanceMiles;
        });
        currentLabel = label;
        renderRestrooms(placesForView(), label, true);
        setBusy(false, id);
        loadHours(currentPlaces, id);
        loadGoogleHours(placesForView(), id);
      });
    }).catch(function () {
      if (id !== requestId) {
        setBusy(false, id);
        return;
      }
      setBusy(false, id);
      showDirectoryError();
    });
  }

  function renderRestrooms(places, label, refit) {
    var list = document.getElementById("results-list");
    var count = document.getElementById("results-count");
    var where = label === "you" ? "you" : label;
    var hoursApi = window.Where2PHours;
    var shown = places.filter(function (place) {
      if (!hoursApi) {
        return true;
      }
      return hoursApi.matchesFilters(place, filters, new Date());
    });
    if (window.Where2PCommunity) {
      shown = window.Where2PCommunity.sortPlaces(shown);
    }
    list.replaceChildren();
    markerById = {};
    if (restroomLayer) {
      restroomLayer.clearLayers();
    }

    if (!places.length) {
      count.textContent = hoursApi ? hoursApi.countText(0, 0, where) : "0 restrooms near " + where;
      setListMessage(filters.saved && hoursApi
        ? hoursApi.emptyMessage(where, filters)
        : "No restrooms found near " + where + ".");
      if (refit === true) {
        fitMap();
      }
      setStatus("");
      return;
    }

    count.textContent = hoursApi
      ? hoursApi.countText(shown.length, places.length, where)
      : shown.length + " restrooms near " + where;

    if (!shown.length) {
      setListMessage(hoursApi
        ? hoursApi.emptyMessage(where, filters)
        : "No restrooms match these filters near " + where + ".");
      if (refit === true) {
        fitMap();
      }
      setStatus("");
      return;
    }

    shown.forEach(function (place) {
      var id = String(place.id);
      var name = place.name && String(place.name).trim() ? String(place.name).trim() : "Public restroom";
      var address = formatAddress(place);
      var distance = formatMiles(place.distanceMiles);
      var hours = hoursFor(place);
      var card = document.createElement("article");
      card.className = "restroom-card";
      card.setAttribute("data-id", id);
      card.setAttribute("data-name", name);

      var heading = document.createElement("div");
      heading.className = "card-heading";
      var title = document.createElement("button");
      title.type = "button";
      title.className = "card-title";
      title.textContent = name;
      heading.appendChild(title);
      heading.appendChild(heartButton(place));
      heading.appendChild(moreButton(name));
      card.appendChild(heading);

      if (address) {
        card.appendChild(paragraph("address", address));
      }
      if (distance) {
        card.appendChild(paragraph("distance", distance + " away"));
      }
      card.appendChild(paragraph("hours hours-" + hours.state, hours.summary));
      var source = hoursSourceLine(place, hours);
      if (source) {
        card.appendChild(source);
      }

      var badges = badgesFor(place);
      if (codeHasText[id] === true) {
        badges = badges || badgeRow();
        badges.appendChild(codeBadge());
      }
      if (badges) {
        card.appendChild(badges);
      }

      if (place.cleanLabel) {
        card.appendChild(paragraph("clean-summary", place.cleanLabel));
      }
      var note = noteFor(place);
      if (note) {
        card.appendChild(note);
      }

      card.appendChild(cardMenu(place));
      var actions = document.createElement("div");
      actions.className = "card-actions";
      actions.appendChild(cardToolbarButton("directions", "Directions", "Directions to " + name, true));
      actions.appendChild(cardToolbarButton("code", "Door code", "Door code for " + name, false));
      actions.appendChild(cardToolbarButton("reviews", reviewButtonLabel(id), "See reviews for " + name, false));
      actions.appendChild(cardToolbarButton("add", "Add review", "Add a review for " + name, false));
      card.appendChild(actions);
      list.appendChild(card);

      if (map && restroomLayer) {
        var marker = L.marker([Number(place.latitude), Number(place.longitude)], {
          icon: restroomIcon,
          title: name,
          keyboard: true
        });
        marker.bindPopup(popupHtml(id, name, address, distance, hours.summary));
        marker.on("click", function () {
          highlight(id);
        });
        marker.addTo(restroomLayer);
        markerById[id] = marker;
      }
    });

    if (refit === true) {
      fitMap();
      setStatus("");
    }
    refreshCodeBadges(shown);
    refreshReviewCounts(shown);
    if (refit !== "quiet") {
      refreshPlaceStats(shown);
    }
    syncChipRows();
  }

  function showOrigin(lat, lng, title) {
    if (!map) {
      return;
    }
    if (originMarker) {
      map.removeLayer(originMarker);
    }
    originMarker = L.marker([lat, lng], {
      icon: originIcon,
      title: title,
      zIndexOffset: 1000,
      keyboard: true
    }).addTo(map);
    originMarker.bindPopup(escapeHtml(title));
  }

  function fitMap() {
    if (!map) {
      return;
    }
    var bounds = L.latLngBounds([]);
    if (originMarker) {
      bounds.extend(originMarker.getLatLng());
    }
    Object.keys(markerById).forEach(function (id) {
      bounds.extend(markerById[id].getLatLng());
    });
    if (!bounds.isValid()) {
      return;
    }
    map.invalidateSize();
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 15 });
  }

  function focusPlace(id) {
    highlight(id);
    var marker = markerById[id];
    if (!map || !marker) {
      return;
    }
    var nextZoom = Math.max(map.getZoom(), 16);
    map.setView(marker.getLatLng(), nextZoom);
    marker.openPopup();
    if (window.matchMedia("(max-width: 959px)").matches) {
      document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function highlight(id) {
    document.querySelectorAll(".restroom-card").forEach(function (card) {
      card.classList.toggle("is-active", card.getAttribute("data-id") === String(id));
    });
    var active = document.querySelector(".restroom-card.is-active");
    if (active) {
      active.scrollIntoView({ block: "nearest" });
    }
  }

  function openReviews(id, name) {
    activeReview = { id: id, name: name };
    loadedReviews = { restroomId: "", entries: [], helpful: {} };
    document.getElementById("reviews-title").textContent = "Reviews for " + name;
    setReviewsStatus("");
    var list = document.getElementById("reviews-list");
    list.replaceChildren();
    list.appendChild(paragraph("empty", "Loading reviews…"));
    openModal("reviews-modal");
    trackScreen("reviews");

    if (!database) {
      list.replaceChildren();
      list.appendChild(paragraph("empty", isOnline()
        ? "Reviews are unavailable right now."
        : "You're offline, so reviews can't load."));
      return;
    }

    var reviewsRead = database.ref(reviewPath(id)).once("value");
    var helpfulRead = database.ref(helpfulPath(id)).once("value").then(function (snapshot) {
      return { ok: true, snapshot: snapshot };
    }, function () {
      return { ok: false, snapshot: null };
    });
    Promise.all([reviewsRead, helpfulRead]).then(function (results) {
      if (!activeReview || activeReview.id !== id) {
        return;
      }
      var snapshot = results[0];
      var entries = [];
      if (snapshot.exists()) {
        snapshot.forEach(function (child) {
          var data = child.val();
          if (!data || typeof data !== "object" || !child.key) {
            return;
          }
          entries.push({ id: child.key, data: data });
        });
      }
      var helpful = {};
      var helpfulResult = results[1];
      if (helpfulResult.ok && helpfulResult.snapshot && helpfulResult.snapshot.exists()) {
        helpfulResult.snapshot.forEach(function (child) {
          if (!child.key) {
            return;
          }
          var value = child.val();
          var count = value && typeof value === "object" ? Number(value.count) : NaN;
          helpful[child.key] = isFinite(count) && count > 0 ? count : 0;
        });
      }
      loadedReviews = { restroomId: id, entries: entries, helpful: helpful };
      reviewCounts[String(id)] = entries.length;
      paintReviewCount(id);
      renderLoadedReviews(false);
      if (!helpfulResult.ok && entries.length) {
        setReviewsStatus("Helpful counts couldn't load. You can still mark a review helpful.");
      }
    }).catch(function () {
      if (!activeReview || activeReview.id !== id) {
        return;
      }
      loadedReviews = { restroomId: "", entries: [], helpful: {} };
      list.replaceChildren();
      list.appendChild(paragraph("empty", isOnline()
        ? "Reviews are unavailable right now."
        : "You're offline, so reviews can't load."));
    });
  }

  function openAddReview(id, name) {
    activeReview = { id: id, name: name };
    document.getElementById("review-title").textContent = "Review " + name;
    document.getElementById("review-error").textContent = "";
    openModal("review-modal");
    trackScreen("add_review");
  }

  function submitReview(event) {
    event.preventDefault();
    var error = document.getElementById("review-error");
    var name = document.getElementById("user-name").value.trim();
    var rating = document.getElementById("user-rating").value;
    var review = document.getElementById("user-review").value.trim();

    if (!name || !review) {
      error.textContent = "Add your name and a short review.";
      return;
    }
    if (!isOnline()) {
      error.textContent = "You're offline. Reconnect, then try saving that review again.";
      return;
    }
    if (!activeReview || !database) {
      error.textContent = "Reviews can't be saved right now.";
      return;
    }

    var button = event.target.querySelector("button[type='submit']");
    button.disabled = true;
    var easyParking = document.getElementById("easy-parking") && document.getElementById("easy-parking").checked;
    var reviewedId = activeReview.id;
    database.ref(reviewPath(activeReview.id)).push({
      name: name.slice(0, 80),
      rating: rating,
      review: review.slice(0, 1000)
    }).then(function () {
      if (easyParking) {
        maybeAddEasyParking(reviewedId);
      }
      var placeName = activeReview.name;
      document.getElementById("review-form").reset();
      document.getElementById("user-rating").value = "5";
      closeModal("review-modal");
      setStatus("Review saved for " + placeName + ".");
      var savedId = String(activeReview.id);
      if (Object.prototype.hasOwnProperty.call(reviewCounts, savedId)) {
        reviewCounts[savedId] += 1;
      } else {
        reviewCounts[savedId] = 1;
      }
      paintReviewCount(savedId);
    }).catch(function () {
      error.textContent = "Couldn't save that review. Try again.";
    }).then(function () {
      button.disabled = false;
    });
  }

  function recordKey(id) {
    if (window.Where2PCommunity) {
      return window.Where2PCommunity.recordKey(id);
    }
    return "refuge-" + String(id).replace(/[.#$\[\]]/g, "_");
  }

  function reviewPath(id) {
    var key = recordKey(id);
    if (key.indexOf("user-") === 0) {
      return "userReviews/" + key;
    }
    return key;
  }

  function helpfulPath(id) {
    var key = recordKey(id);
    if (key.indexOf("user-") === 0) {
      return "userHelpful/" + key;
    }
    return "helpful/" + key;
  }

  function openModal(id) {
    var modal = document.getElementById(id);
    if (!modal.hidden) {
      return;
    }
    lastFocus = document.activeElement;
    modal.hidden = false;
    document.body.classList.add("modal-open");
    var focusTarget = modal.querySelector("input, textarea, select, button");
    if (focusTarget) {
      focusTarget.focus();
    }
  }

  function closeModal(id) {
    var modal = document.getElementById(id);
    if (!modal || modal.hidden) {
      return;
    }
    modal.hidden = true;
    if (document.querySelector(".modal:not([hidden])")) {
      updateScreen();
      return;
    }
    document.body.classList.remove("modal-open");
    if (lastFocus && typeof lastFocus.focus === "function") {
      lastFocus.focus();
    }
    updateScreen();
  }

  function showDirectoryError() {
    var message = isOnline()
      ? "The restroom directory didn't respond. Try again in a moment."
      : "You're offline. Reconnect, then try that search again.";
    setStatus(message);
    currentPlaces = [];
    setHoursNote("");
    document.getElementById("results-count").textContent = "";
    setListMessage(message);
  }

  function bindNetwork() {
    var native = window.Where2PNative;
    if (native && typeof native.isOnline === "boolean") {
      online = native.isOnline;
    }
    applyOnline();
    window.addEventListener("where2p-network", function (event) {
      online = !!(event.detail && event.detail.connected);
      applyOnline();
    });
  }

  function applyOnline() {
    var banner = document.getElementById("offline-banner");
    if (banner) {
      banner.hidden = online;
    }
  }

  function isOnline() {
    return online;
  }

  function setListMessage(message) {
    var list = document.getElementById("results-list");
    list.replaceChildren();
    list.appendChild(paragraph("empty", message));
  }

  function setStatus(message) {
    document.getElementById("status").textContent = message;
  }

  function setOriginLegend(label) {
    document.getElementById("origin-legend").textContent = label;
  }

  function setBusy(isBusy, id) {
    if (isBusy) {
      busyId = id;
    } else if (id !== busyId) {
      return;
    } else {
      busyId = 0;
    }
    var form = document.getElementById("search-form");
    if (form) {
      form.setAttribute("aria-busy", isBusy ? "true" : "false");
    }
    document.querySelectorAll("#search-form button, .chip").forEach(function (button) {
      button.disabled = isBusy;
    });
  }

  function fetchJsonRetry(url, timeoutMs, init) {
    return fetchJson(url, timeoutMs, init).catch(function () {
      return fetchJson(url, timeoutMs, init);
    });
  }

  function fetchJson(url, timeoutMs, init) {
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, timeoutMs || 12000);
    var options = Object.assign({}, init || {}, { signal: controller.signal });

    return fetch(url, options).then(function (response) {
      if (!response.ok) {
        throw new Error("Request failed");
      }
      return response.json();
    }).then(function (data) {
      clearTimeout(timer);
      return data;
    }, function (error) {
      clearTimeout(timer);
      throw error;
    });
  }

  function geocodeQuery(query, onFallback) {
    var cached = readGeocodeCache(query);
    if (cached) {
      return Promise.resolve(cached);
    }
    // A Nominatim answer with no match resolves to null and does not wait on
    // Photon. Photon runs only when Nominatim does not answer.
    return geocodeNominatim(query).then(function (point) {
      return point;
    }, function () {
      if (typeof onFallback === "function") {
        onFallback();
      }
      return geocodePhoton(query);
    });
  }

  function geocodeNominatim(query) {
    var wait = Math.max(0, nominatimNotBefore - Date.now());
    nominatimNotBefore = Date.now() + wait + NOMINATIM_GAP_MS;
    var url = NOMINATIM_ENDPOINT +
      "?format=jsonv2&limit=1&addressdetails=1&accept-language=en&q=" +
      encodeURIComponent(query);
    return pause(wait).then(function () {
      return fetchJson(url, NOMINATIM_TIMEOUT_MS, {
        referrerPolicy: "strict-origin-when-cross-origin"
      }).then(function (data) {
        if (!Array.isArray(data)) {
          throw new Error("nominatim");
        }
        return fromNominatim(data[0], query);
      });
    });
  }

  function geocodePhoton(query) {
    var url = PHOTON_ENDPOINT + "?q=" + encodeURIComponent(query) + "&limit=1&lang=en";
    return fetchJson(url, PHOTON_TIMEOUT_MS).then(function (data) {
      return fromPhoton(data, query);
    });
  }

  function fromNominatim(item, fallback) {
    if (!item) {
      return null;
    }
    var address = item.address || {};
    var locality = address.city || address.town || address.village || address.hamlet || address.municipality || "";
    var label = placeLabel({
      name: item.name || locality,
      city: locality,
      state: address.state || ""
    }, item.display_name || fallback);
    return pointFromLatLng(item.lat, item.lon, label, fallback);
  }

  function fromPhoton(data, fallback) {
    var feature = data && data.features && data.features[0];
    if (!feature || !feature.geometry) {
      return null;
    }
    var coordinates = feature.geometry.coordinates || [];
    return pointFromLatLng(
      coordinates[1],
      coordinates[0],
      placeLabel(feature.properties, fallback),
      fallback
    );
  }

  function pointFromLatLng(lat, lng, label, fallback) {
    lat = Number(lat);
    lng = Number(lng);
    if (!isFinite(lat) || !isFinite(lng)) {
      return null;
    }
    return {
      lat: lat,
      lng: lng,
      label: label || fallback
    };
  }

  function geocodeCacheKey(query) {
    return String(query || "").trim().toLowerCase();
  }

  function readGeocodeCache(query) {
    try {
      var all = JSON.parse(sessionStorage.getItem(GEOCODE_CACHE_KEY) || "{}");
      var hit = all[geocodeCacheKey(query)];
      if (!hit || !isFinite(Number(hit.lat)) || !isFinite(Number(hit.lng))) {
        return null;
      }
      return {
        lat: Number(hit.lat),
        lng: Number(hit.lng),
        label: hit.label || query
      };
    } catch (error) {
      return null;
    }
  }

  function writeGeocodeCache(query, point) {
    if (!point || !isFinite(point.lat) || !isFinite(point.lng)) {
      return;
    }
    try {
      var all = JSON.parse(sessionStorage.getItem(GEOCODE_CACHE_KEY) || "{}");
      var keys = Object.keys(all);
      if (keys.length > 24) {
        delete all[keys[0]];
      }
      all[geocodeCacheKey(query)] = {
        lat: point.lat,
        lng: point.lng,
        label: point.label
      };
      sessionStorage.setItem(GEOCODE_CACHE_KEY, JSON.stringify(all));
    } catch (error) {
      // Search still works without the cache.
    }
  }

  function pause(ms) {
    return new Promise(function (resolve) {
      if (!ms) {
        resolve();
        return;
      }
      setTimeout(resolve, ms);
    });
  }

  function placeLabel(properties, fallback) {
    properties = properties || {};
    var parts = [];
    if (properties.name) {
      parts.push(properties.name);
    }
    if (properties.city && properties.city !== properties.name) {
      parts.push(properties.city);
    }
    if (properties.state) {
      parts.push(properties.state);
    }
    return parts.join(", ") || fallback;
  }

  function formatAddress(place) {
    var street = clean(place.street);
    var city = clean(place.city);
    var state = clean(place.state);
    var cityLine = [city, state].filter(Boolean).join(", ");
    if (street && cityLine) {
      return street + ", " + cityLine;
    }
    return street || cityLine;
  }

  function formatMiles(miles) {
    if (!isFinite(miles)) {
      return "";
    }
    if (miles < 0.1) {
      return Math.max(1, Math.round(miles * 5280)) + " ft";
    }
    return (miles < 10 ? miles.toFixed(1) : Math.round(miles).toString()) + " mi";
  }

  function milesBetween(lat1, lng1, lat2, lng2) {
    var radius = 3958.8;
    var dLat = toRadians(lat2 - lat1);
    var dLng = toRadians(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function toRadians(degrees) {
    return degrees * Math.PI / 180;
  }

  function dedupe(places) {
    var seen = {};
    return places.filter(function (place) {
      var name = clean(place.name).toLowerCase();
      var key = name + "|" + Number(place.latitude).toFixed(3) + "|" + Number(place.longitude).toFixed(3);
      if (seen[key]) {
        return false;
      }
      seen[key] = true;
      return true;
    });
  }

  function amenityLabelsFor(place) {
    if (window.Where2PHours && window.Where2PHours.amenityLabels) {
      return window.Where2PHours.amenityLabels(place);
    }
    var labels = [];
    if (place && place.accessible === true) {
      labels.push("Accessible");
    }
    if (place && place.unisex === true) {
      labels.push("All-gender");
    }
    if (place && place.changing_table === true) {
      labels.push("Changing table");
    }
    return labels;
  }

  function badgesFor(place) {
    var labels = amenityLabelsFor(place);
    if (place && place.driver_friendly === true) {
      labels.push("Driver friendly");
    }
    if (place && place.easy_parking === true) {
      labels.push("Easy parking");
    }
    if (place && place.source === "community") {
      labels.push("Added by the community");
    }
    if (place && place.reportedClosed) {
      labels.push("Reported closed");
    }
    if (!labels.length) {
      return null;
    }
    var wrap = document.createElement("div");
    wrap.className = "badges";
    labels.forEach(function (label) {
      var badge = document.createElement("span");
      badge.className = "badge";
      if (label === "Reported closed") {
        badge.className += " badge-closed";
      }
      if (label === "Added by the community") {
        badge.className += " badge-community";
      }
      badge.textContent = label;
      wrap.appendChild(badge);
    });
    return wrap;
  }

  function noteFor(place) {
    var comment = clean(place.comment);
    var directions = clean(place.directions);
    if (!comment && !directions) {
      return null;
    }

    var note = document.createElement("p");
    note.className = "note";
    if (directions && /^https?:\/\//i.test(directions)) {
      if (comment) {
        note.appendChild(document.createTextNode(comment + " "));
      }
      var link = document.createElement("a");
      link.href = directions;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Directions";
      note.appendChild(link);
      return note;
    }

    note.textContent = [comment, directions].filter(Boolean).join(" ");
    return note;
  }

  function badgeRow() {
    var wrap = document.createElement("div");
    wrap.className = "badges";
    return wrap;
  }

  function codeBadge() {
    var badge = document.createElement("span");
    badge.className = "badge badge-code";
    badge.textContent = "Code";
    return badge;
  }

  function paintCodeBadge(id) {
    var cards = document.querySelectorAll(".restroom-card");
    var key = String(id);
    var card = null;
    for (var i = 0; i < cards.length; i += 1) {
      if (cards[i].getAttribute("data-id") === key) {
        card = cards[i];
        break;
      }
    }
    if (!card || card.querySelector(".badge-code")) {
      return;
    }
    var badges = card.querySelector(".badges");
    if (!badges) {
      badges = badgeRow();
      var actions = card.querySelector(".card-actions");
      card.insertBefore(badges, actions);
    }
    badges.appendChild(codeBadge());
  }

  function refreshCodeBadges(places) {
    (places || []).forEach(function (place) {
      var key = String(place.id);
      if (Object.prototype.hasOwnProperty.call(codeHasText, key)) {
        return;
      }
      var placeNotes = [place.comment, place.directions].filter(Boolean).join("\n");
      if (window.Where2PCodes && window.Where2PCodes.codesFromNotes(placeNotes).length) {
        codeHasText[key] = true;
        paintCodeBadge(key);
        return;
      }
      if (!database) {
        return;
      }
      codeHasText[key] = null;
      Promise.all([
        database.ref(codePath(key)).once("value").then(function (snapshot) {
          return snapshot;
        }, function () {
          return null;
        }),
        database.ref(codeHistoryPath(key)).once("value").then(function (snapshot) {
          return snapshot;
        }, function () {
          return null;
        })
      ]).then(function (results) {
        if (codeHasText[key] === true) {
          paintCodeBadge(key);
          return;
        }
        var legacy = results[0] && results[0].exists() ? results[0].val() : null;
        var history = false;
        if (results[1] && results[1].exists()) {
          results[1].forEach(function (child) {
            var data = child.val();
            if (data && data.text) {
              history = true;
            }
          });
        }
        codeHasText[key] = !!(legacy && legacy.text) || history;
        if (codeHasText[key]) {
          paintCodeBadge(key);
        }
      }).catch(function () {
        if (codeHasText[key] !== true) {
          delete codeHasText[key];
        }
      });
    });
  }

  function actionIcon(name) {
    var paths = {
      directions: "M12 2.5l6.5 18-6.5-3.8L5.5 20.5 12 2.5z",
      code: "M6 3h9a2 2 0 012 2v14H6V3zm6.2 8.2a1.3 1.3 0 110 2.6 1.3 1.3 0 010-2.6z",
      reviews: "M4 4h16v11H8.2L4 19.2V4z",
      add: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z"
    };
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "card-action-icon");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", paths[name] || paths.add);
    svg.appendChild(path);
    return svg;
  }

  function cardToolbarButton(action, label, accessibleName, primary) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = primary ? "card-action card-action-primary" : "card-action card-action-secondary";
    button.setAttribute("data-action", action);
    button.setAttribute("aria-label", accessibleName);
    button.appendChild(actionIcon(action));
    var text = document.createElement("span");
    text.className = "card-action-label";
    text.textContent = label;
    button.appendChild(text);
    return button;
  }

  function reviewButtonLabel(id) {
    if (!Object.prototype.hasOwnProperty.call(reviewCounts, id) || !(reviewCounts[id] > 0)) {
      return "Reviews";
    }
    return "Reviews " + reviewCounts[id];
  }

  function paintReviewCount(id) {
    var cards = document.querySelectorAll(".restroom-card");
    var key = String(id);
    var card = null;
    for (var i = 0; i < cards.length; i += 1) {
      if (cards[i].getAttribute("data-id") === key) {
        card = cards[i];
        break;
      }
    }
    if (!card) {
      return;
    }
    var label = card.querySelector("[data-action='reviews'] .card-action-label");
    var button = card.querySelector("[data-action='reviews']");
    if (!label || !button) {
      return;
    }
    label.textContent = reviewButtonLabel(key);
    var name = card.getAttribute("data-name") || "this restroom";
    button.setAttribute("aria-label", "See reviews for " + name + (Object.prototype.hasOwnProperty.call(reviewCounts, key) ? ", " + reviewCounts[key] + " reviews" : ""));
  }

  function refreshReviewCounts(places) {
    if (!database) {
      return;
    }
    (places || []).forEach(function (place) {
      var key = String(place.id);
      if (Object.prototype.hasOwnProperty.call(reviewCounts, key)) {
        paintReviewCount(key);
        return;
      }
      database.ref(reviewPath(key)).once("value").then(function (snapshot) {
        var count = 0;
        if (snapshot.exists()) {
          snapshot.forEach(function () {
            count += 1;
          });
        }
        reviewCounts[key] = count;
        paintReviewCount(key);
      }).catch(function () {
        delete reviewCounts[key];
      });
    });
  }

  function actionButton(action, label) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "text-button";
    button.setAttribute("data-action", action);
    button.textContent = label;
    return button;
  }

  function namedAction(action, label, accessibleName) {
    var button = actionButton(action, label);
    button.setAttribute("aria-label", accessibleName);
    return button;
  }

  function paragraph(className, text) {
    var node = document.createElement("p");
    node.className = className;
    node.textContent = text;
    return node;
  }

  function onReviewClick(event) {
    var button = event.target.closest("[data-action]");
    if (!button) {
      return;
    }
    var item = button.closest(".review-item");
    if (!item) {
      return;
    }
    var action = button.getAttribute("data-action");
    if (action === "helpful") {
      upvoteReview(item);
    } else if (action === "report") {
      showReportConfirm(item);
    } else if (action === "block") {
      showBlockConfirm(item);
    } else if (action === "cancel-report" || action === "cancel-block") {
      restoreReviewItem(item);
    } else if (action === "confirm-block") {
      blockReviewer(item.getAttribute("data-reviewer"));
    }
  }

  function onReportSubmit(event) {
    var form = event.target;
    if (!form || form.getAttribute("data-action") !== "confirm-report") {
      return;
    }
    event.preventDefault();
    var item = form.closest(".review-item");
    if (!item || !loadedReviews.restroomId) {
      return;
    }
    var reviewId = item.getAttribute("data-review-id");
    var input = form.querySelector("input[name='reason']");
    var reason = input ? input.value.trim().slice(0, 200) : "";
    var submitButton = form.querySelector("button[type='submit']");
    if (submitButton) {
      submitButton.disabled = true;
    }
    rememberHidden(loadedReviews.restroomId, reviewId);
    renderLoadedReviews(true);
    setReviewsStatus("Review hidden on this device.");
    writeReport(loadedReviews.restroomId, reviewId, reason);
  }

  function showReportConfirm(item) {
    var actions = item.querySelector(".review-actions");
    actions.replaceChildren();
    var form = document.createElement("form");
    form.className = "report-confirm";
    form.setAttribute("data-action", "confirm-report");
    var lead = document.createElement("p");
    lead.textContent = "Report this review? It will be hidden on this device.";
    var label = document.createElement("label");
    label.textContent = "Reason (optional)";
    var input = document.createElement("input");
    input.type = "text";
    input.name = "reason";
    input.maxLength = 200;
    input.autocomplete = "off";
    label.appendChild(input);
    var row = document.createElement("div");
    row.className = "review-actions";
    var submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "text-button";
    submit.textContent = "Report";
    row.appendChild(submit);
    row.appendChild(actionButton("cancel-report", "Cancel"));
    form.appendChild(lead);
    form.appendChild(label);
    form.appendChild(row);
    actions.appendChild(form);
    input.focus();
  }

  function showBlockConfirm(item) {
    var actions = item.querySelector(".review-actions");
    var name = item.getAttribute("data-reviewer") || "this reviewer";
    actions.replaceChildren();
    var box = document.createElement("div");
    box.className = "report-confirm";
    var lead = document.createElement("p");
    lead.textContent = "Block " + name + "? Reviews with that name will be hidden on this device.";
    var row = document.createElement("div");
    row.className = "review-actions";
    row.appendChild(actionButton("confirm-block", "Block reviewer"));
    row.appendChild(actionButton("cancel-block", "Cancel"));
    box.appendChild(lead);
    box.appendChild(row);
    actions.appendChild(box);
    row.querySelector("button").focus();
  }

  function restoreReviewItem(item) {
    var entry = findLoadedReview(item.getAttribute("data-review-id"));
    if (!entry) {
      return;
    }
    item.replaceWith(reviewItem(entry.id, entry.data));
  }

  function blockReviewer(name) {
    if (!loadedReviews.restroomId) {
      return;
    }
    rememberBlocked(name);
    renderLoadedReviews(true);
    var message = "Reviews and door codes from " + (clean(name) || "that person") + " are hidden on this device.";
    renderDoorCode();
    setReviewsStatus(message);
    setStatus(message);
  }

  function renderLoadedReviews(moveFocus) {
    var list = document.getElementById("reviews-list");
    list.replaceChildren();
    var shown = 0;
    loadedReviews.entries.forEach(function (entry) {
      var data = entry.data || {};
      if (isHiddenReview(loadedReviews.restroomId, entry.id, data.name)) {
        return;
      }
      list.appendChild(reviewItem(entry.id, data));
      shown += 1;
    });
    if (!shown) {
      list.appendChild(paragraph("empty", loadedReviews.entries.length
        ? "No reviews to show. Reset hidden reviews and codes in the footer to see them again."
        : "No reviews yet. Be the first to add one."));
    }
    if (moveFocus) {
      var title = document.getElementById("reviews-title");
      title.setAttribute("tabindex", "-1");
      title.focus();
    }
  }

  function findLoadedReview(id) {
    for (var i = 0; i < loadedReviews.entries.length; i += 1) {
      if (loadedReviews.entries[i].id === id) {
        return loadedReviews.entries[i];
      }
    }
    return null;
  }

  function writeReport(restroomId, reviewId, reason, notices) {
    var key = recordKey(restroomId);
    var record = {
      restroomId: key,
      reviewId: String(reviewId),
      createdAt: Date.now()
    };
    if (reason) {
      record.reason = reason;
    }
    var hidden = notices && notices.hidden
      ? notices.hidden
      : "Review hidden on this device. The report could not be sent.";
    var sent = notices && notices.sent
      ? notices.sent
      : "Review reported and hidden on this device.";
    function show(message) {
      if (notices && notices.show) {
        notices.show(message);
        return;
      }
      setReviewsStatus(message);
      setStatus(message);
    }
    if (!database || !isOnline()) {
      show(hidden);
      return;
    }
    var reportRoot = key.indexOf("user-") === 0 ? "userReports" : "reports";
    database.ref(reportRoot).push(record).then(function () {
      show(sent);
    }).catch(function () {
      show(hidden);
    });
  }

  function rememberHidden(restroomId, reviewId) {
    var key = hiddenReviewKey(restroomId, reviewId);
    if (hiddenReviewIds.indexOf(key) !== -1) {
      return;
    }
    hiddenReviewIds.push(key);
    writeJsonList(HIDDEN_REVIEWS_KEY, hiddenReviewIds);
  }

  function rememberBlocked(name) {
    var normalized = normalizeName(name);
    if (!normalized || blockedNames.indexOf(normalized) !== -1) {
      return;
    }
    blockedNames.push(normalized);
    writeJsonList(BLOCKED_NAMES_KEY, blockedNames);
  }

  function hiddenReviewKey(restroomId, reviewId) {
    return reviewPath(restroomId) + "/" + String(reviewId);
  }

  function isHiddenReview(restroomId, reviewId, name) {
    if (hiddenReviewIds.indexOf(hiddenReviewKey(restroomId, reviewId)) !== -1) {
      return true;
    }
    var normalized = normalizeName(name);
    return !!normalized && blockedNames.indexOf(normalized) !== -1;
  }

  function normalizeName(name) {
    return clean(name).toLowerCase();
  }

  function resetHiddenReviews() {
    hiddenReviewIds = [];
    blockedNames = [];
    hiddenCodeKeys = [];
    try {
      localStorage.removeItem(HIDDEN_REVIEWS_KEY);
      localStorage.removeItem(BLOCKED_NAMES_KEY);
      localStorage.removeItem(HIDDEN_CODES_KEY);
    } catch (error) {
      // The in-memory lists are already clear for this page view.
    }
    setStatus("Hidden reviews and door codes are visible again.");
    setReviewsStatus("");
    var modal = document.getElementById("reviews-modal");
    if (modal && !modal.hidden && loadedReviews.restroomId) {
      renderLoadedReviews(false);
    }
    renderDoorCode();
  }

  function readJsonList(key) {
    try {
      var parsed = JSON.parse(localStorage.getItem(key) || "[]");
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter(function (value) {
        return typeof value === "string";
      });
    } catch (error) {
      return [];
    }
  }

  function writeJsonList(key, values) {
    try {
      localStorage.setItem(key, JSON.stringify(values));
    } catch (error) {
      // The in-memory list still hides reviews for this page view.
    }
  }

  function setReviewsStatus(message) {
    var node = document.getElementById("reviews-status");
    if (node) {
      node.textContent = message;
    }
  }

  function reviewItem(reviewId, data) {
    var item = document.createElement("article");
    item.className = "review-item";
    item.setAttribute("data-review-id", reviewId);
    var name = clean(data.name);
    item.setAttribute("data-reviewer", name);
    var heading = document.createElement("h3");
    heading.textContent = name || "Anonymous";
    var rating = document.createElement("p");
    rating.textContent = "Rating: " + (clean(data.rating) || "—");
    var body = document.createElement("p");
    body.textContent = clean(data.review);
    var actions = document.createElement("div");
    actions.className = "review-actions";
    var votesApi = window.Where2PVotes;
    var count = votesApi ? votesApi.countOf(loadedReviews.helpful && loadedReviews.helpful[reviewId]) : 0;
    var voted = !!(votesApi && loadedReviews.restroomId &&
      readJsonObject(REVIEW_VOTES_KEY)[votesApi.key(reviewPath(loadedReviews.restroomId), reviewId)]);
    var helpfulLabel = "Helpful (" + (count > 0 ? String(count) : "0") + ")";
    var helpful = actionButton("helpful", helpfulLabel);
    helpful.setAttribute("aria-pressed", voted ? "true" : "false");
    helpful.setAttribute("aria-label", (voted ? "You marked this review helpful. " : "Mark this review helpful. ") + helpfulLabel);
    if (voted) {
      helpful.disabled = true;
    }
    actions.appendChild(helpful);
    var report = actionButton("report", "Report");
    report.setAttribute("aria-label", "Report review by " + (name || "Anonymous"));
    actions.appendChild(report);
    if (name) {
      var block = actionButton("block", "Block reviewer");
      block.setAttribute("aria-label", "Block reviewer " + name);
      actions.appendChild(block);
    }
    item.appendChild(heading);
    item.appendChild(rating);
    item.appendChild(body);
    item.appendChild(actions);
    return item;
  }

  function helpfulVoteAt() {
    if (lastHelpfulVoteAt) {
      return lastHelpfulVoteAt;
    }
    try {
      lastHelpfulVoteAt = Number(localStorage.getItem(REVIEW_VOTE_AT_KEY)) || 0;
    } catch (error) {
      lastHelpfulVoteAt = 0;
    }
    return lastHelpfulVoteAt;
  }

  function markHelpfulVoteAt(now) {
    lastHelpfulVoteAt = now;
    try {
      localStorage.setItem(REVIEW_VOTE_AT_KEY, String(now));
    } catch (error) {
      // The in-memory time still throttles this page view.
    }
  }

  function upvoteReview(item) {
    var votesApi = window.Where2PVotes;
    if (!item || !votesApi || !loadedReviews.restroomId) {
      return;
    }
    var reviewId = item.getAttribute("data-review-id");
    var restroomId = loadedReviews.restroomId;
    var problem = votesApi.voteError(
      readJsonObject(REVIEW_VOTES_KEY),
      reviewPath(restroomId),
      reviewId,
      Date.now(),
      helpfulVoteAt()
    );
    if (problem) {
      setReviewsStatus(problem);
      return;
    }
    if (!isOnline()) {
      setReviewsStatus("You're offline. Reconnect, then try that vote again.");
      return;
    }
    if (!database) {
      setReviewsStatus("Helpful votes can't be saved right now.");
      return;
    }
    var button = item.querySelector("[data-action='helpful']");
    if (button) {
      button.disabled = true;
    }
    markHelpfulVoteAt(Date.now());
    var path = helpfulPath(restroomId) + "/" + reviewId;
    database.ref(path).transaction(function (current) {
      var next = votesApi.nextRecord(current);
      // null would delete the node. undefined aborts the transaction instead.
      return next == null ? undefined : next;
    }).then(function (result) {
      if (!activeReview || String(activeReview.id) !== String(restroomId)) {
        return;
      }
      if (!result || !result.committed) {
        if (button) {
          button.disabled = false;
        }
        setReviewsStatus("Couldn't save that vote. Try again.");
        return;
      }
      var saved = result.snapshot ? result.snapshot.val() : null;
      var count = votesApi.countOf(saved);
      var all = readJsonObject(REVIEW_VOTES_KEY);
      all[votesApi.key(reviewPath(restroomId), reviewId)] = Date.now();
      writeJsonObject(REVIEW_VOTES_KEY, all);
      if (!loadedReviews.helpful) {
        loadedReviews.helpful = {};
      }
      loadedReviews.helpful[reviewId] = count;
      if (button) {
        var label = "Helpful (" + (count > 0 ? String(count) : "0") + ")";
        button.textContent = label;
        button.setAttribute("aria-pressed", "true");
        button.setAttribute("aria-label", "You marked this review helpful. " + label);
        button.disabled = true;
      }
      setReviewsStatus("Marked as helpful.");
      track("review_upvote", { restroom_id: String(restroomId) });
    }).catch(function () {
      if (button) {
        button.disabled = false;
      }
      setReviewsStatus(isOnline()
        ? "Couldn't save that vote. Try again."
        : "You're offline. Reconnect, then try that vote again.");
    });
  }

  function popupHtml(id, name, address, distance, hoursSummary) {
    var html = "<strong>" + escapeHtml(name) + "</strong>";
    if (address) {
      html += "<br>" + escapeHtml(address);
    }
    if (distance) {
      html += "<br>" + escapeHtml(distance + " away");
    }
    if (hoursSummary) {
      html += "<br>" + escapeHtml(hoursSummary);
    }
    html += '<br><button type="button" class="text-button popup-details" data-popup-details="' +
      escapeHtml(id) + '">Details</button>';
    return html;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function clean(value) {
    return value == null ? "" : String(value).trim();
  }

  function track(name, params) {
    var native = window.Where2PNative;
    if (!native || typeof native.logEvent !== "function") {
      return;
    }
    native.logEvent(name, params || {});
  }

  function trackScreen(name) {
    var native = window.Where2PNative;
    if (!native || typeof native.setScreen !== "function") {
      return;
    }
    native.setScreen(name);
  }

  function updateScreen() {
    var review = document.getElementById("review-modal");
    var reviews = document.getElementById("reviews-modal");
    var details = document.getElementById("details-modal");
    var add = document.getElementById("add-modal");
    if (add && !add.hidden) {
      trackScreen("add_restroom");
      return;
    }
    if (review && !review.hidden) {
      trackScreen("add_review");
      return;
    }
    if (reviews && !reviews.hidden) {
      trackScreen("reviews");
      return;
    }
    if (details && !details.hidden) {
      trackScreen("restroom_details");
      return;
    }
    trackScreen("home");
  }

  function loadFilters() {
    try {
      var saved = JSON.parse(sessionStorage.getItem("where2p:filters") || "{}");
      Object.keys(filters).forEach(function (key) {
        filters[key] = !!saved[key];
      });
    } catch (error) {
      // Defaults stay off when storage is blocked.
    }
    document.querySelectorAll("[data-filter]").forEach(function (button) {
      var key = button.getAttribute("data-filter");
      var on = !!filters[key];
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
    syncOpenNowNote();
  }

  function syncOpenNowNote() {
    var hide = document.querySelector("[data-filter='hide_unknown']");
    if (hide) {
      hide.hidden = !filters.open_now;
    }
    var note = document.getElementById("open-now-note");
    if (!note) {
      return;
    }
    note.hidden = !filters.open_now;
    var placesKey = window.Where2PHours && window.Where2PHours.placesApiKey();
    note.textContent = filters.hide_unknown
      ? "Only places confirmed open are shown."
      : (placesKey
        ? "Unknown hours stay visible. Hours come from Google when a place matches, and from OpenStreetMap otherwise."
        : "Unknown hours stay visible. Many listings have no hours in OpenStreetMap.");
  }

  function onFilterClick(event) {
    var button = event.target.closest("[data-filter]");
    if (!button || button.disabled) {
      return;
    }
    var key = button.getAttribute("data-filter");
    if (!Object.prototype.hasOwnProperty.call(filters, key)) {
      return;
    }
    filters[key] = !filters[key];
    button.setAttribute("aria-pressed", filters[key] ? "true" : "false");
    if (key === "open_now" || key === "hide_unknown") {
      syncOpenNowNote();
      window.requestAnimationFrame(syncChipRows);
    }
    try {
      sessionStorage.setItem("where2p:filters", JSON.stringify(filters));
    } catch (error) {
      // The toggle still applies for this page view.
    }
    track("filter_toggle", {
      filter_name: key,
      enabled: filters[key] ? "true" : "false"
    });
    if (currentPlaces.length || filters.saved) {
      renderRestrooms(placesForView(), currentLabel, true);
      refreshOpenDetails();
      loadGoogleHours(placesForView(), requestId);
    }
  }

  function hoursFor(place) {
    if (!window.Where2PHours) {
      return { state: "unknown", summary: "Hours unknown", detail: "Hours unknown.", source: "" };
    }
    if (place && place.hoursSource === "google" && !place.openingHours && typeof place.googleOpenNow === "boolean") {
      var openNow = place.googleOpenNow;
      return {
        state: openNow ? "open" : "closed",
        summary: openNow ? "Open now" : "Closed",
        detail: place.hoursDetail || (openNow ? "Open now." : "Closed."),
        open: openNow,
        source: "google"
      };
    }
    var info = window.Where2PHours.describe(
      place.openingHours,
      new Date(),
      place.latitude,
      place.longitude
    );
    if (place && place.hoursSource === "google" && place.hoursDetail) {
      info.detail = place.hoursDetail;
    }
    info.source = place && place.hoursSource ? place.hoursSource : (place && place.openingHours ? "osm" : "");
    return info;
  }

  function findPlace(id) {
    var key = String(id);
    for (var i = 0; i < currentPlaces.length; i += 1) {
      if (String(currentPlaces[i].id) === key) {
        return currentPlaces[i];
      }
    }
    return null;
  }

  function openDetails(id, scrollToCode) {
    var place = findPlace(id);
    if (!place) {
      return;
    }
    var modal = document.getElementById("details-modal");
    var already = detailsId === String(place.id) && modal && !modal.hidden;
    detailsId = String(place.id);
    renderDetails(place);
    if (already) {
      if (scrollToCode) {
        scrollDetailsToCode();
      }
      return;
    }
    loadDoorCode(detailsId);
    highlight(detailsId);
    openModal("details-modal");
    if (scrollToCode) {
      scrollDetailsToCode();
    }
    track("restroom_view", { restroom_id: detailsId });
    trackScreen("restroom_details");
  }

  function scrollDetailsToCode() {
    var modal = document.getElementById("details-modal");
    var section = document.getElementById("details-code");
    if (!modal || !section) {
      return;
    }
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        if (modal.hidden) {
          return;
        }
        var modalTop = modal.getBoundingClientRect().top;
        var sectionTop = section.getBoundingClientRect().top;
        modal.scrollTop += sectionTop - modalTop - 12;
        try {
          section.focus({ preventScroll: true });
        } catch (error) {
          section.focus();
        }
      });
    });
  }

  function refreshOpenDetails() {
    var modal = document.getElementById("details-modal");
    if (!detailsId || !modal || modal.hidden) {
      return;
    }
    var place = findPlace(detailsId);
    if (place) {
      renderDetails(place);
    }
  }

  function renderDetails(place) {
    var name = place.name && String(place.name).trim() ? String(place.name).trim() : "Public restroom";
    document.getElementById("details-title").textContent = name;
    var body = document.getElementById("details-body");
    var hours = hoursFor(place);
    body.replaceChildren();
    var address = formatAddress(place);
    var distance = formatMiles(place.distanceMiles);
    if (address) {
      body.appendChild(paragraph("address", address));
    }
    if (distance) {
      body.appendChild(paragraph("distance", distance + " away"));
    }
    body.appendChild(paragraph("hours hours-" + hours.state, hours.summary));
    if (hours.detail && hours.detail !== hours.summary) {
      body.appendChild(paragraph("hours-detail", hours.detail));
    }
    var source = hoursSourceLine(place, hours);
    if (source) {
      body.appendChild(source);
    }
    var badges = badgesFor(place);
    if (badges) {
      body.appendChild(badges);
    }
    var note = noteFor(place);
    if (note) {
      body.appendChild(note);
    }
    var primary = document.createElement("div");
    primary.className = "details-actions";
    primary.appendChild(namedAction("directions", "Get directions", "Get directions to " + name));
    primary.appendChild(actionButton("map", "Show on map"));
    primary.querySelector("[data-action='directions']").className = "button";
    primary.querySelector("[data-action='map']").className = "button button-secondary";
    body.appendChild(primary);
    var actions = document.createElement("div");
    actions.className = "card-actions";
    actions.appendChild(namedAction("reviews", "See reviews", "See reviews for " + name));
    actions.appendChild(namedAction("add", "Add review", "Add a review for " + name));
    body.appendChild(actions);
  }

  function onDetailsClick(event) {
    var button = event.target.closest("[data-action]");
    if (!button || !detailsId) {
      return;
    }
    var place = findPlace(detailsId);
    if (!place) {
      return;
    }
    var action = button.getAttribute("data-action");
    if (action === "directions") {
      openDirections(detailsId);
    } else if (action === "map") {
      closeModal("details-modal");
      focusPlace(detailsId);
    } else if (action === "reviews") {
      openReviews(detailsId, place.name || "Public restroom");
    } else if (action === "add") {
      openAddReview(detailsId, place.name || "Public restroom");
    }
  }

  function openDirections(id) {
    var place = findPlace(id);
    if (!place || !isFinite(Number(place.latitude)) || !isFinite(Number(place.longitude))) {
      return;
    }
    track("get_directions", { restroom_id: String(place.id) });
    var url = directionsUrl(Number(place.latitude), Number(place.longitude));
    var native = window.Where2PNative;
    if (native && typeof native.openUrl === "function") {
      native.openUrl(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function directionsUrl(lat, lng) {
    var dest = lat.toFixed(6) + "," + lng.toFixed(6);
    if (window.Where2PNative && window.Where2PNative.isNative) {
      return "https://maps.apple.com/?daddr=" + encodeURIComponent(dest) + "&dirflg=w";
    }
    var route = ";" + dest;
    if (originPoint && isFinite(originPoint.lat) && isFinite(originPoint.lng)) {
      route = originPoint.lat.toFixed(6) + "," + originPoint.lng.toFixed(6) + ";" + dest;
    }
    return "https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=" + encodeURIComponent(route);
  }

  function loadHours(places, id) {
    var api = window.Where2PHours;
    if (hoursAbort) {
      hoursAbort.abort();
    }
    if (hoursWatchdog) {
      clearTimeout(hoursWatchdog);
      hoursWatchdog = null;
    }
    if (!places.length) {
      return;
    }
    if (!api) {
      finishHours(places, [], id, true);
      return;
    }
    var controller = new AbortController();
    hoursAbort = controller;
    var query = "";
    try {
      query = api.buildOverpassQuery(places);
    } catch (error) {
      finishHours(places, [], id, true);
      return;
    }
    if (!query) {
      finishHours(places, [], id, false);
      return;
    }
    var cached = readHoursCache(query);
    if (cached) {
      finishHours(places, cached, id, false);
      return;
    }
    setHoursNote("Checking hours on OpenStreetMap…");
    var settled = false;
    function settle(elements, failed) {
      if (settled || id !== requestId) {
        return;
      }
      settled = true;
      if (hoursWatchdog) {
        clearTimeout(hoursWatchdog);
        hoursWatchdog = null;
      }
      finishHours(places, elements, id, failed);
    }
    var anchor = places[0] || {};
    var endpoints = api.endpointsFor(anchor.latitude, anchor.longitude);
    var budget = (api.CLIENT_TIMEOUT_MS || 32000) * Math.max(1, endpoints.length) + 5000;
    hoursWatchdog = setTimeout(function () {
      controller.abort();
      settle([], true);
    }, budget);
    fetchOverpass(endpoints, query, controller.signal).then(function (data) {
      var elements = api.osmElementsFromOverpass(data);
      if (api.hoursCacheable(elements)) {
        writeHoursCache(query, elements);
      }
      settle(elements, false);
    }).catch(function (error) {
      if (error && error.name === "AbortError" && id !== requestId) {
        return;
      }
      settle([], true);
    });
  }

  function finishHours(places, elements, id, failed) {
    if (id !== requestId) {
      return;
    }
    setHoursNote(failed ? "Hours could not be loaded. These listings say Hours unknown." : "");
    if (window.Where2PHours) {
      currentPlaces = window.Where2PHours.attachHours(places, elements);
    } else {
      currentPlaces = places.map(function (place) {
        return Object.assign({}, place, { openingHours: "", hoursMatchName: "" });
      });
    }
    renderRestrooms(placesForView(), currentLabel, filters.open_now === true);
    refreshOpenDetails();
    loadGoogleHours(placesForView(), id);
  }

  function fetchOverpass(endpoints, query, signal) {
    function attempt(index) {
      if (signal && signal.aborted) {
        return Promise.reject(abortError());
      }
      if (index >= endpoints.length) {
        return Promise.reject(new Error("overpass"));
      }
      var controller = new AbortController();
      var timeoutMs = (window.Where2PHours && window.Where2PHours.CLIENT_TIMEOUT_MS) || 32000;
      var timer = setTimeout(function () {
        controller.abort();
      }, timeoutMs);
      function onAbort() {
        controller.abort();
      }
      if (signal) {
        signal.addEventListener("abort", onAbort);
      }
      return fetch(endpoints[index], {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: "data=" + encodeURIComponent(query),
        signal: controller.signal
      }).then(function (response) {
        if (!response.ok) {
          throw new Error("status");
        }
        return response.json();
      }).then(function (data) {
        clearTimeout(timer);
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
        var hoursApi = window.Where2PHours;
        if (!hoursApi || !hoursApi.overpassOk(data)) {
          throw new Error("shape");
        }
        return data;
      }).catch(function (error) {
        clearTimeout(timer);
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
        if (signal && signal.aborted) {
          return Promise.reject(abortError());
        }
        return attempt(index + 1);
      });
    }
    return attempt(0);
  }

  function abortError() {
    var error = new Error("aborted");
    error.name = "AbortError";
    return error;
  }

  function hoursCacheKey(query) {
    var hash = 5381;
    for (var i = 0; i < query.length; i += 1) {
      hash = ((hash << 5) + hash) ^ query.charCodeAt(i);
    }
    return (hash >>> 0).toString(36);
  }

  function readHoursCache(query) {
    try {
      var all = JSON.parse(sessionStorage.getItem("where2p:hours-cache") || "{}");
      var hit = all[hoursCacheKey(query)];
      if (!hit || !window.Where2PHours || !window.Where2PHours.hoursCacheable(hit.elements)) {
        return null;
      }
      if (Date.now() - Number(hit.savedAt) > 30 * 60 * 1000) {
        return null;
      }
      return hit.elements;
    } catch (error) {
      return null;
    }
  }

  function writeHoursCache(query, elements) {
    if (!window.Where2PHours || !window.Where2PHours.hoursCacheable(elements)) {
      return;
    }
    try {
      var all = JSON.parse(sessionStorage.getItem("where2p:hours-cache") || "{}");
      var keys = Object.keys(all);
      if (keys.length > 5) {
        delete all[keys[0]];
      }
      all[hoursCacheKey(query)] = {
        savedAt: Date.now(),
        elements: elements
      };
      var json = JSON.stringify(all);
      if (json.length > 120000) {
        return;
      }
      sessionStorage.setItem("where2p:hours-cache", json);
    } catch (error) {
      // A missed cache only means the next search asks Overpass again.
    }
  }

  function setHoursNote(message) {
    var node = document.getElementById("hours-note");
    if (node) {
      node.textContent = message || "";
    }
  }

  function bindDoorCode() {
    var form = document.getElementById("code-form");
    var nameInput = document.getElementById("code-name");
    if (nameInput && !nameInput.value) {
      nameInput.value = rememberedAuthor();
    }
    if (form) {
      form.addEventListener("submit", submitDoorCode);
      form.addEventListener("click", function (event) {
        var preset = event.target.closest("[data-code-preset]");
        if (!preset) {
          return;
        }
        var input = document.getElementById("code-text");
        input.value = preset.getAttribute("data-code-preset");
        input.focus();
      });
    }
    var current = document.getElementById("code-current");
    if (current) {
      current.addEventListener("click", onCodeClick);
      current.addEventListener("submit", onCodeReportSubmit);
    }
  }

  function rememberedAuthor() {
    try {
      return localStorage.getItem(AUTHOR_NAME_KEY) || "";
    } catch (error) {
      return "";
    }
  }

  function codePath(id) {
    return "codes/" + recordKey(id);
  }

  function codeHistoryPath(id) {
    return "codeHistory/" + recordKey(id);
  }

  function loadDoorCode(id) {
    var notes = noteCodeEntries(id);
    currentCode = { restroomId: String(id), entries: notes, status: database ? "loading" : (notes.length ? "ready" : "unavailable") };
    codeViewedKey = "";
    setCodeError("");
    renderDoorCode();
    if (!database) {
      return;
    }
    var requested = String(id);
    Promise.all([
      database.ref(codePath(id)).once("value").then(function (snapshot) {
        return snapshot;
      }, function () {
        return null;
      }),
      database.ref(codeHistoryPath(id)).once("value").then(function (snapshot) {
        return snapshot;
      }, function () {
        return null;
      })
    ]).then(function (results) {
      if (!currentCode || currentCode.restroomId !== requested) {
        return;
      }
      currentCode.entries = combineCodeEntries(requested, results[0], results[1]);
      currentCode.status = "ready";
      if (currentCode.entries.length) {
        codeHasText[requested] = true;
        paintCodeBadge(requested);
      }
      renderDoorCode();
    }).catch(function () {
      if (!currentCode || currentCode.restroomId !== requested) {
        return;
      }
      currentCode.entries = noteCodeEntries(requested);
      currentCode.status = currentCode.entries.length ? "ready" : "unavailable";
      renderDoorCode();
    });
  }

  function renderDoorCode() {
    var box = document.getElementById("code-current");
    if (!box) {
      return;
    }
    box.replaceChildren();
    if (!currentCode) {
      return;
    }
    var codes = window.Where2PCodes;
    if (currentCode.status === "loading" && !(currentCode.entries && currentCode.entries.length)) {
      box.appendChild(paragraph("code-meta", "Loading code…"));
      return;
    }
    if (currentCode.status === "unavailable") {
      box.appendChild(paragraph("code-meta", isOnline()
        ? "Codes are unavailable right now."
        : "You're offline, so the door code can't load."));
      return;
    }
    var entries = currentCode.entries || [];
    if (!entries.length) {
      box.appendChild(paragraph("code-meta", "No code yet."));
      return;
    }
    var visible = entries.filter(function (entry) {
      return !doorCodeHidden(currentCode.restroomId, entry);
    });
    if (!visible.length) {
      box.appendChild(paragraph("code-hidden", "This code is hidden on this device."));
      return;
    }
    if (codeViewedKey !== currentCode.restroomId) {
      codeViewedKey = currentCode.restroomId;
      track("code_view", { restroom_id: currentCode.restroomId });
    }
    visible.forEach(function (entry) {
      box.appendChild(codeCard(entry));
    });
  }

  function codeCard(entry) {
    var codes = window.Where2PCodes;
    var card = document.createElement("div");
    card.className = "code-card";
    card.setAttribute("data-code-id", String(entry.id));
    if (codes.isStale(entry, Date.now())) {
      card.classList.add("is-stale");
    }
    var value = document.createElement("p");
    value.className = "code-value";
    value.textContent = entry.text;
    card.appendChild(value);
    var when = entry.createdAt ? codes.relativeTime(entry.createdAt, Date.now()) : "";
    var meta = document.createElement("p");
    meta.className = "code-meta";
    var bits = [entry.label || codes.codeLabel(entry)];
    if (when) {
      bits.push("Updated " + when);
    }
    if (entry.name && !entry.fromNotes) {
      bits.push("by " + entry.name);
    }
    meta.textContent = bits.filter(Boolean).join(" · ") + ".";
    card.appendChild(meta);
    if (card.classList.contains("is-stale")) {
      card.appendChild(paragraph("code-stale", "People say this didn't work recently."));
    }
    var votes = document.createElement("div");
    votes.className = "code-votes";
    var works = actionButton("code-works", "Still works (" + countLabel(entry.works) + ")");
    var fails = actionButton("code-fails", "Didn't work (" + countLabel(entry.fails) + ")");
    works.className = "button";
    fails.className = "button button-secondary";
    var prior = localCodeVote(currentCode.restroomId, entry);
    if (prior) {
      works.disabled = true;
      fails.disabled = true;
    }
    votes.appendChild(works);
    votes.appendChild(fails);
    card.appendChild(votes);
    if (prior) {
      card.appendChild(paragraph("code-meta", prior === "works"
        ? "You said this still works."
        : "You said this didn't work."));
    }
    var actions = document.createElement("div");
    actions.className = "card-actions code-actions";
    var report = actionButton("code-report", "Report");
    report.setAttribute("aria-label", "Report this door code");
    actions.appendChild(report);
    if (entry.name && !entry.fromNotes) {
      var block = actionButton("code-block", "Block name");
      block.setAttribute("aria-label", "Block " + entry.name);
      actions.appendChild(block);
    }
    card.appendChild(actions);
    return card;
  }

  function countLabel(value) {
    var count = Number(value);
    return isFinite(count) && count > 0 ? String(count) : "0";
  }

  function codeHideId(entry) {
    if (!entry) {
      return "";
    }
    if (entry.legacy) {
      return String(entry.updatedAt);
    }
    return String(entry.id);
  }

  function doorCodeHidden(restroomId, entry) {
    if (!entry) {
      return false;
    }
    var key = window.Where2PCodes.hiddenKey(recordKey(restroomId), codeHideId(entry));
    if (hiddenCodeKeys.indexOf(key) !== -1) {
      return true;
    }
    var normalized = normalizeName(entry.name);
    return !!normalized && blockedNames.indexOf(normalized) !== -1;
  }

  function noteCodeEntries(id) {
    var place = findPlace(id);
    var codes = window.Where2PCodes;
    if (!place || !codes) {
      return [];
    }
    var text = [place.comment, place.directions].filter(Boolean).join("\n");
    return codes.codesFromNotes(text).map(function (value) {
      return {
        id: "note-" + codes.normalizeCodeText(value),
        text: value,
        name: "",
        createdAt: 0,
        works: 0,
        fails: 0,
        lastWorkAt: 0,
        lastFailAt: 0,
        fromNotes: true,
        stored: false
      };
    });
  }

  function combineCodeEntries(id, legacySnap, historySnap) {
    var codes = window.Where2PCodes;
    var list = [];
    var seen = {};
    if (historySnap && historySnap.exists()) {
      historySnap.forEach(function (child) {
        var data = child.val();
        if (!data || !data.text || !child.key) {
          return;
        }
        seen[codes.normalizeCodeText(data.text)] = true;
        list.push({
          id: child.key,
          text: data.text,
          name: data.name || "",
          createdAt: Number(data.createdAt) || 0,
          works: Number(data.works) || 0,
          fails: Number(data.fails) || 0,
          lastWorkAt: Number(data.lastWorkAt) || 0,
          lastFailAt: Number(data.lastFailAt) || 0,
          stored: true
        });
      });
    }
    if (legacySnap && legacySnap.exists()) {
      var legacy = legacySnap.val();
      if (legacy && legacy.text && !seen[codes.normalizeCodeText(legacy.text)]) {
        seen[codes.normalizeCodeText(legacy.text)] = true;
        list.push({
          id: "legacy-" + legacy.updatedAt,
          text: legacy.text,
          name: legacy.name || "",
          createdAt: Number(legacy.updatedAt) || 0,
          updatedAt: Number(legacy.updatedAt) || 0,
          works: Number(legacy.works) || 0,
          fails: Number(legacy.fails) || 0,
          lastWorkAt: Number(legacy.lastWorkAt) || 0,
          lastFailAt: Number(legacy.lastFailAt) || 0,
          legacy: true,
          stored: true
        });
      }
    }
    noteCodeEntries(id).forEach(function (entry) {
      if (!seen[codes.normalizeCodeText(entry.text)]) {
        list.push(entry);
      }
    });
    return codes.orderCodes(list);
  }

  function findCodeEntry(codeId) {
    var entries = currentCode && currentCode.entries || [];
    for (var i = 0; i < entries.length; i += 1) {
      if (String(entries[i].id) === String(codeId)) {
        return entries[i];
      }
    }
    return null;
  }

  function submitDoorCode(event) {
    event.preventDefault();
    var codes = window.Where2PCodes;
    var error = document.getElementById("code-error");
    var textProblem = codes.textError(document.getElementById("code-text").value);
    var nameProblem = codes.nameError(document.getElementById("code-name").value);
    if (textProblem || nameProblem) {
      error.textContent = textProblem || nameProblem;
      return;
    }
    if (!detailsId) {
      return;
    }
    if (!isOnline()) {
      error.textContent = "You're offline. Reconnect, then try saving that code again.";
      return;
    }
    if (!database) {
      error.textContent = "Codes can't be saved right now.";
      return;
    }
    var submits = readJsonObject(CODE_SUBMITS_KEY);
    var pathKey = recordKey(detailsId);
    if (Date.now() - (Number(submits[pathKey]) || 0) < codes.SUBMIT_WAIT_MS) {
      error.textContent = "Wait a moment before saving another code here.";
      return;
    }
    var record = codes.newHistory(
      document.getElementById("code-text").value,
      document.getElementById("code-name").value,
      Date.now()
    );
    var duplicate = (currentCode && currentCode.entries || []).some(function (entry) {
      return codes.normalizeCodeText(entry.text) === codes.normalizeCodeText(record.text);
    });
    if (duplicate) {
      error.textContent = "That code is already listed. You can vote on it.";
      return;
    }
    var button = event.target.querySelector("button[type='submit']");
    button.disabled = true;
    var requested = detailsId;
    database.ref(codeHistoryPath(requested)).push().set(record).then(function () {
      submits[pathKey] = Date.now();
      writeJsonObject(CODE_SUBMITS_KEY, submits);
      try {
        localStorage.setItem(AUTHOR_NAME_KEY, record.name);
      } catch (storageError) {
        // The name still went out with this code.
      }
      document.getElementById("code-text").value = "";
      error.textContent = "";
      codeHasText[String(requested)] = true;
      paintCodeBadge(requested);
      track("code_submit", { restroom_id: requested });
      setStatus("Door code saved.");
      loadDoorCode(requested);
    }).catch(function () {
      error.textContent = "Couldn't save that code. Try again.";
    }).then(function () {
      button.disabled = false;
    });
  }

  function onCodeClick(event) {
    var button = event.target.closest("[data-action]");
    if (!button || !currentCode) {
      return;
    }
    var card = button.closest(".code-card");
    var entry = card ? findCodeEntry(card.getAttribute("data-code-id")) : null;
    var action = button.getAttribute("data-action");
    if (action === "code-works" && entry) {
      voteDoorCode(entry, "works");
    } else if (action === "code-fails" && entry) {
      voteDoorCode(entry, "didnt_work");
    } else if (action === "code-report" && card) {
      showCodeReport(card);
    } else if (action === "code-block" && card && entry) {
      showCodeBlock(card, entry);
    } else if (action === "code-cancel") {
      renderDoorCode();
    } else if (action === "code-confirm-block" && entry) {
      blockCodeAuthor(entry.name);
    }
  }

  function onCodeReportSubmit(event) {
    var form = event.target;
    if (!form || form.getAttribute("data-action") !== "code-confirm-report") {
      return;
    }
    event.preventDefault();
    var card = form.closest(".code-card");
    if (!card || !currentCode) {
      return;
    }
    var entry = findCodeEntry(card.getAttribute("data-code-id"));
    if (!entry) {
      return;
    }
    var input = form.querySelector("input[name='reason']");
    var reason = input ? input.value.trim().slice(0, 200) : "";
    var key = window.Where2PCodes.hiddenKey(recordKey(currentCode.restroomId), codeHideId(entry));
    if (hiddenCodeKeys.indexOf(key) === -1) {
      hiddenCodeKeys.push(key);
      writeJsonList(HIDDEN_CODES_KEY, hiddenCodeKeys);
    }
    renderDoorCode();
    setCodeError("");
    writeReport(currentCode.restroomId, window.Where2PCodes.REPORT_ID, reason, {
      hidden: "Code hidden on this device. The report could not be sent.",
      sent: "Code reported and hidden on this device.",
      show: function (message) {
        setCodeError("");
        setStatus(message);
      }
    });
  }

  function showCodeReport(card) {
    var actions = card.querySelector(".code-actions");
    if (!actions) {
      return;
    }
    actions.replaceChildren();
    var form = document.createElement("form");
    form.className = "report-confirm";
    form.setAttribute("data-action", "code-confirm-report");
    var lead = document.createElement("p");
    lead.textContent = "Report this code? It will be hidden on this device.";
    var label = document.createElement("label");
    label.textContent = "Reason (optional)";
    var input = document.createElement("input");
    input.type = "text";
    input.name = "reason";
    input.maxLength = 200;
    input.autocomplete = "off";
    label.appendChild(input);
    var row = document.createElement("div");
    row.className = "review-actions";
    var submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "text-button";
    submit.textContent = "Report";
    row.appendChild(submit);
    row.appendChild(actionButton("code-cancel", "Cancel"));
    form.appendChild(lead);
    form.appendChild(label);
    form.appendChild(row);
    actions.appendChild(form);
    input.focus();
  }

  function showCodeBlock(card, entry) {
    var actions = card.querySelector(".code-actions");
    if (!actions || !entry) {
      return;
    }
    var name = entry.name || "this person";
    actions.replaceChildren();
    var box = document.createElement("div");
    box.className = "report-confirm";
    var lead = document.createElement("p");
    lead.textContent = "Block " + name + "? Their reviews and door codes will be hidden on this device.";
    var row = document.createElement("div");
    row.className = "review-actions";
    row.appendChild(actionButton("code-confirm-block", "Block name"));
    row.appendChild(actionButton("code-cancel", "Cancel"));
    box.appendChild(lead);
    box.appendChild(row);
    actions.appendChild(box);
    row.querySelector("button").focus();
  }

  function blockCodeAuthor(name) {
    rememberBlocked(name);
    renderDoorCode();
    var message = "Reviews and door codes from " + (clean(name) || "that person") + " are hidden on this device.";
    setStatus(message);
  }

  function voteDoorCode(entry, vote) {
    var codes = window.Where2PCodes;
    if (!database || !entry || !detailsId) {
      return;
    }
    if (localCodeVote(detailsId, entry)) {
      setCodeError("You already voted on this code from this device.");
      return;
    }
    if (!isOnline()) {
      setCodeError("You're offline. Reconnect, then try that vote again.");
      return;
    }
    var currentBox = document.getElementById("code-current");
    if (currentBox) {
      currentBox.querySelectorAll("button").forEach(function (button) {
        button.disabled = true;
      });
    }
    var requested = detailsId;
    function saved(hideId) {
      if (!currentCode || currentCode.restroomId !== String(requested)) {
        return;
      }
      rememberCodeVote(requested, hideId, vote);
      setCodeError("");
      track("code_vote", { restroom_id: requested, vote: vote });
      loadDoorCode(requested);
    }
    if (!entry.stored) {
      var created = codes.newHistory(entry.text, "Listing notes", Date.now());
      var ref = database.ref(codeHistoryPath(requested)).push();
      ref.set(created).then(function () {
        return ref.set(codes.votedHistory(created, vote, Date.now()));
      }).then(function () {
        saved(ref.key);
      }).catch(function () {
        setCodeError("Couldn't save that vote. Try again.");
        loadDoorCode(requested);
      });
      return;
    }
    if (entry.legacy) {
      var legacyNext = codes.votedCode({
        text: entry.text,
        name: entry.name,
        updatedAt: entry.updatedAt,
        works: entry.works,
        fails: entry.fails,
        lastWorkAt: entry.lastWorkAt,
        lastFailAt: entry.lastFailAt
      }, vote, Date.now());
      database.ref(codePath(requested)).set(legacyNext).then(function () {
        saved(codeHideId(entry));
      }).catch(function () {
        setCodeError("Couldn't save that vote. The code may have changed.");
        loadDoorCode(requested);
      });
      return;
    }
    var next = codes.votedHistory(entry, vote, Date.now());
    database.ref(codeHistoryPath(requested) + "/" + entry.id).set(next).then(function () {
      saved(entry.id);
    }).catch(function () {
      setCodeError("Couldn't save that vote. The code may have changed.");
      loadDoorCode(requested);
    });
  }

  function localCodeVote(restroomId, entry) {
    var all = readJsonObject(CODE_VOTES_KEY);
    var specific = all[recordKey(restroomId) + "/" + codeHideId(entry)];
    if (specific && (specific.vote === "works" || specific.vote === "didnt_work")) {
      return specific.vote;
    }
    if (entry && entry.legacy) {
      var old = all[recordKey(restroomId)];
      if (old && Number(old.updatedAt) === Number(entry.updatedAt) && (old.vote === "works" || old.vote === "didnt_work")) {
        return old.vote;
      }
    }
    return "";
  }

  function rememberCodeVote(restroomId, hideId, vote) {
    var all = readJsonObject(CODE_VOTES_KEY);
    all[recordKey(restroomId) + "/" + hideId] = { vote: vote };
    writeJsonObject(CODE_VOTES_KEY, all);
  }

  function placesForView() {
    var base;
    if (filters.saved) {
      var byId = {};
      currentPlaces.forEach(function (place) {
        byId[String(place.id)] = place;
      });
      base = readSavedList().map(function (snap) {
        var live = byId[String(snap.id)] || {};
        var place = Object.assign({}, snap, live);
        place.saved = true;
        place.source = live.source || snap.source || "";
        if (originPoint && isFinite(Number(place.latitude)) && isFinite(Number(place.longitude))) {
          place.distanceMiles = milesBetween(originPoint.lat, originPoint.lng, Number(place.latitude), Number(place.longitude));
        }
        return place;
      });
    } else {
      base = currentPlaces.map(function (place) {
        return Object.assign({}, place);
      });
    }
    return base.map(decoratePlace);
  }

  function decoratePlace(place) {
    var copy = Object.assign({}, place);
    var key = recordKey(place.id);
    var community = window.Where2PCommunity;
    copy.saved = !!savedIds[String(place.id)];
    copy.reportedClosed = community ? community.isReportedClosed(closureById[key]) : false;
    copy.cleanLabel = community ? community.cleanlinessLabel(cleanlinessById[key]) : "";
    var parking = parkingById[key];
    if (parking && Number(parking.count) > 0) {
      copy.easy_parking = true;
    }
    return copy;
  }

  function readSavedList() {
    try {
      var parsed = JSON.parse(localStorage.getItem(SAVED_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function writeSavedList(list) {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(list));
    } catch (error) {
      // The in-memory list still applies for this page view.
    }
    rebuildSavedIds(list);
  }

  function rebuildSavedIds(list) {
    savedIds = {};
    (list || readSavedList()).forEach(function (item) {
      if (item && item.id != null) {
        savedIds[String(item.id)] = true;
      }
    });
  }

  function toggleSavedPlace(id) {
    var community = window.Where2PCommunity;
    var place = findPlace(id);
    if (!place || !community) {
      var saved = readSavedList();
      place = null;
      saved.forEach(function (item) {
        if (String(item.id) === String(id)) {
          place = item;
        }
      });
    }
    if (!place || !community) {
      return;
    }
    var next = community.toggleSaved(readSavedList(), place);
    writeSavedList(next.list);
    track("save_spot", { restroom_id: String(id), saved: next.saved ? "true" : "false" });
    renderRestrooms(placesForView(), currentLabel, false);
    setStatus(next.saved ? "Saved on this device." : "Removed from saved spots.");
  }

  function heartButton(place) {
    var on = !!(place && (place.saved || savedIds[String(place.id)]));
    var name = place && place.name ? place.name : "this restroom";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button";
    button.setAttribute("data-action", "save");
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.setAttribute("aria-label", (on ? "Remove saved " : "Save ") + name);
    button.appendChild(heartIcon());
    return button;
  }

  function heartIcon() {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", "M12 21s-6.7-4.4-9.2-8.2C1 10.2 1.4 6.6 4.3 5.2 6.4 4.2 8.5 4.8 12 8c3.5-3.2 5.6-3.8 7.7-2.8 2.9 1.4 3.3 5 1.5 7.6C18.7 16.6 12 21 12 21z");
    svg.appendChild(path);
    return svg;
  }

  function moreButton(name) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button";
    button.setAttribute("data-action", "more");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-label", "More actions for " + name);
    button.textContent = "···";
    return button;
  }

  function cardMenu(place) {
    var menu = document.createElement("div");
    menu.className = "card-menu";
    menu.hidden = true;
    var key = recordKey(place.id);
    var closedVote = readJsonObject(CLOSURE_VOTES_KEY)[key + "/closed"];
    var hereVote = readJsonObject(CLOSURE_VOTES_KEY)[key + "/here"];
    var cleanVote = readJsonObject(CLEAN_RATINGS_KEY)[key];
    var closed = actionButton("closed", "Closed or gone?");
    if (closedVote) {
      closed.disabled = true;
    }
    var here = actionButton("here", "Still here");
    if (hereVote) {
      here.disabled = true;
    }
    menu.appendChild(closed);
    menu.appendChild(here);
    var pips = document.createElement("div");
    pips.className = "clean-pips";
    pips.setAttribute("role", "group");
    pips.setAttribute("aria-label", "Cleanliness");
    var label = document.createElement("span");
    label.textContent = cleanVote ? "You rated this " + cleanVote : "Clean";
    pips.appendChild(label);
    for (var rating = 1; rating <= 5; rating += 1) {
      var pip = document.createElement("button");
      pip.type = "button";
      pip.setAttribute("data-action", "clean");
      pip.setAttribute("data-rating", String(rating));
      pip.textContent = String(rating);
      pip.setAttribute("aria-label", "Rate cleanliness " + rating + " out of 5");
      if (cleanVote) {
        pip.disabled = true;
        if (Number(cleanVote) === rating) {
          pip.setAttribute("aria-pressed", "true");
        }
      }
      pips.appendChild(pip);
    }
    menu.appendChild(pips);
    return menu;
  }

  function closeCardMenus() {
    document.querySelectorAll(".card-menu").forEach(function (menu) {
      menu.hidden = true;
    });
    document.querySelectorAll("[data-action='more']").forEach(function (button) {
      button.setAttribute("aria-expanded", "false");
    });
  }

  function toggleCardMenu(card) {
    var menu = card.querySelector(".card-menu");
    var button = card.querySelector("[data-action='more']");
    if (!menu || !button) {
      return;
    }
    var open = menu.hidden;
    closeCardMenus();
    if (open) {
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
    }
  }

  function onCardMenu(event, id, card) {
    var button = event.target.closest("[data-action]");
    if (!button) {
      return;
    }
    var action = button.getAttribute("data-action");
    if (action === "closed") {
      voteClosure(id, "closed");
    } else if (action === "here") {
      voteClosure(id, "here");
    } else if (action === "clean") {
      rateCleanliness(id, button.getAttribute("data-rating"));
    }
    if (card) {
      var menu = card.querySelector(".card-menu");
      if (menu) {
        menu.hidden = true;
      }
    }
  }

  function voteClosure(id, vote) {
    var community = window.Where2PCommunity;
    if (!community || !database || !id) {
      return;
    }
    var key = recordKey(id);
    var local = readJsonObject(CLOSURE_VOTES_KEY);
    if (local[key + "/" + vote]) {
      setStatus(vote === "closed"
        ? "You already reported this restroom from this device."
        : "You already confirmed this restroom is still here.");
      return;
    }
    if (!isOnline()) {
      setStatus("You're offline. Reconnect, then try that again.");
      return;
    }
    database.ref("closures/" + key).transaction(function (current) {
      var next = community.nextClosure(current, vote, Date.now());
      return next == null ? undefined : next;
    }).then(function (result) {
      if (!result || !result.committed) {
        setStatus("Couldn't save that. Try again.");
        return;
      }
      local[key + "/" + vote] = Date.now();
      writeJsonObject(CLOSURE_VOTES_KEY, local);
      closureById[key] = result.snapshot ? result.snapshot.val() : null;
      renderRestrooms(placesForView(), currentLabel, "quiet");
      track(vote === "closed" ? "report_closed" : "still_here", { restroom_id: String(id) });
      setStatus(vote === "closed" ? "Reported closed." : "Marked as still here.");
    }).catch(function () {
      setStatus("Couldn't save that. Try again.");
    });
  }

  function rateCleanliness(id, rating) {
    var community = window.Where2PCommunity;
    var score = Number(rating);
    if (!community || !database || !id || !(score >= 1 && score <= 5)) {
      return;
    }
    var key = recordKey(id);
    var local = readJsonObject(CLEAN_RATINGS_KEY);
    if (local[key]) {
      setStatus("You already rated cleanliness for this restroom on this device.");
      return;
    }
    if (!isOnline()) {
      setStatus("You're offline. Reconnect, then try that rating again.");
      return;
    }
    database.ref("cleanliness/" + key).transaction(function (current) {
      var next = community.nextCleanliness(current, score);
      return next == null ? undefined : next;
    }).then(function (result) {
      if (!result || !result.committed) {
        setStatus("Couldn't save that rating. Try again.");
        return;
      }
      local[key] = score;
      writeJsonObject(CLEAN_RATINGS_KEY, local);
      cleanlinessById[key] = result.snapshot ? result.snapshot.val() : null;
      renderRestrooms(placesForView(), currentLabel, "quiet");
      track("clean_rating", { restroom_id: String(id), rating: String(score) });
      setStatus("Cleanliness saved.");
    }).catch(function () {
      setStatus("Couldn't save that rating. Try again.");
    });
  }

  function maybeAddEasyParking(id) {
    if (!database || !id) {
      return;
    }
    var key = recordKey(id);
    var all = readJsonObject(EASY_PARKING_KEY);
    if (all[key]) {
      return;
    }
    database.ref("easyParking/" + key).transaction(function (current) {
      if (current == null) {
        return { count: 1 };
      }
      var count = Number(current.count);
      if (!isFinite(count) || count < 1 || count >= 1000000) {
        return undefined;
      }
      return { count: count + 1 };
    }).then(function (result) {
      if (!result || !result.committed) {
        return;
      }
      all[key] = Date.now();
      writeJsonObject(EASY_PARKING_KEY, all);
      parkingById[key] = result.snapshot ? result.snapshot.val() : { count: 1 };
      renderRestrooms(placesForView(), currentLabel, "quiet");
    }).catch(function () {
      // The review is already saved. The parking tag can be tried again.
    });
  }

  function refreshPlaceStats(places) {
    if (!database) {
      return;
    }
    var token = ++statsToken;
    var ids = [];
    var seen = {};
    (places || []).forEach(function (place) {
      var key = recordKey(place.id);
      if (!seen[key]) {
        seen[key] = true;
        ids.push(key);
      }
    });
    Promise.all(ids.map(function (key) {
      return Promise.all([
        database.ref("closures/" + key).once("value").then(function (snapshot) {
          return snapshot.exists() ? snapshot.val() : null;
        }, function () {
          return null;
        }),
        database.ref("cleanliness/" + key).once("value").then(function (snapshot) {
          return snapshot.exists() ? snapshot.val() : null;
        }, function () {
          return null;
        }),
        database.ref("easyParking/" + key).once("value").then(function (snapshot) {
          return snapshot.exists() ? snapshot.val() : null;
        }, function () {
          return null;
        })
      ]).then(function (parts) {
        return { key: key, closure: parts[0], clean: parts[1], parking: parts[2] };
      });
    })).then(function (rows) {
      if (token !== statsToken) {
        return;
      }
      rows.forEach(function (row) {
        if (row.closure) {
          closureById[row.key] = row.closure;
        }
        if (row.clean) {
          cleanlinessById[row.key] = row.clean;
        }
        if (row.parking) {
          parkingById[row.key] = row.parking;
        }
      });
      renderRestrooms(placesForView(), currentLabel, "quiet");
    }).catch(function () {
      // The list stays up without the extra counts.
    });
  }

  function fetchDriverPlaces(places) {
    var api = window.Where2PHours;
    if (!api || !places || !places.length) {
      return Promise.resolve([]);
    }
    var query = "";
    try {
      query = api.buildDriverQuery(places);
    } catch (error) {
      return Promise.resolve([]);
    }
    if (!query) {
      return Promise.resolve([]);
    }
    var anchor = places[0] || {};
    return fetchOverpass(api.endpointsFor(anchor.latitude, anchor.longitude), query, null).then(function (data) {
      return api.driverPlacesFromOverpass(data);
    }).catch(function () {
      return [];
    });
  }

  function fetchCommunityPlaces(lat, lng, places) {
    var community = window.Where2PCommunity;
    if (!database || !community) {
      return Promise.resolve([]);
    }
    var cells = {};
    community.geohashCellsAround(lat, lng, 5).forEach(function (cell) {
      cells[cell] = true;
    });
    (places || []).forEach(function (place) {
      var cell = community.encodeGeohash(place.latitude, place.longitude, 5);
      if (cell) {
        cells[cell] = true;
      }
    });
    var keys = Object.keys(cells).slice(0, 24);
    return Promise.all(keys.map(function (cell) {
      return database.ref("userRestrooms/" + cell).once("value").then(function (snapshot) {
        var found = [];
        if (!snapshot.exists()) {
          return found;
        }
        snapshot.forEach(function (child) {
          var data = child.val();
          if (!data || !child.key) {
            return;
          }
          found.push({
            id: child.key,
            name: data.name,
            street: data.address || "",
            city: "",
            state: "",
            latitude: Number(data.latitude),
            longitude: Number(data.longitude),
            accessible: data.accessible === true,
            unisex: data.unisex === true,
            changing_table: data.changing_table === true,
            driver_friendly: data.driver_friendly === true,
            comment: data.notes || "",
            directions: "",
            source: "community"
          });
        });
        return found;
      }, function () {
        return [];
      });
    })).then(function (groups) {
      var flat = [];
      var seen = {};
      groups.forEach(function (group) {
        group.forEach(function (place) {
          if (seen[place.id]) {
            return;
          }
          seen[place.id] = true;
          flat.push(place);
        });
      });
      return flat;
    });
  }

  function hoursSourceLine(place, hours) {
    var source = hours && hours.source ? hours.source : (place && place.hoursSource ? place.hoursSource : "");
    if (source !== "google" && source !== "osm") {
      return null;
    }
    var node = document.createElement("p");
    node.className = "hours-source";
    if (source === "google") {
      node.appendChild(document.createTextNode("Hours from Google. "));
      var google = document.createElement("a");
      google.href = "https://www.google.com/maps";
      google.target = "_blank";
      google.rel = "noopener noreferrer";
      google.textContent = "Powered by Google";
      node.appendChild(google);
      return node;
    }
    var link = document.createElement("a");
    link.href = "https://www.openstreetmap.org/copyright";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    var text = "Hours from OpenStreetMap";
    if (place && place.hoursMatchName) {
      text += ", matched to " + place.hoursMatchName;
    }
    link.textContent = text;
    node.appendChild(link);
    return node;
  }

  function loadGoogleHours(places, id) {
    var api = window.Where2PHours;
    var key = api && api.placesApiKey();
    if (!api || !key) {
      return;
    }
    var generation = ++placesQueue;
    var visible = (places || []).filter(function (place) {
      return api.shouldQueryPlaces(place) && api.matchesFilters(place, filters, new Date());
    });
    var index = 0;
    function next() {
      if (generation !== placesQueue || id !== requestId) {
        return;
      }
      if (index >= visible.length) {
        return;
      }
      var place = visible[index];
      index += 1;
      var cacheKey = api.placesCacheKey(place);
      var cached = readPlacesCache(cacheKey);
      if (cached) {
        if (!cached.miss) {
          applyGoogleHours(place.id, cached);
        }
        next();
        return;
      }
      fetch(api.PLACES_URL, {
        method: "POST",
        headers: placesHeaders(key),
        body: JSON.stringify(api.placesSearchBody(place))
      }).then(function (response) {
        if (!response.ok) {
          throw new Error("places");
        }
        return response.json();
      }).then(function (payload) {
        var match = api.matchGooglePlace(place, payload);
        if (match && (match.openingHours || match.hoursDetail || match.googleOpenNow != null)) {
          writePlacesCache(cacheKey, match);
          applyGoogleHours(place.id, match);
        } else {
          writePlacesCache(cacheKey, { miss: true });
        }
        next();
      }).catch(function () {
        next();
      });
    }
    next();
  }

  function placesHeaders(key) {
    var headers = {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": window.Where2PHours.PLACES_FIELD_MASK
    };
    if (window.Where2PNative && window.Where2PNative.isNative) {
      headers["X-Ios-Bundle-Identifier"] = "com.where2p.where2p";
    }
    return headers;
  }

  function applyGoogleHours(id, match) {
    var changed = false;
    currentPlaces = currentPlaces.map(function (place) {
      if (String(place.id) !== String(id)) {
        return place;
      }
      changed = true;
      var next = Object.assign({}, place, {
        hoursDetail: match.hoursDetail || "",
        hoursMatchName: match.hoursMatchName || place.hoursMatchName || "",
        googleOpenNow: match.googleOpenNow
      });
      if (match.openingHours) {
        next.openingHours = match.openingHours;
        next.hoursSource = "google";
      } else if (match.googleOpenNow != null) {
        next.hoursSource = place.openingHours ? (place.hoursSource || "osm") : "google";
      }
      return next;
    });
    if (!changed) {
      return;
    }
    renderRestrooms(placesForView(), currentLabel, "quiet");
    refreshOpenDetails();
  }

  function readPlacesCache(key) {
    var api = window.Where2PHours;
    try {
      var all = JSON.parse(localStorage.getItem(PLACES_CACHE_KEY) || "{}");
      var hit = all[key];
      if (!hit || !api || !api.placesCacheFresh(hit.savedAt, Date.now())) {
        return null;
      }
      return hit;
    } catch (error) {
      return null;
    }
  }

  function writePlacesCache(key, value) {
    try {
      var all = JSON.parse(localStorage.getItem(PLACES_CACHE_KEY) || "{}");
      var keys = Object.keys(all);
      if (keys.length > 40) {
        delete all[keys[0]];
      }
      all[key] = {
        savedAt: Date.now(),
        miss: !!value.miss,
        openingHours: value.openingHours || "",
        hoursDetail: value.hoursDetail || "",
        hoursMatchName: value.hoursMatchName || "",
        hoursSource: value.miss ? "" : "google",
        googleOpenNow: value.googleOpenNow
      };
      localStorage.setItem(PLACES_CACHE_KEY, JSON.stringify(all));
    } catch (error) {
      // A missed cache only means the next visit asks Places again.
    }
  }

  function openAddRestroom() {
    var error = document.getElementById("add-error");
    if (error) {
      error.textContent = "";
    }
    openModal("add-modal");
    trackScreen("add_restroom");
  }

  function beginPin() {
    pinning = true;
    closeModal("add-modal");
    var banner = document.getElementById("pin-banner");
    if (banner) {
      banner.hidden = false;
    }
    var mapEl = document.getElementById("map");
    if (mapEl && mapEl.scrollIntoView) {
      mapEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function cancelPin() {
    pinning = false;
    var banner = document.getElementById("pin-banner");
    if (banner) {
      banner.hidden = true;
    }
    openModal("add-modal");
  }

  function setPin(lat, lng) {
    pinPoint = { lat: Number(lat), lng: Number(lng) };
    pinning = false;
    var banner = document.getElementById("pin-banner");
    if (banner) {
      banner.hidden = true;
    }
    if (map && window.L && restroomIcon) {
      if (pinMarker) {
        map.removeLayer(pinMarker);
      }
      pinMarker = window.L.marker([pinPoint.lat, pinPoint.lng], {
        icon: restroomIcon,
        title: "New restroom"
      }).addTo(map);
    }
    var label = document.getElementById("add-pin-label");
    if (label) {
      label.textContent = "Pinned at " + pinPoint.lat.toFixed(5) + ", " + pinPoint.lng.toFixed(5) + ".";
    }
    openModal("add-modal");
  }

  function submitAddRestroom(event) {
    event.preventDefault();
    var community = window.Where2PCommunity;
    var error = document.getElementById("add-error");
    var input = {
      name: document.getElementById("add-name").value,
      address: document.getElementById("add-address").value,
      notes: document.getElementById("add-notes").value,
      latitude: pinPoint && pinPoint.lat,
      longitude: pinPoint && pinPoint.lng,
      accessible: document.getElementById("add-accessible").checked,
      unisex: document.getElementById("add-unisex").checked,
      changing_table: document.getElementById("add-changing").checked,
      driver_friendly: document.getElementById("add-driver").checked
    };
    var problem = community.restroomError(input);
    if (problem) {
      error.textContent = problem;
      return;
    }
    var lastAt = 0;
    try {
      lastAt = Number(localStorage.getItem(ADD_AT_KEY)) || 0;
    } catch (storageError) {
      lastAt = 0;
    }
    var wait = community.addWaitError(lastAt, Date.now());
    if (wait) {
      error.textContent = wait;
      return;
    }
    if (!isOnline()) {
      error.textContent = "You're offline. Reconnect, then try adding that restroom again.";
      return;
    }
    if (!database) {
      error.textContent = "Restrooms can't be saved right now.";
      return;
    }
    var record = community.restroomRecord(input, Date.now());
    var cell = community.encodeGeohash(record.latitude, record.longitude, 5);
    var pushId = database.ref("userRestrooms/" + cell).push().key;
    var id = "user" + pushId;
    var button = event.target.querySelector("button[type='submit']");
    button.disabled = true;
    database.ref("userRestrooms/" + cell + "/" + id).set(record).then(function () {
      try {
        localStorage.setItem(ADD_AT_KEY, String(Date.now()));
      } catch (storageError) {
        // The wait still applies in memory for this page view.
      }
      var place = {
        id: id,
        name: record.name,
        street: record.address || "",
        city: "",
        state: "",
        latitude: record.latitude,
        longitude: record.longitude,
        accessible: record.accessible,
        unisex: record.unisex,
        changing_table: record.changing_table,
        driver_friendly: record.driver_friendly,
        comment: record.notes || "",
        directions: "",
        source: "community",
        distanceMiles: originPoint ? milesBetween(originPoint.lat, originPoint.lng, record.latitude, record.longitude) : null
      };
      currentPlaces.push(place);
      currentPlaces.sort(function (a, b) {
        return (Number(a.distanceMiles) || 0) - (Number(b.distanceMiles) || 0);
      });
      document.getElementById("add-form").reset();
      pinPoint = null;
      if (pinMarker && map) {
        map.removeLayer(pinMarker);
        pinMarker = null;
      }
      var pinLabel = document.getElementById("add-pin-label");
      if (pinLabel) {
        pinLabel.textContent = "No pin yet.";
      }
      closeModal("add-modal");
      renderRestrooms(placesForView(), currentLabel, true);
      track("restroom_add", { restroom_id: id });
      setStatus("Restroom added. It is labeled Added by the community.");
    }).catch(function () {
      error.textContent = "Couldn't save that restroom. Try again.";
    }).then(function () {
      button.disabled = false;
    });
  }


  function setCodeError(message) {
    var node = document.getElementById("code-error");
    if (node) {
      node.textContent = message || "";
    }
  }

  function readJsonObject(key) {
    try {
      var parsed = JSON.parse(localStorage.getItem(key) || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      return parsed;
    } catch (error) {
      return {};
    }
  }

  function writeJsonObject(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      // The in-memory vote still applies for this page view.
    }
  }

  init();
})();
