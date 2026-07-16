// ============================================================================
// Lightning Edit 2.0 — host layer (ExtendScript, ES3)
//
// Bridge convention: every panel-callable entry point is named LE_* and
//   - takes zero arguments or ONE JSON string argument
//   - returns a JSON string: {ok:true, data:...} or {ok:false, error:"..."}
// Never alert() from here; the panel renders errors in its status bar.
// ============================================================================

// ---------------------------------------------------------------------------
// Minimal JSON for ExtendScript (no native JSON object in ES3)
// ---------------------------------------------------------------------------
var LE_JSON = {
    stringify: function (v) {
        var t = typeof v;
        if (v === null || v === undefined) return "null";
        if (t === "number") return isFinite(v) ? String(v) : "null";
        if (t === "boolean") return v ? "true" : "false";
        if (t === "string") return LE_JSON._q(v);
        if (v instanceof Array) {
            var parts = [];
            for (var i = 0; i < v.length; i++) parts.push(LE_JSON.stringify(v[i]));
            return "[" + parts.join(",") + "]";
        }
        var props = [];
        for (var k in v) {
            if (v.hasOwnProperty(k) && typeof v[k] !== "function") {
                props.push(LE_JSON._q(k) + ":" + LE_JSON.stringify(v[k]));
            }
        }
        return "{" + props.join(",") + "}";
    },
    _q: function (s) {
        s = String(s);
        var out = "";
        for (var i = 0; i < s.length; i++) {
            var c = s.charAt(i);
            var code = s.charCodeAt(i);
            if (c === '"') out += '\\"';
            else if (c === "\\") out += "\\\\";
            else if (c === "\n") out += "\\n";
            else if (c === "\r") out += "\\r";
            else if (c === "\t") out += "\\t";
            else if (code < 32) out += "\\u" + ("000" + code.toString(16)).slice(-4);
            else out += c;
        }
        return '"' + out + '"';
    },
    // Payloads only ever come from our own panel, so eval-parse is acceptable.
    parse: function (s) {
        if (s === undefined || s === null || s === "") return null;
        return eval("(" + s + ")");
    }
};

function LE__ok(data) { return LE_JSON.stringify({ ok: true, data: (data === undefined ? null : data) }); }
function LE__err(msg) { return LE_JSON.stringify({ ok: false, error: String(msg) }); }

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------
var LE_EPS = 0.01; // seconds tolerance when matching clips by start time

function LE__seq() {
    return (app.project && app.project.activeSequence) ? app.project.activeSequence : null;
}

function LE__time(seconds) {
    var t = new Time();
    t.seconds = seconds;
    return t;
}

// All selected clips on video tracks, with their track index, sorted by start.
function LE__selectedVideoClips(seq) {
    var out = [];
    for (var i = 0; i < seq.videoTracks.numTracks; i++) {
        var tr = seq.videoTracks[i];
        for (var j = 0; j < tr.clips.numItems; j++) {
            if (tr.clips[j].isSelected()) out.push({ clip: tr.clips[j], trackIndex: i });
        }
    }
    out.sort(function (a, b) { return a.clip.start.seconds - b.clip.start.seconds; });
    return out;
}

function LE__selectedAudioClips(seq) {
    var out = [];
    for (var i = 0; i < seq.audioTracks.numTracks; i++) {
        var tr = seq.audioTracks[i];
        for (var j = 0; j < tr.clips.numItems; j++) {
            if (tr.clips[j].isSelected()) out.push({ clip: tr.clips[j], trackIndex: i });
        }
    }
    out.sort(function (a, b) { return a.clip.start.seconds - b.clip.start.seconds; });
    return out;
}

function LE__clipAt(tracks, trackIndex, startSeconds) {
    if (trackIndex < 0 || trackIndex >= tracks.numTracks) return null;
    var tr = tracks[trackIndex];
    for (var i = 0; i < tr.clips.numItems; i++) {
        if (Math.abs(tr.clips[i].start.seconds - startSeconds) < LE_EPS) return tr.clips[i];
    }
    return null;
}

// Like LE__clipAt but with a caller-chosen tolerance; returns closest match.
function LE__clipNear(tracks, trackIndex, approxStart, tolerance) {
    if (trackIndex < 0 || trackIndex >= tracks.numTracks) return null;
    var tr = tracks[trackIndex];
    var best = null;
    var bestDiff = tolerance;
    for (var i = 0; i < tr.clips.numItems; i++) {
        var diff = Math.abs(tr.clips[i].start.seconds - approxStart);
        if (diff < bestDiff) { bestDiff = diff; best = tr.clips[i]; }
    }
    return best;
}

// Latest end time of any clip in the sequence (video + audio).
function LE__sequenceEnd(seq) {
    var end = 0;
    var i, j;
    for (i = 0; i < seq.videoTracks.numTracks; i++) {
        var vt = seq.videoTracks[i];
        for (j = 0; j < vt.clips.numItems; j++) {
            if (vt.clips[j].end.seconds > end) end = vt.clips[j].end.seconds;
        }
    }
    for (i = 0; i < seq.audioTracks.numTracks; i++) {
        var at = seq.audioTracks[i];
        for (j = 0; j < at.clips.numItems; j++) {
            if (at.clips[j].end.seconds > end) end = at.clips[j].end.seconds;
        }
    }
    return end;
}

// ---------------------------------------------------------------------------
// QE helpers (QE DOM is needed to ADD effects; the standard DOM sets values)
// ---------------------------------------------------------------------------
function LE__qeStartSeconds(item) {
    // qe items expose .start in inconsistent shapes across Premiere versions.
    if (typeof item.start === "string") {
        var t1 = new Time(); t1.ticks = item.start; return t1.seconds;
    }
    if (typeof item.start === "number") return item.start;
    if (item.start && item.start.seconds !== undefined) return item.start.seconds;
    if (item.start && item.start.ticks) {
        var t2 = new Time(); t2.ticks = item.start.ticks; return t2.seconds;
    }
    return 0;
}

// QE lookup functions sometimes return a truthy placeholder for an inexact
// name. Those placeholders expose no usable .name and every add* call returns
// false. Treat only a descriptor with a real name as resolved.
function LE__qeNamedObject(obj) {
    var resolvedName = "";
    try { if (obj && obj.name) resolvedName = String(obj.name); } catch (e) { }
    return resolvedName.length > 0 ? obj : null;
}

function LE__qeClipAt(trackIndex, startSeconds) {
    var qeSeq = qe.project.getActiveSequence();
    if (!qeSeq) return null;
    var qeTrack = qeSeq.getVideoTrackAt(trackIndex);
    if (!qeTrack) return null;
    for (var q = 0; q < qeTrack.numItems; q++) {
        var item = qeTrack.getItemAt(q);
        if (Math.abs(LE__qeStartSeconds(item) - startSeconds) < 0.1) return item;
    }
    return null;
}

// Resolve the QE item for a known standard-DOM clip. Matching only an
// approximate start time is unsafe: QE tracks also contain Empty and
// Transition items, and a transition can share a boundary with the clip.
// Film Impact's own panel matches the exact clip identity the same way.
function LE__qeClipForAppClip(trackIndex, appClip) {
    var qeSeq = qe.project.getActiveSequence();
    if (!qeSeq || !appClip) return null;
    var qeTrack = qeSeq.getVideoTrackAt(trackIndex);
    if (!qeTrack) return null;
    var appStart = "", appEnd = "", appName = String(appClip.name || "");
    try { appStart = String(appClip.start.ticks); } catch (eS) { }
    try { appEnd = String(appClip.end.ticks); } catch (eE) { }
    var fallback = null;
    for (var q = 0; q < qeTrack.numItems; q++) {
        var item = qeTrack.getItemAt(q);
        if (!item || (item.type && String(item.type) !== "Clip")) continue;
        var qeStart = "", qeEnd = "";
        try { qeStart = String(item.start.ticks); } catch (eQS) { }
        try { qeEnd = String(item.end.ticks); } catch (eQE) { }
        if (appStart && appEnd && qeStart === appStart && qeEnd === appEnd && String(item.name || "") === appName) {
            return item;
        }
        if (!fallback && Math.abs(LE__qeStartSeconds(item) - appClip.start.seconds) < 0.1 && String(item.name || "") === appName) {
            fallback = item;
        }
    }
    return fallback;
}

// Audio counterpart of LE__qeClipAt (getAudioTrackAt instead of video). Used
// by the narration-cleanup apply/undo paths.
function LE__qeAudioClipAt(trackIndex, startSeconds) {
    var qeSeq = qe.project.getActiveSequence();
    if (!qeSeq) return null;
    var qeTrack = qeSeq.getAudioTrackAt(trackIndex);
    if (!qeTrack) return null;
    for (var q = 0; q < qeTrack.numItems; q++) {
        var item = qeTrack.getItemAt(q);
        if (Math.abs(LE__qeStartSeconds(item) - startSeconds) < 0.1) return item;
    }
    return null;
}

// Exact audio counterpart of LE__qeClipForAppClip. Audio tracks can contain
// Empty/Transition QE items too, so start-time-only matching can target the
// wrong object at a cut.
function LE__qeAudioClipForAppClip(trackIndex, appClip) {
    var qeSeq = qe.project.getActiveSequence();
    if (!qeSeq || !appClip) return null;
    var qeTrack = qeSeq.getAudioTrackAt(trackIndex);
    if (!qeTrack) return null;
    var appStart = "", appEnd = "", appName = String(appClip.name || "");
    try { appStart = String(appClip.start.ticks); } catch (eS) { }
    try { appEnd = String(appClip.end.ticks); } catch (eE) { }
    var fallback = null;
    for (var q = 0; q < qeTrack.numItems; q++) {
        var item = qeTrack.getItemAt(q);
        if (!item || (item.type && String(item.type) !== "Clip")) continue;
        var qeStart = "", qeEnd = "";
        try { qeStart = String(item.start.ticks); } catch (eQS) { }
        try { qeEnd = String(item.end.ticks); } catch (eQE) { }
        if (appStart && appEnd && qeStart === appStart && qeEnd === appEnd && String(item.name || "") === appName) {
            return item;
        }
        if (!fallback && Math.abs(LE__qeStartSeconds(item) - appClip.start.seconds) < 0.1 && String(item.name || "") === appName) {
            fallback = item;
        }
    }
    return fallback;
}

// ---------------------------------------------------------------------------
// Video-only clip placement.
//
// videoTrack.overwriteClip() on an A/V project item drags the linked audio
// onto an audio track — and if that lands on existing audio it OVERWRITES it.
// So we never overwrite directly at the target: place in a safe zone past the
// end of the sequence (audio tracks are guaranteed empty there), delete any
// audio that appeared, then MOVE the now video-only clip into position.
// ---------------------------------------------------------------------------
function LE__removeAudioFrom(seq, fromSec) {
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var tr = seq.audioTracks[t];
        var doomed = [];
        for (var c = 0; c < tr.clips.numItems; c++) {
            if (tr.clips[c].start.seconds >= fromSec - LE_EPS) doomed.push(tr.clips[c]);
        }
        for (var r = 0; r < doomed.length; r++) doomed[r].remove(false, false);
    }
}

// Mirror of LE__overwriteVideoOnly for AUDIO: place in the safe zone, strip
// any VIDEO that came along (A/V-linked sources), trim, then move into place.
function LE__removeVideoFrom(seq, fromSec) {
    for (var t = 0; t < seq.videoTracks.numTracks; t++) {
        var tr = seq.videoTracks[t];
        var doomed = [];
        for (var c = 0; c < tr.clips.numItems; c++) {
            if (tr.clips[c].start.seconds >= fromSec - LE_EPS) doomed.push(tr.clips[c]);
        }
        for (var r = 0; r < doomed.length; r++) doomed[r].remove(false, false);
    }
}

function LE__overwriteAudioOnly(seq, trackIndex, projectItem, targetStart, inPointSec, durationSec) {
    var safeStart = LE__sequenceEnd(seq) + 300;
    var track = seq.audioTracks[trackIndex];
    track.overwriteClip(projectItem, LE__time(safeStart));
    LE__removeVideoFrom(seq, safeStart);
    var clip = LE__clipNear(seq.audioTracks, trackIndex, safeStart, 1);
    if (!clip) return null;
    if (inPointSec !== null && inPointSec !== undefined) clip.inPoint = LE__time(inPointSec);
    if (durationSec !== null && durationSec !== undefined) {
        clip.outPoint = LE__time(clip.inPoint.seconds + durationSec);
        clip.end = LE__time(clip.start.seconds + durationSec);
    }
    clip.start = LE__time(targetStart);
    if (durationSec !== null && durationSec !== undefined) {
        clip.end = LE__time(targetStart + durationSec);
    }
    return LE__clipNear(seq.audioTracks, trackIndex, targetStart, 0.2);
}

function LE__overwriteVideoOnly(seq, trackIndex, projectItem, targetStart, inPointSec, durationSec) {
    var safeStart = LE__sequenceEnd(seq) + 300;
    var track = seq.videoTracks[trackIndex];
    track.overwriteClip(projectItem, LE__time(safeStart));
    LE__removeAudioFrom(seq, safeStart);
    var clip = LE__clipAt(seq.videoTracks, trackIndex, safeStart);
    if (!clip) return null;
    // Trim while still in the safe zone, then land it.
    if (inPointSec !== null && inPointSec !== undefined) clip.inPoint = LE__time(inPointSec);
    if (durationSec !== null && durationSec !== undefined) {
        clip.outPoint = LE__time(clip.inPoint.seconds + durationSec);
        clip.end = LE__time(safeStart + durationSec);
    }
    clip.start = LE__time(targetStart);
    if (durationSec !== null && durationSec !== undefined) {
        clip.end = LE__time(targetStart + durationSec);
    }
    return LE__clipAt(seq.videoTracks, trackIndex, targetStart);
}

// ---------------------------------------------------------------------------
// Opacity / blend-mode capture (used by Sync undo and Loopify)
// ---------------------------------------------------------------------------
var LE_BLEND_MODES_READ = [
    "Normal", "Dissolve", "-",
    "Darken", "Multiply", "Color Burn", "Linear Burn", "Darker Color", "-",
    "Lighten", "Screen", "Color Dodge", "Linear Dodge (Add)", "Lighter Color", "-",
    "Overlay", "Soft Light", "Hard Light", "Vivid Light", "Linear Light", "Pin Light", "Hard Mix", "-",
    "Difference", "Exclusion", "Subtract", "Divide", "-",
    "Hue", "Saturation", "Color", "Luminosity"
];
var LE_BLEND_MODES_WRITE = [
    "Color", "Color Burn", "Color Dodge", "Darken", "Darker Color", "Difference", "Divide", "Exclusion",
    "Hard Light", "Hard Mix", "Hue", "Lighten", "Lighter Color", "Linear Burn", "Linear Dodge (Add)", "Linear Light",
    "Luminosity", "Multiply", "Normal", "Overlay", "Pin Light", "Saturation", "Screen", "Soft Light", "Subtract", "Vivid Light"
];

function LE__blendModeWriteIndex(readIndex) {
    var name = (readIndex >= 0 && readIndex < LE_BLEND_MODES_READ.length) ? LE_BLEND_MODES_READ[readIndex] : "Normal";
    for (var i = 0; i < LE_BLEND_MODES_WRITE.length; i++) {
        if (LE_BLEND_MODES_WRITE[i] === name) return i;
    }
    return 18; // "Normal" in write order
}

function LE__getOpacityProps(clip) {
    var props = { opacity: 100, blendMode: 0 };
    var components = clip.components;
    if (!components) return props;
    for (var i = 0; i < components.numItems; i++) {
        if (components[i].displayName === "Opacity") {
            var list = components[i].properties;
            for (var j = 0; j < list.numItems; j++) {
                if (list[j].displayName === "Opacity") props.opacity = list[j].getValue();
                if (list[j].displayName === "Blend Mode") props.blendMode = list[j].getValue();
            }
            break;
        }
    }
    return props;
}

function LE__setOpacityProps(clip, props) {
    var components = clip.components;
    if (!components || !props) return;
    for (var i = 0; i < components.numItems; i++) {
        if (components[i].displayName === "Opacity") {
            var list = components[i].properties;
            for (var j = 0; j < list.numItems; j++) {
                if (list[j].displayName === "Opacity") list[j].setValue(props.opacity, true);
                if (list[j].displayName === "Blend Mode") list[j].setValue(LE__blendModeWriteIndex(props.blendMode), true);
            }
            break;
        }
    }
}

// ---------------------------------------------------------------------------
// ACTION JOURNAL (the undo system)
//
// CEP/ExtendScript has no grouped-transaction API, so every multi-step
// operation records a batch of reversible actions. LE_undo() pops one batch
// and reverses it, action by action, in reverse order. Action types:
//
//   effectAdded  {trackIndex, clipStart, effectName}
//       -> reverse: remove the NEWEST QE component whose name contains
//          effectName from the clip at (trackIndex, clipStart).
//   clipAdded    {mediaType:"video"|"audio", trackIndex, start}
//       -> reverse: remove the clip found at (trackIndex, start).
//   clipRemoved  {trackIndex, projectItem, start, end, inPoint, outPoint, opacityProps}
//       -> reverse: overwriteClip the projectItem back and restore geometry.
//   clipMoved    {trackIndex, oldStart, oldEnd, oldIn, oldOut, newStart}
//       -> reverse: find clip at newStart, restore old geometry. All
//          clipMoved actions in a batch are undone as a GROUP (parked in a
//          safe zone first) so clips can't collide mid-restore.
//
// If any action cannot be reversed, it is reported to the panel verbatim —
// we never silently half-undo.
// ---------------------------------------------------------------------------
var LE_journal = [];

function LE__newBatch(name) { return { name: name, actions: [] }; }

function LE__commitBatch(batch) {
    if (batch.actions.length > 0) LE_journal.push(batch);
}

