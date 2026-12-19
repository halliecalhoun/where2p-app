import assert from "node:assert/strict";
import test from "node:test";
import community from "../js/community.js";

const now = Date.parse("2026-12-19T18:00:00Z");

test("a community restroom keeps the fields the rules allow", () => {
  assert.equal(community.restroomError({ name: "  " }), "Add a name.");
  assert.match(community.restroomError({ name: "https://example.com", latitude: 1, longitude: 2 }), /name/);
  assert.match(community.restroomError({ name: "Park", address: "www.example.com", latitude: 1, longitude: 2 }), /address/);
  assert.match(community.restroomError({ name: "Park", notes: "see http://x.test", latitude: 1, longitude: 2 }), /notes/);
  assert.match(community.restroomError({ name: "Park" }), /Pin/);
  assert.match(community.restroomError({ name: "Park", latitude: 91, longitude: 0 }), /Pin/);
  assert.equal(community.restroomError({
    name: "Library restroom",
    address: "820 E St",
    notes: "Downstairs",
    latitude: 32.7157,
    longitude: -117.1611,
  }), "");

  const record = community.restroomRecord({
    name: " Library restroom ",
    address: "820 E St",
    notes: "",
    latitude: 32.715738,
    longitude: -117.161087,
    accessible: true,
    unisex: false,
    changing_table: true,
    driver_friendly: true,
  }, now);
  assert.equal(record.name, "Library restroom");
  assert.equal(record.address, "820 E St");
  assert.equal(record.notes, undefined);
  assert.equal(record.latitude, 32.715738);
  assert.equal(record.longitude, -117.161087);
  assert.equal(record.accessible, true);
  assert.equal(record.unisex, false);
  assert.equal(record.changing_table, true);
  assert.equal(record.driver_friendly, true);
  assert.equal(record.createdAt, now);
  assert.match(community.addWaitError(now, now + 1000), /Wait/);
  assert.equal(community.addWaitError(now, now + community.ADD_WAIT_MS), "");
});

test("record keys keep the refuge prefix and a separate user prefix", () => {
  assert.equal(community.recordKey(42), "refuge-42");
  assert.equal(community.recordKey("refuge-42"), "refuge-42");
  assert.equal(community.recordKey("user-Nabc"), "user-Nabc");
  assert.equal(community.recordKey("osm-node-9"), "refuge-osm-node-9");
});

test("geohash cells cover the search point", () => {
  const hash = community.encodeGeohash(32.7157, -117.1611, 5);
  assert.equal(hash.length, 5);
  assert.match(hash, /^[0123456789bcdefghjkmnpqrstuvwxyz]+$/);
  const box = community.decodeGeohash(hash);
  assert.ok(32.7157 >= box.minLat && 32.7157 <= box.maxLat);
  assert.ok(-117.1611 >= box.minLng && -117.1611 <= box.maxLng);
  const cells = community.geohashCellsAround(32.7157, -117.1611, 5);
  assert.ok(cells.includes(hash));
  assert.ok(cells.length >= 9);
  assert.equal(community.encodeGeohash(32.7157, -117.1611, 5), hash);
});

test("three closed reports with no newer still-here mark a place closed", () => {
  let record = null;
  record = community.nextClosure(record, "closed", now);
  assert.equal(community.isReportedClosed(record), false);
  record = community.nextClosure(record, "closed", now + 1);
  record = community.nextClosure(record, "closed", now + 2);
  assert.equal(record.closed, 3);
  assert.equal(community.isReportedClosed(record), true);
  record = community.nextClosure(record, "here", now + 3);
  assert.equal(community.isReportedClosed(record), false);
  record = community.nextClosure(record, "closed", now + 4);
  assert.equal(community.isReportedClosed(record), true);
  assert.equal(community.nextClosure(record, "other", now), null);

  const sorted = community.sortPlaces([
    { id: 1, distanceMiles: 0.2, reportedClosed: true },
    { id: 2, distanceMiles: 0.4, reportedClosed: false },
    { id: 3, distanceMiles: 0.1, reportedClosed: false },
  ]);
  assert.deepEqual(sorted.map((place) => place.id), [3, 2, 1]);
});

test("cleanliness averages only after three ratings and steps by one score", () => {
  assert.equal(community.nextCleanliness(null, 0), null);
  assert.equal(community.nextCleanliness(null, 6), null);
  const first = community.nextCleanliness(null, 5);
  assert.deepEqual(first, { sum: 5, count: 1 });
  assert.equal(community.cleanlinessLabel(first), "");
  const second = community.nextCleanliness(first, 4);
  const third = community.nextCleanliness(second, 4);
  assert.equal(third.count, 3);
  assert.equal(third.sum, 13);
  assert.equal(community.cleanlinessLabel(third), "4.3 clean, 3 ratings");
  assert.equal(community.nextCleanliness({ sum: 5, count: community.MAX_COUNT || 1000000 }, 1), null);
});

test("a heart toggles a saved snapshot on this device", () => {
  const place = {
    id: 42,
    name: " Library ",
    street: "820 E St",
    city: "San Diego",
    state: "CA",
    latitude: 32.7,
    longitude: -117.1,
    accessible: true,
    unisex: false,
    driver_friendly: true,
    comment: "Downstairs",
    source: "community",
  };
  const saved = community.toggleSaved([], place);
  assert.equal(saved.saved, true);
  assert.equal(saved.list.length, 1);
  assert.equal(saved.list[0].name, "Library");
  assert.equal(saved.list[0].driver_friendly, true);
  assert.equal(saved.list[0].accessible, true);
  const removed = community.toggleSaved(saved.list, place);
  assert.equal(removed.saved, false);
  assert.deepEqual(removed.list, []);
});
