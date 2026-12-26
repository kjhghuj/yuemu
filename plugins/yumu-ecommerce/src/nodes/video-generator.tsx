import { Sparkles } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { CanvasNodeContentProps, CanvasNodeDefinition, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { api, DEFAULT_VIDEO_OPTIONS, type VideoOptions } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput, withImageNotes } from "../lib/generation";
import { errorMessage, optionsOf, read, save, saveNode, type GeneratorData } from "../lib/node-data";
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
    useEffect(() => { void api.getVideoOptions().then(setOptions).catch(e => setError(errorMessage(e))); }, []);
    async function generate() {
        setError("");
        setBusy(true);
        try {
            const plans = ctx.getDownstream().filter(n => n.type === TYPES.review);
            if (plans.length !== 1) throw new Error("请连接一个提示词审核节点");
            const plan = plans[0];
            const before = read<GeneratorData>(plan);
            if (before.pendingKey) throw new Error("请先核对上次提交");
            const input = generationInput(ctx, plan.id);
            if (!input.video_asset_id || !input.image_asset_ids.length) throw new Error("请连接参考视频和商品图，并检查创作设置连线");
            const context = directorContext(input);
            const preview = await api.directorPreview(withImageNotes(input), ctx.scope.signal);
            const latest = read<GeneratorData>(ctx.getNode(plan.id));
            if (JSON.stringify(input) !== JSON.stringify(generationInput(ctx, plan.id)) || latest.pendingKey ||
                JSON.stringify(latest.director) !== JSON.stringify(before.director)) throw new Error("素材、参数或草稿已变化，请重新生成提示词");
            await saveNode<GeneratorData>(ctx, plan.id, {
                director: { context, messages: [], brief: input.brief, preview }, openReview: crypto.randomUUID(),
            });
        } catch (e) { setError(errorMessage(e)); }
        finally { setBusy(false); }
    }
    return <NodeFrame ctx={ctx} icon={<Sparkles className="size-3.5" />} label="创作设置">
        <fieldset disabled={busy} className="thin-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto text-xs" data-canvas-no-zoom data-canvas-shortcuts-ignore>
                <Options theme={theme} label="市场" value={market} options={options?.markets ?? []} columns={3} onChange={(market) => patch({ market })} />
                <Options theme={theme} label="语言" value={language} options={options?.languages ?? []} columns={5} onChange={(language) => patch({ language })} />
                <Options theme={theme} label="清晰度" value={resolution} options={options?.resolutions ?? []} columns={3} onChange={(resolution) => patch({ resolution })} />
                <Options theme={theme} label="画幅" value={ratio} options={(options?.ratios ?? []).map((ratio) => ({ value: ratio, label: ratio }))} columns={3} onChange={(ratio) => patch({ ratio })} />
            <Textarea aria-label="创作要求" placeholder="输入创作要求" value={data.brief ?? ""} onChange={e => patch({ brief: e.target.value })} />
            {error && <p role="alert" className="text-destructive">{error}</p>}
            <Button className={primaryAction} disabled={!options} onClick={() => void generate()}>{busy ? "导演分析中…" : "生成提示词 · 免费"}</Button>
        </fieldset>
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
    defaultSize: { width: 340, height: 600 },
    defaultMetadata: { yumu: { ...DEFAULT_VIDEO_OPTIONS, brief: "", history: [] } },
    minimapColor: "#7c3aed",
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: GeneratorContent,
};
