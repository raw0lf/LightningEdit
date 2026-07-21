// Lightning Edit 2.0 — OpenAI-compatible LLM client (BYO key).
// One integration for any provider exposing /chat/completions: DeepSeek,
// OpenAI, Gemini's OpenAI endpoint, local servers. Uses Node https directly,
// with curl as a transport fallback for Adobe CEP builds whose embedded Node
// occasionally fails TLS sockets with EBADF.
var LELlm = (function () {
    'use strict';
    var nodeRequire = (window.cep_node && window.cep_node.require) ||
        (typeof require === "function" ? require : null);
    var https = nodeRequire ? nodeRequire("https") : null;
    var http = nodeRequire ? nodeRequire("http") : null;
    var urlMod = nodeRequire ? nodeRequire("url") : null;
    var cp = nodeRequire ? nodeRequire("child_process") : null;
    var fs = nodeRequire ? nodeRequire("fs") : null;
    var os = nodeRequire ? nodeRequire("os") : null;
    var pathMod = nodeRequire ? nodeRequire("path") : null;
    var BufferCtor = nodeRequire ? nodeRequire("buffer").Buffer : null;

    function configured(ai) {
        return !!(ai && ai.baseUrl && ai.apiKey && ai.model);
    }

    function requestSpec(ai, messages, opts) {
        var base = ai.baseUrl.replace(/\/+$/, "");
        // Accept bases with or without /v1 (DeepSeek works both ways;
        // OpenAI needs /v1).
        var endpointPath = /\/v\d+$/.test(base) ? "/chat/completions" : "/v1/chat/completions";
        var parsed = urlMod.parse(base);
        var payload = {
            model: ai.model,
            messages: messages,
            temperature: (opts && opts.temperature !== undefined) ? opts.temperature : 0.7,
            stream: false
        };
        // DeepSeek V4 defaults to thinking mode. Lightning Edit needs a short,
        // direct JSON/text answer, matching the old deepseek-chat behavior.
        if (/api\.deepseek\.com$/i.test(parsed.hostname || "") && /^deepseek-v4-/i.test(ai.model)) {
            payload.thinking = { type: "disabled" };
        }
        return {
            parsed: parsed,
            isHttps: parsed.protocol !== "http:",
            endpoint: base + endpointPath,
            path: (parsed.path && parsed.path !== "/" ? parsed.path.replace(/\/+$/, "") : "") + endpointPath,
            body: JSON.stringify(payload)
        };
    }

    function transportError(message, cause) {
        var err = new Error(message);
        err.transportFailure = true;
        if (cause && cause.code) err.code = cause.code;
        return err;
    }

    function requestWithNode(spec, ai) {
        return new Promise(function (resolve, reject) {
            var client = spec.isHttps ? https : http;
            if (!client || !BufferCtor) {
                reject(transportError("CEP Node networking is unavailable."));
                return;
            }
            var req;
            try {
                req = client.request({
                    hostname: spec.parsed.hostname,
                    port: spec.parsed.port || (spec.isHttps ? 443 : 80),
                    path: spec.path,
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "Authorization": "Bearer " + ai.apiKey,
                        "Content-Length": BufferCtor.byteLength(spec.body)
                    },
                    timeout: 120000
                }, function (res) {
                    var data = "";
                    res.on("data", function (d) { data += d; });
                    res.on("end", function () { resolve({ statusCode: res.statusCode, data: data, transport: "node" }); });
                });
                req.on("timeout", function () { req.destroy(new Error("request timed out after 120 seconds")); });
                req.on("error", function (e) {
                    reject(transportError("CEP Node HTTPS failed: " + (e.message || e.toString()), e));
                });
                req.write(spec.body);
                req.end();
            } catch (e) {
                reject(transportError("CEP Node HTTPS failed: " + (e.message || e.toString()), e));
            }
        });
    }

    function curlConfigValue(value) {
        return String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/[\r\n]/g, "");
    }

    function requestWithCurl(spec, ai) {
        return new Promise(function (resolve, reject) {
            if (!cp || !fs || !os || !pathMod) {
                reject(new Error("curl fallback is unavailable in this panel."));
                return;
            }
            var tempDir = null;
            var bodyPath = null;
            function cleanup() {
                if (bodyPath) { try { fs.unlinkSync(bodyPath); } catch (eU) { } bodyPath = null; }
                if (tempDir) { try { fs.rmdirSync(tempDir); } catch (eR) { } tempDir = null; }
            }
            try {
                tempDir = fs.mkdtempSync(pathMod.join(os.tmpdir(), "lightningedit-llm-"));
                try { fs.chmodSync(tempDir, 448); } catch (eMode) { }
                bodyPath = pathMod.join(tempDir, "request.json");
                fs.writeFileSync(bodyPath, spec.body, { encoding: "utf8", mode: 384 });

                var marker = "\n__LE_HTTP_STATUS__:";
                var curlCmd = os.platform() === "win32" ? "curl.exe" : "/usr/bin/curl";
                var args = [
                    "--silent", "--show-error", "--location",
                    "--connect-timeout", "20", "--max-time", "120",
                    "--request", "POST",
                    "--header", "Content-Type: application/json",
                    "--data-binary", "@" + bodyPath,
                    "--write-out", marker + "%{http_code}",
                    "--config", "-",
                    spec.endpoint
                ];
                var proc = cp.spawn(curlCmd, args, { windowsHide: true });
                var stdout = "", stderr = "";
                proc.stdout.on("data", function (d) { stdout += d.toString(); });
                proc.stderr.on("data", function (d) { stderr += d.toString(); });
                proc.on("error", function (e) {
                    cleanup();
                    reject(new Error("curl failed to start: " + (e.message || e.toString())));
                });
                proc.on("close", function (code) {
                    cleanup();
                    var markerAt = stdout.lastIndexOf(marker);
                    if (code !== 0 || markerAt === -1) {
                        reject(new Error("curl exited " + code + ": " + stderr.slice(-300)));
                        return;
                    }
                    resolve({
                        statusCode: parseInt(stdout.slice(markerAt + marker.length), 10),
                        data: stdout.slice(0, markerAt),
                        transport: "curl"
                    });
                });
                proc.stdin.on("error", function () { });
                // Pass the secret through stdin so it never appears in curl's
                // process arguments or in the temporary request-body file.
                proc.stdin.end("header = \"Authorization: Bearer " + curlConfigValue(ai.apiKey) + "\"\n");
            } catch (e) {
                cleanup();
                reject(new Error("curl fallback setup failed: " + (e.message || e.toString())));
            }
        });
    }

    function parseResponse(response) {
        if (response.statusCode < 200 || response.statusCode >= 300) {
            throw new Error("LLM HTTP " + response.statusCode + ": " + response.data.slice(0, 300));
        }
        try {
            var parsedRes = JSON.parse(response.data);
            var content = parsedRes.choices && parsedRes.choices[0] &&
                parsedRes.choices[0].message && parsedRes.choices[0].message.content;
            if (!content) throw new Error("LLM returned no content: " + response.data.slice(0, 300));
            return content;
        } catch (e) {
            if (String(e.message).indexOf("LLM returned no content:") === 0) throw e;
            throw new Error("Unparseable LLM response: " + response.data.slice(0, 300));
        }
    }

    // chat(ai, messages) -> Promise<string> (assistant message content).
    function chat(ai, messages, opts) {
        if (!configured(ai)) {
            return Promise.reject(new Error("LLM not configured — set base URL, API key and model in Settings > AI."));
        }
        if (!urlMod) return Promise.reject(new Error("Node.js unavailable — cannot call the LLM."));
        var spec;
        try { spec = requestSpec(ai, messages, opts); }
        catch (e) { return Promise.reject(new Error("Invalid LLM configuration: " + e.message)); }

        return requestWithNode(spec, ai).catch(function (nodeError) {
            if (!nodeError.transportFailure) throw nodeError;
            return requestWithCurl(spec, ai).catch(function (curlError) {
                throw new Error(nodeError.message + "; curl fallback failed: " + curlError.message);
            });
        }).then(parseResponse);
    }

    // Best-effort repair of the JSON quirks LLMs commonly emit. Only touches
    // things that are unambiguously wrong in strict JSON, so a valid document
    // is left untouched.
    function repairJson(s) {
        return s
            // Smart quotes → straight quotes.
            .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
            // Trailing commas before a closing } or ].
            .replace(/,(\s*[}\]])/g, "$1")
            // Bare C0 control characters (unescaped newlines/tabs inside string
            // values are the usual "Unexpected token" culprit). Salvage-only,
            // runs after a strict parse already failed.
            .replace(/[\u0000-\u001F]/g, " ");
    }

    // Extract the first JSON object from an LLM reply that may wrap it in
    // ```json fences or prose. Tries a strict parse first, then a repaired
    // parse, so a single stray comma or smart quote doesn't sink a whole
    // Publish run.
    function extractJson(text) {
        var fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
        var candidate = fenced ? fenced[1] : text;
        var start = candidate.indexOf("{");
        var end = candidate.lastIndexOf("}");
        if (start === -1 || end <= start) throw new Error("No JSON object in the LLM reply.");
        var slice = candidate.slice(start, end + 1);
        try {
            return JSON.parse(slice);
        } catch (e1) {
            try {
                return JSON.parse(repairJson(slice));
            } catch (e2) {
                throw new Error(e1.message); // report the ORIGINAL parse error
            }
        }
    }

    return { chat: chat, configured: configured, extractJson: extractJson, repairJson: repairJson };
}());
