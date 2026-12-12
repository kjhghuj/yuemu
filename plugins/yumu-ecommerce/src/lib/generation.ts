import { nanoid } from "nanoid";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { ApiError, api, useWalletStore, type VideoJob, type VideoQuote } from "@infinite-canvas/yumu-client";
import { optionsOf, read, saveNode, type GeneratorData, type ProductImagesData, type ReferenceVideoData } from "./node-data";
import { TYPES } from "./types";

export type Inputs = { videoAssetId?: string; imageAssetIds: string[] };
export const inputsReady = (inputs: Inputs) => Boolean(inputs.videoAssetId && inputs.imageAssetIds.length);

/** 生成节点当前接入的素材：上游参考视频与商品图片的素材编号，顺序即主图在前的顺序。 */
export function readInputs(ctx: CanvasNodeContext, generatorId = ctx.node.id): Inputs {
    const inputs: Inputs = { imageAssetIds: [] };
    const sources = new Set(ctx.getConnections().filter((item) => item.toNodeId === generatorId).map((item) => item.fromNodeId));
    for (const node of ctx.getNodes()) {
        if (!sources.has(node.id)) continue;
        if (node.type === TYPES.referenceVideo) inputs.videoAssetId ??= read<ReferenceVideoData>(node).assetId;
        else if (node.type === TYPES.productImages) {
            inputs.imageAssetIds = (read<ProductImagesData>(node).images ?? []).flatMap((image) => (image.assetId ? [image.assetId] : []));
        }
    }
    return inputs;
}

export function fetchQuote(ctx: CanvasNodeContext, generatorId = ctx.node.id): Promise<VideoQuote> {
    const generator = ctx.getNode(generatorId) ?? ctx.node;
    const inputs = readInputs(ctx, generatorId);
    const { market, language, resolution, ratio } = optionsOf(generator);
    return api.quoteVideo({
        project_id: ctx.getSnapshot().projectId,
        video_asset_id: inputs.videoAssetId ?? "",
        image_asset_ids: inputs.imageAssetIds,
        market,
        language,
        resolution,
        ratio,
        brief: (read<GeneratorData>(generator).brief ?? "").trim(),
    });
}

const submissions = new Map<string, Promise<VideoJob>>();

export function startJob(ctx: CanvasNodeContext, nodeId = ctx.node.id, quote?: VideoQuote): Promise<VideoJob> {
    const id = `${ctx.getSnapshot().projectId}:${nodeId}`;
    const active = submissions.get(id);
    if (active) return active;
    const submission = submit(ctx, nodeId, quote).finally(() => submissions.delete(id));
    submissions.set(id, submission);
    return submission;
}

async function submit(ctx: CanvasNodeContext, nodeId: string, quote?: VideoQuote) {
    const pending = read<GeneratorData>(ctx.getNode(nodeId));
    let key = pending.pendingKey;
    let quoteId = pending.pendingQuoteId;
    if (!key || !quoteId) {
        const selected = quote ?? await fetchQuote(ctx, nodeId);
        if (!selected.can_generate) throw new ApiError(422, "余额不足，请先充值");
        key = nanoid();
        quoteId = selected.quote_id;
        await saveNode<GeneratorData>(ctx, nodeId, { pendingKey: key, pendingQuoteId: quoteId });
    }
    // 先确认云端画布保存成功，响应丢失时才能用原报价和原提交编号续查。
    await ctx.plugin.canvas().flush();
    const clear = { pendingKey: null, pendingQuoteId: null };
    let job: VideoJob;
    try {
        job = await api.createJob(quoteId, key);
    } catch (error) {
        if (error instanceof ApiError && [404, 409, 422].includes(error.status)) {
            await saveNode<GeneratorData>(ctx, nodeId, clear);
        }
        throw error;
    }
    await saveNode<GeneratorData>(ctx, nodeId, { jobId: job.job_id, ...clear });
    void useWalletStore.getState().refresh();
    return job;
}