function LE__undoEffectAdded(a, failures) {
    var qeClip = LE__qeClipAt(a.trackIndex, a.clipStart);
    if (!qeClip) {
        failures.push("Undo: clip for effect '" + a.effectName + "' no longer found on V" + (a.trackIndex + 1) + ".");
        return;
    }
    // Remove the newest matching component (last added = last in list).
    for (var c = qeClip.numComponents - 1; c >= 0; c--) {
        var comp = qeClip.getComponentAt(c);
        if (comp && comp.name && comp.name.indexOf(a.effectName) !== -1) {
            try {
                comp.remove();
                return;
            } catch (e) {
                failures.push("Undo: could not remove effect '" + a.effectName + "': " + e.toString());
                return;
            }
        }
    }
    failures.push("Undo: effect '" + a.effectName + "' not found on clip (already removed?).");
}

// Audio counterpart of LE__undoEffectAdded — remove the newest matching audio
// effect component from the QE audio clip.
function LE__undoAudioEffectAdded(a, failures) {
    var qeClip = LE__qeAudioClipAt(a.trackIndex, a.clipStart);
    if (!qeClip) {
        failures.push("Undo: audio clip for effect '" + a.effectName + "' no longer found on A" + (a.trackIndex + 1) + ".");
        return;
    }
    for (var c = qeClip.numComponents - 1; c >= 0; c--) {
        var comp = null;
        try { comp = qeClip.getComponentAt(c); } catch (eG) { }
        if (comp && comp.name && comp.name.indexOf(a.effectName) !== -1) {
            try { comp.remove(); return; }
            catch (e) { failures.push("Undo: could not remove audio effect '" + a.effectName + "': " + e.toString()); return; }
        }
    }
    failures.push("Undo: audio effect '" + a.effectName + "' not found on clip (already removed?).");
}

function LE__undoClipAdded(seq, a, failures) {
    var tracks = (a.mediaType === "audio") ? seq.audioTracks : seq.videoTracks;
    var clip = LE__clipAt(tracks, a.trackIndex, a.start);
    if (!clip) {
        failures.push("Undo: added clip at " + a.start.toFixed(2) + "s on " +
            (a.mediaType === "audio" ? "A" : "V") + (a.trackIndex + 1) + " no longer found.");
        return;
    }
    clip.remove(false, false);
}

function LE__undoClipRemoved(seq, a, failures) {
    if (a.trackIndex < 0 || a.trackIndex >= seq.videoTracks.numTracks) {
        failures.push("Undo: original track V" + (a.trackIndex + 1) + " for removed clip not found.");
        return;
    }
    var clip = LE__overwriteVideoOnly(seq, a.trackIndex, a.projectItem, a.start, a.inPoint, a.end - a.start);
    if (!clip) {
        failures.push("Undo: re-inserted clip at " + a.start.toFixed(2) + "s could not be located to trim.");
        return;
    }
    clip.outPoint = LE__time(a.outPoint);
    if (a.opacityProps) LE__setOpacityProps(clip, a.opacityProps);
}

function LE__undoMovesGroup(seq, moves, failures) {
    // Park every moved clip far past the sequence end so restoring one clip
    // can never collide with another that hasn't been restored yet.
    var safe = LE__sequenceEnd(seq) + 3600;
    var found = [];
    var i;
    for (i = 0; i < moves.length; i++) {
        var m = moves[i];
        var clip = LE__clipAt(seq.videoTracks, m.trackIndex, m.newStart);
        if (!clip) {
            failures.push("Undo: moved clip at " + m.newStart.toFixed(2) + "s on V" + (m.trackIndex + 1) + " no longer found.");
            found.push(null);
            continue;
        }
        clip.start = LE__time(safe + i * 10);
        found.push(clip);
    }
    // Restore each parked clip independently: if one throws, the rest must
    // still get pulled back from the +3600s park zone — a clip left stranded
    // out there inflates the sequence end (which, among other things, made
    // Publish transcribe dozens of empty chunks).
    for (i = 0; i < moves.length; i++) {
        if (!found[i]) continue;
        var mm = moves[i];
        try {
            found[i].start = LE__time(mm.oldStart);
            found[i].end = LE__time(mm.oldEnd);
            found[i].inPoint = LE__time(mm.oldIn);
            found[i].outPoint = LE__time(mm.oldOut);
        } catch (eRestore) {
            failures.push("Undo: could not restore the clip parked for '" +
                mm.trackIndex + "' at " + mm.oldStart.toFixed(2) + "s — it may be sitting far past the sequence end; move it back manually. (" + eRestore + ")");
        }
    }
}

function LE__undoAudioClipRemoved(seq, a, failures) {
    if (a.trackIndex < 0 || a.trackIndex >= seq.audioTracks.numTracks) {
        failures.push("Undo: original track A" + (a.trackIndex + 1) + " for removed audio not found.");
        return;
    }
    var clip = LE__overwriteAudioOnly(seq, a.trackIndex, a.projectItem, a.start, a.inPoint, a.end - a.start);
    if (!clip) {
        failures.push("Undo: re-inserted audio at " + a.start.toFixed(2) + "s could not be located to trim.");
        return;
    }
    clip.outPoint = LE__time(a.outPoint);
}

function LE_undo() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        if (LE_journal.length === 0) {
            return LE__ok({ undone: null, failures: [], message: "Nothing to undo in Lightning Edit history." });
        }
        app.enableQE();
        var batch = LE_journal.pop();
        var failures = [];

        // Split moves out so they can be undone as a collision-safe group.
        var moves = [];
        var others = [];
        for (var i = 0; i < batch.actions.length; i++) {
            if (batch.actions[i].type === "clipMoved") moves.push(batch.actions[i]);
            else others.push(batch.actions[i]);
        }
        if (moves.length > 0) LE__undoMovesGroup(seq, moves, failures);
        for (var j = others.length - 1; j >= 0; j--) {
            var a = others[j];
            if (a.type === "effectAdded") LE__undoEffectAdded(a, failures);
            else if (a.type === "transitionAdded") LE__undoTransitionAdded(a, failures);
            else if (a.type === "clipAdded") LE__undoClipAdded(seq, a, failures);
            else if (a.type === "clipRemoved") LE__undoClipRemoved(seq, a, failures);
            else if (a.type === "audioClipRemoved") LE__undoAudioClipRemoved(seq, a, failures);
            else if (a.type === "keyframesAdded") LE__undoKeyframesAdded(seq, a, failures);
            else if (a.type === "positionSet") LE__undoPositionSet(seq, a, failures);
            else if (a.type === "markerAdded") LE__undoMarkerAdded(seq, a, failures);
            else if (a.type === "clipMuted") LE__undoClipMuted(seq, a, failures);
            else if (a.type === "audioEffectAdded") LE__undoAudioEffectAdded(a, failures);
            else failures.push("Undo: unknown journal action '" + a.type + "'.");
        }
        return LE__ok({ undone: batch.name, failures: failures });
    } catch (e) {
        return LE__err("Undo error: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// EFFECT ENGINE — add an effect (by display name) and set saved preset values
// The panel parses .prfpset XML and sends: {displayName, candidates, params}
// where params[i] = {index, name, type, set, value, point}
// ---------------------------------------------------------------------------
function LE__findEffect(spec) {
    var names = (spec.candidates && spec.candidates.length) ? spec.candidates : [spec.displayName];
    for (var n = 0; n < names.length; n++) {
        var eff = qe.project.getVideoEffectByName(names[n]);
        // QE can return a truthy placeholder for an inexact name. Film
        // Impact's own dashboard treats the lookup as valid only when the
        // returned effect exposes a non-empty name; addVideoEffect otherwise
        // silently returns false. Keep searching until a real match is found
        // (for Lil Shake this reaches "FI: Camera Shake FX").
        eff = LE__qeNamedObject(eff);
        if (eff) return eff;
    }
    return null;
}

// Newest component on the clip whose display name contains the effect name.
function LE__newestComponent(clip, displayName) {
    var components = clip.components;
    if (!components) return null;
    var match = null;
    for (var i = 0; i < components.numItems; i++) {
        if (components[i].displayName && components[i].displayName.indexOf(displayName) !== -1) {
            match = components[i];
        }
    }
    return match;
}

function LE__newestComponentForSpec(clip, spec) {
    var components = clip && clip.components;
    if (!components) return null;
    var wantedMatch = String(spec.matchName || "").toLowerCase();
    var wantedDisplay = String(spec.displayName || "").toLowerCase();
    var candidates = spec.candidates || [];
    var match = null;
    for (var i = 0; i < components.numItems; i++) {
        var comp = components[i];
        var dn = String(comp.displayName || "").toLowerCase();
        var mn = "";
        try { mn = String(comp.matchName || "").toLowerCase(); } catch (eM) { }
        var found = !!(wantedMatch && mn === wantedMatch) || !!(wantedDisplay && dn.indexOf(wantedDisplay) !== -1);
        for (var c = 0; !found && c < candidates.length; c++) {
            var candidate = String(candidates[c] || "").toLowerCase();
            if (candidate && (dn === candidate || dn.indexOf(candidate) !== -1)) found = true;
        }
        if (found) match = comp;
    }
    return match;
}

function LE__setParams(comp, params) {
    var warnings = 0;
    var list = comp.properties;
    // When the installed effect version has the exact same parameter count as
    // the preset, indices line up 1:1. Otherwise fall back to forward-scanning
    // name matches (handles duplicated names like Camera Shake's Strafe/Stride).
    var byIndex = (list.numItems === params.length);
    var cursor = 0;
    for (var i = 0; i < params.length; i++) {
        var p = params[i];
        if (!p.set) continue;
        var target = null;
        if (byIndex) {
            target = list[p.index];
        } else {
            for (var s = cursor; s < list.numItems; s++) {
                if (list[s].displayName === p.name) { target = list[s]; cursor = s + 1; break; }
            }
        }
        if (!target) { warnings++; continue; }
        try {
            target.setValue(p.value, true);
        } catch (e) {
            warnings++;
        }
    }
    return warnings;
}

function LE__applyEffectSpec(clipRef, spec, batch) {
    var qeClip = LE__qeClipForAppClip(clipRef.trackIndex, clipRef.clip);
    if (!qeClip) {
        throw new Error("Could not locate clip on V" + (clipRef.trackIndex + 1) + " (QE) to apply '" + spec.displayName + "'.");
    }
    var eff = LE__findEffect(spec);
    if (!eff) {
        throw new Error("Effect '" + spec.displayName + "' not found in Premiere. Is the plugin installed?");
    }
    var applied = qeClip.addVideoEffect(eff);
    if (!applied) {
        throw new Error("Premiere found '" + spec.displayName + "' but refused to attach it to the selected clip.");
    }
    batch.actions.push({
        type: "effectAdded",
        trackIndex: clipRef.trackIndex,
        clipStart: clipRef.clip.start.seconds,
        effectName: spec.displayName
    });
    var warnings = 0;
    if (spec.params && spec.params.length) {
        // Re-resolve after QE mutates the clip; the original standard-DOM
        // component collection can remain stale after addVideoEffect().
        var seq = LE__seq();
        var freshClip = seq ? (LE__clipAt(seq.videoTracks, clipRef.trackIndex, clipRef.clip.start.seconds) || clipRef.clip) : clipRef.clip;
        var comp = LE__newestComponentForSpec(freshClip, spec);
        if (comp) warnings = LE__setParams(comp, spec.params);
        else warnings = spec.params.length;
    }
    return warnings;
}

// ---------------------------------------------------------------------------
// TRANSITION ENGINE — Film Impact's Fold (and friends) are video TRANSITIONS,
// not clip effects: they live on the cut and never appear in clip.components.
// Applied via QE's addTransition at the clip head or tail.
// ---------------------------------------------------------------------------
function LE__listVideoTransitions(subLower) {
    var names = [];
    var raw = null;
    // qe.project.getVideoTransitionList() is the real API (returns an array
    // of transition name strings); older guesses left in as fallbacks.
    try { raw = qe.project.getVideoTransitionList(); } catch (e) { }
    if (raw && raw.length !== undefined) {
        for (var i = 0; i < raw.length; i++) {
            var nm = String(raw[i]);
            if (!subLower || nm.toLowerCase().indexOf(subLower) !== -1) names.push(nm);
        }
        return names;
    }
    try {
        var n = qe.project.numVideoTransitions;
        for (var j = 0; j < n; j++) {
            var t = qe.project.getVideoTransitionAt ? qe.project.getVideoTransitionAt(j) : null;
            if (t && t.name) {
                var nm2 = String(t.name);
                if (!subLower || nm2.toLowerCase().indexOf(subLower) !== -1) names.push(nm2);
            }
        }
    } catch (e2) { }
    return names;
}

// ---------------------------------------------------------------------------
// AUDIO EFFECT discovery (for the narration-cleanup feature: De-esser / Vocal
// Enhancer / Parametric EQ presets applied to selected audio clips). The QE
// audio API mirrors the video one — getAudioEffectList() / getAudioEffectByName()
// are the expected names; fallbacks left in case PPro 26 reports differently.
// This is DEBUG-ONLY for now: it dumps the real installed names so the apply
// path can target them exactly (same method that pinned down "Fold Motion").
// ---------------------------------------------------------------------------
function LE__listAudioEffects(subLower) {
    var names = [];
    var raw = null;
    try { raw = qe.project.getAudioEffectList(); } catch (e) { }
    if (raw && raw.length !== undefined) {
        for (var i = 0; i < raw.length; i++) {
            var nm = String(raw[i]);
            if (!subLower || nm.toLowerCase().indexOf(subLower) !== -1) names.push(nm);
        }
        return names;
    }
    // Fallbacks: some QE builds expose a count + indexed getter instead.
    try {
        var n = qe.project.numAudioEffects;
        for (var j = 0; j < n; j++) {
            var ef = qe.project.getAudioEffectAt ? qe.project.getAudioEffectAt(j) : null;
            if (ef && ef.name) {
                var nm2 = String(ef.name);
                if (!subLower || nm2.toLowerCase().indexOf(subLower) !== -1) names.push(nm2);
            }
        }
    } catch (e2) { }
    return names;
}

function LE__findAudioEffect(name, candidates) {
    var tries = (candidates && candidates.length) ? candidates : [name];
    var k;
    for (k = 0; k < tries.length; k++) {
        try {
            var ef = LE__qeNamedObject(qe.project.getAudioEffectByName(tries[k]));
            if (ef) return ef;
        } catch (e) { }
    }
    // Fallback: scan the full list for a name containing ours.
    var matches = LE__listAudioEffects(String(name).toLowerCase());
    for (k = 0; k < matches.length; k++) {
        try {
            var ef2 = LE__qeNamedObject(qe.project.getAudioEffectByName(matches[k]));
            if (ef2) return ef2;
        } catch (e2) { }
    }
    return null;
}

// ---------------------------------------------------------------------------
// LE_applyAudioEffects — narration cleanup. Adds one or more NATIVE Premiere
// audio effects (De-esser, Vocal Enhancer, …) to the SELECTED audio clips.
// Effects are added at their default settings for now; per-effect tuning
// (e.g. Vocal Enhancer "low") comes via saved .prfpset presets once the
// Inspect-audio probe confirms each effect's parameter layout.
// payload: {effects:[{name, candidates?}]}
// ---------------------------------------------------------------------------
function LE_applyAudioEffects(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.effects || args.effects.length === 0) return LE__err("applyAudioEffects: no effects requested.");
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        var refs = LE__selectedAudioClips(seq);
        if (refs.length === 0) return LE__err("Select the narration audio clip(s) to clean up first.");
        app.enableQE();

        batch = LE__newBatch("Vocal cleanup");
        var applied = 0;
        var warnings = [];
        var missing = {};

        for (var c = 0; c < refs.length; c++) {
            var clipRef = refs[c];
            var qeClip = LE__qeAudioClipForAppClip(clipRef.trackIndex, clipRef.clip);
            if (!qeClip) {
                warnings.push("Could not locate clip on A" + (clipRef.trackIndex + 1) + " (QE) at " + clipRef.clip.start.seconds.toFixed(2) + "s.");
                continue;
            }
            for (var e = 0; e < args.effects.length; e++) {
                var spec = args.effects[e];
                var eff = LE__findAudioEffect(spec.name, spec.candidates);
                if (!eff) { missing[spec.name] = true; continue; }
                try {
                    var attached = qeClip.addAudioEffect(eff);
                    if (!attached) {
                        warnings.push("Premiere found '" + spec.name + "' but refused to attach it on A" + (clipRef.trackIndex + 1) + ".");
                        continue;
                    }
                    batch.actions.push({
                        type: "audioEffectAdded",
                        trackIndex: clipRef.trackIndex,
                        clipStart: clipRef.clip.start.seconds,
                        effectName: spec.name
                    });
                    applied++;
                    // If a saved-preset's params came along, replay them onto
                    // the just-added component (this is how "Low Tone" / tamed
                    // EQ / gate thresholds get baked in). Uses the standard-DOM
                    // clip so the same LE__setParams path as video works.
                    if (spec.params && spec.params.length) {
                        var domClip = LE__clipNear(seq.audioTracks, clipRef.trackIndex, clipRef.clip.start.seconds, 0.15);
                        var comp = domClip ? LE__newestComponent(domClip, spec.name) : null;
                        if (comp) {
                            var w = LE__setParams(comp, spec.params);
                            if (w) warnings.push(spec.name + ": " + w + " preset value(s) could not be set.");
                        } else {
                            warnings.push(spec.name + ": added, but couldn't reach its parameters to apply the preset.");
                        }
                    }
                } catch (eAdd) {
                    warnings.push(spec.name + " on A" + (clipRef.trackIndex + 1) + ": " + eAdd.toString());
                }
            }
        }
        for (var mn in missing) { if (missing.hasOwnProperty(mn)) warnings.push("Effect not found in Premiere: '" + mn + "'."); }
        LE__commitBatch(batch);
        if (applied === 0) {
            return LE__err("No audio effects were attached." + (warnings.length ? " " + warnings.join(" | ") : ""));
        }
        return LE__ok({ clips: refs.length, effectsApplied: applied, warnings: warnings });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("applyAudioEffects: " + e.toString() + (batch && batch.actions.length ? " — partial changes made; press Undo." : ""));
    }
}

