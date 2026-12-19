import assert from "node:assert/strict";
import test from "node:test";
import votes from "../js/votes.js";

const now = Date.parse("2026-12-19T12:00:00Z");
const restroom = "refuge-42";
const reviewId = "-Nexistingreview00001";

test("the first helpful vote starts at 1 and later votes add 1", () => {
  assert.deepEqual(votes.nextRecord(null), { count: 1 });
  assert.deepEqual(votes.nextRecord({ count: 1 }), { count: 2 });
  assert.deepEqual(votes.nextRecord({ count: 4 }), { count: 5 });
  assert.equal(votes.countOf(null), 0);
  assert.equal(votes.countOf({ count: 3 }), 3);
  assert.equal(votes.countOf({ count: "nope" }), 0);
});

test("a vote stops at the same ceiling the database rules use", () => {
  assert.equal(votes.nextRecord({ count: votes.MAX_COUNT }), null);
  assert.equal(votes.nextRecord({ count: votes.MAX_COUNT - 1 }).count, votes.MAX_COUNT);
  assert.equal(votes.nextRecord({ count: -1 }), null);
});

test("one device can vote once, and a second vote has to wait", () => {
  const store = {};
  assert.equal(votes.voteError(store, restroom, reviewId, now, 0), "");
  store[votes.key(restroom, reviewId)] = now;
  assert.match(
    votes.voteError(store, restroom, reviewId, now + 10000, now),
    /already marked/
  );
  assert.match(
    votes.voteError({}, restroom, reviewId, now + 500, now),
    /Wait a moment/
  );
  assert.equal(
    votes.voteError({}, restroom, "-Nother", now + votes.WAIT_MS, now),
    ""
  );
  assert.match(votes.voteError({}, restroom, "bad/id", now, 0), /can't be voted/);
  assert.match(votes.voteError({}, restroom, "", now, 0), /can't be voted/);
});
