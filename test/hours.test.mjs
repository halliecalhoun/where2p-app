import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import hours from "../js/hours.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const require = createRequire(import.meta.url);
globalThis.opening_hours = require("opening_hours");
globalThis.tzlookup = require("tz-lookup");

const seattleMondayEvening = new Date("2026-12-08T03:25:00Z");

const urara = {
  id: 40166,
  name: "Urara",
  city: "Seattle",
  latitude: 47.6099386,
  longitude: -122.3420899,
  accessible: false,
  unisex: true,
  changing_table: false
};

const aquarium = {
  id: 54836,
  name: "Seattle Aquarium",
  city: "Seattle",
  latitude: 47.6080722,
  longitude: -122.3430053,
  accessible: true,
  unisex: false,
  changing_table: true
};

const generic = {
  id: 9,
  name: "Public restroom",
  city: "Seattle",
  latitude: 47.60808,
  longitude: -122.34301,
  accessible: true,
  unisex: true,
  changing_table: false
};

const elements = [
  {
    id: "n/1",
    lat: 47.6099229,
    lng: -122.3420255,
    name: "Urara",
    opening_hours: "Mo,We-Su 11:00-20:00",
    amenity: "restaurant"
  },
  {
    id: "n/2",
    lat: 47.6108072,
    lng: -122.342558,
    name: "Le Pichet",
    opening_hours: "Mo 17:00-21:00",
    amenity: "restaurant"
  },
  {
    id: "n/3",
    lat: 47.60809,
    lng: -122.34302,
    name: "",
    opening_hours: "Mo-Su 10:00-19:00",
    amenity: "toilets"
  },
  {
    id: "n/4",
    lat: 47.6081,
    lng: -122.34302,
    name: "Seattle Aquarium",
    opening_hours: "24/7",
    amenity: "aquarium"
  },
  {
    id: "n/5",
    lat: 47.60995,
    lng: -122.3421,
    name: "Bacco Cafe",
    opening_hours: "Mo-Su 07:00-15:00",
    amenity: "restaurant"
  }
];

test("matches a restroom to the same OpenStreetMap name nearby", () => {
  const matched = hours.attachHours([urara, aquarium], elements);
  assert.equal(matched[0].openingHours, "Mo,We-Su 11:00-20:00");
  assert.equal(matched[0].hoursMatchName, "Urara");
  assert.equal(matched[1].openingHours, "24/7");
  assert.equal(matched[1].hoursMatchName, "Seattle Aquarium");
});

test("does not borrow hours from a different business", () => {
  const cafe = Object.assign({}, urara, { id: 2, name: "Totem Smokehouse" });
  const matched = hours.attachHours([cafe], elements);
  assert.equal(matched[0].openingHours, "");
});

test("matches a shortened business name and ignores a generic cafe token", () => {
  const bacco = Object.assign({}, urara, {
    name: "Bacco Cafe/ Chan Seattle",
    latitude: 47.6100512,
    longitude: -122.3413869
  });
  const nearBacco = elements.concat({
    id: "n/6",
    lat: 47.6100512,
    lng: -122.34139,
    name: "Bacco Cafe",
    opening_hours: "Mo-Su 07:00-15:00",
    amenity: "restaurant"
  });
  const matched = hours.attachHours([bacco], nearBacco);
  assert.equal(matched[0].hoursMatchName, "Bacco Cafe");

  const onlyCafe = Object.assign({}, urara, { name: "Cafe" });
  const wrong = hours.attachHours([onlyCafe], elements);
  assert.equal(wrong[0].openingHours, "");
});

test("a generic restroom uses a nearby toilet and not the business beside it", () => {
  const matched = hours.attachHours([generic], elements);
  assert.equal(matched[0].openingHours, "Mo-Su 10:00-19:00");
  assert.equal(matched[0].hoursMatchName, "");
});

