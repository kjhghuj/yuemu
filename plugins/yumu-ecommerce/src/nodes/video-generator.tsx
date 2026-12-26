import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { Sparkles } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { CanvasNodeContentProps, CanvasNodeDefinition, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { api, DEFAULT_VIDEO_OPTIONS, formatFen, type VideoOptions } from "@infinite-canvas/yumu-client";
import { startAnalysis, useAnalysis } from "../lib/analysis";
import { AnalysisProgress } from "../components/analysis-progress";
import { directorContext, generationInput } from "../lib/generation";
import { errorMessage, optionsOf, read, save, saveNode, type GeneratorData, type ReferenceVideoData } from "../lib/node-data";
import { TYPES } from "../lib/types";
import { NodeFrame, primaryAction } from "../components/node-frame";

function GeneratorContent({ ctx }: CanvasNodeContentProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const { theme, node } = ctx;
    const data = read<GeneratorData>(node);
    const { market, language, resolution, ratio } = optionsOf(node);
    const [options, setOptions] = useState<VideoOptions>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const patch = (values: Partial<GeneratorData>) => void save<GeneratorData>(ctx, values).catch(e => setError(errorMessage(e)));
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
    const selected = options?.videos?.find(item => item.value === (data.videoChoice || options?.default_video));
    const parents = ctx.getConnections().filter(c => c.toNodeId === node.id).map(c => ctx.getNode(c.fromNodeId));
    const source = parents.find(item => item?.type === TYPES.referenceVideo);
    const duration = read<ReferenceVideoData>(source).durationMs;
    const price = selected ? selected.prices[selected.unit === "call" ? "call" : resolution] : options?.prices?.[resolution];
    const amount = price != null && duration ? price * (selected?.unit === "call" ? 1 : Math.ceil(duration / 1000)) : null;
    const resolutions = options?.resolutions.filter(item => !selected?.resolutions.length || selected.resolutions.includes(item.value)) ?? [];
    const ratios = options?.ratios.filter(item => !selected?.ratios.length || selected.ratios.includes(item)) ?? [];
    const seconds = Math.ceil((duration ?? 0) / 1000);
    const range = selected?.seconds;
    const durationError = duration && range && (seconds < range[0] || seconds > range[1])
        ? "所选模型支持 " + range[0] + "～" + range[1] + " 秒，请调整时长或更换模型。"
        : selected?.video_mode === "wan3" && duration && duration > 44997 ? "Wan3 要求原片不足 45 秒。" : "";
    const valid = !durationError && resolutions.some(r => r.value === resolution) && ratios.includes(ratio)
        && (!options?.videos || !!selected) && (!options?.directors || options.directors.some(d => d.value === (data.directorChoice || options.default_director)));
    function dropdown(label: string, value: string, items: readonly { value: string; label: string }[], change: (v: string) => void) {
        return <label className="flex items-center justify-between gap-2">{label}
            <select className="min-w-0 max-w-52 rounded-md px-2 py-1.5" style={{ background: theme.node.panel, color: theme.node.text }}
                value={value} onChange={e => change(e.target.value)}>
                {!items.some(i => i.value === value) && <option value={value} disabled>请重新选择</option>}
                {items.map(i => <option key={i.value} value={i.value}>{i.label}</option>)}
            </select>
        </label>;
    }
    const defaults = (label?: string) => ({ value: "", label: label ? "默认 · " + label : "平台默认" });
    const voices = ["智能匹配", "活力女声", "温柔女声", "知性女声", "阳光男声", "磁性男声", "专业男声", "自定义"];
    const plans = ctx.getDownstream().filter(n => n.type === TYPES.review);
    const analysis = useAnalysis(ctx, plans.length === 1 ? plans[0].id : "");
    async function generate() {
        setError("");
        setBusy(true);
        try {
            if (plans.length !== 1) throw new Error("请连接一个提示词审核节点");
            const plan = plans[0];
            const before = read<GeneratorData>(plan);
            if (before.pendingKey) throw new Error("请先核对上次提交");
            const input = generationInput(ctx, plan.id);
            if (!input.video_asset_id || !input.image_asset_ids.length) throw new Error("请连接参考视频和商品图，并检查创作设置连线");
            const context = directorContext(input);
            if ((before.director?.edits || before.director?.revised) && before.director.context === context) {
                await saveNode<GeneratorData>(ctx, plan.id, { openReview: crypto.randomUUID() });
                throw new Error("有手动修改，请在审核节点重新预览");
            }
            await startAnalysis(ctx, plan.id, input.brief, true);
        } catch (e) { setError(errorMessage(e)); }
        finally { setBusy(false); }
    }
    return <NodeFrame ctx={ctx} icon={<Sparkles className="size-3.5" />} label="创作设置">
        <fieldset disabled={busy} className="thin-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto text-xs" data-canvas-no-zoom data-canvas-shortcuts-ignore>
            <Options theme={theme} label="分辨率" value={resolution} options={resolutions} columns={3} onChange={resolution => patch({ resolution })} />
            <Options theme={theme} label="比例" value={ratio} options={ratios.map(value => ({ value, label: value }))} columns={3} onChange={ratio => patch({ ratio })} />
            {dropdown("目标市场", market, options?.markets ?? [], market => patch({ market }))}
            {dropdown("语言", language, options?.languages ?? [], language => patch({ language }))}
            {dropdown("视频模型", data.videoChoice ?? "", [defaults(options?.model_id), ...(options?.videos ?? [])], videoChoice => patch({ videoChoice }))}
            <label className="flex items-center justify-between">口播<Switch checked={!!data.voice} onCheckedChange={voice => patch({ voice })} /></label>
            {data.voice && dropdown("声音类型", data.voiceStyle ?? "智能匹配", voices.map(value => ({ value, label: value })), voiceStyle => patch({ voiceStyle }))}
            {data.voice && data.voiceStyle === "自定义" && <Textarea placeholder="描述音色、情绪和语速" value={data.customVoice ?? ""} onChange={e => patch({ customVoice: e.target.value })} />}
            {dropdown("导演模型", data.directorChoice ?? "", [defaults(options?.default_director), ...(options?.directors ?? [])], directorChoice => patch({ directorChoice }))}
            {dropdown("创作预设", "", [{ value: "", label: "选择并填入要求" }, ...["按原片节奏展示商品，保持外观一致", "突出核心卖点与细节特写", "以真实使用场景展示商品"].map(value => ({ value, label: value }))], value => patch({ brief: [data.brief, value].filter(Boolean).join("\n") }))}
            {options && !valid && <p role="alert">{durationError || "请重新选择可用模型和支持的分辨率、比例。"}</p>}
            <Textarea aria-label="创作要求" placeholder="输入创作要求" value={data.brief ?? ""} onChange={e => patch({ brief: e.target.value })} />
            {error && <p role="alert" className="text-destructive">{error}</p>}
            {valid && amount != null && <p className="tabular-nums">视频预计费用 {formatFen(amount)} · 以审核报价为准</p>}
        </fieldset>
        {analysis.task && <div className="shrink-0">
            <AnalysisProgress compact task={analysis.task} theme={theme} error={analysis.errors[analysis.task.id]} />
            <Button variant="ghost" size="xs" className="w-full" onClick={() => void saveNode<GeneratorData>(ctx, plans[0].id,
                { openReview: crypto.randomUUID() }).catch(e => setError(errorMessage(e)))}>查看详情</Button>
        </div>}
        {!analysis.running && <Button className={primaryAction} disabled={busy || !valid} onClick={() => void generate()}>{busy ? "导演分析中…" : "生成提示词 · 免费"}</Button>}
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
    description: "选择市场、语言、清晰度与画幅，生成导演提示词",
    defaultSize: { width: 340, height: 680 },
    defaultMetadata: { yumu: { ...DEFAULT_VIDEO_OPTIONS, brief: "", history: [] } },
    minimapColor: "#7c3aed",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: GeneratorContent,
};
