# Architecture

Sound Explorer is a spectrogram viewer and audio player for field recordings. It exists as two applications sharing a common core: a **web app** (browser-based PWA) and a **desktop app** (Electron). Both compute FFT spectrograms on-demand using Web Worker pools, render via colormap lookup tables, and provide tape-speed playback, annotation, and export tools -- all with zero runtime dependencies beyond Electron itself (desktop) or the browser (web).

## Tech stack

| Layer | Desktop (Electron) | Web (Browser) |
|-------|-------------------|---------------|
| Runtime | Electron 33 (Chromium + Node.js) | Any modern browser |
| Build | electron-builder 25 | None (static files) |
| Language | Vanilla JavaScript (ES modules in renderer, CommonJS in main) | Vanilla JavaScript (ES modules) |
| UI | HTML5 Canvas + plain DOM + CSS custom properties | Same |
| Audio | Web Audio API (`MediaElementSource` / `MediaStreamSource`) | Same |
| FFT | Custom Cooley-Tukey radix-2 in Web Workers | Same |
| Rendering | Colormap LUT pixel mapping (render worker + live main-thread) | Same |
| Persistence | `localStorage` (theme), JSON files (annotations) | `localStorage` (theme), in-memory (annotations exportable as JSON) |
| Offline | Native app | Service worker (PWA) |

No npm runtime dependencies in either version.

## Repository structure

```
sound-explorer/
├── README.md                    Project overview, features, running instructions
├── docs/
│   ├── ARCHITECTURE.md          This file
│   ├── QUICKSTART.md            Getting started guide for both versions
│   ├── REBUILD_SPEC.md          Detailed rebuild specification (desktop)
│   └── WEB_APP.md               Web app specifics and differences from desktop
├── apps/
│   ├── desktop/                 Electron desktop application
│   │   ├── main.js              Electron main process: IPC, HTTP audio server, file I/O
│   │   ├── preload.js           Context bridge: exposes IPC methods as window.electronAPI
│   │   ├── index.html           Application layout
│   │   ├── package.json         Scripts (start/pack/dist/clean), electron-builder config
│   │   ├── src/
│   │   │   ├── app.js           App controller: UI events, annotations, keyboard, VU meter
│   │   │   ├── session.js       Multi-file session manager: timeline stitching, wall-clock
│   │   │   ├── spectrogram.js   Spectrogram renderer: FFT, worker pool, tile cache, canvas
│   │   │   ├── audio-engine.js  Audio playback: Web Audio, gain, looping, VU metering
│   │   │   ├── bwf-parser.js    WAV/BWF header parser: fmt, bext, iXML chunks
│   │   │   ├── fft-worker.js    Web Worker: parallel FFT (Cooley-Tukey, Hann window)
│   │   │   ├── fft-core.js      Shared FFT primitives (window functions, FFT, magnitudes)
│   │   │   ├── render-worker.js Web Worker: spectrogram pixel rendering with colormap LUTs
│   │   │   ├── colormaps.js     Colormap definitions and LUT builder
│   │   │   ├── ixml.js          iXML metadata parsing and serialization
│   │   │   ├── frm.js           Field Recording Metadata sidecar parsing
│   │   │   └── live-capture.js  Live audio capture via getUserMedia + AudioWorklet
│   │   ├── styles/
│   │   │   └── main.css         Dark/light themes via CSS custom properties
│   │   └── README.md            Desktop-specific documentation
│   │
│   └── web/                     Browser application (PWA)
│       ├── index.html           Application layout
│       ├── manifest.json        PWA manifest (standalone display)
│       ├── sw.js                Service worker: app shell caching, update notifications
│       ├── js/
│       │   ├── app.js           App controller: file handling, UI, live mode, VU meter
│       │   ├── spectrogram.js   Spectrogram renderer: FFT, worker pool, tile cache, canvas
│       │   ├── audio-engine.js  Audio playback: Web Audio, gain, VU metering
│       │   ├── wav-parser.js    WAV/BWF parser (browser File API, no Node.js)
│       │   ├── fft-worker.js    Web Worker: parallel FFT
│       │   ├── fft-core.js      Shared FFT primitives
│       │   ├── render-worker.js Web Worker: spectrogram pixel rendering
│       │   ├── colormaps.js     Colormap definitions and LUT builder
│       │   ├── ixml.js          iXML metadata parsing and serialization
│       │   ├── frm.js           Field Recording Metadata sidecar parsing
│       │   ├── live-capture.js  Live audio capture via getUserMedia + AudioWorklet
│       │   └── version.js       App version string
│       ├── css/
│       │   └── main.css         Dark/light themes via CSS custom properties
│       ├── img/                 Icons and logos (SVG, PNG)
│       └── README.md            Web-specific documentation
```

