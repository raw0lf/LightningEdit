// Lightning Edit 2.0 — .prfpset parser (panel side).
// A .prfpset is PremiereData XML. We extract, per saved effect:
//   - the effect's display name (used to add it via QE)
//   - every parameter in order, with the SAVED value (the StartKeyframe value;
//     CurrentValue is often stale/zeroed in exported presets)
// The host then adds the effect and replays the values onto the clip.
//
// Parameter control types we can set: 3 angle, 4 checkbox, 6 point,
// 7 dropdown, 8 slider. Skipped (structural or unsupported): 5 color (64-bit,
// loses precision in JS), 9 arbitrary data, 11/12/16 group markers.
var LEPresets = (function () {
    'use strict';
    var nodeRequire = (window.cep_node && window.cep_node.require) ||
        (typeof require === "function" ? require : null);
    var fs = nodeRequire ? nodeRequire("fs") : null;
    var cache = {};

    var SETTABLE_TYPES = { 3: true, 4: true, 6: true, 7: true, 8: true };

    function textOf(el, tagName) {
        if (!el) return null;
        var list = el.getElementsByTagName(tagName);
        if (!list || list.length === 0) return null;
        return list[0].textContent;
    }

    function parseParam(el, index) {
        if (!el) return { index: index, name: "", type: 0, set: false, value: null, point: false };
        var name = textOf(el, "Name") || "";
        var type = parseInt(textOf(el, "ParameterControlType") || "0", 10);
        var kf = textOf(el, "StartKeyframe");
        var set = false;
        var value = null;
        var point = false;
        if (kf && SETTABLE_TYPES[type]) {
            var token = kf.split(",")[1];
            if (token !== undefined) {
                if (type === 4) {
                    value = (token === "true");
                    set = true;
                } else if (type === 7) {
                    value = parseInt(token, 10);
                    set = !isNaN(value);
                } else if (type === 6) {
                    var xy = token.split(":");
                    if (xy.length === 2) {
                        value = [parseFloat(xy[0]), parseFloat(xy[1])];
                        point = true;
                        set = !isNaN(value[0]) && !isNaN(value[1]);
                    }
                } else { // 3 (angle) and 8 (slider)
                    value = parseFloat(token);
                    set = !isNaN(value);
                }
            }
        }
        return { index: index, name: name, type: type, set: set, value: value, point: point };
    }

    // QE looks effects up by their Effects-panel name, which usually matches
    // the preset's DisplayName — but plugin vendors sometimes prefix it.
    function candidatesFor(displayName) {
        return [
            displayName,
            "FI " + displayName,
            displayName + " FX",
            "FI: " + displayName + " FX"
        ];
    }

    function parseXml(xmlText) {
        var doc = new DOMParser().parseFromString(xmlText, "text/xml");
        if (doc.getElementsByTagName("parsererror").length > 0) {
            throw new Error("Not valid preset XML.");
        }

        // Index every element carrying an ObjectID so ObjectRefs can be resolved.
        var byId = {};
        var all = doc.getElementsByTagName("*");
        for (var i = 0; i < all.length; i++) {
            var id = all[i].getAttribute && all[i].getAttribute("ObjectID");
            if (id) byId[id] = all[i];
        }

        var effects = [];
        var filterPresets = doc.getElementsByTagName("FilterPreset");
        for (var f = 0; f < filterPresets.length; f++) {
            var fp = filterPresets[f];
            var compRefEl = fp.getElementsByTagName("Component")[0];
            if (!compRefEl) continue;
            var comp = byId[compRefEl.getAttribute("ObjectRef")];
            if (!comp) continue;

            var displayName = textOf(comp, "DisplayName");
            var matchName = textOf(comp, "MatchName");
            if (!displayName) continue;

            // <Param Index=".." ObjectRef=".."/> entries, ordered by Index.
            var paramEls = comp.getElementsByTagName("Param");
            var ordered = [];
            var p;
            for (p = 0; p < paramEls.length; p++) {
                ordered.push({
                    index: parseInt(paramEls[p].getAttribute("Index"), 10),
                    ref: paramEls[p].getAttribute("ObjectRef")
                });
            }
            ordered.sort(function (a, b) { return a.index - b.index; });

            var params = [];
            for (p = 0; p < ordered.length; p++) {
                params.push(parseParam(byId[ordered[p].ref], ordered[p].index));
            }

            effects.push({
                displayName: displayName,
                matchName: matchName,
                candidates: candidatesFor(displayName),
                params: params
            });
        }

        if (effects.length === 0) throw new Error("No effect presets found in file.");
        return effects;
    }

    // Parse a .prfpset file into an array of effect specs (usually one).
    function parseFile(absPath) {
        if (cache[absPath]) return cache[absPath];
        if (!fs) throw new Error("Node.js is not enabled in this panel — cannot read preset files.");
        var xmlText = fs.readFileSync(absPath, "utf8");
        var effects = parseXml(xmlText);
        cache[absPath] = effects;
        return effects;
    }

    function clearCache() { cache = {}; }

    return { parseFile: parseFile, parseXml: parseXml, clearCache: clearCache };
}());
