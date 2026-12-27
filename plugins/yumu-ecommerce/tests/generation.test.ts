import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { ApiError, initializeYumu, type VideoQuote, type YumuApi, type YumuAdminApi } from "@infinite-canvas/yumu-client";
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
    let changeDuringSave = false;
    const transact = mock.fn();
    const ctx = {
        node: { id: "result", type: TYPES.result },
        getNode: () => generator,
        getNodes: () => [video, images, generator],
        getConnections: () => [video, images].map(node => ({ fromNodeId: node.id, toNodeId: "g" })),
        getSnapshot: () => ({ projectId: "project" }),
        transact, plugin: { canvas: () => ({ flush: async () => { if (changeDuringSave) video.metadata.yumu.assetId = "other"; } }) },
    } as unknown as CanvasNodeContext;
    const preview = { preview_id: "p", video_mode: "happywan", segments: [{ parameters: { model: "happywan" } }] };
    const director = { context: directorContext(generationInput(ctx, "g")), messages: [], brief: "原稿", preview } as unknown as import("../src/lib/node-data").DirectorSession;
    generator.metadata.yumu = { director };
    await assert.rejects(startJob(ctx, "g"), /确认/);
    for (const changed of [{ ...quote, model_id: "other" }, { ...quote, video_mode: "wan3" }]) {
        await assert.rejects(startJob(ctx, "g", changed as VideoQuote, director), /重新预览/);
    }
    video.metadata.yumu.assetId = "other";
    await assert.rejects(startJob(ctx, "g", quote as VideoQuote, director), /确认/);
    video.metadata.yumu.assetId = "video";
    generator.metadata.yumu = { director: { ...director, edits: ["修改"] } };
    await assert.rejects(startJob(ctx, "g", quote as VideoQuote, director), /确认/);
    assert.equal(transact.mock.callCount(), 0);
    generator.metadata.yumu = { director };
    for (const extra of [{ uploading: true }, { assetId: "bad", error: "未通过" }]) {
        Object.assign(images.metadata.yumu, { images: [{ assetId: "image" }, extra] });
        assert.ok(generationInput(ctx, "g").assetIssue);
        await assert.rejects(startJob(ctx, "g", quote as VideoQuote, director), /确认/);
    }
    images.metadata.yumu.images.pop();
    changeDuringSave = true;
    await assert.rejects(startJob(ctx, "g", quote as VideoQuote, director), /保存期间/);
    assert.equal(api.createJob.mock.callCount(), 0);
    changeDuringSave = false;
    video.metadata.yumu.assetId = "video";
    await assert.rejects(startJob(ctx, "g", quote as VideoQuote, director), /模拟提交/);
    assert.equal(api.createJob.mock.calls[0].arguments[2], "p");
    // 响应丢失后的重试必须使用原提交编号，即使当前画布已变化。
    generator.metadata.yumu = { pendingQuoteId: "q0", pendingKey: "key", pendingPreviewId: "p0" };
    await assert.rejects(startJob(ctx, "g"), /模拟提交/);
    assert.deepEqual(api.createJob.mock.calls[1].arguments, ["q0", "key", "p0", true]);
    transact.mock.resetCalls();
    api.createJob.mock.mockImplementationOnce(async () => { throw new ApiError(404, "接口不可用"); });
    await assert.rejects(startJob(ctx, "g"), /接口不可用/);
    assert.equal(transact.mock.callCount(), 0);
    api.createJob.mock.mockImplementationOnce(async () => { throw new ApiError(409, "未建单", "JOB_NOT_SUBMITTED"); });
    await assert.rejects(startJob(ctx, "g"), /未建单/);
    assert.equal(transact.mock.callCount(), 1);
});
