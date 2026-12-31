import { Download, Film, History, RefreshCw } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import type { CanvasNodeContentProps, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { formatFen, JOB_ACTIVE } from "@infinite-canvas/yumu-client";
import { formatDuration } from "../lib/media";
import { useJob } from "../lib/jobs";
import { openReview } from "../lib/analysis";
import { errorMessage, read, save, type GeneratorData, type ResultData } from "../lib/node-data";
import { downloadOutput, expiryOf, useOutput, useOutputUrl } from "../lib/outputs";
import { TYPES } from "../lib/types";
import { Spinner } from "../components/asset-picker";
import { DedupDialog } from "../components/dedup-dialog";
import { JobProgress, NodeFrame, primaryAction } from "../components/node-frame";
import { VideoPreview } from "../components/video-preview";
import { DirectPreview } from "../components/direct-preview";

function ResultContent({ ctx }: CanvasNodeContentProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const run = read<ResultData>(ctx.node).run;
    if (run) return <NodeFrame ctx={ctx} icon={<Film className="size-3.5" />} label="视频生成">
        <DirectPreview key={run.taskId} run={run} />
    </NodeFrame>;
    return <DirectorResult ctx={ctx} />;
}

function DirectorResult({ ctx }: CanvasNodeContentProps) {
    const data = read<ResultData>(ctx.node);
    let source = null;
    try {
        source = ctx.getUpstream().find((node) => node.type === TYPES.review || node.type === TYPES.directorAgent) ?? null;
    } catch {
        source = null;
    }
    const sourceData = read<GeneratorData>(source);
    const history = sourceData.history ?? [];
    // 未指定成片时显示最近一次完成的版本。
    // 审核节点记录最近一次提交，结果节点只跟踪分配给自己的任务。
    const { job, error: pollError } = useJob(data.directJobId);
    const outputId = data.directJobId ? job?.output_id : data.outputId ?? history.at(-1)?.outputId;
    const running = Boolean(job && JOB_ACTIVE.includes(job.status));
    const output = useOutput(running ? null : outputId);
    const expiry = output ? expiryOf(output) : null;
    const url = useOutputUrl(expiry?.expired ? null : output?.output_id);
    const [busy, setBusy] = useState<"download" | "generate" | null>(null);
    const [dedup, setDedup] = useState(false);
    const [error, setError] = useState("");

    const perform = async (action: "download" | "generate") => {
        setBusy(action);
        setError("");
        try {
            if (action !== "generate" && output) await downloadOutput(output);
            if (action === "generate" && source) await openReview(ctx, source.id);
        } catch (error: unknown) {
            setError(errorMessage(error));
        } finally {
            setBusy(null);
        }
    };

    const { theme } = ctx;
    return (
        <NodeFrame ctx={ctx} icon={<Film className="size-3.5" />} label="视频生成" status={job?.status === "completed" ? <span role="status">视频生成完成</span> : history.length > 1 ? <span>{history.length} 个版本</span> : undefined}>
            <div className="flex min-h-0 flex-1 flex-col gap-2">
                {data.directJobId && job && !running && job.status !== "completed" ? (
                    <p role="alert" className="m-auto text-destructive">{job.message || "生成未完成，请重新提交。"}</p>
                ) : running || (data.directJobId && !job) ? (
                    <JobProgress job={job} error={pollError} theme={theme} />
                ) : expiry?.expired ? (
                    <p className="grid flex-1 place-items-center text-muted-foreground">成片已过期，无法预览或下载。</p>
                ) : url && output ? (
                    <VideoPreview src={url} poster={output.cover_url ?? undefined} className="flex-1" />
                ) : output ? (
                    <p role="alert" className="flex flex-1 items-center justify-center gap-2 text-destructive">{url === null ? "成片暂时无法播放，请稍后重试。" : <><Spinner />正在读取成片…</>}</p>
                ) : (
                    <p className="flex flex-1 items-center justify-center rounded-xl border border-dashed p-4 text-center text-muted-foreground" style={{ borderColor: theme.node.stroke }}>
                        {outputId && output === null ? "成片暂时无法读取，可能已过期。" : source ? "生成完成后，成片会显示在这里" : "请与「提示词审核」节点连接"}
                    </p>
                )}
                {output ? (
                    <p className="text-[11px] tabular-nums text-muted-foreground">
                        {output.resolution.toUpperCase()} · {output.ratio} · {formatDuration(output.duration_ms)} · {formatFen(output.charged_fen)}
                    </p>
                ) : null}
                {error ? <p role="alert" className="text-destructive">{error}</p> : null}
                <div className="flex flex-wrap items-center gap-1.5">
                    <Button type="button" size="sm" className={`flex-1 ${primaryAction}`} disabled={!url || !output || !!busy} onClick={() => void perform("download")}>
                        {busy === "download" ? <Spinner /> : <Download />}
                        原片下载
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={!output || !!busy || !!expiry?.expired}
                        title="随机删除 5～7 帧，提速并放大 5%，保留原片" onClick={() => setDedup(true)}>
                        <Download />去重下载
                    </Button>
                    {source && <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => void perform("generate")}>
                        {busy === "generate" ? <Spinner /> : <RefreshCw />}
                        返回审核
                    </Button>}
                    {history.length ? (
                        <Popover>
                            <PopoverTrigger asChild>
                                <Button type="button" size="icon-sm" variant="outline" aria-label={`历史版本，共 ${history.length} 个`}><History /></Button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-64 p-2">
                                <p className="px-2 pb-1.5 text-xs font-medium">历史版本</p>
                                <ul data-canvas-no-zoom className="max-h-56 overflow-y-auto">
                                    {history.map((version, index) => {
                                        const current = version.outputId === outputId;
                                        return (
                                            <li key={version.jobId}>
                                                <button
                                                    type="button"
                                                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent ${current ? "bg-accent" : ""}`}
                                                    onClick={() => void save<ResultData>(ctx, { outputId: version.outputId, jobId: version.jobId }).catch(() => undefined)}
                                                >
                                                    <span className="shrink-0 font-medium">版本 {index + 1}</span>
                                                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{new Date(version.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </PopoverContent>
                        </Popover>
                    ) : null}
                </div>
                {expiry && !expiry.expired && <p className="text-[11px] text-muted-foreground">成片保留至 {expiry.date}，请及时下载。</p>}
            </div>
            {dedup && output ? <DedupDialog key={output.output_id} output={output} onClose={() => setDedup(false)} /> : null}
        </NodeFrame>
    );
}

export const result: CanvasNodeDefinition = {
    type: TYPES.result,
    title: "视频生成",
    icon: <Film className="size-4" />,
    description: "预览、下载成片，查看历史版本",
    defaultSize: { width: 360, height: 520 },
    defaultMetadata: { yumu: {} },
    minimapColor: "#34d399",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: ResultContent,
};
