import { nanoid } from "nanoid";
import type { CanvasDocumentOp, CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { ApiError, api, useWalletStore, type VideoJob, type VideoQuote, type VideoQuoteRequest } from "@infinite-canvas/yumu-client";
import { optionsOf, read, saveNode, write, type DirectorSession, type GeneratorData, type ProductImagesData, type ReferenceVideoData, type ResultData } from "./node-data";
import { buildNode, connect } from "./node-build";
import { enableJobSound, watchJob } from "./jobs";
import { result } from "../nodes/video-result";
import { TYPES } from "./types";

export type Inputs = { videoAssetId?: string; imageAssetIds: string[]; imageNotes?: string };
export const inputsReady = (inputs: Inputs) => Boolean(inputs.videoAssetId && inputs.imageAssetIds.length);

/** 生成节点当前接入的素材：上游参考视频与商品图片的素材编号，顺序即主图在前的顺序。 */
export function readInputs(ctx: CanvasNodeContext, generatorId = ctx.node.id): Inputs {
    const inputs: Inputs = { imageAssetIds: [] };
    const sources = new Set(ctx.getConnections().filter((item) => item.toNodeId === generatorId).map((item) => item.fromNodeId));
    for (const node of ctx.getNodes()) {
        if (!sources.has(node.id)) continue;
        if (node.type === TYPES.referenceVideo) {
            const video = read<ReferenceVideoData>(node);
            if (!video.uploading) inputs.videoAssetId ??= video.assetId;
        }
        else if (node.type === TYPES.productImages) {
            const images = (read<ProductImagesData>(node).images ?? []).filter((image) => image.assetId);
            inputs.imageAssetIds = images.map((image) => image.assetId!);
            inputs.imageNotes = images.flatMap((image, index) =>
                index && image.purpose ? [`<图片${index + 1}> 仅参考${image.purpose}`] : []).join("，");
        }
    }
    return inputs;
}

export function generationInput(ctx: CanvasNodeContext, generatorId = ctx.node.id) {
    const node = ctx.getNode(generatorId);
    const parents = ctx.getConnections().filter(c => c.toNodeId === generatorId)
        .map(c => ctx.getNode(c.fromNodeId)).filter(n => n?.type === TYPES.generator);
    const generator = node?.type === TYPES.review ? (parents.length === 1 ? parents[0] : null) : node;
    const inputs: Inputs = generator ? readInputs(ctx, generator.id) : { imageAssetIds: [] };
    const { market, language, resolution, ratio } = optionsOf(generator);
    const settings = read<GeneratorData>(generator);
    const style = settings.voiceStyle === "自定义" ? settings.customVoice : settings.voiceStyle;
    const voice = settings.voice ? "需要口播，声音风格：" + (style || "智能匹配") : "不生成口播，保留环境音。";
    return {
        project_id: ctx.getSnapshot().projectId,
        video_asset_id: inputs.videoAssetId ?? "",
        image_asset_ids: inputs.imageAssetIds,
        imageNotes: inputs.imageNotes,
        market,
        language,
        resolution,
        ratio,
        director_choice: settings.directorChoice ?? "",
        video_choice: settings.videoChoice ?? "",
        brief: [settings.brief?.trim(), node?.type === TYPES.review ? voice : ""].filter(Boolean).join("\n"),
    };
}

export function directorContext(input: ReturnType<typeof generationInput>) {
    const context = [input.project_id, input.video_asset_id, input.image_asset_ids, input.market, input.language, input.resolution, input.ratio, input.director_choice, input.video_choice, input.brief];
    if (input.imageNotes) context.push(input.imageNotes);
    return JSON.stringify(context);
}

export function withImageNotes({ imageNotes, ...input }: ReturnType<typeof generationInput>): VideoQuoteRequest {
    return imageNotes ? { ...input, brief: [input.brief, `辅助图用途：${imageNotes}。`].filter(Boolean).join("\n") } : input;
}

export function fetchQuote(ctx: CanvasNodeContext, generatorId = ctx.node.id): Promise<VideoQuote> {
    return api.quoteVideo(withImageNotes(generationInput(ctx, generatorId)));
}

// 导演草稿可能尚未通过校验。只有用户明确恢复自动分镜，才允许绕过已有草稿。
export function needsDirectorConfirmation(data: Partial<GeneratorData>) {
    return !!data.director && !data.automaticStoryboard && !data.approvedPreviewId;
}

const submissions = new Map<string, Promise<VideoJob>>();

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
        // 按最新节点核对定稿：报价等待期间素材、参数或采用状态都可能变化，拿到报价后必须再核对一次。
        const verify = (selected?: VideoQuote) => {
            const current = read<GeneratorData>(ctx.getNode(nodeId));
            if (!director) {
                throw new Error("请在审核节点确认提示词。");
            }
            const plan = director ?? current.director;
            const approved = director ? director.preview?.preview_id : current.approvedPreviewId;
            const input = generationInput(ctx, nodeId);
            if ((director && (!approved || !quote || current.director?.preview?.preview_id !== approved
                || current.submittedPreviewId === approved)) || (approved && (!plan || plan.context !== directorContext(input)
                || (!director && plan.brief !== input.brief) || plan.preview?.preview_id !== approved))) {
                throw new Error("素材或参数已变化，请打开导演对话重新确认。");
            }
            if (approved && selected && (selected.video_mode !== plan?.preview?.video_mode
                || selected.model_id !== plan?.preview?.segments[0]?.parameters.model)) {
                throw new Error("视频模型已变化，请重新预览后再生成。");
            }
            return approved ?? null;
        };
        previewId = verify(quote);
        const selected = quote ?? await fetchQuote(ctx, nodeId);
        if (!selected.can_generate) throw new ApiError(422, "余额不足，请先充值");
        // 期间换了方案或恢复自动分镜时不再提交，不沿用点击时的旧定稿。
        if (!quote && verify(selected) !== previewId) throw new Error("素材或参数已变化，请打开导演对话重新确认。");
        key = nanoid();
        quoteId = selected.quote_id;
        await saveNode<GeneratorData>(ctx, nodeId, { pendingKey: key, pendingQuoteId: quoteId, pendingPreviewId: previewId });
    }
    // 先确认云端画布保存成功，响应丢失时才能用原报价和原提交编号续查。
    await ctx.plugin.canvas().flush();
    const clear = { pendingKey: null, pendingQuoteId: null, pendingPreviewId: null };
    let job: VideoJob;
    try {
        job = await api.createJob(quoteId, key, previewId);
    } catch (error) {
        if (error instanceof ApiError && [404, 409, 422].includes(error.status)) {
            await saveNode<GeneratorData>(ctx, nodeId, clear);
        }
        throw error;
    }
    watchJob(job);
    if (previewId) {
        const source = ctx.getNode(nodeId);
        if (!source) throw new Error("任务已提交，节点已移除，请在历史作品中查看。");
        const targets = new Set(ctx.getConnections().filter((c) => c.fromNodeId === nodeId).map((c) => c.toNodeId));
        const blank = ctx.getNodes().find((node) => {
            if (node.type !== TYPES.result || !targets.has(node.id)) return false;
            const data = read<ResultData>(node);
            return !data.jobId && !data.outputId && !data.directJobId && !pending.history?.length;
        });
        const output = { yumu: { directJobId: job.job_id } };
        await ctx.transact([
            { type: "update_node", id: nodeId, metadata: write<GeneratorData>(source, {
                ...clear, jobId: null, approvedPreviewId: null, submittedPreviewId: previewId, automaticStoryboard: false,
            }) },
            ...(blank ? [{ type: "update_node" as const, id: blank.id, metadata: output }] : addResult(ctx, source, output)),
        ]);
    } else {
        await saveNode<GeneratorData>(ctx, nodeId, { jobId: job.job_id, ...clear });
    }
    void useWalletStore.getState().refresh();
    return job;
}
