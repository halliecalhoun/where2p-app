import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import { get, push, ref, remove, set, update } from "firebase/database";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";

// js/app.js writes reviews with push() under "refuge-" + the restroom id.
// The payload is exactly { name, rating, review }. rating is the <select>
// value, a string ("0.5" … "5" in half-star steps), not a number. The form
// slices name to 80 characters and review to 1000, and it refuses either
// when empty after trim. There is no timestamp and no restroom id field.
//
// A report is a separate push() under "reports" with restroomId (the
// refuge- key), reviewId, createdAt (a number), and an optional reason
// of at most 200 characters. Reports are not readable.

const RATINGS = ["0.5", "1", "1.5", "2", "2.5", "3", "3.5", "4", "4.5", "5"];
const RESTROOM = "refuge-42";
const EXISTING = `${RESTROOM}/-Nexistingreview00001`;

const validReview = {
  name: "Ada",
  rating: "4.5",
  review: "Clean, open, and easy to find.",
};

let testEnv;
let anon;

function database() {
  return anon.database();
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "demo-where2p",
    database: {
      rules: readFileSync(new URL("../database.rules.json", import.meta.url), "utf8"),
    },
  });
  anon = testEnv.unauthenticatedContext();
});

after(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearDatabase();
});

async function seedExistingReview() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await set(ref(context.database(), EXISTING), validReview);
  });
}

describe("Realtime Database review rules", () => {
  it("allows a public read of the refuge path the app loads", async () => {
    await seedExistingReview();
    const snapshot = await assertSucceeds(get(ref(database(), RESTROOM)));
    assert.deepEqual(snapshot.child("-Nexistingreview00001").val(), validReview);
    await assertSucceeds(get(ref(database(), "refuge-100")));
  });

  it("rejects reads of the root and of paths the app does not use", async () => {
    await seedExistingReview();
    await assertFails(get(ref(database(), "/")));
    await assertFails(get(ref(database(), "reviews")));
    await assertFails(get(ref(database(), "refuge-")));
  });

  it("allows creating a new review with the fields the app writes", async () => {
    for (const rating of RATINGS) {
      const review = { name: "Ada", rating, review: "Worth the stop." };
      const created = push(ref(database(), RESTROOM));
      await assertSucceeds(set(created, review));
    }

    const atMax = {
      name: "n".repeat(80),
      rating: "5",
      review: "r".repeat(1000),
    };
    await assertSucceeds(set(push(ref(database(), "refuge-12_3")), atMax));
    await assertSucceeds(set(push(ref(database(), RESTROOM)), {
      name: "Ada Lovelace",
      rating: "5",
      review: "First line.\nSecond line.",
    }));
  });

  it("rejects overwriting an existing review", async () => {
    await seedExistingReview();
    const replacement = { ...validReview, review: "Replaced." };
    await assertFails(set(ref(database(), EXISTING), replacement));
    await assertFails(update(ref(database(), EXISTING), { review: "Replaced." }));
    await assertFails(set(ref(database(), RESTROOM), { "-Nbrandnewreview000001": validReview }));
  });

  it("rejects deleting an existing review", async () => {
    await seedExistingReview();
    await assertFails(remove(ref(database(), EXISTING)));
    await assertFails(update(ref(database(), RESTROOM), { "-Nexistingreview00001": null }));
    await assertFails(remove(ref(database(), RESTROOM)));
  });

  it("rejects a new review with an extra field", async () => {
    await assertFails(set(push(ref(database(), RESTROOM)), {
      ...validReview,
      timestamp: Date.now(),
    }));
    await assertFails(set(push(ref(database(), RESTROOM)), {
      ...validReview,
      restroomId: "42",
    }));
  });

  it("rejects values the form does not write", async () => {
    const created = () => push(ref(database(), RESTROOM));
    await assertFails(set(created(), { ...validReview, rating: 5 }));
    await assertFails(set(created(), { ...validReview, rating: "6" }));
    await assertFails(set(created(), { ...validReview, rating: "1.0" }));
    await assertFails(set(created(), { ...validReview, name: "" }));
    await assertFails(set(created(), { ...validReview, name: "   " }));
    await assertFails(set(created(), { ...validReview, name: "n".repeat(81) }));
    await assertFails(set(created(), { ...validReview, review: "" }));
    await assertFails(set(created(), { ...validReview, review: "r".repeat(1001) }));
    await assertFails(set(created(), { name: "Ada", rating: "5" }));
    await assertFails(set(push(ref(database(), "other-42")), validReview));
  });
});

