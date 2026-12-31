import { videoAmount, videoChoices, videoSpecs } from "../lib/video-choices";
import { Sparkles } from "lucide-react";
import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { CanvasNodeContentProps, CanvasNodeDefinition, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { api, mockMode, DEFAULT_VIDEO_OPTIONS, formatFen, useAuthStore, type VideoOptions } from "@infinite-canvas/yumu-client";
import { PromptPresets } from "../components/prompt-presets";
import { openReview, startAnalysis, useAnalysis } from "../lib/analysis";
import { AnalysisProgress } from "../components/analysis-progress";
import { directorContext, generationInput } from "../lib/generation";
import { errorMessage, optionsOf, read, save, usesDirector, write, type GeneratorData, type ReferenceVideoData } from "../lib/node-data";
import { DirectSettings } from "../components/direct-settings";
import { TYPES } from "../lib/types";
import { NodeEditor, NodeFrame, primaryAction, QuickView } from "../components/node-frame";

function GeneratorContent(props: CanvasNodeContentProps) {
    const { ctx } = props;
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const reviews = ctx.getDownstream().filter(node => node.type === TYPES.review);
    return usesDirector(ctx.node, reviews[0]) || reviews.length > 1
        ? <DirectorSettings {...props} /> : <DirectSettings ctx={ctx} />;
}

function DirectorSettings({ ctx }: CanvasNodeContentProps) {
    const quick = useContext(QuickView);
    const { theme, node } = ctx;
    const data = read<GeneratorData>(node);
    const userId = useAuthStore(state => state.user?.id);
    const { market, language, resolution, ratio } = optionsOf(node);
    const [options, setOptions] = useState<VideoOptions>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const patch = (values: Partial<GeneratorData>) => void save<GeneratorData>(ctx, values).catch(e => setError(errorMessage(e)));
    const changeBrief = (brief: string) => patch({ brief });
    useEffect(() => {
        let current = true;
        const refresh = () => void api.getVideoOptions().then(value => {
            if (current) setOptions(value);
        }).catch(e => { if (current) setError(errorMessage(e)); });
        refresh();
        window.addEventListener("focus", refresh);
        window.addEventListener("yumu-routing", refresh);
        return () => { current = false; window.removeEventListener("focus", refresh); window.removeEventListener("yumu-routing", refresh); };
    }, []);
    const videoValue = data.videoChoice || options?.default_video || "";
    const directorValue = data.directorChoice || options?.default_director || "";
    const parents = ctx.getConnections().filter(c => c.toNodeId === node.id).map(c => ctx.getNode(c.fromNodeId));
    const source = parents.find(item => item?.type === TYPES.referenceVideo);
    const duration = read<ReferenceVideoData>(source).durationMs;
    const { selected, resolutions, ratios, seconds, valid, issue, canResetDirector } = videoSpecs(options, videoValue, directorValue, resolution, ratio, duration);
    const price = selected ? selected.prices[selected.unit === "call" ? "call" : resolution] : options?.prices?.[resolution];
    const choices = options?.videos && videoChoices(options, videoValue, resolution, ratio);
    const amount = videoAmount(price, duration, selected?.unit);
    const [estimate, setEstimate] = useState<{ total: number; saving: number } | string>();
    useEffect(() => {
        if (mockMode || !seconds || !videoValue) return;
        let active = true;
        setEstimate(undefined);
        void api.service<{ total: number; saving: number }>("/videos/estimate", { choice:videoValue, resolution, seconds })
            .then(result => { if (active) setEstimate(result); }, err => { if (active) setEstimate(errorMessage(err)); });
        return () => { active = false; };
    }, [seconds, resolution, videoValue, options]);
    function dropdown(label: string, value: string, items: readonly { value: string; label: string }[], change: (v: string) => void) {
        return <label className="flex items-center justify-between gap-2">{label}
            <select className="min-w-0 max-w-[76%] rounded-md px-2 py-1.5" style={{ background: theme.node.panel, color: theme.node.text }}
                value={value} onChange={e => change(e.target.value)}>
                {!items.some(i => i.value === value) && <option value={value} disabled>请重新选择</option>}
                {items.map(i => <option key={i.value} value={i.value}>{i.label}</option>)}
            </select>
        </label>;
    }
    const fallback = [{ value: "", label: "平台默认" }];
    const plans = ctx.getDownstream().filter(n => n.type === TYPES.review);
    const analysis = useAnalysis(ctx, plans.length === 1 ? plans[0].id : "");
    const plan = read<GeneratorData>(plans[0]);
    const draft = plans.length === 1 ? plan.director : undefined;
    const failed = analysis.tasks.some(task => task.id === plan.analysisId && task.status === "failed");
    const canReturn = plans.length <= 1 && !draft && !analysis.running && !analysis.creating && !plan.pendingKey &&
        (!plan.analysisId || failed) && !plan.jobId;
    const currentDraft = draft && draft.context === directorContext(generationInput(ctx, plans[0].id));
    async function generate() {
        setError("");
        setBusy(true);
        try {
            if (plans.length !== 1) throw new Error("请连接一个提示词审核节点");
            const plan = plans[0];
            const before = read<GeneratorData>(ctx.getNode(plan.id));
            if (before.pendingKey) throw new Error("请先核对上次提交");
            const input = generationInput(ctx, plan.id);
            if (input.assetIssue) throw new Error(input.assetIssue);
            if (!input.video_asset_id || !input.image_asset_ids.length) throw new Error("请连接参考视频和商品图，并检查创作设置连线");
            const context = directorContext(input);
            if (before.director?.context === context || currentDraft) {
                await openReview(ctx, plan.id);
                return;
            }
            await startAnalysis(ctx, plan.id, input.brief, true);
        } catch (e) { setError(errorMessage(e)); }
        finally { setBusy(false); }
    }
    const advanced = <>
            <Options theme={theme} label="分辨率" value={resolution} options={resolutions} columns={3} onChange={resolution => patch({ resolution })} />
            <Options theme={theme} label="比例" value={ratio} options={ratios.map(value => ({ value, label: value }))} columns={3} onChange={ratio => patch({ ratio })} />
            {choices && dropdown("模型系列", choices.series, choices.families, key => {
                const next = choices.chooseSeries(key);
                if (next) patch(next);
            })}
            {dropdown("视频模型", videoValue, choices?.variants ?? fallback, key => {
                const next = choices?.variants.find(item => item.value === key);
                if (next) patch(next.settings);
            })}
    </>;
    return <NodeFrame ctx={ctx} icon={<Sparkles className="size-3.5" />} label="创作设置">
        <NodeEditor title="创作设置" theme={theme} locked={busy}>
        <fieldset disabled={busy} className={quick ? "grid min-w-0 gap-3" : "thin-scrollbar flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain text-xs"} data-canvas-no-zoom data-canvas-shortcuts-ignore>
            {canReturn && <Button type="button" variant="ghost" onClick={() => {
                if (!failed) return patch({ useDirector: false });
                void ctx.transact([
                    { type: "update_node", id: node.id, metadata: write<GeneratorData>(node, { useDirector: false }) },
                    { type: "update_node", id: plans[0].id, metadata: write<GeneratorData>(plans[0], { analysisId: undefined }) },
                ]).catch(e => setError(errorMessage(e)));
            }}>返回直接生成</Button>}
            <div className={quick ? "grid grid-cols-2 gap-3 [&>label]:grid [&>label]:grid-cols-1 [&_select]:w-full [&_select]:max-w-full [&_select]:border [&_select]:py-2" : "contents"}>
            {dropdown("目标市场", market, options?.markets ?? [], market => patch({ market }))}
            {dropdown("默认语言", language, options?.languages ?? [], language => patch({ language }))}
            </div>
            {quick ? <details>
                <summary className="cursor-pointer py-1">更多设置 · {ratio} · {resolution.toUpperCase()}</summary>
                <div className="mt-3 grid gap-3">{advanced}</div>
            </details> : advanced}
            <div className="flex items-center justify-between">
                <span className="font-semibold">创作要求</span>
                {userId && <PromptPresets key={userId} userId={userId} storage={ctx.storage} brief={data.brief ?? ""} onChange={changeBrief} />}
            </div>
            {options && !valid && <p role="alert">{issue}</p>}
            {canResetDirector && <Button type="button" variant="ghost" size="sm" onClick={() => patch({ directorChoice: "" })}>更新配置</Button>}
            <Textarea aria-label="创作要求" placeholder={quick ? "如：突出保冷效果，展示户外使用场景" : "输入创作要求"} value={data.brief ?? ""} onChange={e => changeBrief(e.target.value)} />
            {error && <p role="alert" className="text-destructive">{error}</p>}
            {valid && selected && price == null && <p>当前规格未定价，仅可预览提示词。</p>}
            {valid && amount != null && <p className="tabular-nums">{mockMode ? "视频预计费用 " + formatFen(amount)
                : typeof estimate === "string" ? estimate : estimate ? "视频预计费用 " + formatFen(estimate.total)
                + (estimate.saving ? " · 已省 " + formatFen(estimate.saving) : "") : "正在获取报价"}</p>}
        </fieldset>
        </NodeEditor>
        {!quick && analysis.task && <div className="shrink-0">
            <AnalysisProgress compact task={analysis.task} theme={theme} error={analysis.errors[analysis.task.id]} />
            <Button variant="ghost" size="xs" className="w-full" onClick={() => void openReview(ctx, plans[0].id).catch(e => setError(errorMessage(e)))}>查看详情</Button>
        </div>}
        {!quick && !analysis.running && <Button className={primaryAction} disabled={analysis.creating || busy || !valid} onClick={() => void generate()}>{busy ? "正在打开…" : currentDraft ? "查看提示词审核" : draft ? "按新设置重新分镜" : "生成提示词 · 免费"}</Button>}
    </NodeFrame>;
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

export const generator: CanvasNodeDefinition = {
    type: TYPES.generator,
    title: "创作设置",
    icon: <Sparkles className="size-4" />,
    description: "输入提示词直接生成视频，或由 AI 导演设计分镜",
    defaultSize: { width: 340, height: 680 },
    defaultMetadata: { yumu: { ...DEFAULT_VIDEO_OPTIONS, brief: "", history: [] } },
    minimapColor: "#7c3aed",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: GeneratorContent,
};