function LE__findTransition(name) {
    var candidates = [name, "FI " + name, "Impact " + name, "FI: " + name];
    var n;
    for (n = 0; n < candidates.length; n++) {
        try {
            var tr = LE__qeNamedObject(qe.project.getVideoTransitionByName(candidates[n]));
            if (tr) return tr;
        } catch (e) { }
    }
    // Fallback: scan the full transition list for a name containing ours.
    var matches = LE__listVideoTransitions(String(name).toLowerCase());
    for (n = 0; n < matches.length; n++) {
        try {
            var tr2 = LE__qeNamedObject(qe.project.getVideoTransitionByName(matches[n]));
            if (tr2) return tr2;
        } catch (e2) { }
    }
    return null;
}

var LE_TICKS_PER_SECOND = 254016000000;

// Convert the various shapes QE reports times in (QETime with .secs/.ticks,
// ticks string, plain number) to seconds.
function LE__qeTimeSecs(v) {
    if (v === null || v === undefined) return 0;
    if (typeof v === "number") return v;
    if (typeof v === "string") { var t = new Time(); t.ticks = v; return t.seconds; }
    if (v.secs !== undefined) return v.secs;
    if (v.seconds !== undefined) return v.seconds;
    if (v.ticks !== undefined) { var t2 = new Time(); t2.ticks = String(v.ticks); return t2.seconds; }
    return 0;
}

// Find the transition item on a track whose start (position "start") or end
// (position "end") sits at `boundary`. Skips "Empty" gap items that QE's
// transition list interleaves with real transitions.
function LE__findTransitionItem(trackIndex, boundary, position) {
    var qeSeq = qe.project.getActiveSequence();
    var qeTrack = qeSeq ? qeSeq.getVideoTrackAt(trackIndex) : null;
    if (!qeTrack || qeTrack.numTransitions === undefined) return null;
    var best = null;
    var bestDiff = 0.15;
    for (var i = 0; i < qeTrack.numTransitions; i++) {
        var t = null;
        try { t = qeTrack.getTransitionAt(i); } catch (e) { }
        if (!t) continue;
        try { if (String(t.type) === "Empty") continue; } catch (e2) { }
        var edge = (position === "start") ? LE__qeTimeSecs(t.start) : LE__qeTimeSecs(t.end);
        var diff = Math.abs(edge - boundary);
        if (diff < bestDiff) { bestDiff = diff; best = t; }
    }
    return best;
}

function LE__secsToTimecode(secs) {
    var fps = 30;
    try {
        var seq = LE__seq();
        if (seq) fps = LE_TICKS_PER_SECOND / parseFloat(String(seq.timebase));
    } catch (e) { }
    var fpsR = Math.round(fps);
    var totalF = Math.round(secs * fps);
    var frames = totalF % fpsR;
    var secsAll = Math.floor(totalF / fpsR);
    return ("0" + Math.floor(secsAll / 3600)).slice(-2) + ":" +
        ("0" + Math.floor((secsAll % 3600) / 60)).slice(-2) + ":" +
        ("0" + (secsAll % 60)).slice(-2) + ":" +
        ("0" + frames).slice(-2);
}

// Returns 1 if the requested duration could not be applied (0 otherwise).
function LE__applyTransition(clipRef, spec, batch) {
    var trans = LE__findTransition(spec.name);
    if (!trans) {
        var similar = LE__listVideoTransitions(String(spec.name).toLowerCase().slice(0, 3));
        throw new Error("Transition '" + spec.name + "' not found." +
            (similar.length ? " Similar installed: " + similar.join(", ") : " Is the plugin installed?"));
    }
    var qeClip = LE__qeClipForAppClip(clipRef.trackIndex, clipRef.clip);
    if (!qeClip) {
        throw new Error("Could not locate clip on V" + (clipRef.trackIndex + 1) + " (QE) for transition '" + spec.name + "'.");
    }
    var atStart = (spec.position === "start");
    var boundary = atStart ? clipRef.clip.start.seconds : clipRef.clip.end.seconds;
    // Duration is passed as a TIMECODE STRING third argument — the only shape
    // Premiere 26 accepts (found empirically; ticks are misparsed, bare
    // two-arg calls fall back to the user's default transition length).
    var warn = 0;
    var added = false;
    if (spec.durationSec && spec.durationSec > 0) {
        try {
            added = !!qeClip.addTransition(trans, atStart, LE__secsToTimecode(spec.durationSec));
        } catch (e) { }
    }
    if (!added) {
        try { added = !!qeClip.addTransition(trans, atStart); } catch (eAdd) { }
        if (!added) {
            throw new Error("Premiere found transition '" + spec.name + "' but refused to attach it to the selected clip.");
        }
        if (spec.durationSec && spec.durationSec > 0) warn = 1;
    }
    batch.actions.push({
        type: "transitionAdded",
        trackIndex: clipRef.trackIndex,
        boundary: boundary,
        position: spec.position,
        name: spec.name
    });
    // Verify the requested duration actually took.
    if (added && spec.durationSec) {
        var tItem = LE__findTransitionItem(clipRef.trackIndex, boundary, spec.position);
        if (!tItem) {
            warn = 1;
        } else {
            var dur = LE__qeTimeSecs(tItem.end) - LE__qeTimeSecs(tItem.start);
            if (Math.abs(dur - spec.durationSec) > 0.08) warn = 1;
        }
    }
    return warn;
}

function LE__undoTransitionAdded(a, failures) {
    var t = LE__findTransitionItem(a.trackIndex, a.boundary, a.position || "start");
    if (t) {
        try { t.remove(); return; } catch (e) { }
        try { t.remove(false, false); return; } catch (e2) { }
    }
    failures.push("Undo: could not auto-remove the '" + a.name + "' transition at " +
        a.boundary.toFixed(2) + "s on V" + (a.trackIndex + 1) +
        " (was the clip moved?) — remove it manually.");
}

// ---------------------------------------------------------------------------
// SFX helpers — import audio into a "Lightning Edit SFX" bin (reused across
// runs) and place it on the first audio track that is free for the range.
// ---------------------------------------------------------------------------
function LE__findOrImportAudio(path) {
    var root = app.project.rootItem;
    var bin = null;
    for (var i = 0; i < root.children.numItems; i++) {
        var ch = root.children[i];
        if (ch.type === ProjectItemType.BIN && ch.name === "Lightning Edit SFX") { bin = ch; break; }
    }
    if (!bin) bin = root.createBin("Lightning Edit SFX");
    var norm = String(path).replace(/\\/g, "/").toLowerCase();
    var found = LE__findAudioInBin(bin, norm);
    if (found) return found;
    app.project.importFiles([path], true, bin, false);
    return LE__findAudioInBin(bin, norm);
}

function LE__findAudioInBin(bin, normPath) {
    for (var j = 0; j < bin.children.numItems; j++) {
        var it = bin.children[j];
        try {
            if (it.getMediaPath && String(it.getMediaPath()).replace(/\\/g, "/").toLowerCase() === normPath) return it;
        } catch (e) { }
    }
    return null;
}

function LE__itemDurationSeconds(item) {
    try {
        var o = item.getOutPoint();
        var i2 = item.getInPoint();
        if (o && i2) {
            var d = o.seconds - i2.seconds;
            if (d > 0) return d;
        }
    } catch (e) { }
    return 1; // safe fallback
}

function LE__freeAudioTrackIndex(seq, startSec, endSec) {
    for (var t = 0; t < seq.audioTracks.numTracks; t++) {
        var tr = seq.audioTracks[t];
        var free = true;
        for (var c = 0; c < tr.clips.numItems; c++) {
            var cl = tr.clips[c];
            if (cl.start.seconds < endSec - LE_EPS && cl.end.seconds > startSec + LE_EPS) { free = false; break; }
        }
        if (free) return t;
    }
    return -1;
}

// placedSfx: shared list across a macro run of {path, start, end} already
// laid down, so we never stack the SAME sound twice at (nearly) the same
// spot. This is what stops RIZZ doubling up: on a row of contiguous clips
// the tail SFX of clip A ends exactly where the head SFX of clip B begins
// (both sit on the shared cut), and on a very short clip the head and tail
// SFX overlap — either way the second one used to land on a NEW audio track
// ("another layer"). Now the duplicate is skipped. Returns true if placed.
var LE_SFX_DEDUPE_GAP = 0.1; // seconds; same-file SFX closer than this = dup
function LE__placeSfx(seq, sfxSpec, clip, batch, placedSfx) {
    var item = LE__findOrImportAudio(sfxSpec.path);
    if (!item) throw new Error("Could not import SFX file: " + sfxSpec.path);
    var dur = LE__itemDurationSeconds(item);
    var offset = sfxSpec.offset || 0;
    var startSec;
    if (sfxSpec.align === "end") {
        // Outro SFX ends exactly at the cut (plus any user offset).
        startSec = clip.end.seconds - dur + offset;
    } else {
        startSec = clip.start.seconds + offset;
    }
    if (startSec < 0) startSec = 0;
    var endSec = startSec + dur;
    // Skip if this same sound already sits here (overlapping or within the
    // dedupe gap of an existing placement of the same file).
    if (placedSfx) {
        for (var d = 0; d < placedSfx.length; d++) {
            var pd = placedSfx[d];
            if (pd.path !== sfxSpec.path) continue;
            if (startSec < pd.end + LE_SFX_DEDUPE_GAP && endSec > pd.start - LE_SFX_DEDUPE_GAP) {
                return false; // duplicate at this cut — don't stack a second layer
            }
        }
    }
    var trackIndex = LE__freeAudioTrackIndex(seq, startSec, endSec);
    if (trackIndex === -1) {
        throw new Error("No audio track has free space for the SFX at " + startSec.toFixed(2) + "s. Add an empty audio track.");
    }
    seq.audioTracks[trackIndex].overwriteClip(item, LE__time(startSec));
    // Premiere may snap the landed clip to a frame boundary, so journal the
    // ACTUAL start (otherwise undo can't find non-frame-aligned outro SFX).
    var placed = LE__clipNear(seq.audioTracks, trackIndex, startSec, 0.2);
    var actualStart = placed ? placed.start.seconds : startSec;
    if (placedSfx) placedSfx.push({ path: sfxSpec.path, start: actualStart, end: actualStart + dur });
    batch.actions.push({
        type: "clipAdded",
        mediaType: "audio",
        trackIndex: trackIndex,
        start: actualStart
    });
    return true;
}

// ---------------------------------------------------------------------------
// LE_applyMacro — the macro engine. Also serves single-effect buttons
// (Lil Shake) since those are just a one-effect macro with no SFX.
// payload: {name, effects:[spec...], transitions:[{name, position:"start"|"end"}],
//           sfx:[{path, align:"start"|"end", offset}]}
// ---------------------------------------------------------------------------
function LE_applyMacro(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json);
        if (!args) return LE__err("applyMacro: missing payload.");
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        var selected = LE__selectedVideoClips(seq);
        if (selected.length === 0) return LE__err("Select at least one video clip first.");
        app.enableQE();

        batch = LE__newBatch(args.name || "Macro");
        var effectsApplied = 0;
        var transitionsApplied = 0;
        var sfxPlaced = 0;
        var paramWarnings = 0;
        var durationWarnings = 0;
        // Shared across the whole selection so contiguous clips don't double
        // up transitions / SFX on the cuts they share.
        var seenTransitions = {}; // key: name|roundedBoundary
        var placedSfx = [];       // {path, start, end}

        for (var c = 0; c < selected.length; c++) {
            var clipRef = selected[c];
            var i;
            if (args.effects) {
                for (i = 0; i < args.effects.length; i++) {
                    paramWarnings += LE__applyEffectSpec(clipRef, args.effects[i], batch);
                    effectsApplied++;
                }
            }
            if (args.transitions) {
                for (i = 0; i < args.transitions.length; i++) {
                    var tSpec = args.transitions[i];
                    // A transition on the tail of clip A and the head of the
                    // adjacent clip B land on the SAME cut — only add it once.
                    var bnd = (tSpec.position === "start") ? clipRef.clip.start.seconds : clipRef.clip.end.seconds;
                    var tKey = tSpec.name + "|" + bnd.toFixed(2);
                    if (seenTransitions[tKey]) continue;
                    seenTransitions[tKey] = true;
                    durationWarnings += LE__applyTransition(clipRef, tSpec, batch);
                    transitionsApplied++;
                }
            }
            if (args.sfx) {
                for (i = 0; i < args.sfx.length; i++) {
                    if (LE__placeSfx(seq, args.sfx[i], clipRef.clip, batch, placedSfx)) sfxPlaced++;
                }
            }
        }
        LE__commitBatch(batch);
        return LE__ok({
            clips: selected.length,
            effectsApplied: effectsApplied,
            transitionsApplied: transitionsApplied,
            sfxPlaced: sfxPlaced,
            paramWarnings: paramWarnings,
            durationWarnings: durationWarnings
        });
    } catch (e) {
        // Keep whatever was journaled so Undo can revert the partial work.
        if (batch) LE__commitBatch(batch);
        return LE__err(e.toString() + (batch && batch.actions.length ? " — partial changes were made; press Undo to revert them." : ""));
    }
}

// ---------------------------------------------------------------------------
// LE_blurify — duplicate selected clips to the track below, scale-to-fill,
// gaussian blur. Fixes vs 1.0:
//   * VIDEO-ONLY duplicate via LE__overwriteVideoOnly (no doubled audio, and
//     no risk of clobbering existing audio at the target timecode).
//   * Smart scale: max(seqW/clipW, seqH/clipH) * 100 * overshoot, with a
//     configurable overshoot from settings.
// payload: {overshootPct: 5, blurriness: 20}
// ---------------------------------------------------------------------------
function LE__clipSourceDimensions(projectItem) {
    var dims = { width: 0, height: 0 };
    if (!projectItem) return dims;
    var metadata = null;
    try { metadata = projectItem.getProjectMetadata(); } catch (e) { }
    if (!metadata) return dims;
    var patterns = [
        /<kpremiere:Column.IntrinsicVideoInfo>(.*?)<\/kpremiere:Column.IntrinsicVideoInfo>/,
        /tiff:ImageWidth="(\d+)"/,
        /exif:PixelXDimension="(\d+)"/,
        /xmpDM:videoFrameSize w="(\d+)" h="(\d+)"/
    ];
    for (var p = 0; p < patterns.length; p++) {
        var match = metadata.match(patterns[p]);
        if (!match) continue;
        if (match.length >= 3) {
            dims.width = parseInt(match[1], 10);
            dims.height = parseInt(match[2], 10);
        } else if (match[1].indexOf("x") !== -1) {
            var xy = match[1].match(/(\d+)\s*x\s*(\d+)/);
            if (xy) {
                dims.width = parseInt(xy[1], 10);
                dims.height = parseInt(xy[2], 10);
            }
        } else {
            dims.width = parseInt(match[1], 10);
            var hMatch = metadata.match(/tiff:ImageLength="(\d+)"/) || metadata.match(/exif:PixelYDimension="(\d+)"/);
            if (hMatch) dims.height = parseInt(hMatch[1], 10);
        }
        if (dims.width > 0 && dims.height > 0) break;
    }
    return dims;
}

function LE_blurify(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json) || {};
        var overshoot = 1 + (args.overshootPct !== undefined ? args.overshootPct : 5) / 100;
        var blurriness = (args.blurriness !== undefined) ? args.blurriness : 20;

        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        app.enableQE();

        // Find the (first) video track holding a selection.
        var videoTrack = null;
        var trackIndex = -1;
        for (var i = 0; i < seq.videoTracks.numTracks; i++) {
            var tr = seq.videoTracks[i];
            for (var j = 0; j < tr.clips.numItems; j++) {
                if (tr.clips[j].isSelected()) { videoTrack = tr; trackIndex = i; break; }
            }
            if (videoTrack) break;
        }
        if (!videoTrack) return LE__err("Select the clip(s) you want to Blurify.");
        if (trackIndex === 0) return LE__err("Selected clips are on V1 — move them to V2+ so the blurred background can go on the track below.");

        var selectedClips = [];
        for (var k = 0; k < videoTrack.clips.numItems; k++) {
            if (videoTrack.clips[k].isSelected()) selectedClips.push(videoTrack.clips[k]);
        }

        batch = LE__newBatch("Blurify");
        var lastScale = 0;

        for (var m = 0; m < selectedClips.length; m++) {
            var clip = selectedClips[m];

            // 1. Duplicate to the lower track — video only (safe-zone placement
            //    strips any linked audio before the clip lands).
            var backgroundClip = LE__overwriteVideoOnly(
                seq, trackIndex - 1, clip.projectItem,
                clip.start.seconds, clip.inPoint.seconds,
                clip.end.seconds - clip.start.seconds);
            if (!backgroundClip) {
                throw new Error("Background copy could not be placed at " + clip.start.seconds.toFixed(2) + "s.");
            }
            batch.actions.push({ type: "clipAdded", mediaType: "video", trackIndex: trackIndex - 1, start: clip.start.seconds });

            // 2. Compute scale-to-fill from real source dimensions.
            var scalePercent = 150; // fallback when dimensions can't be read
            var dims = LE__clipSourceDimensions(clip.projectItem);
            if (dims.width > 0 && dims.height > 0) {
                var ratio = Math.max(seq.frameSizeHorizontal / dims.width, seq.frameSizeVertical / dims.height);
                scalePercent = ratio * 100 * overshoot;
            }
            lastScale = scalePercent;

            // 3. Add Gaussian Blur via QE on the background clip.
            var qeClip = LE__qeClipForAppClip(trackIndex - 1, backgroundClip);
            if (qeClip) {
                var blurEffect = LE__qeNamedObject(qe.project.getVideoEffectByName("Gaussian Blur"));
                if (!blurEffect) blurEffect = LE__qeNamedObject(qe.project.getVideoEffectByName("Gaussian Blur (Legacy)"));
                if (!blurEffect) throw new Error("Gaussian Blur effect not found in Premiere.");
                if (!qeClip.addVideoEffect(blurEffect)) {
                    throw new Error("Premiere found Gaussian Blur but refused to attach it to the background clip.");
                }
            } else {
                throw new Error("Could not locate background clip (QE) at " + clip.start.seconds.toFixed(2) + "s.");
            }

            // 4. Set values via the standard DOM.
            backgroundClip = LE__clipAt(seq.videoTracks, trackIndex - 1, backgroundClip.start.seconds) || backgroundClip;
            var components = backgroundClip.components;
            var blurComponentFound = false;
            if (components) {
                for (var c = 0; c < components.numItems; c++) {
                    var comp = components[c];
                    var list, p;
                    if (comp.displayName.indexOf("Gaussian Blur") !== -1) {
                        blurComponentFound = true;
                        list = comp.properties;
                        for (p = 0; p < list.numItems; p++) {
                            if (list[p].displayName === "Blurriness") list[p].setValue(blurriness, true);
                            if (list[p].displayName === "Repeat Edge Pixels") list[p].setValue(true, true);
                        }
                    }
                    if (comp.displayName === "Motion") {
                        list = comp.properties;
                        for (p = 0; p < list.numItems; p++) {
                            if (list[p].displayName === "Scale") list[p].setValue(scalePercent, true);
                        }
                    }
                }
            }
            if (!blurComponentFound) {
                throw new Error("Gaussian Blur was not present after Premiere reported that it was attached.");
            }
        }
        LE__commitBatch(batch);
        return LE__ok({ clips: selectedClips.length, scalePercent: Math.round(lastScale) });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("Blurify: " + e.toString() + (batch && batch.actions.length ? " — partial changes were made; press Undo to revert them." : ""));
    }
}

