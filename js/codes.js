(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.Where2PCodes = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var TEXT_MAX = 60;
  var NAME_MAX = 80;
  var REPORT_ID = "door-code";
  var STALE_MS = 14 * 24 * 60 * 60 * 1000;
  var SUBMIT_WAIT_MS = 30 * 1000;
  var TEXT_PATTERN = /^[A-Za-z0-9#*+,:' -]{1,60}$/;

  function clean(value) {
    return value == null ? "" : String(value).trim();
  }

  function textError(value) {
    var text = clean(value);
    if (!text) {
      return "Add a short code or note.";
    }
    if (text.length > TEXT_MAX) {
      return "Keep it to 60 characters.";
    }
    var lower = text.toLowerCase();
    if (lower.indexOf("http") !== -1 || lower.indexOf("www.") !== -1 || text.indexOf("://") !== -1 || !TEXT_PATTERN.test(text)) {
      return "Use letters, numbers, and a short note. No links.";
    }
    return "";
  }

  function nameError(value) {
    var name = clean(value);
    if (!name) {
      return "Add your name.";
    }
    if (name.length > NAME_MAX) {
      return "Keep your name to 80 characters.";
    }
    return "";
  }

  function newCode(text, name, now) {
    return {
      text: clean(text),
      name: clean(name).slice(0, NAME_MAX),
      updatedAt: now,
      works: 0,
      fails: 0,
      lastWorkAt: 0,
      lastFailAt: 0
    };
  }

  function votedCode(current, vote, now) {
    if (!current || (vote !== "works" && vote !== "didnt_work")) {
      return null;
    }
    var next = {
      text: current.text,
      name: current.name,
      updatedAt: current.updatedAt,
      works: current.works,
      fails: current.fails,
      lastWorkAt: current.lastWorkAt,
      lastFailAt: current.lastFailAt
    };
    if (vote === "works") {
      next.works = current.works + 1;
      next.lastWorkAt = now;
    } else {
      next.fails = current.fails + 1;
      next.lastFailAt = now;
    }
    return next;
  }

  function isStale(code, now) {
    if (!code || !(Number(code.fails) > 0)) {
      return false;
    }
    var failedAt = Number(code.lastFailAt) || 0;
    var workedAt = Number(code.lastWorkAt) || 0;
    if (!(failedAt > workedAt)) {
      return false;
    }
    return now >= failedAt && now - failedAt < STALE_MS;
  }

  function relativeTime(then, now) {
    var delta = now - Number(then);
    if (!isFinite(delta) || delta < 0) {
      return "";
    }
    if (delta < 45000) {
      return "just now";
    }
    var minutes = Math.round(delta / 60000);
    if (minutes < 60) {
      return minutes === 1 ? "1 minute ago" : minutes + " minutes ago";
    }
    var hours = Math.round(delta / 3600000);
    if (hours < 24) {
      return hours === 1 ? "1 hour ago" : hours + " hours ago";
    }
    var days = Math.round(delta / 86400000);
    if (days === 1) {
      return "yesterday";
    }
    if (days < 30) {
      return days + " days ago";
    }
    var months = Math.max(1, Math.round(days / 30));
    return months === 1 ? "1 month ago" : months + " months ago";
  }

  function hiddenKey(restroomKey, updatedAt) {
    return restroomKey + "/" + String(updatedAt);
  }

  return {
    TEXT_MAX: TEXT_MAX,
    NAME_MAX: NAME_MAX,
    REPORT_ID: REPORT_ID,
    SUBMIT_WAIT_MS: SUBMIT_WAIT_MS,
    textError: textError,
    nameError: nameError,
    newCode: newCode,
    votedCode: votedCode,
    isStale: isStale,
    relativeTime: relativeTime,
    hiddenKey: hiddenKey,
    clean: clean
  };
});
