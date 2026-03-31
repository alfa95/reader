(() => {
  "use strict";

  console.log("[Screen Reader] Content script loaded on:", window.location.href);

  const SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const MAX_UTTERANCE_LENGTH = 200;
  const WORDS_PER_MINUTE_BASE = 150;

  let state = {
    rate: 1,
    pitch: 1,
    voice: null,
    isPlaying: false,
    isPaused: false,
    chunks: [],
    chunkIndex: 0,
    totalChars: 0,
    spokenChars: 0,
    selectedText: "",
    autoScroll: true,
    startTime: 0,
  };

  let toolbar = null;
  let wordHighlightEls = [];
  let sentenceHighlightEls = [];
  let currentSentenceText = "";
  let elapsedInterval = null;

  // ── Settings ──

  function loadSettings() {
    try {
      chrome.storage.sync.get(["rate", "pitch", "voiceURI", "autoScroll"], (data) => {
        if (chrome.runtime.lastError) return;
        if (data.rate != null) state.rate = data.rate;
        if (data.pitch != null) state.pitch = data.pitch;
        if (data.autoScroll != null) state.autoScroll = data.autoScroll;
        if (data.voiceURI) {
          const voices = speechSynthesis.getVoices();
          const match = voices.find((v) => v.voiceURI === data.voiceURI);
          if (match) state.voice = match;
        }
      });
    } catch (_) {}
  }

  function saveSettings() {
    try {
      chrome.storage.sync.set({
        rate: state.rate,
        pitch: state.pitch,
        voiceURI: state.voice ? state.voice.voiceURI : null,
        autoScroll: state.autoScroll,
      });
    } catch (_) {}
  }

  // ── Reading Time Calculation ──

  function wordCount(text) {
    return text.split(/\s+/).filter(Boolean).length;
  }

  function estimateReadingSeconds(text, rate) {
    const words = wordCount(text);
    return Math.ceil((words / (WORDS_PER_MINUTE_BASE * rate)) * 60);
  }

  function formatTime(totalSeconds) {
    const s = Math.max(0, Math.round(totalSeconds));
    if (s >= 60) {
      const m = Math.floor(s / 60);
      const sec = s % 60;
      return `${m}m ${sec}s`;
    }
    return `${s}s`;
  }

  // ── Sentence Detection ──

  function getCurrentSentence(chunk, charIndex) {
    const before = chunk.substring(0, charIndex);
    const lastBoundary = Math.max(
      before.lastIndexOf("."),
      before.lastIndexOf("!"),
      before.lastIndexOf("?"),
      before.lastIndexOf("\n")
    );
    const sentenceStart = lastBoundary >= 0 ? lastBoundary + 1 : 0;

    const after = chunk.substring(charIndex);
    const nextBoundary = after.search(/[.!?\n]/);
    const sentenceEnd =
      nextBoundary >= 0 ? charIndex + nextBoundary + 1 : chunk.length;

    return chunk.substring(sentenceStart, sentenceEnd).trim();
  }

  // ── Toolbar DOM ──

  function removeToolbar() {
    if (toolbar && toolbar.parentNode) {
      toolbar.parentNode.removeChild(toolbar);
    }
    toolbar = null;
  }

  function createToolbar() {
    if (toolbar && toolbar.parentNode) return;

    toolbar = document.createElement("div");
    toolbar.id = "sr-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Screen Reader Controls");

    toolbar.innerHTML = `
      <button class="sr-primary" id="sr-play" title="Play (Alt+S)">
        <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
      </button>
      <button id="sr-pause" title="Pause" style="display:none !important">
        <svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
      </button>
      <button id="sr-stop" title="Stop">
        <svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>
      </button>
      <div class="sr-divider"></div>
      <div id="sr-progress-wrap"><div id="sr-progress-bar"></div></div>
      <div class="sr-divider"></div>
      <div class="sr-speed" id="sr-speed" title="Click to change speed">1x</div>
      <div class="sr-divider"></div>
      <div class="sr-time" id="sr-time" title="Estimated reading time"></div>
      <div class="sr-divider"></div>
      <button id="sr-scroll" title="Toggle auto-scroll">
        <svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>
      </button>
      <button id="sr-close" title="Close">
        <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
      </button>
    `;

    document.documentElement.appendChild(toolbar);

    toolbar.querySelector("#sr-play").addEventListener("click", onPlay);
    toolbar.querySelector("#sr-pause").addEventListener("click", onPause);
    toolbar.querySelector("#sr-stop").addEventListener("click", onStop);
    toolbar.querySelector("#sr-close").addEventListener("click", onClose);
    toolbar.querySelector("#sr-speed").addEventListener("click", cycleSpeed);
    toolbar.querySelector("#sr-scroll").addEventListener("click", toggleAutoScroll);

    toolbar.addEventListener("mousedown", (e) => e.stopPropagation());
    toolbar.addEventListener("mouseup", (e) => {
      if (e.target.closest("button")) return;
      e.stopPropagation();
    });
  }

  function getSelectionRect() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return rect;
  }

  function showToolbar() {
    if (state.isPlaying) {
      onStop();
    }
    clearWordHighlights();
    clearSentenceHighlights();

    createToolbar();

    const selRect = getSelectionRect();
    if (!selRect) return;

    const toolbarWidth = 420;
    const toolbarHeight = 48;
    const pad = 8;

    let left = selRect.left + window.scrollX + (selRect.width / 2) - (toolbarWidth / 2);
    let top = selRect.top + window.scrollY - toolbarHeight - pad;

    if (top < window.scrollY + pad) {
      top = selRect.bottom + window.scrollY + pad;
    }

    left = Math.max(window.scrollX + pad, Math.min(left, window.scrollX + window.innerWidth - toolbarWidth - pad));

    toolbar.style.setProperty("left", left + "px", "important");
    toolbar.style.setProperty("top", top + "px", "important");

    requestAnimationFrame(() => {
      toolbar.classList.add("sr-visible");
    });
    updateToolbarUI();
    updateTimeDisplay();
  }

  function onClose() {
    onStop();
    clearWordHighlights();
    clearSentenceHighlights();
    if (toolbar) {
      toolbar.classList.remove("sr-visible");
      setTimeout(removeToolbar, 250);
    }
  }

  function hideToolbar() {
    if (!toolbar) return;
    onStop();
    clearWordHighlights();
    clearSentenceHighlights();
    toolbar.classList.remove("sr-visible");
    setTimeout(removeToolbar, 250);
  }

  function updateToolbarUI() {
    if (!toolbar) return;
    const playBtn = toolbar.querySelector("#sr-play");
    const pauseBtn = toolbar.querySelector("#sr-pause");
    const scrollBtn = toolbar.querySelector("#sr-scroll");

    if (state.isPlaying && !state.isPaused) {
      playBtn.style.setProperty("display", "none", "important");
      pauseBtn.style.setProperty("display", "flex", "important");
    } else {
      playBtn.style.setProperty("display", "flex", "important");
      pauseBtn.style.setProperty("display", "none", "important");
    }

    toolbar.querySelector("#sr-speed").textContent = state.rate + "x";

    if (scrollBtn) {
      if (state.autoScroll) {
        scrollBtn.classList.add("sr-active-toggle");
      } else {
        scrollBtn.classList.remove("sr-active-toggle");
      }
    }
  }

  function updateProgress() {
    if (!toolbar) return;
    const bar = toolbar.querySelector("#sr-progress-bar");
    if (!bar || state.totalChars === 0) return;
    const pct = Math.min(100, (state.spokenChars / state.totalChars) * 100);
    bar.style.setProperty("width", pct + "%", "important");
  }

  function updateTimeDisplay() {
    if (!toolbar) return;
    const timeEl = toolbar.querySelector("#sr-time");
    if (!timeEl) return;

    const text = state.selectedText;
    if (!text) {
      timeEl.textContent = "";
      return;
    }

    const totalSec = estimateReadingSeconds(text, state.rate);

    if (state.isPlaying && state.startTime > 0) {
      const elapsedSec = Math.floor((Date.now() - state.startTime) / 1000);
      const remaining = Math.max(0, totalSec - elapsedSec);
      timeEl.textContent = `-${formatTime(remaining)}`;
      timeEl.title = `${formatTime(elapsedSec)} elapsed / ~${formatTime(totalSec)} total`;
    } else {
      timeEl.textContent = `~${formatTime(totalSec)}`;
      timeEl.title = `Estimated reading time at ${state.rate}x speed`;
    }
  }

  function startElapsedTimer() {
    stopElapsedTimer();
    elapsedInterval = setInterval(updateTimeDisplay, 1000);
  }

  function stopElapsedTimer() {
    if (elapsedInterval) {
      clearInterval(elapsedInterval);
      elapsedInterval = null;
    }
  }

  // ── Auto-Scroll ──

  function toggleAutoScroll() {
    state.autoScroll = !state.autoScroll;
    saveSettings();
    updateToolbarUI();
  }

  function autoScrollToRect(rect) {
    if (!state.autoScroll) return;

    const viewH = window.innerHeight;
    const zoneTop = viewH * 0.2;
    const zoneBottom = viewH * 0.8;

    if (rect.top < zoneTop || rect.bottom > zoneBottom) {
      const targetY = rect.top + window.scrollY - viewH / 3;
      window.scrollTo({
        top: targetY,
        behavior: "smooth",
      });
    }
  }

  // ── Text Chunking ──

  function chunkText(text) {
    const sentences = text.match(/[^.!?\n]+[.!?\n]+|[^.!?\n]+$/g) || [text];
    const chunks = [];
    let current = "";

    for (const sentence of sentences) {
      if ((current + sentence).length > MAX_UTTERANCE_LENGTH && current) {
        chunks.push(current.trim());
        current = "";
      }
      current += sentence;
    }
    if (current.trim()) chunks.push(current.trim());

    return chunks;
  }

  // ── TTS Engine ──

  function speak(text) {
    speechSynthesis.cancel();
    clearWordHighlights();
    clearSentenceHighlights();

    state.selectedText = text;
    state.chunks = chunkText(text);
    state.chunkIndex = 0;
    state.totalChars = text.length;
    state.spokenChars = 0;
    state.isPlaying = true;
    state.isPaused = false;
    state.startTime = Date.now();
    currentSentenceText = "";

    cacheSelectionTextNodes();
    speakNextChunk();
    updateToolbarUI();
    updateTimeDisplay();
    startElapsedTimer();
  }

  function speakNextChunk() {
    if (state.chunkIndex >= state.chunks.length) {
      onFinished();
      return;
    }

    const chunk = state.chunks[state.chunkIndex];
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.rate = state.rate;
    utterance.pitch = state.pitch;
    if (state.voice) utterance.voice = state.voice;

    utterance.onboundary = (event) => {
      if (event.name === "word") {
        let endIdx;
        if (event.charLength) {
          endIdx = event.charIndex + event.charLength;
        } else {
          const spaceIdx = chunk.indexOf(" ", event.charIndex);
          endIdx = spaceIdx !== -1 ? spaceIdx : chunk.length;
        }
        const word = chunk.substring(event.charIndex, endIdx);

        const sentence = getCurrentSentence(chunk, event.charIndex);
        if (sentence !== currentSentenceText) {
          currentSentenceText = sentence;
          highlightSentence(sentence);
        }

        highlightSpokenWord(word, event.charIndex);

        let charsBeforeThisChunk = 0;
        for (let i = 0; i < state.chunkIndex; i++) {
          charsBeforeThisChunk += state.chunks[i].length;
        }
        state.spokenChars =
          charsBeforeThisChunk +
          event.charIndex +
          (event.charLength || word.length);
        updateProgress();
      }
    };

    utterance.onend = () => {
      if (!state.isPlaying) return;
      state.chunkIndex++;
      clearWordHighlights();
      clearSentenceHighlights();
      currentSentenceText = "";
      speakNextChunk();
    };

    utterance.onerror = (e) => {
      if (e.error === "canceled" || e.error === "interrupted") return;
      console.warn("[Screen Reader] TTS error:", e.error);
      state.chunkIndex++;
      speakNextChunk();
    };

    speechSynthesis.speak(utterance);
  }

  function onPlay() {
    if (state.isPaused) {
      speechSynthesis.resume();
      state.isPaused = false;
      state.isPlaying = true;
      updateToolbarUI();
      startElapsedTimer();
      return;
    }

    const text = state.selectedText || getSelectedText();
    if (text) speak(text);
  }

  function onPause() {
    speechSynthesis.pause();
    state.isPaused = true;
    stopElapsedTimer();
    updateToolbarUI();
  }

  function onStop() {
    speechSynthesis.cancel();
    state.isPlaying = false;
    state.isPaused = false;
    state.spokenChars = 0;
    state.startTime = 0;
    currentSentenceText = "";
    clearWordHighlights();
    clearSentenceHighlights();
    stopElapsedTimer();
    updateToolbarUI();
    updateProgress();
    updateTimeDisplay();
  }

  function onFinished() {
    state.isPlaying = false;
    state.isPaused = false;
    state.spokenChars = state.totalChars;
    currentSentenceText = "";
    clearWordHighlights();
    clearSentenceHighlights();
    stopElapsedTimer();
    updateToolbarUI();
    updateProgress();
    updateTimeDisplay();
  }

  function cycleSpeed() {
    const idx = SPEED_STEPS.indexOf(state.rate);
    state.rate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    saveSettings();
    updateToolbarUI();
    updateTimeDisplay();

    if (state.isPlaying && !state.isPaused) {
      const currentChunk = state.chunkIndex;
      speechSynthesis.cancel();
      state.chunkIndex = currentChunk;
      state.isPlaying = true;
      speakNextChunk();
    }
  }

  // ── Word Highlighting on Page (overlay-based, no DOM mutation) ──

  let selectionTextNodes = [];
  let wordSearchOffset = 0;

  function cacheSelectionTextNodes() {
    selectionTextNodes = [];
    wordSearchOffset = 0;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    try {
      const range = selection.getRangeAt(0);
      const root =
        range.commonAncestorContainer.nodeType === Node.TEXT_NODE
          ? range.commonAncestorContainer.parentElement
          : range.commonAncestorContainer;
      if (!root) return;

      const treeWalker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT,
        null
      );
      let node;
      while ((node = treeWalker.nextNode())) {
        if (node.textContent.length > 0) {
          selectionTextNodes.push(node);
        }
      }
    } catch (_) {}
  }

  function highlightSpokenWord(word, charIndex) {
    clearWordHighlights();
    if (!word || !word.trim()) return;

    const cleanWord = word.trim();
    if (!cleanWord || selectionTextNodes.length === 0) return;

    try {
      let found = false;

      for (let ni = 0; ni < selectionTextNodes.length && !found; ni++) {
        const node = selectionTextNodes[ni];
        const text = node.textContent;
        let searchFrom = 0;

        while (searchFrom < text.length) {
          const idx = text.indexOf(cleanWord, searchFrom);
          if (idx === -1) break;

          const wordRange = document.createRange();
          wordRange.setStart(node, idx);
          wordRange.setEnd(node, Math.min(idx + cleanWord.length, text.length));
          const rect = wordRange.getBoundingClientRect();

          if (rect.width > 0 && rect.height > 0) {
            showHighlightOverlay(rect);
            found = true;

            autoScrollToRect(rect);

            selectionTextNodes = selectionTextNodes.slice(ni);
            selectionTextNodes[0] = node;
            wordSearchOffset = idx + cleanWord.length;
            break;
          }

          searchFrom = idx + 1;
        }
      }
    } catch (_) {}
  }

  function showHighlightOverlay(rect) {
    clearWordHighlights();

    const overlay = document.createElement("div");
    overlay.className = "sr-word-overlay";
    overlay.style.cssText = `
      position: fixed !important;
      left: ${rect.left - 2}px !important;
      top: ${rect.top - 1}px !important;
      width: ${rect.width + 4}px !important;
      height: ${rect.height + 2}px !important;
      background: rgba(108, 99, 255, 0.3) !important;
      border-radius: 3px !important;
      box-shadow: 0 0 0 2px rgba(108, 99, 255, 0.18) !important;
      pointer-events: none !important;
      z-index: 2147483646 !important;
      transition: all 0.08s ease !important;
    `;
    document.documentElement.appendChild(overlay);
    wordHighlightEls.push(overlay);
  }

  function clearWordHighlights() {
    for (const el of wordHighlightEls) {
      try {
        if (el.parentNode) el.parentNode.removeChild(el);
      } catch (_) {}
    }
    wordHighlightEls = [];
  }

  // ── Sentence Highlighting (softer overlay behind the current sentence) ──

  function highlightSentence(sentence) {
    clearSentenceHighlights();
    if (!sentence || selectionTextNodes.length === 0) return;

    const words = sentence.split(/\s+/).filter(Boolean);
    if (words.length === 0) return;

    try {
      const firstWord = words[0];
      const lastWord = words[words.length - 1];
      let startRect = null;
      let endRect = null;
      const allRects = [];

      for (const node of selectionTextNodes) {
        const text = node.textContent;

        if (!startRect) {
          const fi = text.indexOf(firstWord);
          if (fi >= 0) {
            const r = document.createRange();
            r.setStart(node, fi);
            r.setEnd(node, Math.min(fi + firstWord.length, text.length));
            startRect = r.getBoundingClientRect();
          }
        }

        const li = text.lastIndexOf(lastWord);
        if (li >= 0 && startRect) {
          const r = document.createRange();
          r.setStart(node, li);
          r.setEnd(node, Math.min(li + lastWord.length, text.length));
          endRect = r.getBoundingClientRect();
        }

        if (startRect) {
          const si = text.indexOf(sentence);
          if (si >= 0) {
            const r = document.createRange();
            r.setStart(node, si);
            r.setEnd(node, Math.min(si + sentence.length, text.length));
            const clientRects = r.getClientRects();
            for (let i = 0; i < clientRects.length; i++) {
              allRects.push(clientRects[i]);
            }
            break;
          }

          const partialMatch = text.indexOf(firstWord);
          if (partialMatch >= 0) {
            const r = document.createRange();
            r.setStart(node, partialMatch);
            r.setEnd(node, text.length);
            const clientRects = r.getClientRects();
            for (let i = 0; i < clientRects.length; i++) {
              allRects.push(clientRects[i]);
            }
          }
        }

        if (endRect) break;
      }

      if (allRects.length > 0) {
        for (const rect of allRects) {
          if (rect.width > 0 && rect.height > 0) {
            showSentenceOverlay(rect);
          }
        }
      } else if (startRect && endRect) {
        const combinedRect = {
          left: Math.min(startRect.left, endRect.left),
          top: Math.min(startRect.top, endRect.top),
          right: Math.max(startRect.right, endRect.right),
          bottom: Math.max(startRect.bottom, endRect.bottom),
        };
        combinedRect.width = combinedRect.right - combinedRect.left;
        combinedRect.height = combinedRect.bottom - combinedRect.top;
        if (combinedRect.width > 0 && combinedRect.height > 0) {
          showSentenceOverlay(combinedRect);
        }
      }
    } catch (_) {}
  }

  function showSentenceOverlay(rect) {
    const overlay = document.createElement("div");
    overlay.className = "sr-sentence-overlay";
    overlay.style.cssText = `
      position: fixed !important;
      left: ${rect.left - 3}px !important;
      top: ${rect.top - 2}px !important;
      width: ${rect.width + 6}px !important;
      height: ${rect.height + 4}px !important;
      background: rgba(78, 205, 196, 0.10) !important;
      border-radius: 4px !important;
      border-left: 3px solid rgba(78, 205, 196, 0.4) !important;
      pointer-events: none !important;
      z-index: 2147483645 !important;
      transition: all 0.15s ease !important;
    `;
    document.documentElement.appendChild(overlay);
    sentenceHighlightEls.push(overlay);
  }

  function clearSentenceHighlights() {
    for (const el of sentenceHighlightEls) {
      try {
        if (el.parentNode) el.parentNode.removeChild(el);
      } catch (_) {}
    }
    sentenceHighlightEls = [];
  }

  // ── Selection Detection ──

  function getSelectedText() {
    const selection = window.getSelection();
    return selection ? selection.toString().trim() : "";
  }

  let selectionTimeout = null;

  document.addEventListener(
    "mouseup",
    (e) => {
      if (toolbar && toolbar.contains(e.target)) return;

      clearTimeout(selectionTimeout);
      selectionTimeout = setTimeout(() => {
        const text = getSelectedText();
        if (text.length > 0) {
          state.selectedText = text;
          showToolbar();
        } else if (!state.isPlaying) {
          hideToolbar();
        }
      }, 100);
    },
    true
  );

  document.addEventListener(
    "keyup",
    (e) => {
      if (e.shiftKey) {
        clearTimeout(selectionTimeout);
        selectionTimeout = setTimeout(() => {
          const text = getSelectedText();
          if (text.length > 0) {
            state.selectedText = text;
            showToolbar();
          }
        }, 200);
      }
    },
    true
  );

  // ── Keyboard Shortcut Handling ──

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.action === "read-selection") {
        const text = getSelectedText();
        if (text) {
          state.selectedText = text;
          showToolbar();
          speak(text);
        }
      } else if (msg.action === "stop-reading") {
        onStop();
        hideToolbar();
      }
    });
  } catch (_) {}

  // ── Listen for settings changes from popup ──

  try {
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.rate) state.rate = changes.rate.newValue;
      if (changes.pitch) state.pitch = changes.pitch.newValue;
      if (changes.autoScroll != null && changes.autoScroll.newValue != null) {
        state.autoScroll = changes.autoScroll.newValue;
      }
      if (changes.voiceURI) {
        const voices = speechSynthesis.getVoices();
        state.voice =
          voices.find((v) => v.voiceURI === changes.voiceURI.newValue) || null;
      }
      updateToolbarUI();
      updateTimeDisplay();
    });
  } catch (_) {}

  // ── Init ──

  speechSynthesis.getVoices();
  speechSynthesis.onvoiceschanged = () => loadSettings();
  loadSettings();
})();