// ---------------------------------------------------------------------------
// LE_sync — move selected video clips onto selected audio clips (1:1 by time
// order), trim video to audio duration, delete surplus video clips.
// ---------------------------------------------------------------------------
function LE_sync() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");

        var videoRefs = LE__selectedVideoClips(seq);
        var audioRefs = LE__selectedAudioClips(seq);
        if (videoRefs.length === 0) return LE__err("No video clips selected.");
        if (audioRefs.length === 0) return LE__err("No audio clips selected. Select the audio clips you want to sync to.");

        var loopCount = Math.min(videoRefs.length, audioRefs.length);
        var batch = LE__newBatch("Sync");
        var z;

        // Journal moves (old geometry + where each clip will land).
        for (z = 0; z < loopCount; z++) {
            var vr = videoRefs[z];
            batch.actions.push({
                type: "clipMoved",
                trackIndex: vr.trackIndex,
                oldStart: vr.clip.start.seconds,
                oldEnd: vr.clip.end.seconds,
                oldIn: vr.clip.inPoint.seconds,
                oldOut: vr.clip.outPoint.seconds,
                newStart: audioRefs[z].clip.start.seconds
            });
        }
        // Journal deletions of surplus video clips (with everything needed to re-insert).
        for (z = loopCount; z < videoRefs.length; z++) {
            var xr = videoRefs[z];
            batch.actions.push({
                type: "clipRemoved",
                trackIndex: xr.trackIndex,
                projectItem: xr.clip.projectItem,
                start: xr.clip.start.seconds,
                end: xr.clip.end.seconds,
                inPoint: xr.clip.inPoint.seconds,
                outPoint: xr.clip.outPoint.seconds,
                opacityProps: LE__getOpacityProps(xr.clip)
            });
        }
        LE__commitBatch(batch);

        // 1. Park clips in a safe zone past the sequence end to avoid collisions.
        var safeZoneStart = LE__sequenceEnd(seq) + 300;
        for (z = 0; z < loopCount; z++) {
            var vc = videoRefs[z].clip;
            var ac = audioRefs[z].clip;
            vc.start = LE__time(safeZoneStart + z * 600);
            var duration = ac.end.seconds - ac.start.seconds;
            vc.outPoint = LE__time(vc.inPoint.seconds + duration);
            vc.end = LE__time(vc.start.seconds + duration);
        }
        // 2. Land each video clip on its audio clip.
        for (z = 0; z < loopCount; z++) {
            var vc2 = videoRefs[z].clip;
            var ac2 = audioRefs[z].clip;
            var duration2 = ac2.end.seconds - ac2.start.seconds;
            vc2.start = LE__time(ac2.start.seconds);
            vc2.end = LE__time(ac2.start.seconds + duration2);
        }
        // 3. Delete surplus video clips.
        for (z = loopCount; z < videoRefs.length; z++) {
            videoRefs[z].clip.remove(false, false);
        }
        return LE__ok({ synced: loopCount, deleted: videoRefs.length - loopCount });
    } catch (e) {
        return LE__err("Sync: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_loopify — repeat the selected clip until the sequence end.
// ---------------------------------------------------------------------------
function LE_loopify() {
    var batch = null;
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");

        var refs = LE__selectedVideoClips(seq);
        if (refs.length === 0) return LE__err("Select a clip to Loopify.");
        var selectedClip = refs[0].clip;
        var trackIndex = refs[0].trackIndex;
        var videoTrack = seq.videoTracks[trackIndex];

        var projectEnd = LE__sequenceEnd(seq);
        var clipDuration = selectedClip.end.seconds - selectedClip.start.seconds;
        if (clipDuration <= 0) return LE__err("Selected clip has no duration.");

        var currentPos = selectedClip.end.seconds;
        var projectItem = selectedClip.projectItem;
        var originalIn = selectedClip.inPoint.seconds;
        var sourceOpacityProps = LE__getOpacityProps(selectedClip);

        batch = LE__newBatch("Loopify");
        var copies = 0;

        while (currentPos < projectEnd - LE_EPS) {
            // Video-only placement so looping an A/V clip can't stack audio.
            var placeDur = Math.min(clipDuration, projectEnd - currentPos);
            var newClip = LE__overwriteVideoOnly(seq, trackIndex, projectItem, currentPos, originalIn, placeDur);
            if (newClip) {
                LE__setOpacityProps(newClip, sourceOpacityProps);
                batch.actions.push({ type: "clipAdded", mediaType: "video", trackIndex: trackIndex, start: currentPos });
                copies++;
                currentPos = newClip.end.seconds;
            } else {
                currentPos += clipDuration;
            }
        }
        LE__commitBatch(batch);
        return LE__ok({ copies: copies });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("Loopify: " + e.toString() + (batch && batch.actions.length ? " — partial changes were made; press Undo to revert them." : ""));
    }
}

// ---------------------------------------------------------------------------
// LE_inspectClip — debug: dump every component + parameter on the first
// selected video clip so effect application can be compared against a
// manually-applied preset. Used to reverse-engineer plugin param semantics.
// ---------------------------------------------------------------------------
function LE_inspectClip() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var refs = LE__selectedVideoClips(seq);
        if (refs.length === 0) return LE__err("Select a clip to inspect.");
        var clip = refs[0].clip;

        var dump = {
            clipName: String(clip.name),
            trackIndex: refs[0].trackIndex,
            start: clip.start.seconds,
            end: clip.end.seconds,
            inPoint: clip.inPoint.seconds,
            outPoint: clip.outPoint.seconds,
            components: []
        };
        var components = clip.components;
        for (var c = 0; c < components.numItems; c++) {
            var comp = components[c];
            var compDump = {
                displayName: String(comp.displayName),
                matchName: null,
                properties: []
            };
            try { compDump.matchName = String(comp.matchName); } catch (e0) { }
            var list = comp.properties;
            for (var p = 0; p < list.numItems; p++) {
                var prop = list[p];
                var pd = { i: p, name: String(prop.displayName), value: null, timeVarying: null, keys: null };
                try { pd.timeVarying = prop.isTimeVarying(); } catch (e1) { }
                try { pd.value = prop.getValue(); } catch (e2) { pd.value = "<unreadable>"; }
                if (pd.timeVarying) {
                    try {
                        var keys = prop.getKeys();
                        if (keys) {
                            pd.keys = [];
                            for (var k = 0; k < keys.length; k++) {
                                var kt = keys[k];
                                var ksec = (kt && kt.seconds !== undefined) ? kt.seconds : kt;
                                var kv = null;
                                try { kv = prop.getValueAtKey(kt); } catch (e3) { }
                                pd.keys.push({ t: ksec, v: kv });
                            }
                        }
                    } catch (e4) { pd.keys = "<unreadable>"; }
                }
                compDump.properties.push(pd);
            }
            dump.components.push(compDump);
        }
        return LE__ok(dump);
    } catch (e) {
        return LE__err("Inspect error: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_listTransitions — debug: dump every installed video transition name.
// ---------------------------------------------------------------------------
function LE_listTransitions() {
    try {
        app.enableQE();
        var names = LE__listVideoTransitions(null);
        return LE__ok({ count: names.length, names: names });
    } catch (e) {
        return LE__err("listTransitions: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_listAudioEffects — debug: dump every installed AUDIO effect name so the
// narration-cleanup apply path can target De-esser / Vocal Enhancer / etc.
// by their exact registered names.
// ---------------------------------------------------------------------------
function LE_listAudioEffects() {
    try {
        app.enableQE();
        var names = LE__listAudioEffects(null);
        return LE__ok({ count: names.length, names: names });
    } catch (e) {
        return LE__err("listAudioEffects: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_inspectAudioClip — debug: dump the components + parameters of the
// selected AUDIO clip (add an effect to it in Premiere first). Reveals the
// real parameter names/indices for each audio effect so we can set values or
// validate a saved .prfpset preset. Mirror of LE_inspectClip for audio.
// ---------------------------------------------------------------------------
function LE_inspectAudioClip() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var refs = LE__selectedAudioClips(seq);
        if (refs.length === 0) return LE__err("Select an audio clip to inspect (add the effect to it in Premiere first).");
        var clip = refs[0].clip;

        var dump = {
            clipName: String(clip.name),
            trackIndex: refs[0].trackIndex,
            mediaType: "audio",
            start: clip.start.seconds,
            end: clip.end.seconds,
            components: []
        };
        var components = clip.components;
        if (components) {
            for (var c = 0; c < components.numItems; c++) {
                var comp = components[c];
                var compDump = { displayName: String(comp.displayName), matchName: null, properties: [] };
                try { compDump.matchName = String(comp.matchName); } catch (e0) { }
                var list = comp.properties;
                if (list) {
                    for (var p = 0; p < list.numItems; p++) {
                        var prop = list[p];
                        var pd = { i: p, name: String(prop.displayName), value: null };
                        try { pd.value = prop.getValue(); } catch (e2) { pd.value = "<unreadable>"; }
                        compDump.properties.push(pd);
                    }
                }
                dump.components.push(compDump);
            }
        }
        return LE__ok(dump);
    } catch (e) {
        return LE__err("inspectAudioClip: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_probe — debug: reflect over QE transition objects and duration prefs so
// transition duration + removal can be implemented against real APIs.
// Select a clip that HAS a transition before running.
// ---------------------------------------------------------------------------
function LE__reflectDump(obj) {
    var d = { properties: [], methods: [] };
    try {
        var props = obj.reflect.properties;
        for (var i = 0; i < props.length; i++) {
            var nm = String(props[i].name);
            var val = "<unread>";
            try { val = String(obj[nm]).slice(0, 80); } catch (e1) { }
            d.properties.push(nm + " = " + val);
        }
    } catch (e2) { d.properties = "<no reflect>"; }
    try {
        var meths = obj.reflect.methods;
        for (var m = 0; m < meths.length; m++) d.methods.push(String(meths[m].name));
    } catch (e3) { d.methods = "<no reflect>"; }
    return d;
}

function LE_probe() {
    try {
        app.enableQE();
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var refs = LE__selectedVideoClips(seq);
        if (refs.length === 0) return LE__err("Select the clip that has the transitions first.");
        var clip = refs[0].clip;
        var trackIndex = refs[0].trackIndex;
        var qeSeq = qe.project.getActiveSequence();
        var qeTrack = qeSeq ? qeSeq.getVideoTrackAt(trackIndex) : null;
        if (!qeTrack) return LE__err("QE track not found.");

        var out = {
            clipStart: clip.start.seconds,
            clipEnd: clip.end.seconds,
            numTransitions: qeTrack.numTransitions,
            transitions: [],
            qeTimeReflect: null,
            experiment: null
        };

        // Enumerate EVERY entry in the transition list with real values.
        var i;
        for (i = 0; i < qeTrack.numTransitions; i++) {
            var t = null;
            try { t = qeTrack.getTransitionAt(i); } catch (e0) { }
            if (!t) { out.transitions.push({ i: i, missing: true }); continue; }
            var rec = { i: i };
            try { rec.type = String(t.type); } catch (e1) { rec.type = "<err>"; }
            try { rec.name = String(t.name); } catch (e2) { }
            try { rec.duration = String(t.duration); } catch (e3) { }
            rec.startSecs = LE__qeTimeSecs(t.start);
            rec.endSecs = LE__qeTimeSecs(t.end);
            if (!out.qeTimeReflect) {
                try { out.qeTimeReflect = LE__reflectDump(t.start); } catch (e4) { }
            }
            out.transitions.push(rec);
        }

        // Live experiment: find the transition ending at the clip tail and try
        // to move its start edge to (end - 0.3s) with each argument format.
        var targetIdx = -1;
        for (i = 0; i < out.transitions.length; i++) {
            var r = out.transitions[i];
            if (!r.missing && Math.abs(r.endSecs - clip.end.seconds) < 0.2 && (r.endSecs - r.startSecs) > 0.01) {
                targetIdx = i;
                break;
            }
        }
        if (targetIdx !== -1) {
            var exp = { positional: [], percent: [], addCombos: [], finalState: null };
            var wantDur = 0.3;

            function tailT() { return LE__findTransitionItem(trackIndex, clip.end.seconds, "end"); }
            function tailSpan() {
                var t = tailT();
                if (!t) return null;
                return { start: LE__qeTimeSecs(t.start), end: LE__qeTimeSecs(t.end), dur: LE__qeTimeSecs(t.end) - LE__qeTimeSecs(t.start) };
            }

            var span0 = tailSpan();
            var desired = clip.end.seconds - wantDur;
            var dTicks = String(Math.round(desired * LE_TICKS_PER_SECOND));
            var eTicks = String(Math.round(clip.end.seconds * LE_TICKS_PER_SECOND));

            // --- paired-time-argument guesses on the existing transition ---
            var posTries = [
                { label: "setStartPosition(startTicks,endTicks)", fn: "setStartPosition", args: [dTicks, eTicks] },
                { label: "setStartPosition(startSecs,endSecs)", fn: "setStartPosition", args: [desired, clip.end.seconds] },
                { label: "setStartPosition(tc,tc)", fn: "setStartPosition", args: [LE__secsToTimecode(desired), LE__secsToTimecode(clip.end.seconds)] }
            ];
            var i2, t3, rec;
            for (i2 = 0; i2 < posTries.length; i2++) {
                t3 = tailT();
                if (!t3) break;
                rec = { label: posTries[i2].label, err: null };
                try { t3[posTries[i2].fn].apply(t3, posTries[i2].args); } catch (eP) { rec.err = String(eP); }
                rec.after = tailSpan();
                rec.success = rec.after && Math.abs(rec.after.dur - wantDur) < 0.07;
                exp.positional.push(rec);
                if (rec.success) break;
            }

            // --- setStartPercent probes (semantics unknown; watch what moves) ---
            if (!(exp.positional.length && exp.positional[exp.positional.length - 1].success)) {
                var pctTries = [[50], [50, 0], ["50"]];
                for (i2 = 0; i2 < pctTries.length; i2++) {
                    t3 = tailT();
                    if (!t3) break;
                    rec = { label: "setStartPercent(" + pctTries[i2].join(",") + ")", err: null };
                    try { t3.setStartPercent.apply(t3, pctTries[i2]); } catch (eQ) { rec.err = String(eQ); }
                    rec.after = tailSpan();
                    rec.changed = rec.after && span0 && Math.abs(rec.after.dur - span0.dur) > 0.02;
                    exp.percent.push(rec);
                    if (rec.changed) break;
                }
            }

            // --- re-add with duration arguments ---
            var already = tailSpan();
            var haveIt = already && Math.abs(already.dur - wantDur) < 0.07;
            if (!haveIt) {
                var qeClip2 = LE__qeClipAt(trackIndex, clip.start.seconds);
                var foldTrans = LE__findTransition("Fold Motion");
                var tk03 = String(Math.round(wantDur * LE_TICKS_PER_SECOND));
                var tc03 = LE__secsToTimecode(wantDur);
                var combos = [
                    { label: "(t,false,ticks)", args: [foldTrans, false, tk03] },
                    { label: "(t,false,tc)", args: [foldTrans, false, tc03] },
                    { label: "(t,false,secs)", args: [foldTrans, false, wantDur] },
                    { label: "(t,false,ticks,ticks)", args: [foldTrans, false, tk03, tk03] },
                    { label: "(t,false,tc,tc)", args: [foldTrans, false, tc03, tc03] },
                    { label: "(t,false,ticks,'0')", args: [foldTrans, false, tk03, "0"] },
                    { label: "(t,false,secs,secs,0,false,false)", args: [foldTrans, false, wantDur, wantDur, 0, false, false] }
                ];
                if (qeClip2 && foldTrans) {
                    for (i2 = 0; i2 < combos.length; i2++) {
                        // Clear whatever tail transition currently exists.
                        var existing = tailT();
                        if (existing) { try { existing.remove(); } catch (eR) { } }
                        rec = { label: combos[i2].label, err: null };
                        try { qeClip2.addTransition.apply(qeClip2, combos[i2].args); } catch (eB) { rec.err = String(eB); }
                        rec.after = tailSpan();
                        rec.success = rec.after && Math.abs(rec.after.dur - wantDur) < 0.07;
                        exp.addCombos.push(rec);
                        if (rec.success) break;
                    }
                    // Leave the timeline sane: if nothing stuck, restore a default add.
                    if (!tailT()) { try { qeClip2.addTransition(foldTrans, false); } catch (eC) { } }
                }
            }
            exp.finalState = tailSpan();
            out.experiment = exp;
        }
        return LE__ok(out);
    } catch (e) {
        return LE__err("Probe error: " + e.toString());
    }
}

// ===========================================================================
// CURVE ENGINE (Zoomify / Punch-in) — ported from CurvePilot (MIT, blessed).
//
// The whole "Smoothify" trick is: sample an easing curve into many small
// keyframes tracing a cubic bezier, so Premiere's own linear interpolation
// between the dense samples reproduces the curve. We do the same here on the
// Motion > Scale property (and Position for Shift).
//
// A curve is {cp1:{x,y}, cp2:{x,y}} — the two control points of a cubic bezier
// whose endpoints are implicitly (0,0) and (1,1). evaluateBezier(curve, x)
// returns the eased y (progress 0..1) for a normalized time x (0..1).
// ---------------------------------------------------------------------------
function LE__clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function LE__cubicCoord(t, a1, a2) {
    var u = 1 - t;
    return 3 * u * u * t * a1 + 3 * u * t * t * a2 + t * t * t;
}

function LE__cubicDeriv(t, a1, a2) {
    return 3 * (1 - t) * (1 - t) * a1 + 6 * (1 - t) * t * (a2 - a1) + 3 * t * t * (1 - a2);
}

// Solve for the bezier parameter t that yields x-coordinate x (Newton-Raphson,
// falling back to bisection — CurvePilot's solveCurveTForX).
function LE__solveTForX(x, curve) {
    var safeX = LE__clamp(x, 0, 1);
    var t = safeX;
    var i;
    for (i = 0; i < 8; i++) {
        var cx = LE__cubicCoord(t, curve.cp1.x, curve.cp2.x) - safeX;
        var slope = LE__cubicDeriv(t, curve.cp1.x, curve.cp2.x);
        if (Math.abs(cx) < 1e-6) return t;
        if (Math.abs(slope) < 1e-6) break;
        t -= cx / slope;
    }
    var lower = 0, upper = 1;
    t = safeX;
    for (i = 0; i < 12; i++) {
        var cx2 = LE__cubicCoord(t, curve.cp1.x, curve.cp2.x);
        if (Math.abs(cx2 - safeX) < 1e-6) return t;
        if (cx2 < safeX) lower = t; else upper = t;
        t = (lower + upper) / 2;
    }
    return t;
}

function LE__sanitizeCurve(curve) {
    var c = curve || {};
    var cp1 = c.cp1 || { x: 0.42, y: 0 };
    var cp2 = c.cp2 || { x: 0.58, y: 1 };
    function ax(v, fb, lo, hi) { var n = Number(v); return isFinite(n) ? LE__clamp(n, lo, hi) : fb; }
    return {
        cp1: { x: ax(cp1.x, 0.42, 0, 1), y: ax(cp1.y, 0.0, -0.35, 1.35) },
        cp2: { x: ax(cp2.x, 0.58, 0, 1), y: ax(cp2.y, 1.0, -0.35, 1.35) }
    };
}

function LE__evaluateBezier(curve, x) {
    var safe = LE__sanitizeCurve(curve);
    var t = LE__solveTForX(x, safe);
    return LE__cubicCoord(t, safe.cp1.y, safe.cp2.y);
}

function LE__lerp(a, b, amt) { return a + (b - a) * amt; }

// Find a property (by display name) inside the clip's Motion component.
function LE__motionProp(clip, propName) {
    var comps = clip.components;
    if (!comps) return null;
    for (var i = 0; i < comps.numItems; i++) {
        var comp = comps[i];
        var mn = "";
        try { mn = String(comp.matchName).toLowerCase(); } catch (e) { }
        var dn = String(comp.displayName);
        if (mn.indexOf("motion") !== -1 || dn === "Motion") {
            var list = comp.properties;
            for (var j = 0; j < list.numItems; j++) {
                if (String(list[j].displayName) === propName) return list[j];
            }
        }
    }
    return null;
}

// Write a dense set of Scale keyframes across [startSec, endSec] tracing curve,
// interpolating Scale from fromVal to toVal. Journals enough to fully reverse.
// Returns the number of keyframes written.
function LE__keyframeScale(clipRef, startSec, endSec, fromVal, toVal, curve, samples, batch) {
    var prop = LE__motionProp(clipRef.clip, "Scale");
    if (!prop) throw new Error("Motion > Scale not found on the selected clip.");
    if (samples < 2) samples = 2;

    // Capture prior state so undo can restore an un-keyframed clip exactly.
    var wasTimeVarying = false;
    try { wasTimeVarying = prop.isTimeVarying(); } catch (e0) { }
    var originalValue = null;
    try { originalValue = prop.getValue(); } catch (e1) { }
    if (wasTimeVarying) {
        // Refuse rather than silently trample an existing animation.
        throw new Error("Scale is already keyframed on this clip — remove those keyframes first (Zoomify won't overwrite existing animation).");
    }

    try { prop.setTimeVarying(true); } catch (e2) {
        throw new Error("This clip's Scale can't be keyframed (setTimeVarying failed).");
    }

    // FIELD-TESTED FIX: component keyframe times are CLIP time (relative to
    // the clip's inPoint), NOT sequence time. Passing sequence seconds put
    // every key past the clip's media end — Premiere collapsed them into what
    // looked like a single static keyframe (the bug the owner reported).
    var clipStartSeq = clipRef.clip.start.seconds;
    var inPointSec = clipRef.clip.inPoint.seconds;
    function toClipTime(seqSec) { return inPointSec + (seqSec - clipStartSeq); }

    var span = endSec - startSec;
    var i;
    for (i = 0; i < samples; i++) {
        var nx = (samples === 1) ? 0 : (i / (samples - 1));
        var progress = LE__evaluateBezier(curve, nx);
        var value = LE__lerp(fromVal, toVal, progress);
        var atSec = toClipTime(startSec + span * nx);
        var kt = LE__time(atSec < 0 ? 0 : atSec);
        try { prop.addKey(kt); } catch (eK) { }
        try { prop.setValueAtKey(kt, value, true); } catch (eV) { }
    }
    batch.actions.push({
        type: "keyframesAdded",
        trackIndex: clipRef.trackIndex,
        clipStart: clipStartSeq,
        propName: "Scale",
        // journal CLIP-time bounds so undo's removeKeyRange targets the keys
        startSec: toClipTime(startSec),
        endSec: toClipTime(endSec),
        wasTimeVarying: wasTimeVarying,
        originalValue: originalValue
    });
    return samples;
}

function LE__undoKeyframesAdded(seq, a, failures) {
    var clip = LE__clipAt(seq.videoTracks, a.trackIndex, a.clipStart);
    if (!clip) {
        failures.push("Undo: clip for the Zoomify keyframes at " + a.clipStart.toFixed(2) +
            "s on V" + (a.trackIndex + 1) + " was not found (moved?).");
        return;
    }
    var prop = LE__motionProp(clip, a.propName || "Scale");
    if (!prop) {
        failures.push("Undo: Motion > " + a.propName + " not found to clear Zoomify keyframes.");
        return;
    }
    try {
        // Clear the keyframes we added across the span, then (if the clip had no
        // animation before) drop back to a static value.
        prop.removeKeyRange(LE__time(a.startSec), LE__time(a.endSec + LE_EPS), true);
    } catch (e1) { }
    if (!a.wasTimeVarying) {
        try { prop.setTimeVarying(false); } catch (e2) { }
        if (a.originalValue !== null && a.originalValue !== undefined) {
            try { prop.setValue(a.originalValue, true); } catch (e3) { }
        }
    }
}

// ---------------------------------------------------------------------------
// LE_zoomify — curve-driven smooth zoom on the selected clip(s).
// payload: {direction:"in"|"out", zoomAmount, durationSec, spanMode:"clip"|"duration",
//           samples, curve:{cp1,cp2}}
// ---------------------------------------------------------------------------
function LE_zoomify(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json) || {};
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        var selected = LE__selectedVideoClips(seq);
        if (selected.length === 0) return LE__err("Select at least one video clip to Zoomify.");
        app.enableQE();

        var zoomAmount = (args.zoomAmount !== undefined) ? args.zoomAmount : 130;
        var samples = (args.samples !== undefined) ? Math.round(args.samples) : 24;
        var direction = args.direction || "in";
        var spanMode = args.spanMode || "clip";
        var durationSec = (args.durationSec !== undefined) ? args.durationSec : 1.0;
        var curve = args.curve || { cp1: { x: 0.42, y: 0 }, cp2: { x: 0.58, y: 1 } };

        batch = LE__newBatch("Zoomify");
        var keysTotal = 0;

        for (var c = 0; c < selected.length; c++) {
            var clipRef = selected[c];
            var clip = clipRef.clip;
            var clipStart = clip.start.seconds;
            var clipEnd = clip.end.seconds;

            var startSec = clipStart;
            var endSec = clipEnd;
            if (spanMode === "duration") {
                endSec = Math.min(clipEnd, clipStart + durationSec);
            }
            if (endSec - startSec < 0.02) {
                throw new Error("Zoom span is too short on the clip at " + clipStart.toFixed(2) + "s.");
            }

            // Base scale = the clip's current Scale; zoom relative to it so
            // clips that are already scaled (e.g. Blurified) still animate sanely.
            var prop = LE__motionProp(clip, "Scale");
            var baseScale = 100;
            if (prop) { try { baseScale = Number(prop.getValue()); } catch (e) { } }
            if (!isFinite(baseScale) || baseScale <= 0) baseScale = 100;

            var target = baseScale * (zoomAmount / 100);
            var fromVal, toVal;
            if (direction === "out") { fromVal = target; toVal = baseScale; }
            else { fromVal = baseScale; toVal = target; }

            keysTotal += LE__keyframeScale(clipRef, startSec, endSec, fromVal, toVal, curve, samples, batch);
        }
        LE__commitBatch(batch);
        return LE__ok({ clips: selected.length, keyframes: keysTotal });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("Zoomify: " + e.toString() + (batch && batch.actions.length ? " — partial changes were made; press Undo to revert them." : ""));
    }
}

// ---------------------------------------------------------------------------
// LE_punchin — razor the clip under the playhead, then scale the downstream
// piece (statically, or with a fast Zoomify curve).
// payload: {scalePercent, useCurve, durationSec, samples, curve}
//
// NOTE: the razor cut itself is performed via QE and is NOT auto-undoable by
// our journal — LE_undo reverses the scale keyframes and reports that the cut
// must be removed with Premiere's own Undo (Ctrl+Z) if unwanted. We never
// silently half-undo, so this is stated back to the panel.
// ---------------------------------------------------------------------------
function LE_punchin(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json) || {};
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        app.enableQE();

        var playhead = seq.getPlayerPosition();
        var playSec = playhead ? playhead.seconds : 0;

        // Find the selected video clip that the playhead sits inside.
        var selected = LE__selectedVideoClips(seq);
        var targetRef = null;
        for (var i = 0; i < selected.length; i++) {
            var cl = selected[i].clip;
            if (playSec > cl.start.seconds + LE_EPS && playSec < cl.end.seconds - LE_EPS) {
                targetRef = selected[i];
                break;
            }
        }
        if (!targetRef) return LE__err("Put the playhead inside the selected clip you want to punch into.");

        // Razor at the playhead via QE, then re-select the downstream piece.
        var qeClip = LE__qeClipAt(targetRef.trackIndex, targetRef.clip.start.seconds);
        if (!qeClip) return LE__err("Could not locate the clip (QE) to razor.");
        var razored = false;
        try { qeClip.razor(LE__secsToTimecode(playSec)); razored = true; } catch (eR1) { }
        if (!razored) { try { qeClip.razor(String(Math.round(playSec * LE_TICKS_PER_SECOND))); razored = true; } catch (eR2) { } }
        if (!razored) return LE__err("Razor failed — this Premiere build may expose qeClip.razor differently (run Probe).");

        // The downstream piece now starts at the playhead.
        var downClip = LE__clipNear(seq.videoTracks, targetRef.trackIndex, playSec, 0.25);
        if (!downClip) return LE__err("Razor succeeded but the downstream clip could not be located.");
        var downRef = { clip: downClip, trackIndex: targetRef.trackIndex };

        var scalePercent = (args.scalePercent !== undefined) ? args.scalePercent : 112;
        batch = LE__newBatch("Punch-in");

        var prop = LE__motionProp(downClip, "Scale");
        var baseScale = 100;
        if (prop) { try { baseScale = Number(prop.getValue()); } catch (e) { } }
        if (!isFinite(baseScale) || baseScale <= 0) baseScale = 100;
        var target = baseScale * (scalePercent / 100);

        var keys = 0;
        if (args.useCurve) {
            var dur = (args.durationSec !== undefined) ? args.durationSec : 0.35;
            var samples = (args.samples !== undefined) ? Math.round(args.samples) : 14;
            var curve = args.curve || { cp1: { x: 0.18, y: 0.9 }, cp2: { x: 0.30, y: 1 } };
            var endSec = Math.min(downClip.end.seconds, downClip.start.seconds + dur);
            keys = LE__keyframeScale(downRef, downClip.start.seconds, endSec, baseScale, target, curve, samples, batch);
        } else if (prop) {
            try { prop.setValue(target, true); } catch (eS) { }
        }
        LE__commitBatch(batch);
        return LE__ok({ cutAt: playSec, scalePercent: scalePercent, keyframes: keys, cutIsManualUndo: true });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("Punch-in: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_shift — nudge/snap the selected clip's Motion Position.
// Motion Position is a [x,y] point in sequence pixels (center = seqW/2,seqH/2).
// payload: {mode:"nudgeLeft"|"nudgeRight"|"center"|"left"|"right",
//           nudgePx, marginPct, xOffsetComp}
//
// Caveat (from the brief): full-frame mascot PNGs with the subject floating in
// transparent padding break naive edge snapping. left/right snap the FRAME edge
// to the margin; xOffsetComp is the per-asset escape hatch. Cropping the asset
// is the real fix (see README).
// ---------------------------------------------------------------------------
function LE_shift(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json) || {};
        var mode = args.mode || "center";
        var nudgePx = (args.nudgePx !== undefined) ? args.nudgePx : 50;
        var marginPct = (args.marginPct !== undefined) ? args.marginPct : 4;
        var xOff = (args.xOffsetComp !== undefined) ? args.xOffsetComp : 0;

        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        var selected = LE__selectedVideoClips(seq);
        if (selected.length === 0) return LE__err("Select the clip(s) to shift.");

        var seqW = seq.frameSizeHorizontal;
        var seqH = seq.frameSizeVertical;
        var centerX = seqW / 2;
        var centerY = seqH / 2;

        batch = LE__newBatch("Shift");
        var moved = 0;

        for (var c = 0; c < selected.length; c++) {
            var clip = selected[c].clip;
            var prop = LE__motionProp(clip, "Position");
            if (!prop) continue;
            var cur = null;
            try { cur = prop.getValue(); } catch (e) { }
            var curX = (cur && cur.length >= 2) ? Number(cur[0]) : centerX;
            var curY = (cur && cur.length >= 2) ? Number(cur[1]) : centerY;

            var newX = curX;
            if (mode === "nudgeLeft") newX = curX - nudgePx;
            else if (mode === "nudgeRight") newX = curX + nudgePx;
            else if (mode === "center") newX = centerX + xOff;
            else if (mode === "left") newX = seqW * (marginPct / 100) + (seqW / 2) + xOff;
            else if (mode === "right") newX = seqW - seqW * (marginPct / 100) - (seqW / 2) + xOff;

            batch.actions.push({
                type: "positionSet",
                trackIndex: selected[c].trackIndex,
                clipStart: clip.start.seconds,
                oldValue: (cur && cur.length >= 2) ? [curX, curY] : null
            });
            try { prop.setValue([newX, curY], true); moved++; } catch (eS) { }
        }
        LE__commitBatch(batch);
        if (moved === 0) return LE__err("No clip had a settable Motion > Position (nothing shifted).");
        return LE__ok({ clips: moved, mode: mode });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("Shift: " + e.toString());
    }
}

function LE__undoPositionSet(seq, a, failures) {
    if (!a.oldValue) return; // nothing captured; nothing to restore
    var clip = LE__clipAt(seq.videoTracks, a.trackIndex, a.clipStart);
    if (!clip) {
        failures.push("Undo: clip for the Shift at " + a.clipStart.toFixed(2) +
            "s on V" + (a.trackIndex + 1) + " was not found (moved?).");
        return;
    }
    var prop = LE__motionProp(clip, "Position");
    if (!prop) { failures.push("Undo: Motion > Position not found to restore Shift."); return; }
    try { prop.setValue(a.oldValue, true); } catch (e) {
        failures.push("Undo: could not restore Position: " + e.toString());
    }
}

// ===========================================================================
// QC PASS — timeline-logic checks only (no vision, per the brief).
// Scans the active sequence and reports:
//   gap          — empty space between consecutive clips on the same video track
//   videoOffAudioOn / audioOffVideoOn — one half of a linked pair disabled
//   sliver       — clip shorter than minFragmentFrames (default 5)
//   offline      — clip whose media is offline
// payload: {addMarkers:bool, minFragmentFrames, minGapFrames}
// Markers (optional) are journaled as markerAdded so Undo can clear them.
// ---------------------------------------------------------------------------
function LE__seqFps(seq) {
    try { return LE_TICKS_PER_SECOND / parseFloat(String(seq.timebase)); } catch (e) { return 30; }
}

function LE__undoMarkerAdded(seq, a, failures) {
    var markers = seq.markers;
    if (!markers) { failures.push("Undo: sequence markers API unavailable."); return; }
    var m = markers.getFirstMarker();
    while (m) {
        if (Math.abs(m.start.seconds - a.start) < LE_EPS &&
            String(m.name).indexOf("LE ") === 0) {
            try { markers.deleteMarker(m); } catch (e) {
                failures.push("Undo: could not delete QC marker at " + a.start.toFixed(2) + "s: " + e.toString());
            }
            return;
        }
        m = markers.getNextMarker(m);
    }
    failures.push("Undo: QC marker at " + a.start.toFixed(2) + "s not found (deleted already?).");
}

function LE_qcPass(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json) || {};
        var addMarkers = !!args.addMarkers;
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        var fps = LE__seqFps(seq);
        var minFragSec = ((args.minFragmentFrames !== undefined) ? args.minFragmentFrames : 5) / fps;
        var minGapSec = ((args.minGapFrames !== undefined) ? args.minGapFrames : 1) / fps;

        var issues = []; // {type, at, endAt?, track, detail}
        var t, c, clip, tr;

        // --- per-video-track scan: gaps, slivers, offline, disabled-video ---
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            tr = seq.videoTracks[t];
            var prevEnd = null;
            // clips[] is timeline-ordered, but sort defensively by start.
            var ordered = [];
            for (c = 0; c < tr.clips.numItems; c++) ordered.push(tr.clips[c]);
            ordered.sort(function (a, b) { return a.start.seconds - b.start.seconds; });
            for (c = 0; c < ordered.length; c++) {
                clip = ordered[c];
                var dur = clip.end.seconds - clip.start.seconds;
                if (prevEnd !== null && clip.start.seconds - prevEnd > minGapSec + LE_EPS) {
                    issues.push({
                        type: "gap", at: prevEnd, endAt: clip.start.seconds, track: "V" + (t + 1),
                        detail: ((clip.start.seconds - prevEnd)).toFixed(2) + "s gap"
                    });
                }
                if (dur > 0 && dur < minFragSec - 1e-6) {
                    issues.push({
                        type: "sliver", at: clip.start.seconds, track: "V" + (t + 1),
                        detail: "'" + String(clip.name) + "' is " + Math.round(dur * fps) + " frame(s)"
                    });
                }
                var offline = false;
                try { offline = clip.projectItem && clip.projectItem.isOffline(); } catch (eOff) { }
                if (offline) {
                    issues.push({
                        type: "offline", at: clip.start.seconds, track: "V" + (t + 1),
                        detail: "'" + String(clip.name) + "' media offline"
                    });
                }
                prevEnd = clip.end.seconds;
            }
        }

        // --- audio tracks: slivers + offline (gaps in audio are normal) ---
        for (t = 0; t < seq.audioTracks.numTracks; t++) {
            tr = seq.audioTracks[t];
            for (c = 0; c < tr.clips.numItems; c++) {
                clip = tr.clips[c];
                var adur = clip.end.seconds - clip.start.seconds;
                if (adur > 0 && adur < minFragSec - 1e-6) {
                    issues.push({
                        type: "sliver", at: clip.start.seconds, track: "A" + (t + 1),
                        detail: "'" + String(clip.name) + "' is " + Math.round(adur * fps) + " frame(s)"
                    });
                }
                var aOffline = false;
                try { aOffline = clip.projectItem && clip.projectItem.isOffline(); } catch (eOff2) { }
                if (aOffline) {
                    issues.push({
                        type: "offline", at: clip.start.seconds, track: "A" + (t + 1),
                        detail: "'" + String(clip.name) + "' media offline"
                    });
                }
            }
        }

        // --- disabled half of linked A/V pairs ---
        // Premiere links by shared projectItem + overlapping time. For each video
        // clip, look for an audio clip from the same source at the same time and
        // compare .disabled flags.
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            tr = seq.videoTracks[t];
            for (c = 0; c < tr.clips.numItems; c++) {
                clip = tr.clips[c];
                var vDisabled = false;
                try { vDisabled = clip.disabled === true; } catch (eD) { }
                var vPath = null;
                try { vPath = clip.projectItem ? String(clip.projectItem.nodeId) : null; } catch (eN) { }
                if (vPath === null) continue;
                for (var at = 0; at < seq.audioTracks.numTracks; at++) {
                    var atr = seq.audioTracks[at];
                    for (var ac = 0; ac < atr.clips.numItems; ac++) {
                        var aclip = atr.clips[ac];
                        var aPath = null;
                        try { aPath = aclip.projectItem ? String(aclip.projectItem.nodeId) : null; } catch (eN2) { }
                        if (aPath !== vPath) continue;
                        // same source; require time overlap to call them a pair
                        if (aclip.start.seconds >= clip.end.seconds - LE_EPS ||
                            aclip.end.seconds <= clip.start.seconds + LE_EPS) continue;
                        var aDisabled = false;
                        try { aDisabled = aclip.disabled === true; } catch (eD2) { }
                        if (vDisabled && !aDisabled) {
                            issues.push({
                                type: "videoOffAudioOn", at: clip.start.seconds, track: "V" + (t + 1),
                                detail: "'" + String(clip.name) + "' video disabled but its audio on A" + (at + 1) + " is live"
                            });
                        } else if (!vDisabled && aDisabled) {
                            issues.push({
                                type: "audioOffVideoOn", at: aclip.start.seconds, track: "A" + (at + 1),
                                detail: "'" + String(aclip.name) + "' audio disabled but its video on V" + (t + 1) + " is live"
                            });
                        }
                    }
                }
            }
        }

        issues.sort(function (a, b) { return a.at - b.at; });

        // --- optional sequence markers at problem spots ---
        var markersAdded = 0;
        if (addMarkers && issues.length > 0) {
            batch = LE__newBatch("QC markers");
            for (var m = 0; m < issues.length; m++) {
                var iss = issues[m];
                try {
                    var mk = seq.markers.createMarker(iss.at);
                    mk.name = "LE QC: " + iss.type;
                    try { mk.comments = iss.detail + " (" + iss.track + ")"; } catch (eC) { }
                    batch.actions.push({ type: "markerAdded", start: iss.at });
                    markersAdded++;
                } catch (eM) { }
            }
            LE__commitBatch(batch);
        }

        return LE__ok({ issues: issues, count: issues.length, markersAdded: markersAdded });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("QC: " + e.toString());
    }
}

// ===========================================================================
// TIER 2 HOST PIECES — audio export, marker placement, range cutting.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Embedded WAV export preset (from clean-cut, MIT — https://github.com/livvaa/clean-cut).
// Written to a temp .epr at export time so users never have to save a preset
// manually. A user-supplied preset path still overrides it if configured.
// ---------------------------------------------------------------------------
var LE_WAV_EPR_XML =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<PremiereData Version="3">' +
  '	<StandardFilters Version="1">' +
  '		<DeinterlaceState>false</DeinterlaceState>' +
  '		<CropType>0</CropType>' +
  '		<CropRect>0,0,0,0</CropRect>' +
  '		<CropState>false</CropState>' +
  '	</StandardFilters>' +
  '	<DoEmulation>true</DoEmulation>' +
  '	<DoVideo>false</DoVideo>' +
  '	<DoAudio>true</DoAudio>' +
  '	<PresetID>f9d77413-d97c-457b-9640-72e9844e2cde</PresetID>' +
  '	<PostProcParamContainer ObjectRef="21"/>' +
  '	<FilterParamContainer ObjectRef="14"/>' +
  '	<ExportParamContainer ObjectRef="1"/>' +
  '	<ExporterFileType>1463899717</ExporterFileType>' +
  '	<ExporterClassID>1061109567</ExporterClassID>' +
  '	<ExporterName></ExporterName>' +
  '	<PresetName>($$$/AME/EncoderHost/Presets/f9d77413-d97c-457b-9640-72e9844e2cde/PresetName=WAV 48 kHz 16-bit)</PresetName>' +
  '	<FolderDisplayPath>System Presets/Audio Only</FolderDisplayPath>' +
  '	<ExporterParamContainer ObjectID="1" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="2"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="2" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamTargetBitrate>0</ParamTargetBitrate>' +
  '		<ParamTargetID>0</ParamTargetID>' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ExporterChildParams ObjectRef="3"/>' +
  '		<ParamName></ParamName>' +
  '		<ParamIdentifier>0</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>10</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="3" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="4"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="4" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ExporterChildParams ObjectRef="5"/>' +
  '		<ParamIdentifier>ADBEAudioTabGroup</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>8</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="5" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="6"/>' +
  '			<ParamContainerItem Index="1" ObjectRef="9"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="6" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ExporterChildParams ObjectRef="7"/>' +
  '		<ParamIdentifier>ADBEAudioCodecGroup</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>8</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="7" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="8"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="8" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamIdentifier>ADBEAudioCodec</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>true</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>2</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParam ObjectID="9" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ExporterChildParams ObjectRef="10"/>' +
  '		<ParamIdentifier>ADBEBasicAudioGroup</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>1</ParamOrdinalValue>' +
  '		<ParamType>8</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="10" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="11"/>' +
  '			<ParamContainerItem Index="1" ObjectRef="12"/>' +
  '			<ParamContainerItem Index="2" ObjectRef="13"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="11" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamIdentifier>ADBEAudioRatePerSecond</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>true</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>2</ParamType>' +
  '		<ParamValue>48000</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParam ObjectID="12" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamIdentifier>ADBEAudioNumChannels</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>true</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>1</ParamOrdinalValue>' +
  '		<ParamType>2</ParamType>' +
  '		<ParamValue>2</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParam ObjectID="13" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamIdentifier>ADBEAudioSampleType</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>true</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>2</ParamOrdinalValue>' +
  '		<ParamType>2</ParamType>' +
  '		<ParamValue>1</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="14" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="15"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="15" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamTargetBitrate>0</ParamTargetBitrate>' +
  '		<ParamTargetID>0</ParamTargetID>' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ExporterChildParams ObjectRef="16"/>' +
  '		<ParamName>Filters</ParamName>' +
  '		<ParamIdentifier>FiltersParamsMultiGroup</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>10</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="16" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="17"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="17" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ExporterChildParams ObjectRef="18"/>' +
  '		<ParamIdentifier>GuasianBlurFilterGroup</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>true</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>8</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="18" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="19"/>' +
  '			<ParamContainerItem Index="1" ObjectRef="20"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="19" ClassID="018cf63d-c58d-4d39-97df-36b6b2d6ef88" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamIdentifier>GuasianBlurFilterGroup_Blurriness</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>3</ParamType>' +
  '		<ParamValue>0.</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParam ObjectID="20" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamIdentifier>GuasianBlurFilterGroup_BlurDimension</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>1</ParamOrdinalValue>' +
  '		<ParamType>2</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '	<ExporterParamContainer ObjectID="21" ClassID="5c20a4a5-5e7c-4032-85b8-26ad4531fe7b" Version="1">' +
  '		<ContainedParamsVersion>1</ContainedParamsVersion>' +
  '		<ParamContainerItems Version="1">' +
  '			<ParamContainerItem Index="0" ObjectRef="22"/>' +
  '		</ParamContainerItems>' +
  '	</ExporterParamContainer>' +
  '	<ExporterParam ObjectID="22" ClassID="9f049ab7-d48f-43e9-a8ca-4d7f21233625" Version="1">' +
  '		<ParamTargetBitrate>0</ParamTargetBitrate>' +
  '		<ParamTargetID>0</ParamTargetID>' +
  '		<ParamAuxType></ParamAuxType>' +
  '		<ParamAuxValue></ParamAuxValue>' +
  '		<ParamName>Others</ParamName>' +
  '		<ParamIdentifier>PostEncodeHostMultiGroup</ParamIdentifier>' +
  '		<ParamConstrainedListIsOptional>false</ParamConstrainedListIsOptional>' +
  '		<IsFilePathString>false</IsFilePathString>' +
  '		<IsOptionalParamEnabled>false</IsOptionalParamEnabled>' +
  '		<IsOptionalParam>false</IsOptionalParam>' +
  '		<IsParamPairGroup>false</IsParamPairGroup>' +
  '		<ParamIsPassword>false</ParamIsPassword>' +
  '		<ParamIsMultiLine>false</ParamIsMultiLine>' +
  '		<ParamIsHidden>false</ParamIsHidden>' +
  '		<ParamIsDisabled>false</ParamIsDisabled>' +
  '		<ParamIsIndependant>false</ParamIsIndependant>' +
  '		<ParamIsSlider>false</ParamIsSlider>' +
  '		<ParamDontSerializeValue>false</ParamDontSerializeValue>' +
  '		<ParamOrdinalValue>0</ParamOrdinalValue>' +
  '		<ParamType>10</ParamType>' +
  '		<ParamValue>0</ParamValue>' +
  '	</ExporterParam>' +
  '</PremiereData>'


function LE__writeTempEpr() {
    var f = new File(Folder.temp.absoluteURI + "/lightning-edit-wav-" + (new Date()).getTime() + ".epr");
    if (!f.open("w")) return null;
    f.write(LE_WAV_EPR_XML);
    f.close();
    return f.exists ? f.fsName : null;
}

// LE_exportAudio — render the active sequence's audio to a WAV.
// payload: {outPath, presetPath?} — presetPath optional; the embedded WAV
// preset is used when absent (zero user setup). Returns a fingerprint
// (name+duration+time) the panel caches transcripts against.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// LE_getSelectionInfo — what's selected, where, on which tracks. The audio
// features use this to scope exports and cuts to the selection instead of
// the whole sequence (owner feedback: cutting must never touch unselected
// tracks, and analyzing a full anime episode to find "um" in one clip is
// slow and drowns the narration).
// ---------------------------------------------------------------------------
function LE_getSelectionInfo() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var a = LE__selectedAudioClips(seq);
        var v = LE__selectedVideoClips(seq);
        var inSec = null, outSec = null;
        var audioTracks = {}, videoTracks = {};
        var i;
        for (i = 0; i < a.length; i++) {
            audioTracks[a[i].trackIndex] = true;
            if (inSec === null || a[i].clip.start.seconds < inSec) inSec = a[i].clip.start.seconds;
            if (outSec === null || a[i].clip.end.seconds > outSec) outSec = a[i].clip.end.seconds;
        }
        for (i = 0; i < v.length; i++) {
            videoTracks[v[i].trackIndex] = true;
            if (inSec === null || v[i].clip.start.seconds < inSec) inSec = v[i].clip.start.seconds;
            if (outSec === null || v[i].clip.end.seconds > outSec) outSec = v[i].clip.end.seconds;
        }
        function keys(o) { var out = []; for (var k in o) { if (o.hasOwnProperty(k)) out.push(parseInt(k, 10)); } return out; }
        return LE__ok({
            hasSelection: (a.length + v.length) > 0,
            inSec: inSec, outSec: outSec,
            audioTracks: keys(audioTracks),
            videoTracks: keys(videoTracks),
            seqEnd: LE__sequenceEnd(seq)
        });
    } catch (e) {
        return LE__err("selectionInfo: " + e.toString());
    }
}

