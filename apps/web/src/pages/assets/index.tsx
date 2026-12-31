import { AudioLines, CircleAlert, Clapperboard, Images, LoaderCircle, Play, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { formatTime, type Asset } from "@infinite-canvas/yumu-client";
import { uploadChecked, useAssetList } from "canvas-plugin-yumu-ecommerce/lib/assets";
import { formatDuration, formatSize } from "canvas-plugin-yumu-ecommerce/lib/media";
import { errorMessage } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { PageHeader } from "../../components/page-header";
import { ErrorView, LoadingView, StateView } from "../../components/state-views";

type Kind = "all" | Asset["kind"];
type Upload = { key: number; filename: string; kind: Asset["kind"]; progress: number | null; error?: string };

const kinds: { value: Kind; label: string }[] = [{ value: "all", label: "全部" }, { value: "video", label: "视频" }, { value: "image", label: "图片" }, { value: "audio", label: "音频" }];

export default function AssetsPage() {
    const { list: assets, refresh } = useAssetList();
    const [kind, setKind] = useState<Kind>("all");
    const [uploads, setUploads] = useState<Upload[]>([]);
    const [preview, setPreview] = useState<Asset | null>(null);
    const [dragging, setDragging] = useState(false);
    const picker = useRef<HTMLInputElement>(null);
    const pending = useRef(new Map<number, AbortController>());
    const seq = useRef(0);
    useEffect(() => {
        const active = pending.current;
        return () => {
            for (const controller of active.values()) controller.abort();
        };
    }, []);

    const add = (files: File[]) => {
        for (const file of files) {
            const key = ++seq.current;
            const controller = new AbortController();
            pending.current.set(key, controller);
            const update = (value: Partial<Upload>) => setUploads((items) => items.map((item) => (item.key === key ? { ...item, ...value } : item)));
            const remove = () => setUploads((items) => items.filter((item) => item.key !== key));
            setUploads((items) => [...items, { key, filename: file.name, kind: file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : "image", progress: null }]);
            void uploadChecked(file, controller.signal, (progress) => update({ progress })).then(
                () => {
                    pending.current.delete(key);
                    remove();
                    void refresh();
                },
                (error: unknown) => {
                    pending.current.delete(key);
                    // 主动取消的上传直接移除，其余保留并说明原因。
                    if (controller.signal.aborted) remove();
                    else update({ error: errorMessage(error) });
                },
            );
        }
    };
    const cancel = (key: number) => {
        pending.current.get(key)?.abort();
        pending.current.delete(key);
    };
    const openPicker = () => picker.current?.click();

    const counts = Object.fromEntries(kinds.map(({ value }) => [value, assets?.filter((asset) => value === "all" || asset.kind === value).length ?? 0]));
    const shown = assets?.filter((asset) => kind === "all" || asset.kind === kind) ?? [];

    return (
        <div
            className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6"
            onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
            }}
            onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                add(Array.from(event.dataTransfer.files));
            }}
        >
            <input
                ref={picker}
                type="file"
                multiple
                accept="video/mp4,video/quicktime,image/jpeg,image/png,image/webp,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a"
                className="hidden"
                onChange={(event) => {
                    add(Array.from(event.target.files ?? []));
                    event.target.value = "";
                }}
            />
            <PageHeader title="我的素材" description="上传的视频、图片和音频保存在云端私人素材库，创作时可以直接选用。">
                <Button onClick={openPicker}><Upload className="size-4" />上传素材</Button>
            </PageHeader>
            <p className="mb-4 text-xs text-muted-foreground">视频 MP4 / MOV，2～45 秒，不超过 512 MB；图片 JPG / PNG / WebP，音频 MP3 / WAV / M4A，单个不超过 30 MiB。可以把文件直接拖进这个页面。</p>
            <Tabs value={kind} onValueChange={(value) => setKind(value as Kind)}>
                <TabsList>
                    {kinds.map(({ value, label }) => (
                        <TabsTrigger key={value} value={value}>
                            {label}
                            <span className="text-xs font-normal tabular-nums text-muted-foreground">{counts[value]}</span>
                        </TabsTrigger>
                    ))}
                </TabsList>
            </Tabs>
            {!assets ? (
                assets === null ? <ErrorView className="mt-4" message="素材暂时无法读取，请检查网络后重试。" onRetry={() => void refresh()} /> : <LoadingView className="mt-4" label="正在加载素材…" />
            ) : !assets.length ? (
                <StateView className="mt-4">
                    <span className="grid size-12 place-items-center rounded-full bg-muted"><Images className="size-5" /></span>
                    <p className="text-base font-medium text-foreground">素材库还是空的</p>
                    <p>上传视频、图片和音频，创作时可以直接从素材库选择。</p>
                    <Button className="mt-2" onClick={openPicker}><Upload className="size-4" />上传素材</Button>
                </StateView>
            ) : (
                <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {uploads.map((upload) => (
                        <UploadCard key={upload.key} upload={upload} onCancel={() => cancel(upload.key)} />
                    ))}
                    <button
                        type="button"
                        onClick={openPicker}
                        className={cn(
                            "flex aspect-video cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border text-sm text-muted-foreground outline-none transition focus-visible:ring-[3px] focus-visible:ring-ring/50 hover:border-brand/50 hover:text-foreground",
                            dragging && "border-brand bg-brand/5 text-foreground",
                        )}
                    >
                        <Upload className="size-6" />
                        拖拽或点击上传
                    </button>
                    {shown.map((asset) => (
                        <AssetCard key={asset.id} asset={asset} onPreview={setPreview} />
                    ))}
                    {!shown.length ? (
                        <StateView className="col-span-full">
                            <p className="text-base font-medium text-foreground">还没有{kind === "video" ? "视频" : kind === "audio" ? "音频" : "图片"}</p>
                            <p>把文件拖到这里，或点击「上传素材」添加。</p>
                        </StateView>
                    ) : null}
                </div>
            )}

            <Dialog open={preview !== null} onOpenChange={(open) => { if (!open) setPreview(null); }}>
                <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto overscroll-contain p-3" aria-describedby={undefined}>
                    <DialogTitle className="sr-only">素材预览</DialogTitle>
                    {preview ? (
                        <div className="flex flex-col gap-3">
                            <div className="overflow-hidden rounded-lg bg-black">
                                {preview.kind === "audio" ? <audio src={preview.url} controls className="w-full" /> : preview.kind === "video" ? (
                                    <video key={preview.id} src={preview.url} controls autoPlay playsInline className="mx-auto max-h-[min(70dvh,calc(100dvh-7rem))] object-contain w-full" />
                                ) : (
                                    <img key={preview.id} src={preview.url} alt={preview.filename} className="mx-auto max-h-[min(70dvh,calc(100dvh-7rem))] object-contain w-auto" draggable={false} />
                                )}
                            </div>
                            <div className="flex items-start flex-wrap justify-between gap-3 px-1 pb-1 text-sm">
                                <div className="min-w-0">
                                    <p className="wrap-anywhere font-medium">{preview.filename}</p>
                                    <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                                        上传于 {formatTime(preview.created_at)} · 保留至 {new Date(preview.expires_at).toLocaleDateString("zh-CN")}
                                    </p>
                                </div>
                                <Status asset={preview} />
                            </div>
                        </div>
                    ) : null}
                </DialogContent>
            </Dialog>
        </div>
    );
}

