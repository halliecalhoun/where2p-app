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

  function newHistory(text, name, now) {
    return {
      text: clean(text),
      name: clean(name).slice(0, NAME_MAX),
      createdAt: now,
      works: 0,
      fails: 0,
      lastWorkAt: 0,
      lastFailAt: 0
    };
  }

  function votedHistory(current, vote, now) {
    if (!current || (vote !== "works" && vote !== "didnt_work")) {
      return null;
    }
    var next = {
      text: current.text,
      name: current.name,
      createdAt: current.createdAt,
      works: current.works,
      fails: current.fails,
      lastWorkAt: current.lastWorkAt,
      lastFailAt: current.lastFailAt
    };
    if (vote === "works") {
      next.works = Number(current.works) + 1;
      next.lastWorkAt = now;
    } else {
      next.fails = Number(current.fails) + 1;
      next.lastFailAt = now;
    }
    return next;
  }

  function isConfirmed(code) {
    if (!code) {
      return false;
    }
    var works = Number(code.works) || 0;
    var fails = Number(code.fails) || 0;
    return works >= 3 && works > fails;
  }

  function isOvertaken(code) {
    return (Number(code && code.fails) || 0) > (Number(code && code.works) || 0);
  }

  function codeLabel(code) {
    if (!code) {
      return "";
    }
    if (code.fromNotes && !code.stored) {
      return "From listing notes, unconfirmed";
    }
    if (isConfirmed(code)) {
      var count = Number(code.works) || 0;
      return "Confirmed by " + count + (count === 1 ? " person" : " people");
    }
    return "New, unconfirmed";
  }

  function orderCodes(list) {
    var items = (list || []).filter(Boolean).map(function (code) {
      return Object.assign({}, code);
    });
    var featured = null;
    var confirmed = items.filter(isConfirmed);
    if (confirmed.length) {
      confirmed.sort(function (a, b) {
        var byWorks = (Number(b.works) || 0) - (Number(a.works) || 0);
        if (byWorks) {
          return byWorks;
        }
        return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
      });
      featured = confirmed[0];
      items.forEach(function (code) {
        if (code === featured || isOvertaken(code)) {
          return;
        }
        var newer = (Number(code.createdAt) || 0) > (Number(featured.createdAt) || 0);
        var moreWorks = (Number(code.works) || 0) > (Number(featured.works) || 0);
        if (newer && moreWorks) {
          featured = code;
        }
      });
    } else {
      var working = items.filter(function (code) {
        return !isOvertaken(code) && (Number(code.works) || 0) > 0;
      });
      if (working.length) {
        working.sort(function (a, b) {
          return (Number(b.works) || 0) - (Number(a.works) || 0);
        });
        featured = working[0];
      } else if (items.length) {
        var newest = items.slice().sort(function (a, b) {
          return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
        });
        featured = newest[0];
      }
    }
    var rest = items.filter(function (code) {
      return code !== featured;
    });
    rest.sort(function (a, b) {
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
    var ordered = featured ? [featured].concat(rest) : rest;
    return ordered.map(function (code) {
      var copy = Object.assign({}, code);
      copy.label = codeLabel(copy);
      return copy;
    });
  }

  function normalizeCodeText(value) {
    return clean(value).toLowerCase();
  }

  var STREET_AFTER = /^\s*(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place)\b/i;
  var STREET_AFTER_WORD = /^\s+\S+\s+(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place)\b/i;
  var CUE_BEFORE = /\b(?:zip|area|country|bar|dress|promo|error|status|postal|confirmation|order|tracking|reference|discount|coupon)\s*$/i;
  var CUE_RE = /(?:door\s*codes?|gate\s*codes?|entry\s*codes?|access\s*codes?|bathroom\s*codes?|restroom\s*codes?|keypad\s*codes?|passcodes?|keypads?|(?:^|[^A-Za-z])codes?)/gi;
  var CODE_TOKEN = /^\s*(?:(?:is|are|number|no\.?)\s+|[=:]\s*)?(?:[A-Za-z']+\s+){0,4}(#?\d{3,8}[*#]?)/i;

  function codesFromNotes(text) {
    var raw = String(text || "");
    var found = [];
    var seen = {};
    if (!raw.trim()) {
      return found;
    }
    var match;
    CUE_RE.lastIndex = 0;
    while ((match = CUE_RE.exec(raw))) {
      var cueStart = match.index;
      var before = raw.slice(Math.max(0, cueStart - 24), cueStart);
      if (CUE_BEFORE.test(before)) {
        continue;
      }
      var afterStart = cueStart + match[0].length;
      var after = raw.slice(afterStart, afterStart + 48);
      var token = CODE_TOKEN.exec(after);
      if (!token) {
        continue;
      }
      var value = token[1];
      var digits = value.replace(/\D/g, "");
      var decorated = /[#*]/.test(value);
      if (!decorated && /^(19|20)\d{2}$/.test(digits)) {
        continue;
      }
      var rest = after.slice(token[0].length);
      if (STREET_AFTER.test(rest) || STREET_AFTER_WORD.test(rest)) {
        continue;
      }
      if (/^\s*[-.]\s*\d/.test(rest)) {
        continue;
      }
      if (/^\s*(?:am|pm)\b/i.test(rest)) {
        continue;
      }
      var bridge = token[0].slice(0, token[0].length - value.length);
      if (/\b(?:near|room|suite|ste|unit|apt|apartment|floor|bldg|building)\b/i.test(bridge)) {
        continue;
      }
      var windowText = raw.slice(Math.max(0, cueStart - 24), afterStart + token[0].length + 12);
      if (/\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/.test(windowText)) {
        continue;
      }
      var key = value.toLowerCase();
      if (seen[key]) {
        continue;
      }
      seen[key] = true;
      found.push(value);
      if (found.length >= 3) {
        break;
      }
    }
    return found;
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
    clean: clean,
    newHistory: newHistory,
    votedHistory: votedHistory,
    isConfirmed: isConfirmed,
    codeLabel: codeLabel,
    orderCodes: orderCodes,
    normalizeCodeText: normalizeCodeText,
    codesFromNotes: codesFromNotes
  };
});
