// Lightning Edit 2.0 — OpenAI-compatible LLM client (BYO key).
// One integration for any provider exposing /chat/completions: DeepSeek,
// OpenAI, Gemini's OpenAI endpoint, local servers. Uses Node https directly
// (no SDK dependency; the extension stays a plain folder).
var LELlm = (function () {
    'use strict';
    var nodeRequire = (window.cep_node && window.cep_node.require) ||
        (typeof require === "function" ? require : null);
    var https = nodeRequire ? nodeRequire("https") : null;
    var http = nodeRequire ? nodeRequire("http") : null;
    var urlMod = nodeRequire ? nodeRequire("url") : null;

    function configured(ai) {
        return !!(ai && ai.baseUrl && ai.apiKey && ai.model);
    }

    // chat(ai, messages) -> Promise<string> (assistant message content).
    function chat(ai, messages, opts) {
        return new Promise(function (resolve, reject) {
            if (!https) { reject(new Error("Node.js unavailable — cannot call the LLM.")); return; }
            if (!configured(ai)) {
                reject(new Error("LLM not configured — set base URL, API key and model in Settings > AI."));
                return;
            }
            var base = ai.baseUrl.replace(/\/+$/, "");
            // Accept bases with or without /v1 (DeepSeek works both ways;
            // OpenAI needs /v1).
            var path = /\/v\d+$/.test(base) ? "/chat/completions" : "/v1/chat/completions";
            var parsed = urlMod.parse(base);
            var isHttps = parsed.protocol !== "http:";
            var body = JSON.stringify({
                model: ai.model,
                messages: messages,
                temperature: (opts && opts.temperature !== undefined) ? opts.temperature : 0.7,
                stream: false
            });
            var req = (isHttps ? https : http).request({
                hostname: parsed.hostname,
                port: parsed.port || (isHttps ? 443 : 80),
                path: (parsed.path && parsed.path !== "/" ? parsed.path.replace(/\/+$/, "") : "") + path,
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + ai.apiKey,
                    "Content-Length": Buffer.byteLength(body)
                },
                timeout: 120000
            }, function (res) {
                var data = "";
                res.on("data", function (d) { data += d; });
                res.on("end", function () {
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        reject(new Error("LLM HTTP " + res.statusCode + ": " + data.slice(0, 300)));
                        return;
                    }
                    try {
                        var parsedRes = JSON.parse(data);
                        var content = parsedRes.choices && parsedRes.choices[0] &&
                            parsedRes.choices[0].message && parsedRes.choices[0].message.content;
                        if (!content) { reject(new Error("LLM returned no content: " + data.slice(0, 300))); return; }
                        resolve(content);
                    } catch (e) {
                        reject(new Error("Unparseable LLM response: " + data.slice(0, 300)));
                    }
                });
            });
            req.on("timeout", function () { req.destroy(new Error("LLM request timed out (120s).")); });
            req.on("error", function (e) { reject(new Error("LLM request failed: " + e.message)); });
            req.write(body);
            req.end();
        });
    }

    // Extract the first JSON object from an LLM reply that may wrap it in
    // ```json fences or prose.
    function extractJson(text) {
        var fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
        var candidate = fenced ? fenced[1] : text;
        var start = candidate.indexOf("{");
        var end = candidate.lastIndexOf("}");
        if (start === -1 || end <= start) throw new Error("No JSON object in the LLM reply.");
        return JSON.parse(candidate.slice(start, end + 1));
    }

    return { chat: chat, configured: configured, extractJson: extractJson };
}());