// payload: {outPath, presetPath?, inSec?, outSec?, soloAudioTracks?:[i]}
// When a range is given, export ONLY that span (sequence in/out + workArea 1,
// restored afterwards). When soloAudioTracks is given, QE-solo those tracks
// for the export so other tracks don't pollute the analysis (clean-cut's
// technique). WAV timestamps are then range-relative: add inSec back.
function LE_exportAudio(json) {
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.outPath) return LE__err("exportAudio: outPath required.");
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        var presetPath = args.presetPath || null;
        var tempPreset = null;
        if (!presetPath) {
            tempPreset = LE__writeTempEpr();
            if (!tempPreset) return LE__err("exportAudio: could not write the temp WAV preset (temp folder not writable?).");
            presetPath = tempPreset;
        }

        var useRange = (args.inSec !== null && args.inSec !== undefined &&
            args.outSec !== null && args.outSec !== undefined && args.outSec > args.inSec);
        var originalIn = null, originalOut = null;
        var soloState = [];
        app.enableQE();
        var qeSeq = qe.project.getActiveSequence();

        try {
            if (useRange) {
                try { originalIn = seq.getInPointAsTime().ticks; } catch (eGi) { }
                try { originalOut = seq.getOutPointAsTime().ticks; } catch (eGo) { }
                seq.setInPoint(String(Math.round(args.inSec * LE_TICKS_PER_SECOND)));
                seq.setOutPoint(String(Math.round(args.outSec * LE_TICKS_PER_SECOND)));
            }
            if (args.soloAudioTracks && args.soloAudioTracks.length && qeSeq) {
                var wantSolo = {};
                for (var s = 0; s < args.soloAudioTracks.length; s++) wantSolo[args.soloAudioTracks[s]] = true;
                for (var t = 0; t < qeSeq.numAudioTracks; t++) {
                    var qat = qeSeq.getAudioTrackAt(t);
                    if (!qat || typeof qat.setSolo !== "function") continue;
                    var wasSolo = false;
                    try { wasSolo = !!qat.solo; } catch (eS0) { }
                    soloState.push({ index: t, solo: wasSolo });
                    try { qat.setSolo(!!wantSolo[t]); } catch (eS1) { }
                }
            }
            // 0 = ENCODE_ENTIRE, 1 = ENCODE_IN_TO_OUT, 2 = ENCODE_WORK_AREA
            var result = seq.exportAsMediaDirect(args.outPath, presetPath, useRange ? 1 : 0);
            if (!result) return LE__err("exportAsMediaDirect returned false — export failed.");
        } finally {
            // Always restore solo states and in/out points.
            for (var r = 0; r < soloState.length; r++) {
                try { qeSeq.getAudioTrackAt(soloState[r].index).setSolo(soloState[r].solo); } catch (eR1) { }
            }
            if (useRange) {
                try { if (originalIn !== null) seq.setInPoint(String(originalIn)); } catch (eR2) { }
                try { if (originalOut !== null) seq.setOutPoint(String(originalOut)); } catch (eR3) { }
            }
            if (tempPreset) { try { new File(tempPreset).remove(); } catch (eDel) { } }
        }
        return LE__ok({
            offsetSec: useRange ? args.inSec : 0,
            fingerprint: String(seq.name) + "|" + LE__sequenceEnd(seq).toFixed(3) + "|" +
                (useRange ? args.inSec.toFixed(2) + "-" + args.outSec.toFixed(2) : "full") + "|" + (new Date()).getTime()
        });
    } catch (e) {
        return LE__err("exportAudio: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_addMarkers — drop labeled sequence markers (review-first pattern: the
// panel proposes, markers show the plan, the user prunes, then applies).
// payload: {prefix, markers:[{at, name, comment}]}
// Journaled as markerAdded so Undo clears the whole set.
// ---------------------------------------------------------------------------
function LE_addMarkers(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.markers || args.markers.length === 0) return LE__err("addMarkers: nothing to add.");
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        batch = LE__newBatch(args.prefix || "Markers");
        var added = 0;
        for (var i = 0; i < args.markers.length; i++) {
            var spec = args.markers[i];
            try {
                var mk = seq.markers.createMarker(spec.at);
                mk.name = spec.name || ((args.prefix || "LE") + " " + (i + 1));
                try { if (spec.comment) mk.comments = spec.comment; } catch (eC) { }
                batch.actions.push({ type: "markerAdded", start: spec.at });
                added++;
            } catch (eM) { }
        }
        LE__commitBatch(batch);
        return LE__ok({ added: added });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("addMarkers: " + e.toString());
    }
}

