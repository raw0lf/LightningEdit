// Lightning Edit 2.0 — Tier 2 local audio pipeline (panel side).
// Dependency detection (ffmpeg / faster-whisper), sequence-audio export
// orchestration, and ffmpeg silence detection. All processing is LOCAL via
// Node child_process; ExtendScript only renders the WAV and executes cuts.
var LETier2 = (function () {
    'use strict';
    var cs = new CSInterface();
    var nodeRequire = (window.cep_node && window.cep_node.require) ||
        (typeof require === "function" ? require : null);
    var cp = nodeRequire ? nodeRequire("child_process") : null;
    var fs = nodeRequire ? nodeRequire("fs") : null;
    var os = nodeRequire ? nodeRequire("os") : null;
    var isWindows = os && os.platform ? os.platform() === "win32" : false;

    var dataDir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
    var extRoot = cs.getSystemPath(SystemPath.EXTENSION).replace(/\\/g, "/");

    // ------------------------------------------------------------------
    // Dependency detection (graceful degradation per the brief):
    // explicit settings path first, then PATH, then known CLI aliases.
    // Results are cached per panel session.
    // ------------------------------------------------------------------
    var depsCache = null;

    function probeCommand(cmd, args) {
        if (!cp) return { ok: false, detail: "Node.js unavailable in this panel." };
        try {
            var res = cp.spawnSync(cmd, args, { timeout: 8000, windowsHide: true, encoding: "utf8" });
            if (res.error) return { ok: false, detail: String(res.error.message || res.error) };
            if (res.status !== 0 && !res.stdout && !res.stderr) {
                return { ok: false, detail: "exit code " + res.status };
            }
            var first = String(res.stdout || res.stderr || "").split("\n")[0].slice(0, 120);
            return { ok: true, detail: first };
        } catch (e) {
            return { ok: false, detail: e.message };
        }
    }

    function detect(tier2Settings, force) {
        if (depsCache && !force) return depsCache;
        var out = { ffmpeg: null, whisper: null };

        // Search order: explicit settings path → BUNDLED copy in assets/bin
        // (ships with the extension so nontechnical users install nothing) →
        // PATH.
        var ffCandidates = [];
        if (tier2Settings.ffmpegPath) ffCandidates.push(tier2Settings.ffmpegPath);
        var bundledFf = extRoot + "/assets/bin/" + (isWindows ? "ffmpeg.exe" : "ffmpeg");
        if (fs && fs.existsSync(bundledFf)) ffCandidates.push(bundledFf);
        if (!isWindows) {
            // GUI apps do not reliably inherit the shell PATH on macOS.
            // Check the two standard Homebrew locations before plain PATH.
            ffCandidates.push("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg");
        }
        ffCandidates.push("ffmpeg");
        for (var i = 0; i < ffCandidates.length; i++) {
            var r = probeCommand(ffCandidates[i], ["-version"]);
            if (r.ok) { out.ffmpeg = { cmd: ffCandidates[i], version: r.detail }; break; }
        }

        // ASR engines, both bundled under assets/bin/ (no Python, single exes):
        //   parakeet/   sherpa-onnx-offline.exe + NVIDIA Parakeet TDT 0.6B int8
        //               ONNX model dir (fast + accurate on normal CPUs)
        //   whispercpp/ whisper-cli[.exe] + ggml-base.bin (compact fallback)
        // An explicit whisperCmd override is treated as a whisper.cpp-style CLI.
        var engine = tier2Settings.asrEngine || "auto";
        var parakeetExe = extRoot + "/assets/bin/parakeet/sherpa-onnx-offline" + (isWindows ? ".exe" : "");
        var parakeetModel = extRoot + "/assets/bin/parakeet/model";
        var whisperExe = extRoot + "/assets/bin/whispercpp/whisper-cli" + (isWindows ? ".exe" : "");
        var whisperModel = extRoot + "/assets/bin/whispercpp/ggml-base.bin";
        var haveParakeet = fs && fs.existsSync(parakeetExe) && fs.existsSync(parakeetModel);
        var haveWhisperCpp = fs && fs.existsSync(whisperExe) && fs.existsSync(whisperModel);
        if (tier2Settings.whisperCmd) {
            var wOverride = probeCommand(tier2Settings.whisperCmd, ["--help"]);
            var overrideModel = tier2Settings.whisperModel || (haveWhisperCpp ? whisperModel : null);
            if (wOverride.ok) out.whisper = { engine: "whispercpp", cmd: tier2Settings.whisperCmd, model: overrideModel };
        } else if ((engine === "parakeet" || engine === "auto") && haveParakeet) {
            out.whisper = { engine: "parakeet", cmd: parakeetExe, model: parakeetModel };
        } else if ((engine === "whispercpp" || engine === "auto") && haveWhisperCpp) {
            out.whisper = { engine: "whispercpp", cmd: whisperExe, model: whisperModel };
        }

        depsCache = out;
        return out;
    }

    // ------------------------------------------------------------------
    // Sequence audio export. The host renders the CURRENT sequence audio to
    // a WAV in the data dir; timestamps in that WAV are sequence timestamps
    // by definition. Needs a user-saved .epr WAV preset (see settings note).
    // Returns a Promise of {wavPath, fingerprint}.
    // ------------------------------------------------------------------
    // rangeOpts (optional): {inSec, outSec, soloAudioTracks} — export only that
    // span with only those audio tracks audible. Resolves {wavPath, fingerprint,
    // offsetSec}: WAV timestamps + offsetSec = sequence time.
    function exportSequenceAudio(tier2Settings, rangeOpts) {
        return new Promise(function (resolve, reject) {
            if (!fs) { reject(new Error("Node.js unavailable — cannot export audio.")); return; }
            // The host embeds a WAV .epr and writes it to a temp file itself
            // (clean-cut's approach) — a user-configured preset only overrides.
            var presetPath = null;
            if (tier2Settings.audioPresetPath && fs.existsSync(tier2Settings.audioPresetPath)) {
                presetPath = tier2Settings.audioPresetPath;
            }
            if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
            var wavPath = dataDir + "/sequence-audio-" + Date.now() + ".wav";
            var payload = {
                outPath: isWindows ? wavPath.replace(/\//g, "\\") : wavPath,
                presetPath: presetPath
            };
            if (rangeOpts) {
                payload.inSec = rangeOpts.inSec;
                payload.outSec = rangeOpts.outSec;
                payload.soloAudioTracks = rangeOpts.soloAudioTracks || null;
            }
            LEBridge.call("LE_exportAudio", payload).then(function (res) {
                if (!res.ok) { reject(new Error(res.error)); return; }
                // exportAsMediaDirect may return before the file is flushed —
                // poll briefly for existence + a stable size.
                var tries = 0;
                var lastSize = -1;
                (function poll() {
                    tries++;
                    var size = -1;
                    try { if (fs.existsSync(wavPath)) size = fs.statSync(wavPath).size; } catch (e) { }
                    if (size > 0 && size === lastSize) {
                        resolve({ wavPath: wavPath, fingerprint: res.data.fingerprint, offsetSec: res.data.offsetSec || 0 });
                        return;
                    }
                    lastSize = size;
                    if (tries > 120) { // ~60s
                        reject(new Error("Audio export timed out — the WAV never appeared at " + wavPath));
                        return;
                    }
                    setTimeout(poll, 500);
                }());
            });
        });
    }

    // ------------------------------------------------------------------
    // ffmpeg silence detection. Runs silencedetect on the exported WAV and
    // parses silence_start/silence_end lines from stderr.
    // Returns a Promise of [{start, end}] in SEQUENCE seconds.
    // ------------------------------------------------------------------
    function detectSilences(ffmpegCmd, wavPath, thresholdDb, minSilenceSec) {
        return new Promise(function (resolve, reject) {
            if (!cp) { reject(new Error("Node.js unavailable.")); return; }
            var args = [
                "-hide_banner", "-nostats",
                "-i", wavPath,
                "-af", "silencedetect=noise=" + thresholdDb + "dB:d=" + minSilenceSec,
                "-f", "null", "-"
            ];
            var proc = cp.spawn(ffmpegCmd, args, { windowsHide: true });
            var stderr = "";
            proc.stderr.on("data", function (d) { stderr += d.toString(); });
            proc.on("error", function (e) { reject(new Error("ffmpeg failed to start: " + e.message)); });
            proc.on("close", function (code) {
                if (code !== 0 && stderr.indexOf("silence") === -1) {
                    reject(new Error("ffmpeg exited with code " + code + ": " + stderr.slice(-300)));
                    return;
                }
                var silences = [];
                var pending = null;
                var lines = stderr.split("\n");
                for (var i = 0; i < lines.length; i++) {
                    var mStart = lines[i].match(/silence_start:\s*([\d.]+)/);
                    var mEnd = lines[i].match(/silence_end:\s*([\d.]+)/);
                    if (mStart) pending = parseFloat(mStart[1]);
                    if (mEnd && pending !== null) {
                        silences.push({ start: pending, end: parseFloat(mEnd[1]) });
                        pending = null;
                    }
                }
                // Trailing silence with no silence_end (file ends silent).
                if (pending !== null) silences.push({ start: pending, end: null });
                resolve(silences);
            });
        });
    }

    // Shrink each silence by padSec on both sides (keep natural air around
    // speech) and drop ranges that collapse below a frame or so.
    function padSilences(silences, padSec, minKeepSec) {
        var out = [];
        for (var i = 0; i < silences.length; i++) {
            var s = silences[i].start + padSec;
            var e = (silences[i].end === null) ? null : silences[i].end - padSec;
            if (e !== null && e - s < (minKeepSec || 0.1)) continue;
            out.push({ start: s, end: e });
        }
        return out;
    }

    // ------------------------------------------------------------------
    // Transcription (Parakeet TDT 0.6B via bundled sherpa-onnx).
    // Output format (verified against the real binary): last stdout line is
    // JSON with "text", "tokens" (BPE pieces, leading space = word start),
    // "timestamps" (per-token start secs) and "durations" (per-token secs).
    // Fold tokens into words: [{w, start, end}] in SEQUENCE seconds (the WAV
    // is a sequence export, so WAV time == sequence time).
    // ------------------------------------------------------------------
    function foldTokensToWords(res) {
        var words = [];
        var cur = null;
        for (var i = 0; i < res.tokens.length; i++) {
            var tok = res.tokens[i];
            var start = res.timestamps[i];
            var dur = (res.durations && res.durations[i]) || 0;
            var isWordStart = tok.charAt(0) === " " || cur === null;
            if (isWordStart) {
                if (cur) words.push(cur);
                cur = { w: tok.replace(/^ /, ""), start: start, end: start + dur };
            } else {
                cur.w += tok;
                cur.end = start + dur;
            }
        }
        if (cur) words.push(cur);
        // Strip trailing punctuation from the word text (keep timing).
        for (var w = 0; w < words.length; w++) {
            words[w].clean = words[w].w.replace(/[.,!?;:]+$/, "").toLowerCase();
        }
        return words;
    }

    // Run the Parakeet binary on ONE wav (must be short enough — see
    // transcribe() for the chunking that guarantees that).
    function transcribeParakeetOne(deps, wavPath) {
        return new Promise(function (resolve, reject) {
            var exeDir = deps.whisper.cmd.replace(/\/[^\/]*$/, "");
            var model = deps.whisper.model;
            var args = [
                "--encoder=" + model + "/encoder.int8.onnx",
                "--decoder=" + model + "/decoder.int8.onnx",
                "--joiner=" + model + "/joiner.int8.onnx",
                "--tokens=" + model + "/tokens.txt",
                "--model-type=nemo_transducer",
                "--num-threads=4",
                wavPath
            ];
            // cwd MUST be the exe's dir — onnxruntime.dll resolves from there.
            var proc = cp.spawn(deps.whisper.cmd, args, { windowsHide: true, cwd: exeDir });
            // The result JSON is on STDOUT; keep stderr separate — mixing the
            // streams interleaves mid-line on long outputs and corrupts the
            // JSON (bit us on 60s chunks).
            var out = "";
            var errOut = "";
            proc.stdout.on("data", function (d) { out += d.toString(); });
            proc.stderr.on("data", function (d) { errOut += d.toString(); });
            proc.on("error", function (e) { reject(new Error("Transcriber failed to start: " + e.message)); });
            proc.on("close", function (code) {
                // Result is the line containing "text" + "tokens" JSON.
                var lines = out.split("\n");
                var jsonLine = null;
                for (var i = lines.length - 1; i >= 0; i--) {
                    if (lines[i].indexOf('"text"') !== -1 && lines[i].indexOf('"tokens"') !== -1) {
                        jsonLine = lines[i];
                        break;
                    }
                }
                if (!jsonLine) {
                    reject(new Error("Transcription produced no result (exit " + code + "): " + (errOut || out).slice(-300)));
                    return;
                }
                try {
                    var res = JSON.parse(jsonLine);
                    resolve({ text: res.text, words: foldTokensToWords(res) });
                } catch (e) {
                    reject(new Error("Could not parse transcriber output: " + e.message));
                }
            });
        });
    }

    // whisper.cpp's full JSON contains token offsets in milliseconds. Fold
    // its BPE pieces into the same word shape used by Parakeet so every
    // feature above the ASR layer remains engine-independent.
    function parseWhisperJson(result) {
        var words = [];
        var cur = null;
        var segments = result && result.transcription ? result.transcription : [];
        var textParts = [];

        function flush() {
            if (!cur || !cur.w) return;
            cur.clean = cur.w.replace(/[.,!?;:]+$/, "").toLowerCase();
            words.push(cur);
            cur = null;
        }

        for (var s = 0; s < segments.length; s++) {
            if (segments[s].text) textParts.push(String(segments[s].text).replace(/^\s+|\s+$/g, ""));
            var tokens = segments[s].tokens || [];
            for (var i = 0; i < tokens.length; i++) {
                var piece = String(tokens[i].text || "");
                // [_BEG_], [_EOT_], timestamps, and other control tokens.
                if (!piece || /^\s*\[[^\]]+\]\s*$/.test(piece)) continue;
                var offsets = tokens[i].offsets || {};
                var start = Number(offsets.from) / 1000;
                var end = Number(offsets.to) / 1000;
                if (!isFinite(start) || !isFinite(end)) continue;

                if (/^\s/.test(piece) || !cur) {
                    flush();
                    cur = { w: piece.replace(/^\s+/, ""), start: start, end: end };
                } else {
                    cur.w += piece;
                    cur.end = Math.max(cur.end, end);
                }
            }
            flush();
        }
        return { text: textParts.join(" "), words: words };
    }

    function transcribeWhisperOne(deps, wavPath) {
        return new Promise(function (resolve, reject) {
            if (!deps.whisper.model) {
                reject(new Error("whisper.cpp model missing — reinstall Lightning Edit or set a model path."));
                return;
            }
            if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
            var exeDir = deps.whisper.cmd.replace(/\/[^\/]*$/, "");
            var outBase = dataDir + "/whisper-result-" + Date.now() + "-" + Math.floor(Math.random() * 1000000);
            var outJson = outBase + ".json";
            var args = [
                "-m", deps.whisper.model,
                "-f", wavPath,
                "-l", "en",
                "-t", "4",
                "-ojf",
                "-of", outBase,
                "-np"
            ];
            var proc = cp.spawn(deps.whisper.cmd, args, { windowsHide: true, cwd: exeDir });
            var errOut = "";
            proc.stderr.on("data", function (d) { errOut += d.toString(); });
            proc.on("error", function (e) { reject(new Error("Transcriber failed to start: " + e.message)); });
            proc.on("close", function (code) {
                if (code !== 0 || !fs.existsSync(outJson)) {
                    reject(new Error("whisper.cpp produced no result (exit " + code + "): " + errOut.slice(-300)));
                    return;
                }
                try {
                    var parsed = JSON.parse(fs.readFileSync(outJson, "utf8"));
                    resolve(parseWhisperJson(parsed));
                } catch (e) {
                    reject(new Error("Could not parse whisper.cpp output: " + e.message));
                } finally {
                    try { fs.unlinkSync(outJson); } catch (eU) { }
                }
            });
        });
    }

    function transcribeOne(deps, wavPath) {
        if (deps.whisper.engine === "whispercpp") return transcribeWhisperOne(deps, wavPath);
        return transcribeParakeetOne(deps, wavPath);
    }

    // Slice [startSec, +lenSec) out of a WAV as 16k mono (ffmpeg) — smaller,
    // faster, and exactly what the model wants anyway.
    function sliceWav(ffmpegCmd, srcWav, startSec, lenSec, outWav) {
        return new Promise(function (resolve, reject) {
            var proc = cp.spawn(ffmpegCmd, [
                "-y", "-hide_banner", "-loglevel", "error",
                "-ss", String(startSec), "-t", String(lenSec),
                "-i", srcWav, "-ar", "16000", "-ac", "1", outWav
            ], { windowsHide: true });
            proc.on("error", function (e) { reject(new Error("ffmpeg slice failed: " + e.message)); });
            proc.on("close", function (code) {
                if (code !== 0) { reject(new Error("ffmpeg slice exited " + code)); return; }
                resolve(outWav);
            });
        });
    }

    // Duration of a PCM WAV from its header (no ffprobe needed — we only
    // bundle ffmpeg).
    function wavDurationSec(wavPath) {
        var fd = fs.openSync(wavPath, "r");
        try {
            var head = Buffer.alloc(64 * 1024);
            var n = fs.readSync(fd, head, 0, head.length, 0);
            var byteRate = head.readUInt32LE(28); // fmt chunk at canonical offset
            // Find the data chunk (may follow LIST/fact chunks).
            var pos = 12;
            while (pos + 8 <= n) {
                var id = head.toString("ascii", pos, pos + 4);
                var size = head.readUInt32LE(pos + 4);
                if (id === "data") {
                    var fileSize = fs.statSync(wavPath).size;
                    var dataBytes = Math.min(size, fileSize - (pos + 8));
                    return dataBytes / byteRate;
                }
                pos += 8 + size + (size % 2);
            }
            // Fallback: assume everything after 44 bytes is data.
            return (fs.statSync(wavPath).size - 44) / byteRate;
        } finally {
            fs.closeSync(fd);
        }
    }

    // Full transcription with CHUNKING. The Parakeet ONNX graph breaks on
    // long inputs (broadcast error deep in self-attention on the owner's
    // real timeline), so audio is always processed as ~60s slices with 2s
    // overlap; each chunk's words are offset back to absolute time and the
    // overlap is deduped by an accept-window per chunk.
    function transcribe(deps, wavPath, onProgress) {
        if (!cp || !fs) return Promise.reject(new Error("Node.js unavailable."));
        if (!deps.whisper) return Promise.reject(new Error("No speech-to-text engine bundled/found."));
        var STEP = 58, LEN = 60, EDGE = 1; // seconds
        var duration;
        try { duration = wavDurationSec(wavPath); } catch (e) { duration = 0; }
        if (duration <= LEN) return transcribeOne(deps, wavPath);

        var ffmpeg = deps.ffmpeg ? deps.ffmpeg.cmd : "ffmpeg";
        var chunkCount = Math.ceil((duration - EDGE) / STEP);
        var allWords = [];
        var texts = [];

        function doChunk(n) {
            if (n >= chunkCount) {
                return Promise.resolve({ text: texts.join(" "), words: allWords });
            }
            var t0 = n * STEP;
            var chunkPath = wavPath.replace(/\.wav$/i, "") + "-chunk" + n + ".wav";
            if (onProgress) onProgress(n + 1, chunkCount);
            return sliceWav(ffmpeg, wavPath, t0, LEN, chunkPath).then(function () {
                return transcribeOne(deps, chunkPath).then(function (res) {
                    try { fs.unlinkSync(chunkPath); } catch (eU) { }
                    // Accept window kills the overlap duplicates: chunk n owns
                    // [t0+EDGE, t0+EDGE+STEP) — except the first (from 0) and
                    // the last (to the end).
                    var lo = (n === 0) ? 0 : t0 + EDGE;
                    var hi = (n === chunkCount - 1) ? duration + 1 : t0 + EDGE + STEP;
                    var kept = [];
                    for (var i = 0; i < res.words.length; i++) {
                        var w = res.words[i];
                        var abs = { w: w.w, clean: w.clean, start: w.start + t0, end: w.end + t0 };
                        var mid = (abs.start + abs.end) / 2;
                        if (mid >= lo && mid < hi) {
                            allWords.push(abs);
                            kept.push(w.w);
                        }
                    }
                    texts.push(kept.join(" "));
                    return doChunk(n + 1);
                });
            });
        }
        return doChunk(0);
    }

    // ------------------------------------------------------------------
    // Scene detection (Scene Scatter): shot-change timestamps in the SOURCE
    // media between inSec and inSec+durSec. Returned times are relative to
    // inSec (verified: -ss before -i resets pts to ~0), so
    // sequence time = clip.start + t.
    // ------------------------------------------------------------------
    function detectScenes(ffmpegCmd, mediaPath, inSec, durSec, threshold) {
        return new Promise(function (resolve, reject) {
            if (!cp) { reject(new Error("Node.js unavailable.")); return; }
            var args = ["-hide_banner", "-nostats"];
            if (inSec > 0.001) args.push("-ss", String(inSec));
            if (durSec) args.push("-t", String(durSec));
            args.push("-i", mediaPath,
                "-vf", "select='gt(scene," + threshold + ")',showinfo",
                "-f", "null", "-");
            var proc = cp.spawn(ffmpegCmd, args, { windowsHide: true });
            var stderr = "";
            proc.stderr.on("data", function (d) { stderr += d.toString(); });
            proc.on("error", function (e) { reject(new Error("ffmpeg failed to start: " + e.message)); });
            proc.on("close", function (code) {
                if (code !== 0 && stderr.indexOf("pts_time") === -1) {
                    reject(new Error("Scene detection failed (exit " + code + "): " + stderr.slice(-300)));
                    return;
                }
                var times = [];
                var re = /pts_time:([\d.]+)/g;
                var m;
                while ((m = re.exec(stderr)) !== null) times.push(parseFloat(m[1]));
                resolve(times);
            });
        });
    }

    function cleanupWav(wavPath) {
        try { if (fs && fs.existsSync(wavPath)) fs.unlinkSync(wavPath); } catch (e) { }
    }

    return {
        detect: detect,
        resetDetect: function () { depsCache = null; },
        exportSequenceAudio: exportSequenceAudio,
        transcribe: transcribe,
        detectSilences: detectSilences,
        detectScenes: detectScenes,
        padSilences: padSilences,
        cleanupWav: cleanupWav
    };
}());
