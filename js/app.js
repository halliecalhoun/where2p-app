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
  var filters = {
    accessible: false,
    unisex: false,
    changing_table: false,
    open_now: false,
    hide_unknown: false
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

      currentPlaces = dedupe(cleaned).map(function (place) {
        var copy = Object.assign({}, place);
        delete copy.openingHours;
        copy.hoursMatchName = "";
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
      });
      currentLabel = label;
      renderRestrooms(currentPlaces, label, true);
      setBusy(false, id);
      loadHours(currentPlaces, id);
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
    list.replaceChildren();
    markerById = {};
    if (restroomLayer) {
      restroomLayer.clearLayers();
    }

    if (!places.length) {
      count.textContent = hoursApi ? hoursApi.countText(0, 0, where) : "0 restrooms near " + where;
      setListMessage("No restrooms found near " + where + ".");
      if (refit !== false) {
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
      if (refit !== false) {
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

      var title = document.createElement("button");
      title.type = "button";
      title.className = "card-title";
      title.textContent = name;
      card.appendChild(title);

      if (address) {
        card.appendChild(paragraph("address", address));
      }
      if (distance) {
        card.appendChild(paragraph("distance", distance + " away"));
      }
      card.appendChild(paragraph("hours hours-" + hours.state, hours.summary));

      var badges = badgesFor(place);
      if (codeHasText[id] === true) {
        badges = badges || badgeRow();
        badges.appendChild(codeBadge());
      }
      if (badges) {
        card.appendChild(badges);
      }

      var note = noteFor(place);
      if (note) {
        card.appendChild(note);
      }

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

    if (refit !== false) {
      fitMap();
      setStatus("");
    }
    refreshCodeBadges(shown);
    refreshReviewCounts(shown);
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
    database.ref(reviewPath(activeReview.id)).push({
      name: name.slice(0, 80),
      rating: rating,
      review: review.slice(0, 1000)
    }).then(function () {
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

  function reviewPath(id) {
    return "refuge-" + String(id).replace(/[.#$\[\]]/g, "_");
  }

  function helpfulPath(id) {
    return "helpful/" + reviewPath(id);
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
    if (!labels.length) {
      return null;
    }
    var wrap = document.createElement("div");
    wrap.className = "badges";
    labels.forEach(function (label) {
      var badge = document.createElement("span");
      badge.className = "badge";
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
    if (!database) {
      return;
    }
    (places || []).forEach(function (place) {
      var key = String(place.id);
      if (Object.prototype.hasOwnProperty.call(codeHasText, key)) {
        return;
      }
      codeHasText[key] = null;
      database.ref(codePath(key)).once("value").then(function (snapshot) {
        if (codeHasText[key] === true) {
          paintCodeBadge(key);
          return;
        }
        var data = snapshot.exists() ? snapshot.val() : null;
        codeHasText[key] = !!(data && data.text);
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
    var record = {
      restroomId: reviewPath(restroomId),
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
    database.ref("reports").push(record).then(function () {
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
    note.textContent = filters.hide_unknown
      ? "Only places confirmed open are shown."
      : "Unknown hours stay visible. Many listings have no hours in OpenStreetMap.";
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
    if (currentPlaces.length) {
      renderRestrooms(currentPlaces, currentLabel, true);
      refreshOpenDetails();
    }
  }

  function hoursFor(place) {
    if (!window.Where2PHours) {
      return { state: "unknown", summary: "Hours unknown", detail: "Hours unknown." };
    }
    return window.Where2PHours.describe(
      place.openingHours,
      new Date(),
      place.latitude,
      place.longitude
    );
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
    if (place.hoursMatchName) {
      body.appendChild(paragraph("hours-source", "Hours matched to " + place.hoursMatchName + " on OpenStreetMap."));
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
    renderRestrooms(currentPlaces, currentLabel, !!filters.open_now);
    refreshOpenDetails();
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
    return "codes/" + reviewPath(id);
  }

  function loadDoorCode(id) {
    currentCode = { restroomId: String(id), data: null, status: "loading" };
    codeViewedKey = "";
    setCodeError("");
    renderDoorCode();
    if (!database) {
      currentCode.status = "unavailable";
      renderDoorCode();
      return;
    }
    var requested = String(id);
    database.ref(codePath(id)).once("value").then(function (snapshot) {
      if (!currentCode || currentCode.restroomId !== requested) {
        return;
      }
      currentCode.data = snapshot.exists() ? snapshot.val() : null;
      currentCode.status = "ready";
      if (currentCode.data && currentCode.data.text) {
        codeHasText[requested] = true;
        paintCodeBadge(requested);
      }
      renderDoorCode();
    }).catch(function () {
      if (!currentCode || currentCode.restroomId !== requested) {
        return;
      }
      currentCode.status = "unavailable";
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
    if (currentCode.status === "loading") {
      box.appendChild(paragraph("code-meta", "Loading code…"));
      return;
    }
    if (currentCode.status === "unavailable") {
      box.appendChild(paragraph("code-meta", isOnline()
        ? "Codes are unavailable right now."
        : "You're offline, so the door code can't load."));
      return;
    }
    var data = currentCode.data;
    if (!data || !data.text) {
      box.appendChild(paragraph("code-meta", "No code yet."));
      return;
    }
    if (doorCodeHidden(currentCode.restroomId, data)) {
      box.appendChild(paragraph("code-hidden", "This code is hidden on this device."));
      return;
    }
    var viewKey = codes.hiddenKey(reviewPath(currentCode.restroomId), data.updatedAt);
    if (codeViewedKey !== viewKey) {
      codeViewedKey = viewKey;
      track("code_view", { restroom_id: currentCode.restroomId });
    }
    var card = document.createElement("div");
    card.className = "code-card";
    if (codes.isStale(data, Date.now())) {
      card.classList.add("is-stale");
    }
    var value = document.createElement("p");
    value.className = "code-value";
    value.textContent = data.text;
    card.appendChild(value);
    var when = codes.relativeTime(data.updatedAt, Date.now());
    var meta = document.createElement("p");
    meta.className = "code-meta";
    meta.textContent = "Updated " + (when || "recently") + (data.name ? " by " + data.name : "") + ".";
    card.appendChild(meta);
    if (card.classList.contains("is-stale")) {
      card.appendChild(paragraph("code-stale", "People say this didn't work recently."));
    }
    var votes = document.createElement("div");
    votes.className = "code-votes";
    var works = actionButton("code-works", "Still works (" + countLabel(data.works) + ")");
    var fails = actionButton("code-fails", "Didn't work (" + countLabel(data.fails) + ")");
    works.className = "button";
    fails.className = "button button-secondary";
    var prior = localCodeVote(currentCode.restroomId, data.updatedAt);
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
    actions.className = "card-actions";
    actions.id = "code-actions";
    var report = actionButton("code-report", "Report");
    report.setAttribute("aria-label", "Report this door code");
    actions.appendChild(report);
    if (data.name) {
      var block = actionButton("code-block", "Block name");
      block.setAttribute("aria-label", "Block " + data.name);
      actions.appendChild(block);
    }
    card.appendChild(actions);
    box.appendChild(card);
  }

  function countLabel(value) {
    var count = Number(value);
    return isFinite(count) && count > 0 ? String(count) : "0";
  }

  function doorCodeHidden(restroomId, data) {
    if (!data) {
      return false;
    }
    var key = window.Where2PCodes.hiddenKey(reviewPath(restroomId), data.updatedAt);
    if (hiddenCodeKeys.indexOf(key) !== -1) {
      return true;
    }
    var normalized = normalizeName(data.name);
    return !!normalized && blockedNames.indexOf(normalized) !== -1;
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
    var pathKey = reviewPath(detailsId);
    if (Date.now() - (Number(submits[pathKey]) || 0) < codes.SUBMIT_WAIT_MS) {
      error.textContent = "Wait a moment before saving another code here.";
      return;
    }
    var record = codes.newCode(
      document.getElementById("code-text").value,
      document.getElementById("code-name").value,
      Date.now()
    );
    var button = event.target.querySelector("button[type='submit']");
    button.disabled = true;
    var requested = detailsId;
    database.ref(codePath(requested)).set(record).then(function () {
      submits[pathKey] = Date.now();
      writeJsonObject(CODE_SUBMITS_KEY, submits);
      try {
        localStorage.setItem(AUTHOR_NAME_KEY, record.name);
      } catch (storageError) {
        // The name still went out with this code.
      }
      document.getElementById("code-text").value = "";
      error.textContent = "";
      if (currentCode && currentCode.restroomId === requested) {
        currentCode.data = record;
        currentCode.status = "ready";
        codeViewedKey = "";
        renderDoorCode();
      }
      codeHasText[String(requested)] = true;
      paintCodeBadge(requested);
      track("code_submit", { restroom_id: requested });
      setStatus("Door code saved.");
    }).catch(function () {
      error.textContent = "Couldn't save that code. Try again.";
    }).then(function () {
      button.disabled = false;
    });
  }

  function onCodeClick(event) {
    var button = event.target.closest("[data-action]");
    if (!button || !currentCode || !currentCode.data) {
      return;
    }
    var action = button.getAttribute("data-action");
    if (action === "code-works") {
      voteDoorCode("works");
    } else if (action === "code-fails") {
      voteDoorCode("didnt_work");
    } else if (action === "code-report") {
      showCodeReport();
    } else if (action === "code-block") {
      showCodeBlock();
    } else if (action === "code-cancel") {
      renderDoorCode();
    } else if (action === "code-confirm-block") {
      blockCodeAuthor(currentCode.data.name);
    }
  }

  function onCodeReportSubmit(event) {
    var form = event.target;
    if (!form || form.getAttribute("data-action") !== "code-confirm-report") {
      return;
    }
    event.preventDefault();
    if (!currentCode || !currentCode.data) {
      return;
    }
    var input = form.querySelector("input[name='reason']");
    var reason = input ? input.value.trim().slice(0, 200) : "";
    var data = currentCode.data;
    var key = window.Where2PCodes.hiddenKey(reviewPath(currentCode.restroomId), data.updatedAt);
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

  function showCodeReport() {
    var actions = document.getElementById("code-actions");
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

  function showCodeBlock() {
    var actions = document.getElementById("code-actions");
    if (!actions || !currentCode || !currentCode.data) {
      return;
    }
    var name = currentCode.data.name || "this person";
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

  function voteDoorCode(vote) {
    var codes = window.Where2PCodes;
    if (!database || !currentCode || !currentCode.data || !detailsId) {
      return;
    }
    if (localCodeVote(detailsId, currentCode.data.updatedAt)) {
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
    var expectedAt = currentCode.data.updatedAt;
    var requested = detailsId;
    var next = codes.votedCode(currentCode.data, vote, Date.now());
    database.ref(codePath(requested)).set(next).then(function () {
      if (!currentCode || currentCode.restroomId !== requested) {
        return;
      }
      rememberCodeVote(requested, expectedAt, vote);
      currentCode.data = next;
      currentCode.status = "ready";
      renderDoorCode();
      setCodeError("");
      track("code_vote", {
        restroom_id: requested,
        vote: vote
      });
    }).catch(function () {
      setCodeError("Couldn't save that vote. The code may have changed.");
      loadDoorCode(requested);
    });
  }

  function localCodeVote(restroomId, updatedAt) {
    var entry = readJsonObject(CODE_VOTES_KEY)[reviewPath(restroomId)];
    if (!entry || Number(entry.updatedAt) !== Number(updatedAt)) {
      return "";
    }
    return entry.vote === "works" || entry.vote === "didnt_work" ? entry.vote : "";
  }

  function rememberCodeVote(restroomId, updatedAt, vote) {
    var all = readJsonObject(CODE_VOTES_KEY);
    all[reviewPath(restroomId)] = { updatedAt: updatedAt, vote: vote };
    writeJsonObject(CODE_VOTES_KEY, all);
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
