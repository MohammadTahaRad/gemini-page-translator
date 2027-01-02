"use strict";
const assert = require("assert");
const GPT = require("../lib.js");

// Glossary parsing: keep-as-is, preferred translation, comments/blanks.
{
  const g = GPT.parseGlossary(
    "TiDB Self-Managed\nroute\ndeployment = استقرار\n# comment\n\n  component  \n"
  );
  assert.deepStrictEqual(g.keep, ["TiDB Self-Managed", "route", "component"]);
  assert.deepStrictEqual(g.map, { deployment: "استقرار" });
  assert.ok(GPT.DEFAULT_GLOSSARY_TERMS.includes("TiDB Self-Managed"));
  assert.ok(GPT.DEFAULT_GLOSSARY_TERMS.includes("route"));
  assert.strictEqual(GPT.parseGlossary("").keep.length, 0);
  // Duplicate keep lines dedupe case-insensitively; a mapped term is not
  // also kept as-is (the preferred translation wins).
  const g2 = GPT.parseGlossary("Route\nroute\ndeployment\nDeployment = استقرار");
  assert.deepStrictEqual(g2.keep, ["Route"]);
  assert.deepStrictEqual(g2.map, { Deployment: "استقرار" });
}

// Batching respects count and character limits, preserves order.
{
  const segs = Array.from({ length: 95 }, (_, i) => ({ id: "s" + i, text: "x".repeat(10) }));
  const batches = GPT.buildBatches(segs, 40, 6000);
  assert.deepStrictEqual(batches.map((b) => b.length), [40, 40, 15]);
  const big = [{ id: "a", text: "y".repeat(5000) }, { id: "b", text: "y".repeat(5000) }];
  assert.strictEqual(GPT.buildBatches(big, 40, 6000).length, 2);
  assert.deepStrictEqual(GPT.buildBatches([], 40, 6000), []);
}

// Response parsing: bare array, wrapped object, fenced, wrong count, garbage.
{
  assert.deepStrictEqual(GPT.parseTranslationResponse('["الف","ب"]', 2), ["الف", "ب"]);
  assert.deepStrictEqual(
    GPT.parseTranslationResponse('{"translations":["الف"]}', 1), ["الف"]);
  assert.deepStrictEqual(
    GPT.parseTranslationResponse("```json\n[\"الف\"]\n```", 1), ["الف"]);
  // JSON wrapped in explanatory prose still parses.
  assert.deepStrictEqual(
    GPT.parseTranslationResponse('Here is the translation: ["الف","ب"] Hope that helps!', 2),
    ["الف", "ب"]);
  assert.deepStrictEqual(
    GPT.parseTranslationResponse('Sure! {"translations":["الف"]} done', 1), ["الف"]);
  // Out-of-order {"id", "text"} items are restored to id order (0- or 1-based).
  assert.deepStrictEqual(
    GPT.parseTranslationResponse('[{"id":2,"text":"ب"},{"id":1,"text":"الف"}]', 2),
    ["الف", "ب"]);
  assert.deepStrictEqual(
    GPT.parseTranslationResponse('[{"id":1,"text":"ب"},{"id":0,"text":"الف"}]', 2),
    ["الف", "ب"]);
  assert.throws(() => GPT.parseTranslationResponse('["فقط یکی"]', 2), /expected 2/);
  assert.throws(() => GPT.parseTranslationResponse("not json", 1));
  assert.throws(() => GPT.parseTranslationResponse('{"x":1}', 1), /not a JSON array/);
}

// Text filtering.
{
  assert.strictEqual(GPT.shouldTranslateText("Deploy TiDB Self-Managed on Kubernetes"), true);
  assert.strictEqual(GPT.shouldTranslateText("12345"), false);
  assert.strictEqual(GPT.shouldTranslateText("https://example.com/docs"), false);
  assert.strictEqual(GPT.shouldTranslateText("user@example.com"), false);
  assert.strictEqual(GPT.shouldTranslateText("  "), false);
  assert.strictEqual(GPT.shouldTranslateText("const x = f({a:1});"), false);
}

// Whitespace preservation, RTL detection, hash stability.
{
  assert.strictEqual(GPT.withOriginalWhitespace("  Hello\n", "سلام"), "  سلام\n");
  assert.strictEqual(GPT.isRtlLang("fa"), true);
  assert.strictEqual(GPT.isRtlLang("ar-EG"), true);
  assert.strictEqual(GPT.isRtlLang("en"), false);
  assert.strictEqual(GPT.hashString("abc"), GPT.hashString("abc"));
  assert.notStrictEqual(GPT.hashString("abc"), GPT.hashString("abd"));
}

// Auto-detected term parsing and merging.
{
  assert.deepStrictEqual(
    GPT.parseDetectedTerms('["Next.js", "route", "Next.js", "", "  API  "]'),
    ["Next.js", "route", "API"]);
  assert.deepStrictEqual(
    GPT.parseDetectedTerms('{"terms":[{"term":"Kubernetes"},"pod"]}'),
    ["Kubernetes", "pod"]);
  assert.deepStrictEqual(
    GPT.parseDetectedTerms('Terms found: ["Kubernetes", "pod"] (end)'),
    ["Kubernetes", "pod"]);
  assert.deepStrictEqual(GPT.parseDetectedTerms("not json"), []);
  assert.deepStrictEqual(
    GPT.parseDetectedTerms('["' + "word ".repeat(9).trim() + '", "ok"]'), ["ok"]);
  const g = GPT.parseGlossary("route\ndeployment = استقرار");
  assert.deepStrictEqual(
    GPT.mergeDetectedTerms(g, ["Route", "deployment", "webhook"]), ["webhook"]);
}


// Visible-attribute translation rules.
{
  assert.strictEqual(GPT.shouldTranslateAttribute("INPUT", "placeholder", "Search the docs"), true);
  assert.strictEqual(GPT.shouldTranslateAttribute("TEXTAREA", "placeholder", "Write a comment"), true);
  assert.strictEqual(GPT.shouldTranslateAttribute("INPUT", "placeholder", "Your password", "password"), false);
  assert.strictEqual(GPT.shouldTranslateAttribute("DIV", "placeholder", "Search"), false);
  assert.strictEqual(GPT.shouldTranslateAttribute("IMG", "alt", "Architecture diagram"), true);
  assert.strictEqual(GPT.shouldTranslateAttribute("DIV", "alt", "Architecture diagram"), false);
  assert.strictEqual(GPT.shouldTranslateAttribute("BUTTON", "aria-label", "Close dialog"), true);
  assert.strictEqual(GPT.shouldTranslateAttribute("A", "title", "Open the guide"), true);
  assert.strictEqual(GPT.shouldTranslateAttribute("INPUT", "value", "Submit now"), false);
  assert.strictEqual(GPT.shouldTranslateAttribute("INPUT", "name", "username"), false);
  assert.strictEqual(GPT.shouldTranslateAttribute("IMG", "alt", "12345"), false);
  assert.deepStrictEqual(GPT.TRANSLATABLE_ATTRIBUTES,
    ["placeholder", "title", "aria-label", "alt"]);
}

console.log("All lib tests passed.");