function Status({ asset }: { asset: Asset }) {
    if (asset.status === "uploaded") return <Badge variant="secondary"><LoaderCircle className="animate-spin" />等待校验</Badge>;
    if (asset.status === "checking") return <Badge variant="secondary"><LoaderCircle className="animate-spin" />校验中</Badge>;
    if (asset.status === "failed") return <Badge variant="destructive">校验失败</Badge>;
    if (asset.status === "rejected") return <Badge variant="destructive">未通过</Badge>;
    return null;
}

function AssetCard({ asset, onPreview }: { asset: Asset; onPreview: (asset: Asset) => void }) {
    const reason = asset.status === "rejected" ? asset.reject_reason || "素材未通过检查，请更换"
        : asset.status === "failed" ? asset.failure_reason || "素材校验失败，请重新上传" : "";
    return (
        <article className="overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-brand/50">
            <button
                type="button"
                aria-label={`预览 ${asset.filename}`}
                disabled={!asset.url}
                className="relative block aspect-video w-full cursor-pointer overflow-hidden bg-black outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default"
                onClick={() => onPreview(asset)}
            >
                {asset.kind === "audio" ? <span className="grid h-full place-content-center justify-items-center gap-2 bg-muted text-muted-foreground">
                    <AudioLines />{asset.duration_ms ? formatDuration(asset.duration_ms) : "音频"}
                </span> : asset.url ? (
                    asset.kind === "video" ? (
                        <video src={asset.url} preload="metadata" muted playsInline className="h-full w-full object-cover" />
                    ) : (
                        <img src={asset.url} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
                    )
                ) : (
                    <span className="grid h-full place-items-center bg-muted text-muted-foreground">{asset.kind === "video" ? <Clapperboard className="size-8" /> : <Images className="size-8" />}</span>
                )}
                {asset.kind === "video" && asset.url ? (
                    <>
                        <span className="absolute inset-0 grid place-items-center">
                            <span className="grid size-10 place-items-center rounded-full bg-black/55 text-white"><Play className="ml-0.5 size-4 fill-current" /></span>
                        </span>
                        {asset.duration_ms ? <span className="absolute bottom-1.5 right-1.5 rounded-full bg-black/65 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">{formatDuration(asset.duration_ms)}</span> : null}
                    </>
                ) : null}
                <span className="absolute left-1.5 top-1.5"><Status asset={asset} /></span>
            </button>
            <div className="flex flex-col gap-1 p-3">
                <p className="truncate text-sm font-medium" title={asset.filename}>{asset.filename}</p>
                <p className="text-xs text-muted-foreground tabular-nums">{asset.width ? `${asset.width}×${asset.height} · ` : ""}{formatSize(asset.size)}</p>
                <p className="text-xs text-muted-foreground tabular-nums">{formatTime(asset.created_at)}</p>
                {reason ? <p className="line-clamp-2 text-xs leading-5 text-destructive" title={reason}>{reason}</p> : null}
            </div>
        </article>
    );
}