// NOTE: LE__undoMarkerAdded matches markers by name-prefix "LE QC" — widen it
// to any "LE " prefix so silence markers are also removable.

// ---------------------------------------------------------------------------
// LE_listMarkers / LE_deleteMarkers — the second half of review-first: after
// the user prunes proposal markers in the timeline, the panel reads back the
// SURVIVORS (only those get applied), then clears them once applied.
// payload: {prefix}
// ---------------------------------------------------------------------------
function LE_listMarkers(json) {
    try {
        var args = LE_JSON.parse(json) || {};
        var prefix = args.prefix || "LE ";
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var out = [];
        var m = seq.markers.getFirstMarker();
        while (m) {
            if (String(m.name).indexOf(prefix) === 0) {
                out.push({ at: m.start.seconds, name: String(m.name), comment: String(m.comments || "") });
            }
            m = seq.markers.getNextMarker(m);
        }
        return LE__ok({ markers: out });
    } catch (e) {
        return LE__err("listMarkers: " + e.toString());
    }
}

function LE_deleteMarkers(json) {
    try {
        var args = LE_JSON.parse(json) || {};
        var prefix = args.prefix || null;
        if (!prefix) return LE__err("deleteMarkers: prefix required.");
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        // Collect first, delete after — deleting while iterating breaks the
        // getNextMarker chain.
        var doomed = [];
        var m = seq.markers.getFirstMarker();
        while (m) {
            if (String(m.name).indexOf(prefix) === 0) doomed.push(m);
            m = seq.markers.getNextMarker(m);
        }
        var deleted = 0;
        for (var i = 0; i < doomed.length; i++) {
            try { seq.markers.deleteMarker(doomed[i]); deleted++; } catch (eD) { }
        }
        // When a proposal is applied, its marker batch would otherwise sit on
        // top of the undo stack (and fail to reverse — the markers are gone).
        // Drop the newest batch named after this prefix so panel Undo lands on
        // the actual cut.
        if (args.dropJournalBatch) {
            for (var j = LE_journal.length - 1; j >= 0; j--) {
                if (LE_journal[j].name === prefix) {
                    LE_journal.splice(j, 1);
                    break;
                }
            }
        }
        return LE__ok({ deleted: deleted });
    } catch (e) {
        return LE__err("deleteMarkers: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_cutRanges — EXPERIMENTAL apply step for silence cut.
// payload: {ranges:[{start,end}], closeGaps:false}
// For each range: razor every unlocked video+audio clip at both edges, then
// remove the pieces that fall fully inside the range. Removals of VIDEO clips
// are journaled (clipRemoved, reversible); AUDIO removals are NOT reversible
// by our journal (overwrite-restore is video-only) — reported honestly in the
// response so the panel can tell the user Ctrl+Z is the escape hatch.
// closeGaps is intentionally not implemented yet (ripple semantics need
// in-Premiere verification first) — the flag errors if set.
// ---------------------------------------------------------------------------
// Razor target tracks at one sequence time using clean-cut's field-proven
// pattern: park the playhead there, then razor with the CTI's own timecode
// string (avoids every timecode-math pitfall). vSet/aSet are objects keyed
// by track index, or null for "all tracks".
function LE__razorTracksAt(seq, qeSeq, sec, vSet, aSet) {
    var failures = 0;
    seq.setPlayerPosition(String(Math.round(sec * LE_TICKS_PER_SECOND)));
    var tc = qeSeq.CTI.timecode;
    var t;
    for (t = 0; t < qeSeq.numVideoTracks; t++) {
        if (vSet && !vSet[t]) continue;
        var vt = qeSeq.getVideoTrackAt(t);
        if (!vt) continue;
        try { vt.razor(tc); } catch (e1) { failures++; }
    }
    for (t = 0; t < qeSeq.numAudioTracks; t++) {
        if (aSet && !aSet[t]) continue;
        var at = qeSeq.getAudioTrackAt(t);
        if (!at) continue;
        try { at.razor(tc); } catch (e2) { failures++; }
    }
    return failures;
}

function LE__nodeId(clip) {
    try { return clip.projectItem ? String(clip.projectItem.nodeId) : null; } catch (e) { return null; }
}

// payload: {ranges:[{start,end}], closeGaps, audioTracks?:[i], videoTracks?:[i]}
// Track lists scope the cut (owner feedback: selecting one unlinked audio
// clip must NEVER cut the video tracks). null/absent = all tracks. Video
// clips Premiere-LINKED to targeted audio (same source nodeId + time overlap)
// follow automatically, like a normal razor on linked clips would.
function LE__undoClipMuted(seq, a, failures) {
    var clip = LE__clipAt(seq.audioTracks, a.trackIndex, a.start);
    if (!clip) {
        failures.push("Undo: muted clip at " + a.start.toFixed(2) + "s on A" + (a.trackIndex + 1) + " not found.");
        return;
    }
    try { clip.disabled = false; } catch (e) {
        failures.push("Undo: could not re-enable clip at " + a.start.toFixed(2) + "s: " + e.toString());
    }
}

function LE_cutRanges(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.ranges || args.ranges.length === 0) return LE__err("cutRanges: nothing to cut.");
        var closeGaps = !!args.closeGaps;
        var muteOnly = !!args.mute; // razor + DISABLE audio pieces instead of removing (clean-cut's "Mute")
        var seq = LE__seq();
        if (!seq) return LE__err("Please open a sequence.");
        app.enableQE();
        var qeSeq = qe.project.getActiveSequence();
        if (!qeSeq) return LE__err("QE sequence unavailable.");

        function toSet(arr) {
            if (!arr || arr.length === 0) return null;
            var o = {};
            for (var i = 0; i < arr.length; i++) o[arr[i]] = true;
            return o;
        }
        var aSet = toSet(args.audioTracks);
        var vSet = toSet(args.videoTracks);
        var scoped = !!(aSet || vSet);
        var r, t, c;

        // Linked-follow: when scoped to audio tracks, find video clips that
        // share a source (nodeId) with a targeted audio clip AND overlap it in
        // time — those are the linked video halves; their tracks get razored
        // and their in-range pieces removed too.
        var linkedNodeIds = {};
        var vFollow = {};
        if (scoped && aSet) {
            for (t = 0; t < seq.audioTracks.numTracks; t++) {
                if (!aSet[t]) continue;
                var atr = seq.audioTracks[t];
                for (c = 0; c < atr.clips.numItems; c++) {
                    var nid = LE__nodeId(atr.clips[c]);
                    if (nid) linkedNodeIds[nid] = { start: atr.clips[c].start.seconds, end: atr.clips[c].end.seconds };
                }
            }
            for (t = 0; t < seq.videoTracks.numTracks; t++) {
                var vtr = seq.videoTracks[t];
                for (c = 0; c < vtr.clips.numItems; c++) {
                    var vnid = LE__nodeId(vtr.clips[c]);
                    var src = vnid ? linkedNodeIds[vnid] : null;
                    if (src && vtr.clips[c].start.seconds < src.end && vtr.clips[c].end.seconds > src.start) {
                        vFollow[t] = true;
                    }
                }
            }
        }
        var vCutSet = scoped ? (function () {
            var o = {};
            var k;
            if (vSet) { for (k in vSet) { if (vSet.hasOwnProperty(k)) o[k] = true; } }
            for (k in vFollow) { if (vFollow.hasOwnProperty(k)) o[k] = true; }
            return o;
        }()) : null;

        batch = LE__newBatch("Silence cut");
        var removedVideo = 0, removedAudio = 0, razorFailures = 0;

        // 1. Razor the targeted tracks at both edges of every range (edges
        //    latest-first so earlier cut points aren't shifted mid-loop).
        var edges = [];
        for (r = 0; r < args.ranges.length; r++) {
            edges.push(args.ranges[r].start, args.ranges[r].end);
        }
        edges.sort(function (a, b) { return b - a; });
        for (r = 0; r < edges.length; r++) {
            // Mute mode never touches video tracks.
            razorFailures += LE__razorTracksAt(seq, qeSeq, edges[r],
                muteOnly ? {} : vCutSet,
                scoped ? (aSet || {}) : null);
        }

        // 2. Collect clips now inside any range, then remove them LATEST-FIRST
        //    (clean-cut's ordering — prevents index/time shifting mid-removal,
        //    essential when rippling).
        //    Tolerance is FRAME-based: the razor snaps to frame boundaries, so
        //    pieces can stick out of the ideal range by up to ~a frame — the
        //    old 0.01s tolerance silently skipped those (owner's leftover
        //    chunks bug).
        var frameTol = 1.2 / LE__seqFps(seq);
        function insideAnyRange(clip) {
            for (var k = 0; k < args.ranges.length; k++) {
                if (clip.start.seconds >= args.ranges[k].start - frameTol &&
                    clip.end.seconds <= args.ranges[k].end + frameTol) return true;
            }
            return false;
        }
        // Mute mode: disable the audio pieces inside the ranges and stop.
        if (muteOnly) {
            var muted = 0;
            for (t = 0; t < seq.audioTracks.numTracks; t++) {
                if (scoped && (!aSet || !aSet[t])) continue;
                var mtr = seq.audioTracks[t];
                for (c = 0; c < mtr.clips.numItems; c++) {
                    var mp = mtr.clips[c];
                    if (!insideAnyRange(mp)) continue;
                    var wasDisabled = false;
                    try { wasDisabled = mp.disabled === true; } catch (eD0) { }
                    if (wasDisabled) continue;
                    try {
                        mp.disabled = true;
                        batch.actions.push({ type: "clipMuted", trackIndex: t, start: mp.start.seconds });
                        muted++;
                    } catch (eD1) { }
                }
            }
            LE__commitBatch(batch);
            return LE__ok({
                ranges: args.ranges.length,
                removedVideo: 0, removedAudio: 0, mutedAudio: muted,
                razorFailures: razorFailures, rippled: false, audioNotJournaled: false
            });
        }

        var doomed = [];
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            if (vCutSet && !vCutSet[t]) continue;
            var vt = seq.videoTracks[t];
            for (c = 0; c < vt.clips.numItems; c++) {
                var vClip = vt.clips[c];
                if (!insideAnyRange(vClip)) continue;
                // On follow-only tracks, remove only pieces from the linked source.
                if (scoped && (!vSet || !vSet[t])) {
                    var nid2 = LE__nodeId(vClip);
                    if (!nid2 || !linkedNodeIds[nid2]) continue;
                }
                doomed.push({ clip: vClip, trackIndex: t, isVideo: true });
            }
        }
        for (t = 0; t < seq.audioTracks.numTracks; t++) {
            if (scoped && (!aSet || !aSet[t])) continue;
            var atk = seq.audioTracks[t];
            for (c = 0; c < atk.clips.numItems; c++) {
                if (insideAnyRange(atk.clips[c])) doomed.push({ clip: atk.clips[c], trackIndex: t, isVideo: false });
            }
        }
        doomed.sort(function (a, b) { return b.clip.start.seconds - a.clip.start.seconds; });

        for (c = 0; c < doomed.length; c++) {
            var d = doomed[c];
            // Journal only in gap-keeping mode: after a ripple every downstream
            // clip has shifted, so journaled positions would restore wrongly —
            // in ripple mode Premiere's own Ctrl+Z is the undo path (reported).
            if (!closeGaps) {
                batch.actions.push({
                    type: d.isVideo ? "clipRemoved" : "audioClipRemoved",
                    trackIndex: d.trackIndex,
                    projectItem: d.clip.projectItem,
                    start: d.clip.start.seconds,
                    end: d.clip.end.seconds,
                    inPoint: d.clip.inPoint.seconds,
                    outPoint: d.clip.outPoint.seconds,
                    opacityProps: d.isVideo ? LE__getOpacityProps(d.clip) : null
                });
            }
            d.clip.remove(closeGaps, true);
            if (d.isVideo) removedVideo++; else removedAudio++;
        }
        LE__commitBatch(batch);
        return LE__ok({
            ranges: args.ranges.length,
            removedVideo: removedVideo,
            removedAudio: removedAudio,
            razorFailures: razorFailures,
            rippled: closeGaps,
            audioNotJournaled: closeGaps
        });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("cutRanges: " + e.toString() + (batch && batch.actions.length ? " — partial changes were made; press Undo (video) / Ctrl+Z (audio) to revert." : ""));
    }
}

