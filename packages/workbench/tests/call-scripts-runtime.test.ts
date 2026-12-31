import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { test, type TestContext } from "node:test";
import { fetchChannelModels } from "@infinite-canvas/model-runtime/channels";
import { runScript, type ScriptHost } from "@infinite-canvas/model-runtime/script";
import type { ModelCallUpstream } from "@infinite-canvas/shared/model-calls";

const host: ScriptHost = {
    mapUrl: url => url,
    toBlob: async () => assert.fail(),
    toDataUrl: async () => assert.fail(),
    toPublicUrl: async () => assert.fail(),
};

async function fixture(t: TestContext, handle: RequestListener) {
    const server = createServer(handle).listen(0, "127.0.0.1");
    t.after(() => { server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

function run(baseUrl: string, body: string, traces: ModelCallUpstream[] = []) {
    return runScript({
        capability: "image",
        script: `async function main({ utils, baseUrl, apiKey }) { ${body} }`,
        config: { baseUrl, apiKey: "fixture-key", model: "fixture", systemPrompt: "", reasoningEffort: "auto" },
        onUpstream: entry => traces.push(entry),
    }, host);
}

test("调用脚本只为渠道同源地址自动鉴权，跨源下载不继承密钥", async t => {
    const requests: (string | undefined)[] = [];
    const media = await fixture(t, (req, res) => {
        requests.push(req.headers.authorization);
        res.end("{}");
    });
    const channel = await fixture(t, (req, res) => {
        requests.push(req.headers.authorization);
        if (req.url === "/v1/download") res.writeHead(302, { location: media });
        res.end("{}");
    });
    await run(channel, `
        await utils.http.get("/status");
        await utils.http.get(baseUrl + "/v1/download");
        await utils.http.get("${media}/file");
    `);
    assert.deepEqual(requests, ["Bearer fixture-key", "Bearer fixture-key", undefined, undefined]);
    await assert.rejects(run(channel, 'await utils.request({ url: "/v1/download", headers: { "x-api-key": apiKey } });'));
    await assert.rejects(run(channel, `await utils.request({ method: "get", url: "${media}/file", headers: { "x-goog-api-key": apiKey }, responseType: "blob" });`), { code: "MODEL_AUTH" });
    await assert.rejects(run(channel, `await utils.http.get("${media}/file", { headers: { Authorization: "bearer " + apiKey } });`), { code: "MODEL_AUTH" });
    await assert.rejects(run(channel, `await utils.stream({ url: "${media}/chat", headers: { "x-api-key": apiKey }, data: {} }, () => {});`), { code: "MODEL_AUTH" });
    assert.equal(requests.length, 5);
});

test("渠道列表和流式请求遇到跳转即停止", async t => {
    let hits = 0;
    const channel = await fixture(t, (req, res) => {
        if (req.url === "/moved") hits++;
        else res.writeHead(307, { location: "/moved" });
        res.end('{"models":[]}');
    });
    await assert.rejects(fetchChannelModels(channel, "fixture-key", "gemini"), { code: "MODEL_LIST_CONNECTION" });
    await assert.rejects(run(channel, 'await utils.stream({ url: "/chat", headers: { "x-goog-api-key": apiKey }, data: {} }, () => {});'));
    assert.equal(hits, 0);
});

test("调用记录隐藏表单、嵌套字段和签名链接中的凭据，保留用量及实际响应", async t => {
    const traces: ModelCallUpstream[] = [];
    const channel = await fixture(t, (_req, res) => {
        res.end(JSON.stringify({ access_token: "fixture-token", usage: { total_tokens: 12 } }));
    });
    const result = await run(channel, `
        const form = new FormData();
        form.set("api_key", apiKey);
        await utils.http.post("/upload?key=fixture-key", form);
        return utils.http.post("/generate", {
            nested: [{ password: "fixture-password" }],
            image: "https://user:fixture-pass@cdn.example/a.jpg?X-Amz-Signature=fixture-signature&size=1"
        });
    `, traces);
    assert.deepEqual(result, { access_token: "fixture-token", usage: { total_tokens: 12 } });
    assert.equal(traces.length, 2);
    assert.doesNotMatch(JSON.stringify(traces), /fixture-/);
    assert.deepEqual(traces[1].response, { access_token: "***", usage: { total_tokens: 12 } });
    assert.match(JSON.stringify(traces[1].body), /size=1/);
});
