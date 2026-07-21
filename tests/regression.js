#!/usr/bin/env node

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.resolve(__dirname, "..");

function makeTime() {
    function Time() {
        this.seconds = 0;
        this.ticks = "0";
    }
    return Time;
}

function loadHost() {
    const context = {
        JSON,
        Math,
        String,
        Number,
        Boolean,
        Array,
        Object,
        Date,
        RegExp,
        Error,
        isFinite,
        parseFloat,
        parseInt,
        Time: makeTime(),
        app: {},
        qe: { project: {} }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(root, "script.jsx"), "utf8"), context, { filename: "script.jsx" });
    return context;
}

function testHostContracts() {
    const h = loadHost();

    assert.strictEqual(h.LE__qeNamedObject({}), null, "QE placeholders must be rejected");
    const named = { name: "FI: Fold Motion" };
    assert.strictEqual(h.LE__qeNamedObject(named), named, "named QE descriptors must be accepted");

    const transitionCalls = [];
    h.qe.project.getVideoTransitionByName = function (name) {
        transitionCalls.push(name);
        return name === "FI: Fold Motion" ? { name: name } : {};
    };
    assert.strictEqual(h.LE__findTransition("Fold Motion").name, "FI: Fold Motion");
    assert.deepStrictEqual(transitionCalls, ["Fold Motion", "FI Fold Motion", "Impact Fold Motion", "FI: Fold Motion"]);

    const audioCalls = [];
    h.qe.project.getAudioEffectByName = function (name) {
        audioCalls.push(name);
        return name === "Real DeEsser" ? { name: name } : {};
    };
    assert.strictEqual(h.LE__findAudioEffect("DeEsser", ["DeEsser", "Real DeEsser"]).name, "Real DeEsser");
    assert.deepStrictEqual(audioCalls, ["DeEsser", "Real DeEsser"]);

    const appClip = {
        name: "target.mov",
        start: { ticks: "100", seconds: 1 },
        end: { ticks: "200", seconds: 2 }
    };
    const empty = { type: "Empty", name: "", start: { ticks: "100", seconds: 1 }, end: { ticks: "200", seconds: 2 } };
    const exact = { type: "Clip", name: "target.mov", start: { ticks: "100", seconds: 1 }, end: { ticks: "200", seconds: 2 } };
    function track() {
        return { numItems: 2, getItemAt: function (i) { return i === 0 ? empty : exact; } };
    }
    h.qe.project.getActiveSequence = function () {
        return { getVideoTrackAt: track, getAudioTrackAt: track };
    };
    assert.strictEqual(h.LE__qeClipForAppClip(0, appClip), exact, "video matching must skip Empty items");
    assert.strictEqual(h.LE__qeAudioClipForAppClip(0, appClip), exact, "audio matching must skip Empty items");

    h.LE__findTransition = function () { return { name: "Fold Motion" }; };
    h.LE__qeClipForAppClip = function () { return { addTransition: function () { return false; } }; };
    const rejectedBatch = { actions: [] };
    assert.throws(function () {
        h.LE__applyTransition({ trackIndex: 0, clip: appClip }, { name: "Fold Motion", position: "start", durationSec: 0 }, rejectedBatch);
    }, /refused to attach/);
    assert.strictEqual(rejectedBatch.actions.length, 0, "failed transitions must not be journaled");

    h.LE__qeClipForAppClip = function () { return { addTransition: function () { return true; } }; };
    const acceptedBatch = { actions: [] };
    h.LE__applyTransition({ trackIndex: 0, clip: appClip }, { name: "Fold Motion", position: "start", durationSec: 0 }, acceptedBatch);
    assert.strictEqual(acceptedBatch.actions.length, 1, "successful transitions must be journaled");

    h.app.enableQE = function () {};
    h.LE__seq = function () { return { audioTracks: {} }; };
    h.LE__selectedAudioClips = function () { return [{ trackIndex: 0, clip: appClip }]; };
    h.LE__qeAudioClipForAppClip = function () { return { addAudioEffect: function () { return false; } }; };
    h.LE__findAudioEffect = function () { return { name: "DeEsser" }; };
    h.LE_journal = [];
    const audioResult = JSON.parse(h.LE_applyAudioEffects(JSON.stringify({ effects: [{ name: "DeEsser" }] })));
    assert.strictEqual(audioResult.ok, false, "a completely rejected audio-effect run must be an error");
    assert.match(audioResult.error, /No audio effects were attached/);
    assert.strictEqual(h.LE_journal.length, 0, "rejected audio effects must not be journaled");

    const source = fs.readFileSync(path.join(root, "script.jsx"), "utf8");
    assert.match(source, /if \(!qeClip\.addVideoEffect\(blurEffect\)\)/, "Blurify must check addVideoEffect");
    assert.match(source, /if \(!qeClip\.addVideoEffect\(flipFx\)\).*Horizontal Flip/, "Scatter must check addVideoEffect");
    assert.doesNotMatch(source, /qeClip\.addAudioEffect\(eff\);\s*batch\.actions\.push/, "audio effects must not be journaled without checking the result");
}

