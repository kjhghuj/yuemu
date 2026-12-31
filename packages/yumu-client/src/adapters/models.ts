import { assertModelTaskTarget, ModelExecutionError, type ModelTask, modelAssetUrl, type ModelAsset, type ModelMediaInput } from "@infinite-canvas/shared/model-http";
import type { ModelCall, VideoModelRequest } from "@infinite-canvas/shared/model-execution";
import type { ChannelAdapter } from "@infinite-canvas/workbench/services/channels/runtime";
import type { ModelAdapter, ModelRequestOptions } from "@infinite-canvas/workbench/services/api/models/types";
import { confirmAction } from "@infinite-canvas/workbench/services/confirmation";
import { development, mockMode, ApiError } from "../api";
import { relayRequest, type RelayModel } from "../api/relays";
import { formatFen } from "../constants";
import { useAuthStore } from "../stores/auth";
import { useWalletStore } from "../stores/wallet";

type Offer = Pick<RelayModel, "model" | "unit" | "resolutions" | "ratios"> & {
    capability: ModelTask["action"]; group: string; channel: string; revision: string; studio?: "image" | "text";
    prices: Record<string, number>;
    seconds?: [number, number] | null;
    reference_modes?: string[];
    seconds_by_resolution?: Record<string, [number, number]>;
};
type Snapshot = ModelTask & { poll: number };
let offers: Offer[] = [];
let revision = 0;
let owner: string | undefined;

export const managedChannels: ChannelAdapter = {
    managed: true,
    async load() {
        const current = ++revision;
        const user = useAuthStore.getState().user?.id;
        const next = !mockMode && user ? await relayRequest<Offer[]>("/relays") : [];
        if (current === revision) {
            offers = next;
            owner = user;
            if (typeof window !== "undefined") window.dispatchEvent(new Event("yumu:models-changed"));
        }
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

export async function videoOffers() {
    const user = useAuthStore.getState().user?.id;
    if (!user) return [];
    if (owner !== user) await managedChannels.load();
    if (owner !== user || user !== useAuthStore.getState().user?.id) return [];
    return offers.filter(item => item.capability === "video");
}

const path = (id: string) => "/canvas-runs/" + encodeURIComponent(id);
type WaitOptions = Parameters<NonNullable<ModelAdapter["tasks"]>["wait"]>[1];

export async function waitSnapshot(id: string, options?: WaitOptions) {
    for (;;) {
        const state = await relayRequest<Snapshot>(path(id), undefined, "GET", options?.signal);
        assertModelTaskTarget(state, id, options?.target);
        if (state.status !== "running") {
            void useWalletStore.getState().refresh();
            return state;
        }
        options?.onTaskProgress?.(state);
        await new Promise(resolve => setTimeout(resolve, state.poll * 1000));
    }
}

const tasks: NonNullable<ModelAdapter["tasks"]> = {
    read: (id, signal) => relayRequest<Snapshot>(path(id), undefined, "GET", signal),
    async wait(id, options) {
        const state = await waitSnapshot(id, options);
        if (state.status === "completed") return state;
        if (state.status !== "paused") options?.onTerminalFailure?.(state);
        throw new ModelExecutionError(state.code || "MODEL_FAILED", state.message);
    },
    cancel: (id, _target, signal) => relayRequest<ModelTask>(path(id) + "/cancel", {}, "POST", signal),
};

export function managedCall(offer: Offer): ModelCall {
    return { groupId: offer.group, model: offer.model, scriptId: "managed", script: "",
        apiKey: "", baseUrl: "", systemPrompt: "", reasoningEffort: "auto" };
}

export function studioCall(action: "text" | "image"): ModelCall | undefined {
    const offer = offers.find(m => m.studio === action);
    if (offer) return managedCall(offer);
}

async function submit(action: ModelTask["action"], call: ModelCall, input: Record<string, unknown>, options?: ModelRequestOptions) {
    const offer = offers.find((m) => m.group === call.groupId && m.model === call.model && m.capability === action);
    if (!offer || !options?.taskId || !(options.target?.page === "canvas" || options.target?.page === "image" && action === "image" && offer.studio === "image")) {
        throw new ModelExecutionError("MODEL_CONFIG_MISSING");
    }
    const request = {
        ...input, action, model: call.model, group: call.groupId, revision: offer.revision,
        taskId: options.taskId, target: options.target,
    };
    const { total: confirmed, pricing } = await relayRequest<{ total: number; pricing: {base:number; saving:number} }>("/canvas-runs/quote", request, "POST", options.signal);
    const studio = options.target.page === "image";
    const video = action === "video" ? input.options as VideoModelRequest["options"] & { yumu?: boolean; soundtrack?: string } : undefined;
    const description = (video?.soundtrack ? "成片原声将替换生成音轨。" : "") + (development ? "开发环境不扣平台余额，调用模型仍可能产生费用。" : "确认后将按本次报价提交任务。");
    const accepted = await confirmAction({
        title: studio ? "生成商品图"
            : { text: "生成文本", image: "生成图片", audio: "生成音频", video: "生成视频" }[action],
        description: video?.yumu ? `${video.seconds} 秒 · ${video.resolution} · ${video.ratio}。${description}` : description,
        confirmText: "确认生成",
        quote: studio ? { label: "生成 1 张图片", amount: formatFen(confirmed) } : {
            model: development && video?.yumu ? offer.channel + " · " + offer.model : offer.model,
            label: development ? "平台报价" : "本次费用", amount: formatFen(confirmed),
            original: formatFen(pricing.base), saving: pricing.saving ? formatFen(pricing.saving) : undefined,
        },
    }, options.signal);
    if (!accepted) throw new ModelExecutionError("MODEL_TASK_CANCELLED");
    options.signal?.throwIfAborted();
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
    if (media.assetId) return "asset:" + media.assetId;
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