const validReport = {
  restroomId: "refuge-42",
  reviewId: "-Nexistingreview00001",
  createdAt: 1730000000000,
  reason: "Spam",
};

describe("Realtime Database report rules", () => {
  it("allows creating a report and rejects reading it", async () => {
    const created = push(ref(database(), "reports"));
    await assertSucceeds(set(created, validReport));
    await assertSucceeds(set(push(ref(database(), "reports")), {
      restroomId: "refuge-42",
      reviewId: "-Nabc",
      createdAt: 1730000000000,
    }));
    await assertSucceeds(set(push(ref(database(), "reports")), {
      ...validReport,
      reason: "r".repeat(200),
    }));
    await assertFails(get(ref(database(), "reports")));
    await assertFails(get(created));
    await assertFails(get(ref(database(), "/")));
  });

  it("rejects updates, deletes, extra fields, and values the app does not write", async () => {
    const path = "reports/-Nreport000000000001";
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await set(ref(context.database(), path), validReport);
    });
    await assertFails(get(ref(database(), path)));
    await assertFails(set(ref(database(), path), { ...validReport, reason: "Changed" }));
    await assertFails(update(ref(database(), path), { reason: "Changed" }));
    await assertFails(remove(ref(database(), path)));
    await assertFails(remove(ref(database(), "reports")));
    await assertFails(set(ref(database(), "reports"), { "-Nbrandnewreport000001": validReport }));
    const created = () => push(ref(database(), "reports"));
    await assertFails(set(created(), { ...validReport, email: "a@b.c" }));
    await assertFails(set(created(), { ...validReport, reason: "x".repeat(201) }));
    await assertFails(set(created(), { ...validReport, createdAt: "173" }));
    await assertFails(set(created(), { ...validReport, restroomId: "42" }));
    await assertFails(set(created(), { ...validReport, restroomId: "" }));
    await assertFails(set(created(), { ...validReport, reviewId: "" }));
    await assertFails(set(created(), { restroomId: "refuge-42", reviewId: "-Nabc" }));
    await assertFails(set(created(), validReview));
    await assertFails(set(push(ref(database(), RESTROOM)), validReport));
  });

  it("accepts a door-code report through the same create-only path", async () => {
    await assertSucceeds(set(push(ref(database(), "reports")), {
      restroomId: "refuge-42",
      reviewId: "door-code",
      createdAt: 1730000000000,
      reason: "Wrong code",
    }));
  });
});

const validCode = {
  text: "2580",
  name: "Ada",
  updatedAt: 1730000000000,
  works: 0,
  fails: 0,
  lastWorkAt: 0,
  lastFailAt: 0,
};

