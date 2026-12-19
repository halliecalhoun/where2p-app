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

test("history keeps several codes and a confirmed one stays on top", () => {
  const created = codes.newHistory(" 2580# ", " Ada ", now);
  assert.deepEqual(created, {
    text: "2580#",
    name: "Ada",
    createdAt: now,
    works: 0,
    fails: 0,
    lastWorkAt: 0,
    lastFailAt: 0,
  });
  const worked = codes.votedHistory(created, "works", now + 1000);
  assert.equal(worked.works, 1);
  assert.equal(worked.createdAt, now);
  assert.equal(codes.votedHistory(created, "nope", now), null);

  const confirmed = { id: "old", text: "1111", name: "Ada", createdAt: now - 5000, works: 5, fails: 1, lastWorkAt: now, lastFailAt: 0 };
  const newer = { id: "new", text: "2222", name: "Bea", createdAt: now, works: 1, fails: 0, lastWorkAt: now, lastFailAt: 0 };
  const ordered = codes.orderCodes([newer, confirmed]);
  assert.equal(ordered[0].text, "1111");
  assert.equal(ordered[0].label, "Confirmed by 5 people");
  assert.equal(ordered[1].text, "2222");
  assert.equal(ordered[1].label, "New, unconfirmed");

  const overtaken = codes.orderCodes([
    { ...confirmed, works: 3, fails: 4 },
    newer,
  ]);
  assert.equal(overtaken[0].text, "2222");

  const passed = codes.orderCodes([
    confirmed,
    { ...newer, works: 6, fails: 0 },
  ]);
  assert.equal(passed[0].text, "2222");
  assert.equal(passed[0].label, "Confirmed by 6 people");
  assert.equal(passed[1].label, "Confirmed by 5 people");

  const held = codes.orderCodes([
    confirmed,
    { ...newer, works: 4, fails: 0 },
  ]);
  assert.equal(held[0].text, "1111");
  assert.equal(held[1].label, "Confirmed by 4 people");
});

test("listing notes yield a door code and skip lookalikes", () => {
  assert.deepEqual(codes.codesFromNotes("The code is 1234"), ["1234"]);
  assert.deepEqual(codes.codesFromNotes("keypad #4321"), ["#4321"]);
  assert.deepEqual(codes.codesFromNotes("door code: 1357*"), ["1357*"]);
  assert.deepEqual(codes.codesFromNotes("Code for both is 45545."), ["45545"]);
  assert.deepEqual(codes.codesFromNotes("passcode: 0912"), ["0912"]);
  assert.deepEqual(codes.codesFromNotes("entry code 4455"), ["4455"]);
  assert.deepEqual(codes.codesFromNotes("Paying customers use 2480"), []);
  assert.deepEqual(codes.codesFromNotes("you have to ask for the bathroom code"), []);
  assert.deepEqual(codes.codesFromNotes("Call (619) 555-1234"), []);
  assert.deepEqual(codes.codesFromNotes("619-555-0199"), []);
  assert.deepEqual(codes.codesFromNotes("the code is 619-555-0199"), []);
  assert.deepEqual(codes.codesFromNotes("1234 Garnet Avenue, San Diego"), []);
  assert.deepEqual(codes.codesFromNotes("855 Garnet Ave."), []);
  assert.deepEqual(codes.codesFromNotes("code is 1234 Main Street"), []);
  assert.deepEqual(codes.codesFromNotes("opened in 1998 and renovated in 2024"), []);
  assert.deepEqual(codes.codesFromNotes("code is 2024"), []);
  assert.deepEqual(codes.codesFromNotes("Open 10:30-21:00"), []);
  assert.deepEqual(codes.codesFromNotes("until 9:00 AM"), []);
  assert.deepEqual(codes.codesFromNotes("zip code 92109"), []);
  assert.deepEqual(codes.codesFromNotes("area code 619"), []);
  assert.deepEqual(codes.codesFromNotes("suite 1234"), []);
  assert.deepEqual(codes.codesFromNotes("Scranton Rd. #101"), []);
  assert.deepEqual(codes.codesFromNotes("for 50 years"), []);
  assert.equal(codes.codeLabel({ text: "45545", works: 0, fails: 0, fromNotes: true }), "From listing notes, unconfirmed");
});

test("relative time stays short", () => {
  assert.equal(codes.relativeTime(now - 1000, now), "just now");
  assert.equal(codes.relativeTime(now - 5 * 60 * 1000, now), "5 minutes ago");
  assert.equal(codes.relativeTime(now - 3 * 60 * 60 * 1000, now), "3 hours ago");
  assert.equal(codes.relativeTime(now - 26 * 60 * 60 * 1000, now), "yesterday");
  assert.equal(codes.relativeTime(now - 4 * 24 * 60 * 60 * 1000, now), "4 days ago");
});
