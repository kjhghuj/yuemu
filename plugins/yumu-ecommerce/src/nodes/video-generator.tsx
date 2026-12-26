import { development } from "@infinite-canvas/yumu-client";
import { Clapperboard, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { CanvasDocumentOp, CanvasNodeContentProps, CanvasNodeContext, CanvasNodeDefinition, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { api, DEFAULT_VIDEO_OPTIONS, formatFen, JOB_ACTIVE, useWalletStore, type VideoJob, type VideoOptions, type VideoQuote } from "@infinite-canvas/yumu-client";
import { addResult, directorContext, fetchQuote, generationInput, inputsReady, needsDirectorConfirmation, readInputs, startJob, type Inputs } from "../lib/generation";
import { DirectorPopover } from "../components/director-panel";
import { useJob } from "../lib/jobs";
import { errorMessage, optionsOf, read, save, type GeneratorData, type ResultData } from "../lib/node-data";
import { TYPES } from "../lib/types";
import { Spinner } from "../components/asset-picker";
import { JobProgress, NodeFrame, primaryAction } from "../components/node-frame";

const currentInputs = (ctx: CanvasNodeContext): Inputs => {
    try {
        return readInputs(ctx);
    } catch {
        return { imageAssetIds: [] };
    }
};

/** 任务完成后把成片交给下游的结果节点并记入历史版本；重复收到同一任务不会重复记录。 */
async function settle(ctx: CanvasNodeContext, job: VideoJob) {
    void useWalletStore.getState().refresh();
    const generator = ctx.getNode(ctx.node.id);
    if (!generator || !job.output_id) return;
    const data = read<GeneratorData>(generator);
    const history = data.history ?? [];
    const target = ctx.getDownstream().find((node) => node.type === TYPES.result && !read<ResultData>(node).directJobId);
    const recorded = history.some((item) => item.jobId === job.job_id);
    const published = target && read<ResultData>(target).outputId === job.output_id;
    if (recorded && published) return;
    const output = { yumu: { outputId: job.output_id, jobId: job.job_id } };
    const ops: CanvasDocumentOp[] = [
        ...(recorded ? [] : [{ type: "update_node" as const, id: generator.id, metadata: { yumu: { ...data, history: [...history, { jobId: job.job_id, outputId: job.output_id, createdAt: new Date().toISOString() }] } } }]),
    ];
    if (target) ops.push({ type: "update_node", id: target.id, metadata: output });
    else ops.push(...addResult(ctx, generator, output));
    await ctx.transact(ops).catch(() => undefined);
}

function GeneratorContent({ ctx }: CanvasNodeContentProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const data = read<GeneratorData>(ctx.node);
    const inputs = currentInputs(ctx);
    const ready = inputsReady(inputs);
    const [options, setOptions] = useState<VideoOptions | null>();
    const [quote, setQuote] = useState<{ value: VideoQuote | null; signature?: string; error?: string }>({ value: null });
    // version 用于提交失败、从充值页返回后主动重新报价。
    const [version, setVersion] = useState(0);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState("");
    const [brief, setBrief] = useState(data.brief);
    const { job, error: pollError } = useJob(data.jobId);
    const { market, language, resolution, ratio } = optionsOf(ctx.node);
    const active = Boolean(job && JOB_ACTIVE.includes(job.status));
    const pending = Boolean(data.pendingKey && data.pendingQuoteId);
    const openPlan = useRef<(() => void) | null>(null);
    const confirmPlan = needsDirectorConfirmation(data);
    const preview = data.director?.preview;
    const submitted = !!preview?.preview_id && data.submittedPreviewId === preview.preview_id;
    const unpriced = options && !options.priced_resolutions.includes(resolution);
    const signature = JSON.stringify([inputs.videoAssetId, inputs.imageAssetIds, inputs.imageNotes, market, language, resolution, ratio, data.brief, options?.model_id, options?.video_mode]);
    const supported = options?.markets.some((item) => item.value === market) && options.languages.some((item) => item.value === language)
        && options.resolutions.some((item) => item.value === resolution) && options.ratios.includes(ratio);
    const patch = (value: Partial<GeneratorData>) => void save<GeneratorData>(ctx, value).catch(() => undefined);

    useEffect(() => {
        const refresh = () => setVersion((n) => n + 1);
        window.addEventListener("yumu-routing", refresh);
        return () => window.removeEventListener("yumu-routing", refresh);
    }, []);
    useEffect(() => {
        setBrief(data.brief);
    }, [data.brief]);
    useEffect(() => {
        let current = true;
        void api.getVideoOptions().then(
            (value) => { if (current) setOptions(value); },
            () => { if (current) setOptions(null); },
        );
        return () => { current = false; };
    }, [version]);
    useEffect(() => {
        setQuote({ value: null });
        if (!ready || !supported || unpriced || pending || active || confirmPlan) return;
        let current = true;
        const timer = window.setTimeout(() => {
            void fetchQuote(ctx).then(
                (value) => { if (current) setQuote({ value, signature }); },
                (error: unknown) => { if (current) setQuote({ value: null, error: errorMessage(error) }); },
            );
        }, 400);
        return () => {
            current = false;
            window.clearTimeout(timer);
        };
    }, [signature, version, supported, unpriced, pending, active, ready, confirmPlan]);
    // 从充值页回到画布后刷新余额与报价，素材和参数保持不变。
    useEffect(() => {
        const resume = () => {
            if (document.visibilityState !== "visible") return;
            void useWalletStore.getState().refresh();
            setVersion((value) => value + 1);
        };
        document.addEventListener("visibilitychange", resume);
        return () => document.removeEventListener("visibilitychange", resume);
    }, []);
    const settled = useRef<string | null>(null);
    useEffect(() => {
        if (!job || JOB_ACTIVE.includes(job.status) || settled.current === job.job_id) return;
        settled.current = job.job_id;
        // 任务结束后重新报价，余额一栏才会跟着结算结果更新。
        setVersion((value) => value + 1);
        if (job.status === "completed") void settle(ctx, job);
    }, [job]);

    const generate = async () => {
        setSubmitting(true);
        setError("");
        try {
            await startJob(ctx, ctx.node.id, price ?? undefined);
        } catch (error: unknown) {
            setError(errorMessage(error));
            setVersion((value) => value + 1);
        } finally {
            setSubmitting(false);
        }
    };

    const { theme } = ctx;
    const price = !unpriced && quote.signature === signature && brief === data.brief ? quote.value : null;
    const approved = data.approvedPreviewId;
    const changed = approved && (!data.director || data.director.preview?.preview_id !== approved || data.director.brief !== brief?.trim()
        || data.director.preview?.video_mode !== options?.video_mode || data.director.preview?.segments[0]?.parameters.model !== options?.model_id
        || !ready || data.director.context !== directorContext(generationInput(ctx)));
    const optionError = options === null ? "无法获取生成选项" : options && !options.resolutions.length
        ? "当前暂停接单" : options && !supported ? "请重新选择可用的生成参数" : null;
    return (
        <NodeFrame ctx={ctx} icon={<Sparkles className="size-3.5" />} label={!options || active ? "SV 电商视频" : options.video_mode === "happywan" ? "HappyWan 全片生成" : "Wan3 分段生成"} status={
            job?.status === "review" ? "待核查" : active && job && <span className="flex items-center gap-1 tabular-nums"><Spinner />{Math.min(100, job.progress)}%</span>
        }>
            <DirectorPopover ctx={ctx} jobActive={active || pending || submitting} openPlan={openPlan}>
                <Button type="button" size="lg" className="h-11 w-full rounded-xl text-[15px] font-semibold">
                    <Clapperboard className="size-[18px]" />与导演对话
                </Button>
            </DirectorPopover>
            <div data-canvas-no-zoom className="thin-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain py-0.5 *:shrink-0">
                <Options theme={theme} label="市场" value={market} options={options?.markets ?? []} columns={3} onChange={(market) => patch({ market })} />
                <Options theme={theme} label="语言" value={language} options={options?.languages ?? []} columns={5} onChange={(language) => patch({ language })} />
                <Options theme={theme} label="清晰度" value={resolution} options={options?.resolutions ?? []} columns={3} onChange={(resolution) => patch({ resolution })} />
                <Options theme={theme} label="画幅" value={ratio} options={(options?.ratios ?? []).map((ratio) => ({ value: ratio, label: ratio }))} columns={3} onChange={(ratio) => patch({ ratio })} />
                {confirmPlan ? (
                    <p role="status" className="leading-relaxed text-muted-foreground">
                        {submitted ? "已提交，进度见结果节点。" : preview?.preview_id ? "请确认导演提示词和报价后生成。" :
                            preview?.segments.find((segment) => segment.issue)?.issue || "导演提示词尚未定稿，请先预览并确认。"}
                    </p>
                ) : approved ? (
                    <p role="status" className={changed ? "text-destructive" : "text-muted-foreground"}>
                        {changed ? "方案已变化，请在导演对话中重新确认或恢复自动分镜。" : options?.video_mode === "happywan" ? "已采用全片方案，按预览原文生成" : `已采用导演方案 · ${data.director?.preview?.segments.length} 段，按预览原文生成`}
                    </p>
                ) : <Textarea
                    value={brief}
                    rows={5}
                    aria-label="补充要求"
                    placeholder="输入提示词（选填），例如突出商品细节，保持原视频动作"
                    className="thin-scrollbar min-h-24 grow basis-24 field-sizing-fixed resize-none overflow-y-auto overscroll-contain rounded-xl text-sm leading-relaxed shadow-none focus-visible:ring-2 focus-visible:ring-inset"
                    style={{ background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                    onChange={(event) => setBrief(event.target.value)}
                    onBlur={() => { if (brief !== data.brief) patch({ brief }); }}
                />}
                {active ? null : pending ? (
                    <p role="status" className="text-muted-foreground">正在确认上次提交。重试将沿用原报价和参数。</p>
                ) : confirmPlan ? null : optionError ? (
                    <p role="alert" className="flex items-center justify-between text-destructive">
                        {optionError}
                        <Button type="button" size="xs" variant="ghost" onClick={() => setVersion((v) => v + 1)}>刷新</Button>
                    </p>
                ) : !ready ? (
                    <p className="rounded-xl border border-dashed p-3 text-center text-muted-foreground" style={{ borderColor: theme.node.stroke }}>请先接入参考视频和商品图片</p>
                ) : unpriced ? (
                    <p role="status" className="flex items-center gap-2 text-xs" style={{ color: theme.node.muted }}>
                        <span className="min-w-0 flex-1 break-all">{options?.model_id} · {resolution} 尚未定价，可预览提示词，暂不能下单。</span>
                        <Button type="button" size="xs" variant="ghost" onClick={() => setVersion((v) => v + 1)}>刷新</Button>
                    </p>
                ) : quote.error ? (
                    <p role="alert" className="flex items-center gap-2 rounded-xl border p-3 text-destructive" style={{ borderColor: theme.node.stroke }}>
                        <span className="min-w-0 flex-1">{quote.error}</span>
                        <Button type="button" size="xs" variant="ghost" onClick={() => setVersion((value) => value + 1)}>重试</Button>
                    </p>
                ) : !price ? (
                    <p role="status" className="flex items-center justify-center gap-2 rounded-xl border p-3 text-muted-foreground" style={{ borderColor: theme.node.stroke }}><Spinner />正在获取报价…</p>
                ) : (
                    <>
                        <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-xl border px-3 py-2" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <Stat label="成片时长" value={`${price.duration_ms / 1000} 秒`} />
                            <Stat label="计费时长" value={`${price.billable_seconds} 秒`} />
                            <Stat label="视频模型" value={price.model_id} />
                            <Stat label="单价" value={`${formatFen(price.unit_price_fen)}/${price.billing_unit === "call" ? "次" : "秒"}`} />
                            <Stat label="预计费用" value={formatFen(price.total_fen)} strong />
                            <Stat label="可用余额" value={development ? "无限余额" : formatFen(price.available_balance_fen)} />
                        </dl>
                        {price.can_generate ? null : (
                            <p role="alert" className="flex items-center gap-2 text-destructive">
                                <span className="min-w-0 flex-1">余额不足，还差 {formatFen(Math.max(0, price.total_fen - price.available_balance_fen))}</span>
                                <a href="/recharge" target="_blank" rel="noreferrer" className="rounded-full border border-current px-3 py-0.5 font-medium hover:bg-accent">去充值</a>
                            </p>
                        )}
                    </>
                )}
                {!active && (
                    <>
                        {job && job.status !== "completed" ? (
                            <p role="alert" className="text-destructive">{job.status === "closed" ? "任务已关闭，冻结金额已退回余额，可以重新生成。" : `生成失败：${job.message || "请重新生成"}`}</p>
                        ) : null}
                        {!job && pollError ? <p role="alert" className="text-destructive">任务记录不存在或已过期，请重新生成。</p> : null}
                        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
                    </>
                )}
            </div>
            {active ? (
                <JobProgress job={job} error={pollError} theme={theme} />
            ) : confirmPlan && !pending ? (
                <Button type="button" size="sm" className={`self-end rounded-lg text-xs ${primaryAction}`} onClick={() => openPlan.current?.()}>
                    <Clapperboard />{submitted ? "查看方案或制作下一条" : preview?.preview_id ? "确认提示词并生成" : "检查导演提示词"}
                </Button>
            ) : (
                <Button type="button" size="sm" className={`self-end rounded-lg text-xs ${primaryAction}`} disabled={submitting || (!pending && (!!changed || !ready || !supported || !price?.can_generate))} onClick={() => void generate()}>
                    {submitting ? <Spinner /> : <Sparkles className="size-3.5" />}
                    {submitting ? "正在提交…" : pending ? "重试上次提交" : price ? `${approved ? "按方案生成" : "一键生成视频"} · ${formatFen(price.total_fen)}` : "一键生成视频"}
                </Button>
            )}
        </NodeFrame>
    );
}

function Options({ theme, label, value, options, columns, onChange }: { theme: CanvasTheme; label: string; value: string; options: readonly { value: string; label: string }[]; columns: number; onChange: (value: string) => void }) {
    return (
        <div className="flex items-start gap-2">
            <span className="w-9 shrink-0 pt-1.5 text-muted-foreground">{label}</span>
            <div className="grid flex-1 gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                {options.map((option) => {
                    // 市场的「未指定」没有代码，提交时以空字符串表示。
                    const selected = (option.value || "") === (value || "");
                    return (
                        <button
                            key={option.value}
                            type="button"
                            aria-pressed={selected}
                            title={option.label}
                            className="h-7 cursor-pointer truncate rounded-full border px-1.5 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-50"
                            style={selected ? { borderColor: theme.node.activeStroke, background: theme.toolbar.activeBg, color: theme.node.text } : { borderColor: theme.node.stroke, color: theme.node.muted }}
                            onClick={() => onChange(option.value)}
                        >
                            {option.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
    return (
        <div className="flex flex-wrap items-baseline justify-between gap-x-1">
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className={`min-w-0 break-all text-right tabular-nums ${strong ? "font-semibold" : ""}`}>{value}</dd>
        </div>
    );
}

export const generator: CanvasNodeDefinition = {
    type: TYPES.generator,
    title: "SV 电商视频",
    icon: <Sparkles className="size-4" />,
    description: "选择市场、语言、清晰度与画幅，一键生成电商视频",
    defaultSize: { width: 340, height: 600 },
    defaultMetadata: { yumu: { ...DEFAULT_VIDEO_OPTIONS, brief: "", history: [] } },
    minimapColor: "#7c3aed",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: GeneratorContent,
};
