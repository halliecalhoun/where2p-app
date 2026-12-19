(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.Where2PVotes = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var WAIT_MS = 2000;
  var MAX_COUNT = 1000000;
  var REVIEW_ID = /^[A-Za-z0-9_-]{1,128}$/;

  function key(restroomKey, reviewId) {
    return String(restroomKey || "") + "/" + String(reviewId || "");
  }

  function reviewIdOk(reviewId) {
    return REVIEW_ID.test(String(reviewId || ""));
  }

  function countOf(record) {
    if (record == null || record === "") {
      return 0;
    }
    var raw = typeof record === "object" ? record.count : record;
    var count = Number(raw);
    if (!isFinite(count) || count < 0) {
      return 0;
    }
    return count;
  }

  // A missing record becomes { count: 1 }. An existing record increases by 1.
  // The database rules allow only those two writes.
  function nextRecord(record) {
    if (record == null) {
      return { count: 1 };
    }
    var count = Number(record.count);
    if (!isFinite(count) || count < 0 || count >= MAX_COUNT) {
      return null;
    }
    return { count: count + 1 };
  }

  function voteError(votes, restroomKey, reviewId, now, lastAt) {
    if (!reviewIdOk(reviewId)) {
      return "That review can't be voted on.";
    }
    if (votes && Object.prototype.hasOwnProperty.call(votes, key(restroomKey, reviewId))) {
      return "You already marked this review helpful on this device.";
    }
    if (now - (Number(lastAt) || 0) < WAIT_MS) {
      return "Wait a moment before another helpful vote.";
    }
    return "";
  }

  return {
    WAIT_MS: WAIT_MS,
    MAX_COUNT: MAX_COUNT,
    key: key,
    reviewIdOk: reviewIdOk,
    countOf: countOf,
    nextRecord: nextRecord,
    voteError: voteError
  };
});
