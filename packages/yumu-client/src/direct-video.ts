import { assertModelTaskTarget, ModelExecutionError, type ModelTask } from "@infinite-canvas/shared/model-http";
import type { ModelRequestOptions } from "@infinite-canvas/workbench/services/api/models/types";
import { api, ApiError, development, mockMode } from "./api";
import { formatFen, VIDEO_RATIOS, VIDEO_RESOLUTIONS } from "./constants";

export type DirectVideoModel = {
    value: string; label: string; model_id: string; revision: string;
    unit: string; prices: Record<string, number>;
    resolutions: string[]; ratios: string[];
    seconds: [number, number] | null;
    seconds_by_resolution: Record<string, [number, number]>;
};
export type DirectVideoInput = {
    model: DirectVideoModel; prompt: string; seconds: number; resolution: string; ratio: string;
};
export type DirectVideoTarget = { taskId: string; projectId: string; nodeId: string };
const target = ({ projectId, nodeId }: DirectVideoTarget) => ({ page: "canvas" as const, projectId, nodeId });
const modelValue = (offer: { group: string; model: string }) => JSON.stringify([offer.group, offer.model]);

export async function directVideoModels(): Promise<DirectVideoModel[]> {
    if (mockMode) {
        const spec = await api.getVideoOptions();
        return [{
            value: spec.model_id, model_id: spec.model_id, label: spec.model_id + "（演示）", revision: "mock",
            unit: "second", prices: spec.prices ?? {}, resolutions: spec.priced_resolutions, ratios: [...spec.ratios],
            seconds: [Math.ceil(spec.min_duration_ms / 1000), Math.floor(spec.max_duration_ms / 1000)], seconds_by_resolution: {},
        }];
    }
    const { videoOffers } = await import("./adapters/models");
    const rows: DirectVideoModel[] = [];
    for (const offer of await videoOffers()) {
        // 与提交时一致，同一个公开分组和模型只取目录中排序最前的渠道。
        const value = modelValue(offer);
        if (rows.some(row => row.value === value)) continue;
        const sizes = offer.resolutions?.length ? offer.resolutions : VIDEO_RESOLUTIONS.map(r => r.value);
        const resolutions = sizes.filter(size => offer.prices[offer.unit === "call" ? "call" : size] != null);
        if (!resolutions.length) continue;
        rows.push({
            value, model_id: offer.model, revision: offer.revision,
            label: development ? offer.channel + " · " + offer.model : offer.model,
            unit: offer.unit, prices: offer.prices, resolutions,
            ratios: offer.ratios?.length ? offer.ratios : [...VIDEO_RATIOS],
            seconds: offer.seconds ?? null, seconds_by_resolution: offer.seconds_by_resolution ?? {},
        });
    }
    return rows;
}

export async function submitDirectVideo(input: DirectVideoInput, options: DirectVideoTarget & ModelRequestOptions): Promise<string> {
    const { model, prompt, seconds, resolution, ratio } = input;
    if (mockMode) {
        const { confirmAction } = await import("@infinite-canvas/workbench/services/confirmation");
        await confirmAction({
            title: "视频生成演示", description: "演示模式仅预览报价，不调用模型或扣款。", notice: true, confirmText: "知道了",
            quote: { model: model.label, label: "预计费用", amount: formatFen(model.prices[resolution] * seconds) },
        }, options.signal);
        throw new ModelExecutionError("MODEL_TASK_CANCELLED");
    }
    const [{ models }, { managedCall, videoOffers }] = await Promise.all([
        import("@infinite-canvas/workbench/services/api/models/runtime"), import("./adapters/models"),
    ]);
    const offer = (await videoOffers()).find(m => modelValue(m) === model.value);
    if (!offer || offer.revision !== model.revision) throw new Error("视频模型或价格已变化，请刷新后重新选择。");
    const video = {
        yumu: true, seconds: String(seconds), size: null, resolution, ratio,
        mode: "frames" as const, generateAudio: true, watermark: false,
    };
    const task = await models.createVideoTask({
        call: managedCall(offer), prompt: prompt.trim(), images: [], options: video,
    }, { ...options, target: target(options) });
    if (!("id" in task) || task.id !== options.taskId) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
    return task.id;
}

export async function readDirectVideo(id: DirectVideoTarget, signal?: AbortSignal): Promise<ModelTask> {
    if (mockMode) throw new ApiError(404, "演示模式没有视频生成任务。", "MODEL_TASK_MISSING");
    const { models } = await import("@infinite-canvas/workbench/services/api/models/runtime");
    const task = await models.tasks!.read(id.taskId, signal);
    assertModelTaskTarget(task, id.taskId, target(id));
    return task;
}

/** 与服务端建单互斥。只有已关闭的编号才返回 null，断线或查询失败时继续保留编号。 */
export async function resolveDirectVideo(id: DirectVideoTarget, signal?: AbortSignal) {
    const { relayRequest } = await import("./api/relays");
    const task = await relayRequest<ModelTask | null>(`/videos/runs/${encodeURIComponent(id.taskId)}/resolve`,
        { projectId: id.projectId, nodeId: id.nodeId }, "POST", signal);
    if (task) assertModelTaskTarget(task, id.taskId, target(id));
    return task;
}

export async function waitDirectVideo(id: DirectVideoTarget, signal?: AbortSignal): Promise<ModelTask> {
    if (mockMode) return readDirectVideo(id, signal);
    const { waitSnapshot } = await import("./adapters/models");
    return waitSnapshot(id.taskId, { signal, target: target(id) });
}

export async function directVideoBlob(task: ModelTask): Promise<Blob> {
    const asset = task.result;
    if (task.status !== "completed" || task.action !== "video" || !asset || typeof asset === "string" ||
        Array.isArray(asset) || asset.collection !== "media") throw new Error("成片尚未就绪。");
    const { storage } = await import("@infinite-canvas/workbench/services/storage/runtime");
    const blob = await storage.media.getItem<Blob>(asset.key);
    if (!blob) throw new Error("未找到生成的成片。");
    return blob;
}