function testSettingsSecurity() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lightningedit-settings-test-"));
    const localStorage = {
        values: {},
        getItem: function (key) { return this.values[key] || null; },
        setItem: function (key, value) { this.values[key] = value; }
    };
    function CSInterface() {}
    CSInterface.prototype.getSystemPath = function () { return temp; };
    const context = {
        JSON,
        window: { cep_node: { require: require }, localStorage: localStorage },
        CSInterface,
        SystemPath: { USER_DATA: "userData" }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(root, "js/settings.js"), "utf8"), context, { filename: "settings.js" });

    const settings = context.LESettings.defaults();
    assert.strictEqual(settings.buttons.lilshake, undefined, "legacy Lil Shake visibility flag must be removed");
    assert.strictEqual(settings.ai.model, "deepseek-v4-flash", "new DeepSeek installs must use the current model");
    settings.ai.apiKey = "unit-test-value";
    assert.strictEqual(context.LESettings.save(settings), true);

    const settingsPath = context.LESettings.settingsFilePath();
    assert.strictEqual(fs.statSync(settingsPath).mode & 0o777, 0o600, "settings must be owner-readable only");
    assert.strictEqual(fs.statSync(path.dirname(settingsPath)).mode & 0o777, 0o700, "settings directory must be private");
    assert.strictEqual(JSON.parse(fs.readFileSync(settingsPath, "utf8")).ai.apiKey, "unit-test-value");

    const exportPath = path.join(temp, "export.json");
    context.LESettings.exportTo(exportPath, settings);
    assert.strictEqual(JSON.parse(fs.readFileSync(exportPath, "utf8")).ai.apiKey, "", "exports must redact API keys");
    assert.strictEqual(fs.statSync(exportPath).mode & 0o777, 0o600, "exports must be owner-readable only");

    const legacyPath = path.join(temp, "legacy.json");
    fs.writeFileSync(legacyPath, JSON.stringify({
        buttons: { lilshake: true },
        ai: { baseUrl: "https://api.deepseek.com", model: "deepseek-chat" }
    }));
    const migrated = context.LESettings.importFrom(legacyPath);
    assert.strictEqual(migrated.buttons.lilshake, undefined, "imports must remove the legacy flag");
    assert.strictEqual(migrated.ai.model, "deepseek-v4-flash", "DeepSeek's retired alias must migrate");

    fs.writeFileSync(legacyPath, JSON.stringify({
        ai: { baseUrl: "http://localhost:11434", model: "deepseek-chat" }
    }));
    assert.strictEqual(context.LESettings.importFrom(legacyPath).ai.model, "deepseek-chat", "custom providers must keep their model choice");
    fs.rmSync(temp, { recursive: true, force: true });
}

testHostContracts();
testSettingsSecurity();
console.log("PASS: QE attachment contracts and settings security regressions");
