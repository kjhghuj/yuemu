import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { initializeYumu, type VideoQuote, type YumuApi, type YumuAdminApi } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput, startJob } from "../src/lib/generation";
import { TYPES } from "../src/lib/types";

const api = {
    quoteVideo: mock.fn<YumuApi["quoteVideo"]>(),
    createJob: mock.fn<YumuApi["createJob"]>(async () => { throw new Error("模拟提交"); }),
};
initializeYumu({ api: api as unknown as YumuApi, admin: {} as YumuAdminApi, mock: true });

test("结果节点等待报价时，旧定稿失效不得写入待提交状态或下单", async () => {
    const quote = { quote_id: "q", model_id: "happywan", video_mode: "happywan", can_generate: true } as const;
    const video = { id: "v", type: TYPES.referenceVideo, metadata: { yumu: { assetId: "video" } } };
    const images = { id: "i", type: TYPES.productImages, metadata: { yumu: { images: [{ assetId: "image" }] } } };
    const generator = { id: "g", type: TYPES.generator, metadata: { yumu: {} } };
    const transact = mock.fn();
    const ctx = {
        node: { id: "result", type: TYPES.result },
        getNode: () => generator,
        getNodes: () => [video, images, generator],
        getConnections: () => [video, images].map(node => ({ fromNodeId: node.id, toNodeId: "g" })),
        getSnapshot: () => ({ projectId: "project" }),
        transact, plugin: { canvas: () => ({ flush: async () => {} }) },
    } as unknown as CanvasNodeContext;
    const preview = { preview_id: "p", video_mode: "happywan", segments: [{ parameters: { model: "happywan" } }] };
    const director = { context: directorContext(generationInput(ctx, "g")), brief: "原稿", preview };
    const adopted = { director, approvedPreviewId: "p", brief: director.brief };
    for (const change of [
        () => ({ ...quote, model_id: "other" }),
        () => ({ ...quote, video_mode: "wan3" }),
        () => { generator.metadata.yumu = { ...adopted, ratio: "1:1" }; return quote; },
        () => { generator.metadata.yumu = { ...adopted, approvedPreviewId: null }; return quote; },
        () => { generator.metadata.yumu = { ...adopted, approvedPreviewId: null, automaticStoryboard: true }; return quote; },
        () => {
            const next = { ...director, preview: { ...preview, preview_id: "new" } };
            generator.metadata.yumu = { ...adopted, director: next, approvedPreviewId: "new" };
            return quote;
        },
        () => { video.metadata.yumu.assetId = "other"; return quote; },
    ]) {
        generator.metadata.yumu = adopted;
        api.quoteVideo.mock.mockImplementation(async () => change() as VideoQuote);
        await assert.rejects(startJob(ctx, "g"), /确认|重新预览/);
        assert.equal(transact.mock.callCount(), 0);
        assert.equal(api.createJob.mock.callCount(), 0);
    }
    video.metadata.yumu.assetId = "video";
    await assert.rejects(startJob(ctx, "g", { ...quote, model_id: "other" } as VideoQuote), /重新预览/);
    assert.equal(transact.mock.callCount(), 0);
    api.quoteVideo.mock.mockImplementation(async () => quote as VideoQuote);
    await assert.rejects(startJob(ctx, "g"), /模拟提交/);
    assert.equal(api.createJob.mock.calls[0].arguments[2], "p");
    // 响应丢失后的重试必须使用原提交编号，即使当前画布已变化。
    generator.metadata.yumu = { pendingQuoteId: "q0", pendingKey: "key", pendingPreviewId: "p0" };
    await assert.rejects(startJob(ctx, "g"), /模拟提交/);
    assert.deepEqual(api.createJob.mock.calls[1].arguments, ["q0", "key", "p0"]);
});
