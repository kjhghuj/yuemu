import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { CanvasDocumentOp, CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { ApiError, initializeYumu, type DirectVideoModel, type VideoJob, type VideoQuote, type YumuApi, type YumuAdminApi } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput, reusableDraft, startJob } from "../src/lib/generation";
import { directIssue, directMedia, durationIssue, startDirect } from "../src/lib/direct-video";
import { isWatchedJob, watchJob } from "../src/lib/jobs";
import { loadHistory } from "../src/lib/video-history";
import { TYPES } from "../src/lib/types";
import { read, type GeneratorData, type ResultData } from "../src/lib/node-data";
import { buildWorkflow } from "../src/workflow";

const api = {
    listVideoRuns: mock.fn<YumuApi["listVideoRuns"]>(),
    listOpenJobs: mock.fn<YumuApi["listOpenJobs"]>(),
    listOutputs: mock.fn<YumuApi["listOutputs"]>(),
    quoteVideo: mock.fn<YumuApi["quoteVideo"]>(),
    getJob: mock.fn<YumuApi["getJob"]>(),
    createJob: mock.fn<YumuApi["createJob"]>(async () => { throw new Error("模拟提交"); }),
};
initializeYumu({ api: api as unknown as YumuApi, admin: {} as YumuAdminApi, mock: true });

test("直接生成接口缺失时仍显示当前项目的导演成片，重试成功后清除提示", async () => {
    const job = { job_id: "one", project_id: "26" } as VideoJob;
    const output = { ...job, output_id: "done" } as unknown as Awaited<ReturnType<YumuApi["listOutputs"]>>[number];
    api.listOpenJobs.mock.mockImplementation(async () => [job, { ...job, project_id: "23", job_id: "other" }]);
    api.listOutputs.mock.mockImplementation(async () => [output]);
    api.listVideoRuns.mock.mockImplementation(async () => []);
    api.listVideoRuns.mock.mockImplementationOnce(async () => { throw new ApiError(404, "接口不存在。"); });
    assert.deepEqual(await loadHistory("26"), { rows: [output], partial: true });
    assert.deepEqual(await loadHistory("26"), { rows: [output], partial: false });
});

test("直接生成按分辨率校验时长，已有导演稿或待核查订单不能绕过审核", () => {
    const model = { seconds: [1, 15], seconds_by_resolution: { "1080p": [5, 10] } } as unknown as DirectVideoModel;
    assert.equal(durationIssue(model, "720p", 3), "");
    assert.equal(durationIssue(model, "1080p", 10), "");
    assert.match(durationIssue(model, "1080p", 3), /5～10/);
    assert.match(durationIssue(model, "720p", 2.5), /整数/);
    const { nodes, connections } = buildWorkflow({ x: 0, y: 0 });
    const [, , settings, review] = nodes;
    const ctx = {
        node: settings, getNode: () => settings, getDownstream: () => [review],
        getUpstream: () => nodes.slice(0, 2), getConnections: () => connections,
    } as unknown as CanvasNodeContext;
    assert.equal(directIssue(ctx), "");
    settings.metadata = { yumu: { directorKind: "original", storyTask: "task" } };
    assert.match(directIssue(ctx), /分镜/);
    settings.metadata = { yumu: { directorKind: "original", story: { edited: true } } };
    assert.match(directIssue(ctx), /确认/);
    settings.metadata = {};
    for (const yumu of [{ director: { edits: ["待确认"] } }, { pendingKey: "key" }, { analysisId: "analysis" }]) {
        review.metadata = { yumu };
        assert.match(directIssue(ctx), /导演/);
    }
});

test("自动首尾帧保留图序，手选参考不被视频覆盖，上传中不提交", () => {
    const { nodes } = buildWorkflow({ x: 0, y: 0 });
    const [video, pictures, settings] = nodes;
    const model = { referenceModes: ["frames", "reference"] } as DirectVideoModel;
    const ctx = { node: settings, getNode: () => settings, getUpstream: () => [video, pictures] } as unknown as CanvasNodeContext;
    pictures.metadata = { yumu: { images: [{ assetId: "b" }, { assetId: "a" }] } };
    assert.equal(directMedia(ctx, model).selection, "frames");
    assert.deepEqual(directMedia(ctx, model).media.images, ["b", "a"]);
    settings.metadata = { yumu: { inputMode: "reference", seconds: 5 } };
    assert.equal(directMedia(ctx, model).media.mode, "reference");
    video.metadata = { yumu: { assetId: "v", durationMs: 15000 } };
    assert.deepEqual(directMedia(ctx, model).media.videos, ["v"]);
    assert.equal(read<GeneratorData>(settings).seconds, 5);
    settings.metadata = { yumu: { inputMode: "frames" } };
    assert.match(directMedia(ctx, model).issue, /首尾帧/);
    video.metadata = { yumu: { uploading: true } };
    assert.match(directMedia(ctx, model).issue, /上传/);
});