// ---------------------------------------------------------------------------
// LE_getPublishInfo — everything Publish Kit needs from the host: where to
// write the output file, and the narration SEGMENTS. The owner records
// narration in sections, so the selected audio clips' boundaries are ground
// truth for chapter starts even after heavy editing (brief requirement —
// the LLM titles sections, it never guesses timestamps).
// ---------------------------------------------------------------------------
function LE_getPublishInfo() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var refs = LE__selectedAudioClips(seq);
        if (refs.length === 0) {
            return LE__err("Select your narration clips (audio) first — their boundaries become the chapters.");
        }
        // A narration SECTION survives editing as many small clips that all
        // point at the same SOURCE file (silence cuts, filler cuts, retimes —
        // the source never changes). So: group consecutive clips by source
        // nodeId. Only if everything is one recording, fall back to splitting
        // at gaps > 3s. (Owner feedback: per-clip chapters were garbage the
        // moment a section had cuts in it.)
        var segments = [];
        var tracks = {};
        var i, prevNode = null;
        for (i = 0; i < refs.length; i++) {
            var clip = refs[i].clip;
            var node = LE__nodeId(clip);
            tracks[refs[i].trackIndex] = true;
            if (segments.length > 0 && node !== null && node === prevNode) {
                segments[segments.length - 1].end = clip.end.seconds;
            } else {
                segments.push({ start: clip.start.seconds, end: clip.end.seconds });
            }
            prevNode = node;
        }
        if (segments.length === 1 && refs.length > 1) {
            // Whole narration is one recording — split at real gaps instead.
            segments = [];
            var GAP = 3;
            for (i = 0; i < refs.length; i++) {
                var c2 = refs[i].clip;
                if (segments.length > 0 && c2.start.seconds - segments[segments.length - 1].end < GAP) {
                    segments[segments.length - 1].end = c2.end.seconds;
                } else {
                    segments.push({ start: c2.start.seconds, end: c2.end.seconds });
                }
            }
        }
        var trackList = [];
        for (var k in tracks) { if (tracks.hasOwnProperty(k)) trackList.push(parseInt(k, 10)); }
        var projPath = "";
        try { projPath = String(app.project.path); } catch (eP) { }
        return LE__ok({
            segments: segments,
            audioTracks: trackList,
            seqName: String(seq.name),
            seqEnd: LE__sequenceEnd(seq),
            projectPath: projPath
        });
    } catch (e) {
        return LE__err("publishInfo: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_zoomAtTimes — Smart Zooms apply step, FIRECUT-STYLE: place an
// ADJUSTMENT LAYER on an empty track above everything at that moment and
// keyframe ITS Scale, so the zoom affects the whole composite underneath
// (keyframing the topmost clip directly zoomed invisible overlays — v1 bug).
// payload: {moments:[{time, style:"in"|"out"}], zoomAmount, durationSec,
//           holdSec, samples, curve}
//   style "in":  ramp 100→amount over durationSec, HOLD for holdSec, then the
//                layer ends (jump-cut back — standard YouTube punch-in).
//   style "out": start at amount, settle to 100 over durationSec (layer ends
//                at identity, so its end is seamless).
// Needs an "Adjustment Layer" item in the project (Project panel > New Item)
// — found by name anywhere in the bin tree; clear error if missing.
// ---------------------------------------------------------------------------
function LE__findAdjustmentLayerItem(bin) {
    if (!bin) bin = app.project.rootItem;
    for (var i = 0; i < bin.children.numItems; i++) {
        var ch = bin.children[i];
        if (ch.type === ProjectItemType.BIN) {
            var found = LE__findAdjustmentLayerItem(ch);
            if (found) return found;
        } else if (String(ch.name).toLowerCase().indexOf("adjustment layer") !== -1) {
            return ch;
        }
    }
    return null;
}

// Bare property keyframer (no journal, no already-keyframed refusal) — used
// on freshly placed adjustment layers where clipAdded journaling covers undo.
function LE__keyframePropRaw(clip, prop, startSec, endSec, fromVal, toVal, curve, samples) {
    var inPointSec = clip.inPoint.seconds;
    var clipStartSeq = clip.start.seconds;
    try { prop.setTimeVarying(true); } catch (e) {
        throw new Error("Property can't be keyframed.");
    }
    var span = endSec - startSec;
    if (samples < 2) samples = 2;
    var isPoint = fromVal instanceof Array;
    for (var i = 0; i < samples; i++) {
        var nx = (samples === 1) ? 0 : (i / (samples - 1));
        var progress = LE__evaluateBezier(curve, nx);
        var value;
        if (isPoint) {
            value = [LE__lerp(fromVal[0], toVal[0], progress), LE__lerp(fromVal[1], toVal[1], progress)];
        } else {
            value = LE__lerp(fromVal, toVal, progress);
        }
        var atSec = inPointSec + (startSec + span * nx - clipStartSeq);
        var kt = LE__time(atSec < 0 ? 0 : atSec);
        try { prop.addKey(kt); } catch (eK) { }
        try { prop.setValueAtKey(kt, value, true); } catch (eV) { }
    }
}

// Find a property inside a named component (e.g. the Transform EFFECT's
// Scale — NOT Motion's, which on an adjustment layer scales the transparent
// layer itself and visually does nothing; owner discovered this the hard way).
function LE__componentProp(clip, compName, propName) {
    var comp = LE__newestComponent(clip, compName);
    if (!comp) return null;
    var list = comp.properties;
    for (var j = 0; j < list.numItems; j++) {
        if (String(list[j].displayName) === propName) return list[j];
    }
    return null;
}

// Diagnostic: list a component's property names (for skip messages when a
// lookup fails — beats guessing blind at display names).
function LE__componentPropNames(clip, compName) {
    var comp = LE__newestComponent(clip, compName);
    if (!comp) return "<component '" + compName + "' not found>";
    var names = [];
    var list = comp.properties;
    for (var j = 0; j < list.numItems; j++) names.push(String(list[j].displayName));
    return names.join(", ");
}

function LE_zoomAtTimes(json) {
    var batch = null;
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.moments || args.moments.length === 0) return LE__err("zoomAtTimes: no moments given.");
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        app.enableQE();

        var adjItem = LE__findAdjustmentLayerItem(null);
        if (!adjItem) {
            return LE__err("No Adjustment Layer found in the project. Create one once: Project panel > New Item (bottom-right) > Adjustment Layer — then run Apply again.");
        }

        var zoomAmount = (args.zoomAmount !== undefined) ? args.zoomAmount : 115;
        var durationSec = (args.durationSec !== undefined) ? args.durationSec : 0.5;
        var holdSec = (args.holdSec !== undefined) ? args.holdSec : 2.5;
        var samples = (args.samples !== undefined) ? Math.round(args.samples) : 16;
        var curve = args.curve || { cp1: { x: 0.18, y: 0.9 }, cp2: { x: 0.30, y: 1 } };

        batch = LE__newBatch("Smart zooms");
        var applied = 0;
        var skipped = [];

        for (var i = 0; i < args.moments.length; i++) {
            var t = args.moments[i].time;
            var style = args.moments[i].style;
            if (style !== "out" && style !== "pan") style = "in";
            // "in" shape: ramp up (durationSec) → hold until the beat ends
            // (LLM-chosen 'until', already capped panel-side; fallback
            // holdSec) → EASED settle back to 100 (durationSec) → layer ends
            // at identity, so no jarring snap (owner feedback).
            var holdEnd;
            if (style === "in" || style === "pan") {
                var until = args.moments[i].until;
                holdEnd = (until && until > t + durationSec) ? until : (t + durationSec + holdSec);
            } else {
                holdEnd = t;
            }
            var layerLen = (style !== "out") ? (holdEnd - t) + durationSec : durationSec;
            // Micro-zooms read as glitches (owner saw a ~0.2s punch-in/out).
            if (layerLen < 0.8) {
                skipped.push(t.toFixed(1) + "s: zoom would be only " + layerLen.toFixed(2) + "s — skipped as a glitch");
                continue;
            }

            // The layer must sit ABOVE every video clip it overlaps: find the
            // highest content track in [t, t+layerLen], then the first track
            // above it that is empty for the span.
            var topUsed = -1;
            var tr, c;
            for (tr = 0; tr < seq.videoTracks.numTracks; tr++) {
                var track = seq.videoTracks[tr];
                for (c = 0; c < track.clips.numItems; c++) {
                    var cl = track.clips[c];
                    if (cl.start.seconds < t + layerLen - LE_EPS && cl.end.seconds > t + LE_EPS) {
                        if (tr > topUsed) topUsed = tr;
                        break;
                    }
                }
            }
            // Prefer the HIGHEST free track (owner keeps a dedicated empty
            // track on top — all zoom layers land there consistently instead
            // of scattering across whichever gap is lowest).
            var targetTrack = -1;
            for (tr = seq.videoTracks.numTracks - 1; tr > topUsed; tr--) {
                var track2 = seq.videoTracks[tr];
                var free = true;
                for (c = 0; c < track2.clips.numItems; c++) {
                    var cl2 = track2.clips[c];
                    if (cl2.start.seconds < t + layerLen - LE_EPS && cl2.end.seconds > t + LE_EPS) { free = false; break; }
                }
                if (free) { targetTrack = tr; break; }
            }
            if (targetTrack === -1) {
                skipped.push(t.toFixed(1) + "s: no empty video track above the content — add one (right-click track headers > Add Track)");
                continue;
            }

            // Place + trim the adjustment layer (no audio, so plain overwrite).
            seq.videoTracks[targetTrack].overwriteClip(adjItem, LE__time(t));
            var layer = LE__clipNear(seq.videoTracks, targetTrack, t, 0.2);
            if (!layer) {
                skipped.push(t.toFixed(1) + "s: adjustment layer did not land");
                continue;
            }
            layer.end = LE__time(layer.start.seconds + layerLen);
            batch.actions.push({ type: "clipAdded", mediaType: "video", trackIndex: targetTrack, start: layer.start.seconds });

            try {
                // Motion>Scale on an adjustment layer does NOTHING to the
                // layers beneath — the TRANSFORM effect's Scale is what
                // actually zooms the composite. Add it, then keyframe it.
                var qeLayer = LE__qeClipForAppClip(targetTrack, layer);
                if (!qeLayer) throw new Error("adjustment layer not found via QE");
                var transformFx = LE__qeNamedObject(qe.project.getVideoEffectByName("Transform"));
                if (!transformFx) throw new Error("the 'Transform' effect is not available");
                if (!qeLayer.addVideoEffect(transformFx)) throw new Error("Premiere refused to attach the Transform effect");
                // Re-resolve the clip AFTER adding the effect (stale component
                // lists were part of the earlier failures).
                var layerFresh = LE__clipAt(seq.videoTracks, targetTrack, layer.start.seconds) || layer;
                // Transform's property DISPLAY NAMES depend on the Uniform
                // Scale checkbox ("Scale Height"/"Scale Width" unchecked,
                // "Scale"/blank checked) and don't refresh reliably after
                // toggling — but the INDEXES are fixed (verified via Inspect
                // dump, matchName "AE.ADBE Geometry"):
                //   [2] Uniform Scale, [3] the driving Scale value.
                var comp = LE__newestComponent(layerFresh, "Transform");
                if (!comp || comp.properties.numItems < 4) {
                    throw new Error("Transform component missing or unexpected shape: [" +
                        LE__componentPropNames(layerFresh, "Transform") + "]");
                }
                try { comp.properties[2].setValue(true, true); } catch (eU) { }
                var scaleProp = comp.properties[3];

                var rampStart = layer.start.seconds;
                var rampEnd = rampStart + durationSec;
                if (style === "in" || style === "pan") {
                    // up-ramp, (hold happens by itself — last key persists),
                    // then the eased settle-out at the beat's end
                    LE__keyframePropRaw(layer, scaleProp, rampStart, rampEnd, 100, zoomAmount, curve, samples);
                    var outStart = rampStart + (holdEnd - t);
                    LE__keyframePropRaw(layer, scaleProp, outStart, outStart + durationSec, zoomAmount, 100, curve, samples);
                    if (style === "pan") {
                        // Lateral drift across the hold while zoomed. Transform
                        // Position is normalized ([0.5,0.5] = center, index 1);
                        // drift stays well inside the zoom's spare margin.
                        // Direction alternates per moment.
                        var d = Math.min(0.04, (zoomAmount - 100) / 400);
                        if (d > 0.002) {
                            var dir = (i % 2 === 0) ? 1 : -1;
                            var posProp = comp.properties[1];
                            var linear = { cp1: { x: 0, y: 0 }, cp2: { x: 1, y: 1 } };
                            LE__keyframePropRaw(layer, posProp, rampEnd, outStart,
                                [0.5 - d * dir, 0.5], [0.5 + d * dir, 0.5], linear, samples);
                            // ease Position back to center during the settle
                            LE__keyframePropRaw(layer, posProp, outStart, outStart + durationSec,
                                [0.5 + d * dir, 0.5], [0.5, 0.5], curve, Math.max(6, Math.round(samples / 2)));
                        }
                    }
                } else {
                    LE__keyframePropRaw(layer, scaleProp, rampStart, rampEnd, zoomAmount, 100, curve, samples);
                }
                applied++;
            } catch (eK) {
                skipped.push(t.toFixed(1) + "s: " + eK.message);
            }
        }
        LE__commitBatch(batch);
        return LE__ok({ applied: applied, skipped: skipped });
    } catch (e) {
        if (batch) LE__commitBatch(batch);
        return LE__err("zoomAtTimes: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_listSelectedVideoClips — spans of the selected video clips (Smart Zoom's
// selection mode: zoom in as each selected clip appears — the owner's mascot
// pops — and settle out as it ends; deterministic, no LLM).
// ---------------------------------------------------------------------------
function LE_listSelectedVideoClips() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var refs = LE__selectedVideoClips(seq);
        var clips = [];
        for (var i = 0; i < refs.length; i++) {
            var isAdj = String(refs[i].clip.name).toLowerCase().indexOf("adjustment layer") !== -1;
            clips.push({
                start: refs[i].clip.start.seconds,
                end: refs[i].clip.end.seconds,
                trackIndex: refs[i].trackIndex,
                isAdjustment: isAdj
            });
        }
        return LE__ok({ clips: clips });
    } catch (e) {
        return LE__err("listSelectedVideoClips: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_rebuildZoomLayers — the "I resized the adjustment layer" fix: Premiere
// won't move keyframes when a layer is trimmed, so the user selects the
// resized zoom layer(s) and Smart Zoom re-lays the ramp/hold/settle across
// the CURRENT bounds (clear all Scale keys, keyframe fresh).
// payload: {layers:[{trackIndex,start}], zoomAmount, durationSec, samples, curve}
// Not journaled (it rewrites our own layer; Ctrl+Z is the undo).
// ---------------------------------------------------------------------------
function LE_rebuildZoomLayers(json) {
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.layers || args.layers.length === 0) return LE__err("rebuildZoomLayers: nothing to rebuild.");
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        app.enableQE();

        var zoomAmount = (args.zoomAmount !== undefined) ? args.zoomAmount : 115;
        var durationSec = (args.durationSec !== undefined) ? args.durationSec : 0.5;
        var samples = (args.samples !== undefined) ? Math.round(args.samples) : 16;
        var curve = args.curve || { cp1: { x: 0.18, y: 0.9 }, cp2: { x: 0.30, y: 1 } };

        var rebuilt = 0;
        var skipped = [];
        for (var i = 0; i < args.layers.length; i++) {
            var L = args.layers[i];
            var clip = LE__clipNear(seq.videoTracks, L.trackIndex, L.start, 0.2);
            if (!clip) { skipped.push(L.start.toFixed(1) + "s: layer not found"); continue; }
            var comp = LE__newestComponent(clip, "Transform");
            if (!comp) {
                // Layer without our effect yet — add it (turns any hand-made
                // adjustment layer into a zoom layer).
                var qeClip = LE__qeClipForAppClip(L.trackIndex, clip);
                var fx = LE__qeNamedObject(qe.project.getVideoEffectByName("Transform"));
                if (!qeClip || !fx) { skipped.push(L.start.toFixed(1) + "s: could not add Transform"); continue; }
                if (!qeClip.addVideoEffect(fx)) { skipped.push(L.start.toFixed(1) + "s: Premiere refused Transform"); continue; }
                clip = LE__clipNear(seq.videoTracks, L.trackIndex, L.start, 0.2) || clip;
                comp = LE__newestComponent(clip, "Transform");
                if (!comp) { skipped.push(L.start.toFixed(1) + "s: Transform not found after adding"); continue; }
            }
            if (comp.properties.numItems < 4) { skipped.push(L.start.toFixed(1) + "s: unexpected Transform shape"); continue; }
            try { comp.properties[2].setValue(true, true); } catch (eU) { }
            var prop = comp.properties[3];
            var s = clip.start.seconds;
            var e2 = clip.end.seconds;
            var len = e2 - s;
            if (len < 0.8) { skipped.push(s.toFixed(1) + "s: layer too short (" + len.toFixed(2) + "s)"); continue; }
            var ramp = Math.min(durationSec, len / 3);
            // wipe every key in the layer's clip-time span, then re-lay
            try {
                prop.removeKeyRange(LE__time(0), LE__time(clip.inPoint.seconds + len + 100), true);
            } catch (eR) { }
            try {
                LE__keyframePropRaw(clip, prop, s, s + ramp, 100, zoomAmount, curve, samples);
                LE__keyframePropRaw(clip, prop, e2 - ramp, e2, zoomAmount, 100, curve, samples);
                rebuilt++;
            } catch (eK) {
                skipped.push(s.toFixed(1) + "s: " + eK.message);
            }
        }
        return LE__ok({ rebuilt: rebuilt, skipped: skipped });
    } catch (e) {
        return LE__err("rebuildZoomLayers: " + e.toString());
    }
}

// ===========================================================================
// SCENE SCATTER — recut selected clips at real shot boundaries + per-shot
// variance so long contiguous runs stop being contiguous, without slivers.
// ---------------------------------------------------------------------------
// LE_getScatterInfo — the selected video clips with everything the panel
// needs to run ffmpeg scene detection on their SOURCE media.
// ---------------------------------------------------------------------------
function LE_getScatterInfo() {
    try {
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var refs = LE__selectedVideoClips(seq);
        if (refs.length === 0) return LE__err("Select the clip(s) to scatter first.");
        var clips = [];
        for (var i = 0; i < refs.length; i++) {
            var c = refs[i].clip;
            var mediaPath = null;
            try { mediaPath = c.projectItem ? String(c.projectItem.getMediaPath()) : null; } catch (eM) { }
            if (!mediaPath) continue;
            clips.push({
                trackIndex: refs[i].trackIndex,
                start: c.start.seconds,
                end: c.end.seconds,
                inPoint: c.inPoint.seconds,
                mediaPath: mediaPath
            });
        }
        if (clips.length === 0) return LE__err("Selected clips have no readable media path (nested sequences/graphics can't be scene-detected).");
        return LE__ok({ clips: clips, fps: LE__seqFps(seq) });
    } catch (e) {
        return LE__err("scatterInfo: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_applyScatter — razor one track at the approved boundaries, then give
// each resulting segment its treatment (relative scale bump, optional
// horizontal flip). Razor cuts aren't journal-reversible — Ctrl+Z is the
// undo (stated in the panel).
// payload: {jobs:[{trackIndex, cutTimes:[sec], segments:[{start, srcIn|null, scale, flip}]}]}
// srcIn (source seconds) set = shuffle mode: slip the piece to that range.
// ---------------------------------------------------------------------------
function LE_applyScatter(json) {
    try {
        var args = LE_JSON.parse(json);
        if (!args || !args.jobs || args.jobs.length === 0) return LE__err("applyScatter: nothing to do.");
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        app.enableQE();
        var qeSeq = qe.project.getActiveSequence();
        if (!qeSeq) return LE__err("QE sequence unavailable.");

        var cuts = 0, treated = 0, warnings = [];
        var flipFx = null;
        try { flipFx = LE__qeNamedObject(qe.project.getVideoEffectByName("Horizontal Flip")); } catch (eF) { }

        for (var j = 0; j < args.jobs.length; j++) {
            var job = args.jobs[j];
            var vSet = {};
            vSet[job.trackIndex] = true;
            var k;
            // Razor latest-first (edge stability).
            var times = job.cutTimes.slice().sort(function (a, b) { return b - a; });
            for (k = 0; k < times.length; k++) {
                LE__razorTracksAt(seq, qeSeq, times[k], vSet, {});
                cuts++;
            }
            // Treat each segment.
            for (k = 0; k < job.segments.length; k++) {
                var segSpec = job.segments[k];
                var piece = LE__clipNear(seq.videoTracks, job.trackIndex, segSpec.start, 0.15);
                if (!piece) {
                    warnings.push(segSpec.start.toFixed(2) + "s: segment piece not found");
                    continue;
                }
                // Shuffle: slip the piece to its assigned source range. The
                // panel razored at cumulative shuffled durations, so the new
                // source range has exactly this piece's length — timeline
                // position/length never change, only what the piece shows.
                if (segSpec.srcIn !== null && segSpec.srcIn !== undefined) {
                    try {
                        var pSt = piece.start.seconds, pEn = piece.end.seconds;
                        piece.inPoint = LE__time(segSpec.srcIn);
                        piece.outPoint = LE__time(segSpec.srcIn + (pEn - pSt));
                        piece.start = LE__time(pSt);
                        piece.end = LE__time(pEn);
                    } catch (eSl) { warnings.push(segSpec.start.toFixed(2) + "s: shuffle slip failed"); }
                }
                if (segSpec.scale && Math.abs(segSpec.scale - 100) > 0.01) {
                    var prop = LE__motionProp(piece, "Scale");
                    if (prop) {
                        try {
                            var cur = Number(prop.getValue());
                            if (!isFinite(cur) || cur <= 0) cur = 100;
                            prop.setValue(cur * (segSpec.scale / 100), true);
                        } catch (eS) { warnings.push(segSpec.start.toFixed(2) + "s: scale failed"); }
                    }
                }
                if (segSpec.flip && flipFx) {
                    var qeClip = LE__qeClipForAppClip(job.trackIndex, piece);
                    if (!qeClip) {
                        warnings.push(segSpec.start.toFixed(2) + "s: flip target not found");
                    } else {
                        try {
                            if (!qeClip.addVideoEffect(flipFx)) warnings.push(segSpec.start.toFixed(2) + "s: Premiere refused Horizontal Flip");
                        } catch (eE) { warnings.push(segSpec.start.toFixed(2) + "s: Horizontal Flip failed: " + eE.toString()); }
                    }
                } else if (segSpec.flip && !flipFx) {
                    warnings.push(segSpec.start.toFixed(2) + "s: Horizontal Flip effect not found");
                }
                treated++;
            }
        }
        return LE__ok({ cuts: cuts, segments: treated, warnings: warnings });
    } catch (e) {
        return LE__err("applyScatter: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_setPlayhead — move the CTI (used by transcript search).
// payload: {seconds}
// ---------------------------------------------------------------------------
function LE_setPlayhead(json) {
    try {
        var args = LE_JSON.parse(json) || {};
        var seq = LE__seq();
        if (!seq) return LE__err("No active sequence.");
        var sec = args.seconds || 0;
        seq.setPlayerPosition(String(Math.round(sec * LE_TICKS_PER_SECOND)));
        return LE__ok({ at: sec });
    } catch (e) {
        return LE__err("setPlayhead: " + e.toString());
    }
}

// ---------------------------------------------------------------------------
// LE_ping — startup handshake so the panel can confirm the host loaded.
// ---------------------------------------------------------------------------
function LE_ping() {
    try {
        return LE__ok({
            version: "3.1.0",
            journalLength: LE_journal.length,
            hasSequence: LE__seq() !== null
        });
    } catch (e) {
        return LE__err(e.toString());
    }
}