test("describes open and closed in the restroom's time zone", () => {
  assert.equal(hours.timeZone(47.61, -122.34), "America/Los_Angeles");
  const open = hours.describe("Mo,We-Su 11:00-20:00", seattleMondayEvening, 47.61, -122.34);
  assert.equal(open.state, "open");
  assert.match(open.summary, /^Open now · until 8:00 PM$/);

  const closed = hours.describe("Mo-Su 10:00-19:00", seattleMondayEvening, 47.61, -122.34);
  assert.equal(closed.state, "closed");
  assert.match(closed.summary, /^Closed · opens Tue 10:00 AM$/);

  const always = hours.describe("24/7", seattleMondayEvening, 47.61, -122.34);
  assert.equal(always.state, "open");
  assert.equal(always.summary, "Open 24 hours");
});

test("unknown, missing, and unreadable hours stay unknown", () => {
  assert.equal(hours.describe("unknown", seattleMondayEvening, 47.61, -122.34).state, "unknown");
  assert.equal(hours.describe("", seattleMondayEvening, 47.61, -122.34).summary, "Hours unknown");
  assert.equal(hours.describe(null, seattleMondayEvening, 47.61, -122.34).state, "pending");
  assert.equal(hours.describe("not a real rule !!!", seattleMondayEvening, 47.61, -122.34).state, "unknown");
  assert.equal(hours.describe("off", seattleMondayEvening, 47.61, -122.34).state, "closed");
});

test("Open now keeps unknown hours unless hide unknown is on", () => {
  const places = hours.attachHours([urara, aquarium, generic], elements);
  places.push({
    id: 10,
    name: "Somewhere",
    latitude: 47.62,
    longitude: -122.35,
    accessible: true,
    unisex: true,
    changing_table: true,
    openingHours: ""
  });
  const when = seattleMondayEvening;
  const openNow = places.filter((place) => hours.matchesFilters(place, { open_now: true }, when));
  const ids = openNow.map((place) => place.id).sort((a, b) => a - b);
  assert.deepEqual(ids, [10, 40166, 54836]);

  const confirmed = places.filter((place) => hours.matchesFilters(place, {
    open_now: true,
    hide_unknown: true
  }, when)).map((place) => place.id).sort((a, b) => a - b);
  assert.deepEqual(confirmed, [40166, 54836]);

  const accessible = places.filter((place) => hours.matchesFilters(place, { accessible: true }, when));
  assert.ok(accessible.every((place) => place.accessible));
  assert.equal(accessible.some((place) => place.id === urara.id), false);
});

test("empty copy explains filters and a directory miss differently", () => {
  assert.match(hours.emptyMessage("you", {}), /No restrooms found near you/);
  assert.match(hours.emptyMessage("Seattle", { accessible: true, unisex: true }), /accessible, gender-neutral/);
  assert.match(hours.emptyMessage("Seattle", { open_now: true, hide_unknown: true }), /confirmed open/);
  assert.match(hours.countText(2, 2, "you"), /^2 restrooms near you$/);
  assert.match(hours.countText(1, 4, "Seattle"), /^1 of 4 restrooms near Seattle$/);
});

const fallback = "https://overpass-api.de/api/interpreter";

function assertRegion(lat, lng, region) {
  assert.deepEqual(hours.endpointsFor(lat, lng), [
    "https://ovp.dresel.systems/" + region + "/interpreter",
    fallback
  ]);
}

test("picks a continental Overpass extract, then the public fallback", () => {
  assertRegion(47.6, -122.3, "api-na");
  assertRegion(32.7978, -117.2548, "api-na");
  assertRegion(48.8, 2.3, "api");
  assertRegion(-33.8, 151.2, "api-oc");
  assertRegion(-23.5, -46.6, "api-sa");
  assertRegion(1.3, 103.8, "api-as");
  assertRegion(-1.3, 36.8, "api-af");
  assertRegion(19.4, -99.1, "api-na");
  assert.ok(hours.CLIENT_TIMEOUT_MS > hours.SERVER_TIMEOUT * 1000);
  assert.ok(hours.CLIENT_TIMEOUT_MS >= 25000);
});

