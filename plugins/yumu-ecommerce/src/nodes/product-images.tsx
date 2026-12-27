import { ChevronLeft, ChevronRight, Images, Plus, Tag, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import type { CanvasNodeContentProps, CanvasNodeContext, CanvasNodeDefinition, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { PRODUCT_IMAGES, type Asset } from "@infinite-canvas/yumu-client";
import { createPreviewUrl, uploadChecked, usablePreviewUrl, useAsset } from "../lib/assets";
import { errorMessage, read, save, type ProductImage, type ProductImagesData } from "../lib/node-data";
import { TYPES } from "../lib/types";
import { AssetPicker, Spinner } from "../components/asset-picker";
import { NodeFrame } from "../components/node-frame";

const imagesOf = (ctx: CanvasNodeContext) => read<ProductImagesData>(ctx.getNode(ctx.node.id)).images ?? [];
const writeImages = (ctx: CanvasNodeContext, images: ProductImage[]) => save<ProductImagesData>(ctx, { images }).catch(() => undefined);

/** 校验格式与大小后直传云存储；每张图片独立上传，进度与失败原因写回对应位置。 */
async function uploadImage(ctx: CanvasNodeContext, lid: string, file: File, signal: AbortSignal, onProgress: (fraction: number) => void) {
    await writeImages(ctx, [...imagesOf(ctx), { lid, filename: file.name, uploading: true }]);
    const put = (patch: Partial<ProductImage>) => writeImages(ctx, imagesOf(ctx).map((image) => (image.lid === lid ? { ...image, ...patch } : image)));
    try {
        const asset = await uploadChecked(file, signal, onProgress);
        signal.throwIfAborted();
        const error = asset.status === "rejected" ? asset.reject_reason || "图片未通过检查，请更换" : asset.status === "failed" ? asset.failure_reason || "图片校验失败，请重新上传" : undefined;
        await put({ uploading: false, assetId: asset.id, width: asset.width, height: asset.height, previewUrl: createPreviewUrl(file), error });
    } catch (error) {
        // 取消或离开页面不算失败，直接移除这个位置。
        if (signal.aborted) await writeImages(ctx, imagesOf(ctx).filter((image) => image.lid !== lid));
        else await put({ uploading: false, error: errorMessage(error) });
    }
}

function ProductImagesContent({ ctx }: CanvasNodeContentProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const images = read<ProductImagesData>(ctx.node).images ?? [];
    const [progress, setProgress] = useState<Record<string, number>>({});
    const [notice, setNotice] = useState("");
    const [sortError, setSortError] = useState("");
    const [zoom, setZoom] = useState<number | null>(null);
    const uploads = useRef(new Map<string, AbortController>());
    const picker = useRef<HTMLInputElement>(null);
    const dragFrom = useRef<number | null>(null);
    useEffect(() => {
        const pending = uploads.current;
        return () => {
            for (const controller of pending.values()) controller.abort();
        };
    }, []);

    const add = (files: File[]) => {
        const room = Math.max(0, PRODUCT_IMAGES.count - imagesOf(ctx).length);
        setNotice(files.length > room ? `最多添加 ${PRODUCT_IMAGES.count} 张商品图片` : "");
        for (const file of files.slice(0, room)) {
            const lid = nanoid();
            const controller = new AbortController();
            uploads.current.set(lid, controller);
            void uploadImage(ctx, lid, file, controller.signal, (fraction) => setProgress((current) => ({ ...current, [lid]: fraction }))).finally(() => {
                uploads.current.delete(lid);
                setProgress((current) => ({ ...current, [lid]: 0 }));
            });
        }
    };
    const remove = (index: number) => {
        const lid = images[index]?.lid;
        if (lid) uploads.current.get(lid)?.abort();
        void writeImages(ctx, images.filter((_, position) => position !== index));
    };
    // 用途标记随画布保存，按已上传图片的顺序写入导演要求。
    const mark = (index: number, purpose: string) => void writeImages(ctx, images.map((image, position) => (position === index ? { ...image, purpose: purpose || undefined } : image)));
    // 第一张即主图，拖动调整顺序。
    const reorder = async (from: number | null, to: number) => {
        dragFrom.current = null;
        if (from === null || from === to || from < 0 || to < 0 || from >= images.length || to >= images.length) return;
        const next = [...images];
        next.splice(to, 0, ...next.splice(from, 1));
        try {
            await save<ProductImagesData>(ctx, { images: next });
            setSortError("");
            setZoom(current => current === from ? to : current);
        } catch (error) {
            setSortError(errorMessage(error));
        }
    };
    const fromLibrary = (asset: Asset) => void writeImages(ctx, [...imagesOf(ctx), { assetId: asset.id, filename: asset.filename, width: asset.width, height: asset.height }]);
    const openPicker = () => picker.current?.click();
    const { theme } = ctx;
    const muted = { color: theme.node.muted };

    return (
        <NodeFrame ctx={ctx} icon={<Images className="size-3.5" />} label="商品图片" status={<span className="tabular-nums">{images.length}/{PRODUCT_IMAGES.count}</span>}>
            <div
                className="flex min-h-0 flex-1 flex-col gap-2"
                onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
                onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    add(Array.from(event.dataTransfer.files).filter((item) => item.type.startsWith("image/")));
                }}
            >
                <input
                    ref={picker}
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(event) => {
                        add(Array.from(event.target.files ?? []));
                        event.target.value = "";
                    }}
                />
                <div data-canvas-no-zoom className="grid min-h-0 flex-1 grid-cols-3 content-start gap-2 overflow-y-auto">
                    {images.map((image, index) => (
                        <Tile
                            key={image.lid ?? image.assetId}
                            ctx={ctx}
                            image={image}
                            index={index}
                            progress={image.lid ? progress[image.lid] : undefined}
                            onZoom={() => setZoom(index)}
                            onRemove={() => remove(index)}
                            onDragStart={() => { dragFrom.current = index; }}
                            onDrop={() => void reorder(dragFrom.current, index)}
                            onMark={index ? (purpose) => mark(index, purpose) : undefined}
                        />
                    ))}
                    {images.length < PRODUCT_IMAGES.count ? (
                        <button type="button" aria-label="添加商品图片" title="添加商品图片" className="grid aspect-square cursor-pointer place-items-center rounded-lg border border-dashed transition hover:bg-accent" style={{ borderColor: theme.node.stroke, color: theme.node.muted }} onClick={openPicker}>
                            <Plus className="size-5" />
                        </button>
                    ) : null}
                </div>
                {zoom === null && sortError && <p role="alert" className="text-destructive">{sortError}</p>}
                {notice ? <p role="alert" className="text-destructive">{notice}</p> : null}
                <div className="flex items-center gap-2">
                    <AssetPicker kind="image" onPick={fromLibrary}>从素材库添加</AssetPicker>
                </div>
                <p className="text-[11px]" style={muted}>第一张为主图，可拖动或点开图片排序；点角标标记用途</p>
                <Dialog open={zoom !== null} onOpenChange={(open) => { if (!open) setZoom(null); }}>
                    {zoom !== null && <span hidden data-canvas-editor-open />}
                    <DialogContent data-canvas-shortcuts-ignore onContextMenu={event => event.stopPropagation()} className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto p-3" aria-describedby={undefined}>
                        <DialogTitle className="sr-only">查看商品图片</DialogTitle>
                        {zoom !== null && images[zoom] ? (
                            <div className="flex flex-col gap-2">
                                {sortError && <p role="alert" className="text-destructive">{sortError}</p>}
                                <Zoomed ctx={ctx} image={images[zoom]} />
                                {images.length > 1 && <div className="flex flex-wrap justify-center gap-2">
                                    <Button variant="ghost" disabled={!zoom} onClick={() => void reorder(zoom, 0)}>设为主图</Button>
                                    <Button variant="ghost" disabled={!zoom} onClick={() => void reorder(zoom, zoom - 1)}>前移</Button>
                                    <Button variant="ghost" disabled={zoom === images.length - 1} onClick={() => void reorder(zoom, zoom + 1)}>后移</Button>
                                </div>}
                                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                    <Button type="button" size="icon-sm" variant="ghost" aria-label="上一张" onClick={() => setZoom((zoom - 1 + images.length) % images.length)}><ChevronLeft /></Button>
                                    <span className="min-w-0 truncate">{zoom === 0 ? "主图" : `辅助图片 ${zoom + 1}`}{images[zoom].purpose ? ` · ${images[zoom].purpose}` : ""} · {images[zoom].filename}</span>
                                    <Button type="button" size="icon-sm" variant="ghost" aria-label="下一张" onClick={() => setZoom((zoom + 1) % images.length)}><ChevronRight /></Button>
                                </div>
                            </div>
                        ) : null}
                    </DialogContent>
                </Dialog>
            </div>
        </NodeFrame>
    );
}

