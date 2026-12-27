import { assertModelTaskTarget, ModelExecutionError, type ModelTask, modelAssetUrl, type ModelAsset, type ModelMediaInput } from "@infinite-canvas/shared/model-http";
import type { ModelCall } from "@infinite-canvas/shared/model-execution";
import type { ChannelAdapter } from "@infinite-canvas/workbench/services/channels/runtime";
import type { ModelAdapter, ModelRequestOptions } from "@infinite-canvas/workbench/services/api/models/types";
import { development, mockMode, ApiError } from "../api";
import { relayRequest, type RelayModel } from "../api/relays";
import { useAuthStore } from "../stores/auth";
import { useWalletStore } from "../stores/wallet";

type Offer = Pick<RelayModel, "model" | "unit"> & { capability: ModelTask["action"]; group: string; channel: string; revision: string; studio?: "image" | "text" };
type Snapshot = ModelTask & { poll: number };
let offers: Offer[] = [];
let revision = 0;

export const managedChannels: ChannelAdapter = {
    managed: true,
    async load() {
        const current = ++revision;
        const next = !mockMode && useAuthStore.getState().user ? await relayRequest<Offer[]>("/relays") : [];
        if (current === revision) offers = next;
        return Array.from(new Set(offers.map((m) => m.group)), (id) => {
            const models = offers.filter((m) => m.group === id);
            return { id, name: models[0].channel, baseUrl: "", groups: [{
                id, name: "画布生成", apiKey: "", hasApiKey: true,
                models: models.map((m) => ({ name: m.model, capability: m.capability, scriptId: "managed" })),
            }] };
        });
    },
    save: () => Promise.reject(new Error("请在管理后台设置模型。")),
    listModels: async () => [],
};

const path = (id: string) => "/canvas-runs/" + encodeURIComponent(id);
const tasks: NonNullable<ModelAdapter["tasks"]> = {
    read: (id, signal) => relayRequest<Snapshot>(path(id), undefined, "GET", signal),
    async wait(id, options) {
        for (;;) {
            const state = await relayRequest<Snapshot>(path(id), undefined, "GET", options?.signal);
            assertModelTaskTarget(state, id, options?.target);
            if (state.status !== "running") {
                void useWalletStore.getState().refresh();
                if (state.status === "completed") return state;
                if (state.status !== "paused") options?.onTerminalFailure?.(state);
                throw new ModelExecutionError(state.code || "MODEL_FAILED", state.message);
            }
            await new Promise((resolve) => setTimeout(resolve, state.poll * 1000));
        }
    },
    cancel: (id, _target, signal) => relayRequest<ModelTask>(path(id) + "/cancel", {}, "POST", signal),
};

export function studioCall(action: "text" | "image"): ModelCall | undefined {
    const offer = offers.find(m => m.studio === action);
    if (offer) return { groupId: offer.group, model: offer.model, scriptId: "managed", script: "",
        apiKey: "", baseUrl: "", systemPrompt: "", reasoningEffort: "auto" };
}

async function submit(action: ModelTask["action"], call: ModelCall, input: Record<string, unknown>, options?: ModelRequestOptions) {
    const offer = offers.find((m) => m.group === call.groupId && m.model === call.model && m.capability === action);
    if (!offer || !options?.taskId || !(options.target?.page === "canvas" || options.target?.page === "image" && offer.studio === action)) {
        throw new ModelExecutionError("MODEL_CONFIG_MISSING");
    }
    const request = {
        ...input, action, model: call.model, group: call.groupId, revision: offer.revision,
        taskId: options.taskId, target: options.target,
    };
    const { total: confirmed, pricing } = await relayRequest<{ total: number; pricing: {base:number; saving:number} }>("/canvas-runs/quote", request, "POST", options.signal);
    const amount = "¥" + (confirmed / 100).toFixed(2);
    const price = development ? "平台报价 " + amount + "，开发余额不扣款，中转站可能收费" : "本次费用 " + amount;
    const detail = pricing.saving ? `原价 ¥${(pricing.base/100).toFixed(2)}，会员优惠 ¥${(pricing.saving/100).toFixed(2)}，` : "";
    const operation = options.target.page === "image" ? (action === "text" ? "分析商品" : "生成商品图") : "生成";
    if (!window.confirm("使用 " + offer.model + " " + operation + "，" + detail + price + "，确认提交？")) {
        throw new ModelExecutionError("MODEL_TASK_CANCELLED");
    }
    await options.beforeSubmit?.();
    options.signal?.throwIfAborted();
    const receipt = relayRequest<Snapshot>("/canvas-runs", { ...request, confirmed, pricing });
    options.onTaskSubmission?.(receipt);
    try {
        assertModelTaskTarget(await receipt, options.taskId, options.target);
    } catch (error) {
        if (error instanceof ApiError && error.status < 500) options.onTerminal?.();
        throw new ModelExecutionError("MODEL_FAILED", error instanceof Error ? error.message : undefined);
    }
    void useWalletStore.getState().refresh();
    return options.taskId;
}

async function result(action: ModelTask["action"], call: ModelCall, input: Record<string, unknown>, options?: ModelRequestOptions) {
    const id = await submit(action, call, input, options);
    return (await tasks.wait(id, { ...options, onTerminalFailure: options?.onTerminal })).result;
}

function reference(media: ModelMediaInput) {
    if (!media.storageKey) throw new ModelExecutionError("MODEL_REFERENCE_MISSING", "请将参考素材上传到画布后再生成。");
    return media.storageKey;
}

const unsupported = async (): Promise<never> => { throw new ModelExecutionError("MODEL_CONFIG_MISSING"); };
export const managedModels: ModelAdapter = {
    tasks,
    async generateText({ call, messages }, options) {
        const entries = messages.map((m) => ({ ...m, content: typeof m.content === "string" ? m.content :
            m.content.map((part) => part.type === "text" ? part : { type: "image_url", key: reference(part.image_url) }) }));
        const text = await result("text", call, { messages: entries }, options) as string;
        options.onEvent({ type: "text", text });
        return text;
    },
    async generateImages({ call, images, ...request }, options) {
        const assets = await result("image", call, { ...request, images: images.map(reference) }, options) as ModelAsset[];
        return assets.map(modelAssetUrl);
    },
    async generateAudio({ call, ...request }, options) {
        return modelAssetUrl(await result("audio", call, request, options) as ModelAsset);
    },
    async createVideoTask({ call, images, videos, audios, ...request }, options) {
        const id = await submit("video", call, { ...request, images: images.map(reference),
            videos: videos?.map(reference), audios: audios?.map(reference) }, options);
        return { id };
    },
    async queryVideoTask({ taskId }, options) {
        const asset = (await tasks.wait(taskId, options)).result as ModelAsset;
        return { status: "completed", result: { url: modelAssetUrl(asset), mimeType: asset.mimeType } };
    },
    fetchText: unsupported,
};
