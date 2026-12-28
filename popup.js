"use strict";
var tabId = null;
var els = {};
["translateBtn", "restoreBtn", "optionsBtn", "status", "keyWarning",
 "progressWrap", "progressBar", "progressText"].forEach(function (id) {
  els[id] = document.getElementById(id);
});

function showJob(job) {
  if (!job) return;
  var running = !!job.running;
  els.translateBtn.disabled = running;
  els.restoreBtn.disabled = running;
  els.status.classList.toggle("error", job.status === "error" || job.status === "no-key");
  if (job.total > 0) {
    els.progressWrap.hidden = false;
    var pct = Math.round(100 * (job.done || 0) / job.total);
    els.progressBar.style.width = pct + "%";
    els.progressText.textContent = "ترجمه شد: " + (job.done || 0) + " از " + job.total + " بخش";
  }
  var messages = {
    collecting: "در حال خواندن متن صفحه…",
    translating: "در حال ترجمه با Gemini…",
    done: "ترجمه کامل شد ✅ اصطلاحات تخصصی دست‌نخورده ماندند.",
    empty: "متن قابل ترجمه‌ای در این صفحه پیدا نشد.",
    restored: "متن اصلی برگردانده شد.",
    "no-key": job.error || "کلید API تنظیم نشده است.",
    error: "خطا: " + (job.error || "نامشخص") + " — متن اصلی صفحه دست‌نخورده ماند."
  };
  if (messages[job.status]) els.status.textContent = messages[job.status];
}

async function init() {
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tabs[0] && tabs[0].id;
  var settings = await chrome.storage.local.get({ apiKey: "" });
  if (!settings.apiKey.trim()) {
    els.keyWarning.hidden = false;
    els.translateBtn.disabled = true;
  }
  if (tabId != null) {
    var res = await chrome.runtime.sendMessage({ type: "gpt-status", tabId: tabId });
    if (res && res.job) showJob(res.job);
  }
}

els.translateBtn.addEventListener("click", async function () {
  if (tabId == null) return;
  showJob({ running: true, status: "collecting", done: 0, total: 0 });
  var res = await chrome.runtime.sendMessage({ type: "gpt-translate", tabId: tabId });
  if (res && res.job) showJob(res.job);
});

els.restoreBtn.addEventListener("click", async function () {
  if (tabId == null) return;
  var res = await chrome.runtime.sendMessage({ type: "gpt-restore", tabId: tabId });
  if (res && res.job) showJob(res.job);
});

els.optionsBtn.addEventListener("click", function () {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener(function (msg) {
  if (msg && msg.type === "gpt-progress" && msg.tabId === tabId) showJob(msg.job);
});

init();
