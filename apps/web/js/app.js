/**
 * Main application controller — wires together WAV parser, spectrogram, audio engine, and UI.
 */

import { VERSION } from './version.js';
import { WavParser } from './wav-parser.js';
import { SpectrogramRenderer } from './spectrogram.js';
import { AudioEngine } from './audio-engine.js';
import { parseIXML, buildIXML, formDataToIXML, ixmlToFormData } from './ixml.js';
import { parseFRM, serializeFRM } from './frm.js';
import { LiveCapture } from './live-capture.js';
import { CommandRegistry } from './commands.js';
import { initTheme, setTheme, toggleTheme, getTheme, getThemeChoice, onThemeChange } from './theme.js';
import { editableReadout } from './readout.js';
import { Timeline } from './timeline.js';
import { RegionList, nextRegionName } from './regions.js';
import { buildZip, ZIP_MAX_BYTES } from './zip.js';
import { initTagSuggestions, rememberTags } from './tag-suggest.js';

class App {
  constructor() {
    this.spectrogram = null;
    this.audio = new AudioEngine();
    this.wavInfos = [];
    this.annotations = [];
    this._tcOffsetHours = 0;   // Display > Clock offset: corrects the recorder's clock in display and exports
    this._vuRAF = null;
    this._settingsTimer = null;
    this._spectGain = 0;
    this._spectRange = 90;
    this._liveCapture = null;
    this._liveRecordingBlob = null;

    // Spectrum analyser
    this._spectrumRAF = null;
    this._spectrumSavedLines = [];
    this._spectrumColors = [
      '#5B9BD5', '#8B5CF6', '#D946EF', '#06B6D4',
      '#F59E0B', '#10B981', '#EF4444', '#F97316',
    ];
    this._spectrumFreqMin = 20;
    this._spectrumFreqMax = null; // null = nyquist
    this._spectrumFullscreen = false;
    this._sidebarWidth = 320;
    this._loopEnabled = false; // Loop is a mode: while on, the selection repeats
    this._liveRecordingStartTime = null;
    this._livePeakDb = -100;
    this._liveRmsDb = -100;

    // Preload logo for PNG exports
    this._logoImg = new Image();
    this._logoImg.src = 'img/logo_white.png';

    this._initUI();
    this._initDragDrop();
    this._initCommands();
    this._initTimeline();
    this._initRegionList();
    initTagSuggestions(document.getElementById('frm-tags'));
    this._initAudioCallbacks();
    this._applyVersion();
    this._initFullscreen();
    this._showDisclaimer();
  }

  _applyVersion() {
    const v = `v${VERSION}`;
    document.querySelectorAll('.drop-version, .toolbar-version').forEach(el => {
      el.textContent = v;
    });
    document.title = `Sound Explorer ${v}`;
    console.log(`Sound Explorer ${v}`);
  }