## Shared code

Code that must be the same in both apps lives in `shared/` and is copied into each app by a small script. There is no bundler: the web app stays a plain static folder and the desktop app needs no build step.

```
shared/js/*   →  apps/desktop/src/     and  apps/web/js/
shared/css/*  →  apps/desktop/styles/  and  apps/web/css/
shared/fonts/*  →  apps/desktop/styles/fonts/  and  apps/web/css/fonts/
shared/html/*   →  into both index.html files, between marker comments
```

- **Edit the file in `shared/`, never the copy.** Then run `node scripts/sync-shared.mjs` (or `npm run sync` in `apps/desktop`).
- The copies are committed. CI runs `node scripts/sync-shared.mjs --check` and fails if a copy differs from its source.
- A new shared file that the web app loads must also be added to `APP_SHELL` in `apps/web/sw.js`.
- Markup that must be identical in both apps is a partial in `shared/html/`. The sync script writes `shared/html/<name>.html` between `<!-- @shared <name> -->` and `<!-- @end <name> -->` in each `index.html`; never edit between those markers. An element one app does not have carries `data-only="desktop"` or `data-only="web"` and is hidden in the other (`<html data-platform>`).

| Shared file | Purpose |
|--------|---------|
| `js/commands.js` | The command list (label + shortcut), the menu structure and `CommandRegistry`. Feeds the keyboard handler, the desktop application menu, the web menu bar and the shortcuts dialog. Each app only binds behaviour to command ids; a command an app does not bind is left out of its menus |
| `js/theme.js` | Theme handling: `data-theme` on `<html>`, stored choice (light, dark, or same as system), follows the system until one is made |
| `js/readout.js` | The Position and Clock readouts: click (or press G) to type a time, Enter to jump |
| `js/timeline.js` | The time ruler, the Files and Regions lanes above the spectrogram, and the navigator below it (overview with a draggable, resizable window that replaces the scrollbar). See "Timeline" below |
| `js/regions.js` | The Regions list in the inspector (`RegionList`): name with inline rename, range, files, Go to / Export WAV / Delete. Adding a region is the same in both apps: it is created from the selection as "Region N" and its name field opens for typing |
| `js/tag-suggest.js` | Suggestions for the metadata Tags field from tags used before (local storage key `fre-tags`) |
| `js/fft-core.js` | Window functions (Hann, Hamming, Blackman, etc.), Cooley-Tukey radix-2 FFT, magnitude computation |
| `js/colormaps.js` | Six colormap definitions (viridis, magma, inferno, grayscale, green, hot) and `buildColorLUT()` for 256-entry RGBA lookup tables |
| `js/ixml.js` | Parses and serializes iXML metadata embedded in WAV files |
| `js/frm.js` | Parses and serializes Field Recording Metadata (FRM) text sidecar files |
| `css/tokens.css` | Design tokens: colours for both themes, type, the spectrogram canvas colours |
| `fonts/InterVariable.woff2` | The Inter typeface (SIL Open Font License, text in `fonts/Inter-LICENSE.txt`), loaded by `tokens.css` |
| `css/shell.css` | The application shell grid (one fixed row per region), the transport, the inspector, the status bar, the web menu bar and the shortcuts dialog |
| `html/transport.html` | The top bar: two rows of ruled cells (open, export, playback, readouts, speed, gain; selection fields, selection actions, zoom) |
| `html/display-pane.html` | The inspector's Display tab: spectrogram, frequency, audio device, clock offset and theme settings |
| `html/regions-pane.html` | The inspector's Regions tab: Add region, Export all, Save list, Load list, and the list |
| `html/timeline.html` | The ruler and the two lanes (gutter label + track each) |
| `html/navigator.html` | The navigator row: zoom out / zoom in in the gutter, the overview canvas and its window |
| `html/status.html` | The status bar: panel toggles, session facts, messages |
| `html/icons.html` | The SVG icon symbols |

