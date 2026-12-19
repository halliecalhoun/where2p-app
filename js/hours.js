(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.Where2PHours = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  // One Overpass request per search. dresel.systems publishes free continental
  // extracts and sends CORS headers. overpass-api.de is only the fallback
  // when that extract returns an error or times out.
  var DRESEL = "https://ovp.dresel.systems/";
  var OVERPASS_FALLBACK = "https://overpass-api.de/api/interpreter";
  var TOILET_RADIUS = 50;
  var WEAK_RADIUS = 80;
  var NAMED_RADIUS = 250;
  var BBOX_PAD = 300;
  var SERVER_TIMEOUT = 25;
  // Longer than the server timeout so a slow cellular response, including a
  // timeout remark, arrives instead of the client aborting first.
  var CLIENT_TIMEOUT_MS = 32000;

  // Words that show up on lots of businesses. They can be part of a phrase,
  // but a match cannot rest on one of these alone.
  var GENERIC_TOKEN = {
    market: 1, place: 1, center: 1, centre: 1, park: 1, plaza: 1, square: 1,
    station: 1, building: 1, hall: 1, hotel: 1, motel: 1, mall: 1, airport: 1,
    library: 1, museum: 1, school: 1, church: 1, hospital: 1, university: 1,
    college: 1, cafe: 1, coffee: 1, shop: 1, store: 1, restaurant: 1, grill: 1,
    bar: 1, kitchen: 1, bakery: 1, deli: 1, food: 1, house: 1, room: 1, club: 1,
    inn: 1, pub: 1, diner: 1, the: 1, and: 1, of: 1, at: 1, by: 1, for: 1,
    inc: 1, llc: 1, co: 1, company: 1, public: 1, restroom: 1, restrooms: 1,
    bathroom: 1, bathrooms: 1, toilet: 1, toilets: 1, washroom: 1, washrooms: 1,
    street: 1, avenue: 1, road: 1, drive: 1, boulevard: 1, suite: 1, floor: 1,
    st: 1, ave: 1, rd: 1, dr: 1
  };
  var COMMON_TOKEN = {
    local: 1, color: 1, north: 1, south: 1, east: 1, west: 1, new: 1, old: 1,
    big: 1, little: 1, great: 1, grand: 1, royal: 1, central: 1, main: 1,
    first: 1, city: 1, town: 1, port: 1, view: 1, point: 1, hill: 1, lake: 1,
    river: 1, creek: 1, beach: 1, union: 1, world: 1, super: 1, best: 1
  };
  var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function normalizeName(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/['’.]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function tokensOf(value) {
    return normalizeName(value).split(" ").filter(function (token) {
      return token.length >= 2;
    });
  }

  function isGenericRestroomName(name) {
    var normalized = normalizeName(name);
    if (!normalized) {
      return true;
    }
    var stripped = normalized
      .replace(/\b(public|restroom|restrooms|bathroom|bathrooms|toilet|toilets|washroom|washrooms|unisex|all gender|gender neutral|accessible|family|single|stall|stalls|wc)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return !stripped;
  }

  function nameScore(leftName, rightName) {
    var left = normalizeName(leftName);
    var right = normalizeName(rightName);
    if (!left || !right) {
      return 0;
    }
    if (left === right) {
      return 1;
    }
    var leftTokens = tokensOf(left);
    var rightTokens = tokensOf(right);
    var shorter = leftTokens.length <= rightTokens.length ? leftTokens : rightTokens;
    var longer = leftTokens.length <= rightTokens.length ? rightTokens : leftTokens;
    var longerSet = {};
    longer.forEach(function (token) {
      longerSet[token] = true;
    });
    var allIn = shorter.length > 0 && shorter.every(function (token) {
      return longerSet[token];
    });
    var distinctive = shorter.some(function (token) {
      return token.length >= 5 && !GENERIC_TOKEN[token] && !COMMON_TOKEN[token];
    });
    if (allIn && distinctive) {
      return 0.9;
    }
    var rightSet = {};
    rightTokens.forEach(function (token) {
      rightSet[token] = true;
    });
    var inter = 0;
    leftTokens.forEach(function (token) {
      if (rightSet[token]) {
        inter += 1;
      }
    });
    var union = {};
    leftTokens.concat(rightTokens).forEach(function (token) {
      union[token] = true;
    });
    var unionSize = Object.keys(union).length;
    return unionSize ? inter / unionSize : 0;
  }

  function endpointsFor(lat, lng) {
    var latitude = Number(lat);
    var longitude = Number(lng);
    var region = "api";
    if (latitude <= -10 && longitude >= 110) {
      region = "api-oc";
    } else if (latitude >= -56 && latitude < 13 && longitude <= -34 && longitude >= -82) {
      region = "api-sa";
    } else if (latitude >= 7 && latitude < 22 && longitude <= -77 && longitude >= -92) {
      region = "api-ca";
    } else if (latitude >= 14 && longitude <= -52 && longitude >= -170) {
      region = "api-na";
    } else if (latitude >= -35 && latitude <= 37 && longitude >= -18 && longitude <= 52) {
      region = "api-af";
    } else if (longitude >= 60) {
      region = "api-as";
    }
    return [DRESEL + region + "/interpreter", OVERPASS_FALLBACK];
  }

  function bboxFor(places) {
    var points = [];
    (places || []).forEach(function (place) {
      var lat = Number(place.latitude);
      var lng = Number(place.longitude);
      if (!isFinite(lat) || !isFinite(lng)) {
        return;
      }
      points.push({ lat: lat, lng: lng });
    });
    if (!points.length) {
      return null;
    }
    var south = points[0].lat;
    var north = points[0].lat;
    var west = points[0].lng;
    var east = points[0].lng;
    points.forEach(function (point) {
      south = Math.min(south, point.lat);
      north = Math.max(north, point.lat);
      west = Math.min(west, point.lng);
      east = Math.max(east, point.lng);
    });
    var midLat = (south + north) / 2;
    var latPad = BBOX_PAD / 111320;
    var lngPad = BBOX_PAD / (111320 * Math.max(0.2, Math.abs(Math.cos(toRadians(midLat)))));
    return {
      south: south - latPad,
      west: west - lngPad,
      north: north + latPad,
      east: east + lngPad
    };
  }

  function formatBbox(box) {
    return box.south.toFixed(5) + "," + box.west.toFixed(5) + "," + box.north.toFixed(5) + "," + box.east.toFixed(5);
  }

  function buildOverpassQuery(places) {
    var box = bboxFor(places);
    if (!box) {
      return "";
    }
    return "[out:json][timeout:" + SERVER_TIMEOUT + "];\n" +
      "/* Where2P opening hours. One request per search. */\n" +
      'nwr["opening_hours"](' + formatBbox(box) + ");\nout tags center;";
  }

  // Fuel stations and truck stops that have toilets, plus 24/7 places with
  // toilets, in the same box as the search results.
  function buildDriverQuery(places) {
    var box = bboxFor(places);
    if (!box) {
      return "";
    }
    var b = formatBbox(box);
    return "[out:json][timeout:" + SERVER_TIMEOUT + "];\n" +
      "/* Where2P driver-friendly restrooms. One request per search. */\n" +
      "(\n" +
      'nwr["amenity"="fuel"]["toilets"="yes"](' + b + ");\n" +
      'nwr["amenity"="fuel"]["toilets:wheelchair"="yes"](' + b + ");\n" +
      'nwr["amenity"="truck_stop"]["toilets"="yes"](' + b + ");\n" +
      'nwr["highway"="services"]["toilets"="yes"](' + b + ");\n" +
      'nwr["opening_hours"="24/7"]["toilets"="yes"](' + b + ");\n" +
      'nwr["opening_hours"="24/7"]["amenity"="toilets"](' + b + ");\n" +
      ");\nout tags center;";
  }

  function isDriverTags(tags) {
    if (!tags) {
      return false;
    }
    var toilets = tags.toilets === "yes" || tags["toilets:wheelchair"] === "yes" || tags.amenity === "toilets";
    if (!toilets) {
      return false;
    }
    if (tags.amenity === "fuel" || tags.amenity === "truck_stop" || tags.highway === "services") {
      return true;
    }
    return tags.opening_hours === "24/7";
  }

  function driverPlacesFromOverpass(data) {
    var list = data && data.elements;
    if (!Array.isArray(list)) {
      return [];
    }
    var seen = {};
    var places = [];
    list.forEach(function (element) {
      if (!element || !isDriverTags(element.tags)) {
        return;
      }
      var tags = element.tags;
      var center = element.center || {};
      var lat = Number(element.lat != null ? element.lat : center.lat);
      var lng = Number(element.lon != null ? element.lon : center.lon);
      if (!isFinite(lat) || !isFinite(lng)) {
        return;
      }
      var key = (element.type || "n") + "/" + element.id;
      if (seen[key]) {
        return;
      }
      seen[key] = true;
      var house = tags["addr:housenumber"] || "";
      var streetName = tags["addr:street"] || "";
      var hours = tags.opening_hours ? String(tags.opening_hours) : "";
      places.push({
        id: "osm-" + (element.type || "n") + "-" + element.id,
        name: tags.name || tags.brand || tags.operator || "Public restroom",
        street: [house, streetName].filter(Boolean).join(" "),
        city: tags["addr:city"] || "",
        state: tags["addr:state"] || "",
        latitude: lat,
        longitude: lng,
        accessible: tags["toilets:wheelchair"] === "yes",
        unisex: tags.unisex === "yes",
        changing_table: tags.changing_table === "yes",
        driver_friendly: true,
        comment: "",
        directions: "",
        openingHours: hours,
        hoursMatchName: tags.name || tags.brand || "",
        hoursSource: hours ? "osm" : "",
        source: "osm"
      });
    });
    return places;
  }

  function mergeExtraPlaces(primary, extras) {
    var merged = (primary || []).map(function (place) {
      return Object.assign({}, place);
    });
    (extras || []).forEach(function (extra) {
      if (!extra || !isFinite(Number(extra.latitude)) || !isFinite(Number(extra.longitude))) {
        return;
      }
      var match = null;
      merged.forEach(function (existing) {
        if (match) {
          return;
        }
        var distance = metersBetween(
          Number(existing.latitude),
          Number(existing.longitude),
          Number(extra.latitude),
          Number(extra.longitude)
        );
        if (!isFinite(distance) || distance > 80) {
          return;
        }
        var score = nameScore(existing.name, extra.name);
        if (score >= 0.9 || distance <= 40) {
          match = existing;
        }
      });
      if (match) {
        if (extra.driver_friendly === true) {
          match.driver_friendly = true;
        }
        if (extra.easy_parking === true) {
          match.easy_parking = true;
        }
        if (!match.openingHours && extra.openingHours && match.hoursSource !== "google") {
          match.openingHours = extra.openingHours;
          match.hoursMatchName = extra.hoursMatchName || extra.name || "";
          match.hoursSource = extra.hoursSource || "osm";
        }
        return;
      }
      merged.push(Object.assign({}, extra));
    });
    return merged;
  }

  function overpassFailed(data) {
    var remark = data && data.remark != null ? String(data.remark).toLowerCase() : "";
    return remark.indexOf("runtime error") !== -1 || remark.indexOf("timed out") !== -1;
  }

  function overpassOk(data) {
    return !!data && Array.isArray(data.elements) && !overpassFailed(data);
  }

  function hoursCacheable(elements) {
    return Array.isArray(elements) && elements.length > 0;
  }

  function osmElementsFromOverpass(data) {
    var list = data && data.elements;
    if (!Array.isArray(list)) {
      return [];
    }
    var seen = {};
    var elements = [];
    list.forEach(function (element) {
      if (!element || !element.tags || !element.tags.opening_hours) {
        return;
      }
      var center = element.center || {};
      var lat = Number(element.lat != null ? element.lat : center.lat);
      var lng = Number(element.lon != null ? element.lon : center.lon);
      if (!isFinite(lat) || !isFinite(lng)) {
        return;
      }
      var key = (element.type || "n") + "/" + element.id;
      if (seen[key]) {
        return;
      }
      seen[key] = true;
      elements.push({
        id: key,
        lat: lat,
        lng: lng,
        name: element.tags.name || "",
        official_name: element.tags.official_name || "",
        brand: element.tags.brand || "",
        operator: element.tags.operator || "",
        opening_hours: String(element.tags.opening_hours),
        amenity: element.tags.amenity || ""
      });
    });
    return elements;
  }

  function toRadians(degrees) {
    return degrees * Math.PI / 180;
  }

  function metersBetween(lat1, lng1, lat2, lng2) {
    var radius = 6371000;
    var dLat = toRadians(lat2 - lat1);
    var dLng = toRadians(lng2 - lng1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function labelScore(placeName, element) {
    var labels = [element.name, element.official_name, element.brand, element.operator];
    var best = 0;
    labels.forEach(function (label) {
      var score = nameScore(placeName, label);
      if (score > best) {
        best = score;
      }
    });
    return {
      name: nameScore(placeName, element.name),
      any: best
    };
  }

  function matchElement(place, elements) {
    var lat = Number(place.latitude);
    var lng = Number(place.longitude);
    if (!isFinite(lat) || !isFinite(lng)) {
      return null;
    }
    var generic = isGenericRestroomName(place.name);
    var best = null;
    var bestTier = 0;
    var bestDistance = Infinity;
    (elements || []).forEach(function (element) {
      if (!element || !element.opening_hours) {
        return;
      }
      var distance = metersBetween(lat, lng, element.lat, element.lng);
      if (distance > NAMED_RADIUS) {
        return;
      }
      var scores = labelScore(place.name, element);
      var strong = !generic && scores.any >= 0.9 && distance <= NAMED_RADIUS;
      var weak = !generic && scores.name >= 0.67 && distance <= WEAK_RADIUS;
      var toilet = generic && element.amenity === "toilets" && distance <= TOILET_RADIUS;
      var tier = strong ? 3 : (weak ? 2 : (toilet ? 1 : 0));
      if (!tier) {
        return;
      }
      if (tier > bestTier || (tier === bestTier && distance < bestDistance)) {
        best = element;
        bestTier = tier;
        bestDistance = distance;
      }
    });
    return best;
  }

  function attachHours(places, elements) {
    var list = Array.isArray(elements) ? elements : [];
    return (places || []).map(function (place) {
      if (place && place.hoursSource === "google" && (place.openingHours || place.googleOpenNow != null)) {
        return Object.assign({}, place);
      }
      var match = matchElement(place, list);
      var matchedName = "";
      if (match) {
        matchedName = match.name || match.brand || match.official_name || "";
      }
      var opening = match ? match.opening_hours : (place && place.openingHours ? place.openingHours : "");
      if (!match && place && place.hoursMatchName) {
        matchedName = place.hoursMatchName;
      }
      var next = Object.assign({}, place, {
        openingHours: opening,
        hoursMatchName: matchedName
      });
      if (opening && next.hoursSource !== "google") {
        next.hoursSource = "osm";
      }
      if (!opening) {
        next.hoursSource = "";
      }
      return next;
    });
  }

  var PLACES_URL = "https://places.googleapis.com/v1/places:searchText";
  var PLACES_FIELD_MASK = "places.displayName,places.location,places.regularOpeningHours,places.currentOpeningHours";
  var PLACES_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
  var OSM_DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

  function placesApiKey(config) {
    var source = config;
    if (!source && typeof globalThis !== "undefined") {
      source = globalThis.WHERE2P_CONFIG;
    }
    var places = source && source.places;
    var key = places && places.apiKey != null ? String(places.apiKey).trim() : "";
    if (!key || key.indexOf("YOUR_") === 0) {
      return "";
    }
    return key;
  }

  function placesCacheKey(place) {
    return normalizeName(place && place.name) + "|" +
      Number(place && place.latitude).toFixed(3) + "|" +
      Number(place && place.longitude).toFixed(3);
  }

  function placesCacheFresh(savedAt, now) {
    var age = Number(now) - Number(savedAt);
    return isFinite(age) && age >= 0 && age < PLACES_CACHE_MS;
  }

  function shouldQueryPlaces(place) {
    if (!place || isGenericRestroomName(place.name)) {
      return false;
    }
    return isFinite(Number(place.latitude)) && isFinite(Number(place.longitude));
  }

  function placesSearchBody(place) {
    return {
      textQuery: String(place && place.name || "").trim(),
      pageSize: 5,
      locationBias: {
        circle: {
          center: {
            latitude: Number(place.latitude),
            longitude: Number(place.longitude)
          },
          radius: NAMED_RADIUS
        }
      }
    };
  }

  function pad2(value) {
    var number = Number(value) || 0;
    return (number < 10 ? "0" : "") + number;
  }

  function googleHoursToOsm(hours) {
    if (!hours || typeof hours !== "object") {
      return "";
    }
    var descriptions = Array.isArray(hours.weekdayDescriptions) ? hours.weekdayDescriptions : [];
    if (descriptions.length >= 7 && descriptions.every(function (line) {
      return /open 24 hours/i.test(String(line));
    })) {
      return "24/7";
    }
    var periods = Array.isArray(hours.periods) ? hours.periods : [];
    if (!periods.length) {
      return "";
    }
    if (periods.length === 1 && periods[0] && periods[0].open && !periods[0].close) {
      var only = periods[0].open;
      if ((Number(only.hour) || 0) === 0 && (Number(only.minute) || 0) === 0) {
        return "24/7";
      }
    }
    var rules = [];
    periods.forEach(function (period) {
      if (!period || !period.open || period.open.day == null || !OSM_DAYS[period.open.day]) {
        return;
      }
      var openDay = OSM_DAYS[period.open.day];
      var openClock = pad2(period.open.hour) + ":" + pad2(period.open.minute);
      if (!period.close) {
        rules.push(openDay + " " + openClock + "-24:00");
        return;
      }
      var closeClock = pad2(period.close.hour) + ":" + pad2(period.close.minute);
      if ((Number(period.close.hour) || 0) === 0 && (Number(period.close.minute) || 0) === 0 && period.close.day !== period.open.day) {
        closeClock = "24:00";
      }
      rules.push(openDay + " " + openClock + "-" + closeClock);
    });
    return rules.join("; ");
  }

  function googleDisplayName(result) {
    if (!result || result.displayName == null) {
      return "";
    }
    if (typeof result.displayName === "object") {
      return result.displayName.text || "";
    }
    return String(result.displayName);
  }

  function matchGooglePlace(place, payload) {
    var results = payload && Array.isArray(payload.places) ? payload.places : (Array.isArray(payload) ? payload : []);
    var best = null;
    var bestScore = 0;
    var bestDistance = Infinity;
    results.forEach(function (result) {
      var loc = result && result.location;
      if (!loc) {
        return;
      }
      var lat = Number(loc.latitude);
      var lng = Number(loc.longitude);
      if (!isFinite(lat) || !isFinite(lng)) {
        return;
      }
      var distance = metersBetween(Number(place.latitude), Number(place.longitude), lat, lng);
      if (distance > NAMED_RADIUS) {
        return;
      }
      var score = nameScore(place.name, googleDisplayName(result));
      if (score < 0.9) {
        return;
      }
      if (score > bestScore || (score === bestScore && distance < bestDistance)) {
        best = result;
        bestScore = score;
        bestDistance = distance;
      }
    });
    if (!best) {
      return null;
    }
    var hoursObj = best.currentOpeningHours || best.regularOpeningHours || null;
    var detail = "";
    if (hoursObj && Array.isArray(hoursObj.weekdayDescriptions)) {
      detail = hoursObj.weekdayDescriptions.filter(Boolean).join("\n");
    }
    return {
      openingHours: googleHoursToOsm(hoursObj),
      hoursDetail: detail,
      hoursMatchName: googleDisplayName(best),
      hoursSource: "google",
      googleOpenNow: hoursObj && typeof hoursObj.openNow === "boolean" ? hoursObj.openNow : null
    };
  }

  function timeZone(lat, lng) {
    var lookup = globalThis.tzlookup;
    if (typeof lookup !== "function") {
      return "";
    }
    try {
      return lookup(Number(lat), Number(lng)) || "";
    } catch (error) {
      return "";
    }
  }

  function wallClock(date, timeZoneName) {
    if (!timeZoneName || typeof Intl === "undefined" || !Intl.DateTimeFormat) {
      return date;
    }
    try {
      var fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: timeZoneName,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
      });
      var parts = {};
      fmt.formatToParts(date).forEach(function (part) {
        parts[part.type] = part.value;
      });
      var hour = Number(parts.hour);
      var year = Number(parts.year);
      var month = Number(parts.month);
      var day = Number(parts.day);
      if (hour === 24) {
        hour = 0;
        var next = new Date(Date.UTC(year, month - 1, day));
        next.setUTCDate(next.getUTCDate() + 1);
        year = next.getUTCFullYear();
        month = next.getUTCMonth() + 1;
        day = next.getUTCDate();
      }
      return new Date(year, month - 1, day, hour, Number(parts.minute), Number(parts.second));
    } catch (error) {
      return date;
    }
  }

  function unknownHours(detail) {
    return {
      state: "unknown",
      summary: "Hours unknown",
      detail: detail || "No matching hours in OpenStreetMap.",
      open: null
    };
  }

  function formatClock(date) {
    var hour = date.getHours();
    var minute = date.getMinutes();
    var suffix = hour >= 12 ? "PM" : "AM";
    var hour12 = hour % 12 || 12;
    var minutes = minute < 10 ? "0" + minute : String(minute);
    return hour12 + ":" + minutes + " " + suffix;
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
  }

  function formatWhen(wall, next, open) {
    var clock = formatClock(next);
    var day = sameDay(wall, next) ? "" : WEEKDAYS[next.getDay()] + " ";
    return open ? "until " + day + clock : "opens " + day + clock;
  }

  function describe(openingHours, date, lat, lng) {
    if (openingHours == null) {
      return {
        state: "pending",
        summary: "Checking hours…",
        detail: "Looking up hours on OpenStreetMap.",
        open: null
      };
    }
    var raw = String(openingHours).trim();
    if (!raw) {
      return unknownHours();
    }
    var Library = globalThis.opening_hours;
    if (typeof Library !== "function") {
      return unknownHours("Hours could not be read.");
    }
    var when = date instanceof Date ? date : new Date();
    var zone = timeZone(lat, lng);
    var wall = wallClock(when, zone);
    try {
      var oh = new Library(raw, {
        lat: Number(lat),
        lon: Number(lng),
        address: {}
      });
      if (typeof oh.getUnknown === "function" && oh.getUnknown(wall)) {
        return unknownHours();
      }
      var open = !!oh.getState(wall);
      var next = null;
      if (typeof oh.getNextChange === "function") {
        next = oh.getNextChange(wall) || null;
      }
      var pretty = raw;
      if (typeof oh.prettifyValue === "function") {
        try {
          pretty = oh.prettifyValue({ conf: { locale: "en" } }) || raw;
        } catch (error) {
          pretty = raw;
        }
      }
      var detail = String(pretty).replace(/;\s*/g, "\n");
      if (!next && open && /^(24\/7|open)$/i.test(raw)) {
        return {
          state: "open",
          summary: "Open 24 hours",
          detail: "Open 24 hours.",
          open: true
        };
      }
      if (!next && !open && /^(off|closed)$/i.test(raw)) {
        return {
          state: "closed",
          summary: "Closed",
          detail: "Closed.",
          open: false
        };
      }
      var summary = open ? "Open now" : "Closed";
      if (next instanceof Date && !isNaN(next.getTime())) {
        summary += " · " + formatWhen(wall, next, open);
      }
      return {
        state: open ? "open" : "closed",
        summary: summary,
        detail: detail,
        open: open
      };
    } catch (error) {
      return unknownHours();
    }
  }

  function amenityFlags(place) {
    place = place || {};
    return {
      accessible: place.accessible === true,
      unisex: place.unisex === true,
      changing_table: place.changing_table === true
    };
  }

  function amenityLabels(place) {
    var flags = amenityFlags(place);
    var labels = [];
    if (flags.accessible) {
      labels.push("Accessible");
    }
    if (flags.unisex) {
      labels.push("All-gender");
    }
    if (flags.changing_table) {
      labels.push("Changing table");
    }
    return labels;
  }

  function matchesFilters(place, filters, date) {
    filters = filters || {};
    place = place || {};
    var flags = amenityFlags(place);
    if (filters.accessible && !flags.accessible) {
      return false;
    }
    if (filters.unisex && !flags.unisex) {
      return false;
    }
    if (filters.changing_table && !flags.changing_table) {
      return false;
    }
    if (filters.driver_friendly && place.driver_friendly !== true) {
      return false;
    }
    if (filters.saved && place.saved !== true) {
      return false;
    }
    if (filters.open_now) {
      var info = describe(
        place.openingHours,
        date || new Date(),
        place.latitude,
        place.longitude
      );
      if (info.state === "closed") {
        return false;
      }
      if (info.state === "unknown" && filters.hide_unknown) {
        return false;
      }
    }
    return true;
  }

  function countText(shown, total, where) {
    function noun(count) {
      return count === 1 ? "restroom" : "restrooms";
    }
    if (shown === total) {
      return total + " " + noun(total) + " near " + where;
    }
    return shown + " of " + total + " " + noun(total) + " near " + where;
  }

  function emptyMessage(where, filters) {
    filters = filters || {};
    var amenity = [];
    if (filters.accessible) {
      amenity.push("accessible");
    }
    if (filters.unisex) {
      amenity.push("gender-neutral");
    }
    if (filters.changing_table) {
      amenity.push("changing table");
    }
    if (filters.driver_friendly) {
      amenity.push("driver friendly");
    }
    if (filters.saved && !amenity.length && !filters.open_now) {
      return "No saved restrooms on this device yet. Tap the heart on a listing to keep it here.";
    }
    if (filters.open_now && !amenity.length) {
      if (filters.hide_unknown) {
        return "Nothing near " + where + " is confirmed open right now. Turn off Hide unknown hours to include places without hours.";
      }
      return "Nothing near " + where + " looks open right now. Turn off Open now to see places that are closed. Places with unknown hours stay in this list.";
    }
    if (filters.open_now && filters.hide_unknown) {
      return "No " + amenity.join(", ") + " restrooms near " + where + " are confirmed open right now. Turn a filter off to see more.";
    }
    if (amenity.length || filters.open_now) {
      var what = amenity.slice();
      if (filters.open_now) {
        what.push("open now");
      }
      return "No " + what.join(", ") + " restrooms near " + where + ". Turn a filter off to see more.";
    }
    return "No restrooms found near " + where + ".";
  }

  return {
    endpointsFor: endpointsFor,
    NAMED_RADIUS: NAMED_RADIUS,
    TOILET_RADIUS: TOILET_RADIUS,
    SERVER_TIMEOUT: SERVER_TIMEOUT,
    CLIENT_TIMEOUT_MS: CLIENT_TIMEOUT_MS,
    buildOverpassQuery: buildOverpassQuery,
    buildDriverQuery: buildDriverQuery,
    driverPlacesFromOverpass: driverPlacesFromOverpass,
    mergeExtraPlaces: mergeExtraPlaces,
    isDriverTags: isDriverTags,
    overpassFailed: overpassFailed,
    overpassOk: overpassOk,
    hoursCacheable: hoursCacheable,
    osmElementsFromOverpass: osmElementsFromOverpass,
    attachHours: attachHours,
    describe: describe,
    amenityFlags: amenityFlags,
    amenityLabels: amenityLabels,
    matchesFilters: matchesFilters,
    countText: countText,
    emptyMessage: emptyMessage,
    metersBetween: metersBetween,
    timeZone: timeZone,
    nameScore: nameScore,
    PLACES_URL: PLACES_URL,
    PLACES_FIELD_MASK: PLACES_FIELD_MASK,
    PLACES_CACHE_MS: PLACES_CACHE_MS,
    placesApiKey: placesApiKey,
    placesCacheKey: placesCacheKey,
    placesCacheFresh: placesCacheFresh,
    shouldQueryPlaces: shouldQueryPlaces,
    placesSearchBody: placesSearchBody,
    googleHoursToOsm: googleHoursToOsm,
    matchGooglePlace: matchGooglePlace
  };
});
