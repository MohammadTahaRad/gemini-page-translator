/* Background service worker: settings, Gemini API calls, batching, cache.
   The API key lives only in chrome.storage.local and is sent only to
   generativelanguage.googleapis.com in the x-goog-api-key header. */
importScripts("lib.js");

var API_BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
var CACHE_KEY = "translationCache";
var CACHE_MAX_ENTRIES = 2000;
var jobs = {}; // tabId -> {running, done, total, status, error}

function getSettings() {
  return chrome.storage.local.get({
    apiKey: "",
    model: GPT.DEFAULT_MODEL,
    targetLang: GPT.DEFAULT_TARGET_LANG,
    glossaryText: GPT.defaultGlossaryText(),
    autoDetectTerms: true
  });
}

function setStatus(tabId, patch) {
  jobs[tabId] = Object.assign({}, jobs[tabId] || {}, patch);
  chrome.runtime.sendMessage({ type: "gpt-progress", tabId: tabId, job: jobs[tabId] })
    .catch(function () { /* popup closed */ });
  return jobs[tabId];
}

/* ---------- cache (chrome.storage.local, pruned) ---------- */

async function cacheGetMany(keys) {
  var stored = await chrome.storage.local.get(CACHE_KEY);
  var cache = stored[CACHE_KEY] || {};
  var hits = {};
  keys.forEach(function (k) { if (cache[k]) hits[k] = cache[k].t; });
  return hits;
}

async function cachePutMany(entries) {
  var stored = await chrome.storage.local.get(CACHE_KEY);
  var cache = stored[CACHE_KEY] || {};
  var now = Date.now();
  Object.keys(entries).forEach(function (k) { cache[k] = { t: entries[k], ts: now }; });
  var keys = Object.keys(cache);
  if (keys.length > CACHE_MAX_ENTRIES) {
    keys.sort(function (a, b) { return cache[a].ts - cache[b].ts; });
    keys.slice(0, keys.length - CACHE_MAX_ENTRIES).forEach(function (k) { delete cache[k]; });
  }
  var payload = {};
  payload[CACHE_KEY] = cache;
  await chrome.storage.local.set(payload);
}

function cacheKeyFor(url, lang, glossaryHash, text) {
  return GPT.hashString(url + "\n" + lang + "\n" + glossaryHash + "\n" + text);
}

/* ---------- Gemini ---------- */

function systemInstruction(settings, extraTerms) {
  var glossary = GPT.parseGlossary(settings.glossaryText);
  if (extraTerms && extraTerms.length) glossary.keep = glossary.keep.concat(extraTerms);
  var lines = [
    "You are a professional translator for technical documentation.",
    "Translate every input segment into the target language: " + settings.targetLang + ".",
    "Write natural, fluent, professional prose in the target language, the way real documentation in that language is written. Do not translate word by word.",
    "Keep the following terms EXACTLY as written, in their original spelling and capitalization, wherever they appear. They are product names or established technical terms used as-is worldwide; never translate or transliterate them:",
    glossary.keep.join(", ")
  ];
  var mapped = Object.keys(glossary.map);
  if (mapped.length) {
    lines.push("Always translate these terms exactly as specified:");
    mapped.forEach(function (term) {
      lines.push("- " + term + " => " + glossary.map[term]);
    });
  }
  lines.push(
    "Also keep unchanged: all other product and company names, code identifiers, file names, URLs, email addresses, numbers, units, and keyboard shortcuts.",
    "The user message is a JSON array of strings. Reply with ONLY a JSON array of translated strings, same length, same order, no explanations, no markdown fences."
  );
  return lines.join("\n");
}

async function callGemini(settings, texts, extraTerms) {
  var model = encodeURIComponent(settings.model.trim() || GPT.DEFAULT_MODEL);
  var response = await fetch(API_BASE + model + ":generateContent", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": settings.apiKey.trim()
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction(settings, extraTerms) }] },
      contents: [{ role: "user", parts: [{ text: JSON.stringify(texts) }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" }
    })
  });
  if (!response.ok) {
    var detail = "";
    try {
      var errBody = await response.json();
      detail = (errBody.error && errBody.error.message) || "";
    } catch (e) { /* ignore */ }
    var err = new Error("Gemini API " + response.status + (detail ? ": " + detail : ""));
    err.status = response.status;
    throw err;
  }
  var data = await response.json();
  var parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
  return parts.map(function (p) { return p.text || ""; }).join("");
}

/* Translate one batch; on a malformed reply, split and retry smaller.
   On hard failure, throw so originals stay untouched. */
async function translateBatch(settings, segments, depth, extraTerms) {
  var texts = segments.map(function (s) { return s.text; });
  var reply = await callGemini(settings, texts, extraTerms);
  try {
    return GPT.parseTranslationResponse(reply, segments.length);
  } catch (parseErr) {
    if (segments.length <= 1 || depth >= 3) throw parseErr;
    var mid = Math.ceil(segments.length / 2);
    var first = await translateBatch(settings, segments.slice(0, mid), depth + 1, extraTerms);
    var second = await translateBatch(settings, segments.slice(mid), depth + 1, extraTerms);
    return first.concat(second);
  }
}

/* Ask Gemini which specialized terms on THIS page must stay untranslated
   (product names, technical vocabulary, proper nouns). Best-effort: any
   failure returns [] so translation still proceeds with the glossary. */
