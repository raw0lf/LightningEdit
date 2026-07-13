// Lightning Edit 2.0 — panel<->host bridge.
// Every host entry point takes one JSON string and returns a JSON string
// {ok, data, error}. This wraps evalScript in a Promise and normalizes
// every failure mode into that same shape.
var LEBridge = (function () {
    'use strict';
    var cs = new CSInterface();

    function call(fn, payload) {
        return new Promise(function (resolve) {
            var arg = "";
            if (payload !== undefined) {
                var json = JSON.stringify(payload)
                    .replace(/\\/g, "\\\\")
                    .replace(/'/g, "\\'");
                arg = "'" + json + "'";
            }
            try {
                cs.evalScript(fn + "(" + arg + ")", function (res) {
                    if (!res || res === "undefined" || res === "null") {
                        resolve({ ok: false, error: "No response from host script (" + fn + ")." });
                        return;
                    }
                    if (String(res).indexOf("EvalScript error") !== -1) {
                        resolve({ ok: false, error: "Host script error — script.jsx failed to load or threw. Restart Premiere and check script.jsx." });
                        return;
                    }
                    try {
                        resolve(JSON.parse(res));
                    } catch (e) {
                        resolve({ ok: false, error: "Unparseable host response: " + String(res).slice(0, 200) });
                    }
                });
            } catch (e) {
                resolve({ ok: false, error: "Bridge error: " + e.message });
            }
        });
    }

    return { call: call };
}());
