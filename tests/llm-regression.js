#!/usr/bin/env node

"use strict";

const assert = require("assert");
const childProcess = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const vm = require("vm");

const root = path.resolve(__dirname, "..");

function failingNetworkModule() {
    return {
        request: function () {
            const handlers = {};
            const req = {
                on: function (name, fn) { handlers[name] = fn; return req; },
                write: function () {},
                end: function () {
                    process.nextTick(function () {
                        const err = new Error("connect EBADF 127.0.0.1");
                        err.code = "EBADF";
                        handlers.error(err);
                    });
                },
                destroy: function (err) { if (handlers.error) handlers.error(err); }
            };
            return req;
        }
    };
}

async function main() {
    let receivedAuth = "";
    let receivedBody = null;
    const server = http.createServer(function (req, res) {
        receivedAuth = req.headers.authorization || "";
        let body = "";
        req.on("data", function (d) { body += d; });
        req.on("end", function () {
            receivedBody = JSON.parse(body);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ choices: [{ message: { content: "fallback-ok" } }] }));
        });
    });
    await new Promise(function (resolve) { server.listen(0, "127.0.0.1", resolve); });

    const spawnedArgs = [];
    const wrappedChildProcess = {
        spawn: function (command, args, options) {
            spawnedArgs.push([command].concat(args));
            return childProcess.spawn(command, args, options);
        }
    };
    const customRequire = function (name) {
        if (name === "https" || name === "http") return failingNetworkModule();
        if (name === "child_process") return wrappedChildProcess;
        return require(name);
    };
    const context = {
        JSON,
        Promise,
        Error,
        String,
        parseInt,
        window: { cep_node: { require: customRequire } }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(root, "js/llm.js"), "utf8"), context, { filename: "llm.js" });

    const secret = "private-unit-test-key";
    const port = server.address().port;
    const content = await context.LELlm.chat({
        baseUrl: "http://127.0.0.1:" + port,
        apiKey: secret,
        model: "test-model"
    }, [{ role: "user", content: "hello" }]);

    assert.strictEqual(content, "fallback-ok");
    assert.strictEqual(receivedAuth, "Bearer " + secret, "curl fallback must send authorization");
    assert.strictEqual(receivedBody.model, "test-model");
    assert.strictEqual(receivedBody.messages[0].content, "hello");
    assert.ok(spawnedArgs.length > 0, "curl fallback must run after EBADF");
    assert.strictEqual(spawnedArgs.join(" ").includes(secret), false, "API key must not appear in process arguments");

    await new Promise(function (resolve) { server.close(resolve); });
    console.log("PASS: CEP EBADF falls back to curl without exposing the API key in argv");
}

main().catch(function (err) {
    console.error(err.stack || err);
    process.exitCode = 1;
});