These modules do the same job in both apps but are still separate, diverged copies (candidates for `shared/` later):

| Module | Purpose |
|--------|---------|
| `fft-worker.js` | Web Worker: receives PCM data, applies windowing, computes FFT, returns magnitude spectra in dB |
| `render-worker.js` | Web Worker: converts FFT magnitudes to spectrogram pixels via colormap LUT, returns ImageBitmap |
| `live-capture.js` | Captures live audio via `getUserMedia` + AudioWorklet (ScriptProcessor fallback), ring buffer for spectrogram, optional recording to WAV |

### Regions

Regions are called annotations in the code and in the files. Desktop keeps their bounds in seconds, the web app in samples; both render the list through `RegionList` and both save the same JSON (`{ exportedAt, session, annotations: [{ note, sessionStart, sessionEnd (seconds), wallClockStart, wallClockEnd, segments }] }`).

- A list saved by the web app has no file paths in `segments` (a browser never sees them); desktop works the segments out again from the session when it loads one. The web app also still reads the bare array (bounds in samples) that its older versions saved.
- "Export all" writes one WAV per region: into a chosen folder on desktop, as one ZIP download on the web (`apps/web/js/zip.js`, stored without compression, 4 GB limit) together with `regions.json`.
- Desktop can also store regions in the WAV files (iXML SYNC_POINTs) or in `session.frm.txt` and loads them from there; the web app does not load regions from files yet.

### Timeline

The centre column of both apps is `section.center`: timeline (ruler, Files lane, Regions lane), the spectrogram canvas, the navigator. The canvas holds only the spectrogram and the frequency axis; the time axis is the ruler, and file and region names are in the lanes (the canvas keeps the file boundary lines and the region tint).

- The frequency axis is 50 px wide in both renderers (`AXIS_W` on desktop, `MARGIN_LEFT` on web) and equals `--gut` in `shell.css`, so ruler, lanes, plot and navigator share one time scale. Change the three together.
- `Timeline` knows nothing about either app. Each `app.js` gives it an adapter in **seconds** (`view`, `setView`, `playhead`, `seek`, `selection`, `files`, `regions`, `showFile`, `showRegion`, `live`); the web app converts from samples there. The list is at the top of `timeline.js`.
- Nothing notifies the timeline. Once per animation frame it compares a small snapshot of that state and redraws only what changed (ruler canvas, lane cells, playhead, selection, navigator window).
- With timecode the ruler ticks sit on round times of day and the position is the second line; each file places its own ticks, so gaps between files are handled. Without timecode it shows position only; in live mode it counts back from "now".
- The renderers still compute and draw the overview waveform into `#overview-canvas` (`setOverviewCanvas`, `computeOverview`); the view window and all pointer handling on it belong to the timeline.

The two `spectrogram.js` files are still separate (seconds and a per-view bitmap on desktop, samples and a tile cache on web). They now share the plot geometry and neither draws a time axis; merging the renderers themselves is not done.

### Commands and menus

`shared/js/commands.js` is the single place where a command's name and shortcut are defined. On desktop the renderer sends the menus it wants to the main process (`set-app-menu`), which builds the native menu, adds the system items (app menu, text editing, window, developer tools) and sends the chosen command id back (`menu-command`). Only Cmd/Ctrl shortcuts are registered with the system; single-key shortcuts stay in the page so they never fire while typing in a text field. On the web the same list renders an in-app menu bar.

