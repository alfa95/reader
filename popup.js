(() => {
  const voiceSelect = document.getElementById("voice-select");
  const rateSlider = document.getElementById("rate-slider");
  const rateValue = document.getElementById("rate-value");
  const pitchSlider = document.getElementById("pitch-slider");
  const pitchValue = document.getElementById("pitch-value");
  const testBtn = document.getElementById("test-btn");

  // ── Populate Voices ──

  function populateVoices() {
    const voices = speechSynthesis.getVoices();
    voiceSelect.innerHTML = '<option value="">System Default</option>';

    const grouped = {};
    for (const voice of voices) {
      const lang = voice.lang.split("-")[0];
      if (!grouped[lang]) grouped[lang] = [];
      grouped[lang].push(voice);
    }

    for (const [lang, langVoices] of Object.entries(grouped).sort()) {
      const group = document.createElement("optgroup");
      group.label = lang.toUpperCase();
      for (const voice of langVoices) {
        const option = document.createElement("option");
        option.value = voice.voiceURI;
        option.textContent = `${voice.name}${voice.localService ? "" : " (network)"}`;
        group.appendChild(option);
      }
      voiceSelect.appendChild(group);
    }
  }

  speechSynthesis.getVoices();
  speechSynthesis.onvoiceschanged = populateVoices;
  populateVoices();

  // ── Load Saved Settings ──

  chrome.storage.sync.get(["rate", "pitch", "voiceURI"], (data) => {
    if (data.rate != null) {
      rateSlider.value = data.rate;
      rateValue.textContent = data.rate + "x";
    }
    if (data.pitch != null) {
      pitchSlider.value = data.pitch;
      pitchValue.textContent = data.pitch;
    }
    if (data.voiceURI) {
      voiceSelect.value = data.voiceURI;
    }
  });

  // ── Event Handlers ──

  rateSlider.addEventListener("input", () => {
    const rate = parseFloat(rateSlider.value);
    rateValue.textContent = rate + "x";
    chrome.storage.sync.set({ rate });
  });

  pitchSlider.addEventListener("input", () => {
    const pitch = parseFloat(pitchSlider.value);
    pitchValue.textContent = pitch;
    chrome.storage.sync.set({ pitch });
  });

  voiceSelect.addEventListener("change", () => {
    chrome.storage.sync.set({ voiceURI: voiceSelect.value || null });
  });

  testBtn.addEventListener("click", () => {
    speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(
      "Hello! This is your screen reader. Highlight any text to hear it spoken aloud."
    );
    utterance.rate = parseFloat(rateSlider.value);
    utterance.pitch = parseFloat(pitchSlider.value);

    if (voiceSelect.value) {
      const voices = speechSynthesis.getVoices();
      const match = voices.find((v) => v.voiceURI === voiceSelect.value);
      if (match) utterance.voice = match;
    }

    speechSynthesis.speak(utterance);

    testBtn.textContent = "Speaking...";
    utterance.onend = () => {
      testBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5v14l11-7z"/>
        </svg>
        Test Voice
      `;
    };
  });
})();
