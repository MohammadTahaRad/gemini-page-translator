/* Shared pure helpers for Gemini Page Translator.
   Loaded in the service worker (importScripts), popup, options and content
   script; also require()-able from Node for unit tests. */
(function (root) {
  "use strict";

  var DEFAULT_MODEL = "gemini-2.5-flash";
  var DEFAULT_TARGET_LANG = "fa";

  /* Terms that must stay exactly as written in technical documentation.
     "TiDB Self-Managed" is a product name, not "self-managed" to translate;
     Next.js/React vocabulary (route, component, props...) is used as-is
     worldwide, including in Persian docs. */
  var DEFAULT_GLOSSARY_TERMS = [
    "TiDB", "TiDB Self-Managed", "TiDB Cloud", "TiKV", "Placement Driver",
    "Next.js", "React", "React Server Components", "Server Components",
    "Client Components", "route", "routing", "router", "component",
    "components", "props", "state", "hook", "hooks", "server", "client",
    "API", "endpoint", "middleware", "framework", "runtime", "deployment",
    "deploy", "commit", "branch", "repository", "pull request", "issue",
    "token", "prompt", "model", "database", "query", "schema", "cluster",
    "node", "pod", "container", "Docker", "Kubernetes", "TypeScript",
    "JavaScript", "Node.js", "npm", "build", "bundle", "cache", "caching",
    "rendering", "hydration", "streaming", "layout", "metadata", "fetch",
    "request", "response", "header", "cookie", "session", "authentication",
    "authorization", "webhook", "payload", "JSON", "HTML", "CSS", "SQL",
    "index", "shard", "replica", "backup", "restore", "migration",
    "environment variable", "CLI", "SDK", "library", "package", "plugin",
    "extension", "dashboard", "console", "terminal", "localhost", "domain",
    "hosting", "serverless", "frontend", "backend", "full-stack", "DevOps",
    "CI/CD", "open source", "Gemini", "ChatGPT", "GitHub", "Google Cloud",
    "AWS", "Azure", "Linux", "Windows", "macOS", "Chrome", "browser"
  ];

  var RTL_LANGS = { fa: true, ar: true, he: true, ur: true };

  function isRtlLang(lang) {
    return !!RTL_LANGS[String(lang || "").toLowerCase().split("-")[0]];
  }

  /* Glossary editor format, one entry per line:
       TiDB Self-Managed            -> keep exactly as written
       deployment = استقرار         -> always translate this way
     Blank lines and lines starting with # are ignored. */
  function parseGlossary(text) {
    var keep = [];
    var map = {};
    var seenKeep = {};
    String(text || "").split(/\r?\n/).forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === "#") return;
      var eq = trimmed.indexOf("=");
      if (eq > 0) {
        var term = trimmed.slice(0, eq).trim();
        var preferred = trimmed.slice(eq + 1).trim();
        if (term && preferred) map[term] = preferred;
      } else if (!seenKeep[trimmed.toLowerCase()]) {
        // Duplicate keep lines (any casing) add nothing; keep the first.
        seenKeep[trimmed.toLowerCase()] = true;
        keep.push(trimmed);
      }
    });
    // A term with a preferred translation must not also be keep-as-is;
    // the explicit mapping wins over a bare keep line.
    var mapped = {};
    Object.keys(map).forEach(function (t) { mapped[t.toLowerCase()] = true; });
    keep = keep.filter(function (t) { return !mapped[t.toLowerCase()]; });
    return { keep: keep, map: map };
  }

  function defaultGlossaryText() {
    return DEFAULT_GLOSSARY_TERMS.join("\n");
  }

  /* Split segments [{id, text}] into batches bounded by count and chars. */
  function buildBatches(segments, maxCount, maxChars) {
    maxCount = maxCount || 40;
    maxChars = maxChars || 6000;
    var batches = [];
    var current = [];
    var chars = 0;
    (segments || []).forEach(function (seg) {
      var len = (seg.text || "").length;
      if (current.length && (current.length >= maxCount || chars + len > maxChars)) {
        batches.push(current);
        current = [];
        chars = 0;
      }
      current.push(seg);
      chars += len;
    });
    if (current.length) batches.push(current);
    return batches;
  }

  /* Parse JSON from a model reply, tolerating prose around the JSON value
     (models sometimes add "Here is the translation:" before the array).
     Falls back to the first {...} or [...] substring; throws if none parses. */
  function parseJsonLoose(raw) {
    try { return JSON.parse(raw); } catch (firstError) {
      var starts = [];
      for (var i = 0; i < raw.length; i++) {
        if (raw[i] === "[" || raw[i] === "{") starts.push(i);
      }
      for (var s = 0; s < starts.length; s++) {
        var close = raw[starts[s]] === "[" ? "]" : "}";
        var end = raw.lastIndexOf(close);
        if (end <= starts[s]) continue;
        try { return JSON.parse(raw.slice(starts[s], end + 1)); } catch (e) { /* try next */ }
      }
      throw firstError;
    }
  }

  /* Parse the model's reply into an array of exactly `expected` strings.
     Accepts a bare JSON array, {"translations": [...]}, a fenced block, or
     JSON wrapped in explanatory prose.
     Throws on invalid JSON or wrong count so the caller can retry smaller. */
  function parseTranslationResponse(text, expected) {
    var raw = String(text || "").trim();
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    var data = parseJsonLoose(raw);
    var arr = null;
    if (Array.isArray(data)) arr = data;
    else if (data && Array.isArray(data.translations)) arr = data.translations;
    else if (data && Array.isArray(data.items)) arr = data.items;
    if (!arr) throw new Error("Model reply is not a JSON array");
    if (arr.length !== expected) {
      throw new Error("Model returned " + arr.length + " items, expected " + expected);
    }
    // Models sometimes return {"id": n, "text": ...} items out of order.
    // When every item carries an integer id forming a full 0-based or
    // 1-based permutation, restore the original order by id.
    var ids = arr.map(function (item) {
      return item && Number.isInteger(item.id) ? item.id : null;
    });
    if (ids.every(function (id) { return id !== null; })) {
      var base = ids.indexOf(0) !== -1 ? 0 : 1;
      var seen = {};
      var isPermutation = ids.every(function (id) {
        var slot = id - base;
        if (slot < 0 || slot >= arr.length || seen[slot]) return false;
        seen[slot] = true;
        return true;
      });
      if (isPermutation) {
        arr = arr.slice().sort(function (a, b) { return a.id - b.id; });
      }
    }
    return arr.map(function (item) {
      if (typeof item === "string") return item;
      if (item && typeof item.text === "string") return item.text;
      if (item && typeof item.translation === "string") return item.translation;
      throw new Error("Model returned a non-string translation item");
    });
  }

  /* Small stable hash (FNV-1a) for cache keys. Not cryptographic. */
  function hashString(str) {
    var h = 0x811c9dc5;
    var s = String(str || "");
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  /* Decide whether a text node is worth translating. Skips numbers,
     URLs, emails and code-like fragments. */
  function shouldTranslateText(text) {
    var t = String(text || "").trim();
    if (t.length < 2) return false;
    if (!/\p{L}/u.test(t)) return false;               // no letters at all
    if (/^(https?:\/\/|www\.)\S+$/i.test(t)) return false; // bare URL
    if (/^\S+@\S+\.\S+$/.test(t)) return false;        // bare email
    var letters = (t.match(/\p{L}/gu) || []).length;
    if (letters / t.length < 0.35) return false;       // mostly symbols/numbers
    if (/[{}<>=;]/.test(t) && /[()[\]]/.test(t) && letters / t.length < 0.6) {
      return false;                                     // code-like fragment
    }
    return true;
  }

  /* Preserve the original leading/trailing whitespace around a translation. */
  function withOriginalWhitespace(original, translated) {
    var lead = (String(original).match(/^\s*/) || [""])[0];
    var trail = (String(original).match(/\s*$/) || [""])[0];
    return lead + String(translated).trim() + trail;
  }

  /* Parse the model's auto-detected page terms: a JSON array of strings
     (or {"terms": [...]}). Sanitizes, dedupes case-insensitively, caps. */
  function parseDetectedTerms(text, maxTerms) {
    maxTerms = maxTerms || 60;
    var raw = String(text || "").trim()
      .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    var data;
    try { data = parseJsonLoose(raw); } catch (e) { return []; }
    var arr = Array.isArray(data) ? data
      : (data && Array.isArray(data.terms) ? data.terms : []);
    var seen = {}, out = [];
    arr.forEach(function (item) {
      var term = String(item && item.term ? item.term : item || "").trim();
      if (!term || term.length > 60 || term.split(/\s+/).length > 5) return;
      if (!/\p{L}/u.test(term)) return;
      var key = term.toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      if (out.length < maxTerms) out.push(term);
    });
    return out;
  }

  /* Merge auto-detected terms into a keep-list, skipping ones already
     covered by the user's glossary (keep or mapped). */
  function mergeDetectedTerms(glossary, detected) {
    var covered = {};
    (glossary.keep || []).forEach(function (t) { covered[t.toLowerCase()] = true; });
    Object.keys(glossary.map || {}).forEach(function (t) { covered[t.toLowerCase()] = true; });
    return (detected || []).filter(function (t) { return !covered[t.toLowerCase()]; });
  }


  /* User-visible attributes worth translating alongside page text:
     search-box placeholders, tooltips, screen-reader labels and image alt
     text are part of what the reader sees, so they translate too — while
     form values, names, ids and other machine-facing attributes never do. */
  var TRANSLATABLE_ATTRIBUTES = ["placeholder", "title", "aria-label", "alt"];

  function shouldTranslateAttribute(tagName, attrName, value, inputType) {
    var tag = String(tagName || "").toUpperCase();
    var attr = String(attrName || "").toLowerCase();
    var type = String(inputType || "").toLowerCase();
    if (TRANSLATABLE_ATTRIBUTES.indexOf(attr) === -1) return false;
    if (!shouldTranslateText(value)) return false;
    if (attr === "placeholder") {
      if (tag !== "INPUT" && tag !== "TEXTAREA") return false;
      if (type === "hidden" || type === "password") return false;
    }
    if (attr === "alt") {
      if (tag === "IMG" || tag === "AREA") return true;
      return tag === "INPUT" && type === "image";
    }
    return true; // title / aria-label on any element
  }

  var api = {
    DEFAULT_MODEL: DEFAULT_MODEL,
    DEFAULT_TARGET_LANG: DEFAULT_TARGET_LANG,
    DEFAULT_GLOSSARY_TERMS: DEFAULT_GLOSSARY_TERMS,
    isRtlLang: isRtlLang,
    parseGlossary: parseGlossary,
    defaultGlossaryText: defaultGlossaryText,
    buildBatches: buildBatches,
    parseTranslationResponse: parseTranslationResponse,
    hashString: hashString,
    shouldTranslateText: shouldTranslateText,
    withOriginalWhitespace: withOriginalWhitespace,
    parseDetectedTerms: parseDetectedTerms,
    mergeDetectedTerms: mergeDetectedTerms,
    TRANSLATABLE_ATTRIBUTES: TRANSLATABLE_ATTRIBUTES,
    shouldTranslateAttribute: shouldTranslateAttribute
  };

  root.GPT = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : this);
