# Screen Reader — Highlight & Listen

A Chrome extension that lets you highlight any text on a webpage and have it read aloud. Features word-by-word tracking, sentence highlighting, adjustable speed/pitch, voice selection, and keyboard shortcuts.

## Architecture

![Architecture Diagram](diagrams/Screen%20Reader%20Extension%20Architecture.svg)

## How It Works

1. **Select text** on any webpage — a floating toolbar appears near the selection.
2. **Press Play** (or `Alt+S`) — the extension reads the text aloud using the Web Speech API.
3. **Word-by-word highlighting** tracks the current word with a purple overlay and the current sentence with a teal accent.
4. **Control playback** via the toolbar: play, pause, stop, change speed, toggle auto-scroll, or view estimated/remaining reading time.

## Project Structure

```
reader/
├── manifest.json       # Extension manifest (MV3)
├── background.js       # Service worker — routes keyboard shortcut commands
├── content.js          # Content script — TTS engine, toolbar, highlighting
├── content.css         # Styles for the floating toolbar and overlays
├── popup.html          # Settings popup markup
├── popup.js            # Settings popup logic (voice, speed, pitch)
├── popup.css           # Settings popup styles
├── icons/              # Extension icons (16, 48, 128)
└── diagrams/           # Architecture diagrams
```

## Components

### Popup UI (`popup.html`, `popup.js`, `popup.css`)

The extension popup lets users configure:

- **Voice** — pick from any system or network voice, grouped by language.
- **Speed** — 0.5x to 2x via slider.
- **Pitch** — 0.5 to 2 via slider.
- **Test Voice** — preview the current settings.

Settings are persisted via `chrome.storage.sync` and automatically reflected in the content script.

### Background Service Worker (`background.js`)

A minimal service worker that listens for `chrome.commands` (keyboard shortcuts) and forwards them to the active tab's content script via `chrome.tabs.sendMessage`.

### Content Script (`content.js`, `content.css`)

The main engine, injected into every page:

| Module | Responsibility |
|---|---|
| **Settings** | Loads/saves rate, pitch, voice, auto-scroll via `chrome.storage.sync` |
| **Text Chunking** | Splits selected text into sentence-bounded chunks (max 200 chars) for reliable TTS |
| **TTS Engine** | Manages `SpeechSynthesisUtterance` lifecycle — play, pause, stop, speed cycling |
| **Floating Toolbar** | Renders a pill-shaped dark toolbar with play/pause/stop, progress bar, speed display, reading time, auto-scroll toggle, and close |
| **Word Highlighter** | Creates fixed-position overlays on the currently spoken word using `Range` and `getBoundingClientRect` |
| **Sentence Highlighter** | Paints a softer teal overlay behind the current sentence for reading context |
| **Auto-Scroll** | Smoothly scrolls the viewport to keep the spoken word visible |
| **Selection Detection** | Listens for `mouseup` and `Shift+keyup` events to detect text selection and show the toolbar |

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Alt + S` | Read highlighted text aloud |
| `Alt + X` | Stop reading |

## Permissions

- **storage** — persist user settings across sessions.
- **activeTab** — send commands to the currently active tab.

## Installation

1. Clone or download this repository.
2. Open `chrome://extensions/` in Chrome.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `reader/` folder.
5. Pin the extension for quick access to settings.

## Tech Stack

- **Chrome Extension Manifest V3**
- **Web Speech API** (`SpeechSynthesis` / `SpeechSynthesisUtterance`)
- **Chrome Storage API** (`chrome.storage.sync`)
- **Vanilla JavaScript** — zero dependencies
