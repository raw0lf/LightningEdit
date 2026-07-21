// Lightning Edit 2.0 — panel UI + orchestration.
(function () {
    'use strict';

    var cs = new CSInterface();
    var EXT_ROOT = cs.getSystemPath(SystemPath.EXTENSION).replace(/\\/g, "/");
    var IS_WINDOWS = /windows/i.test(cs.getOSInformation ? cs.getOSInformation() : navigator.platform);
    var settings = LESettings.load();
    var busy = false;
    var statusTimer = null;

    // ------------------------------------------------------------------
    // Status bar
    // ------------------------------------------------------------------
    var statusTicker = null;

    // kind: "ok" (auto-hides) | "err" (stays) | "info" (stays + live elapsed
    // ticker — progress messages must never vanish mid-operation or the user
    // assumes it died; transcription/LLM stages can take minutes on long
    // timelines).
    function status(msg, kind) {
        var el = document.getElementById("status");
        el.textContent = msg || "";
        el.className = kind || "info";
        el.style.display = msg ? "block" : "none";
        if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
        if (statusTicker) { clearInterval(statusTicker); statusTicker = null; }
        if (!msg) return;
        if (kind === "ok") {
            statusTimer = setTimeout(function () { el.style.display = "none"; }, 6000);
        } else if (kind === "info" || !kind) {
            var startedAt = Date.now();
            statusTicker = setInterval(function () {
                var secs = Math.round((Date.now() - startedAt) / 1000);
                el.textContent = msg + " (" + secs + "s — still working)";
            }, 1000);
        }
    }

    // ------------------------------------------------------------------
    // Paths
    // ------------------------------------------------------------------
    function isAbsolute(p) { return /^([A-Za-z]:|\/|\\)/.test(p); }

    function resolveAsset(p) {
        var abs = isAbsolute(p) ? p : EXT_ROOT + "/assets/" + p;
        return IS_WINDOWS ? abs.replace(/\//g, "\\") : abs;
    }

    function baseName(p) {
        return String(p).replace(/\\/g, "/").split("/").pop();
    }

    // ------------------------------------------------------------------
    // Macro payload building
    // ------------------------------------------------------------------
    function effectSpecsFrom(slot) {
        if (!slot || !slot.enabled || !slot.preset) return [];
        return LEPresets.parseFile(resolveAsset(slot.preset));
    }

    function buildMacroPayload(macro) {
        var effects = [];
        var transitions = [];
        function pushSlot(slot, position) {
            if (!slot || !slot.enabled) return;
            // Transition slots (intro/outro) carry a transition name; effect
            // slots carry a .prfpset path.
            if (slot.transition) {
                transitions.push({
                    name: slot.transition,
                    position: position,
                    durationSec: slot.durationSec || 0.7
                });
                return;
            }
            var specs = effectSpecsFrom(slot);
            for (var i = 0; i < specs.length; i++) effects.push(specs[i]);
        }
        var i;
        pushSlot(macro.intro, "start");
        for (i = 0; i < (macro.always || []).length; i++) pushSlot(macro.always[i], null);
        for (i = 0; i < (macro.optional || []).length; i++) pushSlot(macro.optional[i], null);
        pushSlot(macro.outro, "end");

        var sfx = [];
        for (i = 0; i < (macro.sfx || []).length; i++) {
            var s = macro.sfx[i];
            if (s.enabled && s.file) {
                sfx.push({ path: resolveAsset(s.file), align: s.align || "start", offset: s.offset || 0 });
            }
        }
        return { name: macro.name, effects: effects, transitions: transitions, sfx: sfx };
    }

    // ------------------------------------------------------------------
    // Operations
    // ------------------------------------------------------------------
    function runOp(fn, payload, okMessage) {
        if (busy) return;
        busy = true;
        status("Working…", "info");
        LEBridge.call(fn, payload).then(function (res) {
            busy = false;
            if (!res.ok) {
                status(res.error, "err");
                return;
            }
            status(okMessage(res.data), "ok");
        });
    }

    function opMacro(macro) {
        var payload;
        try {
            payload = buildMacroPayload(macro);
        } catch (e) {
            status(macro.name + ": " + e.message, "err");
            return;
        }
        if (payload.effects.length === 0 && payload.transitions.length === 0 && payload.sfx.length === 0) {
            status(macro.name + ": everything in this macro is toggled off in settings.", "err");
            return;
        }
        runOp("LE_applyMacro", payload, function (d) {
            var msg = macro.name + " applied to " + d.clips + " clip" + (d.clips === 1 ? "" : "s") +
                " (" + d.effectsApplied + " effects, " + (d.transitionsApplied || 0) + " transitions, " + d.sfxPlaced + " SFX)";
            if (d.paramWarnings > 0) msg += " — " + d.paramWarnings + " parameter(s) could not be set";
            if (d.durationWarnings > 0) msg += " — " + d.durationWarnings + " transition(s) kept the default duration";
            return msg + ".";
        });
    }

    // Custom one-click buttons (generalized Lil Shake). Each button applies a
    // list of items — .prfpset presets, named effects, and/or transitions — to
    // the SELECTED clips. target "video" routes through the macro engine
    // (effects + transitions); "audio" routes through the audio-effect engine.
    function opCustomButton(btn) {
        var items = btn.items || [];
        if (items.length === 0) {
            status(btn.name + ": nothing configured — add a preset/effect/transition in settings.", "err");
            return;
        }
        try {
            if (btn.target === "audio") {
                var aeffects = [];
                for (var i = 0; i < items.length; i++) {
                    var it = items[i];
                    if (it.kind === "preset" && it.preset) {
                        var parsedA = LEPresets.parseFile(resolveAsset(it.preset));
                        for (var pa = 0; pa < parsedA.length; pa++) {
                            aeffects.push({ name: parsedA[pa].displayName, candidates: parsedA[pa].candidates, params: parsedA[pa].params });
                        }
                    } else if (it.kind === "effect" && it.name) {
                        aeffects.push({ name: it.name });
                    }
                    // transitions are video-only — skipped for audio buttons
                }
                if (aeffects.length === 0) { status(btn.name + ": no audio-applicable items.", "err"); return; }
                runOp("LE_applyAudioEffects", { effects: aeffects }, function (d) {
                    var msg = btn.name + ": " + d.effectsApplied + " effect" + (d.effectsApplied === 1 ? "" : "s") +
                        " on " + d.clips + " audio clip" + (d.clips === 1 ? "" : "s") + ". Undoable.";
                    if (d.warnings && d.warnings.length) msg += " WARNINGS: " + d.warnings.join(" | ");
                    return msg;
                });
            } else {
                var effects = [], transitions = [];
                for (var j = 0; j < items.length; j++) {
                    var iv = items[j];
                    if (iv.kind === "preset" && iv.preset) {
                        var parsedV = LEPresets.parseFile(resolveAsset(iv.preset));
                        for (var pv = 0; pv < parsedV.length; pv++) effects.push(parsedV[pv]);
                    } else if (iv.kind === "effect" && iv.name) {
                        effects.push({ displayName: iv.name, candidates: [iv.name], params: [] });
                    } else if (iv.kind === "transition" && iv.name) {
                        var dur = iv.durationSec || 0.7;
                        var atStart = iv.atStart, atEnd = iv.atEnd;
                        if (!atStart && !atEnd) atStart = true;
                        if (atStart) transitions.push({ name: iv.name, position: "start", durationSec: dur });
                        if (atEnd) transitions.push({ name: iv.name, position: "end", durationSec: dur });
                    }
                }
                if (effects.length === 0 && transitions.length === 0) { status(btn.name + ": nothing to apply.", "err"); return; }
                runOp("LE_applyMacro", { name: btn.name, effects: effects, transitions: transitions, sfx: [] }, function (d) {
                    var msg = btn.name + " applied to " + d.clips + " clip" + (d.clips === 1 ? "" : "s") +
                        " (" + d.effectsApplied + " fx, " + (d.transitionsApplied || 0) + " transitions)";
                    if (d.paramWarnings > 0) msg += " — " + d.paramWarnings + " parameter(s) could not be set";
                    if (d.durationWarnings > 0) msg += " — " + d.durationWarnings + " transition(s) kept default duration";
                    return msg + ".";
                });
            }
        } catch (e) {
            status(btn.name + ": " + e.message, "err");
        }
    }

    function curveById(id) {
        var list = settings.curves || [];
        for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return list[0] || { cp1: { x: 0.42, y: 0 }, cp2: { x: 0.58, y: 1 } };
    }

    function opZoomify() {
        var z = settings.zoomify;
        var curve = curveById(z.curveId);
        runOp("LE_zoomify", {
            direction: z.direction,
            zoomAmount: z.zoomAmount,
            durationSec: z.durationSec,
            spanMode: z.spanMode,
            samples: z.samples,
            curve: { cp1: curve.cp1, cp2: curve.cp2 }
        }, function (d) {
            return "Zoomified " + d.clips + " clip" + (d.clips === 1 ? "" : "s") +
                " (" + d.keyframes + " Scale keyframes).";
        });
    }

    function opPunchin() {
        var p = settings.punchin;
        var curve = curveById(p.curveId);
        runOp("LE_punchin", {
            scalePercent: p.scalePercent,
            useCurve: p.useCurve,
            durationSec: p.durationSec,
            samples: p.samples,
            curve: { cp1: curve.cp1, cp2: curve.cp2 }
        }, function (d) {
            var msg = "Punched in at " + d.cutAt.toFixed(2) + "s (" + d.scalePercent + "%).";
            if (d.cutIsManualUndo) msg += " Undo reverts the zoom; the razor cut needs Ctrl+Z.";
            return msg;
        });
    }

    function opShift(mode) {
        var s = settings.shift;
        runOp("LE_shift", {
            mode: mode,
            nudgePx: s.nudgePx,
            marginPct: s.marginPct,
            xOffsetComp: s.xOffsetComp
        }, function (d) {
            return "Shifted " + d.clips + " clip" + (d.clips === 1 ? "" : "s") + " (" + d.mode + ").";
        });
    }

    // QC report panel: a collapsible list under the button row. Clicking an
    // issue is intentionally inert (moving the playhead per-issue is a later
    // nicety) — markers are the navigation story for now.
    var QC_LABELS = {
        gap: "Gap",
        sliver: "Sliver",
        offline: "OFFLINE MEDIA",
        videoOffAudioOn: "Video off, audio live",
        audioOffVideoOn: "Audio off, video live"
    };

    function fmtTime(sec) {
        var m = Math.floor(sec / 60);
        var s = sec - m * 60;
        return m + ":" + (s < 10 ? "0" : "") + s.toFixed(2);
    }

    function showQcReport(data) {
        var box = document.getElementById("qcReport");
        box.innerHTML = "";
        var head = document.createElement("div");
        head.className = "qc-head";
        head.textContent = data.count === 0
            ? "QC: no issues found ✔"
            : "QC: " + data.count + " issue" + (data.count === 1 ? "" : "s") +
              (data.markersAdded ? " — " + data.markersAdded + " markers placed" : "");
        var close = document.createElement("button");
        close.className = "mini";
        close.textContent = "✕";
        close.addEventListener("click", function () { box.style.display = "none"; });
        head.appendChild(close);
        box.appendChild(head);
        for (var i = 0; i < data.issues.length; i++) {
            var iss = data.issues[i];
            var row = document.createElement("div");
            row.className = "qc-row" + (iss.type === "offline" ? " qc-bad" : "");
            row.textContent = fmtTime(iss.at) + "  " + iss.track + "  " +
                (QC_LABELS[iss.type] || iss.type) + " — " + iss.detail;
            box.appendChild(row);
        }
        box.style.display = "block";
    }

    function opQc() {
        var q = settings.qc;
        runOp("LE_qcPass", {
            addMarkers: q.addMarkers,
            minFragmentFrames: q.minFragmentFrames,
            minGapFrames: q.minGapFrames
        }, function (d) {
            showQcReport(d);
            return d.count === 0 ? "QC clean — no issues." :
                "QC found " + d.count + " issue" + (d.count === 1 ? "" : "s") + ".";
        });
    }

    // Pending cut proposal (silences or fillers): ranges from the last
    // detection run whose markers sit in the timeline awaiting review.
    var pendingCut = null; // {ranges, prefix, noun, scope}

    // Selection scope for the audio features: which clips were selected when
    // the analysis ran. Cuts are limited to those tracks (linked video
    // follows host-side); no selection = whole sequence, all tracks.
    var lastSeqEnd = 0; // updated on every selection-info call; used for cache validity

    function getSelectionScope() {
        return LEBridge.call("LE_getSelectionInfo").then(function (res) {
            if (!res.ok) throw new Error(res.error);
            var d = res.data;
            lastSeqEnd = d.seqEnd || 0;
            if (!d.hasSelection || d.audioTracks.length === 0) return null;
            return d; // {inSec, outSec, audioTracks, videoTracks, seqEnd}
        });
    }

    function hideSilenceBar() {
        document.getElementById("silenceBar").style.display = "none";
        pendingCut = null;
    }

    function showCutProposal(ranges, prefix, noun, scope) {
        pendingCut = { ranges: ranges, prefix: prefix, noun: noun, scope: scope || null };
        var bar = document.getElementById("silenceBar");
        bar.innerHTML = "";
        var label = document.createElement("span");
        label.textContent = ranges.length + " " + noun + (ranges.length === 1 ? "" : "s") +
            " marked — delete markers you want to KEEP as-is, then:";
        bar.appendChild(label);
        var cutBtn = document.createElement("button");
        cutBtn.className = "mini";
        cutBtn.textContent = "Cut";
        cutBtn.title = "Cut the surviving marked ranges, keep the gaps";
        cutBtn.addEventListener("click", function () { applyPendingCut(false); });
        bar.appendChild(cutBtn);
        var ripBtn = document.createElement("button");
        ripBtn.className = "mini";
        ripBtn.textContent = "Cut + close gaps";
        ripBtn.title = "Cut the surviving marked ranges and ripple everything left (clean-cut style)";
        ripBtn.addEventListener("click", function () { applyPendingCut(true); });
        bar.appendChild(ripBtn);
        var muteBtn = document.createElement("button");
        muteBtn.className = "mini";
        muteBtn.textContent = "Mute";
        muteBtn.title = "Razor and DISABLE the audio pieces instead of deleting (fully undoable, video untouched)";
        muteBtn.addEventListener("click", function () { applyPendingCut("mute"); });
        bar.appendChild(muteBtn);
        var dropBtn = document.createElement("button");
        dropBtn.className = "mini";
        dropBtn.textContent = "Dismiss";
        dropBtn.title = "Forget this proposal (markers stay; panel Undo removes them)";
        dropBtn.addEventListener("click", hideSilenceBar);
        bar.appendChild(dropBtn);
        bar.style.display = "flex";
    }

    // mode: false = cut keep gaps | true = cut + ripple | "mute" = disable audio
    function applyPendingCut(mode) {
        var ripple = mode === true;
        var mute = mode === "mute";
        if (!pendingCut || busy) return;
        var p = pendingCut;
        busy = true;
        status("Checking surviving markers…", "info");
        // Only ranges whose marker the user LEFT in the timeline get cut.
        LEBridge.call("LE_listMarkers", { prefix: p.prefix }).then(function (res) {
            if (!res.ok) { busy = false; status(res.error, "err"); return; }
            var survivors = [];
            for (var i = 0; i < p.ranges.length; i++) {
                for (var m = 0; m < res.data.markers.length; m++) {
                    if (Math.abs(res.data.markers[m].at - p.ranges[i].start) < 0.05) {
                        survivors.push(p.ranges[i]);
                        break;
                    }
                }
            }
            if (survivors.length === 0) {
                busy = false;
                hideSilenceBar();
                status("No " + p.noun + " markers left in the timeline — nothing to cut.", "err");
                return;
            }
            status((mute ? "Muting " : "Cutting ") + survivors.length + " " + p.noun + " range(s)…", "info");
            LEBridge.call("LE_cutRanges", {
                ranges: survivors,
                closeGaps: ripple,
                mute: mute,
                audioTracks: p.scope ? p.scope.audioTracks : null,
                videoTracks: p.scope ? p.scope.videoTracks : null
            }).then(function (cutRes) {
                if (!cutRes.ok) { busy = false; status(cutRes.error, "err"); return; }
                // Clear the applied proposal markers (and their undo entry).
                LEBridge.call("LE_deleteMarkers", { prefix: p.prefix, dropJournalBatch: true }).then(function () {
                    busy = false;
                    hideSilenceBar();
                    var d = cutRes.data;
                    var msg;
                    if (d.mutedAudio !== undefined && mute) {
                        msg = "Muted " + d.mutedAudio + " audio piece(s) across " + d.ranges + " " + p.noun + " range(s). Panel Undo re-enables them.";
                    } else {
                        msg = "Cut " + d.ranges + " " + p.noun + "(s): removed " + d.removedVideo + " video + " +
                            d.removedAudio + " audio clip pieces" + (d.rippled ? ", gaps closed" : "") + ".";
                        msg += d.rippled ? " Undo with Premiere's Ctrl+Z." : " Panel Undo reverses it.";
                    }
                    if (d.razorFailures > 0) msg += " " + d.razorFailures + " razor call(s) failed — check the timeline.";
                    status(msg, d.razorFailures > 0 ? "err" : "ok");
                });
            });
        });
    }

    // ------------------------------------------------------------------
    // Transcript pipeline (Parakeet). The transcript is cached per panel
    // session against the export fingerprint; features reuse it, but any
    // timeline edit invalidates it (fingerprint includes duration).
    // ------------------------------------------------------------------
    var transcriptCache = null; // {fingerprint, text, words, scope}

    function getTranscript() {
        var t2 = settings.tier2;
        var deps = LETier2.detect(t2);
        if (!deps.whisper) {
            return Promise.reject(new Error("Speech-to-text engine not found — the Parakeet files should be in assets/bin/parakeet/."));
        }
        var wavPath = null;
        return getSelectionScope().then(function (scope) {
            status(scope ? "Exporting selected clips' audio…" : "Exporting sequence audio…", "info");
            var rangeOpts = scope ? { inSec: scope.inSec, outSec: scope.outSec, soloAudioTracks: scope.audioTracks } : null;
            return LETier2.exportSequenceAudio(t2, rangeOpts).then(function (exp) {
                wavPath = exp.wavPath;
                status("Transcribing (Parakeet)…", "info");
                return LETier2.transcribe(deps, wavPath, function (n, total) {
                    status("Transcribing (Parakeet)… chunk " + n + "/" + total, "info");
                }).then(function (tr) {
                    LETier2.cleanupWav(wavPath);
                    // WAV time → sequence time.
                    for (var i = 0; i < tr.words.length; i++) {
                        tr.words[i].start += exp.offsetSec;
                        tr.words[i].end += exp.offsetSec;
                    }
                    transcriptCache = {
                        fingerprint: exp.fingerprint, text: tr.text, words: tr.words, scope: scope,
                        // full-timeline transcripts (no selection) can be reused
                        // by Publish as long as the sequence length is unchanged
                        full: !scope, seqEnd: lastSeqEnd
                    };
                    return transcriptCache;
                });
            });
        }).catch(function (e) {
            if (wavPath) LETier2.cleanupWav(wavPath);
            throw e;
        });
    }

    // Context filler pass: "like"/"you know" are only sometimes fillers —
    // each occurrence goes to the LLM with surrounding words and only the
    // confirmed ones get cut. Resolves an array of word indexes.
    function judgeContextFillers(tr) {
        var f = settings.tier2.fillers;
        if (!f.useLlmContext || !LELlm.configured(settings.ai) || !(f.contextWords || "").replace(/\s/g, "")) {
            return Promise.resolve([]);
        }
        var ctxWords = {};
        var raw = f.contextWords.split(",");
        for (var i = 0; i < raw.length; i++) {
            var c = raw[i].replace(/^\s+|\s+$/g, "").toLowerCase();
            if (c) ctxWords[c] = true;
        }
        // multiword phrases ("you know") are matched as consecutive words
        var candidates = []; // {index, length}
        for (var k = 0; k < tr.words.length; k++) {
            for (var phrase in ctxWords) {
                if (!ctxWords.hasOwnProperty(phrase)) continue;
                var parts = phrase.split(" ");
                var hit = true;
                for (var p = 0; p < parts.length; p++) {
                    if (k + p >= tr.words.length || tr.words[k + p].clean !== parts[p]) { hit = false; break; }
                }
                if (hit) { candidates.push({ index: k, length: parts.length }); break; }
            }
        }
        if (candidates.length === 0) return Promise.resolve([]);
        var items = [];
        for (var n = 0; n < candidates.length; n++) {
            var cd = candidates[n];
            var lo = Math.max(0, cd.index - 6);
            var hi = Math.min(tr.words.length, cd.index + cd.length + 6);
            var snippet = [];
            for (var s = lo; s < hi; s++) {
                var wt = tr.words[s].w;
                if (s === cd.index) wt = "<<" + wt;
                if (s === cd.index + cd.length - 1) wt = wt + ">>";
                snippet.push(wt);
            }
            items.push((n + 1) + ": " + snippet.join(" "));
        }
        status("Judging " + candidates.length + " context filler(s) with the LLM…", "info");
        return LELlm.chat(settings.ai, [
            {
                role: "system",
                content: "Each numbered transcript snippet has a candidate word/phrase marked <<like this>>. Decide if that OCCURRENCE is a verbal filler that can be cut without changing meaning (\"it was, like, huge\" = filler; \"I was like let's go\" = quotative, NOT filler; \"you know the rules\" = NOT filler). Answer ONLY JSON {\"fillers\":[numbers]}."
            },
            { role: "user", content: items.join("\n") }
        ], { temperature: 0.1 }).then(function (reply) {
            var confirmed = LELlm.extractJson(reply).fillers || [];
            var out = [];
            for (var cix = 0; cix < confirmed.length; cix++) {
                var idx = Number(confirmed[cix]) - 1;
                if (idx >= 0 && idx < candidates.length) {
                    for (var L = 0; L < candidates[idx].length; L++) out.push(candidates[idx].index + L);
                }
            }
            return out;
        });
    }

    function opFillers() {
        if (busy) return;
        hideSilenceBar();
        busy = true;
        getTranscript().then(function (tr) {
            return judgeContextFillers(tr).then(function (ctxIndexes) {
                return { tr: tr, ctxIndexes: ctxIndexes };
            });
        }).then(function (bundle) {
            var tr = bundle.tr;
            var ctxSet = {};
            for (var ci = 0; ci < bundle.ctxIndexes.length; ci++) ctxSet[bundle.ctxIndexes[ci]] = true;
            var list = settings.tier2.fillers.words.split(",");
            var wanted = {};
            for (var i = 0; i < list.length; i++) {
                var w = list[i].replace(/^\s+|\s+$/g, "").toLowerCase();
                if (w) wanted[w] = true;
            }
            var pad = settings.tier2.fillers.padSec;
            var maxExtend = settings.tier2.fillers.maxExtendSec;
            var ranges = [];
            var markers = [];
            for (var k = 0; k < tr.words.length; k++) {
                var word = tr.words[k];
                if (!wanted[word.clean] && !ctxSet[k]) continue;
                // ASR token timing marks where the word is RECOGNIZED, not where
                // a prolonged "uhhhm" stops. The word gaps are ground truth:
                // start just after the previous word, end just before the next
                // one (capped by maxExtend so a long pause isn't swallowed).
                var prev = (k > 0) ? tr.words[k - 1] : null;
                var next = (k + 1 < tr.words.length) ? tr.words[k + 1] : null;
                // Symmetric: ASR start is also late (the "u…" onset is voiced
                // before recognition kicks in), so pull the start back toward
                // the previous word too — the gap before a filler is onset.
                var start;
                if (prev) start = Math.max(prev.end + 0.02, word.start - maxExtend);
                else start = Math.max(0, word.start - pad - 0.3);
                var end = word.end + pad;
                if (next) end = Math.max(end, Math.min(next.start - 0.02, word.end + maxExtend));
                else end = word.end + Math.min(pad + 0.3, maxExtend);
                if (end <= start) continue;
                ranges.push({ start: start, end: end });
                markers.push({
                    at: start,
                    name: "LE Filler " + (markers.length + 1),
                    comment: '"' + word.w + '" ' + start.toFixed(2) + "s → " + end.toFixed(2) + "s"
                });
            }
            if (ranges.length === 0) {
                busy = false;
                status("No filler words found (looking for: " + settings.tier2.fillers.words + ").", "ok");
                return;
            }
            LEBridge.call("LE_addMarkers", { prefix: "LE Filler", markers: markers }).then(function (res) {
                busy = false;
                if (!res.ok) { status(res.error, "err"); return; }
                showCutProposal(ranges, "LE Filler", "filler", tr.scope);
                status("Marked " + res.data.added + " filler word(s) — review, then cut from the bar above.", "ok");
            });
        }).catch(function (e) {
            busy = false;
            status("Fillers: " + e.message, "err");
        });
    }

    // Transcript search: type a phrase, playhead jumps to where it's spoken.
    // Reuses the session-cached transcript; transcribes first if none.
    function opSearch() {
        if (busy) return;
        var phrase = window.prompt("Find spoken phrase:", "");
        if (!phrase || !phrase.replace(/\s/g, "").length) return;
        var run = transcriptCache
            ? Promise.resolve(transcriptCache)
            : (busy = true, getTranscript().then(function (t) { busy = false; return t; }));
        Promise.resolve(run).then(function (tr) {
            var target = phrase.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").replace(/^\s|\s$/g, "").split(" ");
            var words = tr.words;
            for (var i = 0; i + target.length <= words.length; i++) {
                var hit = true;
                for (var j = 0; j < target.length; j++) {
                    if (words[i + j].clean !== target[j]) { hit = false; break; }
                }
                if (hit) {
                    LEBridge.call("LE_setPlayhead", { seconds: words[i].start }).then(function (res) {
                        status(res.ok ? 'Found "' + phrase + '" at ' + fmtTime(words[i] ? words[i].start : 0) + " — playhead moved." : res.error, res.ok ? "ok" : "err");
                    });
                    return;
                }
            }
            status('"' + phrase + '" not found in the transcript.', "err");
        }).catch(function (e) {
            busy = false;
            status("Search: " + e.message, "err");
        });
    }

    // Captions: transcript → .srt (grouped ~7 words per line). Optional LLM
    // polish (fix mishears/names) and per-language translated SRTs reusing
    // the English timings — both OFF by default (they cost tokens).
    function srtTimestamp(sec) {
        var ms = Math.round(sec * 1000);
        var h = Math.floor(ms / 3600000); ms -= h * 3600000;
        var m = Math.floor(ms / 60000); ms -= m * 60000;
        var s = Math.floor(ms / 1000); ms -= s * 1000;
        function p(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
        return p(h, 2) + ":" + p(m, 2) + ":" + p(s, 2) + "," + p(ms, 3);
    }

    function buildCaptionGroups(words) {
        var groups = [];
        for (var i = 0; i < words.length; i += 7) {
            var g = words.slice(i, i + 7);
            var text = [];
            for (var k = 0; k < g.length; k++) text.push(g[k].w);
            groups.push({ start: g[0].start, end: g[g.length - 1].end, text: text.join(" ") });
        }
        return groups;
    }

    function groupsToSrt(groups) {
        var out = [];
        for (var i = 0; i < groups.length; i++) {
            out.push((i + 1) + "\n" + srtTimestamp(groups[i].start) + " --> " + srtTimestamp(groups[i].end) + "\n" + groups[i].text + "\n");
        }
        return out.join("\n");
    }

    // Send numbered caption lines to the LLM, get numbered lines back, keep
    // the timings. Missing/malformed lines fall back to the original text.
    function llmRewriteCaptions(groups, instruction) {
        var numbered = [];
        for (var i = 0; i < groups.length; i++) numbered.push((i + 1) + ": " + groups[i].text);
        return LELlm.chat(settings.ai, [
            {
                role: "system",
                content: "You process auto-generated video caption lines. " + instruction +
                    " NEVER merge, split, reorder or drop lines — return EVERY line as 'N: text' with the same numbering, nothing else."
            },
            { role: "user", content: numbered.join("\n") }
        ], { temperature: 0.2 }).then(function (reply) {
            var map = {};
            var lines = reply.split("\n");
            for (var l = 0; l < lines.length; l++) {
                var m = lines[l].match(/^\s*(\d+)\s*[:.]\s*(.+)$/);
                if (m) map[parseInt(m[1], 10)] = m[2].replace(/\s+$/, "");
            }
            var out = [];
            for (var g = 0; g < groups.length; g++) {
                out.push({ start: groups[g].start, end: groups[g].end, text: map[g + 1] || groups[g].text });
            }
            return out;
        });
    }

    function opCaptions() {
        if (busy) return;
        busy = true;
        var run = transcriptCache ? Promise.resolve(transcriptCache) : getTranscript();
        run.then(function (tr) {
            if (!tr.words.length) { busy = false; status("Transcript is empty.", "err"); return; }
            var groups = buildCaptionGroups(tr.words);
            var wantPolish = settings.ai.captionPolish && LELlm.configured(settings.ai);
            var langs = [];
            var rawLangs = (settings.ai.captionLanguages || "").split(",");
            for (var i = 0; i < rawLangs.length; i++) {
                var L = rawLangs[i].replace(/^\s+|\s+$/g, "");
                if (L) langs.push(L);
            }
            if (langs.length && !LELlm.configured(settings.ai)) langs = [];

            var polished = wantPolish
                ? (status("Polishing captions (LLM)…", "info"),
                    llmRewriteCaptions(groups, "Fix transcription errors — mis-heard words, names, technical terms — using context. Keep the original language and meaning."))
                : Promise.resolve(groups);

            polished.then(function (finalGroups) {
                var result = window.cep.fs.showSaveDialogEx("Save captions", null, ["srt"], "captions.srt");
                var path = result && result.data ? result.data : null;
                if (!path) { busy = false; status("Caption export canceled.", "info"); return; }
                var nodeRequire = (window.cep_node && window.cep_node.require) || (typeof require === "function" ? require : null);
                var fsN = nodeRequire("fs");
                fsN.writeFileSync(path, groupsToSrt(finalGroups), "utf8");
                var savedFiles = [baseName(path)];

                // Translations: sequential, one file per language, same timings.
                function doLang(n) {
                    if (n >= langs.length) {
                        busy = false;
                        status("Saved: " + savedFiles.join(", ") + (wantPolish ? " (polished)" : ""), "ok");
                        return;
                    }
                    status("Translating captions to " + langs[n] + "…", "info");
                    llmRewriteCaptions(finalGroups, "Translate every line into " + langs[n] + ". Natural spoken phrasing, not word-for-word.")
                        .then(function (tGroups) {
                            var tPath = path.replace(/\.srt$/i, "") + "." + langs[n].toLowerCase().replace(/\s+/g, "-") + ".srt";
                            fsN.writeFileSync(tPath, groupsToSrt(tGroups), "utf8");
                            savedFiles.push(baseName(tPath));
                            doLang(n + 1);
                        })
                        .catch(function (e) {
                            busy = false;
                            status("Translation to " + langs[n] + " failed: " + e.message + " (earlier files were saved: " + savedFiles.join(", ") + ")", "err");
                        });
                }
                doLang(0);
            }).catch(function (e) {
                busy = false;
                status("Caption polish failed: " + e.message, "err");
            });
        }).catch(function (e) {
            busy = false;
            status("Captions: " + e.message, "err");
        });
    }

    // ------------------------------------------------------------------
    // Publish Kit — the payoff button. ALWAYS re-exports and re-transcribes
    // (never a cached transcript: timestamps must match the final edit).
    // Narration clip boundaries = chapter ground truth; the LLM only titles.
    // ------------------------------------------------------------------
    function ytTimestamp(sec) {
        var s = Math.max(0, Math.floor(sec));
        var h = Math.floor(s / 3600);
        var m = Math.floor((s % 3600) / 60);
        var ss = s % 60;
        function p(n) { return (n < 10 ? "0" : "") + n; }
        return h > 0 ? h + ":" + p(m) + ":" + p(ss) : m + ":" + p(ss);
    }

    function opPublish() {
        if (busy) return;
        if (!LELlm.configured(settings.ai)) {
            status("Publish Kit needs the LLM configured — Settings > AI (base URL, API key, model).", "err");
            return;
        }
        busy = true;
        status("Reading narration segments…", "info");
        var pub = null;
        LEBridge.call("LE_getPublishInfo").then(function (res) {
            if (!res.ok) throw new Error(res.error);
            pub = res.data;
            // Chapters only need audio up to the LAST narration segment — never
            // the raw sequence end. Capping here means a clip accidentally
            // stranded far past the real end (which inflates seqEnd) can't blow
            // the transcription up into dozens of empty chunks. +5s of headroom
            // so the final words aren't clipped.
            var narrEnd = 0;
            for (var ne = 0; ne < pub.segments.length; ne++) {
                if (pub.segments[ne].end > narrEnd) narrEnd = pub.segments[ne].end;
            }
            var exportEnd = Math.min(pub.seqEnd, narrEnd + 5);
            if (!(exportEnd > 0)) exportEnd = pub.seqEnd; // safety: never 0-length
            var capped = exportEnd < pub.seqEnd - 0.01;
            // A transcript from earlier this session can be reused if it covers
            // at least what we need here — but ask first (owner request): edits
            // that don't change duration exist.
            if (transcriptCache && transcriptCache.full &&
                transcriptCache.seqEnd >= exportEnd - 0.01) {
                if (window.confirm("Reuse the transcript from earlier this session?\n\nOK = reuse (fast). Cancel = re-transcribe fresh (do this if you've edited since).")) {
                    status("Reusing this session's transcript…", "info");
                    return transcriptCache;
                }
            }
            status("Exporting narration audio…", "info");
            // Narration tracks soloed so the transcript is clean; length capped
            // to the narration content (see above).
            return LETier2.exportSequenceAudio(settings.tier2, {
                inSec: 0, outSec: exportEnd, soloAudioTracks: pub.audioTracks
            }).then(function (exp) {
                status("Transcribing (Parakeet)…", "info");
                var deps = LETier2.detect(settings.tier2);
                return LETier2.transcribe(deps, exp.wavPath, function (n, total) {
                    status("Transcribing (Parakeet)… chunk " + n + "/" + total, "info");
                }).then(function (tr) {
                    LETier2.cleanupWav(exp.wavPath);
                    // Cache for the rest of the session (Find/captions/zooms).
                    // full=false when capped, so a later Find/captions run that
                    // wants the WHOLE timeline re-transcribes instead of reusing
                    // a narration-only transcript.
                    transcriptCache = {
                        fingerprint: exp.fingerprint, text: tr.text, words: tr.words,
                        scope: null, full: !capped, seqEnd: exportEnd
                    };
                    return tr;
                });
            });
        }).then(function (tr) {
            // Bucket transcript words into the narration segments.
            var sections = [];
            for (var s = 0; s < pub.segments.length; s++) {
                var seg = pub.segments[s];
                // YouTube only renders chapters if the FIRST timestamp is 0:00
                // — clamp it in code rather than trusting the LLM.
                if (s === 0) seg = { start: 0, end: seg.end };
                var text = [];
                for (var w = 0; w < tr.words.length; w++) {
                    if (tr.words[w].start >= seg.start - 0.2 && tr.words[w].start < seg.end + 0.2) {
                        text.push(tr.words[w].w);
                    }
                }
                sections.push({ at: seg.start, text: text.join(" ") });
            }
            status("Asking the LLM for chapters, description, tags, titles…", "info");
            var segLines = [];
            for (var i = 0; i < sections.length; i++) {
                segLines.push("[Chapter " + (i + 1) + " @ " + ytTimestamp(sections[i].at) + "]\n" + sections[i].text);
            }
            var userMsg =
                "Video: \"" + pub.seqName + "\". Narration transcript in " + sections.length +
                " pre-segmented chapters:\n\n" + segLines.join("\n\n") +
                "\n\nReturn ONLY a JSON object: {\"chapters\":[{\"timestamp\":\"M:SS\",\"title\":\"...\"}] (one per segment, in order, keep the given timestamps EXACTLY), " +
                "\"description\":\"full YouTube description (chapters NOT included; I append them)\", " +
                "\"tags\":[...] (YouTube allows 500 characters TOTAL across all tags — use nearly all of it: broad discovery tags, specific topic tags, name/term variants and common misspellings), " +
                "\"titles\":[\"5-10 title options\"]}";
            // Ask the LLM, parse its JSON, and retry a couple of times if the
            // reply won't parse (LLMs occasionally emit a stray comma / bad
            // quote / truncated object — "Unexpected token in JSON"). Each
            // retry restates the format demand and nudges temperature down so
            // the model is less likely to wander off-format again.
            function askKit(attempt) {
                var extraNudge = attempt === 0 ? "" :
                    "\n\nIMPORTANT: your previous reply was not valid JSON. Reply with ONE valid, complete JSON object and NOTHING else — no prose, no markdown fences, no trailing commas, straight quotes only.";
                return LELlm.chat(settings.ai, [
                    { role: "system", content: settings.ai.publishPrompt },
                    { role: "user", content: userMsg + extraNudge }
                ], { temperature: Math.max(0.2, 0.8 - attempt * 0.3) }).then(function (reply) {
                    try {
                        return LELlm.extractJson(reply);
                    } catch (parseErr) {
                        if (attempt < 2) {
                            status("LLM reply wasn't valid JSON — retrying (" + (attempt + 2) + "/3)…", "info");
                            return askKit(attempt + 1);
                        }
                        throw new Error("the LLM kept returning invalid JSON (" + parseErr.message + "). Try again, or switch models in Settings > AI.");
                    }
                });
            }
            return askKit(0).then(function (kit) {
                // Assemble the output file.
                var out = [];
                out.push("=== TITLE OPTIONS ===");
                var i;
                var titles = kit.titles || [];
                if (typeof titles === "string") titles = titles.split("\n");
                for (i = 0; i < titles.length; i++) {
                    var ti = String(titles[i]).replace(/^\s+|\s+$/g, "");
                    if (ti) out.push((i + 1) + ". " + ti);
                }
                out.push("", "=== DESCRIPTION ===", kit.description || "");
                out.push("", "=== CHAPTERS (paste into description) ===");
                var ch = kit.chapters || [];
                for (i = 0; i < ch.length; i++) out.push(ch[i].timestamp + " " + ch[i].title);
                // Tags may come back as an array OR one comma-separated string
                // (LLMs do both; iterating a string by index yields single
                // LETTERS — the owner got "O, n, e, ..." as tags).
                var rawTags = kit.tags || [];
                if (typeof rawTags === "string") rawTags = rawTags.split(",");
                var cleanTags = [];
                for (i = 0; i < rawTags.length; i++) {
                    var tt = String(rawTags[i]).replace(/^\s+|\s+$/g, "");
                    if (tt) cleanTags.push(tt);
                }
                // YouTube hard-caps tags at 500 characters total — trim here so
                // a paste never gets rejected.
                var tags = [];
                var tagLen = 0;
                for (i = 0; i < cleanTags.length; i++) {
                    var tg = cleanTags[i];
                    if (tagLen + tg.length + 2 > 500) break;
                    tags.push(tg);
                    tagLen += tg.length + 2;
                }
                out.push("", "=== TAGS (" + tagLen + "/500 chars) ===", tags.join(", "));
                var textOut = out.join("\n");

                // Write next to the project file (fall back to a save dialog).
                var saved = null;
                try {
                    var nodeRequire = (window.cep_node && window.cep_node.require) || (typeof require === "function" ? require : null);
                    var fsN = nodeRequire("fs");
                    if (pub.projectPath) {
                        var dir = pub.projectPath.replace(/\\/g, "/").replace(/\/[^\/]*$/, "");
                        saved = dir + "/" + pub.seqName.replace(/[^\w\- ]+/g, "") + " - publish kit.txt";
                        fsN.writeFileSync(saved, textOut, "utf8");
                    }
                } catch (eW) { saved = null; }
                if (!saved) {
                    var resD = window.cep.fs.showSaveDialogEx("Save publish kit", null, ["txt"], "publish-kit.txt");
                    if (resD && resD.data) {
                        var nodeRequire2 = (window.cep_node && window.cep_node.require) || (typeof require === "function" ? require : null);
                        nodeRequire2("fs").writeFileSync(resD.data, textOut, "utf8");
                        saved = resD.data;
                    }
                }
                busy = false;
                showPublishKit(textOut);
                status(saved ? "Publish kit saved: " + saved : "Publish kit ready (not saved to disk).", "ok");
            });
        }).catch(function (e) {
            busy = false;
            status("Publish Kit: " + e.message, "err");
        });
    }

    // Render the kit into the QC report area (scrollable, copy-paste friendly).
    function showPublishKit(text) {
        var box = document.getElementById("qcReport");
        box.innerHTML = "";
        var head = document.createElement("div");
        head.className = "qc-head";
        head.textContent = "Publish kit";
        var copy = document.createElement("button");
        copy.className = "mini";
        copy.textContent = "Copy all";
        copy.addEventListener("click", function () {
            try {
                var ta = box.querySelector("textarea");
                ta.select();
                document.execCommand("copy");
                status("Copied to clipboard.", "ok");
            } catch (e) { status("Copy failed — select and copy manually.", "err"); }
        });
        head.appendChild(copy);
        var close = document.createElement("button");
        close.className = "mini";
        close.textContent = "✕";
        close.addEventListener("click", function () { box.style.display = "none"; });
        head.appendChild(close);
        box.appendChild(head);
        var ta = document.createElement("textarea");
        ta.className = "kit-text";
        ta.value = text;
        ta.readOnly = true;
        box.appendChild(ta);
        box.style.display = "block";
    }

    // ------------------------------------------------------------------
    // Sentence segmentation (shared by smart zooms + repetition removal):
    // split the word stream at sentence punctuation or gaps > 0.8s.
    // ------------------------------------------------------------------
    function sentencesFromWords(words) {
        var out = [];
        var cur = null;
        for (var i = 0; i < words.length; i++) {
            var w = words[i];
            if (!cur) {
                cur = { start: w.start, end: w.end, words: [w] };
            } else {
                cur.words.push(w);
                cur.end = w.end;
            }
            var gapNext = (i + 1 < words.length) ? words[i + 1].start - w.end : 99;
            if (/[.!?]$/.test(w.w) || gapNext > 0.8) {
                var t = [];
                for (var k = 0; k < cur.words.length; k++) t.push(cur.words[k].w);
                cur.text = t.join(" ");
                out.push(cur);
                cur = null;
            }
        }
        return out;
    }

    // ------------------------------------------------------------------
    // Smart Zooms — LLM RANKS moments (score 1-10 + reason); code enforces
    // the caps; markers first; apply runs the Zoomify engine at survivors.
    // ------------------------------------------------------------------
    var pendingZoom = null; // [{time, style}]

    function showZoomProposal(moments) {
        pendingCut = null;
        pendingZoom = moments;
        var bar = document.getElementById("silenceBar");
        bar.innerHTML = "";
        var label = document.createElement("span");
        label.textContent = moments.length + " zoom moment" + (moments.length === 1 ? "" : "s") +
            " marked (reasons in marker comments) — delete the ones you don't want, then:";
        bar.appendChild(label);
        var apply = document.createElement("button");
        apply.className = "mini";
        apply.textContent = "Apply zooms";
        apply.addEventListener("click", applyPendingZoom);
        bar.appendChild(apply);
        var drop = document.createElement("button");
        drop.className = "mini";
        drop.textContent = "Dismiss";
        drop.addEventListener("click", function () {
            pendingZoom = null;
            bar.style.display = "none";
        });
        bar.appendChild(drop);
        bar.style.display = "flex";
    }

    function applyPendingZoom() {
        if (!pendingZoom || busy) return;
        busy = true;
        status("Checking surviving zoom markers…", "info");
        LEBridge.call("LE_listMarkers", { prefix: "LE Zoom" }).then(function (res) {
            if (!res.ok) { busy = false; status(res.error, "err"); return; }
            var survivors = [];
            for (var i = 0; i < pendingZoom.length; i++) {
                for (var m = 0; m < res.data.markers.length; m++) {
                    if (Math.abs(res.data.markers[m].at - pendingZoom[i].time) < 0.05) {
                        survivors.push(pendingZoom[i]);
                        break;
                    }
                }
            }
            if (survivors.length === 0) {
                busy = false;
                pendingZoom = null;
                document.getElementById("silenceBar").style.display = "none";
                status("No zoom markers left — nothing applied.", "err");
                return;
            }
            var z = settings.smartzoom;
            var curve = curveById(z.curveId);
            status("Applying " + survivors.length + " zoom(s)…", "info");
            LEBridge.call("LE_zoomAtTimes", {
                moments: survivors,
                zoomAmount: z.zoomAmount,
                durationSec: z.durationSec,
                holdSec: z.holdSec,
                samples: z.samples,
                curve: { cp1: curve.cp1, cp2: curve.cp2 }
            }).then(function (zr) {
                if (!zr.ok) { busy = false; status(zr.error, "err"); return; }
                LEBridge.call("LE_deleteMarkers", { prefix: "LE Zoom", dropJournalBatch: true }).then(function () {
                    busy = false;
                    pendingZoom = null;
                    document.getElementById("silenceBar").style.display = "none";
                    var msg = "Applied " + zr.data.applied + " smart zoom(s). Panel Undo reverses them.";
                    if (zr.data.skipped.length > 0) msg += " SKIPPED " + zr.data.skipped.length + ": " + zr.data.skipped.join(" | ");
                    // err styling when something was skipped so the report
                    // doesn't auto-hide before it's read
                    status(msg, zr.data.skipped.length > 0 ? "err" : "ok");
                });
            });
        });
    }

    // Selection mode: the user hand-picked clips (mascot pops) — each one
    // becomes a zoom: ramp in at its start, settle out ending at its end.
    // Deterministic and LLM-free; applied directly (selection IS the review).
    function zoomSelectedClips(clips) {
        var z = settings.smartzoom;
        var curve = curveById(z.curveId);
        var curvePayload = { cp1: curve.cp1, cp2: curve.cp2 };

        // Selected ADJUSTMENT LAYERS = rebuild their zoom to the current
        // bounds (the resize workflow); everything else gets a new zoom.
        var layers = [];
        var moments = [];
        for (var i = 0; i < clips.length; i++) {
            if (clips[i].isAdjustment) {
                layers.push({ trackIndex: clips[i].trackIndex, start: clips[i].start });
                continue;
            }
            var len = clips[i].end - clips[i].start;
            if (len < 0.4) continue; // too short to read as a zoom
            // Offset so transitions (Fold) breathe: zoom in AFTER the clip
            // lands, settle out BEFORE it leaves. Offsets shrink on short clips.
            var off = Math.min(z.selOffsetSec !== undefined ? z.selOffsetSec : 0.7, len / 4);
            var start = clips[i].start + off;
            var settleStart = Math.max(start + z.durationSec + 0.1, clips[i].end - off - z.durationSec);
            moments.push({ time: start, until: settleStart, style: "in" });
        }
        if (moments.length === 0 && layers.length === 0) {
            busy = false;
            status("Selected clips are all too short to zoom on.", "err");
            return;
        }

        var summary = [];
        var hadSkips = false;

        function finish() {
            busy = false;
            status(summary.join(" ") + (hadSkips ? "" : " Panel Undo reverses new zooms; Ctrl+Z for rebuilds."), hadSkips ? "err" : "ok");
        }

        function doRebuilds() {
            if (layers.length === 0) { finish(); return; }
            status("Rebuilding " + layers.length + " zoom layer(s)…", "info");
            LEBridge.call("LE_rebuildZoomLayers", {
                layers: layers,
                zoomAmount: z.zoomAmount,
                durationSec: z.durationSec,
                samples: z.samples,
                curve: curvePayload
            }).then(function (rr) {
                if (!rr.ok) { summary.push("Rebuild failed: " + rr.error); hadSkips = true; }
                else {
                    summary.push("Rebuilt " + rr.data.rebuilt + " layer(s).");
                    if (rr.data.skipped.length > 0) { summary.push("SKIPPED: " + rr.data.skipped.join(" | ")); hadSkips = true; }
                }
                finish();
            });
        }

        if (moments.length === 0) { doRebuilds(); return; }
        status("Zooming on " + moments.length + " selected clip(s)…", "info");
        LEBridge.call("LE_zoomAtTimes", {
            moments: moments,
            zoomAmount: z.zoomAmount,
            durationSec: z.durationSec,
            holdSec: z.holdSec,
            samples: z.samples,
            curve: curvePayload
        }).then(function (zr) {
            if (!zr.ok) { summary.push(zr.error); hadSkips = true; }
            else {
                summary.push("Zoomed on " + zr.data.applied + " clip(s).");
                if (zr.data.skipped.length > 0) { summary.push("SKIPPED: " + zr.data.skipped.join(" | ")); hadSkips = true; }
            }
            doRebuilds();
        });
    }

    function opSmartZoom() {
        if (busy) return;
        hideSilenceBar();
        busy = true;
        // Video clips selected → selection mode (no LLM). Otherwise → the
        // transcript/LLM ranking mode.
        LEBridge.call("LE_listSelectedVideoClips").then(function (selRes) {
            if (selRes.ok && selRes.data.clips.length > 0) {
                zoomSelectedClips(selRes.data.clips);
                return;
            }
            if (!LELlm.configured(settings.ai)) {
                busy = false;
                status("Select clips to zoom on directly, or configure the LLM (Settings > AI) for transcript-based smart zooms.", "err");
                return;
            }
            runLlmSmartZoom();
        });
    }

    function runLlmSmartZoom() {
        var run = transcriptCache ? Promise.resolve(transcriptCache) : getTranscript();
        run.then(function (tr) {
            if (!tr.words.length) { busy = false; status("Transcript is empty.", "err"); return; }
            var sentences = sentencesFromWords(tr.words);
            var lines = [];
            for (var i = 0; i < sentences.length; i++) {
                lines.push("[" + sentences[i].start.toFixed(1) + "s-" + sentences[i].end.toFixed(1) + "s] " + sentences[i].text);
            }
            status("Asking the LLM to rank zoom moments…", "info");
            return LELlm.chat(settings.ai, [
                {
                    role: "system",
                    content: "You pick moments in a video narration where a punch-in zoom would land well. Philosophy: " +
                        settings.smartzoom.prompt +
                        " Return ONLY JSON: {\"moments\":[{\"seconds\":<number, a line's START time>,\"untilSeconds\":<number, when the BEAT ends — usually that line's end time>,\"score\":<1-10>,\"style\":\"in\"|\"out\"|\"pan\",\"reason\":\"short\"}]} — up to 15 candidates, ranked honestly; score 10 = unmissable. Style: \"in\" = punch in, hold while the point lands, settle back (emphasis, punchlines); \"out\" = start punched-in and settle back immediately (reveals, aftermath beats); \"pan\" = punch in with a slow lateral drift (longer explanatory beats that still deserve energy)."
                },
                { role: "user", content: lines.join("\n") }
            ], { temperature: 0.4 }).then(function (reply) {
                var parsed = LELlm.extractJson(reply);
                var moments = parsed.moments || [];
                var z = settings.smartzoom;
                // Enforce sensitivity + the hard cap IN CODE, whatever the LLM said.
                var eligible = [];
                var skipIntro = (z.skipIntroSec !== undefined) ? z.skipIntroSec : 15;
                for (var m = 0; m < moments.length; m++) {
                    var sec = Number(moments[m].seconds);
                    var score = Number(moments[m].score);
                    // The intro is hand-edited (AE graphics, retention hooks) —
                    // auto-zooms there fight the human edit. Excluded in code.
                    if (isFinite(sec) && sec < skipIntro) continue;
                    if (isFinite(sec) && isFinite(score) && score >= z.minScore) {
                        // Hold until the beat ends, clamped to [ramp+0.3, maxHold].
                        var untilRaw = Number(moments[m].untilSeconds);
                        var until = null;
                        if (isFinite(untilRaw) && untilRaw > sec) {
                            var maxHold = (z.maxHoldSec !== undefined) ? z.maxHoldSec : 6;
                            until = sec + Math.min(Math.max(untilRaw - sec, z.durationSec + 0.3), maxHold);
                        }
                        var mStyle = moments[m].style;
                        if (mStyle !== "out" && mStyle !== "pan") mStyle = "in";
                        eligible.push({
                            sec: sec, until: until, score: score,
                            style: mStyle,
                            reason: String(moments[m].reason || "")
                        });
                    }
                }
                // Score-priority greedy with a MINIMUM SPACING rule: in a
                // cluster of close moments only the best one survives (owner
                // saw markers stacked right next to each other — spammy).
                eligible.sort(function (a, b) { return b.score - a.score; });
                var minGap = (z.minGapSec !== undefined) ? z.minGapSec : 10;
                var accepted = [];
                for (var g = 0; g < eligible.length; g++) {
                    var ok = true;
                    for (var h = 0; h < accepted.length; h++) {
                        if (Math.abs(accepted[h].sec - eligible[g].sec) < minGap) { ok = false; break; }
                    }
                    if (ok) accepted.push(eligible[g]);
                }
                var durationMin = Math.max(1 / 60, (tr.words[tr.words.length - 1].end - tr.words[0].start) / 60);
                var cap = Math.max(1, Math.floor(durationMin * z.maxPerMinute));
                // Optional whole-video budget on top of the per-minute cap.
                if (z.maxTotal && z.maxTotal > 0) cap = Math.min(cap, Math.round(z.maxTotal));
                eligible = accepted.slice(0, cap);
                eligible.sort(function (a, b) { return a.sec - b.sec; });
                if (eligible.length === 0) {
                    busy = false;
                    status("No moments scored ≥ " + z.minScore + " — lower the sensitivity in Settings > Smart zooms.", "ok");
                    return;
                }
                var markers = [];
                var proposal = [];
                for (var e = 0; e < eligible.length; e++) {
                    proposal.push({ time: eligible[e].sec, until: eligible[e].until, style: eligible[e].style });
                    markers.push({
                        at: eligible[e].sec,
                        name: "LE Zoom " + (e + 1),
                        comment: "[" + eligible[e].score + "/10, " + eligible[e].style + "] " + eligible[e].reason
                    });
                }
                return LEBridge.call("LE_addMarkers", { prefix: "LE Zoom", markers: markers }).then(function (res) {
                    busy = false;
                    if (!res.ok) { status(res.error, "err"); return; }
                    showZoomProposal(proposal);
                    status("Marked " + res.data.added + " zoom moment(s) — prune, then Apply.", "ok");
                });
            });
        }).catch(function (e) {
            busy = false;
            status("Smart zooms: " + e.message, "err");
        });
    }

    // ------------------------------------------------------------------
    // Repetition removal — near-duplicate sentences (retakes): fuzzy match,
    // LLM-confirm when configured, then the standard review-first cut flow
    // (the EARLIER take is the cut candidate).
    // ------------------------------------------------------------------
    function wordSet(text) {
        var raw = text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/);
        var set = {};
        var n = 0;
        for (var i = 0; i < raw.length; i++) {
            if (raw[i].length > 1) { if (!set[raw[i]]) n++; set[raw[i]] = true; }
        }
        return { set: set, size: n };
    }

    function similarity(a, b) {
        var inter = 0;
        for (var k in a.set) { if (a.set.hasOwnProperty(k) && b.set[k]) inter++; }
        var union = a.size + b.size - inter;
        return union === 0 ? 0 : inter / union;
    }

    function opRepetition() {
        if (busy) return;
        hideSilenceBar();
        busy = true;
        var run = transcriptCache ? Promise.resolve(transcriptCache) : getTranscript();
        run.then(function (tr) {
            var sentences = sentencesFromWords(tr.words);
            var thr = settings.repetition.similarity;
            var pairs = [];
            var i, j;
            for (i = 0; i < sentences.length; i++) {
                sentences[i].ws = wordSet(sentences[i].text);
            }
            for (i = 0; i < sentences.length; i++) {
                if (sentences[i].ws.size < 4) continue;
                for (j = i + 1; j < Math.min(sentences.length, i + 8); j++) {
                    if (sentences[j].ws.size < 4) continue;
                    if (similarity(sentences[i].ws, sentences[j].ws) >= thr) {
                        pairs.push({ earlier: i, later: j });
                        break;
                    }
                }
            }
            if (pairs.length === 0) {
                busy = false;
                status("No repeated takes found (similarity ≥ " + thr + ").", "ok");
                return;
            }
            // LLM confirmation pass when configured (fuzzy match alone flags
            // legit repetition like refrains).
            var confirm;
            if (LELlm.configured(settings.ai)) {
                status("Confirming " + pairs.length + " retake candidate(s) with the LLM…", "info");
                var listing = [];
                for (i = 0; i < pairs.length; i++) {
                    listing.push((i + 1) + ".\nA: " + sentences[pairs[i].earlier].text + "\nB: " + sentences[pairs[i].later].text);
                }
                confirm = LELlm.chat(settings.ai, [
                    {
                        role: "system",
                        content: "Each numbered item has two similar transcript sentences A (earlier) and B (later). Answer with ONLY JSON {\"retakes\":[numbers]} listing items where B is clearly a RE-RECORDING/second take of A (not intentional repetition, callbacks, or refrains)."
                    },
                    { role: "user", content: listing.join("\n\n") }
                ], { temperature: 0.1 }).then(function (reply) {
                    var confirmed = LELlm.extractJson(reply).retakes || [];
                    var keep = [];
                    for (var c = 0; c < confirmed.length; c++) {
                        var idx = Number(confirmed[c]) - 1;
                        if (idx >= 0 && idx < pairs.length) keep.push(pairs[idx]);
                    }
                    return keep;
                });
            } else {
                confirm = Promise.resolve(pairs);
            }
            confirm.then(function (finalPairs) {
                if (finalPairs.length === 0) {
                    busy = false;
                    status("LLM says none of the similar sentences are actual retakes.", "ok");
                    return;
                }
                var ranges = [];
                var markers = [];
                for (var p = 0; p < finalPairs.length; p++) {
                    var early = sentences[finalPairs[p].earlier];
                    ranges.push({ start: Math.max(0, early.start - 0.05), end: early.end + 0.05 });
                    markers.push({
                        at: Math.max(0, early.start - 0.05),
                        name: "LE Retake " + (p + 1),
                        comment: "Earlier take: \"" + early.text.slice(0, 80) + "\""
                    });
                }
                LEBridge.call("LE_addMarkers", { prefix: "LE Retake", markers: markers }).then(function (res) {
                    busy = false;
                    if (!res.ok) { status(res.error, "err"); return; }
                    showCutProposal(ranges, "LE Retake", "retake", tr.scope);
                    status("Marked " + res.data.added + " earlier take(s) — review, then cut.", "ok");
                });
            }).catch(function (e) {
                busy = false;
                status("Repetition: " + e.message, "err");
            });
        }).catch(function (e) {
            busy = false;
            status("Repetition: " + e.message, "err");
        });
    }

    // ------------------------------------------------------------------
    // Scene Scatter — recut selected clips at real shot boundaries (ffmpeg
    // scene detection on the source), merge slivers, per-shot variance.
    // Review-first: boundary markers, prune, Apply.
    // ------------------------------------------------------------------
    var pendingScatter = null; // {clips (from LE_getScatterInfo), fps}

    function opScatter() {
        if (busy) return;
        hideSilenceBar();
        var deps = LETier2.detect(settings.tier2);
        if (!deps.ffmpeg) {
            status("Scene Scatter needs ffmpeg. Reinstall Lightning Edit or choose ffmpeg in Settings > Tier 2.", "err");
            return;
        }
        busy = true;
        status("Reading selected clips…", "info");
        LEBridge.call("LE_getScatterInfo").then(function (res) {
            if (!res.ok) { busy = false; status(res.error, "err"); return; }
            var info = res.data;
            var sc = settings.scatter;
            var allMarkers = [];
            var idx = 0;

            function nextClip(n) {
                if (n >= info.clips.length) {
                    if (allMarkers.length === 0) {
                        busy = false;
                        status("No shot changes found in the selected clip(s) (threshold " + sc.threshold + ").", "ok");
                        return;
                    }
                    LEBridge.call("LE_addMarkers", { prefix: "LE Scatter", markers: allMarkers }).then(function (mr) {
                        busy = false;
                        if (!mr.ok) { status(mr.error, "err"); return; }
                        pendingScatter = info;
                        showScatterBar(mr.data.added);
                        status("Marked " + mr.data.added + " shot boundar" + (mr.data.added === 1 ? "y" : "ies") + " — delete any you want to keep uncut, then Apply.", "ok");
                    });
                    return;
                }
                var clip = info.clips[n];
                status("Detecting shots in clip " + (n + 1) + "/" + info.clips.length + "…", "info");
                LETier2.detectScenes(deps.ffmpeg.cmd, clip.mediaPath, clip.inPoint, clip.end - clip.start, sc.threshold)
                    .then(function (times) {
                        // source-window time → sequence time; merge slivers.
                        var minLen = sc.minShotFrames / info.fps;
                        var bounds = [];
                        var prev = 0;
                        for (var b = 0; b < times.length; b++) {
                            if (times[b] - prev < minLen) continue; // shot too short — merge forward
                            if ((clip.end - clip.start) - times[b] < minLen) continue; // sliver at tail
                            bounds.push(clip.start + times[b]);
                            prev = times[b];
                        }
                        for (var q = 0; q < bounds.length; q++) {
                            idx++;
                            allMarkers.push({
                                at: bounds[q],
                                name: "LE Scatter " + idx,
                                comment: "shot boundary (clip " + (n + 1) + ")"
                            });
                        }
                        nextClip(n + 1);
                    })
                    .catch(function (e) {
                        busy = false;
                        status("Scatter: " + e.message, "err");
                    });
            }
            nextClip(0);
        });
    }

    function showScatterBar(count) {
        pendingCut = null;
        pendingZoom = null;
        pendingSplit = null;
        var bar = document.getElementById("silenceBar");
        bar.innerHTML = "";
        var label = document.createElement("span");
        label.textContent = count + " shot boundar" + (count === 1 ? "y" : "ies") + " marked — prune, then:";
        bar.appendChild(label);
        var apply = document.createElement("button");
        apply.className = "mini";
        apply.textContent = "Apply scatter";
        apply.addEventListener("click", applyPendingScatter);
        bar.appendChild(apply);
        var drop = document.createElement("button");
        drop.className = "mini";
        drop.textContent = "Dismiss";
        drop.addEventListener("click", function () {
            pendingScatter = null;
            bar.style.display = "none";
        });
        bar.appendChild(drop);
        bar.style.display = "flex";
    }

    function applyPendingScatter() {
        if (!pendingScatter || busy) return;
        busy = true;
        status("Checking surviving boundary markers…", "info");
        LEBridge.call("LE_listMarkers", { prefix: "LE Scatter" }).then(function (res) {
            if (!res.ok) { busy = false; status(res.error, "err"); return; }
            var sc = settings.scatter;
            var jobs = [];
            for (var n = 0; n < pendingScatter.clips.length; n++) {
                var clip = pendingScatter.clips[n];
                var cutTimes = [];
                for (var m = 0; m < res.data.markers.length; m++) {
                    var at = res.data.markers[m].at;
                    if (at > clip.start + 0.01 && at < clip.end - 0.01) cutTimes.push(at);
                }
                if (cutTimes.length === 0) continue;
                cutTimes.sort(function (a, b) { return a - b; });
                // Shots between boundaries (incl. clip head/tail): each knows
                // its SOURCE in-point and duration so the order can be shuffled.
                var edges = [clip.start].concat(cutTimes, [clip.end]);
                var shots = [];
                for (var s = 0; s < edges.length - 1; s++) {
                    shots.push({
                        srcIn: clip.inPoint + (edges[s] - clip.start),
                        dur: edges[s + 1] - edges[s]
                    });
                }
                var shuffled = sc.shuffle && shots.length > 1;
                if (shuffled) {
                    // Fisher–Yates; retry once if it lands on the identity order.
                    for (var tries = 0; tries < 2; tries++) {
                        for (var f = shots.length - 1; f > 0; f--) {
                            var r = Math.floor(Math.random() * (f + 1));
                            var tmp = shots[f]; shots[f] = shots[r]; shots[r] = tmp;
                        }
                        var identity = true;
                        var walk = clip.inPoint;
                        for (var c3 = 0; c3 < shots.length; c3++) {
                            if (Math.abs(shots[c3].srcIn - walk) > 0.001) { identity = false; break; }
                            walk += shots[c3].dur;
                        }
                        if (!identity) break;
                    }
                }
                // Timeline is rebuilt as cumulative shuffled durations (same
                // total length), so cuts land at NEW positions.
                var segments = [];
                var newCuts = [];
                var pos = clip.start;
                for (var s2 = 0; s2 < shots.length; s2++) {
                    if (s2 > 0) newCuts.push(pos);
                    var flip = sc.flipEnabled && (Math.random() * 100 < sc.flipChancePct);
                    var scale = sc.scaleMin + Math.random() * (sc.scaleMax - sc.scaleMin);
                    segments.push({
                        start: pos + 0.02,
                        srcIn: shuffled ? shots[s2].srcIn : null,
                        scale: Math.round(scale * 10) / 10,
                        flip: flip
                    });
                    pos += shots[s2].dur;
                }
                jobs.push({ trackIndex: clip.trackIndex, cutTimes: newCuts, segments: segments });
            }
            if (jobs.length === 0) {
                busy = false;
                pendingScatter = null;
                document.getElementById("silenceBar").style.display = "none";
                status("No boundary markers left inside the selected clips — nothing to scatter.", "err");
                return;
            }
            status("Scattering…", "info");
            LEBridge.call("LE_applyScatter", { jobs: jobs }).then(function (ar) {
                if (!ar.ok) { busy = false; status(ar.error, "err"); return; }
                LEBridge.call("LE_deleteMarkers", { prefix: "LE Scatter", dropJournalBatch: true }).then(function () {
                    busy = false;
                    pendingScatter = null;
                    document.getElementById("silenceBar").style.display = "none";
                    var msg = "Scattered: " + ar.data.cuts + " cut(s), " + ar.data.segments + " segment(s) treated. Undo with Premiere's Ctrl+Z.";
                    if (ar.data.warnings.length > 0) msg += " WARNINGS: " + ar.data.warnings.join(" | ");
                    status(msg, ar.data.warnings.length > 0 ? "err" : "ok");
                });
            });
        });
    }

    // Scene Split — same shot-boundary detection as Scene Scatter, but ONLY
    // razors at the boundaries: no scale/flip/shuffle, clips stay in place
    // and in order. Review-first: boundary markers, prune, Apply.
    // ------------------------------------------------------------------
    var pendingSplit = null; // {clips (from LE_getScatterInfo), fps}

    function opSplit() {
        if (busy) return;
        hideSilenceBar();
        var deps = LETier2.detect(settings.tier2);
        if (!deps.ffmpeg) {
            status("Scene Split needs ffmpeg. Reinstall Lightning Edit or choose ffmpeg in Settings > Tier 2.", "err");
            return;
        }
        busy = true;
        status("Reading selected clips…", "info");
        LEBridge.call("LE_getScatterInfo").then(function (res) {
            if (!res.ok) { busy = false; status(res.error, "err"); return; }
            var info = res.data;
            var sp = settings.split;
            var allMarkers = [];
            var idx = 0;

            function nextClip(n) {
                if (n >= info.clips.length) {
                    if (allMarkers.length === 0) {
                        busy = false;
                        status("No shot changes found in the selected clip(s) (threshold " + sp.threshold + ").", "ok");
                        return;
                    }
                    LEBridge.call("LE_addMarkers", { prefix: "LE Split", markers: allMarkers }).then(function (mr) {
                        busy = false;
                        if (!mr.ok) { status(mr.error, "err"); return; }
                        pendingSplit = info;
                        showSplitBar(mr.data.added);
                        status("Marked " + mr.data.added + " shot boundar" + (mr.data.added === 1 ? "y" : "ies") + " — delete any you want to keep uncut, then Apply.", "ok");
                    });
                    return;
                }
                var clip = info.clips[n];
                status("Detecting shots in clip " + (n + 1) + "/" + info.clips.length + "…", "info");
                LETier2.detectScenes(deps.ffmpeg.cmd, clip.mediaPath, clip.inPoint, clip.end - clip.start, sp.threshold)
                    .then(function (times) {
                        var minLen = sp.minShotFrames / info.fps;
                        var bounds = [];
                        var prev = 0;
                        for (var b = 0; b < times.length; b++) {
                            if (times[b] - prev < minLen) continue;
                            if ((clip.end - clip.start) - times[b] < minLen) continue;
                            bounds.push(clip.start + times[b]);
                            prev = times[b];
                        }
                        for (var q = 0; q < bounds.length; q++) {
                            idx++;
                            allMarkers.push({
                                at: bounds[q],
                                name: "LE Split " + idx,
                                comment: "shot boundary (clip " + (n + 1) + ")"
                            });
                        }
                        nextClip(n + 1);
                    })
                    .catch(function (e) {
                        busy = false;
                        status("Split: " + e.message, "err");
                    });
            }
            nextClip(0);
        });
    }

    function showSplitBar(count) {
        pendingCut = null;
        pendingZoom = null;
        pendingScatter = null;
        var bar = document.getElementById("silenceBar");
        bar.innerHTML = "";
        var label = document.createElement("span");
        label.textContent = count + " shot boundar" + (count === 1 ? "y" : "ies") + " marked — prune, then:";
        bar.appendChild(label);
        var apply = document.createElement("button");
        apply.className = "mini";
        apply.textContent = "Apply split";
        apply.addEventListener("click", applyPendingSplit);
        bar.appendChild(apply);
        var drop = document.createElement("button");
        drop.className = "mini";
        drop.textContent = "Dismiss";
        drop.addEventListener("click", function () {
            pendingSplit = null;
            bar.style.display = "none";
        });
        bar.appendChild(drop);
        bar.style.display = "flex";
    }

    function applyPendingSplit() {
        if (!pendingSplit || busy) return;
        busy = true;
        status("Checking surviving boundary markers…", "info");
        LEBridge.call("LE_listMarkers", { prefix: "LE Split" }).then(function (res) {
            if (!res.ok) { busy = false; status(res.error, "err"); return; }
            var jobs = [];
            for (var n = 0; n < pendingSplit.clips.length; n++) {
                var clip = pendingSplit.clips[n];
                var cutTimes = [];
                for (var m = 0; m < res.data.markers.length; m++) {
                    var at = res.data.markers[m].at;
                    if (at > clip.start + 0.01 && at < clip.end - 0.01) cutTimes.push(at);
                }
                if (cutTimes.length === 0) continue;
                cutTimes.sort(function (a, b) { return a - b; });
                // Plain razor cuts only — no treatment, no reordering.
                var edges = [clip.start].concat(cutTimes, [clip.end]);
                var segments = [];
                for (var s = 0; s < edges.length - 1; s++) {
                    segments.push({ start: edges[s] + 0.02 });
                }
                jobs.push({ trackIndex: clip.trackIndex, cutTimes: cutTimes, segments: segments });
            }
            if (jobs.length === 0) {
                busy = false;
                pendingSplit = null;
                document.getElementById("silenceBar").style.display = "none";
                status("No boundary markers left inside the selected clips — nothing to split.", "err");
                return;
            }
            status("Splitting…", "info");
            LEBridge.call("LE_applyScatter", { jobs: jobs }).then(function (ar) {
                if (!ar.ok) { busy = false; status(ar.error, "err"); return; }
                LEBridge.call("LE_deleteMarkers", { prefix: "LE Split", dropJournalBatch: true }).then(function () {
                    busy = false;
                    pendingSplit = null;
                    document.getElementById("silenceBar").style.display = "none";
                    status("Split: " + ar.data.cuts + " cut(s) made. Undo with Premiere's Ctrl+Z.", "ok");
                });
            });
        });
    }

    // Baked-in "good settings" for the vocal effects, captured from the owner's
    // configured clip (Debug > Inspect audio clip). Values are Premiere's
    // normalized 0..1 params (sample-rate independent, so they reproduce the
    // same curve on any project). Applied automatically unless the settings
    // entry has its own .prfpset attached (which overrides). Param shape matches
    // LE__setParams: {index, name, set, value}.
    //   Vocal Enhancer Mode: 0 = Low Tone, 0.5 = High Tone, 1 = Music.
    //   Parametric EQ: the built-in "Vocal Enhancer" preset (high-pass on,
    //   bands 1-2 off, high-shelf lift, Ultra-Quiet on).
    var VOCAL_PRESET_PARAMS = {
        "Vocal Enhancer": [
            { index: 1, name: "Mode", set: true, value: 0 }
        ],
        "Parametric Equalizer": [
            { index: 1, name: "Low Shelf Frequency", set: true, value: 0.00376953580417 },
            { index: 2, name: "Low Shelf Gain", set: true, value: 0.5625 },
            { index: 3, name: "High Shelf Frequency", set: true, value: 0.72719186544418 },
            { index: 4, name: "High Shelf Gain", set: true, value: 0.64473682641983 },
            { index: 5, name: "EQ Band 1 Center Frequency", set: true, value: 0.00125104002655 },
            { index: 6, name: "EQ Band 1 Q", set: true, value: 0.00019998999778 },
            { index: 7, name: "EQ Band 1 Gain", set: true, value: 0.5 },
            { index: 8, name: "EQ Band 1 Enable", set: true, value: 0 },
            { index: 9, name: "EQ Band 2 Center Frequency", set: true, value: 0.00750626018271 },
            { index: 10, name: "EQ Band 2 Q", set: true, value: 0.00019998999778 },
            { index: 11, name: "EQ Band 2 Gain", set: true, value: 0.5 },
            { index: 12, name: "EQ Band 2 Enable", set: true, value: 0 },
            { index: 13, name: "EQ Band 3 Center Frequency", set: true, value: 0.0113210324198 },
            { index: 14, name: "EQ Band 3 Q", set: true, value: 0.00014998999541 },
            { index: 15, name: "EQ Band 3 Gain", set: true, value: 0.46842107176781 },
            { index: 16, name: "EQ Band 3 Enable", set: true, value: 1 },
            { index: 17, name: "EQ Band 4 Center Frequency", set: true, value: 0.13261100649834 },
            { index: 18, name: "EQ Band 4 Q", set: true, value: 0.00019998999778 },
            { index: 19, name: "EQ Band 4 Gain", set: true, value: 0.5 },
            { index: 20, name: "EQ Band 4 Enable", set: true, value: 1 },
            { index: 21, name: "EQ Band 5 Center Frequency", set: true, value: 0.53294402360916 },
            { index: 22, name: "EQ Band 5 Q", set: true, value: 0.00019998999778 },
            { index: 23, name: "EQ Band 5 Gain", set: true, value: 0.5 },
            { index: 24, name: "EQ Band 5 Enable", set: true, value: 1 },
            { index: 25, name: "Gain", set: true, value: 0.66666698455811 },
            { index: 26, name: "ConstantQ", set: true, value: 1 },
            { index: 27, name: "Low Shelf Filter Order", set: true, value: 0 },
            { index: 28, name: "High Shelf Filter Order", set: true, value: 0 },
            { index: 29, name: "Ultra-Quiet Mode", set: true, value: 1 },
            { index: 30, name: "Low Shelf Enable", set: true, value: 1 },
            { index: 31, name: "High Shelf Enable", set: true, value: 1 },
            { index: 33, name: "EQ Band 1 Bandwidth", set: true, value: 0.00263276020996 },
            { index: 34, name: "EQ Band 2 Bandwidth", set: true, value: 0.01079663727432 },
            { index: 35, name: "EQ Band 3 Bandwidth", set: true, value: 0.02103388682008 },
            { index: 36, name: "EQ Band 4 Bandwidth", set: true, value: 0.17407463490963 },
            { index: 37, name: "EQ Band 5 Bandwidth", set: true, value: 0.69656139612198 },
            { index: 38, name: "High-Pass Filter Enable", set: true, value: 1 },
            { index: 39, name: "High-Pass Cutoff Frequency", set: true, value: 0.00250208517537 },
            { index: 40, name: "High-Pass Slope", set: true, value: 0.40000000596046 },
            { index: 41, name: "Low-Pass Filter Enable", set: true, value: 0 },
            { index: 42, name: "Low-Pass Cutoff Frequency", set: true, value: 0.74979197978973 },
            { index: 43, name: "Low-Pass Slope", set: true, value: 0.40000000596046 }
        ]
    };

    // Vocal cleanup — add native Premiere audio effects (De-esser, Vocal
    // Enhancer, …) to the SELECTED audio clips in one click. Undoable.
    // ------------------------------------------------------------------
    function opVocal() {
        var chosen = [];
        var list = (settings.vocal && settings.vocal.effects) || [];
        for (var i = 0; i < list.length; i++) {
            if (list[i].enabled && list[i].name) {
                var item = { name: list[i].name, label: list[i].label || list[i].name };
                if (list[i].preset) {
                    // A user-attached .prfpset overrides the baked-in defaults.
                    try {
                        var parsed = LEPresets.parseFile(resolveAsset(list[i].preset));
                        if (parsed && parsed[0]) item.params = parsed[0].params;
                    } catch (eP) { }
                } else if (VOCAL_PRESET_PARAMS[list[i].name]) {
                    item.params = VOCAL_PRESET_PARAMS[list[i].name];
                }
                chosen.push(item);
            }
        }
        if (chosen.length === 0) {
            status("Vocal cleanup: every effect is toggled off in settings.", "err");
            return;
        }
        runOp("LE_applyAudioEffects", { effects: chosen }, function (d) {
            var msg = "Vocal cleanup: " + d.effectsApplied + " effect" + (d.effectsApplied === 1 ? "" : "s") +
                " added across " + d.clips + " clip" + (d.clips === 1 ? "" : "s") + ". Undoable.";
            if (d.warnings && d.warnings.length) msg += " WARNINGS: " + d.warnings.join(" | ");
            return msg;
        });
    }

    // Silence cut pipeline: export sequence audio → ffmpeg silencedetect →
    // review-first markers (default) or experimental direct cutting.
    function opSilence() {
        if (busy) return;
        hideSilenceBar(); // a new run supersedes any pending proposal
        var t2 = settings.tier2;
        var deps = LETier2.detect(t2, true);
        if (!deps.ffmpeg) {
            status("Silence cut needs ffmpeg. Reinstall Lightning Edit or choose ffmpeg in Settings > Tier 2.", "err");
            return;
        }
        busy = true;
        var wavPath = null;
        var scope = null;
        var offsetSec = 0;
        getSelectionScope().then(function (s) {
            scope = s;
            status(scope ? "Exporting selected clips' audio…" : "Exporting sequence audio…", "info");
            var rangeOpts = scope ? { inSec: scope.inSec, outSec: scope.outSec, soloAudioTracks: scope.audioTracks } : null;
            return LETier2.exportSequenceAudio(t2, rangeOpts);
        }).then(function (exp) {
            wavPath = exp.wavPath;
            offsetSec = exp.offsetSec || 0;
            status("Detecting silences…", "info");
            return LETier2.detectSilences(deps.ffmpeg.cmd, wavPath, t2.silence.thresholdDb, t2.silence.minSilenceSec);
        }).then(function (silences) {
            LETier2.cleanupWav(wavPath);
            var padded = LETier2.padSilences(silences, t2.silence.padSec, 0.1);
            // Drop the trailing open-ended silence (end of export is not a cut)
            // and shift WAV time to sequence time.
            var ranges = [];
            for (var i = 0; i < padded.length; i++) {
                if (padded[i].end !== null) {
                    ranges.push({ start: padded[i].start + offsetSec, end: padded[i].end + offsetSec });
                }
            }
            if (ranges.length === 0) {
                busy = false;
                status("No silences found (threshold " + t2.silence.thresholdDb + " dB, min " + t2.silence.minSilenceSec + "s).", "ok");
                return null;
            }
            if (t2.silence.applyMode === "cut" || t2.silence.applyMode === "cutRipple" || t2.silence.applyMode === "mute") {
                var ripple = t2.silence.applyMode === "cutRipple";
                var muteMode = t2.silence.applyMode === "mute";
                status((muteMode ? "Muting " : "Cutting ") + ranges.length + " silent range(s)…", "info");
                return LEBridge.call("LE_cutRanges", {
                    ranges: ranges,
                    closeGaps: ripple,
                    mute: muteMode,
                    audioTracks: scope ? scope.audioTracks : null,
                    videoTracks: scope ? scope.videoTracks : null
                }).then(function (res) {
                    busy = false;
                    if (!res.ok) { status(res.error, "err"); return null; }
                    var msg;
                    if (muteMode) {
                        msg = "Muted " + res.data.mutedAudio + " audio piece(s) across " + res.data.ranges + " silence(s). Panel Undo re-enables them.";
                    } else {
                        msg = "Cut " + res.data.ranges + " silence(s): removed " + res.data.removedVideo +
                            " video + " + res.data.removedAudio + " audio clip pieces" +
                            (res.data.rippled ? ", gaps closed" : "") + ".";
                        if (res.data.rippled) msg += " Use Premiere's Ctrl+Z to undo (ripple shifts everything downstream).";
                        else msg += " Panel Undo reverses it.";
                    }
                    if (res.data.razorFailures > 0) msg += " " + res.data.razorFailures + " razor call(s) failed — check the timeline.";
                    status(msg, res.data.razorFailures > 0 ? "err" : "ok");
                    return null;
                });
            }
            // Review-first: markers at every silent range.
            var markers = [];
            for (var m = 0; m < ranges.length; m++) {
                markers.push({
                    at: ranges[m].start,
                    name: "LE Silence " + (m + 1),
                    comment: ranges[m].start.toFixed(2) + "s → " + ranges[m].end.toFixed(2) + "s (" +
                        (ranges[m].end - ranges[m].start).toFixed(2) + "s)"
                });
            }
            return LEBridge.call("LE_addMarkers", { prefix: "LE Silence", markers: markers }).then(function (res) {
                busy = false;
                if (!res.ok) { status(res.error, "err"); return null; }
                showCutProposal(ranges, "LE Silence", "silence", scope);
                status("Marked " + res.data.added + " silent range(s) — review the markers, then use the buttons above.", "ok");
                return null;
            });
        }).catch(function (e) {
            if (wavPath) LETier2.cleanupWav(wavPath);
            busy = false;
            status("Silence cut: " + e.message, "err");
        });
    }

    function opBlurify() {
        runOp("LE_blurify", {
            overshootPct: settings.blurify.overshootPct,
            blurriness: settings.blurify.blurriness
        }, function (d) {
            return "Blurified " + d.clips + " clip" + (d.clips === 1 ? "" : "s") + " (scale " + d.scalePercent + "%).";
        });
    }

    function opSync() {
        runOp("LE_sync", undefined, function (d) {
            return "Synced " + d.synced + " clip" + (d.synced === 1 ? "" : "s") +
                (d.deleted > 0 ? ", removed " + d.deleted + " extra" : "") + ".";
        });
    }

    function opLoopify() {
        runOp("LE_loopify", undefined, function (d) {
            return "Loopify placed " + d.copies + " cop" + (d.copies === 1 ? "y" : "ies") + ".";
        });
    }

    function opUndo() {
        runOp("LE_undo", undefined, function (d) {
            if (!d.undone) return d.message || "Nothing to undo.";
            if (d.failures && d.failures.length > 0) {
                status("Undid '" + d.undone + "' with problems: " + d.failures.join(" | "), "err");
                return "";
            }
            return "Undid: " + d.undone + ".";
        });
    }

    // ------------------------------------------------------------------
    // Main view rendering
    // ------------------------------------------------------------------
    function renderMainButtons() {
        var row = document.getElementById("buttonRow");
        row.innerHTML = "";

        function addButton(id, label, cls, handler) {
            var b = document.createElement("button");
            b.id = id;
            b.textContent = label;
            if (cls) b.className = cls;
            b.addEventListener("click", handler);
            row.appendChild(b);
        }

        // One button per macro (RIZZ ships as the first).
        if (settings.buttons.rizz) {
            for (var m = 0; m < settings.macros.length; m++) {
                (function (macro) {
                    addButton("btn-macro-" + macro.id, "✨ " + macro.name, "macro", function () { opMacro(macro); });
                }(settings.macros[m]));
            }
        }
        if (settings.buttons.sync) addButton("btn-sync", "⚡ Sync", "", opSync);
        if (settings.buttons.blurify) addButton("btn-blurify", "💧 Blurify", "", opBlurify);
        if (settings.buttons.loopify) addButton("btn-loopify", "🔁 Loopify", "", opLoopify);
        // Custom one-click buttons (Lil Shake ships as the first one).
        // Colour-coded by kind: audio (teal), transition (amber), effect (rose).
        var customBtns = settings.customButtons || [];
        for (var cbi = 0; cbi < customBtns.length; cbi++) {
            (function (cb) {
                var cls = "cb-effect";
                if ((cb.target || "video") === "audio") {
                    cls = "cb-audio";
                } else {
                    var hasTransition = false;
                    var cItems = cb.items || [];
                    for (var ci = 0; ci < cItems.length; ci++) {
                        if (cItems[ci].kind === "transition") { hasTransition = true; break; }
                    }
                    if (hasTransition) cls = "cb-transition";
                }
                addButton("btn-custom-" + cb.id, (cb.emoji ? cb.emoji + " " : "") + cb.name, cls, function () { opCustomButton(cb); });
            }(customBtns[cbi]));
        }
        if (settings.buttons.zoomify) addButton("btn-zoomify", "🔍 Zoomify", "", opZoomify);
        if (settings.buttons.punchin) addButton("btn-punchin", "🎯 Punch-in", "", opPunchin);
        if (settings.buttons.shift) {
            addButton("btn-shift-l", "⇤", "", function () { opShift("nudgeLeft"); });
            addButton("btn-shift-c", "◎", "", function () { opShift("center"); });
            addButton("btn-shift-r", "⇥", "", function () { opShift("nudgeRight"); });
        }
        if (settings.buttons.qc) addButton("btn-qc", "🧪 QC", "", opQc);
        var asrDeps = LETier2.detect(settings.tier2);
        function disableButton(button, message) {
            if (!button) return;
            button.disabled = true;
            button.title = message;
        }
        function asrGate(id) {
            var b = document.getElementById(id);
            if (b && !asrDeps.whisper) {
                disableButton(b, "Speech-to-text is missing. Reinstall Lightning Edit or configure an ASR command in Settings > Tier 2.");
            }
        }
        function ffmpegGate(id) {
            if (!asrDeps.ffmpeg) {
                disableButton(document.getElementById(id), "ffmpeg is missing. Reinstall Lightning Edit or choose ffmpeg in Settings > Tier 2.");
            }
        }
        if (settings.buttons.fillers) { addButton("btn-fillers", "✂ Fillers", "", opFillers); asrGate("btn-fillers"); }
        if (settings.buttons.search) { addButton("btn-search", "🔎 Find", "", opSearch); asrGate("btn-search"); }
        if (settings.buttons.captions) { addButton("btn-captions", "💬 SRT", "", opCaptions); asrGate("btn-captions"); }
        if (settings.buttons.smartzoom) {
            // No gating: selection mode (zoom the selected clips) needs
            // neither ASR nor LLM; the transcript mode errors helpfully.
            addButton("btn-smartzoom", "🎯🔍 Smart Zoom", "", opSmartZoom);
            var szBtn = document.getElementById("btn-smartzoom");
            if (szBtn) szBtn.title = "Clips selected: zoom on exactly those. Nothing selected: LLM picks moments from the transcript.";
        }
        if (settings.buttons.repetition) { addButton("btn-repetition", "🔁✂ Retakes", "", opRepetition); asrGate("btn-repetition"); }
        if (settings.buttons.scatter) { addButton("btn-scatter", "🧩 Scatter", "", opScatter); ffmpegGate("btn-scatter"); }
        if (settings.buttons.split) { addButton("btn-split", "🔪 Splitter", "", opSplit); ffmpegGate("btn-split"); }
        if (settings.buttons.vocal) addButton("btn-vocal", "🎙 Enhance Vox", "", opVocal);
        if (settings.buttons.publish) {
            addButton("btn-publish", "📦 Publisher", "", opPublish);
            asrGate("btn-publish");
            var pubBtn = document.getElementById("btn-publish");
            if (pubBtn && !pubBtn.disabled && !LELlm.configured(settings.ai)) {
                disableButton(pubBtn, "Configure the LLM first: Settings > AI (base URL, API key, model).");
            }
        }
        if (settings.buttons.silence) {
            addButton("btn-silence", "🤫 Silencer", "", opSilence);
            // Grey out with a tooltip when ffmpeg is missing (graceful degradation).
            var silBtn = document.getElementById("btn-silence");
            ffmpegGate("btn-silence");
        }
        if (settings.buttons.undo) addButton("btn-undo", "↩ Undo", "undo", opUndo);
    }

    // ------------------------------------------------------------------
    // Settings view
    // ------------------------------------------------------------------
    function saveAndRerender() {
        LESettings.save(settings);
        renderMainButtons();
    }

    function makeCheckbox(labelText, checked, onChange) {
        var label = document.createElement("label");
        label.className = "setting-row";
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!checked;
        cb.addEventListener("change", function () { onChange(cb.checked); });
        label.appendChild(cb);
        label.appendChild(document.createTextNode(" " + labelText));
        return label;
    }

    function makeNumber(labelText, value, onChange, step) {
        var wrap = document.createElement("label");
        wrap.className = "setting-row";
        wrap.appendChild(document.createTextNode(labelText + " "));
        var input = document.createElement("input");
        input.type = "number";
        input.value = value;
        input.step = step || 1;
        input.addEventListener("change", function () {
            var v = parseFloat(input.value);
            if (!isNaN(v)) onChange(v);
        });
        wrap.appendChild(input);
        return wrap;
    }

    function makeSection(title, open) {
        var details = document.createElement("details");
        if (open) details.open = true;
        var summary = document.createElement("summary");
        summary.textContent = title;
        details.appendChild(summary);
        return details;
    }

    function makeSelect(labelText, options, value, onChange) {
        // options: [{value, label}]
        var wrap = document.createElement("label");
        wrap.className = "setting-row";
        wrap.appendChild(document.createTextNode(labelText + " "));
        var sel = document.createElement("select");
        sel.className = "le-select";
        for (var i = 0; i < options.length; i++) {
            var opt = document.createElement("option");
            opt.value = options[i].value;
            opt.textContent = options[i].label;
            if (options[i].value === value) opt.selected = true;
            sel.appendChild(opt);
        }
        sel.addEventListener("change", function () { onChange(sel.value); });
        wrap.appendChild(sel);
        return wrap;
    }

    // Draggable cubic-bezier editor. Endpoints are fixed at (0,0)/(1,1); the two
    // control points are draggable. Mutates `curve` in place and calls onChange
    // (debounced to mouseup for persistence). y allows overshoot (-0.35..1.35).
    function makeCurveEditor(curve, onChange) {
        var W = 190, H = 150, pad = 14;
        var innerW = W - 2 * pad, innerH = H - 2 * pad;
        var yLo = -0.35, yHi = 1.35, ySpan = yHi - yLo;
        var NS = "http://www.w3.org/2000/svg";

        function xToPx(x) { return pad + x * innerW; }
        function yToPx(y) { return pad + (yHi - y) / ySpan * innerH; }
        function pxToX(px) { return (px - pad) / innerW; }
        function pxToY(py) { return yHi - (py - pad) / innerH * ySpan; }
        function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

        var svg = document.createElementNS(NS, "svg");
        svg.setAttribute("viewBox", "0 0 " + W + " " + H);
        svg.setAttribute("width", W);
        svg.setAttribute("height", H);
        svg.setAttribute("class", "curve-editor");

        // Frame + the y=0 and y=1 guide lines.
        function line(x1, y1, x2, y2, cls) {
            var l = document.createElementNS(NS, "line");
            l.setAttribute("x1", x1); l.setAttribute("y1", y1);
            l.setAttribute("x2", x2); l.setAttribute("y2", y2);
            l.setAttribute("class", cls);
            svg.appendChild(l);
        }
        line(pad, yToPx(0), W - pad, yToPx(0), "curve-guide");
        line(pad, yToPx(1), W - pad, yToPx(1), "curve-guide");

        var handleLine1 = document.createElementNS(NS, "line"); handleLine1.setAttribute("class", "curve-handle-line"); svg.appendChild(handleLine1);
        var handleLine2 = document.createElementNS(NS, "line"); handleLine2.setAttribute("class", "curve-handle-line"); svg.appendChild(handleLine2);

        var path = document.createElementNS(NS, "path");
        path.setAttribute("class", "curve-path");
        svg.appendChild(path);

        function endpoint(x, y) {
            var c = document.createElementNS(NS, "circle");
            c.setAttribute("cx", xToPx(x)); c.setAttribute("cy", yToPx(y));
            c.setAttribute("r", 3); c.setAttribute("class", "curve-endpoint");
            svg.appendChild(c);
        }
        endpoint(0, 0); endpoint(1, 1);

        var h1 = document.createElementNS(NS, "circle"); h1.setAttribute("r", 6); h1.setAttribute("class", "curve-handle"); svg.appendChild(h1);
        var h2 = document.createElementNS(NS, "circle"); h2.setAttribute("r", 6); h2.setAttribute("class", "curve-handle"); svg.appendChild(h2);

        function redraw() {
            var p0x = xToPx(0), p0y = yToPx(0), p3x = xToPx(1), p3y = yToPx(1);
            var c1x = xToPx(curve.cp1.x), c1y = yToPx(curve.cp1.y);
            var c2x = xToPx(curve.cp2.x), c2y = yToPx(curve.cp2.y);
            path.setAttribute("d", "M " + p0x + " " + p0y + " C " + c1x + " " + c1y + " " + c2x + " " + c2y + " " + p3x + " " + p3y);
            handleLine1.setAttribute("x1", p0x); handleLine1.setAttribute("y1", p0y);
            handleLine1.setAttribute("x2", c1x); handleLine1.setAttribute("y2", c1y);
            handleLine2.setAttribute("x1", p3x); handleLine2.setAttribute("y1", p3y);
            handleLine2.setAttribute("x2", c2x); handleLine2.setAttribute("y2", c2y);
            h1.setAttribute("cx", c1x); h1.setAttribute("cy", c1y);
            h2.setAttribute("cx", c2x); h2.setAttribute("cy", c2y);
        }
        redraw();

        var dragging = null;
        function startDrag(which) {
            return function (ev) { ev.preventDefault(); dragging = which; };
        }
        h1.addEventListener("mousedown", startDrag("cp1"));
        h2.addEventListener("mousedown", startDrag("cp2"));

        function onMove(ev) {
            if (!dragging) return;
            var rect = svg.getBoundingClientRect();
            var px = (ev.clientX - rect.left) * (W / rect.width);
            var py = (ev.clientY - rect.top) * (H / rect.height);
            curve[dragging].x = clamp(pxToX(px), 0, 1);
            curve[dragging].y = clamp(pxToY(py), yLo, yHi);
            redraw();
        }
        function onUp() {
            if (dragging) { dragging = null; onChange(); }
        }
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);

        // expose so a preset switch can repaint the same SVG
        svg.leRedraw = redraw;
        return svg;
    }

    function pickFile(title, exts) {
        var result = window.cep.fs.showOpenDialogEx(false, false, title, null, exts);
        return (result && result.data && result.data[0]) ? result.data[0] : null;
    }

    // Transition slots (intro/outro): checkbox + editable transition name.
    function makeTransitionSlotRow(slot, onChanged) {
        var row = document.createElement("div");
        row.className = "slot-row";
        row.appendChild(makeCheckbox(slot.label, slot.enabled, function (v) {
            slot.enabled = v;
            onChanged();
        }));
        var input = document.createElement("input");
        input.type = "text";
        input.className = "transition-name";
        input.value = slot.transition || "";
        input.placeholder = "name, e.g. Fold";
        input.title = "Video transition NAME exactly as shown in the Effects panel (not a duration)";
        input.addEventListener("change", function () {
            slot.transition = input.value;
            onChanged();
        });
        row.appendChild(input);
        var dur = document.createElement("input");
        dur.type = "number";
        dur.className = "transition-duration";
        dur.step = 0.1;
        dur.min = 0.1;
        dur.value = slot.durationSec || 0.7;
        dur.title = "Transition duration in seconds";
        dur.addEventListener("change", function () {
            var v = parseFloat(dur.value);
            if (!isNaN(v) && v > 0) {
                slot.durationSec = v;
                onChanged();
            }
        });
        row.appendChild(dur);
        row.appendChild(document.createTextNode("s"));
        return row;
    }

    function stemName(p) {
        var b = baseName(p);
        var dot = b.lastIndexOf(".");
        return dot > 0 ? b.slice(0, dot) : b;
    }

    // onRemove (optional): render a ✕ that removes this slot from its macro.
    function makePresetSlotRow(slot, onChanged, onRemove) {
        var row = document.createElement("div");
        row.className = "slot-row";
        row.appendChild(makeCheckbox(slot.label, slot.enabled, function (v) {
            slot.enabled = v;
            onChanged();
        }));
        var file = document.createElement("span");
        file.className = "slot-file";
        file.textContent = baseName(slot.preset || slot.file || "") || "no file — click …";
        row.appendChild(file);
        var pick = document.createElement("button");
        pick.className = "mini";
        pick.textContent = "…";
        pick.title = "Choose a ." + (slot.preset !== undefined ? "prfpset" : "wav") + " file (the slot renames itself to the file)";
        pick.addEventListener("click", function () {
            var isPreset = slot.preset !== undefined;
            var chosen = pickFile(isPreset ? "Choose a Premiere effect preset" : "Choose an audio file",
                isPreset ? ["prfpset"] : ["wav", "mp3", "aif", "aiff"]);
            if (!chosen) return;
            try {
                if (isPreset) LEPresets.parseFile(chosen); // validate before accepting
                var copied = LESettings.copyToUserAssets(chosen);
                if (isPreset) slot.preset = copied; else slot.file = copied;
                // The label follows the attached file, so a slot can never
                // claim to be "3G Wonder Glow" while pointing at another preset.
                slot.label = stemName(copied) + (isPreset ? "" : (slot.align === "end" ? " (at end)" : " (at start)"));
                onChanged();
                renderSettings();
                status("Loaded " + baseName(copied) + ".", "ok");
            } catch (e) {
                status("Could not use that file: " + e.message, "err");
            }
        });
        row.appendChild(pick);
        if (onRemove) {
            var rm = document.createElement("button");
            rm.className = "mini";
            rm.textContent = "✕";
            rm.title = "Remove this slot from the macro";
            rm.addEventListener("click", onRemove);
            row.appendChild(rm);
        }
        return row;
    }

    function renderSettings() {
        var root = document.getElementById("settingsBody");
        root.innerHTML = "";

        // ---- Buttons visibility ----
        var secButtons = makeSection("Buttons", true);
        var buttonDefs = [
            { key: "rizz", label: "✨ Macros (RIZZ)" },
            { key: "sync", label: "⚡ Sync" },
            { key: "blurify", label: "💧 Blurify" },
            { key: "loopify", label: "🔁 Loopify" },
            { key: "zoomify", label: "🔍 Zoomify" },
            { key: "punchin", label: "🎯 Punch-in" },
            { key: "shift", label: "⇤◎⇥ Shift" },
            { key: "qc", label: "🧪 QC pass" },
            { key: "silence", label: "🤫 Silencer" },
            { key: "fillers", label: "✂ Filler words" },
            { key: "search", label: "🔎 Transcript find" },
            { key: "captions", label: "💬 SRT captions" },
            { key: "publish", label: "📦 Publisher" },
            { key: "smartzoom", label: "🎯🔍 Smart Zoom" },
            { key: "repetition", label: "🔁✂ Retake removal" },
            { key: "scatter", label: "🧩 Scene Scatter" },
            { key: "split", label: "🔪 Splitter" },
            { key: "vocal", label: "🎙 Enhance Vox" },
            { key: "undo", label: "↩ Undo" }
        ];
        for (var b = 0; b < buttonDefs.length; b++) {
            (function (def) {
                secButtons.appendChild(makeCheckbox(def.label, settings.buttons[def.key], function (v) {
                    settings.buttons[def.key] = v;
                    saveAndRerender();
                }));
            }(buttonDefs[b]));
        }
        root.appendChild(secButtons);

        // ---- Custom Buttons ----
        var secCustom = makeSection("Custom Buttons");
        var custNote = document.createElement("div");
        custNote.className = "hint";
        custNote.textContent = "One-click buttons that apply presets / named effects / transitions to your SELECTED clips. Lil Shake is the first one — change its preset or build your own stacks.";
        secCustom.appendChild(custNote);
        var cbList = settings.customButtons || (settings.customButtons = []);
        for (var cbI = 0; cbI < cbList.length; cbI++) {
            (function (cb, cbIdx) {
                var wrap = document.createElement("div");
                wrap.className = "macro-block";
                // Header: emoji, name, target, delete.
                var hdr = document.createElement("div");
                hdr.className = "slot-row";
                var emoji = document.createElement("input");
                emoji.type = "text"; emoji.className = "transition-name";
                emoji.style.maxWidth = "3.2em"; emoji.value = cb.emoji || ""; emoji.placeholder = "🎬";
                emoji.title = "Emoji shown on the button";
                emoji.addEventListener("change", function () { cb.emoji = emoji.value; saveAndRerender(); });
                hdr.appendChild(emoji);
                var nameI = document.createElement("input");
                nameI.type = "text"; nameI.className = "transition-name";
                nameI.value = cb.name || ""; nameI.placeholder = "Button name";
                nameI.addEventListener("change", function () { cb.name = nameI.value || "Button"; saveAndRerender(); });
                hdr.appendChild(nameI);
                var tgt = document.createElement("select");
                var ov = document.createElement("option"); ov.value = "video"; ov.textContent = "video";
                var oa = document.createElement("option"); oa.value = "audio"; oa.textContent = "audio";
                tgt.appendChild(ov); tgt.appendChild(oa);
                tgt.value = cb.target || "video";
                tgt.title = "Apply to selected VIDEO clips (effects + transitions) or AUDIO clips (effects)";
                tgt.addEventListener("change", function () { cb.target = tgt.value; saveAndRerender(); });
                hdr.appendChild(tgt);
                var rmB = document.createElement("button");
                rmB.className = "mini"; rmB.textContent = "✕ button";
                rmB.title = "Delete this button";
                rmB.addEventListener("click", function () { cbList.splice(cbIdx, 1); saveAndRerender(); });
                hdr.appendChild(rmB);
                wrap.appendChild(hdr);
                // Items.
                var items = cb.items || (cb.items = []);
                for (var ii = 0; ii < items.length; ii++) {
                    (function (item, itemIdx) {
                        var irow = document.createElement("div");
                        irow.className = "slot-row";
                        if (item.kind === "preset") {
                            var lbl = document.createElement("span"); lbl.className = "slot-file";
                            lbl.textContent = "Preset: " + (baseName(item.preset) || "none");
                            irow.appendChild(lbl);
                            var pk = document.createElement("button"); pk.className = "mini"; pk.textContent = "…";
                            pk.title = "Choose a .prfpset preset";
                            pk.addEventListener("click", function () {
                                var f = pickFile("Choose a .prfpset preset", ["prfpset"]);
                                if (!f) return;
                                try { LEPresets.parseFile(f); item.preset = LESettings.copyToUserAssets(f); saveAndRerender(); }
                                catch (e) { status("Bad preset: " + e.message, "err"); }
                            });
                            irow.appendChild(pk);
                        } else if (item.kind === "effect") {
                            irow.appendChild(document.createTextNode("Effect: "));
                            var ei = document.createElement("input"); ei.type = "text"; ei.className = "transition-name";
                            ei.value = item.name || ""; ei.placeholder = "effect name (exact)";
                            ei.title = "Exact effect name. Video: as in the Effects panel. Audio: see Debug > List audio FX.";
                            ei.addEventListener("change", function () { item.name = ei.value; saveAndRerender(); });
                            irow.appendChild(ei);
                        } else if (item.kind === "transition") {
                            irow.appendChild(document.createTextNode("Transition: "));
                            var ti = document.createElement("input"); ti.type = "text"; ti.className = "transition-name";
                            ti.value = item.name || ""; ti.placeholder = "name, e.g. Fold";
                            ti.addEventListener("change", function () { item.name = ti.value; saveAndRerender(); });
                            irow.appendChild(ti);
                            var td = document.createElement("input"); td.type = "number"; td.className = "transition-duration";
                            td.step = 0.1; td.min = 0.1; td.value = item.durationSec || 0.7;
                            td.addEventListener("change", function () { var v = parseFloat(td.value); if (!isNaN(v) && v > 0) { item.durationSec = v; saveAndRerender(); } });
                            irow.appendChild(td); irow.appendChild(document.createTextNode("s "));
                            irow.appendChild(makeCheckbox("start", item.atStart !== false, function (v) { item.atStart = v; saveAndRerender(); }));
                            irow.appendChild(makeCheckbox("end", !!item.atEnd, function (v) { item.atEnd = v; saveAndRerender(); }));
                        }
                        var rmi = document.createElement("button"); rmi.className = "mini"; rmi.textContent = "✕";
                        rmi.title = "Remove this item";
                        rmi.addEventListener("click", function () { items.splice(itemIdx, 1); saveAndRerender(); });
                        irow.appendChild(rmi);
                        wrap.appendChild(irow);
                    }(items[ii], ii));
                }
                // Add-item buttons.
                var addRow = document.createElement("div");
                addRow.className = "slot-row";
                var addP = document.createElement("button"); addP.className = "mini"; addP.textContent = "+ Preset";
                addP.addEventListener("click", function () {
                    var f = pickFile("Choose a .prfpset preset", ["prfpset"]);
                    if (!f) return;
                    try { LEPresets.parseFile(f); items.push({ kind: "preset", preset: LESettings.copyToUserAssets(f) }); saveAndRerender(); }
                    catch (e) { status("Bad preset: " + e.message, "err"); }
                });
                addRow.appendChild(addP);
                var addE = document.createElement("button"); addE.className = "mini"; addE.textContent = "+ Effect";
                addE.addEventListener("click", function () { items.push({ kind: "effect", name: "" }); saveAndRerender(); });
                addRow.appendChild(addE);
                if ((cb.target || "video") === "video") {
                    var addT = document.createElement("button"); addT.className = "mini"; addT.textContent = "+ Transition";
                    addT.addEventListener("click", function () { items.push({ kind: "transition", name: "", durationSec: 0.7, atStart: true, atEnd: false }); saveAndRerender(); });
                    addRow.appendChild(addT);
                }
                wrap.appendChild(addRow);
                secCustom.appendChild(wrap);
            }(cbList[cbI], cbI));
        }
        var newBtnRow = document.createElement("div");
        newBtnRow.className = "slot-row";
        var newBtn = document.createElement("button");
        newBtn.className = "mini"; newBtn.textContent = "+ New custom button";
        newBtn.addEventListener("click", function () {
            cbList.push({ id: "cb_" + Date.now(), emoji: "🎬", name: "New Button", target: "video", items: [] });
            saveAndRerender();
        });
        newBtnRow.appendChild(newBtn);
        secCustom.appendChild(newBtnRow);
        root.appendChild(secCustom);

        // ---- Blurify ----
        var secBlur = makeSection("Blurify");
        secBlur.appendChild(makeNumber("Extra fill % (overshoot)", settings.blurify.overshootPct, function (v) {
            settings.blurify.overshootPct = v;
            saveAndRerender();
        }, 1));
        secBlur.appendChild(makeNumber("Blurriness", settings.blurify.blurriness, function (v) {
            settings.blurify.blurriness = v;
            saveAndRerender();
        }, 1));
        root.appendChild(secBlur);

        // ---- Curve preset options (shared by Zoomify + Punch-in) ----
        function curveOptions() {
            var opts = [];
            for (var i = 0; i < settings.curves.length; i++) {
                opts.push({ value: settings.curves[i].id, label: settings.curves[i].name });
            }
            return opts;
        }
        function findCurve(id) {
            for (var i = 0; i < settings.curves.length; i++) if (settings.curves[i].id === id) return settings.curves[i];
            return settings.curves[0];
        }

        // ---- Zoomify ----
        var secZoom = makeSection("Zoomify");
        secZoom.appendChild(makeSelect("Direction", [
            { value: "in", label: "Zoom in (grow)" },
            { value: "out", label: "Zoom out (shrink)" }
        ], settings.zoomify.direction, function (v) { settings.zoomify.direction = v; saveAndRerender(); }));
        secZoom.appendChild(makeNumber("Zoom amount %", settings.zoomify.zoomAmount, function (v) {
            settings.zoomify.zoomAmount = v; saveAndRerender();
        }, 1));
        secZoom.appendChild(makeSelect("Span", [
            { value: "clip", label: "Whole clip" },
            { value: "duration", label: "Duration below" }
        ], settings.zoomify.spanMode, function (v) { settings.zoomify.spanMode = v; saveAndRerender(); }));
        secZoom.appendChild(makeNumber("Duration (s)", settings.zoomify.durationSec, function (v) {
            settings.zoomify.durationSec = v; saveAndRerender();
        }, 0.1));
        secZoom.appendChild(makeNumber("Sample density", settings.zoomify.samples, function (v) {
            settings.zoomify.samples = Math.max(2, Math.round(v)); saveAndRerender();
        }, 1));

        // Curve chooser + live editor. The editor edits the SELECTED preset's
        // control points in place; drag-release saves.
        var zoomCurveWrap = document.createElement("div");
        var zoomEditorHolder = document.createElement("div");
        function mountZoomEditor() {
            zoomEditorHolder.innerHTML = "";
            var curve = findCurve(settings.zoomify.curveId);
            zoomEditorHolder.appendChild(makeCurveEditor(curve, function () { LESettings.save(settings); }));
        }
        zoomCurveWrap.appendChild(makeSelect("Curve", curveOptions(), settings.zoomify.curveId, function (v) {
            settings.zoomify.curveId = v; LESettings.save(settings); mountZoomEditor();
        }));
        zoomCurveWrap.appendChild(zoomEditorHolder);
        secZoom.appendChild(zoomCurveWrap);
        mountZoomEditor();

        // Curve preset manager: new / duplicate / rename / delete. The seed
        // presets are editable too — "Reset to defaults" brings them back.
        var curveRow = document.createElement("div");
        curveRow.className = "slot-row";
        function addCurvePreset(src) {
            var preset = {
                id: "curve-" + Date.now(),
                name: src ? src.name + " copy" : "My curve " + (settings.curves.length + 1),
                cp1: src ? { x: src.cp1.x, y: src.cp1.y } : { x: 0.42, y: 0 },
                cp2: src ? { x: src.cp2.x, y: src.cp2.y } : { x: 0.58, y: 1 }
            };
            settings.curves.push(preset);
            settings.zoomify.curveId = preset.id;
            LESettings.save(settings);
            renderSettings();
        }
        var newBtn = document.createElement("button");
        newBtn.className = "mini";
        newBtn.textContent = "New";
        newBtn.title = "Create a fresh curve preset";
        newBtn.addEventListener("click", function () { addCurvePreset(null); });
        curveRow.appendChild(newBtn);
        var dupBtn = document.createElement("button");
        dupBtn.className = "mini";
        dupBtn.textContent = "Duplicate";
        dupBtn.title = "Copy the selected curve as a new preset";
        dupBtn.addEventListener("click", function () { addCurvePreset(findCurve(settings.zoomify.curveId)); });
        curveRow.appendChild(dupBtn);
        var renBtn = document.createElement("button");
        renBtn.className = "mini";
        renBtn.textContent = "Rename";
        renBtn.addEventListener("click", function () {
            var cur = findCurve(settings.zoomify.curveId);
            var name = window.prompt("New name for this curve preset:", cur.name);
            if (name && name.replace(/\s/g, "").length > 0) {
                cur.name = name;
                LESettings.save(settings);
                renderSettings();
            }
        });
        curveRow.appendChild(renBtn);
        var delBtn = document.createElement("button");
        delBtn.className = "mini";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", function () {
            if (settings.curves.length <= 1) {
                status("Can't delete the last curve preset.", "err");
                return;
            }
            var cur = findCurve(settings.zoomify.curveId);
            for (var i = settings.curves.length - 1; i >= 0; i--) {
                if (settings.curves[i].id === cur.id) settings.curves.splice(i, 1);
            }
            settings.zoomify.curveId = settings.curves[0].id;
            if (settings.punchin.curveId === cur.id) settings.punchin.curveId = settings.curves[0].id;
            LESettings.save(settings);
            renderSettings();
        });
        curveRow.appendChild(delBtn);
        secZoom.appendChild(curveRow);
        root.appendChild(secZoom);

        // ---- Punch-in ----
        var secPunch = makeSection("Punch-in");
        secPunch.appendChild(makeNumber("Scale %", settings.punchin.scalePercent, function (v) {
            settings.punchin.scalePercent = v; saveAndRerender();
        }, 1));
        secPunch.appendChild(makeCheckbox("Animate with a curve", settings.punchin.useCurve, function (v) {
            settings.punchin.useCurve = v; saveAndRerender();
        }));
        secPunch.appendChild(makeSelect("Curve", curveOptions(), settings.punchin.curveId, function (v) {
            settings.punchin.curveId = v; saveAndRerender();
        }));
        secPunch.appendChild(makeNumber("Anim duration (s)", settings.punchin.durationSec, function (v) {
            settings.punchin.durationSec = v; saveAndRerender();
        }, 0.05));
        secPunch.appendChild(makeNumber("Sample density", settings.punchin.samples, function (v) {
            settings.punchin.samples = Math.max(2, Math.round(v)); saveAndRerender();
        }, 1));
        root.appendChild(secPunch);

        // ---- Shift ----
        var secShift = makeSection("Shift / anchor");
        secShift.appendChild(makeNumber("Nudge distance (px)", settings.shift.nudgePx, function (v) {
            settings.shift.nudgePx = v; saveAndRerender();
        }, 1));
        secShift.appendChild(makeNumber("Edge margin %", settings.shift.marginPct, function (v) {
            settings.shift.marginPct = v; saveAndRerender();
        }, 0.5));
        secShift.appendChild(makeNumber("X-offset compensation (px)", settings.shift.xOffsetComp, function (v) {
            settings.shift.xOffsetComp = v; saveAndRerender();
        }, 1));
        var shiftLR = document.createElement("div");
        shiftLR.className = "slot-row";
        var leftBtn = document.createElement("button");
        leftBtn.className = "mini"; leftBtn.textContent = "Snap left";
        leftBtn.addEventListener("click", function () { opShift("left"); });
        var rightBtn = document.createElement("button");
        rightBtn.className = "mini"; rightBtn.textContent = "Snap right";
        rightBtn.addEventListener("click", function () { opShift("right"); });
        shiftLR.appendChild(leftBtn);
        shiftLR.appendChild(rightBtn);
        secShift.appendChild(shiftLR);
        root.appendChild(secShift);

        // ---- QC pass ----
        var secQc = makeSection("QC pass");
        secQc.appendChild(makeCheckbox("Add sequence markers at problems", settings.qc.addMarkers, function (v) {
            settings.qc.addMarkers = v; saveAndRerender();
        }));
        secQc.appendChild(makeNumber("Sliver threshold (frames)", settings.qc.minFragmentFrames, function (v) {
            settings.qc.minFragmentFrames = Math.max(1, Math.round(v)); saveAndRerender();
        }, 1));
        secQc.appendChild(makeNumber("Ignore gaps under (frames)", settings.qc.minGapFrames, function (v) {
            settings.qc.minGapFrames = Math.max(0, Math.round(v)); saveAndRerender();
        }, 1));
        root.appendChild(secQc);

        // ---- Scene Scatter ----
        var secScat = makeSection("Scene Scatter");
        secScat.appendChild(makeNumber("Scene threshold (0-1)", settings.scatter.threshold, function (v) {
            settings.scatter.threshold = Math.max(0.05, Math.min(0.95, v)); saveAndRerender();
        }, 0.05));
        secScat.appendChild(makeNumber("Min shot (frames)", settings.scatter.minShotFrames, function (v) {
            settings.scatter.minShotFrames = Math.max(1, Math.round(v)); saveAndRerender();
        }, 1));
        secScat.appendChild(makeNumber("Scale variance min %", settings.scatter.scaleMin, function (v) {
            settings.scatter.scaleMin = v; saveAndRerender();
        }, 0.5));
        secScat.appendChild(makeNumber("Scale variance max %", settings.scatter.scaleMax, function (v) {
            settings.scatter.scaleMax = v; saveAndRerender();
        }, 0.5));
        secScat.appendChild(makeCheckbox("Shuffle shot order", settings.scatter.shuffle, function (v) {
            settings.scatter.shuffle = v; saveAndRerender();
        }));
        secScat.appendChild(makeCheckbox("Allow horizontal flips", settings.scatter.flipEnabled, function (v) {
            settings.scatter.flipEnabled = v; saveAndRerender();
        }));
        secScat.appendChild(makeNumber("Flip chance %", settings.scatter.flipChancePct, function (v) {
            settings.scatter.flipChancePct = Math.max(0, Math.min(100, Math.round(v))); saveAndRerender();
        }, 5));
        root.appendChild(secScat);

        // ---- Scene Split ----
        var secSplit = makeSection("Scene Split");
        secSplit.appendChild(makeNumber("Scene threshold (0-1)", settings.split.threshold, function (v) {
            settings.split.threshold = Math.max(0.05, Math.min(0.95, v)); saveAndRerender();
        }, 0.05));
        secSplit.appendChild(makeNumber("Min shot (frames)", settings.split.minShotFrames, function (v) {
            settings.split.minShotFrames = Math.max(1, Math.round(v)); saveAndRerender();
        }, 1));
        root.appendChild(secSplit);

        // ---- Vocal cleanup ----
        var secVocal = makeSection("Vocal cleanup");
        var vocalNote = document.createElement("div");
        vocalNote.className = "hint";
        vocalNote.textContent = "Stacks these onto the SELECTED audio clips, top-to-bottom (top = first in the chain). Use ▲▼ to reorder. Attach a saved .prfpset preset to bake in specific settings (e.g. Vocal Enhancer Low Tone).";
        secVocal.appendChild(vocalNote);
        var vfx = (settings.vocal && settings.vocal.effects) || [];
        for (var vi = 0; vi < vfx.length; vi++) {
            (function (fx, idx) {
                var row = document.createElement("div");
                row.className = "slot-row";
                var cb = makeCheckbox((fx.label || fx.name) + (fx.preset ? " ✓preset" : ""), fx.enabled, function (val) {
                    settings.vocal.effects[idx].enabled = val; saveAndRerender();
                });
                cb.title = "Premiere effect: " + fx.name + (fx.preset ? "\nPreset: " + fx.preset : "");
                row.appendChild(cb);
                var up = document.createElement("button");
                up.className = "mini";
                up.textContent = "▲";
                up.title = "Move earlier in the chain";
                up.disabled = (idx === 0);
                up.addEventListener("click", function () {
                    var a = settings.vocal.effects;
                    var t = a[idx]; a[idx] = a[idx - 1]; a[idx - 1] = t; saveAndRerender();
                });
                row.appendChild(up);
                var down = document.createElement("button");
                down.className = "mini";
                down.textContent = "▼";
                down.title = "Move later in the chain";
                down.disabled = (idx === vfx.length - 1);
                down.addEventListener("click", function () {
                    var a = settings.vocal.effects;
                    var t = a[idx]; a[idx] = a[idx + 1]; a[idx + 1] = t; saveAndRerender();
                });
                row.appendChild(down);
                var pick = document.createElement("button");
                pick.className = "mini";
                pick.textContent = fx.preset ? "Preset…" : "+ Preset";
                pick.title = "Attach a saved .prfpset preset so this effect applies your exact settings";
                pick.addEventListener("click", function () {
                    var chosen = pickFile("Pick a saved audio effect preset", ["prfpset"]);
                    if (chosen) {
                        try {
                            settings.vocal.effects[idx].preset = LESettings.copyToUserAssets(chosen);
                            saveAndRerender();
                        } catch (e) { status("Could not load preset: " + e.message, "err"); }
                    }
                });
                row.appendChild(pick);
                if (fx.preset) {
                    var clr = document.createElement("button");
                    clr.className = "mini";
                    clr.textContent = "⌫";
                    clr.title = "Detach preset (use the effect's default settings)";
                    clr.addEventListener("click", function () {
                        delete settings.vocal.effects[idx].preset; saveAndRerender();
                    });
                    row.appendChild(clr);
                }
                var rm = document.createElement("button");
                rm.className = "mini";
                rm.textContent = "✕";
                rm.title = "Remove this effect from the list";
                rm.addEventListener("click", function () {
                    settings.vocal.effects.splice(idx, 1); saveAndRerender();
                });
                row.appendChild(rm);
                secVocal.appendChild(row);
            }(vfx[vi], vi));
        }
        var addFxRow = document.createElement("div");
        addFxRow.className = "slot-row";
        var addFx = document.createElement("button");
        addFx.className = "mini";
        addFx.textContent = "+ Add effect by name";
        addFx.addEventListener("click", function () {
            var name = window.prompt("Exact Premiere audio-effect name (see Debug > List audio FX):", "");
            if (name && name.replace(/^\s+|\s+$/g, "")) {
                if (!settings.vocal.effects) settings.vocal.effects = [];
                settings.vocal.effects.push({ name: name.replace(/^\s+|\s+$/g, ""), enabled: true });
                saveAndRerender();
            }
        });
        addFxRow.appendChild(addFx);
        secVocal.appendChild(addFxRow);
        root.appendChild(secVocal);

        // ---- Tier 2 (audio pipeline) ----
        function makeText(labelText, value, placeholder, onChange) {
            var wrap = document.createElement("label");
            wrap.className = "setting-row";
            wrap.appendChild(document.createTextNode(labelText + " "));
            var input = document.createElement("input");
            input.type = "text";
            input.className = "transition-name";
            input.style.flex = "1";
            input.style.width = "auto";
            input.value = value || "";
            input.placeholder = placeholder || "";
            input.addEventListener("change", function () { onChange(input.value); });
            wrap.appendChild(input);
            return wrap;
        }

        var secT2 = makeSection("Tier 2 — audio pipeline");
        var deps2 = LETier2.detect(settings.tier2);
        var depLine = document.createElement("div");
        depLine.className = "slot-file";
        depLine.style.maxWidth = "none";
        depLine.textContent = "ffmpeg: " + (deps2.ffmpeg ? "✔ " + baseName(deps2.ffmpeg.cmd) : "✕ not found") +
            "  •  speech-to-text: " + (deps2.whisper ? "✔ " + deps2.whisper.engine : "✕ not found");
        secT2.appendChild(depLine);
        secT2.appendChild(makeText("ffmpeg path", settings.tier2.ffmpegPath, "empty = bundled/PATH", function (v) {
            settings.tier2.ffmpegPath = v; LETier2.resetDetect(); saveAndRerender();
        }));
        secT2.appendChild(makeSelect("Speech-to-text engine", [
            { value: "auto", label: "Auto (best available)" },
            { value: "parakeet", label: "Parakeet 0.6B" },
            { value: "whispercpp", label: "Whisper.cpp (bundled on Mac)" }
        ], settings.tier2.asrEngine, function (v) {
            settings.tier2.asrEngine = v; LETier2.resetDetect(); saveAndRerender();
        }));
        secT2.appendChild(makeText("ASR command override", settings.tier2.whisperCmd, "advanced — usually empty", function (v) {
            settings.tier2.whisperCmd = v; LETier2.resetDetect(); saveAndRerender();
        }));
        var eprRow = document.createElement("div");
        eprRow.className = "slot-row";
        var eprLabel = document.createElement("span");
        eprLabel.textContent = "WAV preset override (.epr, optional)";
        var eprFile = document.createElement("span");
        eprFile.className = "slot-file";
        eprFile.textContent = settings.tier2.audioPresetPath ? baseName(settings.tier2.audioPresetPath) : "not set";
        var eprPick = document.createElement("button");
        eprPick.className = "mini";
        eprPick.textContent = "…";
        eprPick.title = "Save one once from File > Export > Media (Format: Waveform Audio, click Save Preset)";
        eprPick.addEventListener("click", function () {
            var chosen = pickFile("Choose the WAV .epr export preset", ["epr"]);
            if (!chosen) return;
            settings.tier2.audioPresetPath = chosen;
            eprFile.textContent = baseName(chosen);
            saveAndRerender();
        });
        eprRow.appendChild(eprLabel);
        eprRow.appendChild(eprFile);
        eprRow.appendChild(eprPick);
        secT2.appendChild(eprRow);
        secT2.appendChild(makeText("Filler words", settings.tier2.fillers.words, "comma-separated", function (v) {
            settings.tier2.fillers.words = v; saveAndRerender();
        }));
        secT2.appendChild(makeNumber("Filler trim pad (s)", settings.tier2.fillers.padSec, function (v) {
            settings.tier2.fillers.padSec = v; saveAndRerender();
        }, 0.01));
        secT2.appendChild(makeNumber("Prolonged filler max extend (s)", settings.tier2.fillers.maxExtendSec, function (v) {
            settings.tier2.fillers.maxExtendSec = Math.max(0, v); saveAndRerender();
        }, 0.1));
        secT2.appendChild(makeCheckbox("Judge \"like\"-type fillers with the LLM (uses tokens)", settings.tier2.fillers.useLlmContext, function (v) {
            settings.tier2.fillers.useLlmContext = v; saveAndRerender();
        }));
        secT2.appendChild(makeText("Context filler words", settings.tier2.fillers.contextWords, "like, you know", function (v) {
            settings.tier2.fillers.contextWords = v; saveAndRerender();
        }));
        root.appendChild(secT2);

        // ---- Silence cut (its own section — sensitivity lives HERE) ----
        var secSil = makeSection("🤫 Silence cut");
        secSil.appendChild(makeNumber("Threshold (dB, higher = more sensitive)", settings.tier2.silence.thresholdDb, function (v) {
            settings.tier2.silence.thresholdDb = v; saveAndRerender();
        }, 1));
        secSil.appendChild(makeNumber("Min silence length (s)", settings.tier2.silence.minSilenceSec, function (v) {
            settings.tier2.silence.minSilenceSec = v; saveAndRerender();
        }, 0.1));
        secSil.appendChild(makeNumber("Padding (s)", settings.tier2.silence.padSec, function (v) {
            settings.tier2.silence.padSec = v; saveAndRerender();
        }, 0.05));
        secSil.appendChild(makeSelect("Apply mode", [
            { value: "markers", label: "Markers only (review first)" },
            { value: "cut", label: "Cut, keep gaps" },
            { value: "cutRipple", label: "Cut + close gaps" },
            { value: "mute", label: "Mute (disable audio, keep everything)" }
        ], settings.tier2.silence.applyMode, function (v) {
            settings.tier2.silence.applyMode = v; saveAndRerender();
        }));
        root.appendChild(secSil);

        // ---- Smart zooms ----
        var secSz = makeSection("Smart zooms");
        secSz.appendChild(makeNumber("Max zooms per minute (hard cap)", settings.smartzoom.maxPerMinute, function (v) {
            settings.smartzoom.maxPerMinute = Math.max(0.5, v); saveAndRerender();
        }, 0.5));
        secSz.appendChild(makeNumber("Min score 1-10 (sensitivity)", settings.smartzoom.minScore, function (v) {
            settings.smartzoom.minScore = Math.max(1, Math.min(10, Math.round(v))); saveAndRerender();
        }, 1));
        secSz.appendChild(makeNumber("Min gap between zooms (s)", settings.smartzoom.minGapSec, function (v) {
            settings.smartzoom.minGapSec = Math.max(0, v); saveAndRerender();
        }, 1));
        secSz.appendChild(makeNumber("No zooms in first (s)", settings.smartzoom.skipIntroSec, function (v) {
            settings.smartzoom.skipIntroSec = Math.max(0, v); saveAndRerender();
        }, 1));
        secSz.appendChild(makeNumber("Zoom amount %", settings.smartzoom.zoomAmount, function (v) {
            settings.smartzoom.zoomAmount = v; saveAndRerender();
        }, 1));
        secSz.appendChild(makeNumber("Zoom duration (s)", settings.smartzoom.durationSec, function (v) {
            settings.smartzoom.durationSec = v; saveAndRerender();
        }, 0.05));
        secSz.appendChild(makeNumber("Fallback hold (s)", settings.smartzoom.holdSec, function (v) {
            settings.smartzoom.holdSec = Math.max(0, v); saveAndRerender();
        }, 0.5));
        secSz.appendChild(makeNumber("Max hold (s)", settings.smartzoom.maxHoldSec, function (v) {
            settings.smartzoom.maxHoldSec = Math.max(1, v); saveAndRerender();
        }, 0.5));
        secSz.appendChild(makeNumber("Max total zooms (0 = no limit)", settings.smartzoom.maxTotal, function (v) {
            settings.smartzoom.maxTotal = Math.max(0, Math.round(v)); saveAndRerender();
        }, 1));
        secSz.appendChild(makeNumber("Selection-mode edge offset (s)", settings.smartzoom.selOffsetSec, function (v) {
            settings.smartzoom.selOffsetSec = Math.max(0, v); saveAndRerender();
        }, 0.1));
        secSz.appendChild(makeSelect("Curve", curveOptions(), settings.smartzoom.curveId, function (v) {
            settings.smartzoom.curveId = v; saveAndRerender();
        }));
        var szPromptWrap = document.createElement("div");
        szPromptWrap.appendChild(document.createTextNode("Zoom philosophy prompt:"));
        var szTa = document.createElement("textarea");
        szTa.className = "kit-text";
        szTa.style.height = "50px";
        szTa.value = settings.smartzoom.prompt;
        szTa.addEventListener("change", function () {
            settings.smartzoom.prompt = szTa.value; saveAndRerender();
        });
        szPromptWrap.appendChild(szTa);
        secSz.appendChild(szPromptWrap);
        root.appendChild(secSz);

        // ---- AI (Tier 3, BYO key) ----
        var secAi = makeSection("AI (bring your own key)");
        secAi.appendChild(makeText("Base URL", settings.ai.baseUrl, "https://api.deepseek.com", function (v) {
            settings.ai.baseUrl = v; saveAndRerender();
        }));
        var keyRow = document.createElement("label");
        keyRow.className = "setting-row";
        keyRow.appendChild(document.createTextNode("API key "));
        var keyInput = document.createElement("input");
        keyInput.type = "password";
        keyInput.className = "transition-name";
        keyInput.style.flex = "1";
        keyInput.style.width = "auto";
        keyInput.value = settings.ai.apiKey || "";
        keyInput.placeholder = "sk-…";
        keyInput.addEventListener("change", function () {
            settings.ai.apiKey = keyInput.value; saveAndRerender();
        });
        keyRow.appendChild(keyInput);
        secAi.appendChild(keyRow);
        secAi.appendChild(makeText("Model", settings.ai.model, "deepseek-v4-flash", function (v) {
            settings.ai.model = v; saveAndRerender();
        }));
        var testAi = document.createElement("button");
        testAi.className = "mini";
        testAi.textContent = "Test AI connection";
        testAi.addEventListener("click", function () {
            if (busy) return;
            if (!LELlm.configured(settings.ai)) {
                status("Configure the AI base URL, API key, and model first.", "err");
                return;
            }
            busy = true;
            status("Testing AI connection…", "info");
            LELlm.chat(settings.ai, [{ role: "user", content: "Reply with exactly OK." }], { temperature: 0 })
                .then(function () { busy = false; status("AI connection works.", "ok"); })
                .catch(function (e) { busy = false; status("AI connection failed: " + e.message, "err"); });
        });
        secAi.appendChild(testAi);
        secAi.appendChild(makeCheckbox("Polish captions with the LLM (uses tokens)", settings.ai.captionPolish, function (v) {
            settings.ai.captionPolish = v; saveAndRerender();
        }));
        secAi.appendChild(makeText("Caption translations", settings.ai.captionLanguages, "e.g. spanish, hindi — empty = off", function (v) {
            settings.ai.captionLanguages = v; saveAndRerender();
        }));
        var promptWrap = document.createElement("div");
        promptWrap.appendChild(document.createTextNode("Publish Kit style prompt:"));
        var promptTa = document.createElement("textarea");
        promptTa.className = "kit-text";
        promptTa.style.height = "60px";
        promptTa.value = settings.ai.publishPrompt;
        promptTa.addEventListener("change", function () {
            settings.ai.publishPrompt = promptTa.value; saveAndRerender();
        });
        promptWrap.appendChild(promptTa);
        secAi.appendChild(promptWrap);
        root.appendChild(secAi);

        // ---- Macros ----
        for (var m = 0; m < settings.macros.length; m++) {
            (function (macro) {
                var sec = makeSection("Macro: " + macro.name);
                var onChanged = function () { saveAndRerender(); };
                function removeFrom(arr, idx) {
                    return function () {
                        arr.splice(idx, 1);
                        saveAndRerender();
                        renderSettings();
                    };
                }
                sec.appendChild(makeTransitionSlotRow(macro.intro, onChanged));
                sec.appendChild(makeTransitionSlotRow(macro.outro, onChanged));
                var i;
                for (i = 0; i < (macro.always || []).length; i++) {
                    sec.appendChild(makePresetSlotRow(macro.always[i], onChanged, removeFrom(macro.always, i)));
                }
                for (i = 0; i < (macro.optional || []).length; i++) {
                    sec.appendChild(makePresetSlotRow(macro.optional[i], onChanged, removeFrom(macro.optional, i)));
                }
                for (i = 0; i < (macro.sfx || []).length; i++) {
                    sec.appendChild(makePresetSlotRow(macro.sfx[i], onChanged, removeFrom(macro.sfx, i)));
                }
                // "+" row: grow the macro with more effects / SFX. New slots
                // start file-less; picking a file names them.
                var addRow = document.createElement("div");
                addRow.className = "slot-row";
                var addFx = document.createElement("button");
                addFx.className = "mini";
                addFx.textContent = "+ Effect";
                addFx.title = "Add another effect preset slot to this macro";
                addFx.addEventListener("click", function () {
                    if (!macro.optional) macro.optional = [];
                    macro.optional.push({ enabled: true, label: "New effect", preset: "" });
                    saveAndRerender();
                    renderSettings();
                });
                addRow.appendChild(addFx);
                var addSfx = document.createElement("button");
                addSfx.className = "mini";
                addSfx.textContent = "+ SFX";
                addSfx.title = "Add another sound-effect slot to this macro";
                addSfx.addEventListener("click", function () {
                    if (!macro.sfx) macro.sfx = [];
                    macro.sfx.push({ enabled: true, label: "New SFX", file: "", align: "start", offset: 0 });
                    saveAndRerender();
                    renderSettings();
                });
                addRow.appendChild(addSfx);
                root.appendChild(sec);
                sec.appendChild(addRow);
            }(settings.macros[m]));
        }

        // ---- Debug ----
        var secDebug = makeSection("Debug");
        var dbgRow = document.createElement("div");
        dbgRow.className = "slot-row";
        var inspect = document.createElement("button");
        inspect.className = "mini";
        inspect.textContent = "Inspect selected clip";
        inspect.title = "Dumps every effect + parameter on the selected clip to a JSON file";
        inspect.addEventListener("click", function () {
            status("Inspecting…", "info");
            LEBridge.call("LE_inspectClip").then(function (res) {
                if (!res.ok) { status(res.error, "err"); return; }
                try {
                    var nodeRequire = (window.cep_node && window.cep_node.require) ||
                        (typeof require === "function" ? require : null);
                    var fs = nodeRequire("fs");
                    var dir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    var file = dir + "/inspect-" + Date.now() + ".json";
                    fs.writeFileSync(file, JSON.stringify(res.data, null, 2), "utf8");
                    status("Saved: " + file, "ok");
                } catch (e) {
                    status("Inspect save failed: " + e.message, "err");
                }
            });
        });
        dbgRow.appendChild(inspect);
        var listTrans = document.createElement("button");
        listTrans.className = "mini";
        listTrans.textContent = "List transitions";
        listTrans.title = "Dumps every installed video transition name to a JSON file";
        listTrans.addEventListener("click", function () {
            status("Listing transitions…", "info");
            LEBridge.call("LE_listTransitions").then(function (res) {
                if (!res.ok) { status(res.error, "err"); return; }
                try {
                    var nodeRequire = (window.cep_node && window.cep_node.require) ||
                        (typeof require === "function" ? require : null);
                    var fs = nodeRequire("fs");
                    var dir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    var file = dir + "/transitions-" + Date.now() + ".json";
                    fs.writeFileSync(file, JSON.stringify(res.data, null, 2), "utf8");
                    status("Found " + res.data.count + " transitions. Saved: " + file, "ok");
                } catch (e) {
                    status("Save failed: " + e.message, "err");
                }
            });
        });
        dbgRow.appendChild(listTrans);
        // Audio-effect discovery (for the narration-cleanup feature). Dumps
        // every installed audio effect name so we can target De-esser / Vocal
        // Enhancer / Parametric EQ exactly.
        var listAudioFx = document.createElement("button");
        listAudioFx.className = "mini";
        listAudioFx.textContent = "List audio FX";
        listAudioFx.title = "Dumps every installed audio effect name to a JSON file";
        listAudioFx.addEventListener("click", function () {
            status("Listing audio effects…", "info");
            LEBridge.call("LE_listAudioEffects").then(function (res) {
                if (!res.ok) { status(res.error, "err"); return; }
                try {
                    var nodeRequire = (window.cep_node && window.cep_node.require) ||
                        (typeof require === "function" ? require : null);
                    var fs = nodeRequire("fs");
                    var dir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    var file = dir + "/audio-effects-" + Date.now() + ".json";
                    fs.writeFileSync(file, JSON.stringify(res.data, null, 2), "utf8");
                    status("Found " + res.data.count + " audio effects. Saved: " + file, "ok");
                } catch (e) {
                    status("Save failed: " + e.message, "err");
                }
            });
        });
        dbgRow.appendChild(listAudioFx);
        // Inspect an audio clip's effects/params (add the effect in Premiere
        // first, select the clip, then click).
        var inspectAudio = document.createElement("button");
        inspectAudio.className = "mini";
        inspectAudio.textContent = "Inspect audio clip";
        inspectAudio.title = "Add an audio effect to a clip in Premiere, select it, then click — dumps its params to JSON";
        inspectAudio.addEventListener("click", function () {
            status("Inspecting audio…", "info");
            LEBridge.call("LE_inspectAudioClip").then(function (res) {
                if (!res.ok) { status(res.error, "err"); return; }
                try {
                    var nodeRequire = (window.cep_node && window.cep_node.require) ||
                        (typeof require === "function" ? require : null);
                    var fs = nodeRequire("fs");
                    var dir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    var file = dir + "/inspect-audio-" + Date.now() + ".json";
                    fs.writeFileSync(file, JSON.stringify(res.data, null, 2), "utf8");
                    status("Saved: " + file, "ok");
                } catch (e) {
                    status("Inspect save failed: " + e.message, "err");
                }
            });
        });
        dbgRow.appendChild(inspectAudio);
        var probe = document.createElement("button");
        probe.className = "mini";
        probe.textContent = "Probe QE";
        probe.title = "Select a clip that has a transition first — dumps QE internals to a JSON file";
        probe.addEventListener("click", function () {
            status("Probing…", "info");
            LEBridge.call("LE_probe").then(function (res) {
                if (!res.ok) { status(res.error, "err"); return; }
                try {
                    var nodeRequire = (window.cep_node && window.cep_node.require) ||
                        (typeof require === "function" ? require : null);
                    var fs = nodeRequire("fs");
                    var dir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
                    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                    var file = dir + "/probe-" + Date.now() + ".json";
                    fs.writeFileSync(file, JSON.stringify(res.data, null, 2), "utf8");
                    status("Probe saved: " + file, "ok");
                } catch (e) {
                    status("Probe save failed: " + e.message, "err");
                }
            });
        });
        dbgRow.appendChild(probe);
        secDebug.appendChild(dbgRow);
        root.appendChild(secDebug);

        // ---- Import / export ----
        var secIO = makeSection("Settings file");
        var ioRow = document.createElement("div");
        ioRow.className = "slot-row";
        var exp = document.createElement("button");
        exp.className = "mini";
        exp.textContent = "Export (without API key)…";
        exp.addEventListener("click", function () {
            var result = window.cep.fs.showSaveDialogEx("Export Lightning Edit settings", null, ["json"], "lightning-edit-settings.json");
            var path = result && result.data ? result.data : null;
            if (!path) return;
            try {
                LESettings.exportTo(path, settings);
                status("Settings exported without the API key.", "ok");
            } catch (e) {
                status("Export failed: " + e.message, "err");
            }
        });
        ioRow.appendChild(exp);
        var imp = document.createElement("button");
        imp.className = "mini";
        imp.textContent = "Import…";
        imp.addEventListener("click", function () {
            var chosen = pickFile("Import Lightning Edit settings", ["json"]);
            if (!chosen) return;
            try {
                settings = LESettings.importFrom(chosen);
                LESettings.save(settings);
                renderMainButtons();
                renderSettings();
                status("Settings imported.", "ok");
            } catch (e) {
                status("Import failed: " + e.message, "err");
            }
        });
        ioRow.appendChild(imp);
        var reset = document.createElement("button");
        reset.className = "mini";
        reset.textContent = "Reset to defaults";
        reset.addEventListener("click", function () {
            settings = LESettings.defaults();
            LESettings.save(settings);
            renderMainButtons();
            renderSettings();
            status("Settings reset.", "ok");
        });
        ioRow.appendChild(reset);
        secIO.appendChild(ioRow);
        root.appendChild(secIO);
    }

    // ------------------------------------------------------------------
    // View switching
    // ------------------------------------------------------------------
    function showView(name) {
        document.getElementById("view-main").style.display = (name === "main") ? "grid" : "none";
        document.getElementById("view-settings").style.display = (name === "settings") ? "block" : "none";
        if (name === "settings") renderSettings();
    }

    // ------------------------------------------------------------------
    // Init
    // ------------------------------------------------------------------
    function init() {
        renderMainButtons();
        document.getElementById("gearButton").addEventListener("click", function () { showView("settings"); });
        document.getElementById("backButton").addEventListener("click", function () { showView("main"); });
        showView("main");

        // Handshake: confirm the host script actually loaded.
        LEBridge.call("LE_ping").then(function (res) {
            if (!res.ok) status(res.error, "err");
        });
    }

    init();
}());