Buttons are wired by the registry too: an element with `data-cmd="<id>"` runs that command, and the registry keeps its `disabled` and `aria-pressed` state (and its tooltip, with the shortcut) in step with the command's `enabled` / `checked` / `pressed` functions. `data-cmd-menu="<id> <id> …"` opens those commands as a small menu (the Export cell), and `data-show="enabled"` hides a control while its command is unavailable. State is re-read after every interaction and on a slow tick, so app code does not toggle buttons by hand.

In the interface an annotation is called a **region** (the word Audacity and Reaper users know). The code, the command ids and the JSON file format still say `annotation`.

Element ids are the same in both apps (`btn-export-selection`, `selection-start`, `fft-size`, …), so code and styles can move into `shared/` without translation.

## Desktop app modules

### main.js -- Electron main process

Creates the BrowserWindow, handles all IPC from the renderer, runs a local HTTP server for audio streaming, reads/writes files, and exports WAV segments.

**IPC channels (all `ipcMain.handle`):**

| Channel | Purpose |
|---|---|
| `open-folder-dialog` | Native folder picker |
| `open-file-dialog` | Native file picker (multi-select WAV) |
| `save-file-dialog` | Native save dialog |
| `write-file` | Write text file to disk |
| `read-text-file` | Read text file from disk |
| `scan-folder` | List + parse all WAV headers in folder |
| `scan-files` | Parse WAV headers for specific files |
| `read-file-header` | Read up to 1 MB header |
| `read-pcm-chunk` | Read contiguous PCM bytes |
| `read-pcm-scattered` | Read multiple non-contiguous byte ranges in one call |
| `setup-audio-server` | Configure and start HTTP audio server |
| `export-wav-segment` | Export selection as WAV (native sample rate) |
| `export-wav-resampled` | Export WAV with modified sample rate header |

### preload.js -- Context bridge

Exposes a safe `window.electronAPI` object to the renderer using `contextBridge.exposeInMainWorld`. Each method wraps `ipcRenderer.invoke` for one of the IPC channels.

### src/session.js -- Session manager

Represents a multi-file recording session as a single continuous timeline. Sorts files by BWF timecode, computes cumulative sample/time offsets, provides wall-clock <-> session-time conversion. Desktop-only -- the web app operates on individual files.

### src/bwf-parser.js -- WAV/BWF header parser

Parses RIFF/WAVE headers from ArrayBuffer. Extracts format info, data chunk location, BWF metadata (bext timecodes, iXML). Desktop-only (the web app uses `wav-parser.js` which reads via File API).

### src/spectrogram.js -- Spectrogram renderer

The largest module. Two computation modes:

1. **Full mode** (zoomed in): reads contiguous PCM, computes overlapping FFT frames via worker pool.
2. **Subsampled mode** (zoomed out, >16 MB): uses scattered reads to sample small windows at evenly spaced positions. Transfers ~20 MB instead of ~4 GB for 30-minute views.

Also handles live spectrogram rendering using a pre-built color LUT for performance (256-entry table lookup instead of per-pixel colormap interpolation).

**Worker pool:** `min(navigator.hardwareConcurrency, 8)` FFT workers + 1 render worker.

**Tile cache:** Keyed by `startSample-endSample-fftSize-targetFrames-ch{channel}`. Max 200 tiles, LRU eviction.

### src/audio-engine.js -- Audio playback

Manages `<audio>` element connected to the local HTTP server through Web Audio API for gain control, tape-speed playback (`preservesPitch = false`), loop regions, and level metering.

### src/app.js -- App controller

Top-level orchestrator. Instantiates Session, SpectrogramRenderer, AudioEngine. Wires DOM events, keyboard shortcuts, drag-and-drop, annotations, VU meter, theme toggle, live capture, and context-aware toolbar via `_updateUI()`.

