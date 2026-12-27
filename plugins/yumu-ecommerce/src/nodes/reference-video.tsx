import { Clapperboard, RefreshCw, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { CanvasNodeContentProps, CanvasNodeContext, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { api, type Asset } from "@infinite-canvas/yumu-client";
import { createPreviewUrl, uploadChecked, usablePreviewUrl, useAsset } from "../lib/assets";
import { formatDuration, formatSize } from "../lib/media";
import { errorMessage, read, save, type ReferenceVideoData } from "../lib/node-data";
import { TYPES } from "../lib/types";
import { AssetPicker, Spinner } from "../components/asset-picker";
import { NodeFrame } from "../components/node-frame";
import { VideoPreview } from "../components/video-preview";

/** 校验格式与时长后直传云存储，进度与失败原因写回节点。 */
async function uploadVideo(ctx: CanvasNodeContext, file: File, signal: AbortSignal, onProgress: (fraction: number) => void) {
    const put = (patch: Partial<ReferenceVideoData>) => save<ReferenceVideoData>(ctx, patch).catch(() => undefined);
    await put({ uploading: true, error: undefined });
    try {
        const asset = await uploadChecked(file, signal, onProgress);
        signal.throwIfAborted();
        if (asset.status === "rejected") throw new Error(asset.reject_reason || "视频未通过检查，请更换视频");
        if (asset.status === "failed") throw new Error(asset.failure_reason || "视频校验失败，请重新上传");
        await put({
            uploading: false,
            assetId: asset.id,
            filename: asset.filename,
            bytes: asset.size,
            durationMs: asset.duration_ms ?? undefined,
            width: asset.width,
            height: asset.height,
            previewUrl: createPreviewUrl(file),
            error: undefined,
        });
    } catch (error) {
        // 取消或离开页面不算失败，节点回到未上传状态。
        await put({ uploading: false, error: signal.aborted ? undefined : errorMessage(error) });
    }
}

function ReferenceVideoContent({ ctx }: CanvasNodeContentProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const data = read<ReferenceVideoData>(ctx.node);
    const asset = useAsset(data.assetId);
    const projectId = ctx.getSnapshot().projectId;
    const readyId = asset?.status === "ready" ? asset.id : undefined;
    useEffect(() => {
        if (!projectId || !readyId || ctx.scope.signal.aborted) return;
        // 节点已写入且素材校验通过。预处理不可用时由首次对话按需准备。
        void api.prepareDirector(projectId, readyId, ctx.scope.signal).catch(() => undefined);
    }, [projectId, readyId, ctx.scope.signal]);
    const [dragging, setDragging] = useState(false);
    const [progress, setProgress] = useState<number | null>(null);
    const [name, setName] = useState("");
    const upload = useRef<AbortController | null>(null);
    const picker = useRef<HTMLInputElement>(null);
    useEffect(() => () => upload.current?.abort(), []);

    const choose = async (file: File) => {
        upload.current?.abort();
        const controller = new AbortController();
        upload.current = controller;
        setName(file.name);
        setProgress(null);
        await uploadVideo(ctx, file, controller.signal, setProgress);
    };
    const fromLibrary = (picked: Asset) => void save<ReferenceVideoData>(ctx, {
        assetId: picked.id,
        filename: picked.filename,
        durationMs: picked.duration_ms ?? undefined,
        width: picked.width,
        height: picked.height,
        bytes: picked.size,
        previewUrl: undefined,
        error: undefined,
    }).catch(() => undefined);
    const clear = () => {
        upload.current?.abort();
        void save<ReferenceVideoData>(ctx, { assetId: undefined, previewUrl: undefined, filename: undefined, durationMs: undefined, width: undefined, height: undefined, bytes: undefined, error: undefined }).catch(() => undefined);
    };
    const openPicker = () => picker.current?.click();

    const { theme } = ctx;
    const muted = { color: theme.node.muted };
    const checking = asset?.status === "uploaded" || asset?.status === "checking";
    const rejected = asset?.status === "rejected" ? asset.reject_reason || "视频未通过检查，请更换视频" : "";
    const failed = asset?.status === "failed" ? asset.failure_reason || "视频校验失败，请重新上传" : "";
    const problem = rejected || failed || data.error || (data.assetId && asset === null ? "素材不存在或已过期，请重新上传" : "");
    const src = rejected || failed ? undefined : usablePreviewUrl(data.previewUrl) ?? (asset?.status === "ready" ? asset.url : undefined);
    const preview = Boolean(src) && !rejected && !failed && asset !== null;
    const usable = asset?.status === "ready";
    const percent = `${Math.round((progress ?? 0) * 100)}%`;

    return (
        <NodeFrame ctx={ctx} icon={<Clapperboard className="size-3.5" />} label="参考视频" status={usable ? <span className="truncate">{data.filename}</span> : checking ? <span>校验中…</span> : undefined}>
            <div
                className="flex min-h-0 flex-1 flex-col gap-2"
                onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!data.uploading) setDragging(true); }}
                onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
                onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setDragging(false);
                    const file = Array.from(event.dataTransfer.files).find((item) => item.type.startsWith("video/"));
                    if (file) void choose(file);
                }}
            >
                <input
                    ref={picker}
                    type="file"
                    accept="video/mp4,video/quicktime"
                    className="hidden"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void choose(file);
                    }}
                />
                {data.uploading ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-4 text-center" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                        <p role="status" className="flex items-center gap-2">{progress === null ? <><Spinner />正在读取视频…</> : "正在上传…"}</p>
                        <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: progress === null ? "0%" : percent }} />
                        </div>
                        <div className="flex w-full items-center justify-between gap-2" style={muted}>
                            <span className="min-w-0 truncate">{name}{progress === null ? "" : ` · ${percent}`}</span>
                            <Button type="button" size="xs" variant="ghost" className="-mr-2 text-muted-foreground" onClick={() => upload.current?.abort()}>取消</Button>
                        </div>
                    </div>
                ) : preview ? (
                    <VideoPreview src={src!} className="flex-1" />
                ) : data.assetId && !asset ? (
                    <p className="flex flex-1 items-center justify-center gap-2" style={muted}><Spinner />正在读取视频…</p>
                ) : (
                    <button
                        type="button"
                        className="flex flex-1 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center transition hover:opacity-80"
                        style={{ borderColor: dragging ? theme.node.activeStroke : theme.node.stroke, background: theme.node.panel, color: theme.node.text }}
                        onClick={openPicker}
                    >
                        <Upload className="size-6" style={muted} />
                        <span>拖拽视频到此处，或点击上传</span>
                        <span className="text-[11px]" style={muted}>MP4 / MOV · 不超过 512 MB<br />2～45 秒 · 具体时长以所选模型为准</span>
                    </button>
                )}
                {problem ? <p role="alert" className="text-destructive">{problem}</p> : null}
                {checking ? <p role="status" className="flex items-center gap-1.5" style={muted}><Spinner />{asset?.status === "uploaded" ? "已上传，等待校验…" : "视频校验中…"}</p> : null}
                {preview ? <p className="text-[11px] tabular-nums" style={muted}>{formatDuration(data.durationMs ?? 0)} · {data.width}×{data.height} · {formatSize(data.bytes ?? 0)}</p> : null}
                <div className="flex items-center gap-1.5">
                    <Button type="button" size="sm" variant="outline" className="flex-1" onClick={openPicker}>
                        {preview ? <RefreshCw /> : <Upload />}
                        {preview ? "更换" : "选择视频"}
                    </Button>
                    <AssetPicker kind="video" onPick={fromLibrary} />
                    {data.assetId || problem ? <Button type="button" size="icon-sm" variant="ghost" aria-label="删除视频" onClick={clear}><Trash2 /></Button> : null}
                </div>
            </div>
        </NodeFrame>
    );
}

export const referenceVideo: CanvasNodeDefinition = {
    type: TYPES.referenceVideo,
    title: "参考视频",
    icon: <Clapperboard className="size-4" />,
    description: "上传或从素材库选择参考视频",
    defaultSize: { width: 320, height: 400 },
    defaultMetadata: { yumu: {} },
    minimapColor: "#06b6d4",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: ReferenceVideoContent,
};
