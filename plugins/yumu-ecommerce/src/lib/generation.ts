import { nanoid } from "nanoid";
import type { CanvasDocumentOp, CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { ApiError, api, useWalletStore, type VideoJob, type VideoQuote, type VideoQuoteRequest } from "@infinite-canvas/yumu-client";
import { optionsOf, read, saveNode, write, type DirectorSession, type GeneratorData, type ProductImagesData, type ReferenceVideoData, type ResultData } from "./node-data";
import { buildNode, connect } from "./node-build";
import { enableJobSound, watchJob } from "./jobs";
import { result } from "../nodes/video-result";
import { TYPES } from "./types";

export type Inputs = { assetIssue?: string; durationMs?: number; videoAssetId?: string; imageAssetIds: string[]; imageNotes?: string };
export const inputsReady = (inputs: Inputs) => Boolean(inputs.videoAssetId && inputs.imageAssetIds.length);

/** 生成节点当前接入的素材：上游参考视频与商品图片的素材编号，顺序即主图在前的顺序。 */
export function readInputs(ctx: CanvasNodeContext, generatorId = ctx.node.id): Inputs {
    const inputs: Inputs = { imageAssetIds: [] };
    const sources = new Set(ctx.getConnections().filter((item) => item.toNodeId === generatorId).map((item) => item.fromNodeId));
    for (const node of ctx.getNodes()) {
        if (!sources.has(node.id)) continue;
        if (node.type === TYPES.referenceVideo) {
            const video = read<ReferenceVideoData>(node);
            if (!video.uploading && !inputs.videoAssetId) {
                inputs.videoAssetId = video.assetId;
                inputs.durationMs = video.durationMs;
            }
        }
        else if (node.type === TYPES.productImages) {
            const slots = read<ProductImagesData>(node).images ?? [];
            // 缺失的历史主图不能让辅图自动补位。
            if (slots.some(image => image.uploading)) return { imageAssetIds: [], assetIssue: "商品图上传中，请等待上传完成。" };
            if (slots.some(image => !image.assetId || image.error)) return { imageAssetIds: [], assetIssue: "商品图不可用，请移除或重新上传。" };
            inputs.imageAssetIds = slots.map((image) => image.assetId!);
            inputs.imageNotes = imageNotes(slots);
        }
    }
    return inputs;
}

export function imageNotes(images: ProductImagesData["images"]) {
    return images.flatMap(({ purpose }, i) => i && purpose ? [`<图片${i + 1}> 仅参考${purpose}`] : []).join("，");
}

export function generationInput(ctx: CanvasNodeContext, generatorId = ctx.node.id) {
    const node = ctx.getNode(generatorId);
    const parents = ctx.getConnections().filter(c => c.toNodeId === generatorId)
        .map(c => ctx.getNode(c.fromNodeId)).filter(n => n?.type === TYPES.generator);
    const generator = node?.type === TYPES.review ? (parents.length === 1 ? parents[0] : null) : node;
    const inputs: Inputs = generator ? readInputs(ctx, generator.id) : { imageAssetIds: [] };
    const { market, language, resolution, ratio } = optionsOf(generator);
    const settings = read<GeneratorData>(generator);
    return {
        ...generationSettings(settings),
        project_id: ctx.getSnapshot().projectId,
        video_asset_id: inputs.videoAssetId ?? "",
        image_asset_ids: inputs.imageAssetIds,
        imageNotes: inputs.imageNotes,
        assetIssue: inputs.assetIssue,
        durationMs: inputs.durationMs,
        market,
        language,
        resolution,
        ratio,
    };
}

export function generationSettings(settings: Partial<GeneratorData>) {
    return {
        director_choice: settings.directorChoice ?? "",
        video_choice: settings.videoChoice ?? "",
        brief: settings.brief?.trim() ?? "",
    };
}

export function directorContext(input: VideoQuoteRequest & { imageNotes?: string }) {
    const context = [input.project_id, input.video_asset_id, input.image_asset_ids, input.market, input.language, input.resolution, input.ratio, input.director_choice, input.video_choice, input.brief];
    if (input.imageNotes) context.push(input.imageNotes);
    return JSON.stringify(context);
}

// 只在打开草稿时忽略输出设置，报价和下单仍核对完整上下文。
export function reusableDraft(draft: DirectorSession | undefined, input: ReturnType<typeof generationInput>) {
    if (!draft) return;
    if (draft.context === directorContext(input)) return draft;
    if (!draft.preview?.preview_id || !draft.context) return;
    try {
        const [, , , , , resolution, ratio, director_choice, video_choice] = JSON.parse(draft.context);
        if (draft.context === directorContext({ ...input, resolution, ratio, director_choice, video_choice })) return draft;
    } catch {
        return;
    }
}

export function withImageNotes({ imageNotes, assetIssue, durationMs: _duration, ...input }: ReturnType<typeof generationInput>): VideoQuoteRequest {
    if (assetIssue) throw new Error(assetIssue);
    return imageNotes ? { ...input, brief: [input.brief, `辅助图用途：${imageNotes}。`].filter(Boolean).join("\n") } : input;
}

const submissions = new Map<string, Promise<VideoJob>>();

export function resultOps(ctx: CanvasNodeContext, source: ReadonlyCanvasNode, data: ResultData): CanvasDocumentOp[] {
    const targets = new Set(ctx.getConnections().filter(c => c.fromNodeId === source.id).map(c => c.toNodeId));
    const blank = !read<GeneratorData>(source).history?.length && ctx.getNodes().find(node => {
        if (node.type !== TYPES.result || !targets.has(node.id)) return false;
        const item = read<ResultData>(node);
        return !item.jobId && !item.outputId && !item.directJobId && !item.run;
    });
    const metadata = { yumu: data };
    return blank ? [{ type: "update_node", id: blank.id, metadata }] : addResult(ctx, source, metadata);
}

export function addResult(ctx: CanvasNodeContext, source: ReadonlyCanvasNode, metadata: { yumu: ResultData }): CanvasDocumentOp[] {
    const position = { x: source.position.x + source.width + 60, y: source.position.y + 40 };
    const { width, height } = result.defaultSize;
    for (const node of [...ctx.getNodes()].sort((a, b) => a.position.y - b.position.y)) {
        if (node.position.x < position.x + width && node.position.x + node.width > position.x
            && node.position.y < position.y + height && node.position.y + node.height > position.y) {
            position.y = node.position.y + node.height + 60;
        }
    }
    const node = buildNode(result, position, metadata);
    return [{ type: "add_node", node }, { type: "connect_nodes", connection: connect(source.id, node.id) }];
}

export function startJob(ctx: CanvasNodeContext, nodeId = ctx.node.id, quote?: VideoQuote, director?: DirectorSession): Promise<VideoJob> {
    const id = `${ctx.getSnapshot().projectId}:${nodeId}`;
    const active = submissions.get(id);
    if (active) return active;
    enableJobSound();
    const submission = submit(ctx, nodeId, quote, director).finally(() => submissions.delete(id));
    submissions.set(id, submission);
    return submission;
}

async function submit(ctx: CanvasNodeContext, nodeId: string, quote?: VideoQuote, director?: DirectorSession) {
    const pending = read<GeneratorData>(ctx.getNode(nodeId));
    let key = pending.pendingKey;
    let quoteId = pending.pendingQuoteId;
    let previewId = pending.pendingPreviewId;
    if (!key || !quoteId) {
        const approved = director?.preview?.preview_id;
        if (!director?.preview || !approved || !quote || director.edits || pending.director?.edits
            || pending.director?.preview?.preview_id !== approved || pending.submittedPreviewId === approved
            || director.context !== directorContext(generationInput(ctx, nodeId))) {
            throw new Error("请在审核节点重新预览并确认提示词。");
        }
        if (quote.video_mode !== director.preview.video_mode || quote.model_id !== director.preview.segments[0].parameters.model
            || quote.total_fen !== director.preview.estimated_fen) throw new Error("模型或报价已变化，请重新预览。");
        if (!quote.can_generate) throw new ApiError(422, "余额不足，请先充值");
        previewId = approved;
        key = nanoid();
        quoteId = quote.quote_id;
        await saveNode<GeneratorData>(ctx, nodeId, { pendingKey: key, pendingQuoteId: quoteId, pendingPreviewId: previewId });
    }
    if (!previewId) throw new Error("缺少审核编号，请重新确认。");
    // 先确认云端画布保存成功，响应丢失时才能用原报价和原提交编号续查。
    const clear = { pendingKey: null, pendingQuoteId: null, pendingPreviewId: null };
    const recoverOnly = !!pending.pendingKey && !!pending.pendingQuoteId;
    if (!recoverOnly && director) {
        try {
            await ctx.plugin.canvas().flush();
        } catch (error) {
            if (read<GeneratorData>(ctx.getNode(nodeId)).pendingKey === key) await saveNode<GeneratorData>(ctx, nodeId, clear);
            throw error;
        }
        const latest = read<GeneratorData>(ctx.getNode(nodeId));
        if (latest.director?.preview?.preview_id !== previewId || latest.director.edits
            || director.context !== directorContext(generationInput(ctx, nodeId))) {
            if (latest.pendingKey === key) await saveNode<GeneratorData>(ctx, nodeId, clear);
            throw new Error("保存期间素材、参数或定稿已变化，请重新确认。");
        }
    }
    let job: VideoJob;
    try {
        job = await api.createJob(quoteId, key, previewId, recoverOnly);
    } catch (error) {
        if (error instanceof ApiError && (recoverOnly ? error.code === "JOB_NOT_SUBMITTED" : [404, 409, 422].includes(error.status))) {
            await saveNode<GeneratorData>(ctx, nodeId, clear);
        }
        throw error;
    }
    watchJob(job);
    {
        const source = ctx.getNode(nodeId);
        if (!source) throw new Error("任务已提交，节点已移除，请在历史作品中查看。");
        await ctx.transact([
            { type: "update_node", id: nodeId, metadata: write<GeneratorData>(source, {
                ...clear, jobId: job.job_id, submittedPreviewId: previewId,
            }) },
            ...resultOps(ctx, source, { directJobId: job.job_id }),
        ]);
    }
    void useWalletStore.getState().refresh();
    return job;
}
