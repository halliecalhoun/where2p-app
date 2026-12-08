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

test("picks a continental Overpass extract from the search point", () => {
  assert.deepEqual(hours.endpointsFor(47.6, -122.3), ["https://ovp.dresel.systems/api-na/interpreter"]);
  assert.deepEqual(hours.endpointsFor(48.8, 2.3), ["https://ovp.dresel.systems/api/interpreter"]);
  assert.deepEqual(hours.endpointsFor(-33.8, 151.2), ["https://ovp.dresel.systems/api-oc/interpreter"]);
  assert.deepEqual(hours.endpointsFor(-23.5, -46.6), ["https://ovp.dresel.systems/api-sa/interpreter"]);
  assert.deepEqual(hours.endpointsFor(1.3, 103.8), ["https://ovp.dresel.systems/api-as/interpreter"]);
  assert.deepEqual(hours.endpointsFor(-1.3, 36.8), ["https://ovp.dresel.systems/api-af/interpreter"]);
  assert.deepEqual(hours.endpointsFor(19.4, -99.1), ["https://ovp.dresel.systems/api-na/interpreter"]);
});

test("the Overpass query is one small request per search", () => {
  const query = hours.buildOverpassQuery([urara, aquarium, generic]);
  assert.match(query, /\[timeout:12\]/);
  assert.match(query, /name"~"urara"/);
  assert.match(query, /name"~"aquarium"/);
  assert.equal(query.includes("around:5000"), false);
  assert.equal(query.includes("around:" + hours.NAME_RADIUS), true);
  const toilets = query.split('amenity"="toilets"').length - 1;
  assert.equal(toilets, 3);
  assert.equal(hours.buildOverpassQuery([]), "");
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
