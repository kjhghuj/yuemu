import { Download, Film, LoaderCircle, Play, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useReuseOutput } from "../../hooks/use-reuse-output";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import { quickFlow } from "canvas-plugin-yumu-ecommerce/lib/quick";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { formatFen, formatTime, type VideoOutput } from "@infinite-canvas/yumu-client";
import { formatDuration } from "canvas-plugin-yumu-ecommerce/lib/media";
import { errorMessage } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { downloadOutput, expiryOf, useOutputUrl, type FinishedVideo } from "canvas-plugin-yumu-ecommerce/lib/outputs";
import { isFinished, recordId, useVideoHistory } from "canvas-plugin-yumu-ecommerce/lib/video-history";
import { VideoStatus } from "../../components/video-status";
import { DedupDialog } from "canvas-plugin-yumu-ecommerce/components/dedup-dialog";
import { PageHeader } from "../../components/page-header";
import { ErrorView, LoadingView, StateView } from "../../components/state-views";

export default function HistoryPage() {
    const compact = useCompactLayout();
    const { rows: outputs, failed, refresh } = useVideoHistory();
    const hydrated = useCanvasStore((state) => state.hydrated);
    const projects = useCanvasStore((state) => state.projects);
    const { reuse, copying } = useReuseOutput();
    const [previewId, setPreview] = useState<string | null>(null);
    const item = outputs?.find(row => recordId(row) === previewId);
    const preview = item && isFinished(item) ? item : null;
    const [dedup, setDedup] = useState<VideoOutput | null>(null);
    const url = useOutputUrl(preview && !expiryOf(preview).expired ? preview : null);
    const [busy, setBusy] = useState(false);

    const download = async (output: FinishedVideo) => {
        setBusy(true);
        try {
            await downloadOutput(output);
        } catch (error: unknown) {
            toast.error(errorMessage(error), workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
            <PageHeader title="历史作品" description="查看生成进度，成片在保留期内可以随时预览和下载。" />
            {failed && outputs && <Button variant="ghost" onClick={() => void refresh()}>部分记录未更新，点击重试</Button>}
            {!outputs ? (
                failed ? <ErrorView message="成片暂时无法读取，请检查网络后重试。" onRetry={() => void refresh()} /> : <LoadingView label="正在加载成片…" />
            ) : outputs.length ? (
                <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {outputs.map((output) => {
                        const project = projects.find((item) => item.id === output.project_id);
                        const key = recordId(output);
                        const origin = project ? (
                            <>来自项目 <Link to={`/${compact && quickFlow(project.nodes, project.connections) ? "quick" : "canvas"}/${encodeURIComponent(project.id)}`} className="text-foreground underline-offset-4 hover:underline">{project.title || "未命名项目"}</Link></>
                        ) : output.project_id ? "原项目已删除" : "未关联项目";
                        if (!isFinished(output)) return <article key={key} className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
                            <div className="grid min-h-40 flex-1 place-items-center bg-muted p-3">
                                <VideoStatus task={output} detail />
                            </div>
                            <div className="space-y-2 p-4 text-sm">
                                <p>{formatTime(output.created_at)} · {"taskId" in output ? output.model : "AI 导演"}</p>
                                <p className="truncate text-xs text-muted-foreground">{origin}</p>
                            </div>
                        </article>;
                        const expiry = expiryOf(output);
                        return (
                            <article key={key} className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-brand/50">
                                <button
                                    type="button"
                                    aria-label={expiry.expired ? "成片已过期" : "预览成片"}
                                    disabled={expiry.expired}
                                    className="relative block aspect-video w-full cursor-pointer overflow-hidden bg-black outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default"
                                    onClick={() => setPreview(key)}
                                >
                                    {output.cover_url ? (
                                        <img src={output.cover_url} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
                                    ) : (
                                        <span className="grid h-full place-items-center bg-muted text-muted-foreground"><Film className="size-8" /></span>
                                    )}
                                    {expiry.expired ? (
                                        <span className="absolute inset-0 grid place-items-center bg-black/60 text-sm font-medium text-white">已过期</span>
                                    ) : (
                                        <>
                                            <span className="absolute inset-0 grid place-items-center">
                                                <span className="grid size-12 place-items-center rounded-full bg-black/55 text-white"><Play className="ml-0.5 size-5 fill-current" /></span>
                                            </span>
                                            <span className="absolute bottom-1.5 right-1.5 rounded-full bg-black/65 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">{formatDuration(output.duration_ms)}</span>
                                        </>
                                    )}
                                </button>
                                <div className="flex flex-1 flex-col gap-2 p-4">
                                    <div className="flex items-center justify-between gap-3">
                                        <p className="text-sm font-medium tabular-nums">{formatTime(output.created_at)}</p>
                                        <p className="text-sm font-semibold tabular-nums">{formatFen(output.charged_fen)}</p>
                                    </div>
                                    <p className="text-xs text-muted-foreground tabular-nums">
                                        {output.resolution.toUpperCase()} · {output.ratio} · {expiry.expired ? <span className="text-destructive">已过期</span> : `保留至 ${expiry.date}`}
                                    </p>
                                    <p className="truncate text-xs text-muted-foreground">{origin}</p>
                                    <div className="mt-1 flex flex-wrap items-center gap-2">
                                        <Button type="button" size="sm" className="flex-1" disabled={expiry.expired || busy} onClick={() => void download(output)}>
                                            <Download />
                                            下载原片
                                        </Button>
                                        {"output_id" in output && <>
                                        <Button type="button" size="sm" variant="outline" disabled={expiry.expired || busy} onClick={() => setDedup(output)}>
                                            <Download />
                                            去重副本
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            disabled={!hydrated || copying || !output.can_reuse}
                                            title={output.can_reuse ? "按生成时的方案创建独立草稿" : "缺少完整定稿，无法使用同款"}
                                            onClick={() => void reuse(output.output_id)}
                                        >
                                            <RefreshCw />
                                            使用同款
                                        </Button>
                                        </>}
                                    </div>
                                </div>
                            </article>
                        );
                    })}
                </div>
            ) : (
                <StateView>
                    <span className="grid size-12 place-items-center rounded-full bg-muted"><Film className="size-5" /></span>
                    <p className="text-base font-medium text-foreground">还没有成片</p>
                    <p>生成完成的视频会保存在这里，保留期内可以随时预览和下载。</p>
                    <Button asChild className="mt-2"><Link to={compact ? "/quick" : "/canvas"}>去创作</Link></Button>
                </StateView>
            )}

            <Dialog open={preview !== null} onOpenChange={(open) => { if (!open) setPreview(null); }}>
                <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-3xl overflow-y-auto overscroll-contain p-3" aria-describedby={undefined}>
                    <DialogTitle className="sr-only">成片预览</DialogTitle>
                    {preview ? (
                        <div className="flex flex-col gap-3">
                            <div className="overflow-hidden rounded-lg bg-black">
                                {url ? (
                                    <video key={previewId} src={url} poster={preview.cover_url ?? undefined} controls autoPlay playsInline className="mx-auto max-h-[min(70dvh,calc(100dvh-7rem))] object-contain w-full" />
                                ) : (
                                    <p role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                                        {expiryOf(preview).expired ? "成片已过期" : url === null ? "成片暂时无法播放，请稍后重试。" : <><LoaderCircle className="size-4 animate-spin" />正在读取成片…</>}
                                    </p>
                                )}
                            </div>
                            <div className="flex items-center flex-wrap justify-between gap-3 px-1 pb-1">
                                <p className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
                                    {preview.resolution.toUpperCase()} · {preview.ratio} · {formatDuration(preview.duration_ms)} · {formatTime(preview.created_at)}
                                </p>
                                <div className="flex items-center gap-2">
                                    {"output_id" in preview && <Button type="button" size="sm" variant="outline" disabled={!url || busy} onClick={() => { setPreview(null); setDedup(preview); }}><Download />去重副本</Button>}
                                    <Button type="button" size="sm" disabled={!url || busy} onClick={() => void download(preview)}><Download />下载原片</Button>
                                </div>
                            </div>
                        </div>
                    ) : null}
                </DialogContent>
            </Dialog>
            {dedup ? <DedupDialog key={dedup.output_id} output={dedup} onClose={() => setDedup(null)} /> : null}
        </div>
    );
}
