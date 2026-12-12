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

/** 提交生成：按最新报价建立任务。幂等键先写入画布再发请求，结果不明时重试不会重复扣费。 */
export async function startJob(ctx: CanvasNodeContext, nodeId = ctx.node.id): Promise<VideoJob> {
    const key = read<GeneratorData>(ctx.getNode(nodeId)).pendingKey || nanoid();
    await saveNode<GeneratorData>(ctx, nodeId, { pendingKey: key });
    try {
        const quote = await fetchQuote(ctx, nodeId);
        // 余额是否足够以后端报价为准，不足时不提交任务。
        if (!quote.can_generate) throw new ApiError(422, "余额不足，请先充值");
        const job = await api.createJob(quote.quote_id, key);
        await saveNode<GeneratorData>(ctx, nodeId, { jobId: job.job_id, pendingKey: null });
        void useWalletStore.getState().refresh();
        return job;
    } catch (error) {
        // 服务端明确拒绝时作废幂等键，下次按新的报价重新提交；网络异常保留，以便安全重试。
        if (error instanceof ApiError && error.status < 500) await saveNode<GeneratorData>(ctx, nodeId, { pendingKey: null });
        throw error;
    }
}