## Web app modules

See [WEB_APP.md](WEB_APP.md) for detailed web-specific documentation.

The web app controller (`js/app.js`) manages a unified file/live experience with a declarative `_updateUI()` method that shows/hides controls based on app state (hasFile, isLive, isFrozen, hasRecording). Key differences from desktop:

- **No Session class** -- operates on individual files via File API
- **`wav-parser.js`** instead of `bwf-parser.js` -- reads WAV headers from browser `File` objects
- **Service worker** (`sw.js`) -- caches app shell for offline PWA use
- **Mobile-optimized** -- touch crosshair with frequency/time labels, long-press for selection, responsive toolbar
- **Ballistic VU meter** -- instant attack, 80 dB/s decay using `clip-path` rendering

## Data flow

### Opening a file (desktop)

```
User opens folder/files
  -> App._initSession()
  -> Session.loadFolder/loadFiles()
     -> electronAPI.scanFolder() -> IPC -> main.js reads WAV headers
     -> sorts by BWF timecode, stitches timeline
  -> electronAPI.setupAudioServer() -> starts HTTP server
  -> AudioEngine.setSource(url)
  -> SpectrogramRenderer.setSession()
  -> computeVisible()
     -> readPcmChunk/readPcmScattered via IPC
     -> FFT worker pool -> magnitude spectra
     -> render worker -> ImageBitmap (zero-copy transfer)
  -> draw() -> canvas
```

### Opening a file (web)

```
User drops/selects file
  -> App._loadFiles()
  -> WavParser reads header via file.slice()
  -> SpectrogramRenderer.loadFile()
  -> computeVisible()
     -> file.slice() reads PCM chunks
     -> FFT worker pool -> magnitude spectra
     -> render worker -> ImageBitmap
  -> draw() -> canvas
```

### Live capture (both apps)

```
User clicks "Live"
  -> LiveCapture.start(deviceId)
     -> getUserMedia -> AudioWorklet -> ring buffer
  -> spectrogram.setLiveSource(liveCapture)
  -> _liveRenderLoop() (requestAnimationFrame)
     -> read new samples from ring buffer
     -> compute FFT for new columns
     -> _renderLiveFrame() using color LUT (256-entry table)
     -> draw() -> canvas
```

### Audio playback

```
Desktop: <audio> -> HTTP Range request -> main.js serves PCM (16-bit, decimated)
Web:     <audio> -> WAV blob URL (speed baked into header sample rate)

Both: MediaElementSource -> GainNode -> AnalyserNode -> destination
      rAF loop reads AnalyserNode for VU meter
```

## Live capture

Both apps support real-time audio capture via `LiveCapture`:

- **Ring buffer** -- keeps last 30 seconds of audio in a circular Float32Array
- **Recording** -- optionally records all captured audio (grows unbounded) for WAV export
- **AudioWorklet** with ScriptProcessor fallback for older browsers
- **Device selection** -- enumerates input devices via `navigator.mediaDevices`
- **VU metering** -- peak and RMS computed per audio block

The spectrogram live renderer uses:
- Pre-built **256-entry color LUT** for fast pixel mapping (avoids per-pixel colormap interpolation)
- **Reused ImageData buffer** to avoid GC pressure
- **Y-bin mapping cache** for frequency-to-pixel conversion (invalidated on frequency range or scale changes)
- **Column cache** (circular buffer) so only new FFT columns are computed each frame

## Theming

Both apps take their colours from `shared/css/tokens.css`:
- `:root` -- light theme; `:root[data-theme="dark"]` -- dark theme
- With no stored choice the theme follows the operating system (`shared/js/theme.js`); a small inline script in each `index.html` sets it before first paint
- `--canvas-*` variables are read by JavaScript for canvas drawing colours; the spectrogram canvas is dark in both themes
- Each app's `main.css` still uses its older colour names, mapped onto the tokens in a block at the top of the file
- Theme preference saved to `localStorage`
