const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { allowLocalRequest, disabledVoiceRoute, disabledImageRoute, onlineQuery } = require("../server/local-policy.cjs");

test("local UI, same-origin API and native launch checks share the configured port", () => {
  for (const port of [1420, 15420]) {
    for (const name of ["localhost", "127.0.0.1"]) {
      const host = name + ":" + port;
      const origin = "http://" + host;
      assert.ok(allowLocalRequest({ method: "GET", headers: { host, "sec-fetch-site": "none" } }, port));
      assert.ok(allowLocalRequest({ method: "POST", headers: { host } }, port));
      assert.ok(allowLocalRequest({ method: "POST", headers: { host, origin, "sec-fetch-site": "same-origin" } }, port));
    }
  }
});

test("unknown hosts, cross-origin requests and opaque browser origins are refused", () => {
  const host = "127.0.0.1:15420";
  for (const headers of [
    {}, { host: "localhost:1420" }, { host: "other.example:15420" },
    { host, origin: "null" }, { host, origin: "http://localhost:15420" },
    { host, origin: "http://127.0.0.1:15421" }, { host, "sec-fetch-site": "same-site" },
    { host, "sec-fetch-site": "cross-site" },
  ]) {
    for (const method of ["GET", "POST", "OPTIONS"]) assert.equal(allowLocalRequest({ method, headers }, 15420), false);
  }
});

test("Vite development proxy exception is confined to the existing development pair", () => {
  const headers = { host: "127.0.0.1:1422", origin: "http://localhost:1420", "sec-fetch-site": "same-origin" };
  assert.ok(allowLocalRequest({ method: "POST", headers }, 1422));
  assert.equal(allowLocalRequest({ method: "POST", headers: { ...headers, host: "127.0.0.1:15420" } }, 15420), false);
});

test("voice synthesis and clips are disabled while dictation stays available", () => {
  for (const route of ["/api/tts/start", "/api/tts/download-model", "/tts-outputs/sample.wav"]) {
    assert.equal(disabledVoiceRoute(route), true);
  }
  assert.equal(disabledVoiceRoute("/api/speech/transcribe?save=false"), false);
});

test("image generation is disabled independently from vision and text model management", () => {
  for (const route of ["/v1/images/generations", "/sdapi/v1/txt2img", "/api/openvino-generate",
    "/api/download-backend", "/api/download-model", "/api/download-openvino-model",
    "/api/restart-backend", "/api/import-model?filename=x.gguf", "/api/save-output"]) {
    assert.equal(disabledImageRoute(route), true, route);
  }
  for (const route of ["/api/llm/chat", "/api/llm/start", "/api/llm/download-model", "/api/llm/import-model",
    "/api/llm/delete-model", "/api/download-progress", "/api/cancel-download", "/api/backend-status",
    "/api/speech/transcribe?save=false", "/api/library/pdf/example"]) {
    assert.equal(disabledImageRoute(route), false, route);
  }
});

test("Windows launch and setup keep the reduced runtime usable", () => {
  const read = file => fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
  const launcher = read("windows.bat");
  assert.doesNotMatch(launcher, /TTS_RUNTIME|sd-vulkan|sd-cuda|taskkill/i);
  assert.match(launcher, /LLM_CPU_BACKEND/);
  assert.match(launcher, /SPEECH_BACKEND/);
  const setup = read("scripts/setup/setup.ps1");
  assert.match(setup, /\$imageGeneration = \$false/);
  assert.equal(setup.match(/if \(-not \$imageGeneration\)/g)?.length, 2);
  assert.doesNotMatch(read("app/frontend/vite.config.js"), /:8080|sdapi|txt2img/);
});

test("chat requires an explicit reviewed query and carries it separately from local text", async t => {
  for (const value of [undefined, "", " ", "q".repeat(301), ["a"]]) assert.throws(() => onlineQuery(value), /Review/);
  const { chatWithLlm, streamChatWithLlm } = await import("../../app/frontend/src/services/api.js");
  t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, "/api/llm/chat");
    const body = JSON.parse(options.body);
    if (body.useWeb) assert.equal(onlineQuery(body.webQuery), "garden soil");
    else assert.equal(body.webQuery, undefined);
    return body.stream ? new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
      : Response.json({ choices: [{ message: { content: "ok" } }] });
  });
  for (const chat of [chatWithLlm, streamChatWithLlm]) {
    for (const useWeb of [true, false]) {
      await chat([{ role: "user", content: "private draft\n[Attached File: personal]" }], { useWeb, webQuery: "garden soil" });
    }
  }
});

test("server uses loopback and leaves no wildcard browser grants or disk search cache", () => {
  const server = fs.readFileSync(path.join(__dirname, "../server/serve.cjs"), "utf8");
  const search = fs.readFileSync(path.join(__dirname, "../search/core.js"), "utf8");
  assert.match(server, /server\.listen\(PORT_FRONTEND, "127\.0\.0\.1"/);
  assert.doesNotMatch(server, /Access-Control-Allow-Origin|WEB_SEARCH_CACHE|\[web-search\] Query/);
  assert.doesNotMatch(search, /readCache|writeCache/);
});

test("local chat stays on the local API and malformed stream events do not log private content", async t => {
  const { streamChatWithLlm } = await import("../../app/frontend/src/services/api.js");
  const logs = [], urls = [];
  t.mock.method(console,"warn",(...args)=>logs.push(args.map(String).join(" ")));
  t.mock.method(global,"fetch",async (url,options)=>{
    urls.push(url);
    const body = JSON.parse(options.body);
    assert.equal(body.useWeb,false);
    assert.equal(body.webQuery,undefined);
    return new Response('data: PRIVATE_MARKER invalid\n\ndata: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: [DONE]\n\n');
  });
  await streamChatWithLlm([{role:"user",content:"PRIVATE_MARKER"}],{webQuery:"PRIVATE_MARKER"});
  assert.deepEqual(urls,["/api/llm/chat"]);
  assert.equal(logs.length,1);
  assert.doesNotMatch(logs.join(" "),/PRIVATE_MARKER/);
});