test("复刻导演允许仅视频并保留目标时长，原创导演不能忽略原片", () => {
    const { nodes } = buildWorkflow({ x: 0, y: 0 });
    const [video, , settings] = nodes;
    const ctx = { node: settings, getNode: () => settings, getUpstream: () => [video] } as unknown as CanvasNodeContext;
    const model = { referenceModes: ["reference"] } as DirectVideoModel;
    settings.metadata = { yumu: { directorKind: "remix", seconds: 5 } };
    assert.match(directMedia(ctx, model).issue, /参考视频/);
    video.metadata = { yumu: { assetId: "clip", durationMs: 15000 } };
    assert.equal(directMedia(ctx, model).issue, "");
    assert.equal(directMedia(ctx, model).media.directorKind, "remix");
    assert.equal(read<GeneratorData>(settings).seconds, 5);
    settings.metadata = { yumu: { directorKind: "original" } };
    assert.match(directMedia(ctx, model).issue, /移除参考视频/);
});

test("独立音频参与全能参考，不能被首帧模式忽略", () => {
    const { nodes } = buildWorkflow({ x: 0, y: 0 });
    const [, pictures, settings] = nodes;
    const ctx = { node: settings, getNode: () => settings, getUpstream: () => [pictures] } as unknown as CanvasNodeContext;
    const model = { referenceModes: ["frames", "reference", "audio"] } as DirectVideoModel;
    pictures.metadata = { yumu: { images: [{ assetId: "a" }] } };
    settings.metadata = { yumu: { audioId: "sound" } };
    assert.equal(directMedia(ctx, model).selection, "reference");
    assert.deepEqual(directMedia(ctx, model).media.audios, ["sound"]);
    settings.metadata = { yumu: { audioId: "sound", inputMode: "first" } };
    assert.match(directMedia(ctx, model).issue, /音频参考/);
    settings.metadata = { yumu: { audioId: "sound", soundtrack: true, audioStart: 3, audioLoop: true } };
    const original = directMedia(ctx, model);
    assert.equal(original.selection, "first");
    assert.deepEqual(original.media.audios, []);
    assert.equal(original.media.audioStart, 3);
    assert.equal(original.media.soundtrack, "sound");
    assert.equal(original.media.audioLoop, true);
});

test("直接生成丢失回执时仅核实原编号，断网保留状态，连续点击只写入一个结果", async t => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
    t.after(() => Reflect.deleteProperty(globalThis, "window"));
    const { nodes, connections } = buildWorkflow({ x: 0, y: 0 });
    const [, , settings, review, output] = nodes;
    const run = { projectId: "project", nodeId: settings.id, taskId: "once" };
    settings.metadata = { yumu: { pendingRunId: run.taskId } };
    const ctx = {
        node: settings, getNode: (id: string) => nodes.find(n => n.id === id),
        getNodes: () => nodes, getDownstream: () => [review], getConnections: () => connections,
        getSnapshot: () => ({ projectId: run.projectId }), plugin: { canvas: () => new AbortController() },
        transact: async (ops: CanvasDocumentOp[]) => {
            for (const op of ops) if (op.type === "update_node") nodes.find(n => n.id === op.id)!.metadata = op.metadata;
        },
    } as unknown as CanvasNodeContext;
    const fetch = t.mock.method(globalThis, "fetch", async (path, options) => {
        assert.equal(path, "/api/v1/videos/runs/once/resolve");
        assert.deepEqual(JSON.parse(String(options?.body)), { projectId: run.projectId, nodeId: run.nodeId });
        return Response.json({ taskId: run.taskId, action: "video", target: { page: "canvas", projectId: run.projectId, nodeId: run.nodeId } });
    });
    fetch.mock.mockImplementationOnce(async () => { throw new Error("断网"); });
    await assert.rejects(startDirect(ctx), /断网/);
    assert.equal(read<GeneratorData>(settings).pendingRunId, "once");
    await Promise.all([startDirect(ctx), startDirect(ctx)]);
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(read<GeneratorData>(settings).pendingRunId, null);
    assert.deepEqual(read<ResultData>(output).run, run);
});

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
    const input = generationInput(ctx, "g");
    const changedSpec = { ...input, video_choice: "other", resolution: "1080p", ratio: "1:1" };
    const edited = { ...director, edits: ["保留手改"] };
    assert.equal(reusableDraft(edited, changedSpec), edited);
    assert.equal(reusableDraft(edited, { ...changedSpec, video_asset_id: "other" }), undefined);
    assert.equal(reusableDraft(edited, { ...changedSpec, image_asset_ids: ["other"] }), undefined);
    assert.equal(reusableDraft(edited, { ...changedSpec, imageNotes: "仅参考颜色" }), undefined);
    generator.metadata.yumu = { director, videoChoice: "other" };
    await assert.rejects(startJob(ctx, "g", quote as VideoQuote, director), /确认/);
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
