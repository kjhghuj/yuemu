// 节点业务数据统一放在 metadata.yumu 下，随画布文档保存；刷新或换设备后依据其中的编号向后端取回内容。
import type { CanvasNodeContext, CanvasNodeMetadata, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { DEFAULT_VIDEO_OPTIONS, type Story, type DirectorPreview, type DirectorTurn } from "@infinite-canvas/yumu-client";

export type ReferenceVideoData = {
    assetId?: string;
    /** 本次会话的本地预览地址，刷新后不再使用。 */
    previewUrl?: string;
    filename?: string;
    durationMs?: number;
    width?: number;
    height?: number;
    bytes?: number;
    uploading?: boolean;
    error?: string;
};

/** lid 是上传期间使用的本地标识，上传完成后以 assetId 为准；purpose 是辅助图片的用途标记。 */
export type ProductImage = { lid?: string; assetId?: string; previewUrl?: string; filename?: string; width?: number; height?: number; uploading?: boolean; error?: string; purpose?: string };
export type ProductImagesData = { images: ProductImage[] };

export type HistoryVersion = { jobId: string; outputId: string; createdAt: string };
export type DirectorSession = {
    context: string;
    messages: DirectorTurn[];
    callId?: string;
    priorPrompts?: string[];
    brief: string;
    preview?: DirectorPreview;
    edits?: string[];
    revised?: boolean;
    restored?: boolean;
};
export type GeneratorData = {
    useDirector?: boolean;
    directModel?: string;
    story?: Story | null;
    storyTask?: string | null;
    directorKind?: "original" | "remix" | null;
    audioId?: string | null;
    soundtrack?: boolean;
    audioStart?: number;
    audioLoop?: boolean;
    inputMode?: "auto" | "text" | "first" | "frames" | "reference";
    seconds?: number;
    pendingRunId?: string | null;
    runId?: string;
    directorChoice?: string;
    videoChoice?: string;
    openReview?: string;
    analysisId?: string;
    appliedAnalysisId?: string;
    market: string;
    language: string;
    resolution: string;
    ratio: string;
    brief: string;
    director?: DirectorSession;
    /** 进行中或最近一次任务的编号，刷新后据此继续查询任务状态。 */
    jobId?: string | null;
    /** 提交中保留的幂等键：网络异常后重试不会重复建立任务、重复扣费。 */
    pendingKey?: string | null;
    pendingQuoteId?: string | null;
    pendingPreviewId?: string | null;
    submittedPreviewId?: string | null;
    /** 已完成的历史版本，按生成顺序排列。 */
    history: HistoryVersion[];
};

export type VideoRun = { taskId: string; nodeId: string; projectId: string };
export type ResultData = { outputId?: string; jobId?: string | null; directJobId?: string; run?: VideoRun };

export function usesDirector(settings: ReadonlyCanvasNode, review?: ReadonlyCanvasNode) {
    const data = read<GeneratorData>(settings);
    const plan = read<GeneratorData>(review);
    return !!data.useDirector || [data, plan].some(item => item.director || item.pendingKey || item.analysisId || item.jobId);
}

export const read = <T extends object>(node: ReadonlyCanvasNode | null | undefined) => (node?.metadata?.yumu ?? {}) as Partial<T>;
export const write = <T extends object>(node: ReadonlyCanvasNode | null | undefined, patch: Partial<T>) => ({ yumu: { ...read<T>(node), ...patch } }) as CanvasNodeMetadata;
/** 以节点最新数据合并写入，异步回调里也不会覆盖期间的其他修改。 */
/** 以目标节点最新数据合并写入，异步回调里也不会覆盖期间的其他修改；结果节点据此更新上游的生成节点。 */
export const saveNode = <T extends object>(ctx: CanvasNodeContext, nodeId: string, patch: Partial<T>, signal?: AbortSignal) => ctx.transact([{ type: "update_node", id: nodeId, metadata: write<T>(ctx.getNode(nodeId), patch) }], { signal });
export const save = <T extends object>(ctx: CanvasNodeContext, patch: Partial<T>, signal?: AbortSignal) => saveNode<T>(ctx, ctx.node.id, patch, signal);

export const errorMessage = (error: unknown) => (error instanceof Error && error.message ? error.message : "操作未完成，请稍后重试");

/** 生成参数：节点数据里缺省的字段回落到默认选项，读取后始终有值。 */
export function optionsOf(node: ReadonlyCanvasNode | null | undefined) {
    const data = read<GeneratorData>(node);
    return {
        market: data.market ?? DEFAULT_VIDEO_OPTIONS.market,
        language: data.language ?? DEFAULT_VIDEO_OPTIONS.language,
        resolution: data.resolution ?? DEFAULT_VIDEO_OPTIONS.resolution,
        ratio: data.ratio ?? DEFAULT_VIDEO_OPTIONS.ratio,
    };
}
