"use strict";
var els = {};
["apiKey", "model", "targetLang", "glossary", "autoDetectTerms", "saveBtn",
 "resetGlossaryBtn", "clearCacheBtn", "status"].forEach(function (id) {
  els[id] = document.getElementById(id);
});

function say(text) { els.status.textContent = text; }

async function load() {
  var s = await chrome.storage.local.get({
    apiKey: "",
    model: GPT.DEFAULT_MODEL,
    targetLang: GPT.DEFAULT_TARGET_LANG,
    glossaryText: GPT.defaultGlossaryText(),
    autoDetectTerms: true
  });
  els.apiKey.value = s.apiKey;
  els.model.value = s.model;
  els.targetLang.value = s.targetLang;
  els.glossary.value = s.glossaryText;
  els.autoDetectTerms.checked = s.autoDetectTerms !== false;
}

els.saveBtn.addEventListener("click", async function () {
  await chrome.storage.local.set({
    apiKey: els.apiKey.value.trim(),
    model: els.model.value.trim() || GPT.DEFAULT_MODEL,
    targetLang: els.targetLang.value,
    glossaryText: els.glossary.value,
    autoDetectTerms: els.autoDetectTerms.checked
  });
  say(els.apiKey.value.trim()
    ? "ذخیره شد ✅ حالا از پاپ‌آپ افزونه صفحه را ترجمه کن."
    : "ذخیره شد، ولی کلید API خالی است؛ بدون کلید ترجمه انجام نمی‌شود.");
});

els.resetGlossaryBtn.addEventListener("click", function () {
  els.glossary.value = GPT.defaultGlossaryText();
  say("واژه‌نامه پیش‌فرض برگشت؛ برای اعمال، ذخیره را بزن.");
});

els.clearCacheBtn.addEventListener("click", async function () {
  await chrome.runtime.sendMessage({ type: "gpt-clear-cache" });
  say("کش ترجمه‌ها پاک شد.");
});

load();