describe("Realtime Database door code rules", () => {
  it("allows a read of one restroom code and rejects listing every code", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await set(ref(context.database(), "codes/refuge-42"), validCode);
    });
    const snapshot = await assertSucceeds(get(ref(database(), "codes/refuge-42")));
    assert.equal(snapshot.child("text").val(), "2580");
    await assertFails(get(ref(database(), "codes")));
    await assertFails(get(ref(database(), "/")));
    await assertSucceeds(get(ref(database(), "codes/refuge-100")));
    await assertFails(get(ref(database(), "codes/other-42")));
  });

  it("allows creating a code and replacing it with the counters reset", async () => {
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), validCode));
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "Ask staff",
      updatedAt: validCode.updatedAt + 1,
    }));
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "On the receipt",
      name: "n".repeat(80),
      updatedAt: validCode.updatedAt + 2,
    }));
  });

  it("rejects bad text, extra fields, deletes, and a create that starts with votes", async () => {
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "https://example.com",
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "www.example.com",
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "x".repeat(61),
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "   ",
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      note: "extra",
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      works: 1,
    }));
    await assertFails(set(ref(database(), "codes/other-42"), validCode));
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), validCode));
    await assertFails(remove(ref(database(), "codes/refuge-42")));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "9999",
      updatedAt: validCode.updatedAt,
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "9999",
      updatedAt: validCode.updatedAt + 5,
      works: 3,
    }));
  });

  it("allows one works or didn't-work step and rejects a jump", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await set(ref(context.database(), "codes/refuge-42"), validCode);
    });
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      works: 1,
      lastWorkAt: validCode.updatedAt + 10,
    }));
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      works: 1,
      lastWorkAt: validCode.updatedAt + 10,
      fails: 1,
      lastFailAt: validCode.updatedAt + 20,
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      works: 4,
      fails: 1,
      lastWorkAt: validCode.updatedAt + 10,
      lastFailAt: validCode.updatedAt + 20,
    }));
    await assertFails(set(ref(database(), "codes/refuge-42"), {
      ...validCode,
      text: "changed",
      works: 2,
      fails: 1,
      lastWorkAt: validCode.updatedAt + 30,
      lastFailAt: validCode.updatedAt + 20,
    }));
  });
});

const HELPFUL = "helpful/refuge-42/-Nexistingreview00001";

describe("Realtime Database helpful vote rules", () => {
  it("allows a first helpful vote of 1 and later votes that add 1", async () => {
    await assertSucceeds(set(ref(database(), HELPFUL), { count: 1 }));
    await assertSucceeds(set(ref(database(), HELPFUL), { count: 2 }));
    await assertSucceeds(update(ref(database(), HELPFUL), { count: 3 }));
    const snapshot = await assertSucceeds(get(ref(database(), "helpful/refuge-42")));
    assert.equal(snapshot.child("-Nexistingreview00001").child("count").val(), 3);
    await assertSucceeds(get(ref(database(), "helpful/refuge-100")));
  });

  it("rejects listing votes, the root, jumps, deletes, extra fields, and a non-refuge path", async () => {
    await assertFails(get(ref(database(), "helpful")));
    await assertFails(get(ref(database(), "/")));
    await assertFails(set(ref(database(), "helpful/other-42/-Nabc"), { count: 1 }));
    await assertFails(set(ref(database(), HELPFUL), { count: 0 }));
    await assertFails(set(ref(database(), HELPFUL), { count: 2 }));
    await assertFails(set(ref(database(), HELPFUL), { count: "1" }));
    await assertSucceeds(set(ref(database(), HELPFUL), { count: 1 }));
    await assertFails(set(ref(database(), HELPFUL), { count: 1 }));
    await assertFails(set(ref(database(), HELPFUL), { count: 3 }));
    await assertFails(set(ref(database(), HELPFUL), { count: 2, name: "Ada" }));
    await assertFails(remove(ref(database(), HELPFUL)));
    await assertFails(set(ref(database(), "helpful/refuge-42"), {
      "-Nexistingreview00001": { count: 1 },
    }));
    await assertFails(set(ref(database(), HELPFUL), { count: 1000001 }));
  });

  it("still lets a review be created without a helpful field", async () => {
    await assertSucceeds(set(push(ref(database(), RESTROOM)), validReview));
    await assertFails(set(push(ref(database(), RESTROOM)), {
      ...validReview,
      helpful: 1,
    }));
  });
});

const historyCode = {
  text: "2580",
  name: "Ada",
  createdAt: 1730000000000,
  works: 0,
  fails: 0,
  lastWorkAt: 0,
  lastFailAt: 0,
};

