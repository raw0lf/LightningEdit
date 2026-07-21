# ⚡ LIGHTNING EDIT 3.1
Premiere Pro automatic editing tool for Amin Media.

## What's new in 3.1.2

- **Publisher connection fix on Mac.** If Adobe CEP's embedded Node HTTPS stack fails with `EBADF`, Lightning Edit securely retries through macOS curl. The API key is piped over stdin and never placed in process arguments or the temporary request body.
- **Current DeepSeek model.** DeepSeek configurations using the retiring `deepseek-chat` alias migrate to `deepseek-v4-flash` in non-thinking mode. Other providers and custom model choices are unchanged.
- **Connection test.** Settings > AI now includes a **Test AI connection** button.

## What's new in 3.1

- **🎙 Enhance Vox — one-click narration audio cleanup.** Select your narration audio and hit it: it stacks native Premiere audio effects on the selected clips — **De-esser**, a **Parametric EQ** tuned to the Vocal Enhancer curve, and the **Vocal Enhancer** effect on **Low Tone** — all with dialed-in settings baked in (no fiddling with effect dropdowns). Reorder the chain, toggle effects, add a gate, or attach your own saved `.prfpset` presets to override the defaults. Fully undoable.
- **Custom Buttons — build your own one-click buttons.** The Lil Shake idea, generalized: make as many buttons as you want, each applying a stack of **presets**, **named effects**, and/or **transitions** (auto-added at clip start and/or end, like RIZZ's Fold) to your selection. Configurable name + emoji, video or audio target. Buttons are colour-coded by what they do (effect / transition / audio) so the bar reads at a glance. Lil Shake ships as the first one.
- **🔪 Splitter** — recut selected clips at real shot boundaries with no other changes (Scene Scatter's plain-cut sibling).
- **Scene Scatter shuffle** — Scatter can now randomise the shot ORDER, not just add scale/flip variance, for a genuinely different recut.
- **Fixes** — RIZZ no longer doubles audio/transitions on contiguous clips; Publish is more robust (bounded transcription, JSON-repair + retry on the LLM reply); undo can no longer strand a clip past the sequence end.
- Some buttons were renamed: Silence → **Silencer**, Publish → **Publisher**, Split → **Splitter**.

## What's new in 3.0 (The AI UPDATE + More)

- **Macro system** — one-click clip treatments. Ships with **RIZZ**: Fold transition in/out, 3G Wonder Glow always on, Lil Shake optional, fold SFX aligned to the clip's head and tail. Every slot is toggleable and re-pointable to your own `.prfpset`/audio files in settings (picked files are copied to your user data dir, so the extension folder stays portable).
- **Settings panel** (gear icon) — show/hide every button, Blurify tuning, macro slot config, settings export/import. Persisted to `%APPDATA%\..\Roaming\Adobe\CEP\extensions\..` user-data JSON (survives updates).
- **Blurify fixed** — background duplicate is now video-only (no doubled audio, and it can't overwrite narration audio), and scale-to-fill is computed from real source dimensions with a configurable overshoot.
- **QC pass** (hidden by default) — 🧪 scans the timeline for gaps between clips, slivers (clips under a configurable frame count), offline media, and disabled-video-with-live-audio (and vice versa). Report appears in the panel; optionally drops `LE QC` sequence markers at each problem (marker set is one Undo batch).
- **Silence cut** — 🤫 exports the sequence audio to WAV (via an embedded export preset — zero setup, borrowed from the MIT-licensed [clean-cut](https://github.com/livvaa/clean-cut)), runs ffmpeg `silencedetect`, then per the **🤫 Silence cut settings section** (threshold dB, min length, padding): drops review-first `LE Silence` markers, cuts keeping gaps, cuts **and closes the gaps**, or **Mutes** (razors + disables the audio pieces — nothing deleted, fully panel-undoable). The review bar offers all three apply actions after marking. Ripple cuts are undone with Premiere's Ctrl+Z; the other modes are panel-undoable. **ffmpeg ships in `assets/bin/`** so users install nothing.
- **Transcription features (local, offline)** — powered by NVIDIA **Parakeet TDT 0.6B** in the Windows installer and **whisper.cpp** with Whisper Base English in the macOS installer. Both runtimes are bundled: no Python install, account, or internet connection is required for transcription.
  - **✂ Fillers** — transcribes the sequence, marks every filler word ("um, uh…" — list configurable) with review-first markers, then Cut / Cut + close gaps from the same panel bar as Silence. Prolonged "uhhhm"s are cut in full (bounded by the neighboring words). Optional: LLM-judged context fillers — "like"/"you know" occurrences are individually classified (quotative "I was like…" survives, filler ", like," gets cut).
  - **🔎 Find** — type a phrase, the playhead jumps to where it's spoken.
  - **💬 SRT** — export the transcript as captions (hidden by default; enable in Buttons). Optional AI extras in Settings > AI: **caption polish** (LLM fixes mis-heard names/terms, timings untouched) and **caption translations** (e.g. "spanish, hindi" → one SRT per language with the English timings, ready to upload as YouTube language tracks).
  - Long timelines are transcribed in 60 s chunks with live "chunk n/total" progress; transcripts are cached per session and reused where safe (Publish asks before reusing).
- **📦 Publish Kit (BYO-key AI)** — select your narration clips, hit Publish: re-exports and re-transcribes the final edit (never a stale transcript), uses the narration clip boundaries as chapter ground truth, and asks your LLM for chapter titles, a full description, tags, and 5–10 title options. Saved as a text file next to the project + shown in the panel with Copy all. Configure any OpenAI-compatible provider under Settings > AI (DeepSeek, OpenAI, local — base URL + key + model; no hardcoded provider). Button stays greyed out until configured.
- **🎯🔍 Smart Zoom — the all-in-one zoom button.** Zooms are applied Firecut-style: an adjustment layer lands on your topmost free track with the **Transform effect** keyframed through the curve engine (ramp in → hold → eased settle-out), so it affects everything underneath and your clips stay untouched. Three ways to use it:
  - **Clips selected** → zooms exactly those (mascot pops): ramps in after the clip lands and settles before it leaves (edge offset defaults to Fold's 0.7 s). No AI involved.
  - **A zoom adjustment layer selected** → *rebuilds* its keyframes to the layer's current length — resize a zoom by dragging the layer, select it, press the button. Also converts hand-made adjustment layers into zooms.
  - **Nothing selected** → the LLM ranks moments from the transcript (score + reason in the `LE Zoom` marker comments) with hard caps enforced in code: max per minute, max total, min gap between zooms, min score, and no zooms in the hand-edited intro. You prune markers, then Apply. Three motion styles, picked per moment: **in** (punch + hold + eased settle), **out** (start punched, settle immediately), **pan** (punch with a slow lateral drift for longer beats).
- **Zoomify / Punch-in / Shift** (hidden by default) — the clip-level curve tools: Zoomify keyframes the selected clip's own Motion Scale through the curve editor (useful when the zoom must live on the clip, e.g. for nesting), Punch-in razors at the playhead and scales downstream, Shift nudges/snaps Position. The draggable bezier **curve editor** with New/Duplicate/Rename/Delete presets lives in the Zoomify settings and powers Smart Zoom's curves too.
- **🧩 Scene Scatter** — select clip(s) of long contiguous footage; ffmpeg scene-detects the *source media* and marks every real shot boundary (`LE Scatter` markers, slivers under 12 frames merged away). Prune the markers, hit **Apply scatter**: it razors at the surviving boundaries and gives each shot a subtle treatment — random scale variance (100–104 % default), optional horizontal flips, and (on by default) a **shuffle** of the shot playback order — so the result reads as a genuinely different edit, not a glitch. Threshold, min shot length, variance range, flip chance, and shuffle toggle all in settings. Undo with Ctrl+Z.
- **🔪 Scene Split** — the plain-cut sibling of Scatter: same shot-boundary detection and review-first marker flow, but only razors at the boundaries. No scale, no flips, no reordering — clips stay exactly where and in the order they already are. Has its own threshold / min-shot-length settings. On by default.
- **🔁✂ Retake removal (AI, hidden by default)** — finds near-duplicate narration sentences (re-recorded takes), confirms with the LLM that they're retakes and not intentional repetition, then marks the *earlier* take for the standard review-first cut flow.
- **Undo rebuilt** — every operation records an action journal; Undo reverses the whole batch as one unit and reports anything it could not reverse instead of half-undoing. Silence/filler cuts (keep-gaps mode) are fully undoable, audio included; ripple cuts use Premiere's Ctrl+Z.
- **JSON bridge** — all panel↔host calls are `LE_*` functions taking/returning JSON `{ok, data, error}`.

## Dev install (Windows, this machine)

The live copy is `%APPDATA%\Adobe\CEP\extensions\com.amin.lightningedit` (per-user dir — writable without admin; Premiere loads it the same as the Program Files location). **Delete the old copy in `C:\Program Files (x86)\Common Files\Adobe\CEP\extensions\` (needs admin) or Premiere will see two panels with the same ID.** PlayerDebugMode must be enabled (run `Unlock.reg`). After editing files, close and reopen the panel (or restart Premiere for `script.jsx` changes).

## Bundled assets

`assets/presets/` — fold.prfpset, wonder-glow.prfpset, lil-shake.prfpset • `assets/sfx/` — fold-in.wav. Runtime assets are added per platform when the release installer is built: Windows bundles ffmpeg + Parakeet, while macOS bundles universal ffmpeg + whisper.cpp binaries and the Whisper Base English model. All are referenced by relative path so the installed panel requires no separate dependency setup.

---

## 📥 How to Install for WINDOWS

1. **[Click here to Download Windows Installer](https://github.com/raw0lf/LightningEdit/releases/download/v3.1.0/Install_Lightning_Edit_v3.1.exe)**
2. Open the file. It's a large download (~900 MB) — the installer bundles ffmpeg and the offline transcription model so nothing else needs to be downloaded separately.
3. If Windows warns you, click **More Info** > **Run Anyway**.
4. Close Premiere Pro first if it's open, then run the installer. It installs to your per-user CEP extensions folder (no admin needed) and enables PlayerDebugMode automatically.
5. Open Premiere Pro — the panel is under **Window > Extensions > Lightning Edit**.

*(Building the installer yourself: see `installer/LightningEdit.iss`, compiled with [Inno Setup 6](https://jrsoftware.org/isinfo.php).)*

---

## 🍎 How to Install on Mac

1. **[Click here to Download the macOS Installer](https://github.com/raw0lf/LightningEdit/releases/download/v3.1.2/Install_Lightning_Edit_v3.1.2_macOS.pkg)**
2. Close Premiere Pro, then double-click the downloaded package (about 150 MB) and follow the installer. Enter your Mac password when prompted.
3. Because this package is not yet Apple-notarized, macOS may block the first launch. After trying to open it, go to **System Settings > Privacy & Security**, scroll to **Security**, click **Open Anyway**, and confirm. [Apple says](https://support.apple.com/guide/mac-help/mh40616/mac) this option remains available for about one hour after the blocked attempt.
4. Finish the installer, then restart Premiere Pro. Open **Window > Extensions > Lightning Edit**.

The installer supports both Apple Silicon and Intel Macs. It copies Lightning Edit to `/Library/Application Support/Adobe/CEP/extensions/`, enables Adobe PlayerDebugMode, and bundles FFmpeg plus offline speech-to-text automatically. No Homebrew, Python, Terminal commands, or manual file copying are required.

Your AI API key is stored only in Lightning Edit's private per-user settings file (never in the extension source). Settings exports intentionally leave the key blank, so enter it again after importing settings on another computer.

*(Building the installer yourself: on a Mac with Xcode Command Line Tools and CMake, run `./installer/macos/build-macos-installer.sh`. Missing Mac runtime dependencies are downloaded, verified, and built automatically. The package and SHA-256 checksum are written to `dist/`.)*
