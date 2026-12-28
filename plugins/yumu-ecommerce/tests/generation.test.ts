import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { CanvasDocumentOp, CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { ApiError, initializeYumu, type VideoJob, type VideoQuote, type YumuApi, type YumuAdminApi } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput, startJob } from "../src/lib/generation";
import { isWatchedJob, watchJob } from "../src/lib/jobs";
import { TYPES } from "../src/lib/types";
import { read, type GeneratorData, type ResultData } from "../src/lib/node-data";
import { buildWorkflow } from "../src/workflow";

const api = {
    quoteVideo: mock.fn<YumuApi["quoteVideo"]>(),
    getJob: mock.fn<YumuApi["getJob"]>(),
    createJob: mock.fn<YumuApi["createJob"]>(async () => { throw new Error("模拟提交"); }),
};
initializeYumu({ api: api as unknown as YumuApi, admin: {} as YumuAdminApi, mock: true });

test("轮询发现渠道拒绝后只提示一次并停止跟踪，不自动重提", async t => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));
    const messages: string[] = [];
    window.addEventListener("yumu:video-failed", event => messages.push((event as CustomEvent).detail));
    const job = { job_id: "rejected", status: "queued" } as VideoJob;
    api.getJob.mock.mockImplementationOnce(async () => ({ ...job, status: "failed", message: "提交失败，请重试" }));
    watchJob(job);
    await Promise.resolve();
    assert.deepEqual(messages, ["提交失败，请重试"]);
    assert.equal(isWatchedJob(job.job_id), false);
    assert.equal(api.createJob.mock.callCount(), 0);
});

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

test("核实订单后审核节点和本次结果共同记录任务号，旧结果保留原任务", async t => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));
    const { nodes, connections } = buildWorkflow({ x: 0, y: 0 });
    const [, , , review, result] = nodes;
    const ctx = {
        node: review, getNode: (id: string) => nodes.find(n => n.id === id),
        getNodes: () => nodes, getConnections: () => connections, getSnapshot: () => ({ projectId: "project" }),
        transact: async (ops: CanvasDocumentOp[]) => {
            for (const op of ops) {
                if (op.type === "update_node") nodes.find(n => n.id === op.id)!.metadata = op.metadata;
                if (op.type === "add_node") nodes.push(op.node);
                if (op.type === "connect_nodes") connections.push(op.connection);
            }
        },
    } as unknown as CanvasNodeContext;
    for (const id of ["first", "second"]) {
        review.metadata = { yumu: { pendingKey: id, pendingQuoteId: "quote", pendingPreviewId: "preview-" + id } };
        api.createJob.mock.mockImplementationOnce(async () => ({ job_id: id, status: "completed" } as VideoJob));
        await Promise.all([startJob(ctx), startJob(ctx)]);
        const data = read<GeneratorData>(review);
        assert.equal(data.jobId, id);
        assert.equal(data.submittedPreviewId, "preview-" + id);
        assert.equal(data.pendingKey, null);
        assert.equal(read<ResultData>(nodes.at(-1)).directJobId, id);
    }
    assert.equal(nodes.length, 6);
    assert.equal(read<ResultData>(result).directJobId, "first");
});
