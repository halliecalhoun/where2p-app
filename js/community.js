(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.Where2PCommunity = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var NAME_MAX = 80;
  var ADDRESS_MAX = 160;
  var NOTES_MAX = 500;
  var ADD_WAIT_MS = 30 * 1000;
  var CLOSED_THRESHOLD = 3;
  var GEOHASH_BASE = "0123456789bcdefghjkmnpqrstuvwxyz";

  function clean(value) {
    return value == null ? "" : String(value).trim();
  }

  function hasLink(value) {
    var text = String(value || "");
    var lower = text.toLowerCase();
    return lower.indexOf("http") !== -1 || lower.indexOf("www.") !== -1 || text.indexOf("://") !== -1;
  }

  function recordKey(id) {
    var raw = String(id == null ? "" : id).replace(/[.#$\[\]]/g, "_");
    if (raw.indexOf("user-") === 0 || raw.indexOf("refuge-") === 0) {
      return raw;
    }
    return "refuge-" + raw;
  }

  function restroomError(input) {
    input = input || {};
    var name = clean(input.name);
    if (!name) {
      return "Add a name.";
    }
    if (name.length > NAME_MAX) {
      return "Keep the name to 80 characters.";
    }
    if (hasLink(name)) {
      return "No links in the name.";
    }
    var address = clean(input.address);
    if (address.length > ADDRESS_MAX) {
      return "Keep the address to 160 characters.";
    }
    if (hasLink(address)) {
      return "No links in the address.";
    }
    var notes = clean(input.notes);
    if (notes.length > NOTES_MAX) {
      return "Keep the notes to 500 characters.";
    }
    if (hasLink(notes)) {
      return "No links in the notes.";
    }
    var lat = Number(input.latitude);
    var lng = Number(input.longitude);
    if (!isFinite(lat) || lat < -90 || lat > 90 || !isFinite(lng) || lng < -180 || lng > 180) {
      return "Pin the restroom on the map.";
    }
    return "";
  }

  function restroomRecord(input, now) {
    if (restroomError(input)) {
      return null;
    }
    var address = clean(input.address);
    var notes = clean(input.notes);
    var record = {
      name: clean(input.name).slice(0, NAME_MAX),
      latitude: Math.round(Number(input.latitude) * 1e6) / 1e6,
      longitude: Math.round(Number(input.longitude) * 1e6) / 1e6,
      createdAt: now,
      accessible: input.accessible === true,
      unisex: input.unisex === true,
      changing_table: input.changing_table === true,
      driver_friendly: input.driver_friendly === true
    };
    if (address) {
      record.address = address.slice(0, ADDRESS_MAX);
    }
    if (notes) {
      record.notes = notes.slice(0, NOTES_MAX);
    }
    return record;
  }

  function addWaitError(lastAt, now) {
    if ((Number(now) || 0) - (Number(lastAt) || 0) < ADD_WAIT_MS) {
      return "Wait a moment before adding another restroom.";
    }
    return "";
  }

  function encodeGeohash(latitude, longitude, precision) {
    var lat = Number(latitude);
    var lng = Number(longitude);
    precision = precision || 5;
    if (!isFinite(lat) || !isFinite(lng) || precision < 1) {
      return "";
    }
    var hash = "";
    var bit = 0;
    var idx = 0;
    var even = true;
    var latMin = -90;
    var latMax = 90;
    var lngMin = -180;
    var lngMax = 180;
    while (hash.length < precision) {
      if (even) {
        var lngMid = (lngMin + lngMax) / 2;
        if (lng >= lngMid) {
          idx = idx * 2 + 1;
          lngMin = lngMid;
        } else {
          idx = idx * 2;
          lngMax = lngMid;
        }
      } else {
        var latMid = (latMin + latMax) / 2;
        if (lat >= latMid) {
          idx = idx * 2 + 1;
          latMin = latMid;
        } else {
          idx = idx * 2;
          latMax = latMid;
        }
      }
      even = !even;
      bit += 1;
      if (bit === 5) {
        hash += GEOHASH_BASE.charAt(idx);
        bit = 0;
        idx = 0;
      }
    }
    return hash;
  }

  function decodeGeohash(hash) {
    var latMin = -90;
    var latMax = 90;
    var lngMin = -180;
    var lngMax = 180;
    var even = true;
    String(hash || "").split("").forEach(function (ch) {
      var idx = GEOHASH_BASE.indexOf(ch);
      if (idx < 0) {
        return;
      }
      for (var bit = 4; bit >= 0; bit -= 1) {
        var mask = 1 << bit;
        if (even) {
          var lngMid = (lngMin + lngMax) / 2;
          if (idx & mask) {
            lngMin = lngMid;
          } else {
            lngMax = lngMid;
          }
        } else {
          var latMid = (latMin + latMax) / 2;
          if (idx & mask) {
            latMin = latMid;
          } else {
            latMax = latMid;
          }
        }
        even = !even;
      }
    });
    return { minLat: latMin, maxLat: latMax, minLng: lngMin, maxLng: lngMax };
  }

  function geohashCellsAround(lat, lng, precision) {
    precision = precision || 5;
    var center = encodeGeohash(lat, lng, precision);
    if (!center) {
      return [];
    }
    var box = decodeGeohash(center);
    var latStep = box.maxLat - box.minLat;
    var lngStep = box.maxLng - box.minLng;
    var cells = {};
    for (var dLat = -1; dLat <= 1; dLat += 1) {
      for (var dLng = -1; dLng <= 1; dLng += 1) {
        var nextLat = Math.max(-90, Math.min(90, Number(lat) + dLat * latStep));
        var nextLng = Number(lng) + dLng * lngStep;
        if (nextLng > 180) {
          nextLng -= 360;
        }
        if (nextLng < -180) {
          nextLng += 360;
        }
        var cell = encodeGeohash(nextLat, nextLng, precision);
        if (cell) {
          cells[cell] = true;
        }
      }
    }
    return Object.keys(cells);
  }

  function isReportedClosed(record) {
    if (!record) {
      return false;
    }
    var closed = Number(record.closed) || 0;
    var lastClosed = Number(record.lastClosedAt) || 0;
    var lastHere = Number(record.lastHereAt) || 0;
    return closed >= CLOSED_THRESHOLD && lastClosed > lastHere;
  }

  function nextClosure(record, vote, now) {
    if (vote !== "closed" && vote !== "here") {
      return null;
    }
    var current = record && typeof record === "object" ? record : null;
    var next = {
      closed: current ? (Number(current.closed) || 0) : 0,
      here: current ? (Number(current.here) || 0) : 0,
      lastClosedAt: current ? (Number(current.lastClosedAt) || 0) : 0,
      lastHereAt: current ? (Number(current.lastHereAt) || 0) : 0
    };
    if (vote === "closed") {
      if (next.closed >= 1000000) {
        return null;
      }
      next.closed += 1;
      next.lastClosedAt = now;
    } else {
      if (next.here >= 1000000) {
        return null;
      }
      next.here += 1;
      next.lastHereAt = now;
    }
    return next;
  }

  function nextCleanliness(record, rating) {
    rating = Number(rating);
    if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4 && rating !== 5) {
      return null;
    }
    if (record == null) {
      return { sum: rating, count: 1 };
    }
    var sum = Number(record.sum);
    var count = Number(record.count);
    if (!isFinite(sum) || !isFinite(count) || count < 1 || count >= 1000000) {
      return null;
    }
    return { sum: sum + rating, count: count + 1 };
  }

  function cleanlinessLabel(record) {
    if (!record) {
      return "";
    }
    var count = Number(record.count);
    var sum = Number(record.sum);
    if (!isFinite(count) || !isFinite(sum) || count < 3) {
      return "";
    }
    var noun = count === 1 ? "rating" : "ratings";
    return (sum / count).toFixed(1) + " clean, " + count + " " + noun;
  }

  function savedSnapshot(place) {
    place = place || {};
    return {
      id: String(place.id == null ? "" : place.id),
      name: clean(place.name) || "Public restroom",
      street: clean(place.street),
      city: clean(place.city),
      state: clean(place.state),
      latitude: Number(place.latitude),
      longitude: Number(place.longitude),
      accessible: place.accessible === true,
      unisex: place.unisex === true,
      changing_table: place.changing_table === true,
      driver_friendly: place.driver_friendly === true,
      comment: clean(place.comment),
      directions: clean(place.directions),
      source: place.source || ""
    };
  }

  function toggleSaved(list, place) {
    var snapshot = savedSnapshot(place);
    var id = snapshot.id;
    var next = [];
    var removed = false;
    (list || []).forEach(function (item) {
      if (!item) {
        return;
      }
      if (String(item.id) === id) {
        removed = true;
        return;
      }
      next.push(item);
    });
    if (!removed && id) {
      next.push(snapshot);
    }
    return { saved: !removed && !!id, list: next };
  }

  function sortPlaces(places) {
    return (places || []).slice().sort(function (a, b) {
      var closedA = a && a.reportedClosed ? 1 : 0;
      var closedB = b && b.reportedClosed ? 1 : 0;
      if (closedA !== closedB) {
        return closedA - closedB;
      }
      var distanceA = Number(a && a.distanceMiles);
      var distanceB = Number(b && b.distanceMiles);
      if (!isFinite(distanceA)) {
        distanceA = Infinity;
      }
      if (!isFinite(distanceB)) {
        distanceB = Infinity;
      }
      return distanceA - distanceB;
    });
  }

  return {
    NAME_MAX: NAME_MAX,
    ADDRESS_MAX: ADDRESS_MAX,
    NOTES_MAX: NOTES_MAX,
    ADD_WAIT_MS: ADD_WAIT_MS,
    CLOSED_THRESHOLD: CLOSED_THRESHOLD,
    clean: clean,
    hasLink: hasLink,
    recordKey: recordKey,
    restroomError: restroomError,
    restroomRecord: restroomRecord,
    addWaitError: addWaitError,
    encodeGeohash: encodeGeohash,
    decodeGeohash: decodeGeohash,
    geohashCellsAround: geohashCellsAround,
    isReportedClosed: isReportedClosed,
    nextClosure: nextClosure,
    nextCleanliness: nextCleanliness,
    cleanlinessLabel: cleanlinessLabel,
    savedSnapshot: savedSnapshot,
    toggleSaved: toggleSaved,
    sortPlaces: sortPlaces
  };
});
