import { FolderOpen, LoaderCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import type { Asset } from "@infinite-canvas/yumu-client";
import { useAssetList } from "../lib/assets";
import { formatDuration } from "../lib/media";

type Props = { kind: Asset["kind"]; onPick: (asset: Asset) => void; children?: ReactNode };

/** 从云端私人素材库选择素材；节点只保存素材编号，地址每次按需读取。 */
export function AssetPicker({ kind, onPick, children }: Props) {
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm">
                    <FolderOpen className="size-3.5" />
                    {children ?? "从素材库选择"}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={6} className="w-72 p-2">
                {open ? <AssetList kind={kind} onPick={(asset) => { setOpen(false); onPick(asset); }} /> : null}
            </PopoverContent>
        </Popover>
    );
}

export function Spinner({ className }: { className?: string }) {
    return <LoaderCircle className={`size-3.5 animate-spin ${className ?? ""}`} />;
}

function AssetList({ kind, onPick }: Props) {
    const { list: assets } = useAssetList();
    const items = assets?.filter((item) => item.kind === kind && item.status === "ready") ?? [];
    return (
        <div data-canvas-no-zoom className="max-h-64 overflow-y-auto">
            {assets === null ? (
                <p className="py-6 text-center text-xs text-destructive">素材暂时无法读取，请稍后重试。</p>
            ) : !assets ? (
                <p className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground"><Spinner />正在读取…</p>
            ) : !items.length ? (
                <p className="py-6 text-center text-xs text-muted-foreground">素材库还没有{kind === "video" ? "视频" : kind === "audio" ? "音频" : "图片"}，可以先上传，或到「我的素材」添加。</p>
            ) : kind !== "image" ? (
                <ul className="flex flex-col gap-1">
                    {items.map((asset) => (
                        <li key={asset.id}>
                            <button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent" onClick={() => onPick(asset)}>
                                {kind === "video" && <video src={asset.url} preload="metadata" muted className="size-10 shrink-0 rounded bg-black object-contain" />}
                                <span className="min-w-0 flex-1 truncate">{asset.filename}</span>
                                {asset.duration_ms ? <span className="shrink-0 text-muted-foreground">{formatDuration(asset.duration_ms)}</span> : null}
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <div className="grid grid-cols-4 gap-1.5">
                    {items.map((asset) => (
                        <button key={asset.id} type="button" title={asset.filename} className="aspect-square overflow-hidden rounded-md border border-border bg-background hover:ring-2 hover:ring-ring" onClick={() => onPick(asset)}>
                            <img src={asset.url} alt={asset.filename} className="h-full w-full object-cover" draggable={false} />
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
