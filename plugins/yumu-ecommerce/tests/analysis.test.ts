import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { CanvasDocumentOp, CanvasNodeContext, CanvasNodeData } from "@infinite-canvas/plugin-sdk";
import { ApiError, initializeYumu, type DirectorTask, type YumuApi, type YumuAdminApi } from "@infinite-canvas/yumu-client";
import { matches, startAnalysis } from "../src/lib/analysis";
import { directorContext, generationInput } from "../src/lib/generation";
import { read, type GeneratorData, type ProductImagesData } from "../src/lib/node-data";
import { restoreAnalysis } from "../src/lib/restore-analysis";
import { TYPES } from "../src/lib/types";

const steps: string[] = [];
const start = mock.fn<YumuApi["startAnalysis"]>(async input => {
    steps.push("start");
    return { ...input, status: "queued", created_at: new Date().toISOString(), version: 1, parts: {} } as DirectorTask;
});
let missing = false;
initializeYumu({ api: {
    startAnalysis: start,
    watchAnalysis: async () => {},
    listAssets: async () => ["v", "main", "detail"].filter(id => !(missing && id === "main")).map(id => ({
        id, status: "ready", url: "temporary", expires_at: new Date(Date.now() + 60000).toISOString(),
    })),
} as unknown as YumuApi, admin: {} as YumuAdminApi, mock: true });

function canvas() {
    const nodes = [
        { id: "v", type: TYPES.referenceVideo, metadata: { yumu: { assetId: "v" } } },
        { id: "i", type: TYPES.productImages, metadata: { yumu: { images: [{ assetId: "main" }, { assetId: "detail", purpose: "纹理" }] } } },
        { id: "g", type: TYPES.generator, metadata: { yumu: { brief: "慢推" } } },
        { id: "r", type: TYPES.review, metadata: { yumu: {} } },
    ].map(n => ({ ...n, position: { x: 50, y: 40 }, width: 300 })) as CanvasNodeData[];
    const edges = ["v", "i", "g"].map(fromNodeId => ({ fromNodeId, toNodeId: fromNodeId === "g" ? "r" : "g" }));
    const getNode = (id: string) => nodes.find(n => n.id === id)!;
    const transact = mock.fn(async (ops: CanvasDocumentOp[]) => {
        steps.push("write");
        for (const op of ops) {
            if (op.type === "update_node") getNode(op.id).metadata = op.metadata;
            if (op.type === "add_node") nodes.push(op.node);
            if (op.type === "connect_nodes") edges.push(op.connection);
        }
    });
    const host = {
        signal: new AbortController().signal, transact, getSnapshot: () => ({ projectId: "demo", nodes, viewport: { x: 0, y: 0, k: 1 } }),
        flush: async () => { steps.push("flush"); },
    };
    const ctx = { ...host, node: nodes[2], getNode, getNodes: () => nodes, getConnections: () => edges,
        scope: new AbortController(), plugin: { canvas: () => host } } as unknown as CanvasNodeContext;
    return { ctx, nodes, edges, transact };
}

test("重复点击只创建一次，先展开审核并保存编号，迟到的分析不能覆盖新版本或手改稿", async () => {
    const { ctx, nodes } = canvas();
    await Promise.all([startAnalysis(ctx, "r", "慢推", true), startAnalysis(ctx, "r", "慢推", true)]);
    assert.deepEqual(steps, ["write", "flush", "start"]);
    const task = await start.mock.calls[0].result!;
    const data = read<GeneratorData>(nodes[3]);
    assert.ok(data.openReview);
    assert.equal(matches(ctx, task), true);
    data.analysisId = "another";
    assert.equal(matches(ctx, task), false);
    data.analysisId = task.id;
    read<GeneratorData>(nodes[2]).brief = "改为横移";
    assert.equal(matches(ctx, task), false);
    read<GeneratorData>(nodes[2]).brief = "慢推";
    data.director = { context: task.source.context, messages: [], brief: "手稿" };
    assert.equal(matches(ctx, task), false);
});