  _showDisclaimer() {
    const key = 'disclaimer-accepted-v1';
    if (localStorage.getItem(key)) return;
    const modal = document.getElementById('disclaimer-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    document.getElementById('btn-accept-disclaimer').addEventListener('click', () => {
      localStorage.setItem(key, '1');
      modal.style.display = 'none';
    });
  }

  /** Things that depend on file / live state and are not command buttons. */
  _updateUI() {
    const isLive = !!(this._liveCapture && this._liveCapture.isCapturing);
    document.getElementById('live-controls').style.display = isLive ? '' : 'none';
    // The input list is only known once the browser has granted microphone access
    document.getElementById('input-device-group').style.display = isLive ? '' : 'none';
    document.getElementById('display-audio').hidden = !isLive; // nothing else in that section on the web
    document.getElementById('output-samplerate').disabled = isLive || !(this.wavInfos && this.wavInfos.length > 0);
    this.commands?.refresh();
  }

  _initFullscreen() {
    // Skip if already running as installed PWA or if Fullscreen API unavailable
    if (window.matchMedia('(display-mode: standalone)').matches) return;
    if (window.matchMedia('(display-mode: fullscreen)').matches) return;
    if (!document.documentElement.requestFullscreen) return;

    // Only auto-fullscreen on mobile (touch devices with small screens)
    const isMobile = 'ontouchstart' in window && window.innerWidth <= 768;
    if (!isMobile) return;

    // On first user interaction in landscape, request fullscreen to hide browser toolbar
    const tryFullscreen = () => {
      const isLandscape = window.innerWidth > window.innerHeight;
      if (isLandscape && !document.fullscreenElement) {
        document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      }
      document.removeEventListener('click', tryFullscreen);
      document.removeEventListener('touchend', tryFullscreen);
    };
    document.addEventListener('click', tryFullscreen, { once: true });
    document.addEventListener('touchend', tryFullscreen, { once: true });
  }

  // --- UI References ---

  _initUI() {
    // Canvas
    const canvas = document.getElementById('spectrogram');
    this.spectrogram = new SpectrogramRenderer(canvas);

    // Waveform overview / minimap
    const overviewEl = document.getElementById('overview-canvas');
    if (overviewEl) this.spectrogram.setOverviewCanvas(overviewEl);

    // Toolbar buttons
    document.getElementById('btn-open').addEventListener('click', () => {
      document.getElementById('file-input').click();
    });
    document.getElementById('file-input').addEventListener('change', (e) => {
      this._loadFiles(Array.from(e.target.files));
    });

    // Buttons carrying data-cmd are wired by the command registry (see _initCommands)
    document.getElementById('file-input-toolbar').addEventListener('change', (e) => {
      if (e.target.files.length > 0) {
        this._loadFiles(Array.from(e.target.files));
        e.target.value = ''; // reset so same file can be re-selected
      }
    });

    // Position and Clock readouts: click (or press G) to type a time and jump there
    this._posReadout = editableReadout(document.getElementById('current-time'), {
      text: () => this._formatTime(this.audio.getCurrentTime()),
      placeholder: 'M:SS',
      canEdit: () => this._hasFile(),
      commit: (value) => this._goToTime(value, 'position'),
    });
    this._clockReadout = editableReadout(document.getElementById('wall-time'), {
      placeholder: 'HH:MM:SS',
      canEdit: () => this._hasFile() && this._hasWallClock(),
      commit: (value) => this._goToTime(value, 'wall'),
    });

    // Speed selector
    document.getElementById('output-samplerate').addEventListener('change', async (e) => {
      const sel = e.target;
      const rate = parseFloat(sel.value);
      sel.disabled = true;
      this._setStatus('Rebuilding audio for new speed...');
      await this.audio.setPlaybackRate(rate);
      sel.disabled = false;
      this._setStatus(this.audio.sessionWarning ? `\u26A0 ${this.audio.sessionWarning}` : 'Ready');
      this._updateExportSpeedButton(rate);
    });

    // Selection controls
    document.getElementById('selection-time-base').addEventListener('change', (e) => {
      if (e.target.value === 'wall' && !this._hasWallClock()) {
        e.target.value = 'file';
        this._setStatus('No wall-clock timestamps in these files');
        return;
      }
      if (this.spectrogram?.selectionStart !== null && this.spectrogram?.selectionStart !== undefined) {
        this._updateSelectionUI(this.spectrogram.selectionStart, this.spectrogram.selectionEnd);
      }
    });
    document.getElementById('selection-start').addEventListener('change', (e) => this._onSelectionInput());
    document.getElementById('selection-end').addEventListener('change', (e) => this._onSelectionInput());
    document.getElementById('selection-duration-preset').addEventListener('change', (e) => {
      this._setSelectionLength(parseFloat(e.target.value));
      e.target.value = '';
    });
    const lengthInput = document.getElementById('selection-length');
    lengthInput.addEventListener('change', () => {
      const text = lengthInput.value.trim();
      const seconds = text ? this._parseTime(text) : null;
      if (text && seconds === null) this._setStatus('Invalid time format');
      if (seconds === null || !this._setSelectionLength(seconds)) {
        const sp = this.spectrogram;
        lengthInput.value = sp && sp.selectionStart !== null
          ? this._formatTime((sp.selectionEnd - sp.selectionStart) / this.wavInfos[0].sampleRate) : '';
      }
    });
    for (const id of ['selection-start', 'selection-end', 'selection-length', 'audio-gain']) {
      document.getElementById(id).addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === 'Escape') e.target.blur();
      });
    }

    // Inspector (Regions / Metadata / Display / Analyzer)
    document.getElementById('btn-spectrum-save').addEventListener('click', () => this._saveSpectrumLine());
    document.getElementById('btn-spectrum-clear').addEventListener('click', () => this._clearSpectrumLines());
    document.getElementById('btn-spectrum-export').addEventListener('click', () => this._exportSpectrumPNG());
    document.getElementById('btn-spectrum-fullscreen').addEventListener('click', () => this._toggleSpectrumFullscreen());

    // Frequency range inputs
    const freqMinInput = document.getElementById('spectrum-freq-min');
    const freqMaxInput = document.getElementById('spectrum-freq-max');
    freqMinInput.addEventListener('change', () => {
      const v = parseInt(freqMinInput.value, 10);
      if (v > 0) this._spectrumFreqMin = v;
    });
    freqMaxInput.addEventListener('change', () => {
      const v = parseInt(freqMaxInput.value, 10);
      this._spectrumFreqMax = v > 0 ? v : null;
    });

    // Sidebar resize handle
    this._initSidebarResize();
    document.getElementById('app-sidebar').querySelectorAll('.sidebar-tab').forEach(tab => {
      tab.addEventListener('click', () => { if (tab.dataset.tab) this._switchSidebarTab(tab.dataset.tab); });
    });

    // Metadata form
    this._setupMetadataForm();

    // Theme (shared module: data-theme on <html>, follows the system until chosen)
    document.getElementById('tc-offset').addEventListener('change', (e) => this._setClockOffset(parseInt(e.target.value, 10) || 0));
    const themeSelect = document.getElementById('theme-select');
    const syncTheme = () => {
      themeSelect.value = getThemeChoice();
      if (this.spectrogram) this._debouncedRender?.();
    };
    onThemeChange(syncTheme);
    initTheme();
    syncTheme();
    themeSelect.addEventListener('change', () => setTheme(themeSelect.value));

    // Shortcuts dialog
    document.getElementById('btn-close-shortcuts').addEventListener('click', () => {
      document.getElementById('shortcuts-dialog').close();
    });

    // Gain and display controls
    // Bottom bar controls
    document.getElementById('audio-gain').addEventListener('input', (e) => {
      const db = Math.max(-60, Math.min(60, parseFloat(e.target.value) || 0));
      this.audio.setGain(db);
      this.spectrogram.gainDB = db;
    });

    document.getElementById('spect-gain').addEventListener('input', (e) => {
      this._spectGain = parseFloat(e.target.value);
      this.spectrogram.dbMax = this._spectGain;
      this.spectrogram.dbMin = this._spectGain - this._spectRange;
      document.getElementById('spect-gain-value').textContent = `${this._spectGain} dB`;
      this._debouncedRender();
    });

    document.getElementById('dynamic-range').addEventListener('input', (e) => {
      this._spectRange = parseFloat(e.target.value);
      this.spectrogram.dbMin = this._spectGain - this._spectRange;
      document.getElementById('range-value').textContent = `${this._spectRange} dB`;
      this._debouncedRender();
    });

    document.getElementById('fft-size').addEventListener('change', (e) => {
      this.spectrogram.fftSize = parseInt(e.target.value);
      this._renderSpectrogram();
    });

    document.getElementById('fft-window').addEventListener('change', (e) => {
      this.spectrogram.windowType = e.target.value;
      this._renderSpectrogram();
    });

    document.getElementById('color-preset').addEventListener('change', (e) => {
      this.spectrogram.colormap = e.target.value;
      this._renderSpectrogram();
    });

    document.getElementById('channel-select').addEventListener('change', (e) => {
      const val = e.target.value;
      this.spectrogram.channel = val;
      this._renderSpectrogram();
    });

    document.getElementById('min-freq').addEventListener('change', (e) => {
      this.spectrogram.freqMin = parseFloat(e.target.value);
      this._renderSpectrogram();
    });

    document.getElementById('max-freq').addEventListener('change', (e) => {
      this.spectrogram.freqMax = parseFloat(e.target.value);
      this._renderSpectrogram();
    });

    document.getElementById('freq-preset').addEventListener('change', (e) => {
      const val = e.target.value;
      const nyquist = this.wavInfos[0]?.sampleRate / 2 || 96000;
      const presets = {
        full:  [0, nyquist],
        bird:  [100, 10000],
        voice: [80, 4000],
        low:   [20, 500],
        mid:   [200, 8000],
      };
      const p = presets[val];
      if (p) {
        this.spectrogram.freqMin = p[0];
        this.spectrogram.freqMax = Math.min(p[1], nyquist);
        document.getElementById('min-freq').value = this.spectrogram.freqMin;
        document.getElementById('max-freq').value = this.spectrogram.freqMax;
      }
      this._renderSpectrogram();
    });

    document.getElementById('log-freq').addEventListener('change', (e) => {
      this.spectrogram.logScale = e.target.checked;
      if (this.spectrogram.logScale && this.spectrogram.freqMin === 0) {
        this.spectrogram.freqMin = 10;
        document.getElementById('min-freq').value = 10;
      }
      this._renderSpectrogram();
    });

    // Spectrogram callbacks
    this.spectrogram.onSeek = (timeSec) => {
      this.audio.seek(timeSec);
      this.spectrogram.updatePlaybackCursor(timeSec);
      this._updateInfoStrip();
    };

    this.spectrogram.onSelectionChange = (startSample, endSample) => {
      this._updateSelectionUI(startSample, endSample);
    };

    this.spectrogram.onCursorMove = (sample, freq) => {
      const timeSec = sample / (this.wavInfos[0]?.sampleRate || 1);
      let text = `${this._formatFreq(freq)} @ ${this._formatTime(timeSec)}`;
      if (this.spectrogram.wallClockFn) {
        text += ` (${this.spectrogram.wallClockFn(timeSec)})`;
      }
      document.getElementById('cursor-freq').textContent = text;
    };

    // Live input — the landing page button (the transport cells are command buttons)
    document.getElementById('btn-live-start').addEventListener('click', () => this._startLive());
    document.getElementById('select-input-device').addEventListener('change', (e) => {
      if (this._liveCapture && this._liveCapture.isCapturing) {
        this._startLive(e.target.value);
      }
    });
    document.getElementById('select-live-window').addEventListener('change', (e) => {
      this.spectrogram._liveViewSeconds = parseInt(e.target.value);
      this.spectrogram._liveColCache = null; // force full redraw
      this.spectrogram._liveLastCol = 0;
    });

    // Annotations controls
    document.getElementById('annotations-import-input').addEventListener('change', (e) => {
      this._importAnnotations(e.target.files[0]);
      e.target.value = '';   // so the same file can be loaded again
    });
  }

  _initDragDrop() {
    const dropZone = document.getElementById('drop-zone');
    const body = document.body;

    body.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('active');
    });

    body.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null || !body.contains(e.relatedTarget)) {
        dropZone.classList.remove('active');
      }
    });

    body.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('active');
      const allFiles = Array.from(e.dataTransfer.files);
      const files = allFiles.filter(f => f.name.toLowerCase().endsWith('.wav'));
      if (files.length > 0) {
        this._loadFiles(files);
      } else if (allFiles.length > 0) {
        this._setStatus('Only WAV files are supported — please convert your audio to WAV format');
      }
    });
  }

  async _toggleLive() {
    if (this._liveBusy) return;
    this._liveBusy = true;
    try {
      if (this._liveCapture && this._liveCapture.isCapturing) {
        await this._stopLive();
      } else {
        await this._startLive();
      }
    } catch (e) {
      console.error('Live toggle error:', e);
      this._setStatus(`Error: ${e.message}`);
    } finally {
      this._liveBusy = false;
    }
  }

  /**
   * Commands: one list (js/commands.js, shared with the desktop app) feeds the
   * menu bar, the keyboard, the shortcuts dialog and every button with a data-cmd
   * attribute. This only supplies the behaviour and the state.
   */
  _initCommands() {
    const hasFile = () => !!(this.wavInfos && this.wavInfos.length > 0 && this.spectrogram);
    const isLive = () => !!(this._liveCapture && this._liveCapture.isCapturing);
    const isFrozen = () => !hasFile() && !isLive() && !!this.spectrogram?._lastBitmap;
    const hasSel = () => hasFile() && this.spectrogram.selectionStart !== null;
    const sidebar = document.getElementById('app-sidebar');
    const inspectorOpen = () => sidebar.classList.contains('open');
    const sidebarShows = (tab) => inspectorOpen() && sidebar.querySelector('.sidebar-tab.active')?.dataset.tab === tab;
    const playable = () => hasFile() && !isLive();
    const seekBy = (delta) => {
      this.audio.seekRelative(delta);
      this.spectrogram.updatePlaybackCursor(this.audio.getCurrentTime());
      this._updateInfoStrip();
    };
    const seekTo = (t) => {
      this.audio.seek(t);
      this.spectrogram.updatePlaybackCursor(t);
      this._updateInfoStrip();
    };

    const c = this.commands = new CommandRegistry();
    c.bindAll({
      'file.openFiles':      { run: () => document.getElementById('file-input-toolbar').click(), enabled: () => !isLive() },
      'file.exportWav':      { run: () => this._exportWav(), enabled: playable },
      'file.exportWavSpeed': { run: () => this._exportWavAtSpeed(), enabled: () => hasFile() && !isLive() && this.audio.playbackRate !== 1 },
      'file.exportImage':    { run: () => this._exportSpectrogramPNG(), enabled: () => hasFile() || isFrozen() },
      'file.liveInput':      { run: () => this._toggleLive(), checked: isLive },
      'file.record':         { run: () => this._toggleLiveRecord(), enabled: isLive, checked: () => !!this._liveCapture?.isRecording },
      'file.saveRecording':  { run: () => this._saveLiveRecording(), enabled: () => !!this._liveRecordingBlob },

      'edit.clearSelection': { run: () => { this.spectrogram.clearSelection(); this._updateSelectionUI(null, null); }, enabled: () => !!this.spectrogram },
      // Type a time: the clock readout if the files carry timecode, else the position
      'edit.goTo':           { run: () => (this._hasWallClock() ? this._clockReadout : this._posReadout).edit(), enabled: playable },

      'view.zoomIn':         { run: () => this.spectrogram.zoomIn(), enabled: hasFile },
      'view.zoomOut':        { run: () => this.spectrogram.zoomOut(), enabled: hasFile },
      'view.zoomFit':        { run: () => this.spectrogram.fitAll(), enabled: hasFile },
      'view.zoomSelection':  { run: () => this._zoomToSelection(), enabled: hasSel },
      'view.focusSelection': { run: () => this._trimSelection(), enabled: hasSel },
      'view.showAll':        { run: () => this._untrimSession(), enabled: () => hasFile() && this.spectrogram.trimStart !== null },
      'view.brighter':       { run: () => this._adjustSpecGain(5), enabled: () => !!this.spectrogram },
      'view.darker':         { run: () => this._adjustSpecGain(-5), enabled: () => !!this.spectrogram },
      'view.inspector':      { run: () => this._toggleInspector(), checked: inspectorOpen },
      'view.annotations':    { run: () => this._toggleSidebar('annotations'), checked: () => sidebarShows('annotations') },
      'view.metadata':       { run: () => this._toggleSidebar('metadata'), enabled: hasFile, checked: () => sidebarShows('metadata') },
      'view.display':        { run: () => this._toggleSidebar('display'), checked: () => sidebarShows('display') },
      'view.spectrum':       { run: () => this._toggleSidebar('spectrum'), checked: () => sidebarShows('spectrum') },
      'view.meter':          { run: () => this._toggleBigVU(), checked: () => this._bigVUVisible },
      'view.darkTheme':      { run: () => toggleTheme(), checked: () => getTheme() === 'dark' },

      'transport.playPause': { run: () => this._togglePlay(), enabled: playable, pressed: () => playable() && this.audio.isPlaying },
      'transport.stop':      { run: () => this._stop(), enabled: playable },
      'transport.start':     { run: () => seekTo(0), enabled: hasFile },
      'transport.end':       { run: () => seekTo(this.audio.getDuration()), enabled: hasFile },
      'transport.back1':     { run: () => seekBy(-1), enabled: hasFile },
      'transport.forward1':  { run: () => seekBy(1), enabled: hasFile },
      'transport.back10':    { run: () => seekBy(-10), enabled: hasFile },
      'transport.forward10': { run: () => seekBy(10), enabled: hasFile },
      'transport.loop':      { run: () => this._toggleLoop(), checked: () => this._loopEnabled },

      'annotations.add':       { run: () => this._addRegion(), enabled: hasSel },
      'annotations.exportAll': { run: () => this._exportAllRegionsZip(), enabled: () => hasFile() && this.annotations.length > 0 },
      'annotations.save':    { run: () => this._exportAnnotations(), enabled: () => hasFile() && this.annotations.length > 0 },
      'annotations.load':    { run: () => document.getElementById('annotations-import-input').click(), enabled: hasFile },

      'help.shortcuts':      { run: () => this._showShortcuts() },
      'help.help':           { run: () => window.open('help.html', '_blank', 'noopener') },
    });

    c.mountMenubar(document.getElementById('menubar'));
    c.attachKeyboard();
    c.attachButtons(document.getElementById('main-ui'));
    // Buttons show enabled / pressed state. The registry re-reads it after
    // every interaction and on a slow tick, and only touches what changed.
    c.autoRefresh();
  }

  /**
   * Ruler, Files and Regions lanes, and the navigator (js/timeline.js, shared
   * with the desktop app). The web app counts in samples; the timeline is
   * given seconds through this adapter.
   */
  _initTimeline() {
    const isLive = () => !!(this._liveCapture && this._liveCapture.isCapturing);
    const rate = () => this.wavInfos[0].sampleRate;
    let filesFor = null, filesOffset = 0, files = [];
    this.timeline = new Timeline({
      view: () => {
        if (isLive()) return { start: 0, end: 1, total: 1 };
        if (!this._hasFile()) return null;
        const sp = this.spectrogram, sr = rate();
        return {
          start: sp.viewStart / sr, end: sp.viewEnd / sr, total: sp.totalSamples / sr,
          min: (sp.trimStart ?? 0) / sr, max: (sp.trimEnd ?? sp.totalSamples) / sr,
        };
      },
      setView: (start, end) => this.spectrogram.setView(start * rate(), end * rate()),
      playhead: () => (this._hasFile() ? this.audio.getCurrentTime() : null),
      seek: (t) => {
        this.audio.seek(t);
        this.spectrogram.updatePlaybackCursor(this.audio.getCurrentTime());
        this._updateInfoStrip();
      },
      selection: () => {
        const sp = this.spectrogram;
        return sp.selectionStart !== null && sp.selectionEnd !== null
          ? { start: sp.selectionStart / rate(), end: sp.selectionEnd / rate() } : null;
      },
      files: () => {
        const list = this.spectrogram.files || [];
        if (filesFor !== list || filesOffset !== this._tcOffsetHours) {
          filesFor = list;
          filesOffset = this._tcOffsetHours;
          files = list.map(f => ({
            name: f.fileName,
            start: f._timelineOffset / f.sampleRate,
            end: f._timelineOffset / f.sampleRate + f.duration,
            clock: f._wallClockStart === null || f._wallClockStart === undefined
              ? null : f._wallClockStart + (f._dayOffset || 0) * 86400 + this._tcOffsetHours * 3600,
          }));
        }
        return files;
      },
      regions: () => this.annotations.map(a => ({ label: a.note, start: a.sessionStart / rate(), end: a.sessionEnd / rate() })),
      showFile: (i) => {
        const f = this.spectrogram.files[i];
        this.spectrogram.setView(f._timelineOffset, f._timelineOffset + f.duration * f.sampleRate);
      },
      showRegion: (i) => this._showRegion(i),
      live: () => (isLive() ? this.spectrogram._liveViewSeconds || 10 : 0),
    }, {
      ruler: document.getElementById('tl-ruler'),
      rulerGutter: document.getElementById('tl-ruler-gut'),
      files: document.getElementById('tl-files'),
      regions: document.getElementById('tl-regions'),
      navTrack: document.getElementById('nav-track'),
      navWindow: document.getElementById('nav-win'),
    });
  }

  /** Bring a region into view, select it and put the playhead at its start. */
  _showRegion(index) {
    const ann = this.annotations[index];
    if (!ann || !this._hasFile()) return;
    const sp = this.spectrogram;
    const padding = Math.max(2 * this.wavInfos[0].sampleRate, (ann.sessionEnd - ann.sessionStart) * 0.2);
    sp.selectionStart = ann.sessionStart;
    sp.selectionEnd = ann.sessionEnd;
    sp.setView(ann.sessionStart - padding, ann.sessionEnd + padding);
    this._updateSelectionUI(ann.sessionStart, ann.sessionEnd);
    const t = ann.sessionStart / this.wavInfos[0].sampleRate;
    this.audio.seek(t);
    sp.updatePlaybackCursor(this.audio.getCurrentTime());
    this._updateInfoStrip();
  }

  /** Display > Clock offset: shift every clock time by whole hours (display and exports). */
  _setClockOffset(hours) {
    this._tcOffsetHours = hours;
    // Region clock times follow the corrected clock
    for (const ann of this.annotations) {
      const wall = this._regionWallClock(ann.sessionStart, ann.sessionEnd);
      ann.wallClockStartISO = wall.start;
      ann.wallClockEndISO = wall.end;
    }
    this._renderAnnotationsList();
    this._lastInfoText = this._lastWallText = '';
    this._updateInfoStrip();
    const sp = this.spectrogram;
    if (this._hasFile()) {
      this._updateSelectionUI(sp.selectionStart, sp.selectionEnd);
      sp.render();
    }
    this._setStatus(hours === 0
      ? 'Clock offset cleared'
      : `Clock offset: ${hours > 0 ? '+' : ''}${hours} h (applied to the display and to exports)`);
  }

  _hasFile() {
    return !!(this.wavInfos && this.wavInfos.length > 0 && this.spectrogram);
  }

  /** Show or hide the inspector on whichever tab it was last on. */
  _toggleInspector() {
    const sidebar = document.getElementById('app-sidebar');
    this._toggleSidebar(sidebar.querySelector('.sidebar-tab.active')?.dataset.tab || 'annotations');
  }

  _showShortcuts() {
    const dialog = document.getElementById('shortcuts-dialog');
    this.commands.fillShortcutsTable(document.getElementById('shortcuts-table'), [
      ['Mouse', [
        ['Select a time range', 'Drag'],
        ['Pan the view', 'Right-drag'],
        ['Move the playhead', 'Click'],
        ['Zoom in / out', 'Scroll wheel'],
      ]],
    ]);
    if (!dialog.open) dialog.showModal();
  }

  _initAudioCallbacks() {
    this.audio.onTimeUpdate = (time) => {
      // Only CSS transform on cursor — no DOM text updates here
      this.spectrogram.updatePlaybackCursor(time);
    };

    this.audio.onEnded = () => {
      this._stopVUMeter();
      this._stopInfoStripTimer();
      this._updateUI();
    };
  }

  // --- File loading ---

  async _loadFiles(files) {
    this._setStatus('Loading files...');
    try {
      // Stop live capture if active
      if (this._liveCapture) {
        this.spectrogram.stopLive();
        try { await this._liveCapture.stop(); } catch (_) {}
        this._liveCapture = null;
        this._stopVUMeter();
      }

      const wavInfos = [];
      for (const file of files) {
        const info = await WavParser.parse(file);
        wavInfos.push(info);
      }

      this.wavInfos = wavInfos;

      // Hide drop zone, show main UI early so canvas gets dimensions
      document.getElementById('drop-zone').style.display = 'none';
      document.getElementById('main-ui').style.display = 'grid';

      // Wait for browser to complete layout before measuring canvas
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      // Force canvas size update now that main UI is visible
      this.spectrogram._updateCanvasSize();
      // Pre-initialize cursor element so Safari sets up compositing layers before playback
      this.spectrogram._ensureCursorEl();

      // Auto-switch to Hann for file analysis (best frequency resolution)
      this.spectrogram.windowType = 'hann';
      document.getElementById('fft-window').value = 'hann';

      // Wait for spectrogram to fully render before allowing playback
      this._showComputing(true);
      await this.spectrogram.setFiles(wavInfos);
      // setFiles reorders chronologically into its own array — adopt that order
      // so wavInfos[0] is the session's first file, not the picker's.
      this.wavInfos = this.spectrogram.files;
      // Regions belong to the session they were made in
      this.annotations = [];
      this._regionsChanged();
      this._showComputing(false);

      // Compute waveform overview in background
      this.spectrogram.onOverviewProgress = (pct) => {
        if (pct === null) {
          this._setStatus(`Loaded ${files.length} file(s)`);
        } else {
          this._setStatus(`Loading waveform overview... ${pct}%`);
        }
      };
      this.spectrogram.computeOverview();

      // Load the whole session for audio, in timeline order
      this._setStatus('Preparing audio...');
      await this.audio.loadFile(this.wavInfos);

      // Update UI — reset speed to native
      this._populateSpeedSelector();
      this._updateExportSpeedButton(1);
      this._populateChannelSelector();
      this._buildBigVUMeter(wavInfos[0].channels);
      this._updateFileInfo();
      this._updateFreqInputs();
      this._updateWallClockFn();
      this._lastInfoText = this._lastWallText = '';
      this._updateInfoStrip();
      this._updateSelectionUI(null, null);
      this._updateUI();

      this._reportSessionIntegrity(files.length);
      if (this.audio.sessionWarning) this._setStatus(`\u26A0 ${this.audio.sessionWarning}`);
      this._showCanvasHint();
    } catch (err) {
      this._setStatus(`Error: ${err.message}`);
      console.error(err);
      this._updateUI();
    }
  }

  /**
   * Report anything that makes the timeline hold less audio than the files
   * suggest: wall-clock gaps between recordings, or overlapping files.
   */
  _reportSessionIntegrity(fileCount) {
    const gaps = this.spectrogram?.gaps || [];
    const missing = gaps.filter(g => g.seconds > 0);
    const overlaps = gaps.filter(g => g.seconds < 0);
    const problems = [];

    if (missing.length > 0) {
      const total = missing.reduce((sum, g) => sum + g.seconds, 0);
      problems.push(`${missing.length} gap(s) between recordings, ${this._formatTime(total)} missing`);
      for (const g of missing) {
        console.warn(`Gap of ${g.seconds.toFixed(2)}s between ${g.afterFile} and ${g.beforeFile}`);
      }
    }
    if (overlaps.length > 0) {
      problems.push(`${overlaps.length} overlapping file(s) — wall clock runs backwards`);
    }

    // Wall-clock range entry only makes sense with timestamps present
    const baseSel = document.getElementById('selection-time-base');
    if (baseSel) {
      const wallAvailable = this._hasWallClock();
      baseSel.querySelector('option[value="wall"]').disabled = !wallAvailable;
      if (!wallAvailable) baseSel.value = 'file';
    }

    this._setStatus(problems.length > 0
      ? `\u26A0 Loaded ${fileCount} file(s) — ` + problems.join('  |  ')
      : `Loaded ${fileCount} file(s)`);
  }

  _populateSpeedSelector() {
    const sel = document.getElementById('output-samplerate');
    sel.innerHTML = '';
    const options = this.audio.getSpeedOptions();
    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.rate;
      el.textContent = opt.label;
      if (opt.rate === 1) el.selected = true;
      sel.appendChild(el);
    }
  }

  _populateChannelSelector() {
    const sel = document.getElementById('channel-select');
    const group = document.getElementById('channel-control');
    const info = this.wavInfos[0];
    sel.innerHTML = '';

    if (info.channels === 1) {
      group.style.display = 'none';
      return;
    }

    group.style.display = '';
    const mix = document.createElement('option');
    mix.value = 'mix';
    mix.textContent = 'Mix';
    sel.appendChild(mix);

    const labels = ['L', 'R', 'C', 'LFE', 'LS', 'RS'];
    for (let i = 0; i < info.channels; i++) {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = `${i + 1} (${labels[i] || 'Ch' + (i + 1)})`;
      sel.appendChild(opt);
    }

    if (info.channels === 2) {
      const split = document.createElement('option');
      split.value = '0|1';
      split.textContent = 'L | R';
      sel.appendChild(split);
    }
  }

  _updateFileInfo() {
    const info = this.wavInfos[0];
    const sr = info.sampleRate >= 1000 ? `${(info.sampleRate / 1000).toFixed(info.sampleRate % 1000 === 0 ? 0 : 1)}kHz` : `${info.sampleRate}Hz`;
    const bits = info.format === 'pcm_float' ? '32f' : `${info.bitsPerSample}`;
    const ch = info.channels === 1 ? 'mono' : info.channels === 2 ? 'stereo' : `${info.channels}ch`;

    const count = this.wavInfos.length;
    document.getElementById('file-info').textContent =
      `${count > 1 ? `${count} files` : info.fileName} | ${sr} ${bits}bit ${ch}`;
    document.getElementById('file-info').title = this.wavInfos.map(w => w.fileName).join('\n');

    document.getElementById('duration').textContent = this._formatTime(this.spectrogram.totalDuration);
  }

  _updateFreqInputs() {
    document.getElementById('min-freq').value = this.spectrogram.freqMin;
    document.getElementById('max-freq').value = Math.round(this.spectrogram.freqMax);
  }

  // --- Playback ---

  async _togglePlay() {
    await this.audio.togglePlay();
    this._updateUI();

    if (this.audio.isPlaying) {
      this._startVUMeter();
      this._startInfoStripTimer();
    } else {
      this._stopVUMeter();
      this._stopInfoStripTimer();
      this._updateInfoStrip();
    }
  }

  _stop() {
    this.audio.stop();
    this._updateUI();
    this.spectrogram.updatePlaybackCursor(0);
    this._updateInfoStrip();
    this._stopVUMeter();
    this._stopInfoStripTimer();
  }

  // --- Info strip ---

  // Cache DOM refs to avoid getElementById on every frame
  _infoPositionEl = null;
  _infoWallclockEl = null;
  _lastInfoText = '';
  _lastWallText = '';

  _updateInfoStrip() {
    if (!this._infoPositionEl) {
      this._infoPositionEl = document.getElementById('current-time');
      this._infoWallclockEl = document.getElementById('wall-time');
    }

    const time = this.audio.getCurrentTime();
    const posText = this._formatTime(time);
    // Only touch DOM if text actually changed (avoids triggering Safari layout)
    if (posText !== this._lastInfoText) {
      this._infoPositionEl.textContent = posText;
      this._lastInfoText = posText;
    }

    // Time of day from the BWF timecode; the cell stays, empty, without one
    const info = this.wavInfos[0];
    const wallText = info?.bext ? this._getWallClock(time).slice(0, 8) : '--:--:--';
    if (wallText !== this._lastWallText) {
      this._infoWallclockEl.textContent = wallText;
      this._lastWallText = wallText;
    }
  }

  _getWallClock(positionSec) {
    const info = this.wavInfos[0];
    if (!info?.bext) return '';
    // Read the clock where the playhead is: any file of the session, gaps included
    const wall = this._wallClockAtSample(Math.round(positionSec * info.sampleRate));
    const totalSec = wall === null
      ? info.bext.timeReference / info.sampleRate + positionSec + this._tcOffsetHours * 3600
      : wall;
    const cs = Math.round((((totalSec % 86400) + 86400) % 86400) * 100) % 8640000;
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(Math.floor(cs / 360000))}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
  }

  /**
   * Set or clear the spectrogram's wall clock function based on current file's bext data.
   */
  _updateWallClockFn() {
    if (!this.spectrogram) return;
    const info = this.wavInfos[0];
    const prev = this.spectrogram.wallClockFn;
    if (info?.bext) {
      // Read the clock from whichever file the position falls in, so the axis
      // stays correct across files and past midnight.
      this.spectrogram.wallClockFn = (positionSec) => {
        const wall = this._wallClockAtSample(Math.round(positionSec * info.sampleRate));
        const totalSec = wall === null
          ? info.bext.timeReference / info.sampleRate + positionSec + this._tcOffsetHours * 3600
          : wall;
        const t = ((totalSec % 86400) + 86400) % 86400;
        return `${String(Math.floor(t / 3600)).padStart(2, '0')}:` +
               `${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:` +
               `${String(Math.floor(t % 60)).padStart(2, '0')}`;
      };
    } else {
      this.spectrogram.wallClockFn = null;
    }
    // Re-render if wall clock state changed (margin height changes)
    if (!!prev !== !!this.spectrogram.wallClockFn) {
      this.spectrogram.render();
    }
  }

  // --- Selection ---

  _updateSelectionUI(startSample, endSample) {
    const startEl = document.getElementById('selection-start');
    const endEl = document.getElementById('selection-end');
    const lengthEl = document.getElementById('selection-length');
    if (startSample === null) {
      startEl.value = endEl.value = lengthEl.value = '';
      this._syncLoop();
      this.commands?.refresh();
      return;
    }

    const sr = this.wavInfos[0].sampleRate;
    const fromSec = startSample / sr;
    const toSec = endSample / sr;

    if (this._selectionTimeBase() === 'wall') {
      startEl.value = this._formatWallPrecise(startSample);
      endEl.value = this._formatWallPrecise(endSample);
    } else {
      startEl.value = this._formatTime(fromSec);
      endEl.value = this._formatTime(toSec);
    }
    lengthEl.value = this._formatTime(toSec - fromSec);
    this._syncLoop();
    this.commands?.refresh();
  }

  /** Keep the audio loop in step with Loop mode and the current selection. */
  _syncLoop() {
    const sp = this.spectrogram;
    if (this._loopEnabled && sp && sp.selectionStart !== null && this.wavInfos.length > 0) {
      const sr = this.wavInfos[0].sampleRate;
      this.audio.setLoop(sp.selectionStart / sr, sp.selectionEnd / sr);
    } else {
      this.audio.clearLoop();
    }
  }

  /** Set the selection length in seconds, from its start (or the playhead if there is none). */
  _setSelectionLength(seconds) {
    if (!this._hasFile() || !(seconds > 0)) return false;
    const sp = this.spectrogram;
    const sr = this.wavInfos[0].sampleRate;
    const from = sp.selectionStart !== null ? sp.selectionStart : Math.floor(this.audio.getCurrentTime() * sr);
    const to = Math.min(from + Math.floor(seconds * sr), sp.totalSamples);
    if (to <= from) return false;
    sp.selectionStart = from;
    sp.selectionEnd = to;
    sp.render();
    this._updateSelectionUI(from, to);
    return true;
  }

  _onSelectionInput() {
    const fromStr = document.getElementById('selection-start').value;
    const toStr = document.getElementById('selection-end').value;
    if (!fromStr.trim() || !toStr.trim()) return;

    const sr = this.wavInfos[0].sampleRate;
    let fromSample, toSample;

    if (this._selectionTimeBase() === 'wall') {
      fromSample = this._wallInputToSample(fromStr);
      toSample = this._wallInputToSample(toStr);
    } else {
      const from = this._parseTime(fromStr);
      const to = this._parseTime(toStr);
      fromSample = from === null ? null : Math.floor(from * sr);
      toSample = to === null ? null : Math.floor(to * sr);
    }

    if (fromSample === null || toSample === null) {
      this._setStatus('Invalid time format');
      return;
    }
    if (toSample <= fromSample) {
      this._setStatus('Range end must be after the start');
      return;
    }

    this.spectrogram.selectionStart = fromSample;
    this.spectrogram.selectionEnd = toSample;
    this.spectrogram.render();
    this._updateSelectionUI(fromSample, toSample);

    const gapSec = this._gapSecondsWithin(fromSample, toSample);
    this._setStatus(gapSec > 0.5
      ? `Range set — ${this._formatTime((toSample - fromSample) / sr)} of audio, but ` +
        `${this._formatTime(gapSec)} is missing between recordings in this span`
      : `Range set — ${this._formatTime((toSample - fromSample) / sr)}`);
  }

  _toggleLoop() {
    this._loopEnabled = !this._loopEnabled;
    this._syncLoop();
    this._setStatus(this._loopEnabled ? 'Loop on: the selection repeats' : 'Loop off');
  }

  // --- Zoom to Selection / Trim ---

  _zoomToSelection() {
    if (!this.spectrogram || this.spectrogram.selectionStart === null) return;
    const start = this.spectrogram.selectionStart;
    const end = this.spectrogram.selectionEnd;
    if (end - start < 1) return;
    const pad = (end - start) * 0.05;
    this.spectrogram.setView(start - pad, end + pad);
  }

  _trimSelection() {
    if (!this.spectrogram || this.spectrogram.selectionStart === null) return;
    const start = this.spectrogram.selectionStart;
    const end = this.spectrogram.selectionEnd;
    if (end - start < 1) return;

    this.spectrogram.trimStart = start;
    this.spectrogram.trimEnd = end;

    // Clear selection and zoom to trim
    this.spectrogram.clearSelection();
    this._updateSelectionUI(null, null);
    this.spectrogram.setView(start, end);
    this._updateTrimUI();

    const sr = this.wavInfos[0].sampleRate;
    const dur = (end - start) / sr;
    this._setStatus(`Trimmed to ${this._formatTime(dur)} — press U or click Show all to restore`);
  }

  _untrimSession() {
    if (!this.spectrogram || this.spectrogram.trimStart === null) return;
    this.spectrogram.trimStart = null;
    this.spectrogram.trimEnd = null;
    this.spectrogram.fitAll();
    this._updateTrimUI();
    this._setStatus('Trim removed — full file restored');
  }

  _updateTrimUI() {
    this.commands?.refresh();
  }

  // --- Export ---

  /**
   * Split a timeline sample range into one read per source file, so a
   * selection spanning several recordings exports joined instead of coming
   * from the first file only.
   */
  _segmentsForRange(startSample, endSample) {
    const segments = [];
    for (const f of (this.spectrogram?.files || [])) {
      const fileEnd = f._timelineOffset + f.totalSamples;
      if (startSample >= fileEnd || endSample <= f._timelineOffset) continue;
      const from = Math.max(startSample, f._timelineOffset);
      const to = Math.min(endSample, fileEnd);
      segments.push({
        wavInfo: f,
        startSample: from - f._timelineOffset,
        numSamples: to - from
      });
    }
    return segments;
  }

  /**
   * Wall clock at a timeline sample, as seconds from midnight of the session's
   * FIRST day — running past 86400 for a recording that crosses midnight, so
   * calendar dates come out right.
   */
  _wallClockAtSample(sample) {
    const files = this.spectrogram?.files || [];
    for (let i = files.length - 1; i >= 0; i--) {
      const f = files[i];
      if (sample >= f._timelineOffset) {
        if (f._wallClockStart === null || f._wallClockStart === undefined) return null;
        return f._wallClockStart + (sample - f._timelineOffset) / f.sampleRate +
               (f._dayOffset || 0) * 86400 + this._tcOffsetHours * 3600;
      }
    }
    return null;
  }

  _hasWallClock() {
    const first = this.spectrogram?.files?.[0];
    return !!first && first._wallClockStart !== null && first._wallClockStart !== undefined;
  }

  _selectionTimeBase() {
    const sel = document.getElementById('selection-time-base');
    return sel && sel.value === 'wall' && this._hasWallClock() ? 'wall' : 'file';
  }

  /** Timeline sample -> HH:MM:SS.cc time of day. */
  _formatWallPrecise(sample) {
    const wall = this._wallClockAtSample(sample);
    if (wall === null) return '';
    const s = ((wall % 86400) + 86400) % 86400;
    const totalCs = Math.round(s * 100);
    const cs = totalCs % 100;
    const t = Math.floor(totalCs / 100);
    return `${String(Math.floor(t / 3600)).padStart(2, '0')}:` +
           `${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:` +
           `${String(t % 60).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  }

  /** HH:MM(:SS.cc) time of day typed by the user -> timeline sample. */
  _wallInputToSample(str) {
    const files = this.spectrogram?.files || [];
    const first = files[0];
    if (!this._hasWallClock()) return null;

    const parts = str.trim().split(':');
    let wall = null;
    if (parts.length === 3) {
      wall = parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
    } else if (parts.length === 2) {
      wall = parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60;
    }
    if (wall === null || isNaN(wall)) return null;
    // A typed time is on the corrected clock; the files keep the recorder's.
    wall = (((wall - this._tcOffsetHours * 3600) % 86400) + 86400) % 86400;

    // Roll the time of day onto the session's continuous clock, so a session
    // running past midnight resolves to the right day.
    const sessionStart = first._wallClockStart;
    let target = wall;
    let rolled = false;
    while (target < sessionStart) { target += 86400; rolled = true; }

    for (const f of files) {
      const fileStart = f._wallClockStart + (f._dayOffset || 0) * 86400;
      if (target >= fileStart && target < fileStart + f.duration) {
        return f._timelineOffset + Math.round((target - fileStart) * f.sampleRate);
      }
    }
    // Inside a gap between recordings: snap forward to the next real audio
    for (const f of files) {
      if (f._wallClockStart + (f._dayOffset || 0) * 86400 > target) return f._timelineOffset;
    }

    const last = files[files.length - 1];
    const sessionEnd = last._wallClockStart + (last._dayOffset || 0) * 86400 + last.duration;
    if (rolled && (sessionStart + 86400 - target) < (target - sessionEnd)) return 0;
    return this.spectrogram.totalSamples;
  }

  /** Wall-clock seconds missing between recordings inside a sample range. */
  _gapSecondsWithin(startSample, endSample) {
    let total = 0;
    for (const g of (this.spectrogram?.gaps || [])) {
      if (g.seconds > 0 && g.sampleInTimeline > startSample && g.sampleInTimeline < endSample) {
        total += g.seconds;
      }
    }
    return total;
  }

  _getExportRange() {
    const sp = this.spectrogram;
    let start, end;
    if (sp.selectionStart !== null) {
      start = sp.selectionStart;
      end = sp.selectionEnd;
    } else if (sp.trimStart !== null) {
      start = sp.trimStart;
      end = sp.trimEnd;
    } else {
      start = 0;
      end = sp.totalSamples;
    }
    return { startSample: start, endSample: end, numSamples: end - start };
  }

  _buildBextInfo(startSample, outputSampleRate) {
    const info = this.wavInfos[0];
    if (!info.bext) return null;
    // Wall clock at this point on the timeline, not file 0's start plus an
    // offset — the range may begin in any of the session's files.
    const startTotalSec = this._wallClockAtSample(startSample) ??
                          (info.bext.timeReference / info.sampleRate + this._tcOffsetHours * 3600);
    const daySeconds = ((startTotalSec % 86400) + 86400) % 86400;
    return {
      description: info.bext.description,
      originator: info.bext.originator,
      originatorReference: info.bext.originatorReference,
      originationDate: this._formatWallClockISO(info.bext.originationDate, startTotalSec).slice(0, 10),
      originationTime: this._formatHMS(startTotalSec),
      timeReference: Math.round(daySeconds * outputSampleRate),
    };
  }

  _formatHMS(totalSec) {
    totalSec = ((totalSec % 86400) + 86400) % 86400;   // a time of day, also for a negative clock offset
    const h = Math.floor(totalSec / 3600) % 24;
    const m = Math.floor((totalSec % 3600) / 60);
    const s = Math.floor(totalSec % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  _buildExportFilename(startSample, endSample, suffix = '') {
    const info = this.wavInfos[0];
    const startSec = this._wallClockAtSample(startSample);
    const endSec = this._wallClockAtSample(endSample - 1);
    if (info.bext && startSec !== null && endSec !== null) {
      const date = info.bext.originationDate;
      const startStr = this._formatWallClockISO(date, startSec);
      const endStr = this._formatWallClockISO(date, endSec);
      return `${startStr}--${endStr}${suffix}.wav`.replace(/[<>:"/\\|?*]/g, '_').replace(/^_/, '');
    }
    return `export_${this._formatTime(startSample / info.sampleRate).replace(/:/g, '-')}${suffix}.wav`;
  }

  _triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async _exportWav() {
    const { startSample, endSample } = this._getExportRange();
    await this._exportRange(startSample, endSample, this.wavInfos[0].sampleRate, '');
  }

  _updateExportSpeedButton() {
    this.commands?.refresh();
  }

  async _exportWavAtSpeed() {
    const rate = this.audio.playbackRate;
    if (rate === 1) return;
    const targetSR = Math.round(this.wavInfos[0].sampleRate * rate);
    const { startSample, endSample } = this._getExportRange();
    await this._exportRange(startSample, endSample, targetSR, `_${rate}x`);
  }

  /**
   * Export a timeline range, joining every source file it covers.
   */
  async _exportRange(startSample, endSample, outputSampleRate, suffix) {
    const segments = this._segmentsForRange(startSample, endSample);
    if (segments.length === 0) {
      this._setStatus('Nothing selected to export');
      return;
    }

    const info = segments[0].wavInfo;
    const totalSamples = endSample - startSample;
    const dataBytes = totalSamples * info.blockAlign;

    // A browser cannot reliably assemble a Blob of this size — the desktop
    // app streams the same export straight to disk.
    if (dataBytes > 0xFFFFFFFF) {
      this._setStatus(
        `Warning: this range is ${(dataBytes / 1e9).toFixed(1)} GB. ` +
        'Browsers usually fail above 4 GB — use the desktop app for exports this long. Trying anyway...'
      );
    } else {
      this._setStatus(`Exporting WAV${segments.length > 1 ? ` (joining ${segments.length} files)` : ''}...`);
    }

    try {
      const bextInfo = this._buildBextInfo(startSample, outputSampleRate);
      const blob = await WavParser.buildWavBlobFromSegments(segments, bextInfo, outputSampleRate);
      const filename = this._buildExportFilename(startSample, endSample, suffix);
      this._triggerDownload(blob, filename);

      const gapSec = this._gapSecondsWithin(startSample, endSample);
      const durStr = this._formatTime(totalSamples / info.sampleRate);
      let msg = `Exported: ${filename} (${durStr}` +
                `${segments.length > 1 ? `, ${segments.length} files joined` : ''})`;
      if (gapSec > 0.5) {
        msg += ` — note: ${this._formatTime(gapSec)} is missing between recordings in this span`;
      }
      this._setStatus(msg);
    } catch (err) {
      this._setStatus(`Export failed: ${err.message}`);
      console.error(err);
    }
  }

  /**
   * Export the current spectrogram view as a PNG with axes, labels, and branding.
   */
  _exportSpectrogramPNG() {
    if (!this.spectrogram) return;
    const sg = this.spectrogram;
    const srcCanvas = sg.canvas;
    if (!srcCanvas || !sg._lastBitmap) {
      this._setStatus('No spectrogram to export');
      return;
    }

    const scale = 2;
    const hasWallClock = !!sg.wallClockFn;
    const marginL = 60, marginT = 10, marginR = 10;
    const marginB = hasWallClock ? 56 : 42;
    const brandH = 28;
    const plotW = srcCanvas.width - 50; // original MARGIN_LEFT = 50
    const plotH = srcCanvas.height - sg._marginBottom;
    const totalW = marginL + plotW + marginR;
    const totalH = marginT + plotH + marginB + brandH;

    const exp = document.createElement('canvas');
    exp.width = totalW * scale;
    exp.height = totalH * scale;
    const ctx = exp.getContext('2d');
    ctx.scale(scale, scale);

    // Background
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, totalW, totalH);

    // Draw the spectrogram bitmap into the plot area
    ctx.drawImage(sg._lastBitmap, marginL, marginT, plotW, plotH);

    // Time axis
    const viewDuration = (sg.viewEnd - sg.viewStart) / sg.wavInfo.sampleRate;
    const timeStart = sg.viewStart / sg.wavInfo.sampleRate;
    ctx.fillStyle = '#999';
    ctx.strokeStyle = '#555';
    ctx.lineWidth = 1;
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const numTimeTicks = Math.max(2, Math.floor(plotW / 100));
    for (let i = 0; i <= numTimeTicks; i++) {
      const t = timeStart + (i / numTimeTicks) * viewDuration;
      const x = marginL + (i / numTimeTicks) * plotW;
      ctx.beginPath(); ctx.moveTo(x, marginT + plotH); ctx.lineTo(x, marginT + plotH + 5); ctx.stroke();
      ctx.fillText(sg._formatTime(t), x, marginT + plotH + 8);

      // Wall clock row
      if (hasWallClock) {
        ctx.fillStyle = '#7a9ec2';
        ctx.font = '9px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.fillText(sg.wallClockFn(t), x, marginT + plotH + 22);
        ctx.fillStyle = '#999';
        ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
      }
    }
    // Time axis label
    const timeLabelY = hasWallClock ? marginT + plotH + 40 : marginT + plotH + 28;
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.fillText(hasWallClock ? 'Time / Wall Clock' : 'Time', marginL + plotW / 2, timeLabelY);

    // Frequency axis
    ctx.fillStyle = '#999';
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const numFreqTicks = Math.max(2, Math.floor(plotH / 60));
    for (let i = 0; i <= numFreqTicks; i++) {
      const frac = i / numFreqTicks;
      let freq;
      if (sg.logScale && sg.freqMin > 0) {
        const logMin = Math.log10(sg.freqMin);
        const logMax = Math.log10(sg.freqMax);
        freq = Math.pow(10, logMin + frac * (logMax - logMin));
      } else {
        freq = sg.freqMin + frac * (sg.freqMax - sg.freqMin);
      }
      const y = marginT + plotH - frac * plotH;
      ctx.strokeStyle = '#555';
      ctx.beginPath(); ctx.moveTo(marginL - 5, y); ctx.lineTo(marginL, y); ctx.stroke();

      let label;
      if (freq >= 1000) label = (freq / 1000).toFixed(freq >= 10000 ? 0 : 1) + 'k';
      else label = Math.round(freq).toString();
      ctx.fillText(label, marginL - 8, y);
    }
    // Frequency axis label (rotated)
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.translate(12, marginT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Frequency (Hz)', 0, 0);
    ctx.restore();

    // Plot border
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(marginL, marginT, plotW, plotH);

    // Branding bar
    const by = totalH - brandH;
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fillRect(0, by, totalW, brandH);
    // Logo
    const logoPad = 12;
    const logoSize = 20;
    const logoX = logoPad;
    const logoY = by + (brandH - logoSize) / 2;
    let textOffsetX = logoPad;
    if (this._logoImg && this._logoImg.complete && this._logoImg.naturalWidth > 0) {
      ctx.drawImage(this._logoImg, logoX, logoY, logoSize, logoSize);
      textOffsetX = logoPad + logoSize + 6;
    }
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '11px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText('Sound Explorer', textOffsetX, by + brandH / 2);

    // File info and settings on the right side of branding bar
    const info = sg.wavInfo;
    const sr = info.sampleRate;
    const fftLabel = `FFT ${sg.fftSize}`;
    const windowLabel = sg.windowType;
    const rangeLabel = `${sg.freqMin}–${Math.round(sg.freqMax)} Hz`;
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    ctx.textAlign = 'right';
    ctx.fillText(`${sr} Hz \u00B7 ${fftLabel} \u00B7 ${windowLabel} \u00B7 ${rangeLabel} \u00B7 ${dateStr}`, marginL + plotW, by + brandH / 2);

    // Download
    exp.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const baseName = this.wavInfos[0]?.fileName?.replace(/\.wav$/i, '') || 'spectrogram';
      a.download = `${baseName}_spectrogram.png`;
      a.click();
      URL.revokeObjectURL(url);
      this._setStatus('Spectrogram PNG exported');
    }, 'image/png');
  }

  /**
   * @param {string} date - "YYYY-MM-DD" for the session's first day
   * @param {number} totalSec - seconds from that midnight; may exceed 86400
   *   for a recording that runs into following days
   */
  _formatWallClockISO(date, totalSec) {
    const dayOffset = Math.floor(totalSec / 86400);
    let d = (date || '2000-01-01').replace(/:/g, '-');
    if (dayOffset !== 0) {
      const [y, mo, day] = d.split('-').map(Number);
      const dt = new Date(y, mo - 1, day + dayOffset);
      d = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-` +
          `${String(dt.getDate()).padStart(2, '0')}`;
    }
    return `${d}T${this._formatHMS(totalSec)}`;
  }

  // --- Go To ---

  /** Jump to a typed time: a position in the session, or a time of day. */
  _goToTime(value, mode) {
    if (!this._hasFile()) return;
    let timeSec;
    if (mode === 'wall') {
      const sample = this._wallInputToSample(value);
      timeSec = sample === null ? null : sample / this.wavInfos[0].sampleRate;
    } else {
      timeSec = this._parseTime(value);
    }
    if (timeSec === null || isNaN(timeSec)) {
      this._setStatus(mode === 'wall' ? 'Type a time of day as HH:MM:SS' : 'Type a position as M:SS or seconds');
      return;
    }
    timeSec = Math.max(0, Math.min(timeSec, this.audio.getDuration()));
    this.audio.seek(timeSec);
    this.spectrogram.scrollToTime(timeSec);
    this.spectrogram.updatePlaybackCursor(timeSec);
    this._updateInfoStrip();
  }

  // --- Inspector (Regions / Metadata / Display / Analyzer) ---

  _toggleSidebar(tab) {
    const sidebar = document.getElementById('app-sidebar');
    const isOpen = sidebar.classList.contains('open');
    const currentTab = sidebar.querySelector('.sidebar-tab.active')?.dataset.tab;

    if (isOpen && currentTab === tab) {
      this._closeSidebar();
    } else {
      sidebar.classList.add('open');
      if (this._sidebarWidth !== 320) {
        sidebar.style.width = this._sidebarWidth + 'px';
        sidebar.style.minWidth = this._sidebarWidth + 'px';
      }
      this._switchSidebarTab(tab);
      if (tab === 'annotations') this._renderAnnotationsList();
      if (tab === 'metadata') this._populateMetadataForm();
      if (tab === 'spectrum') this._startSpectrumAnalyser();
    }
    this._resizeSidebar();
  }

  _closeSidebar() {
    const sidebar = document.getElementById('app-sidebar');
    sidebar.classList.remove('open');
    if (this._spectrumFullscreen) {
      this._spectrumFullscreen = false;
      sidebar.classList.remove('spectrum-fullscreen');
    }
    this._stopSpectrumAnalyser();
    this._resizeSidebar();
  }

  _switchSidebarTab(tab) {
    const sidebar = document.getElementById('app-sidebar');
    sidebar.querySelectorAll('.sidebar-tab').forEach(t => {
      t.classList.toggle('active', t.dataset.tab === tab);
    });
    sidebar.querySelectorAll('.sidebar-pane').forEach(p => {
      p.classList.toggle('active', p.dataset.tab === tab);
    });
    if (tab === 'metadata') this._populateMetadataForm();
    if (tab === 'spectrum') {
      this._startSpectrumAnalyser();
    } else {
      this._stopSpectrumAnalyser();
      if (this._spectrumFullscreen) {
        this._spectrumFullscreen = false;
        sidebar.classList.remove('spectrum-fullscreen');
      }
    }
  }

  _resizeSidebar() {
    setTimeout(() => {
      this.spectrogram._updateCanvasSize();
      this.spectrogram._tileCache.clear();
      this.spectrogram.render();
    }, 50);
    setTimeout(() => {
      this.spectrogram._updateCanvasSize();
      this.spectrogram._tileCache.clear();
      this.spectrogram.render();
    }, 250);
  }

  // ── Spectrum Analyser ─────────────────────────────────────────────

  _startSpectrumAnalyser() {
    if (this._spectrumRAF) return;
    const canvas = document.getElementById('spectrum-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const draw = () => {
      this._spectrumRAF = requestAnimationFrame(draw);

      // Get spectrum data from either live capture or audio engine
      let spec = null;
      if (this._liveCapture && this._liveCapture.isCapturing) {
        spec = this._liveCapture.getSpectrumData();
      } else if (this.audio && this.audio.isPlaying) {
        spec = this.audio.getSpectrumData();
      } else if (this.audio && this.audio.spectrumAnalyser) {
        spec = this.audio.getSpectrumData();
      }

      // Size canvas to container
      const wrap = canvas.parentElement;
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      const pad = { top: 8, right: 8, bottom: 20, left: 36 };
      const pw = w - pad.left - pad.right;
      const ph = h - pad.top - pad.bottom;

      ctx.clearRect(0, 0, w, h);

      // Axis range
      const dbMin = -120, dbMax = 0;
      const sampleRate = spec ? spec.sampleRate : (this.wavInfos[0]?.sampleRate || 48000);
      const nyquist = sampleRate / 2;
      const freqMin = Math.max(1, this._spectrumFreqMin || 20);
      const freqMax = Math.min(nyquist, this._spectrumFreqMax || nyquist);
      const logMin = Math.log10(freqMin);
      const logMax = Math.log10(freqMax);

      const freqToX = (f) => pad.left + ((Math.log10(f) - logMin) / (logMax - logMin)) * pw;
      const dbToY = (db) => pad.top + ((dbMax - db) / (dbMax - dbMin)) * ph;

      // Draw grid
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.font = '9px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(255,255,255,0.3)';

      // Frequency grid lines
      const freqTicks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000];
      for (const f of freqTicks) {
        if (f < freqMin || f > freqMax) continue;
        const x = freqToX(f);
        ctx.beginPath();
        ctx.moveTo(x, pad.top);
        ctx.lineTo(x, pad.top + ph);
        ctx.stroke();
        let label;
        if (f >= 1000) label = (f / 1000) + 'k';
        else label = String(f);
        ctx.fillText(label, x, pad.top + ph + 4);
      }

      // dB grid lines
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let db = dbMin; db <= dbMax; db += 20) {
        const y = dbToY(db);
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(pad.left + pw, y);
        ctx.stroke();
        ctx.fillText(db + '', pad.left - 4, y);
      }

      // Helper: hex color to rgba string
      const hexToRgba = (hex, a) => {
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return `rgba(${r},${g},${b},${a})`;
      };

      // Helper: draw a spectrum line from frequency data
      const drawLine = (data, binCount, sr, color, alpha, fill) => {
        const binHz = sr / (binCount * 2);
        ctx.beginPath();
        let started = false;
        for (let i = 1; i < binCount; i++) {
          const f = i * binHz;
          if (f < freqMin || f > freqMax) continue;
          const x = freqToX(f);
          const db = Math.max(dbMin, Math.min(dbMax, data[i]));
          const y = dbToY(db);
          if (!started) { ctx.moveTo(x, y); started = true; }
          else ctx.lineTo(x, y);
        }
        if (fill && started) {
          ctx.lineTo(freqToX(freqMax), dbToY(dbMin));
          ctx.lineTo(freqToX(freqMin), dbToY(dbMin));
          ctx.closePath();
          ctx.fillStyle = hexToRgba(color, alpha * 0.15);
          ctx.fill();
        }
        ctx.strokeStyle = hexToRgba(color, alpha);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      };

      // Draw saved lines (back to front)
      for (const line of this._spectrumSavedLines) {
        drawLine(line.data, line.binCount, line.sampleRate, line.color, 0.6, true);
      }

      // Draw current live spectrum
      if (spec && spec.data) {
        drawLine(spec.data, spec.binCount, spec.sampleRate, '#ffffff', 1, false);
      }
    };

    this._spectrumRAF = requestAnimationFrame(draw);
  }

  _stopSpectrumAnalyser() {
    if (this._spectrumRAF) {
      cancelAnimationFrame(this._spectrumRAF);
      this._spectrumRAF = null;
    }
  }

  _saveSpectrumLine() {
    // Get current spectrum data
    let spec = null;
    if (this._liveCapture && this._liveCapture.isCapturing) {
      spec = this._liveCapture.getSpectrumData();
    } else if (this.audio) {
      spec = this.audio.getSpectrumData();
    }
    if (!spec || !spec.data) {
      this._setStatus('No spectrum data — play audio or start live input');
      return;
    }

    const idx = this._spectrumSavedLines.length;
    const color = this._spectrumColors[idx % this._spectrumColors.length];
    this._spectrumSavedLines.push({
      data: new Float32Array(spec.data),
      binCount: spec.binCount,
      sampleRate: spec.sampleRate,
      color,
      label: `Capture ${idx + 1}`,
    });
    this._renderSpectrumLinesList();
  }

  _clearSpectrumLines() {
    this._spectrumSavedLines = [];
    this._renderSpectrumLinesList();
  }

  _deleteSpectrumLine(idx) {
    this._spectrumSavedLines.splice(idx, 1);
    this._renderSpectrumLinesList();
  }

  _renderSpectrumLinesList() {
    const list = document.getElementById('spectrum-lines-list');
    if (!list) return;
    list.innerHTML = '';
    this._spectrumSavedLines.forEach((line, i) => {
      const row = document.createElement('div');
      row.className = 'spectrum-line-item';

      const swatch = document.createElement('div');
      swatch.className = 'spectrum-line-swatch';
      swatch.style.background = line.color;

      const label = document.createElement('input');
      label.className = 'spectrum-line-label';
      label.type = 'text';
      label.value = line.label;
      label.addEventListener('change', () => { line.label = label.value; });

      const del = document.createElement('button');
      del.className = 'spectrum-line-del';
      del.textContent = '\u00D7';
      del.addEventListener('click', () => this._deleteSpectrumLine(i));

      row.appendChild(swatch);
      row.appendChild(label);
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  _initSidebarResize() {
    const sidebar = document.getElementById('app-sidebar');
    const handle = document.createElement('div');
    handle.className = 'sidebar-resize-handle';
    sidebar.prepend(handle);

    let startX, startW;
    const onMove = (e) => {
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const delta = startX - clientX;
      const newW = Math.max(200, Math.min(window.innerWidth * 0.8, startW + delta));
      sidebar.style.width = newW + 'px';
      sidebar.style.minWidth = newW + 'px';
      this._sidebarWidth = newW;
    };
    const onUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onUp);
      // Refresh spectrogram after resize
      if (this.spectrogram) {
        this.spectrogram._updateCanvasSize();
        this.spectrogram._tileCache.clear();
        this.spectrogram.render();
      }
    };
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      startX = e.clientX;
      startW = sidebar.offsetWidth;
      handle.classList.add('dragging');
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    handle.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
      startW = sidebar.offsetWidth;
      handle.classList.add('dragging');
      document.addEventListener('touchmove', onMove);
      document.addEventListener('touchend', onUp);
    });
  }

  _toggleSpectrumFullscreen() {
    const sidebar = document.getElementById('app-sidebar');
    this._spectrumFullscreen = !this._spectrumFullscreen;
    sidebar.classList.toggle('spectrum-fullscreen', this._spectrumFullscreen);

    const btn = document.getElementById('btn-spectrum-fullscreen');
    btn.title = this._spectrumFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen';
    btn.textContent = this._spectrumFullscreen ? '\u2716' : '\u26F6';

    // Refresh spectrogram when exiting fullscreen
    if (!this._spectrumFullscreen && this.spectrogram) {
      setTimeout(() => {
        this.spectrogram._updateCanvasSize();
        this.spectrogram._tileCache.clear();
        this.spectrogram.render();
      }, 50);
    }
  }

  /**
   * Render the spectrum analyser to a high-quality PNG with axes, legend, and branding.
   * Draws from scratch at a fixed export resolution rather than screen-grabbing.
   */
  _exportSpectrumPNG() {
    const sampleRate = this._liveCapture?.isCapturing
      ? this._liveCapture.sampleRate
      : (this.wavInfos[0]?.sampleRate || 48000);
    const nyquist = sampleRate / 2;
    const freqMin = Math.max(1, this._spectrumFreqMin || 20);
    const freqMax = Math.min(nyquist, this._spectrumFreqMax || nyquist);
    const dbMin = -120, dbMax = 0;
    const logMin = Math.log10(freqMin);
    const logMax = Math.log10(freqMax);

    const lines = this._spectrumSavedLines;
    // Check for live spectrum to include in legend
    let liveSpec = null;
    if (this._liveCapture?.isCapturing) liveSpec = this._liveCapture.getSpectrumData();
    else if (this.audio) liveSpec = this.audio.getSpectrumData();
    const hasLive = !!(liveSpec?.data);
    const legendItems = lines.length + (hasLive ? 1 : 0);
    const hasLegend = legendItems > 0;

    // Export dimensions (CSS pixels, then scaled by 2× for crisp output)
    const scale = 2;
    const pad = { top: 24, right: 20, bottom: 36, left: 52 };
    const plotW = 800;
    const plotH = 400;
    const legendLineH = 22;
    const legendPad = 12;
    const legendH = hasLegend ? legendPad + legendItems * legendLineH + legendPad : 0;
    const brandH = 28;
    const totalW = pad.left + plotW + pad.right;
    const totalH = pad.top + plotH + pad.bottom + legendH + brandH;

    const exp = document.createElement('canvas');
    exp.width = totalW * scale;
    exp.height = totalH * scale;
    const ctx = exp.getContext('2d');
    ctx.scale(scale, scale);

    // Background
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, totalW, totalH);

    // Coordinate helpers
    const freqToX = (f) => pad.left + ((Math.log10(f) - logMin) / (logMax - logMin)) * plotW;
    const dbToY = (db) => pad.top + ((dbMax - db) / (dbMax - dbMin)) * plotH;

    // Plot background
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(pad.left, pad.top, plotW, plotH);

    // Grid
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.45)';

    // Frequency grid + labels
    const freqTicks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const f of freqTicks) {
      if (f < freqMin || f > freqMax) continue;
      const x = freqToX(f);
      ctx.beginPath(); ctx.moveTo(x, pad.top); ctx.lineTo(x, pad.top + plotH); ctx.stroke();
      const label = f >= 1000 ? (f / 1000) + 'k' : String(f);
      ctx.fillText(label, x, pad.top + plotH + 5);
    }
    // Frequency axis label
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Frequency (Hz)', pad.left + plotW / 2, pad.top + plotH + 20);

    // dB grid + labels
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '10px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
    for (let db = dbMin; db <= dbMax; db += 20) {
      const y = dbToY(db);
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + plotW, y); ctx.stroke();
      ctx.fillText(db + ' dB', pad.left - 5, y);
    }

    // hex to rgba helper
    const hexToRgba = (hex, a) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return `rgba(${r},${g},${b},${a})`;
    };

    // Draw a spectrum line
    const drawLine = (data, binCount, sr, color, alpha, fill) => {
      const binHz = sr / (binCount * 2);
      ctx.beginPath();
      let started = false;
      for (let i = 1; i < binCount; i++) {
        const f = i * binHz;
        if (f < freqMin || f > freqMax) continue;
        const x = freqToX(f);
        const db = Math.max(dbMin, Math.min(dbMax, data[i]));
        const y = dbToY(db);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      if (fill && started) {
        ctx.lineTo(freqToX(freqMax), dbToY(dbMin));
        ctx.lineTo(freqToX(freqMin), dbToY(dbMin));
        ctx.closePath();
        ctx.fillStyle = hexToRgba(color, alpha * 0.15);
        ctx.fill();
      }
      ctx.strokeStyle = hexToRgba(color, alpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };

    // Draw saved lines
    for (const line of lines) {
      drawLine(line.data, line.binCount, line.sampleRate, line.color, 0.7, true);
    }

    // Draw current live spectrum if available
    if (hasLive) {
      drawLine(liveSpec.data, liveSpec.binCount, liveSpec.sampleRate, '#ffffff', 1, false);
    }

    // Plot border
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    // Legend
    if (hasLegend) {
      const ly = pad.top + plotH + pad.bottom;
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.beginPath(); ctx.moveTo(pad.left, ly); ctx.lineTo(pad.left + plotW, ly); ctx.stroke();

      ctx.font = '11px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      lines.forEach((line, i) => {
        const y = ly + legendPad + i * legendLineH + legendLineH / 2;
        ctx.fillStyle = line.color;
        ctx.fillRect(pad.left, y - 6, 14, 12);
        ctx.fillStyle = '#ccc';
        ctx.fillText(line.label, pad.left + 22, y);
      });

      if (hasLive) {
        const y = ly + legendPad + lines.length * legendLineH + legendLineH / 2;
        ctx.fillStyle = '#fff';
        ctx.fillRect(pad.left, y - 6, 14, 12);
        ctx.fillStyle = '#ccc';
        ctx.fillText('Live', pad.left + 22, y);
      }
    }

    // Branding bar at bottom
    {
      const by = totalH - brandH;
      ctx.fillStyle = 'rgba(255,255,255,0.04)';
      ctx.fillRect(0, by, totalW, brandH);
      const logoPad = 12;
      const logoSize = 20;
      const logoX = logoPad;
      const logoY = by + (brandH - logoSize) / 2;
      let textOffsetX = logoPad;
      if (this._logoImg && this._logoImg.complete && this._logoImg.naturalWidth > 0) {
        ctx.drawImage(this._logoImg, logoX, logoY, logoSize, logoSize);
        textOffsetX = logoPad + logoSize + 6;
      }
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.font = '11px Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('Sound Explorer', textOffsetX, by + brandH / 2);
      ctx.textAlign = 'right';
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      ctx.fillText(`${sampleRate} Hz \u00B7 ${dateStr}`, pad.left + plotW, by + brandH / 2);
    }

    // Download
    exp.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const specBaseName = this.wavInfos[0]?.fileName?.replace(/\.wav$/i, '') || 'spectrum';
      a.download = `${specBaseName}_spectrum.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, 'image/png');
  }

  _toggleAnnotationsPanel(forceShow) {
    // Legacy compat — routes to sidebar
    const sidebar = document.getElementById('app-sidebar');
    if (forceShow === false) {
      this._closeSidebar();
    } else {
      this._toggleSidebar('annotations');
    }
  }

  // The app keeps region bounds in samples (sessionStart / sessionEnd); the
  // saved list uses seconds, the same format as the desktop app.

  _initRegionList() {
    this.regionList = new RegionList(document.getElementById('annotations-list'), {
      show: (i) => this._showRegion(i),
      exportWav: (i) => this._exportRegionWav(i),
      remove: (i) => { this.annotations.splice(i, 1); this._regionsChanged(); },
      rename: (i, name) => {
        this.annotations[i].note = name;
        this._regionsChanged();
        this._setStatus(`Region renamed: "${name}"`);
      },
    });
    this.regionList.render([]);
  }

  _regionsChanged() {
    this.spectrogram.setAnnotations(this.annotations);
    this._renderAnnotationsList();
    this.commands?.refresh();
  }

  /** Wall-clock ISO strings for a sample range, or nulls without timecode. */
  _regionWallClock(startSample, endSample) {
    const first = this.spectrogram.files?.[0];
    const startSec = this._wallClockAtSample(startSample);
    // The end is exclusive: take the clock of the last sample and step past it,
    // so a region ending at a gap between files does not get the next file's time.
    const lastSec = this._wallClockAtSample(Math.max(startSample, endSample - 1));
    const sr = first.sampleRate;
    const endSec = lastSec === null ? null : Math.round((lastSec + 1 / sr) * sr) / sr;   // whole sample, no float drift
    if (!first?.bext || startSec === null || endSec === null) return { start: null, end: null };
    const date = first.bext.originationDate;
    return { start: this._formatWallClockISO(date, startSec), end: this._formatWallClockISO(date, endSec) };
  }

  /**
   * Add a region from the selection. It gets a default name and its name field
   * opens in the Regions list straight away, so typing renames it (the same
   * flow as the desktop app; see js/regions.js).
   */
  _addRegion() {
    const sp = this.spectrogram;
    if (!this._hasFile() || sp.selectionStart === null || sp.selectionEnd === null) {
      this._setStatus('Select a time range first');
      return;
    }
    const start = Math.min(sp.selectionStart, sp.selectionEnd);
    const end = Math.max(sp.selectionStart, sp.selectionEnd);
    const wall = this._regionWallClock(start, end);
    this.annotations.push({
      note: nextRegionName(this.annotations.map(a => a.note)),
      sessionStart: start,
      sessionEnd: end,
      wallClockStartISO: wall.start,
      wallClockEndISO: wall.end,
    });

    // Show it in the inspector, ready to be named
    const sidebar = document.getElementById('app-sidebar');
    if (!sidebar.classList.contains('open') || sidebar.querySelector('.sidebar-tab.active')?.dataset.tab !== 'annotations') {
      this._toggleSidebar('annotations');
    }
    this._regionsChanged();
    const sr = this.wavInfos[0].sampleRate;
    this._setStatus(`Region added (${this._formatTime((end - start) / sr)}). Type a name and press Enter.`);
    this.regionList.rename(this.annotations.length - 1);
  }

  _renderAnnotationsList() {
    document.getElementById('annotation-count').textContent = this.annotations.length;
    if (!this.regionList) return;
    const sr = this.wavInfos[0]?.sampleRate || 1;
    const clockTime = (iso) => (iso.split('T')[1] || iso);
    this.regionList.render(this.annotations.map(ann => {
      const segs = this._hasFile() ? this._segmentsForRange(ann.sessionStart, ann.sessionEnd) : [];
      return {
        name: ann.note,
        range: `${this._formatTime(ann.sessionStart / sr)} – ${this._formatTime(ann.sessionEnd / sr)}`,
        clock: ann.wallClockStartISO && ann.wallClockEndISO
          ? `${clockTime(ann.wallClockStartISO)} – ${clockTime(ann.wallClockEndISO)}` : '',
        detail: segs.map(seg => {
          const fsr = seg.wavInfo.sampleRate;
          return `${seg.wavInfo.fileName} [${this._formatTime(seg.startSample / fsr)}–${this._formatTime((seg.startSample + seg.numSamples) / fsr)}]`;
        }).join(', '),
      };
    }));
  }

  /** File name for one region's WAV, the same pattern as the desktop app. */
  _regionFileName(ann) {
    const base = ann.wallClockStartISO && ann.wallClockEndISO
      ? `${ann.wallClockStartISO}--${ann.wallClockEndISO}_${ann.note}` : ann.note;
    return base.replace(/[<>:"/\\|?*]/g, '_');
  }

  async _buildRegionWav(ann) {
    const segments = this._segmentsForRange(ann.sessionStart, ann.sessionEnd);
    if (segments.length === 0) throw new Error('the region is outside the loaded files');
    const sr = segments[0].wavInfo.sampleRate;
    return WavParser.buildWavBlobFromSegments(segments, this._buildBextInfo(ann.sessionStart, sr), sr);
  }

  async _exportRegionWav(index) {
    const ann = this.annotations[index];
    if (!ann) return;
    this._setStatus(`Exporting "${ann.note}"...`);
    try {
      const blob = await this._buildRegionWav(ann);
      const filename = `${this._regionFileName(ann)}.wav`;
      this._triggerDownload(blob, filename);
      this._setStatus(`Exported: ${filename}`);
    } catch (err) {
      this._setStatus(`Export failed: ${err.message}`);
      console.error(err);
    }
  }

  /**
   * Export every region as its own WAV. A browser cannot write into a folder
   * the way the desktop app does, so the files come as one ZIP download, with
   * the region list (regions.json) alongside them.
   */
  async _exportAllRegionsZip() {
    if (this.annotations.length === 0 || !this._hasFile()) {
      this._setStatus('No regions to export');
      return;
    }
    const info = this.wavInfos[0];
    const totalBytes = this.annotations.reduce((n, a) => n + (a.sessionEnd - a.sessionStart) * info.blockAlign, 0);
    if (totalBytes > ZIP_MAX_BYTES * 0.95) {
      this._setStatus(`The regions add up to ${(totalBytes / 1e9).toFixed(1)} GB, more than one ZIP download can hold (4 GB). ` +
        'Export them one by one, or use the desktop app.');
      return;
    }
    try {
      const entries = [];
      const used = new Set();
      let skipped = 0;
      for (let i = 0; i < this.annotations.length; i++) {
        const ann = this.annotations[i];
        this._setStatus(`Exporting ${i + 1}/${this.annotations.length}: "${ann.note}"...`);
        let blob;
        try { blob = await this._buildRegionWav(ann); } catch (err) { skipped++; console.error(err); continue; }
        let name = this._regionFileName(ann);
        for (let n = 2; used.has(name.toLowerCase()); n++) name = `${this._regionFileName(ann)} (${n})`;
        used.add(name.toLowerCase());
        entries.push({ name: `${name}.wav`, blob });
      }
      if (entries.length === 0) throw new Error('no region could be exported');
      entries.push({ name: 'regions.json', blob: new Blob([this._regionListJSON()], { type: 'application/json' }) });
      this._setStatus('Packing ZIP...');
      const zip = await buildZip(entries, (done, total) => this._setStatus(`Packing ZIP... ${done}/${total}`));
      const first = this.spectrogram.files?.[0]?.fileName || 'session';
      const filename = `${first.replace(/\.wav$/i, '')}_regions.zip`;
      this._triggerDownload(zip, filename);
      this._setStatus(`Exported ${entries.length - 1}/${this.annotations.length} regions to ${filename}` +
        (skipped ? ` (${skipped} skipped)` : ''));
    } catch (err) {
      this._setStatus(`Export failed: ${err.message}`);
      console.error(err);
    }
  }

  /** The region list in the format both apps save and load (times in seconds). */
  _regionListJSON() {
    const sr = this.wavInfos[0].sampleRate;
    const files = this.spectrogram.files || [];
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      session: {
        files: files.map(f => f.fileName),
        sampleRate: sr,
        date: files[0]?.bext?.originationDate || null,
        totalDuration: this.spectrogram.totalSamples / sr,
      },
      annotations: this.annotations.map(ann => ({
        note: ann.note,
        wallClockStart: ann.wallClockStartISO || null,
        wallClockEnd: ann.wallClockEndISO || null,
        sessionStart: ann.sessionStart / sr,
        sessionEnd: ann.sessionEnd / sr,
        segments: this._segmentsForRange(ann.sessionStart, ann.sessionEnd).map(seg => ({
          file: seg.wavInfo.fileName,
          startInFile: seg.startSample / seg.wavInfo.sampleRate,
          endInFile: (seg.startSample + seg.numSamples) / seg.wavInfo.sampleRate,
          originationDate: seg.wavInfo.bext?.originationDate || null,
        })),
      })),
    }, null, 2);
  }

  _exportAnnotations() {
    this._triggerDownload(new Blob([this._regionListJSON()], { type: 'application/json' }), 'annotations.json');
    this._setStatus(`Saved ${this.annotations.length} region${this.annotations.length !== 1 ? 's' : ''} to annotations.json`);
  }

  /**
   * Load a region list. Accepts the shared format ({ annotations: [...] },
   * times in seconds, also written by the desktop app) and the bare array
   * older versions of this app saved (times in samples).
   */
  async _importAnnotations(file) {
    if (!file || !this._hasFile()) return;
    try {
      const data = JSON.parse(await file.text());
      const sr = this.wavInfos[0].sampleRate;
      const total = this.spectrogram.totalSamples;
      const legacy = Array.isArray(data);
      const list = legacy ? data : data.annotations;
      if (!Array.isArray(list)) throw new Error('not a region list');
      const regions = [];
      for (const item of list) {
        const a = Number(item.sessionStart), b = Number(item.sessionEnd);
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        const start = Math.max(0, Math.min(total, Math.round(legacy ? a : a * sr)));
        const end = Math.max(0, Math.min(total, Math.round(legacy ? b : b * sr)));
        if (end <= start) continue;
        const wall = this._regionWallClock(start, end);
        regions.push({
          note: String(item.note || 'untitled'),
          sessionStart: start,
          sessionEnd: end,
          wallClockStartISO: wall.start,
          wallClockEndISO: wall.end,
        });
      }
      this.annotations = regions;
      this._regionsChanged();
      const dropped = list.length - regions.length;
      this._setStatus(`Loaded ${regions.length} region${regions.length !== 1 ? 's' : ''} from ${file.name}` +
        (dropped ? ` (${dropped} outside this session or invalid, skipped)` : ''));
    } catch (err) {
      this._setStatus(`Could not load regions from ${file.name}: ${err.message}`);
    }
  }

  // --- VU Meter ---

  _bigVURows = []; // [{cover, peakBar, track, dbLabel, peakHoldDb, peakHoldTime}]
  _bigVUVisible = true;
  _peakHoldDuration = 2000; // ms to hold peak before decay
  _peakDecayRate = 12;      // dB/s decay speed (IEC 60268-10 Type II: 20 dB / 1.7s ≈ 12 dB/s)

  _buildBigVUMeter(numChannels) {
    const container = document.getElementById('vu-meter-big');
    container.innerHTML = '';
    this._bigVURows = [];

    const labels = ['L', 'R', 'C', 'LFE', 'LS', 'RS'];

    for (let i = 0; i < numChannels; i++) {
      const row = document.createElement('div');
      row.className = 'vu-channel-row';

      const label = document.createElement('span');
      label.className = 'vu-channel-label';
      label.textContent = numChannels === 1 ? 'M' : (labels[i] || `${i + 1}`);
      row.appendChild(label);

      const trackWrap = document.createElement('div');
      trackWrap.className = 'vu-channel-track-wrap';

      const track = document.createElement('div');
      track.className = 'vu-channel-track';
      trackWrap.appendChild(track);

      const peakBar = document.createElement('div');
      peakBar.className = 'vu-channel-peak';
      peakBar.style.left = '0%';
      trackWrap.appendChild(peakBar);

      row.appendChild(trackWrap);

      const dbLabel = document.createElement('span');
      dbLabel.className = 'vu-channel-db';
      dbLabel.innerHTML = '<span class="vu-db-rms">-∞</span> / <span class="vu-db-peak">-∞</span>';
      row.appendChild(dbLabel);

      container.appendChild(row);
      this._bigVURows.push({
        peakBar, track, dbLabel,
        smoothedDb: -100,
        peakHoldDb: -100,
        peakHoldTime: 0,
      });
    }

    // dBFS scale row
    const scaleRow = document.createElement('div');
    scaleRow.className = 'vu-scale';

    const scaleSpacer = document.createElement('span');
    scaleSpacer.className = 'vu-scale-spacer';
    scaleRow.appendChild(scaleSpacer);

    const scaleTrack = document.createElement('div');
    scaleTrack.className = 'vu-scale-track';

    const marks = [-60, -48, -36, -24, -12, -6, -3, 0];
    for (const db of marks) {
      const mark = document.createElement('span');
      mark.className = 'vu-scale-mark';
      mark.style.left = ((db + 60) / 60 * 100) + '%';
      mark.textContent = db === 0 ? '0' : String(db);
      scaleTrack.appendChild(mark);
    }
    scaleRow.appendChild(scaleTrack);

    const dbSpacer = document.createElement('span');
    dbSpacer.className = 'vu-scale-db-spacer';
    dbSpacer.textContent = 'RMS / Peak';
    scaleRow.appendChild(dbSpacer);

    container.appendChild(scaleRow);

    // Restore visibility from previous state
    const saved = localStorage.getItem('bigVU');
    this._bigVUVisible = saved !== 'hidden';
    container.style.display = this._bigVUVisible ? 'flex' : 'none';
    this._updateVUButton();
  }

  _updateVUButton() {
    this.commands?.refresh();
  }

  _toggleBigVU() {
    this._bigVUVisible = !this._bigVUVisible;
    document.getElementById('vu-meter-big').style.display =
      this._bigVUVisible ? 'flex' : 'none';
    this._updateVUButton();
    localStorage.setItem('bigVU', this._bigVUVisible ? 'visible' : 'hidden');
  }

  _startVUMeter(live = false) {
    const bigRows = this._bigVURows;
    let lastTime = performance.now();
    let lastTextUpdate = 0;

    const update = (now) => {
      if (!live && !this.audio.isPlaying) return;
      if (live && (!this._liveCapture || !this._liveCapture.isCapturing)) return;
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      // Big per-channel VU — skip if hidden
      if (bigRows.length > 0 && this._bigVUVisible) {
        const channels = live
          ? [{ peak: this._livePeakDb, rms: this._liveRmsDb }]
          : this.audio.getChannelVUMeters();
        const updateText = (now - lastTextUpdate) > 150;
        if (updateText) lastTextUpdate = now;

        for (let i = 0; i < bigRows.length && i < channels.length; i++) {
          const ch = channels[i];
          const r = bigRows[i];

          // True-peak bar: instant attack, IEC 60268-10 decay (8.7 dB/s)
          const targetDb = Math.max(-100, ch.peak);
          if (targetDb > r.smoothedDb) {
            r.smoothedDb = targetDb;
          } else {
            r.smoothedDb = Math.max(r.smoothedDb - 8.7 * dt, targetDb);
          }
          const barW = Math.max(0, Math.min(100, (r.smoothedDb + 60) / 60 * 100));
          r.track.style.clipPath = `inset(0 ${100 - barW}% 0 0)`;

          // Peak hold: latch at highest value, hold, then decay
          if (ch.peak >= r.peakHoldDb) {
            r.peakHoldDb = ch.peak;
            r.peakHoldTime = now;
          } else if (now - r.peakHoldTime > this._peakHoldDuration) {
            r.peakHoldDb -= this._peakDecayRate * dt;
            if (r.peakHoldDb < -100) r.peakHoldDb = -100;
          }

          const peakW = Math.max(0, Math.min(100, (r.peakHoldDb + 60) / 60 * 100));
          r.peakBar.style.left = peakW + '%';

          // Throttle text updates to ~7 fps for readability
          if (updateText) {
            const peakText = r.peakHoldDb <= -100 ? ' -∞' : `${r.peakHoldDb.toFixed(1)}`;
            const rmsText = ch.rms <= -100 ? ' -∞' : `${ch.rms.toFixed(1)}`;
            r.dbLabel.innerHTML =
              `<span class="vu-db-rms">${rmsText}</span> / <span class="vu-db-peak">${peakText}</span>`;
          }
        }
      }

      this._vuRAF = requestAnimationFrame(update);
    };
    this._vuRAF = requestAnimationFrame(update);
  }

  _stopVUMeter() {
    if (this._vuRAF) cancelAnimationFrame(this._vuRAF);
    // Reset big VU bars
    for (const row of this._bigVURows) {
      row.track.style.clipPath = 'inset(0 100% 0 0)';
      row.peakBar.style.left = '0%';
      row.smoothedDb = -100;
      row.peakHoldDb = -100;
      row.peakHoldTime = 0;
      row.dbLabel.innerHTML = '<span class="vu-db-rms">-∞</span> / <span class="vu-db-peak">-∞</span>';
    }
  }

  // Info strip updates run on a separate setInterval to avoid polluting the RAF loop
  _infoInterval = null;

  _startInfoStripTimer() {
    this._stopInfoStripTimer();
    this._infoInterval = setInterval(() => {
      this._updateInfoStrip();
    }, 100);
  }

  _stopInfoStripTimer() {
    if (this._infoInterval) {
      clearInterval(this._infoInterval);
      this._infoInterval = null;
    }
  }

  // --- Helpers ---

  _showCanvasHint() {
    if (localStorage.getItem('hintShown')) return;
    localStorage.setItem('hintShown', '1');
    const hint = document.createElement('div');
    hint.className = 'canvas-hint';
    hint.innerHTML = 'Scroll to zoom &nbsp;&bull;&nbsp; Right-drag to pan &nbsp;&bull;&nbsp; Left-drag to select';
    document.getElementById('canvas-container').appendChild(hint);
    setTimeout(() => { hint.style.opacity = '0'; }, 5000);
    setTimeout(() => { hint.remove(); }, 5800);
  }

  _showComputing(show) {
    document.getElementById('computing-indicator').style.display = show ? '' : 'none';
  }

  async _renderSpectrogram() {
    this.spectrogram._tileCache.clear();
    this._showComputing(true);
    await this.spectrogram.render();
    this._showComputing(false);
  }

  _debouncedRender() {
    if (this._settingsTimer) clearTimeout(this._settingsTimer);
    this._showComputing(true);
    this._settingsTimer = setTimeout(async () => {
      this.spectrogram._tileCache.clear();
      await this.spectrogram.render();
      this._showComputing(false);
    }, 200);
  }

  _adjustSpecGain(delta) {
    const input = document.getElementById('spect-gain');
    const newVal = Math.max(0, Math.min(80, parseFloat(input.value) + delta));
    input.value = newVal;
    this._spectGain = newVal;
    this.spectrogram.dbMax = this._spectGain;
    this.spectrogram.dbMin = this._spectGain - this._spectRange;
    document.getElementById('spect-gain-value').textContent = `${newVal} dB`;
    this._debouncedRender();
  }

  _formatTime(seconds) {
    if (isNaN(seconds) || seconds === null) return '0:00.00';
    const cs = Math.round(Math.abs(seconds) * 100);
    const totalSec = Math.floor(cs / 100);
    const centis = cs % 100;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    const h = Math.floor(m / 60);
    const mm = m % 60;
    const sign = seconds < 0 ? '-' : '';
    if (h > 0) {
      return `${sign}${h}:${String(mm).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
    }
    return `${sign}${mm}:${String(s).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
  }

  _parseTime(str) {
    str = str.trim();
    // Try H:MM:SS.cc, M:SS.cc, M:SS, or plain seconds
    const parts = str.split(':');
    let seconds = 0;
    if (parts.length === 3) {
      seconds = parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseFloat(parts[2]);
    } else if (parts.length === 2) {
      seconds = parseInt(parts[0]) * 60 + parseFloat(parts[1]);
    } else {
      seconds = parseFloat(str);
    }
    return isNaN(seconds) ? null : seconds;
  }

  _formatFreq(freq) {
    if (freq >= 1000) {
      return `${(freq / 1000).toFixed(1)}kHz`;
    }
    return `${Math.round(freq)}Hz`;
  }

  _setStatus(msg) {
    document.getElementById('status').textContent = msg;
  }

  // --- Metadata editor ---

  _setupMetadataForm() {
    document.getElementById('frm-download').addEventListener('click', () => this._downloadFRM());
    document.getElementById('frm-add-mic').addEventListener('click', () => this._addMicRow());

    // Location presets
    document.getElementById('frm-loc-preset').addEventListener('change', (e) => {
      this._applyLocationPreset(e.target.value);
    });
    document.getElementById('frm-loc-save-preset').addEventListener('click', () => this._saveLocationPreset());
    document.getElementById('frm-loc-del-preset').addEventListener('click', () => this._deleteLocationPreset());
  }

  _populateMetadataForm() {
    if (!this.wavInfos.length) return;
    const info = this.wavInfos[0];

    // Auto-fill readonly fields
    document.getElementById('frm-eq-sr').value = info.sampleRate || '';
    document.getElementById('frm-eq-bits').value = info.bitsPerSample || '';

    // Status
    const status = document.getElementById('frm-status');
    if (this._metadataPopulated) {
      return; // already populated, don't overwrite user edits
    }

    // Try to populate from iXML
    if (info.ixml) {
      try {
        const ixmlMeta = parseIXML(info.ixml);
        const formData = ixmlToFormData(ixmlMeta);
        this._applyFormData(formData);
        status.textContent = 'Loaded from iXML chunk';
        this._metadataPopulated = true;
        return;
      } catch (e) {
        console.warn('iXML parse error:', e);
      }
    }

    // Populate from bext if available
    if (info.bext) {
      const b = info.bext;
      if (b.originationDate) {
        const start = `${b.originationDate}T${b.originationTime || '00:00:00'}`;
        document.getElementById('frm-dt-start').value = start;
      }
      status.textContent = 'Auto-populated from BWF';
    } else {
      status.textContent = 'No metadata found in file';
    }

    // Apply sticky defaults from localStorage
    this._applyMetadataDefaults();
    this._populateLocationPresets();
    this._metadataPopulated = true;
  }

  _applyFormData(fd) {
    if (!fd) return;
    const s = (id, val) => { if (val) document.getElementById(id).value = val; };
    const c = (id, val) => { if (val !== undefined) document.getElementById(id).checked = !!val; };

    // Session
    s('frm-title', fd.session?.title);
    s('frm-project', fd.session?.project);
    s('frm-recordist', fd.session?.recordist);
    s('frm-license', fd.session?.license);
    if (fd.session?.tags) {
      s('frm-tags', Array.isArray(fd.session.tags) ? fd.session.tags.join(', ') : fd.session.tags);
    }

    // Time
    s('frm-dt-start', fd.datetime?.start);
    s('frm-dt-end', fd.datetime?.end);
    s('frm-dt-tz', fd.datetime?.timezone);

    // Location
    s('frm-loc-name', fd.location?.name);
    s('frm-loc-region', fd.location?.region);
    if (fd.location?.latitude && fd.location?.longitude) {
      s('frm-loc-gps', `${fd.location.latitude}, ${fd.location.longitude}`);
    }
    s('frm-loc-elev', fd.location?.elevation_m);
    s('frm-loc-env', fd.location?.environment);

    // Conditions
    s('frm-cond-weather', fd.conditions?.weather);
    s('frm-cond-temp', fd.conditions?.temperature_c);
    s('frm-cond-hum', fd.conditions?.humidity_pct);
    s('frm-cond-wind', fd.conditions?.wind);
    s('frm-cond-noise', fd.conditions?.noise_floor);

    // Equipment
    s('frm-eq-model', fd.equipment?.recorder?.model);
    s('frm-eq-gain', fd.equipment?.recorder?.gain_db);
    s('frm-eq-hp', fd.equipment?.recorder?.highpass_hz);
    c('frm-eq-limiter', fd.equipment?.recorder?.limiter);
    c('frm-eq-phantom', fd.equipment?.recorder?.phantom_power);
    c('frm-eq-pip', fd.equipment?.recorder?.plug_in_power);
    s('frm-eq-setup', fd.equipment?.setup);
    if (fd.equipment?.accessories) {
      s('frm-eq-acc', Array.isArray(fd.equipment.accessories) ? fd.equipment.accessories.join(', ') : fd.equipment.accessories);
    }

    // Microphones
    if (fd.equipment?.microphones) {
      const list = document.getElementById('frm-mics-list');
      list.innerHTML = '';
      for (const mic of fd.equipment.microphones) {
        this._addMicRow(mic.id, mic.model, mic.type);
      }
    }

    // Channels
    if (fd.channels) {
      const list = document.getElementById('frm-channels-list');
      list.innerHTML = '';
      for (const [num, ch] of Object.entries(fd.channels)) {
        const row = document.createElement('div');
        row.className = 'frm-channel-row';
        row.innerHTML = `<span>Ch ${num}:</span>
          <input type="text" value="${ch.label || ''}" placeholder="Label" data-ch="${num}" data-field="label">
          <input type="text" value="${ch.source || ''}" placeholder="Source" data-ch="${num}" data-field="source">`;
        list.appendChild(row);
      }
    }

    // Notes
    s('frm-notes', fd.notes);
  }

  _readMetadataForm() {
    const g = (id) => document.getElementById(id)?.value?.trim() || '';
    const ch = (id) => document.getElementById(id)?.checked || false;

    const tagsStr = g('frm-tags');
    const tags = tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : [];

    const gpsStr = g('frm-loc-gps');
    let lat = '', lon = '';
    if (gpsStr) {
      const parts = gpsStr.split(',').map(s => s.trim());
      if (parts.length === 2) { lat = parts[0]; lon = parts[1]; }
    }

    const accStr = g('frm-eq-acc');
    const accessories = accStr ? accStr.split(',').map(a => a.trim()).filter(Boolean) : [];

    // Collect mic rows
    const mics = [];
    document.querySelectorAll('#frm-mics-list .frm-mic-row').forEach(row => {
      const inputs = row.querySelectorAll('input');
      if (inputs.length >= 3) {
        mics.push({ id: inputs[0].value.trim(), model: inputs[1].value.trim(), type: inputs[2].value.trim() });
      }
    });

    // Collect channels
    const channels = {};
    document.querySelectorAll('#frm-channels-list .frm-channel-row input').forEach(inp => {
      const num = inp.dataset.ch;
      if (!channels[num]) channels[num] = {};
      channels[num][inp.dataset.field] = inp.value.trim();
    });

    return {
      session: { title: g('frm-title'), project: g('frm-project'), recordist: g('frm-recordist'), license: g('frm-license'), tags },
      datetime: { start: g('frm-dt-start'), end: g('frm-dt-end'), timezone: g('frm-dt-tz') },
      location: { name: g('frm-loc-name'), region: g('frm-loc-region'), latitude: lat, longitude: lon, elevation_m: g('frm-loc-elev'), environment: g('frm-loc-env') },
      conditions: { weather: g('frm-cond-weather'), temperature_c: g('frm-cond-temp'), humidity_pct: g('frm-cond-hum'), wind: g('frm-cond-wind'), noise_floor: g('frm-cond-noise') },
      equipment: {
        recorder: { model: g('frm-eq-model'), sample_rate: g('frm-eq-sr'), bit_depth: g('frm-eq-bits'), gain_db: g('frm-eq-gain'), highpass_hz: g('frm-eq-hp'), limiter: ch('frm-eq-limiter'), phantom_power: ch('frm-eq-phantom'), plug_in_power: ch('frm-eq-pip') },
        microphones: mics,
        setup: g('frm-eq-setup'),
        accessories
      },
      channels,
      notes: g('frm-notes')
    };
  }

  _downloadFRM() {
    const data = this._readMetadataForm();
    rememberTags(document.getElementById('frm-tags').value);
    const text = serializeFRM(data);
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'session.frm.txt';
    a.click();
    URL.revokeObjectURL(url);
    this._setStatus('Downloaded session.frm.txt');

    // Save sticky defaults
    const rd = data.session?.recordist;
    if (rd) localStorage.setItem('frm-default-recordist', rd);
    const lic = data.session?.license;
    if (lic) localStorage.setItem('frm-default-license', lic);
    const tz = data.datetime?.timezone;
    if (tz) localStorage.setItem('frm-default-timezone', tz);
    const model = data.equipment?.recorder?.model;
    if (model) localStorage.setItem('frm-default-recorder', model);
  }

  _addMicRow(id, model, type) {
    const list = document.getElementById('frm-mics-list');
    const row = document.createElement('div');
    row.className = 'frm-mic-row';
    row.innerHTML = `
      <input type="text" placeholder="ID" value="${id || ''}">
      <input type="text" placeholder="Model" value="${model || ''}">
      <input type="text" placeholder="Type" value="${type || ''}">
      <button class="btn btn-small" onclick="this.parentElement.remove()">&times;</button>`;
    list.appendChild(row);
  }

  _applyMetadataDefaults() {
    const s = (id, key) => {
      const el = document.getElementById(id);
      if (el && !el.value) {
        const val = localStorage.getItem(key);
        if (val) el.value = val;
      }
    };
    s('frm-recordist', 'frm-default-recordist');
    s('frm-license', 'frm-default-license');
    s('frm-dt-tz', 'frm-default-timezone');
    s('frm-eq-model', 'frm-default-recorder');
  }

  _populateLocationPresets() {
    const presets = JSON.parse(localStorage.getItem('frm-location-presets') || '{}');
    const sel = document.getElementById('frm-loc-preset');
    sel.innerHTML = '<option value="">-- pick --</option>';
    for (const name of Object.keys(presets).sort()) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      sel.appendChild(opt);
    }
  }

  _applyLocationPreset(name) {
    if (!name) return;
    const presets = JSON.parse(localStorage.getItem('frm-location-presets') || '{}');
    const p = presets[name];
    if (!p) return;
    document.getElementById('frm-loc-name').value = p.name || '';
    document.getElementById('frm-loc-region').value = p.region || '';
    document.getElementById('frm-loc-gps').value = p.gps || '';
    document.getElementById('frm-loc-elev').value = p.elevation || '';
    document.getElementById('frm-loc-env').value = p.environment || '';
  }

  _saveLocationPreset() {
    const name = document.getElementById('frm-loc-name').value.trim();
    if (!name) { this._setStatus('Enter a location name first'); return; }
    const presets = JSON.parse(localStorage.getItem('frm-location-presets') || '{}');
    presets[name] = {
      name,
      region: document.getElementById('frm-loc-region').value.trim(),
      gps: document.getElementById('frm-loc-gps').value.trim(),
      elevation: document.getElementById('frm-loc-elev').value.trim(),
      environment: document.getElementById('frm-loc-env').value.trim()
    };
    localStorage.setItem('frm-location-presets', JSON.stringify(presets));
    this._populateLocationPresets();
    document.getElementById('frm-loc-preset').value = name;
    this._setStatus(`Saved location preset: ${name}`);
  }

  _deleteLocationPreset() {
    const sel = document.getElementById('frm-loc-preset');
    const name = sel.value;
    if (!name) return;
    const presets = JSON.parse(localStorage.getItem('frm-location-presets') || '{}');
    delete presets[name];
    localStorage.setItem('frm-location-presets', JSON.stringify(presets));
    this._populateLocationPresets();
    this._setStatus(`Deleted location preset: ${name}`);
  }

  /**
   * Get iXML string for embedding in exported WAV, or null if metadata not edited.
   */
  _getExportIXML() {
    if (!document.getElementById('frm-apply-export')?.checked) return null;
    if (!this._metadataPopulated) return null;
    const formData = this._readMetadataForm();
    rememberTags(document.getElementById('frm-tags').value);
    try {
      const ixmlMeta = formDataToIXML(formData, null, this.annotations);
      return buildIXML(ixmlMeta);
    } catch (e) {
      console.warn('Failed to build iXML for export:', e);
      return null;
    }
  }

  // --- Live Input ---

  async _startLive(deviceId = null) {
    try {
      // Stop any previous live session
      if (this._liveCapture) {
        this.spectrogram.stopLive();
        await this._liveCapture.stop();
      }

      // Stop file playback if active
      if (this.audio.isPlaying) this.audio.stop();

      this._liveCapture = new LiveCapture();

      // Populate input device selector
      const devices = await LiveCapture.getInputDevices();
      const sel = document.getElementById('select-input-device');
      sel.innerHTML = '';
      for (const d of devices) {
        const opt = document.createElement('option');
        opt.value = d.id;
        opt.textContent = d.label;
        sel.appendChild(opt);
      }
      if (deviceId) sel.value = deviceId;

      // Start capture
      await this._liveCapture.start(deviceId || sel.value || null);

      // Clear file state — live replaces file mode
      this.wavInfos = [];

      // Show main UI if hidden
      document.getElementById('drop-zone').style.display = 'none';
      document.getElementById('main-ui').style.display = 'grid';

      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      this.spectrogram._updateCanvasSize();

      // Clear wall clock (live mode uses system time in info strip instead)
      this.spectrogram.wallClockFn = null;

      // Update frequency controls
      const nyquist = this._liveCapture.sampleRate / 2;
      document.getElementById('max-freq').value = nyquist;
      this.spectrogram.freqMax = nyquist;
      this.spectrogram.freqMin = 0;
      document.getElementById('min-freq').value = 0;

      // Auto-switch to Blackman-Harris for live (best sidelobe suppression)
      this.spectrogram.windowType = 'blackman-harris';
      document.getElementById('fft-window').value = 'blackman-harris';

      // Connect spectrogram to live source
      this.spectrogram.setLiveSource(this._liveCapture);

      // Build and start VU meter for live input (mono)
      this._buildBigVUMeter(1);
      this._liveCapture.onLevelUpdate = (peak, rms) => {
        this._livePeakDb = peak > 0 ? 20 * Math.log10(peak) : -100;
        this._liveRmsDb = rms > 0 ? 20 * Math.log10(rms) : -100;
      };
      this._startVUMeter(true);

      this._updateUI();
      this._setStatus(`Live input: ${this._liveCapture.sampleRate} Hz`);
      this._updateLiveStatus();
    } catch (e) {
      console.error('Live input error:', e);
      if (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError') {
        this._setStatus('Microphone access denied — please allow microphone in your browser settings and try again');
      } else if (e.name === 'NotFoundError' || e.name === 'DevicesNotFoundError') {
        this._setStatus('No microphone found — please connect an audio input device');
      } else {
        this._setStatus(`Live input error: ${e.message}`);
      }
    }
  }

  async _stopLive() {
    let recordingBlob = null;
    if (this._liveCapture) {
      // Stop recording if active
      if (this._liveCapture.isRecording) {
        try {
          recordingBlob = this._liveCapture.stopRecording();
        } catch (e) {
          console.error('Failed to create recording blob:', e);
          this._liveCapture.isRecording = false;
        }
      }
      // Also grab any previously stopped recording
      if (!recordingBlob) recordingBlob = this._liveRecordingBlob;

      const sr = this._liveCapture.sampleRate;
      const totalSamples = this._liveCapture.totalSamples;

      this.spectrogram.stopLive();
      try {
        await this._liveCapture.stop();
      } catch (e) {
        console.warn('Error stopping live capture (ignored):', e);
      }
      this._liveCapture = null;

      // Stop VU meter
      this._stopVUMeter();
      this._livePeakDb = -100;
      this._liveRmsDb = -100;
      this._liveRecordingStartTime = null;

      if (this._liveInfoEls) {
        this._liveInfoEls.wall.textContent = '--:--:--';
        this._liveInfoEls.pos.textContent = '0:00.00';
        this._liveInfoEls.dur.textContent = '0:00';
        this._liveInfoEls.file.textContent = 'No session loaded';
        this._liveInfoEls = null;
        this._lastInfoText = this._lastWallText = '';
      }

      // If we have a recording, load it into file analysis mode
      if (recordingBlob) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const file = new File([recordingBlob], `live-recording-${ts}.wav`, { type: 'audio/wav' });
        await this._loadFiles([file]);
        this._liveRecordingBlob = null;
        this._updateUI();
        // Only show success if _loadFiles actually set wavInfos
        if (this.wavInfos && this.wavInfos.length > 0) {
          this._setStatus('Recording loaded — play, change speed, or export');
        }
        // otherwise _loadFiles already set an error status
        return;
      }

      // No recording — freeze spectrogram for exploration
      if (totalSamples > 0) {
        this.spectrogram.totalSamples = totalSamples;
        this.spectrogram.wavInfo = { sampleRate: sr, numChannels: 1, bitsPerSample: 16 };
        this.spectrogram.viewStart = 0;
        this.spectrogram.viewEnd = totalSamples;
      }
    }

    // If no files loaded and no frozen spectrogram, show drop zone
    if (!this.wavInfos || this.wavInfos.length === 0) {
      const hasFrozen = !!this.spectrogram?._lastBitmap;
      if (!hasFrozen) {
        document.getElementById('main-ui').style.display = 'none';
        document.getElementById('drop-zone').style.display = '';
      }
    }

    this._updateUI();
    this._setStatus('Live stopped — explore the spectrogram');
  }

  _toggleLiveRecord() {
    if (!this._liveCapture || !this._liveCapture.isCapturing) return;

    if (this._liveCapture.isRecording) {
      // Update visuals FIRST — before blob creation which can fail on large recordings
      this.spectrogram.stopRecordingRegion();
      this._liveRecordingStartTime = null;

      try {
        this._liveRecordingBlob = this._liveCapture.stopRecording();
      } catch (e) {
        console.error('Failed to create recording blob:', e);
        this._liveCapture.isRecording = false;
        this._liveRecordingBlob = null;
      }
      this._setStatus(this._liveRecordingBlob
        ? 'Recording ready — click Stop Live to play, change speed & export'
        : 'Recording failed — no audio data captured');
    } else {
      this._liveCapture.startRecording();
      this._liveRecordingStartTime = performance.now();
      this._liveRecordingBlob = null;
      this.spectrogram.startRecordingRegion();
      this._setStatus('Recording...');
    }
    this._updateUI();
  }

  _saveLiveRecording() {
    if (!this._liveRecordingBlob) return;
    const url = URL.createObjectURL(this._liveRecordingBlob);
    const a = document.createElement('a');
    a.href = url;
    const now = new Date();
    const ts = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `live-recording-${ts}.wav`;
    a.click();
    URL.revokeObjectURL(url);
    this._setStatus('Recording saved');
  }

  _updateLiveStatus() {
    if (!this._liveCapture || !this._liveCapture.isCapturing) return;

    // Cache DOM refs on first call
    if (!this._liveInfoEls) {
      this._liveInfoEls = {
        wall: document.getElementById('wall-time'),
        file: document.getElementById('file-info'),
        pos: document.getElementById('current-time'),
        dur: document.getElementById('duration'),
      };
      this._liveInfoEls.pos.textContent = '0:00.00';
      this._liveInfoEls.file.textContent = `Live input, ${this._liveCapture.sampleRate} Hz`;
      this._lastWallSec = -1;
    }

    // Wall clock — only update when seconds change
    const now = new Date();
    const sec = now.getSeconds();
    if (sec !== this._lastWallSec) {
      const totalSec = now.getHours() * 3600 + now.getMinutes() * 60 + sec;
      this._liveInfoEls.wall.textContent = this._formatHMS(totalSec);
      this._lastWallSec = sec;
    }

    if (this._liveCapture.isRecording && this._liveRecordingStartTime) {
      const elapsed = (performance.now() - this._liveRecordingStartTime) / 1000;
      this._liveInfoEls.pos.textContent = this._formatTime(elapsed);
      this._liveInfoEls.dur.textContent = 'recording';
    } else {
      this._liveInfoEls.dur.textContent = 'live';
    }

    requestAnimationFrame(() => this._updateLiveStatus());
  }
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
});

// --- Service Worker registration ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // updateViaCache: 'none' forces the browser to always fetch sw.js
    // from the network, bypassing HTTP cache for update checks.
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      // Check for updates immediately, then every 2 minutes
      reg.update().catch(() => {});
      setInterval(() => reg.update().catch(() => {}), 2 * 60 * 1000);

      // Also check when the user comes back to the tab
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });

      // A new SW is waiting — tell it to activate now
      const activateWaiting = () => {
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      };

      // If a new SW is already waiting when the page loads, activate it
      if (reg.waiting) activateWaiting();

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            // New version installed — activate immediately
            activateWaiting();
          }
        });
      });
    }).catch((err) => {
      console.error('SW registration failed:', err);
    });

    // When the new SW activates and takes over, reload the page
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });

    // Listen for messages from SW (e.g., version info)
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'SW_UPDATED') {
        console.log(`Service worker updated to v${event.data.version}`);
      }
    });

    // Proactive version check: fetch version.js directly from the server
    // and compare with the running version. If they differ, force-unregister
    // the old SW and hard-reload to break out of stale cache loops.
    // The random query param ensures this bypasses the SW cache (which matches
    // on full URL including query string — this URL won't match any cached entry).
    fetch(`./js/version.js?_nocache=${Date.now()}`, { cache: 'no-store' }).then(r => r.text()).then(text => {
      const match = text.match(/VERSION\s*=\s*'([^']+)'/);
      if (match && match[1] !== VERSION) {
        console.warn(`Version mismatch: running ${VERSION}, server has ${match[1]}. Forcing update.`);
        navigator.serviceWorker.getRegistration().then(reg => {
          if (reg) return reg.unregister();
        }).then(() => {
          // Clear all SW caches
          return caches.keys().then(keys =>
            Promise.all(keys.map(k => caches.delete(k)))
          );
        }).then(() => {
          window.location.reload();
        });
      }
    }).catch(() => {
      // Network unavailable — skip version check
    });
  });
}
