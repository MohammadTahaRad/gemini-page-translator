/* Content script: collect visible text nodes, apply translations, restore.
   Injected on demand via chrome.scripting (activeTab), never auto-run. */
(function () {
  "use strict";
  if (window.__gptTranslator) return; // already injected

  var SKIP_TAGS = {
    SCRIPT: 1, STYLE: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, TEXTAREA: 1,
    INPUT: 1, SELECT: 1, OPTION: 1, NOSCRIPT: 1, SVG: 1, MATH: 1,
    IFRAME: 1, CANVAS: 1, VIDEO: 1, AUDIO: 1
  };
  var BLOCK_TAGS = {
    P: 1, DIV: 1, LI: 1, TD: 1, TH: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1,
    H6: 1, BLOCKQUOTE: 1, FIGCAPTION: 1, DT: 1, DD: 1, SUMMARY: 1,
    ARTICLE: 1, SECTION: 1, HEADER: 1, FOOTER: 1, MAIN: 1, ASIDE: 1, NAV: 1
  };

  var state = {
    nodes: new Map(),      // id -> {node, original}
    dirChanges: new Map(), // element -> original dir attribute (or null)
    nextId: 1,
    translated: false
  };
  window.__gptTranslator = state;

  function isSkipped(node) {
    var el = node.parentElement;
    while (el && el !== document.body) {
      if (SKIP_TAGS[el.tagName]) return true;
      if (el.isContentEditable) return true;
      if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return true;
      if (el.hidden) return true;
      el = el.parentElement;
    }
    return false;
  }

  function isVisible(node) {
    var el = node.parentElement;
    if (!el) return false;
    var style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return true;
  }

  function collect() {
    // Fresh collection each time; previous originals are kept for restore.
    var segments = [];
    if (!document.body) return segments;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !GPT.shouldTranslateText(node.nodeValue)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (isSkipped(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var node;
    var seen = new Set();
    while ((node = walker.nextNode())) {
      if (seen.has(node)) continue;
      seen.add(node);
      if (!isVisible(node)) continue;
      var id = "s" + state.nextId++;
      state.nodes.set(id, { node: node, original: node.nodeValue });
      segments.push({ id: id, text: node.nodeValue.trim() });
      if (segments.length >= 4000) break; // safety cap for huge pages
    }
    return segments;
  }

  function closestBlock(el) {
    while (el && el !== document.body) {
      if (BLOCK_TAGS[el.tagName]) return el;
      el = el.parentElement;
    }
    return null;
  }

  function apply(items, rtl) {
    var applied = 0;
    (items || []).forEach(function (item) {
      var entry = state.nodes.get(item.id);
      if (!entry || !entry.node.isConnected) return;
      entry.node.nodeValue = GPT.withOriginalWhitespace(entry.original, item.text);
      applied++;
      if (rtl) {
        var block = closestBlock(entry.node.parentElement);
        if (block && !state.dirChanges.has(block)) {
          state.dirChanges.set(block, block.getAttribute("dir"));
          block.setAttribute("dir", "rtl");
        }
      }
    });
    if (applied) state.translated = true;
    return applied;
  }

  function restore() {
    var restored = 0;
    state.nodes.forEach(function (entry) {
      if (entry.node.isConnected) {
        entry.node.nodeValue = entry.original;
        restored++;
      }
    });
    state.dirChanges.forEach(function (originalDir, el) {
      if (originalDir === null) el.removeAttribute("dir");
      else el.setAttribute("dir", originalDir);
    });
    state.dirChanges.clear();
    state.translated = false;
    return restored;
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.target !== "gpt-content") return;
    try {
      if (msg.type === "collect") {
        sendResponse({ ok: true, segments: collect(), url: location.href, title: document.title });
      } else if (msg.type === "apply") {
        sendResponse({ ok: true, applied: apply(msg.items, msg.rtl) });
      } else if (msg.type === "restore") {
        sendResponse({ ok: true, restored: restore() });
      } else if (msg.type === "ping") {
        sendResponse({ ok: true, translated: state.translated });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message || err) });
    }
    return true;
  });
})();