function UploadCard({ upload, onCancel }: { upload: Upload; onCancel: () => void }) {
    const percent = `${Math.round((upload.progress ?? 0) * 100)}%`;
    return (
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className={cn("flex aspect-video flex-col items-center justify-center gap-2 px-4 text-center", !upload.error && "bg-muted/40")}>
                {upload.error ? (
                    <>
                        <CircleAlert className="size-6 shrink-0 text-destructive" />
                        <p role="alert" className="line-clamp-3 text-xs leading-5 text-destructive">{upload.error}</p>
                    </>
                ) : (
                    <>
                        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />{upload.progress === null ? "正在读取…" : "正在上传…"}</p>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: upload.progress === null ? "0%" : percent }} />
                        </div>
                        <p className="text-xs tabular-nums text-muted-foreground">{upload.progress === null ? "" : percent}</p>
                    </>
                )}
            </div>
            <div className="flex flex-wrap items-start gap-1 p-3">
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={upload.filename}>{upload.filename}</p>
                    <p className="text-xs text-muted-foreground">{upload.error ? "上传未完成，可以重新选择这个文件" : "上传后保存在云端素材库"}</p>
                </div>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={upload.error ? "关闭" : "取消上传"} onClick={onCancel}><X /></Button>
            </div>
        </div>
    );
}