test("the Overpass query is one bbox for opening hours", () => {
  const query = hours.buildOverpassQuery([urara, aquarium, generic]);
  assert.match(query, /\[timeout:25\]/);
  assert.equal(query.includes("name~"), false);
  assert.equal(query.includes("around:"), false);
  assert.equal((query.match(/\["opening_hours"\]/g) || []).length, 1);
  const box = query.match(/\["opening_hours"\]\(([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\)/);
  assert.ok(box);
  const south = Number(box[1]);
  const west = Number(box[2]);
  const north = Number(box[3]);
  const east = Number(box[4]);
  assert.ok(south < north);
  assert.ok(west < east);
  for (const place of [urara, aquarium, generic]) {
    assert.ok(place.latitude > south && place.latitude < north);
    assert.ok(place.longitude > west && place.longitude < east);
  }
  const edge = Math.max(urara.latitude, aquarium.latitude, generic.latitude) + (250 / 111320);
  assert.ok(edge < north);
  assert.equal(hours.buildOverpassQuery([]), "");
  assert.equal(hours.buildOverpassQuery([{ name: "No coordinates" }]), "");
});

test("way elements use their center", () => {
  const parsed = hours.osmElementsFromOverpass({
    elements: [
      {
        type: "way",
        id: 42,
        center: { lat: 47.6, lon: -122.3 },
        tags: { name: "Library", opening_hours: "Mo-Fr 09:00-17:00", amenity: "library" }
      },
      {
        type: "node",
        id: 42,
        lat: 47.6,
        lon: -122.3,
        tags: { name: "Library", opening_hours: "Mo-Fr 09:00-17:00" }
      },
      { type: "node", id: 7, lat: 1, lon: 2, tags: { name: "No hours" } }
    ]
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].lat, 47.6);
  assert.equal(parsed[0].opening_hours, "Mo-Fr 09:00-17:00");
});

test("a runtime error or timeout remark is a failed Overpass response", () => {
  const timedOut = JSON.parse(readFileSync(join(root, "test/fixtures/overpass-runtime-error.json"), "utf8"));
  assert.equal(hours.overpassFailed(timedOut), true);
  assert.equal(hours.overpassOk(timedOut), false);
  assert.match(timedOut.remark, /runtime error/);
  assert.match(timedOut.remark, /timed out/);
  assert.equal(hours.overpassOk({ elements: [] }), true);
  assert.equal(hours.overpassFailed({ elements: [], remark: "runtime error: Query timed out" }), true);
  assert.equal(hours.overpassOk({ error: "banned" }), false);
  assert.equal(hours.hoursCacheable([]), false);
  assert.equal(hours.hoursCacheable(null), false);
  assert.equal(hours.hoursCacheable([{ id: "n/1" }]), true);
});

test("same name or brand within 250m matches, and a different business does not", () => {
  const origin = { ...urara, name: "Better Buzz Coffee", latitude: 32.79503, longitude: -117.25436 };
  const metersNorth = (meters) => origin.latitude + meters / 111320;
  const same = {
    id: "n/near",
    lat: metersNorth(200),
    lng: origin.longitude,
    name: "Cafe counter",
    brand: "Better Buzz Coffee",
    opening_hours: "Mo-Su 05:00-21:00",
    amenity: "cafe"
  };
  const neighbor = {
    id: "n/other",
    lat: metersNorth(20),
    lng: origin.longitude,
    name: "Taco Bell",
    brand: "Taco Bell",
    opening_hours: "Mo-Su 08:00-24:00",
    amenity: "fast_food"
  };
  const far = {
    id: "n/far",
    lat: metersNorth(400),
    lng: origin.longitude,
    name: "Better Buzz Coffee",
    brand: "Better Buzz Coffee",
    opening_hours: "Mo-Su 06:00-18:00",
    amenity: "cafe"
  };
  const matched = hours.attachHours([origin], [neighbor, far, same]);
  assert.equal(matched[0].openingHours, "Mo-Su 05:00-21:00");
  assert.equal(matched[0].hoursMatchName, "Cafe counter");

  const onlyFar = hours.attachHours([origin], [neighbor, far]);
  assert.equal(onlyFar[0].openingHours, "");

  const exactFar = {
    ...far,
    lat: metersNorth(260),
    name: "Better Buzz Coffee"
  };
  assert.equal(hours.attachHours([origin], [exactFar])[0].openingHours, "");
  const exactNear = { ...exactFar, lat: metersNorth(240) };
  assert.equal(hours.attachHours([origin], [neighbor, exactNear])[0].hoursMatchName, "Better Buzz Coffee");
});

test("Pacific Beach fixtures match only the same store", () => {
  const places = JSON.parse(readFileSync(join(root, "test/fixtures/refuge-pacific-beach.json"), "utf8"));
  const overpass = JSON.parse(readFileSync(join(root, "test/fixtures/overpass-pacific-beach.json"), "utf8"));
  assert.equal(places.length, 20);
  assert.equal(hours.overpassOk(overpass), true);
  const elements = hours.osmElementsFromOverpass(overpass);
  const matched = hours.attachHours(places, elements);
  const withHours = matched.filter((place) => place.openingHours);
  assert.equal(withHours.length, 1);
  assert.equal(withHours[0].name, "Plant Power Fast Food");
  assert.equal(withHours[0].hoursMatchName, "Plant Power");
  assert.equal(withHours[0].openingHours, "Mo-Su 07:00-22:00");
  assert.equal(matched.find((place) => place.name === "Better Buzz Coffee").openingHours, "");
  assert.ok(matched.filter((place) => place.name === "Starbucks").every((place) => place.openingHours === ""));
  assert.equal(matched.find((place) => place.name === "Public Restroom").openingHours, "");

  const query = hours.buildOverpassQuery(places);
  assert.equal((query.match(/\["opening_hours"\]/g) || []).length, 1);
  assert.equal(query.includes("name~"), false);
});

test("real Refuge JSON does not turn false or missing amenities into true", () => {
  const places = JSON.parse(readFileSync(join(root, "test/fixtures/refuge-pacific-beach.json"), "utf8"));
  assert.ok(places.some((place) => place.accessible === false));
  assert.ok(places.some((place) => place.unisex === false));
  assert.ok(places.some((place) => place.changing_table === false));
  for (const place of places) {
    const flags = hours.amenityFlags(place);
    assert.equal(flags.accessible, place.accessible === true);
    assert.equal(flags.unisex, place.unisex === true);
    assert.equal(flags.changing_table, place.changing_table === true);
    assert.deepEqual(hours.amenityLabels(place), [
      flags.accessible ? "Accessible" : "",
      flags.unisex ? "All-gender" : "",
      flags.changing_table ? "Changing table" : ""
    ].filter(Boolean));
  }

  const pannikin = places.find((place) => place.id === 62749);
  assert.equal(pannikin.name, "Pannikin Coffee");
  assert.deepEqual(hours.amenityFlags(pannikin), {
    accessible: false,
    unisex: false,
    changing_table: false
  });
  assert.deepEqual(hours.amenityLabels(pannikin), []);
  assert.equal(hours.matchesFilters(pannikin, { accessible: true }), false);
  assert.equal(hours.matchesFilters(pannikin, { unisex: true }), false);
  assert.equal(hours.matchesFilters(pannikin, { changing_table: true }), false);

  const church = places.find((place) => place.id === 55945);
  assert.deepEqual(hours.amenityFlags(church), {
    accessible: true,
    unisex: false,
    changing_table: true
  });
  assert.deepEqual(hours.amenityLabels(church), ["Accessible", "Changing table"]);
  assert.equal(hours.matchesFilters(church, { unisex: true }), false);
  assert.equal(hours.matchesFilters(church, { accessible: true, changing_table: true }), true);

  const blank = { name: "Cached listing", latitude: 32.8, longitude: -117.25 };
  assert.deepEqual(hours.amenityFlags(blank), {
    accessible: false,
    unisex: false,
    changing_table: false
  });
  assert.equal(hours.matchesFilters(blank, { accessible: true }), false);
  assert.equal(hours.matchesFilters(blank, { unisex: true }), false);
  assert.equal(hours.matchesFilters(blank, { changing_table: true }), false);

  const junk = { accessible: "false", unisex: "true", changing_table: 1 };
  assert.deepEqual(hours.amenityFlags(junk), {
    accessible: false,
    unisex: false,
    changing_table: false
  });
  assert.equal(hours.matchesFilters(junk, { accessible: true, unisex: true, changing_table: true }), false);
});

test("Google hours are primary when the name and location match", () => {
  assert.equal(hours.placesApiKey({ places: { apiKey: "" } }), "");
  assert.equal(hours.placesApiKey({ places: { apiKey: "YOUR_KEY" } }), "");
  assert.equal(hours.placesApiKey({}), "");
  assert.equal(hours.PLACES_FIELD_MASK, "places.displayName,places.location,places.regularOpeningHours,places.currentOpeningHours");
  assert.equal(hours.PLACES_CACHE_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(hours.placesCacheFresh(1_000, 1_000 + hours.PLACES_CACHE_MS - 1), true);
  assert.equal(hours.placesCacheFresh(1_000, 1_000 + hours.PLACES_CACHE_MS), false);
  assert.equal(hours.shouldQueryPlaces({ name: "Public restroom", latitude: 32.7, longitude: -117.2 }), false);
  assert.equal(hours.shouldQueryPlaces({ name: "Plant Power", latitude: 32.75, longitude: -117.24 }), true);

  assert.equal(hours.googleHoursToOsm({
    periods: [{ open: { day: 1, hour: 9, minute: 0 }, close: { day: 1, hour: 17, minute: 30 } }],
  }), "Mo 09:00-17:30");
  assert.equal(hours.googleHoursToOsm({
    periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
  }), "24/7");
  assert.equal(hours.googleHoursToOsm({
    weekdayDescriptions: [
      "Sunday: Open 24 hours",
      "Monday: Open 24 hours",
      "Tuesday: Open 24 hours",
      "Wednesday: Open 24 hours",
      "Thursday: Open 24 hours",
      "Friday: Open 24 hours",
      "Saturday: Open 24 hours",
    ],
  }), "24/7");

  const place = { name: "Plant Power Fast Food", latitude: 32.750188, longitude: -117.243223 };
  const body = hours.placesSearchBody(place);
  assert.equal(body.textQuery, "Plant Power Fast Food");
  assert.equal(body.pageSize, 5);
  assert.equal(body.locationBias.circle.radius, hours.NAMED_RADIUS);
  const matched = hours.matchGooglePlace(place, {
    places: [
      {
        displayName: { text: "Taco Bell" },
        location: { latitude: 32.7502, longitude: -117.2432 },
        regularOpeningHours: {
          periods: [{ open: { day: 1, hour: 8, minute: 0 }, close: { day: 1, hour: 22, minute: 0 } }],
        },
      },
      {
        displayName: { text: "Plant Power" },
        location: { latitude: 32.75019, longitude: -117.24322 },
        currentOpeningHours: {
          openNow: true,
          periods: [{ open: { day: 0, hour: 7, minute: 0 }, close: { day: 0, hour: 22, minute: 0 } }],
          weekdayDescriptions: ["Sunday: 7:00 AM – 10:00 PM"],
        },
      },
    ],
  });
  assert.equal(matched.hoursSource, "google");
  assert.equal(matched.hoursMatchName, "Plant Power");
  assert.equal(matched.openingHours, "Su 07:00-22:00");
  assert.equal(matched.googleOpenNow, true);
  assert.match(matched.hoursDetail, /Sunday/);

  const far = hours.matchGooglePlace(place, {
    places: [{
      displayName: { text: "Plant Power" },
      location: { latitude: 32.76, longitude: -117.243223 },
      regularOpeningHours: { periods: [{ open: { day: 1, hour: 9, minute: 0 }, close: { day: 1, hour: 17, minute: 0 } }] },
    }],
  });
  assert.equal(far, null);

  const kept = hours.attachHours([{
    ...place,
    openingHours: "Su 07:00-22:00",
    hoursSource: "google",
    hoursMatchName: "Plant Power",
  }], elements);
  assert.equal(kept[0].hoursSource, "google");
  assert.equal(kept[0].openingHours, "Su 07:00-22:00");
});

test("driver-friendly places come from toilets at fuel stops and 24/7 places", () => {
  const query = hours.buildDriverQuery([urara, aquarium]);
  assert.match(query, /amenity"="fuel"/);
  assert.match(query, /amenity"="truck_stop"/);
  assert.match(query, /highway"="services"/);
  assert.match(query, /opening_hours"="24\/7"/);
  assert.match(query, /toilets"="yes"/);
  assert.equal(query.includes("name~"), false);
  assert.equal(hours.buildDriverQuery([]), "");

  const parsed = hours.driverPlacesFromOverpass({
    elements: [
      {
        type: "node",
        id: 9,
        lat: 32.8,
        lon: -117.2,
        tags: { name: "Travel Center", amenity: "fuel", toilets: "yes", opening_hours: "24/7", "addr:street": "Main St" },
      },
      {
        type: "node",
        id: 10,
        lat: 32.81,
        lon: -117.21,
        tags: { name: "Cafe", amenity: "cafe", opening_hours: "Mo-Su 08:00-20:00" },
      },
      {
        type: "way",
        id: 11,
        center: { lat: 32.82, lon: -117.22 },
        tags: { name: "Night Market", opening_hours: "24/7", amenity: "toilets", "toilets:wheelchair": "yes" },
      },
    ],
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, "osm-node-9");
  assert.equal(parsed[0].driver_friendly, true);
  assert.equal(parsed[0].openingHours, "24/7");
  assert.equal(parsed[0].hoursSource, "osm");
  assert.equal(parsed[1].accessible, true);
  assert.equal(parsed[1].id, "osm-way-11");

  const merged = hours.mergeExtraPlaces(
    [{ id: 1, name: "Travel Center", latitude: 32.8001, longitude: -117.2001, openingHours: "" }],
    parsed
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].driver_friendly, true);
  assert.equal(merged[0].openingHours, "24/7");
  assert.equal(merged.find((place) => place.id === "osm-way-11").name, "Night Market");
  assert.equal(hours.matchesFilters(merged[0], { driver_friendly: true }), true);
  assert.equal(hours.matchesFilters({ name: "Cafe", driver_friendly: false }, { driver_friendly: true }), false);
  assert.match(hours.emptyMessage("San Diego", { driver_friendly: true }), /driver friendly/);
  assert.match(hours.emptyMessage("you", { saved: true }), /saved restrooms/);
});

test("vendored browser builds match the installed libraries", () => {
  function sha(path) {
    return createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
  }
  assert.equal(
    sha("js/vendor/opening_hours.js"),
    sha("node_modules/opening_hours/build/opening_hours.js")
  );
  assert.equal(sha("js/vendor/suncalc.js"), sha("node_modules/suncalc/suncalc.cjs"));
  assert.equal(sha("js/vendor/tz-lookup.js"), sha("node_modules/tz-lookup/tz.js"));

  const context = { console: console };
  context.globalThis = context;
  context.window = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(readFileSync(join(root, "js/vendor/suncalc.js"), "utf8"), context);
  vm.runInContext(readFileSync(join(root, "js/vendor/opening_hours.js"), "utf8"), context);
  vm.runInContext(readFileSync(join(root, "js/vendor/tz-lookup.js"), "utf8"), context);
  assert.equal(typeof context.opening_hours, "function");
  assert.equal(typeof context.SunCalc.getTimes, "function");
  assert.equal(context.tzlookup(30.27, -97.74), "America/Chicago");
  const oh = new context.opening_hours("Mo-Fr 09:00-17:00");
  assert.equal(typeof oh.getState(new Date(2026, 11, 8, 12, 0, 0)), "boolean");
});
