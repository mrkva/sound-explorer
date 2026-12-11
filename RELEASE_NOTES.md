## What's New in v0.10.0

This release is a redesign of both apps. The desktop app and the web app now share one layout, the same controls and the same keyboard shortcuts, so what you learn in one works in the other. If you know Audacity or Reaper, the screen should read the same way: transport on top, a time ruler above the spectrogram, an overview to scroll with at the bottom.

### New Features

#### Desktop & Web
- **New layout** — Transport, time readouts and selection fields sit in two rows at the top; settings moved into an inspector on the right with **Regions**, **Metadata**, **Display** and **Analyzer** tabs; a status bar at the bottom shows the session facts and messages
- **Time ruler and lanes** — The time axis is now a ruler above the spectrogram showing clock time and position together; click or drag on it to move the playhead. Below it, a **Files** lane shows where each recording starts and ends (click one to view it), and a **Regions** lane shows your regions (click one to select it)
- **Navigator** — The waveform overview at the bottom is now the scrollbar: drag the window to move through the session, drag its edges to zoom, click anywhere to jump there
- **Position and Clock readouts you can type into** — Click either readout (or press **G**) and type a time to jump to it
- **Loop is a mode** — The **Loop** button (or **L**) switches looping of the selection on and off. It is off by default
- **Regions** — Annotations are now called regions (the saved files are unchanged). Press **M** or **Add region** to create one from the selection and type its name straight away; click a name later to rename it. Each region can be shown, exported as WAV or deleted from the list
- **Menus and shortcuts from one list** — Every command has the same name and the same key in the desktop menu, the web menu bar and the shortcuts dialog
- **Theme follows the system** — Light or dark is chosen from your system setting until you pick one in **Display**
- **New typeface** — The interface is set in Inter, with fixed-width figures so times do not jitter

#### Web Only
- **Export all regions** — Downloads every region as its own WAV in one ZIP file, together with the region list
- **Export a single region** from the Regions list
- **Tag suggestions** — The metadata Tags field suggests tags you have used before
- **Clock offset** — Correct a recorder clock that was set to the wrong hour (for example UTC); applies to the display, export names and the timecode written into exports
- **Menu bar** — File, Edit, View, Transport, Regions and Help menus, as in the desktop app

### Changes

- **Making a selection no longer starts playback.** The playhead moves to the start of the selection; press **Space** to play it
- **Region lists are interchangeable** — Both apps now save the same region list file. The web app still opens lists saved by earlier versions
- **Zoom controls** — Zoom in and out are next to the navigator; **Fit view** and **Zoom to selection** are in the selection row

### Bug Fixes

#### Web Only
- **Fixed playback of multi-file sessions** — Only the first file of a session could be played. Playback, seeking and looping now cover the whole session. Files that differ in sample rate or channel count from the first file are reported and left out of playback
- **Fixed the clock readout after a gap between recordings** — The readout was calculated from the first file and drifted after a gap; it now reads the clock of the file under the playhead
- **Regions are cleared when other files are opened** instead of staying at positions that no longer mean anything

#### Desktop Only
- **Fixed an error when drawing regions** that appeared on every redraw once a region existed
- **Going to a region now fills the selection fields**, so it can be exported or zoomed like a typed selection

### Known Limitations

- The phone layout of the web app is a first pass: the top rows scroll sideways
- The web app’s help page still uses the old wording (“Annotations”)
- The web app does not yet load regions stored inside WAV files or in `session.frm.txt`; the desktop app does
