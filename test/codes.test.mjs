import assert from "node:assert/strict";
import test from "node:test";
import codes from "../js/codes.js";

const now = Date.parse("2026-12-08T12:00:00Z");

test("accepts a keypad code and the short notes", () => {
  assert.equal(codes.textError("2580#"), "");
  assert.equal(codes.textError(" Ask staff "), "");
  assert.equal(codes.textError("On the receipt"), "");
  assert.equal(codes.textError(""), "Add a short code or note.");
  assert.equal(codes.textError("   "), "Add a short code or note.");
  assert.match(codes.textError("https://example.com"), /No links/);
  assert.match(codes.textError("www.example.com"), /No links/);
  assert.match(codes.textError("see example.com/path"), /No links/);
  assert.match(codes.textError("x".repeat(61)), /60/);
  assert.equal(codes.nameError("Ada"), "");
  assert.match(codes.nameError("  "), /name/);
});

test("a new code starts without votes and a vote moves one counter", () => {
  const created = codes.newCode(" 2580 ", " Ada ", now);
  assert.deepEqual(created, {
    text: "2580",
    name: "Ada",
    updatedAt: now,
    works: 0,
    fails: 0,
    lastWorkAt: 0,
    lastFailAt: 0,
  });
  const worked = codes.votedCode(created, "works", now + 1000);
  assert.equal(worked.works, 1);
  assert.equal(worked.lastWorkAt, now + 1000);
  assert.equal(worked.text, "2580");
  const failed = codes.votedCode(worked, "didnt_work", now + 2000);
  assert.equal(failed.fails, 1);
  assert.equal(failed.works, 1);
  assert.equal(failed.lastFailAt, now + 2000);
  assert.equal(codes.votedCode(created, "other", now), null);
});

test("recent failures with no newer confirmation look stale", () => {
  const fresh = codes.newCode("2580", "Ada", now - 1000);
  assert.equal(codes.isStale(fresh, now), false);
  const failed = codes.votedCode(fresh, "didnt_work", now - 60 * 1000);
  assert.equal(codes.isStale(failed, now), true);
  const recovered = codes.votedCode(failed, "works", now - 1000);
  assert.equal(codes.isStale(recovered, now), false);
  const oldFailure = {
    ...failed,
    lastFailAt: now - 20 * 24 * 60 * 60 * 1000,
  };
  assert.equal(codes.isStale(oldFailure, now), false);
});

test("relative time stays short", () => {
  assert.equal(codes.relativeTime(now - 1000, now), "just now");
  assert.equal(codes.relativeTime(now - 5 * 60 * 1000, now), "5 minutes ago");
  assert.equal(codes.relativeTime(now - 3 * 60 * 60 * 1000, now), "3 hours ago");
  assert.equal(codes.relativeTime(now - 26 * 60 * 60 * 1000, now), "yesterday");
  assert.equal(codes.relativeTime(now - 4 * 24 * 60 * 60 * 1000, now), "4 days ago");
});