async function detectPageTerms(settings, segments) {
  var sample = segments.map(function (s) { return s.text; }).join("\n").slice(0, 8000);
  if (sample.trim().length < 80) return [];
  var model = encodeURIComponent(settings.model.trim() || GPT.DEFAULT_MODEL);
  var response = await fetch(API_BASE + model + ":generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": settings.apiKey.trim() },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: [
        "You extract specialized terminology from a web page before it is translated into " + settings.targetLang + ".",
        "List the terms that must stay EXACTLY as written in the translation: product, service and company names; established technical terms of this page's field that practitioners use as-is; proper nouns; abbreviations.",
        "Do NOT list ordinary words that translate normally, whole sentences, or terms already in the target language.",
        "At most 60 terms, each at most 5 words, copied exactly as they appear in the text.",
        "Reply with ONLY a JSON array of strings, no explanations, no markdown fences."
      ].join("\n") }] },
      contents: [{ role: "user", parts: [{ text: sample }] }],
      generationConfig: { temperature: 0.1, responseMimeType: "application/json" }
    })
  });
  if (!response.ok) return [];
  var data = await response.json();
  var parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
  return GPT.parseDetectedTerms(parts.map(function (p) { return p.text || ""; }).join(""), 60);
}

/* ---------- page translation job ---------- */

async function ensureContentScript(tabId) {
  try {
    var pong = await chrome.tabs.sendMessage(tabId, { target: "gpt-content", type: "ping" });
    if (pong && pong.ok) return;
  } catch (e) { /* not injected yet */ }
  await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ["lib.js", "content.js"] });
}

async function translatePage(tabId) {
  var settings = await getSettings();
  if (!settings.apiKey.trim()) {
    return setStatus(tabId, { running: false, status: "no-key", error: "کلید API تنظیم نشده است." });
  }
  setStatus(tabId, { running: true, done: 0, total: 0, status: "collecting", error: "" });
  try {
    await ensureContentScript(tabId);
    var collected = await chrome.tabs.sendMessage(tabId, { target: "gpt-content", type: "collect" });
    if (!collected || !collected.ok) throw new Error("خواندن متن صفحه ممکن نشد.");
    var segments = collected.segments || [];
    var url = collected.url || "";
    setStatus(tabId, { total: segments.length, status: "translating" });
    if (!segments.length) {
      return setStatus(tabId, { running: false, status: "empty" });
    }

    var detectedTerms = [];
    if (settings.autoDetectTerms !== false) {
      setStatus(tabId, { status: "detecting" });
      try {
        var found = await detectPageTerms(settings, segments);
        detectedTerms = GPT.mergeDetectedTerms(GPT.parseGlossary(settings.glossaryText), found);
      } catch (e) { detectedTerms = []; }
      setStatus(tabId, { status: "translating", detectedTerms: detectedTerms });
    }
    var glossaryHash = GPT.hashString((settings.glossaryText || "") + "\n" + detectedTerms.join("\n"));
    var keys = segments.map(function (s) {
      return cacheKeyFor(url, settings.targetLang, glossaryHash, s.text);
    });
    var cached = await cacheGetMany(keys);
    var rtl = GPT.isRtlLang(settings.targetLang);
    var pending = [];
    var done = 0;

    var cachedItems = [];
    segments.forEach(function (seg, i) {
      if (cached[keys[i]] !== undefined) cachedItems.push({ id: seg.id, text: cached[keys[i]] });
      else pending.push({ seg: seg, key: keys[i] });
    });
    if (cachedItems.length) {
      await chrome.tabs.sendMessage(tabId, { target: "gpt-content", type: "apply", items: cachedItems, rtl: rtl });
      done += cachedItems.length;
      setStatus(tabId, { done: done });
    }

    var batches = GPT.buildBatches(pending.map(function (p) { return p.seg; }), 40, 6000);
    var pendingById = {};
    pending.forEach(function (p) { pendingById[p.seg.id] = p; });

    for (var b = 0; b < batches.length; b++) {
      var batch = batches[b];
      var translations = await translateBatch(settings, batch, 0, detectedTerms);
      var items = batch.map(function (seg, i) { return { id: seg.id, text: translations[i] }; });
      await chrome.tabs.sendMessage(tabId, { target: "gpt-content", type: "apply", items: items, rtl: rtl });
      var toCache = {};
      batch.forEach(function (seg, i) { toCache[pendingById[seg.id].key] = translations[i]; });
      await cachePutMany(toCache);
      done += batch.length;
      setStatus(tabId, { done: done });
    }
    return setStatus(tabId, { running: false, status: "done", done: done });
  } catch (err) {
    return setStatus(tabId, {
      running: false, status: "error",
      error: String(err && err.message || err)
    });
  }
}

async function restorePage(tabId) {
  try {
    await ensureContentScript(tabId);
    await chrome.tabs.sendMessage(tabId, { target: "gpt-content", type: "restore" });
    return setStatus(tabId, { running: false, status: "restored", done: 0, error: "" });
  } catch (err) {
    return setStatus(tabId, { running: false, status: "error", error: String(err && err.message || err) });
  }
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg) return;
  if (msg.type === "gpt-translate") {
    translatePage(msg.tabId).then(function (job) { sendResponse({ ok: true, job: job }); });
    return true;
  }
  if (msg.type === "gpt-restore") {
    restorePage(msg.tabId).then(function (job) { sendResponse({ ok: true, job: job }); });
    return true;
  }
  if (msg.type === "gpt-status") {
    sendResponse({ ok: true, job: jobs[msg.tabId] || null });
    return;
  }
  if (msg.type === "gpt-clear-cache") {
    chrome.storage.local.remove(CACHE_KEY).then(function () { sendResponse({ ok: true }); });
    return true;
  }
});