function Zoomed({ ctx, image }: { ctx: CanvasNodeContext; image: ProductImage }) {
    const asset = useAsset(image.assetId);
    const src = usablePreviewUrl(image.previewUrl) ?? (asset?.status === "ready" ? asset.url : undefined);
    const checking = asset?.status === "uploaded" || asset?.status === "checking";
    return src ? (
        <div className="flex flex-col gap-2">
            <img src={src} alt={image.filename} className="max-h-[max(8rem,calc(100dvh-12rem))] w-full rounded-lg object-contain" draggable={false} />
            {checking ? <p role="status" className="flex items-center justify-center gap-2 text-xs text-muted-foreground"><Spinner />图片校验中…</p> : null}
        </div>
    ) : <p className="py-10 text-center text-xs text-muted-foreground">{asset === null ? "图片不存在或已过期" : checking ? <span className="inline-flex items-center gap-2"><Spinner />图片校验中…</span> : "正在读取…"}</p>;
}

type TileProps = { ctx: CanvasNodeContext; image: ProductImage; index: number; progress?: number; onZoom: () => void; onRemove: () => void; onDragStart: () => void; onDrop: () => void; onMark?: (purpose: string) => void };

function Tile({ ctx, image, index, progress, onZoom, onRemove, onDragStart, onDrop, onMark }: TileProps) {
    const asset = useAsset(image.assetId);
    const pressed = useRef<EventTarget | null>(null);
    const { theme } = ctx;
    const rejected = asset?.status === "rejected" ? asset.reject_reason || "图片未通过检查，请更换" : "";
    const failed = asset?.status === "failed" ? asset.failure_reason || "图片校验失败，请重新上传" : "";
    const checking = asset?.status === "uploaded" || asset?.status === "checking";
    const problem = image.error || rejected || failed || (image.assetId && asset === null ? "图片不存在或已过期" : "");
    const src = usablePreviewUrl(image.previewUrl) ?? (asset?.status === "ready" ? asset.url : undefined);
    const label = index === 0 ? "主图" : "辅助";
    return (
        <div
            className="group/tile relative aspect-square overflow-hidden rounded-lg border"
            style={{ borderColor: theme.node.stroke, background: theme.node.panel }}
            draggable={!image.uploading}
            onPointerDownCapture={(event) => { pressed.current = event.target; }}
            onDragStart={(event) => {
                event.stopPropagation();
                // 在用途角标上按下属于点击，不拖动图片。
                if (pressed.current instanceof Element && pressed.current.closest("[data-purpose-tag]")) { event.preventDefault(); return; }
                event.dataTransfer.effectAllowed = "move";
                onDragStart();
            }}
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
            onDrop={(event) => {
                event.preventDefault();
                // 拖入的是文件时交给节点整体处理，拖动的是已有图片时调整顺序。
                if (event.dataTransfer.files.length) return;
                event.stopPropagation();
                onDrop();
            }}
        >
            {src ? (
                <img src={src} alt={`${label} ${index + 1}`} title={image.filename} draggable={false} className="h-full w-full cursor-zoom-in object-cover" onClick={onZoom} />
            ) : image.uploading ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-2">
                    <Spinner />
                    <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
                    </div>
                </div>
            ) : (
                <p role="alert" className="flex h-full items-center justify-center p-1.5 text-center text-[11px] leading-4 text-destructive">{problem}</p>
            )}
            {src && checking ? <span role="status" className="pointer-events-none absolute bottom-1 left-1 inline-flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] leading-4 text-white"><Spinner />校验中</span> : null}
            {src && problem ? <span role="alert" className="pointer-events-none absolute inset-x-1 bottom-1 line-clamp-2 rounded bg-black/70 px-1.5 py-0.5 text-center text-[10px] leading-4 text-red-200">{problem}</span> : null}
            {onMark ? <PurposeTag image={image} index={index} theme={theme} onCommit={onMark} /> : <span className="pointer-events-none absolute left-1 top-1 rounded-md px-1.5 py-0.5 text-[10px] leading-4" style={{ background: theme.toolbar.panel, color: theme.node.text }}>{label}</span>}
            <button type="button" aria-label={`删除第 ${index + 1} 张图片`} title="删除" className="absolute right-1 top-1 grid size-6 place-items-center rounded-md opacity-0 transition focus-visible:opacity-100 any-pointer-coarse:opacity-100 hover:bg-accent group-hover/tile:opacity-100" style={{ background: theme.toolbar.panel, color: theme.node.text }} onClick={onRemove}>
                <X className="size-3.5" />
            </button>
        </div>
    );
}