describe("Realtime Database code history rules", () => {
  it("creates a code and lets one vote add exactly 1", async () => {
    const path = "codeHistory/refuge-42/-Ncode0000000000001";
    await assertSucceeds(set(ref(database(), path), historyCode));
    await assertSucceeds(set(ref(database(), path), {
      ...historyCode,
      works: 1,
      lastWorkAt: historyCode.createdAt + 10,
    }));
    await assertSucceeds(set(ref(database(), path), {
      ...historyCode,
      works: 1,
      lastWorkAt: historyCode.createdAt + 10,
      fails: 1,
      lastFailAt: historyCode.createdAt + 20,
    }));
    const snapshot = await assertSucceeds(get(ref(database(), "codeHistory/refuge-42")));
    assert.equal(snapshot.child("-Ncode0000000000001").child("text").val(), "2580");
    await assertFails(get(ref(database(), "codeHistory")));
    await assertSucceeds(set(ref(database(), "codeHistory/user-Nabc1234567890/-Ncode2"), {
      ...historyCode,
      text: "#4321",
    }));
  });

  it("rejects replacing text, deletes, jumps, links, and a non refuge or user path", async () => {
    const path = "codeHistory/refuge-42/-Ncode0000000000001";
    await assertSucceeds(set(ref(database(), path), historyCode));
    await assertFails(set(ref(database(), path), {
      ...historyCode,
      text: "9999",
    }));
    await assertFails(remove(ref(database(), path)));
    await assertFails(set(ref(database(), path), {
      ...historyCode,
      works: 2,
      lastWorkAt: historyCode.createdAt + 5,
    }));
    await assertFails(set(ref(database(), path), {
      ...historyCode,
      text: "https://example.com",
    }));
    await assertFails(set(ref(database(), "codeHistory/other-42/-Ncode"), historyCode));
    await assertFails(set(ref(database(), path), { ...historyCode, note: "extra" }));
    await assertFails(get(ref(database(), "/")));
  });

  it("still allows the legacy single code path", async () => {
    await assertSucceeds(set(ref(database(), "codes/refuge-42"), validCode));
    await assertFails(set(ref(database(), "codes/user-Nabc1234567890"), validCode));
  });
});

const userRestroom = {
  name: "Library restroom",
  address: "820 E St",
  notes: "Downstairs",
  latitude: 32.7157,
  longitude: -117.1611,
  createdAt: 1730000000000,
  accessible: true,
  unisex: true,
  changing_table: false,
  driver_friendly: true,
};

describe("Realtime Database community restroom rules", () => {
  const path = "userRestrooms/9q5cs/user-Nlibrary0001";

  it("creates a restroom and rejects updates, deletes, links, and bad coordinates", async () => {
    await assertSucceeds(set(ref(database(), path), userRestroom));
    const snapshot = await assertSucceeds(get(ref(database(), "userRestrooms/9q5cs")));
    assert.equal(snapshot.child("user-Nlibrary0001").child("name").val(), "Library restroom");
    await assertFails(get(ref(database(), "userRestrooms")));
    await assertFails(set(ref(database(), path), { ...userRestroom, name: "Changed" }));
    await assertFails(remove(ref(database(), path)));
    await assertFails(set(ref(database(), "userRestrooms/9q5cs/user-Nother00001"), {
      ...userRestroom,
      name: "https://example.com",
    }));
    await assertFails(set(ref(database(), "userRestrooms/9q5cs/user-Nother00002"), {
      ...userRestroom,
      latitude: 120,
    }));
    await assertFails(set(ref(database(), "userRestrooms/9q5cs/user-Nother00003"), {
      ...userRestroom,
      notes: "www.example.com",
    }));
    await assertFails(set(ref(database(), "userRestrooms/9q5cs/refuge-42"), userRestroom));
    await assertFails(set(ref(database(), "userRestrooms/BAD!!/user-Nother00004"), userRestroom));
    await assertFails(set(ref(database(), "user-Nlibrary0001"), userRestroom));
    await assertFails(get(ref(database(), "user-Nlibrary0001")));
  });

  it("stores reviews, helpful votes, and reports on the user prefix only", async () => {
    const reviewPath = "userReviews/user-Nlibrary0001";
    await assertSucceeds(set(push(ref(database(), reviewPath)), validReview));
    await assertFails(set(push(ref(database(), reviewPath)), { ...validReview, timestamp: 1 }));
    await assertFails(set(ref(database(), "user-Nlibrary0001"), { "-Nreview": validReview }));
    await assertSucceeds(set(ref(database(), "userHelpful/user-Nlibrary0001/-Nreview1"), { count: 1 }));
    await assertSucceeds(set(ref(database(), "userHelpful/user-Nlibrary0001/-Nreview1"), { count: 2 }));
    await assertFails(set(ref(database(), "userHelpful/refuge-42/-Nreview1"), { count: 1 }));
    await assertFails(set(ref(database(), "helpful/user-Nlibrary0001/-Nreview1"), { count: 1 }));
    await assertSucceeds(set(push(ref(database(), "userReports")), {
      restroomId: "user-Nlibrary0001",
      reviewId: "door-code",
      createdAt: 1730000000000,
    }));
    await assertFails(set(push(ref(database(), "reports")), {
      restroomId: "user-Nlibrary0001",
      reviewId: "door-code",
      createdAt: 1730000000000,
    }));
    await assertFails(get(ref(database(), "userReports")));
  });
});

