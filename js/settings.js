// Lightning Edit 2.0 — settings persistence.
// Stored as JSON in the per-user CEP data dir (survives extension updates,
// unlike localStorage). Falls back to localStorage if Node is unavailable.
var LESettings = (function () {
    'use strict';
    var cs = new CSInterface();
    var nodeRequire = (window.cep_node && window.cep_node.require) ||
        (typeof require === "function" ? require : null);
    var fs = nodeRequire ? nodeRequire("fs") : null;

    var dataDir = cs.getSystemPath(SystemPath.USER_DATA).replace(/\\/g, "/") + "/com.amin.lightningedit";
    var settingsFile = dataDir + "/settings.json";
    var LS_KEY = "com.amin.lightningedit.settings";

    var DEFAULTS = {
        version: 2,
        // Hidden !== deleted: everything can be re-enabled in settings.
        // Owner rarely uses Sync/Loopify, so those start hidden.
        buttons: {
            rizz: true,
            sync: false,
            blurify: true,
            loopify: false,
            zoomify: false,   // superseded by Smart Zoom's selection mode for most uses
            punchin: false,
            shift: false,
            qc: false,
            silence: true,
            fillers: false,
            search: false,
            captions: false,
            publish: true,
            smartzoom: true,
            repetition: false,
            scatter: true,
            split: true,
            vocal: false,   // narration audio cleanup — off until Premiere-tested
            undo: true
        },
        blurify: {
            overshootPct: 5,   // extra fill % so blur edges never peek through
            blurriness: 20
        },
        // ---- Zoomify (curve-driven Scale animation) ----
        // The engine samples an easing curve into dense Scale keyframes across a
        // span (CurvePilot's trick — many small keyframes tracing a bezier).
        zoomify: {
            direction: "in",     // "in": grow to zoomAmount | "out": shrink from zoomAmount back
            zoomAmount: 130,     // target Scale % relative to the clip's current Scale
            durationSec: 1.0,    // span length; clamped to the clip length
            spanMode: "clip",    // "clip" (whole clip) | "duration" (durationSec from clip start)
            samples: 24,         // keyframe density across the span
            curveId: "smooth"
        },
        // Punch-in: razor at the playhead, then Zoomify-scale the downstream clip.
        punchin: {
            scalePercent: 112,
            useCurve: true,
            curveId: "punch",
            durationSec: 0.35,
            samples: 14
        },
        // Shift/anchor: nudge or snap the selected clip's Motion Position.
        shift: {
            nudgePx: 50,
            marginPct: 4,        // margin from frame edge for left/right snaps
            xOffsetComp: 0       // per-asset X compensation for full-frame mascot PNGs
        },
        // QC pass: timeline-logic checks (gaps, disabled A/V halves, slivers,
        // offline media). Report in panel + optional markers at problem spots.
        qc: {
            addMarkers: true,
            minFragmentFrames: 5,  // clips shorter than this are "slivers"
            minGapFrames: 1        // ignore sub-frame rounding gaps
        },
        // ---- Tier 2 (local audio pipeline) ----
        // Every audio feature starts by exporting the sequence audio to WAV.
        // The host embeds a WAV .epr (borrowed from clean-cut, MIT) and writes
        // it to a temp file at export time — zero user setup. Binaries are
        // found in this order: explicit path → bundled assets/bin → PATH.
        tier2: {
            ffmpegPath: "",          // explicit ffmpeg path override
            whisperCmd: "",          // explicit ASR executable override
            whisperModel: "",        // optional ggml model for an ASR override
            // ASR engine: "parakeet" (sherpa-onnx + NVIDIA Parakeet TDT 0.6B,
            // fast + accurate on normal CPUs) or "whispercpp" (whisper.cpp +
            // ggml-base, ~150MB total — the potato-PC fallback). "auto" picks
            // parakeet when its files are bundled, else whisper.cpp.
            asrEngine: "auto",
            audioPresetPath: "",     // OPTIONAL .epr override (embedded preset used when empty)
            silence: {
                thresholdDb: -40,    // silencedetect noise floor
                minSilenceSec: 0.6,  // ignore shorter silences
                padSec: 0.15,        // keep this much air on each side of speech
                applyMode: "markers" // "markers" (review-first) | "cut" (razor+delete, experimental)
            },
            fillers: {
                words: "um, uh, uhm, erm, hmm",  // always-fillers, cut on match
                padSec: 0.05,                    // extra trim around each filler word
                maxExtendSec: 1.2,               // how far past the ASR word-end a prolonged filler may extend (bounded by the next word)
                // Context-dependent candidates ("I was like…" vs filler "like") —
                // each occurrence is judged by the LLM when enabled (costs tokens).
                contextWords: "like, you know",
                useLlmContext: false
            }
        },
        // ---- Tier 3 (BYO-key LLM, OpenAI-compatible) ----
        // One integration, any provider: DeepSeek (owner's), OpenAI, Gemini's
        // OpenAI endpoint, or a local server. No hardcoded provider.
        ai: {
            baseUrl: "https://api.deepseek.com",
            apiKey: "",
            model: "deepseek-v4-flash",
            captionPolish: false,     // LLM pass over caption text (fixes names/mishears) — costs tokens
            captionLanguages: "",     // e.g. "spanish, hindi" — one translated SRT per language, same timings
            publishPrompt: "You are helping a YouTuber publish a video. You get the narration transcript pre-segmented into chapters — the segment timestamps are ground truth from the edit; never invent or move them. The chapter list will be pasted into the YouTube description, where timestamp lines become clickable video segments (YouTube requires the first to be 0:00, at least 3 chapters, each 10+ seconds — flag in the description draft if the segments break these rules rather than changing timestamps). Chapter titles should be short, curiosity-driving, and scannable in the seek bar. The transcript is machine-generated; silently fix obvious mis-hearings using context. The description should hook in the first two lines (that's what shows before 'more'), then summarize with searchable keywords worked in naturally. Titles: mix straightforward and curiosity-gap styles. Write everything in the channel's energetic but not cringe voice."
        },
        // Smart zooms: the LLM RANKS candidate moments; it never places zooms
        // directly. Anti-spam is enforced in code: hard per-minute cap +
        // score cutoff, then review-first markers before anything happens.
        smartzoom: {
            maxPerMinute: 3,      // hard cap, enforced regardless of LLM output
            minScore: 6,          // sensitivity: drop moments scored below this (1-10)
            minGapSec: 10,        // minimum spacing between zooms (higher score wins a cluster)
            skipIntroSec: 15,     // no auto-zooms in the first N seconds (intros are hand-edited)
            zoomAmount: 115,      // adjustment-layer Scale % at full punch-in
            durationSec: 0.5,     // ramp length (in AND the eased settle-out)
            holdSec: 2.5,         // fallback hold when the LLM gives no beat end
            maxHoldSec: 6,        // cap on LLM-chosen hold lengths
            maxTotal: 0,          // total zoom budget for the whole video (0 = no limit)
            selOffsetSec: 0.7,    // selection mode: zoom starts this long AFTER the clip
                                  // starts and settles BEFORE it ends (lets the Fold
                                  // transition breathe — matches its 0.7s default)
            samples: 16,
            curveId: "punch",
            prompt: "Zoom on major points, punchlines, and reveals — never during setup, transitions, or mid-explanation. A zoom is emphasis; if everything is emphasized, nothing is."
        },
        // Repetition removal: fuzzy-match near-duplicate sentences (retakes),
        // LLM-confirm when configured, then the usual review-first cut flow.
        repetition: {
            similarity: 0.6       // 0..1 word-overlap threshold for retake candidates
        },
        // Scene Scatter: recut selected clips at REAL shot boundaries (ffmpeg
        // scene detection on the source media) and vary each shot slightly.
        // Review-first: markers at proposed cuts, prune, then apply.
        scatter: {
            threshold: 0.3,       // ffmpeg scene-change score 0..1 (lower = more cuts)
            minShotFrames: 12,    // shots shorter than this merge into a neighbor (no slivers)
            scaleMin: 100,        // per-shot scale variance range (%)
            scaleMax: 104,
            flipEnabled: true,    // allow horizontal flips
            flipChancePct: 30,    // % of shots that get flipped when enabled
            shuffle: true         // randomize the playback ORDER of the shots
        },
        // Scene Split: same shot-boundary detection as Scene Scatter, but only
        // razors at the boundaries — no scale/flip/shuffle, order untouched.
        split: {
            threshold: 0.3,
            minShotFrames: 12
        },
        // Vocal cleanup: one click stacks native Premiere audio effects onto
        // the SELECTED audio clips, IN THIS ORDER (top = added first = earliest
        // in the chain). `name` must match Premiere's registered audio-effect
        // name exactly (see "List audio FX" debug dump); `label` is just the
        // friendly name shown in settings; optional `preset` is a saved
        // .prfpset whose settings get applied (how we bake in Vocal Enhancer
        // "Low Tone", the EQ's tamed highs, gate thresholds, etc.).
        vocal: {
            effects: [
                { name: "DeEsser", label: "De-esser", enabled: true },
                { name: "Parametric Equalizer", label: "Vocal Enhancer (EQ)", enabled: true },
                { name: "Vocal Enhancer", label: "Vocal Enhancer (effect)", enabled: true },
                { name: "Dynamics", label: "Noise Gate", enabled: false }
            ]
        },
        // Curve presets (cubic bezier control points, both axes in 0..1-ish space).
        // Seeded from CurvePilot's built-ins; editable/duplicable in settings,
        // stored here so they export/import with the rest of the settings.
        curves: [
            { id: "linear", name: "Linear", cp1: { x: 0.00, y: 0.00 }, cp2: { x: 1.00, y: 1.00 } },
            { id: "smooth", name: "Smooth (ease in-out)", cp1: { x: 0.42, y: 0.00 }, cp2: { x: 0.58, y: 1.00 } },
            { id: "ease-in", name: "Ease in", cp1: { x: 0.42, y: 0.00 }, cp2: { x: 1.00, y: 1.00 } },
            { id: "ease-out", name: "Ease out", cp1: { x: 0.00, y: 0.00 }, cp2: { x: 0.58, y: 1.00 } },
            { id: "punch", name: "Punch (fast settle)", cp1: { x: 0.18, y: 0.90 }, cp2: { x: 0.30, y: 1.00 } },
            { id: "whip", name: "Whip", cp1: { x: 0.16, y: 1.00 }, cp2: { x: 0.30, y: 1.00 } }
        ],
        macros: [
            {
                id: "rizz",
                name: "RIZZ",
                // Fold is a Film Impact video TRANSITION (lives on the cut),
                // not a clip effect — slots hold a transition name, not a preset.
                intro: { enabled: true, label: "Intro transition", transition: "Fold Motion", durationSec: 0.7 },
                outro: { enabled: true, label: "Outro transition", transition: "Fold Motion", durationSec: 0.7 },
                always: [
                    { enabled: true, label: "3G Wonder Glow", preset: "presets/wonder-glow.prfpset" }
                ],
                optional: [
                    { enabled: false, label: "Lil Shake", preset: "presets/lil-shake.prfpset" }
                ],
                sfx: [
                    { enabled: true, label: "Fold SFX at clip start", file: "sfx/fold-in.wav", align: "start", offset: 0 },
                    { enabled: true, label: "Fold SFX at clip end", file: "sfx/fold-in.wav", align: "end", offset: 0 }
                ]
            }
        ],
        // Custom one-click buttons — the generalized Lil Shake. Each button
        // applies its items to the SELECTED clips. Item kinds: "preset"
        // (a .prfpset), "effect" (installed effect by exact name, default
        // settings), "transition" (video only: name + durationSec + atStart/
        // atEnd). target "video" routes through the macro engine (effects +
        // transitions); "audio" routes through the audio-effect engine.
        customButtons: [
            {
                id: "lilshake", emoji: "🫨", name: "Lil Shake", target: "video",
                items: [{ kind: "preset", preset: "presets/lil-shake.prfpset" }]
            }
        ]
    };

    function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

    function normalize(settings) {
        // Lil Shake moved into customButtons. Remove the old visibility flag
        // from migrated settings so it cannot imply that it still controls the
        // button.
        if (settings && settings.buttons && settings.buttons.hasOwnProperty("lilshake")) {
            delete settings.buttons.lilshake;
        }
        // DeepSeek is retiring the deepseek-chat alias. Preserve other
        // providers' model choices, but migrate that alias on DeepSeek's own
        // endpoint to its current non-thinking replacement.
        if (settings && settings.ai &&
                /^https?:\/\/api\.deepseek\.com(?:\/|$)/i.test(String(settings.ai.baseUrl || "")) &&
                settings.ai.model === "deepseek-chat") {
            settings.ai.model = "deepseek-v4-flash";
        }
        return settings;
    }

    function ensurePrivateDataDir() {
        if (!fs) return;
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 448 }); // 0700
        try { fs.chmodSync(dataDir, 448); } catch (e) { }
    }

    // Fill any keys missing from stored settings with defaults (arrays are
    // taken as-is from the stored side so user macro edits survive).
    function merge(base, over) {
        if (over === undefined || over === null) return clone(base);
        if (base instanceof Array || over instanceof Array) return clone(over);
        if (typeof base !== "object" || typeof over !== "object") return clone(over);
        var out = {};
        var k;
        for (k in base) {
            if (base.hasOwnProperty(k)) out[k] = merge(base[k], over[k]);
        }
        for (k in over) {
            if (over.hasOwnProperty(k) && !base.hasOwnProperty(k)) out[k] = clone(over[k]);
        }
        return out;
    }

    function load() {
        try {
            if (fs && fs.existsSync(settingsFile)) {
                return normalize(merge(DEFAULTS, JSON.parse(fs.readFileSync(settingsFile, "utf8"))));
            }
            var stored = window.localStorage.getItem(LS_KEY);
            if (stored) return normalize(merge(DEFAULTS, JSON.parse(stored)));
        } catch (e) {
            // Corrupt settings — fall through to defaults rather than dying.
        }
        return normalize(clone(DEFAULTS));
    }

    function save(settings) {
        var json = JSON.stringify(settings, null, 2);
        try {
            if (fs) {
                ensurePrivateDataDir();
                fs.writeFileSync(settingsFile, json, { encoding: "utf8", mode: 384 }); // 0600
                try { fs.chmodSync(settingsFile, 384); } catch (eMode) { }
                return true;
            }
        } catch (e) { }
        try {
            window.localStorage.setItem(LS_KEY, json);
            return true;
        } catch (e2) {
            return false;
        }
    }

    function exportTo(path, settings) {
        if (!fs) throw new Error("Node.js unavailable — cannot export.");
        var exported = normalize(clone(settings));
        // Settings exports are commonly shared for troubleshooting. Never put
        // the API key in one; the user can enter it again after importing.
        if (exported.ai) exported.ai.apiKey = "";
        fs.writeFileSync(path, JSON.stringify(exported, null, 2), { encoding: "utf8", mode: 384 });
        try { fs.chmodSync(path, 384); } catch (eMode) { }
    }

    function importFrom(path) {
        if (!fs) throw new Error("Node.js unavailable — cannot import.");
        var parsed = JSON.parse(fs.readFileSync(path, "utf8"));
        return normalize(merge(DEFAULTS, parsed));
    }

    // Where user-picked preset/SFX files get copied so the extension folder
    // itself stays read-only-safe.
    function userAssetsDir() {
        var dir = dataDir + "/user-assets";
        if (fs && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        return dir;
    }

    function copyToUserAssets(sourcePath) {
        if (!fs) throw new Error("Node.js unavailable — cannot copy files.");
        var base = sourcePath.replace(/\\/g, "/").split("/").pop();
        var dest = userAssetsDir() + "/" + base;
        if (fs.existsSync(dest)) {
            var dot = base.lastIndexOf(".");
            var stem = dot > 0 ? base.slice(0, dot) : base;
            var ext = dot > 0 ? base.slice(dot) : "";
            dest = userAssetsDir() + "/" + stem + "-" + Date.now() + ext;
        }
        fs.copyFileSync(sourcePath, dest);
        return dest;
    }

    return {
        load: load,
        save: save,
        exportTo: exportTo,
        importFrom: importFrom,
        copyToUserAssets: copyToUserAssets,
        defaults: function () { return normalize(clone(DEFAULTS)); },
        settingsFilePath: function () { return settingsFile; }
    };
}());