/** 辅助图片的角标也是用途标记的入口：点开后输入，回车或点别处保存，清空即取消标记。 */
function PurposeTag({ image, index, theme, onCommit }: { image: ProductImage; index: number; theme: CanvasTheme; onCommit: (purpose: string) => void }) {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("");
    const commit = () => {
        setOpen(false);
        const purpose = value.trim();
        if (purpose !== (image.purpose ?? "")) onCommit(purpose);
    };
    return (
        <Popover open={open} onOpenChange={(next) => { if (!next) commit(); else setValue(image.purpose ?? ""); setOpen(next); }}>
            <PopoverTrigger asChild>
                <button type="button" data-purpose-tag title={image.purpose ? "修改用途标记" : "标记用途"} className="absolute left-1 top-1 flex max-w-[calc(100%-2.25rem)] cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] leading-4 transition hover:opacity-80" style={{ background: theme.toolbar.panel, color: theme.node.text }}>
                    <span className="min-w-0 truncate">{image.purpose ?? "辅助"}</span>
                    <Tag className="size-2.5 shrink-0" style={{ color: theme.node.muted }} />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={6} className="w-52 p-2">
                <Input autoFocus value={value} aria-label={`第 ${index + 1} 张图片的用途`} placeholder="如：细节、场景、包装" className="h-8" onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); commit(); } }} />
            </PopoverContent>
        </Popover>
    );
}

export const productImages: CanvasNodeDefinition = {
    type: TYPES.productImages,
    title: "商品图片",
    icon: <Images className="size-4" />,
    description: "1～6 张商品图片，第一张为主图",
    defaultSize: { width: 320, height: 400 },
    defaultMetadata: { yumu: { images: [] } },
    minimapColor: "#a78bfa",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: ProductImagesContent,
};