test("审核允许提示词覆盖默认语言，原样提交口播和字幕要求", async () => {
    const { ctx, nodes } = canvas();
    const settings = read<GeneratorData>(nodes[2]);
    settings.language = "ms";
    for (const brief of ["英语口播", "马来语字幕，英语口播", "不要口播，保留原片背景音"]) {
        settings.brief = brief;
        await startAnalysis(ctx, "r", brief, true);
        const { request, source } = start.mock.calls.at(-1)!.arguments[0];
        assert.equal(source.brief, brief);
        assert.equal(request.brief, brief + "\n辅助图用途：<图片2> 仅参考纹理。");
        assert.equal(request.language, "ms");
        assert.deepEqual(generationInput(ctx, "r"), generationInput(ctx, "g"));
    }
});

test("校验失败的分镜只恢复为新组创作要求，不携带定稿或自动禁用口播", async t => {
    const { ctx, nodes } = canvas();
    await startAnalysis(ctx, "r", "慢推", true);
    const task = await start.mock.calls.at(-1)!.result!;
    task.status = "failed";
    task.stage = "validate";
    task.source.generator_brief = "创作马来语字幕，女声朗读字幕";
    task.source.brief = task.source.generator_brief + "\n不生成口播，保留环境音。";
    task.parts = { "draft:1": { stage: "draft", ordinal: 1, attempt: 1, complete: true,
        shots: [{ start_ms: 0, end_ms: 1000, direction: "手持手机", replacement: "替换为紫色挂绳" }] } };
    Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => null } });
    t.after(() => Reflect.deleteProperty(globalThis, "document"));
    await restoreAnalysis(ctx, task);
    const input = generationInput(ctx, nodes[7].id);
    assert.equal(input.language, task.request.language);
    assert.match(input.brief, /马来语字幕/);
    assert.match(input.brief, /紫色挂绳/);
    assert.doesNotMatch(input.brief, /不生成口播/);
    assert.equal(read<GeneratorData>(nodes[7]).director, undefined);
    assert.equal(read<GeneratorData>(nodes[2]).brief, "慢推");
});

test("导演分析因配额、请求大小或采购价被拒绝时保留上次分析和手改稿", async () => {
    const { ctx, nodes } = canvas();
    const data = read<GeneratorData>(nodes[3]);
    data.analysisId = "previous";
    data.director = { context: "original", brief: "慢推", messages: [], edits: ["原稿"] };
    for (const error of [
        new ApiError(429, "今日分析次数已用完", "DIRECTOR_ANALYSIS_LIMIT"),
        new ApiError(413, "输入过长", "DIRECTOR_BODY_LIMIT"),
        new ApiError(503, "缺少采购价", "DIRECTOR_COST_MISSING"),
    ]) {
        start.mock.mockImplementationOnce(async () => { throw error; });
        await assert.rejects(startAnalysis(ctx, "r", "重做", false), error);
        const latest = read<GeneratorData>(nodes[3]);
        assert.equal(latest.analysisId, "previous");
        assert.deepEqual(latest.director, data.director);
    }
});

test("恢复新组保留顺序、用途和原稿，缺失主图时不提交辅图", async t => {
    const { ctx, nodes, edges, transact } = canvas();
    await startAnalysis(ctx, "r", "慢推", true);
    const task = await start.mock.calls.at(-1)!.result!;
    task.status = "completed";
    task.result = { preview_id: "old", estimated_fen: 500, segments: [{ prompt: "分镜" }] } as DirectorTask["result"];
    Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => null } });
    t.after(() => Reflect.deleteProperty(globalThis, "document"));
    for (missing of [false, true]) {
        const n = nodes.length;
        const e = edges.length;
        await restoreAnalysis(ctx, task);
        assert.equal(transact.mock.calls.at(-1)!.arguments[0].length, 9);
        assert.equal(nodes.length, n + 5);
        assert.equal(edges.length, e + 4);
        assert.equal(new Set(nodes.map(node => node.id)).size, nodes.length);
        const group = nodes.slice(n);
        assert.ok(group[0].position.x > 350);
        const data = read<GeneratorData>(group[3]);
        assert.equal(data.director?.preview?.estimated_fen, null);
        assert.deepEqual(data.director?.edits, ["分镜"]);
        assert.equal(read<ProductImagesData>(group[1]).images?.[1].purpose, "纹理");
        assert.doesNotMatch(JSON.stringify(group), /temporary|analysisId|pendingKey|submittedPreviewId|outputId/);
        const input = generationInput(ctx, group[3].id);
        assert.deepEqual(input.image_asset_ids, missing ? [] : ["main", "detail"]);
        if (!missing) assert.equal(data.director?.context, directorContext(input));
    }
});