describe("Realtime Database closure, cleanliness, and easy parking rules", () => {
  it("counts closed and still-here votes by exactly 1", async () => {
    const path = "closures/refuge-42";
    await assertSucceeds(set(ref(database(), path), {
      closed: 1,
      here: 0,
      lastClosedAt: 1730000000000,
      lastHereAt: 0,
    }));
    await assertSucceeds(set(ref(database(), path), {
      closed: 2,
      here: 0,
      lastClosedAt: 1730000001000,
      lastHereAt: 0,
    }));
    await assertSucceeds(set(ref(database(), path), {
      closed: 2,
      here: 1,
      lastClosedAt: 1730000001000,
      lastHereAt: 1730000002000,
    }));
    await assertFails(set(ref(database(), path), {
      closed: 4,
      here: 1,
      lastClosedAt: 1730000003000,
      lastHereAt: 1730000002000,
    }));
    await assertFails(remove(ref(database(), path)));
    await assertFails(get(ref(database(), "closures")));
    await assertSucceeds(set(ref(database(), "closures/user-Nlibrary0001"), {
      closed: 0,
      here: 1,
      lastClosedAt: 0,
      lastHereAt: 1730000000000,
    }));
    await assertFails(set(ref(database(), "closures/other-42"), {
      closed: 1,
      here: 0,
      lastClosedAt: 1730000000000,
      lastHereAt: 0,
    }));
  });

  it("stores a cleanliness sum that grows by one rating at a time", async () => {
    const path = "cleanliness/refuge-42";
    await assertSucceeds(set(ref(database(), path), { sum: 5, count: 1 }));
    await assertSucceeds(set(ref(database(), path), { sum: 9, count: 2 }));
    await assertFails(set(ref(database(), path), { sum: 15, count: 3 }));
    await assertFails(set(ref(database(), path), { sum: 9, count: 2, name: "Ada" }));
    await assertFails(set(ref(database(), "cleanliness/refuge-42"), { sum: 0, count: 1 }));
    await assertFails(remove(ref(database(), path)));
    await assertFails(get(ref(database(), "cleanliness")));
    const snapshot = await assertSucceeds(get(ref(database(), path)));
    assert.equal(snapshot.child("count").val(), 2);
  });

  it("lets easy parking start at 1 and then add 1", async () => {
    const path = "easyParking/refuge-42";
    await assertSucceeds(set(ref(database(), path), { count: 1 }));
    await assertSucceeds(set(ref(database(), path), { count: 2 }));
    await assertFails(set(ref(database(), path), { count: 4 }));
    await assertFails(set(ref(database(), path), { count: 2, note: "wide" }));
    await assertFails(remove(ref(database(), path)));
    await assertFails(get(ref(database(), "easyParking")));
    await assertSucceeds(set(ref(database(), "easyParking/user-Nlibrary0001"), { count: 1 }));
  });
});
