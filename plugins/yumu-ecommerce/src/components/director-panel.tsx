import { ArrowLeft, Check, Clapperboard, ListVideo, MessageSquare, SendHorizontal, Settings2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { api, type DirectorTurn, type VideoQuoteRequest } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput } from "../lib/generation";
import { errorMessage, read, save, type DirectorSession, type GeneratorData } from "../lib/node-data";
import { Spinner } from "./asset-picker";
import { DirectorSettings } from "./director-settings";
import { NodeFrame } from "./node-frame";

export function DirectorConversation({ ctx, onClose, request, context, jobActive }: {
    ctx: CanvasNodeContext;
    request: VideoQuoteRequest;
    context: string;
    jobActive: boolean;
    onClose: () => void;
}) {
    const data = read<GeneratorData>(ctx.node);
    const [draft, setDraft] = useState<DirectorSession>(() => data.director?.context === context
        ? data.director : { context, messages: [], brief: request.brief });
    const [tab, setTab] = useState("chat");
    const [savingSettings, setSavingSettings] = useState(false);
    const [model, setModel] = useState("");
    const [text, setText] = useState("");
    const [busy, setBusy] = useState<"chat" | "preview" | "apply" | "reset" | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const history = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const running = useRef<AbortController | null>(null);
    const settingsVersion = useRef(0);
    const assetReady = !!request.video_asset_id && request.image_asset_ids.length > 0;
    const locked = !!busy || jobActive || !assetReady;
    const preview = draft.preview;
    const adopted = !!preview?.preview_id && data.approvedPreviewId === preview.preview_id;
    const { theme } = ctx;
    const scope = ctx.scope.signal;

    useLayoutEffect(() => () => running.current?.abort(), []);
    useEffect(() => {
        input.current?.focus({ preventScroll: true });
    }, []);
    useEffect(() => {
        let active = true;
        const version = settingsVersion.current;
        void api.directorChannel.load().then((channels) => {
            const group = channels?.[0]?.groups[0];
            if (active && version === settingsVersion.current) setModel(group?.hasApiKey ? group.models[0]?.name ?? "" : "");
        }).catch(() => undefined);
        return () => { active = false; };
    }, []);
    useEffect(() => {
        if (tab === "chat" && history.current) history.current.scrollTop = history.current.scrollHeight;
    }, [tab, draft.messages, busy]);

    async function run(action: NonNullable<typeof busy>) {
        if (scope.aborted || running.current || (action === "reset" ? jobActive : locked)) return;
        if (action === "chat" && !text.trim()) return;
        if (action === "preview" && (!draft.brief.trim() || text.trim())) return;
        if (action === "apply" && (!preview?.preview_id || text.trim())) return;
        if (action === "chat") input.current?.focus({ preventScroll: true });
        const controller = new AbortController();
        const signal = AbortSignal.any([scope, controller.signal]);
        running.current = controller;
        setBusy(action);
        setError("");
        setNotice("");
        try {
            signal.throwIfAborted();
            const current = generationInput(ctx);
            if (directorContext(current) !== context) throw new Error("素材或参数已变化，请按当前配置重新规划。");
            const brief = draft.brief.trim();
            if (action === "apply" || action === "reset") {
                const latest = read<GeneratorData>(ctx.getNode(ctx.node.id));
                if (latest.pendingKey || latest.jobId !== data.jobId) throw new Error("正在提交生成任务，请稍后再操作。");
                const patch = action === "apply"
                    ? { brief, director: draft, approvedPreviewId: preview?.preview_id }
                    : { approvedPreviewId: null };
                await save<GeneratorData>(ctx, patch, signal);
                if (!signal.aborted) setNotice(action === "apply" ? "方案已采用，返回生成后可按方案生成视频。" : "已恢复自动分镜。");
                return;
            }
            let next: DirectorSession;
            if (action === "chat") {
                const messages: DirectorTurn[] = [...draft.messages, { role: "user", text: text.trim() }];
                const result = await api.directorChat({ ...current, brief, messages }, signal);
                next = { context, messages: [...messages, { role: "assistant", text: result.reply }], brief: result.brief.trim() };
            } else {
                const plan = await api.directorPreview({ ...current, brief }, signal);
                next = { ...draft, brief, preview: plan };
            }
            signal.throwIfAborted();
            if (directorContext(generationInput(ctx)) !== context) throw new Error("素材或参数已变化，本次结果未写入画布。");
            const latest = read<GeneratorData>(ctx.getNode(ctx.node.id));
            if (latest.pendingKey || latest.jobId !== data.jobId) throw new Error("节点已提交生成，本次导演结果未写入画布。");
            await save<GeneratorData>(ctx, { director: next }, signal);
            if (signal.aborted) return;
            setDraft(next);
            if (action === "chat") setText("");
        } catch (cause) {
            if (!signal.aborted) setError(errorMessage(cause));
        } finally {
            running.current = null;
            if (!signal.aborted) setBusy(null);
        }
    }

    async function updateModel(next: string, changed: boolean) {
        if (scope.aborted) return;
        settingsVersion.current++;
        setModel(next);
        setError("");
        setNotice("导演设置已保存。");
        if (!changed) return;
        setDraft((value) => ({ ...value, preview: undefined }));
        const saved = read<GeneratorData>(ctx.getNode(ctx.node.id)).director;
        // 保留已采用的编号，让生成节点明确要求重新预览，而不是静默改为自动分镜。
        if (saved?.preview) await save<GeneratorData>(ctx, { director: { ...saved, preview: undefined } }, scope).catch(() => {
            if (!scope.aborted) setError("未能清除节点的旧预览，请重新预览后再生成。");
        });
    }

    return (
        <section aria-label="节点内导演" className="h-full w-full rounded-[inherit]" data-canvas-shortcuts-ignore onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Escape" && !event.nativeEvent.isComposing && !savingSettings) onClose();
        }}>
            <NodeFrame ctx={ctx} icon={<Clapperboard className="size-3.5" />} label="SV 电商导演" status={
                <Button type="button" size="xs" variant="ghost" title="返回生成（Esc）" disabled={savingSettings} onClick={onClose}><ArrowLeft />返回生成</Button>
            }>
                <p className="flex items-center justify-between gap-2" style={{ color: theme.node.muted }}>
                    <span className="shrink-0">{jobActive ? "正在生成，导演操作已暂停" : assetReady ? `参考视频 · ${request.image_asset_ids.length} 张商品图` : "请连接参考视频和商品图"}</span>
                    <span className="truncate" title={model || undefined}>{model || "平台默认"}</span>
                </p>
                <Tabs data-canvas-no-zoom value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0 overflow-y-auto overscroll-contain select-text">
                    <TabsList variant="line" aria-label="导演工作区" className="w-full shrink-0 border-b" style={{ borderColor: theme.node.stroke }}>
                        <TabsTrigger value="chat" disabled={savingSettings}><MessageSquare />对话</TabsTrigger>
                        <TabsTrigger value="plan" disabled={savingSettings}><ListVideo />分镜</TabsTrigger>
                        <TabsTrigger value="settings" disabled={!!busy}><Settings2 />设置</TabsTrigger>
                    </TabsList>
                    <TabsContent value="chat" className="min-h-48 data-[state=active]:flex flex-col">
                        <div ref={history} role="log" aria-label="导演对话" className="thin-scrollbar min-h-20 flex-1 space-y-4 overflow-y-auto overscroll-contain px-1 py-4 text-sm leading-relaxed">
                            {!draft.messages.length && <div className="space-y-2.5">
                                <p className="font-medium">这条视频，你想保留什么、改变什么？</p>
                                <p style={{ color: theme.node.muted }}>我会结合无声原片和商品图规划镜头，第一张图作为主图。你可以随时追问或逐镜修改。</p>
                                <Button type="button" size="xs" variant="ghost" disabled={locked} onClick={() => {
                                    setText("请按原片镜头顺序梳理动作，说明商品替换范围、手部遮挡、材质和光影，列出需要我确认的细节。");
                                    input.current?.focus({ preventScroll: true });
                                }}><ListVideo />从镜头分析和商品替换开始</Button>
                            </div>}
                            {(busy === "chat" ? [...draft.messages, { role: "user", text: text.trim() }] : draft.messages).map((turn, index) => (
                                <div key={index} className={turn.role === "user" ? "ml-auto w-fit max-w-[90%] rounded-xl rounded-tr-sm px-3 py-2" : "pr-2"} style={turn.role === "user" ? { background: theme.node.panel } : undefined}>
                                    <p className="mb-1 text-xs font-medium" style={{ color: theme.node.muted }}>{turn.role === "user" ? "我" : "导演"}</p>
                                    <p className="whitespace-pre-wrap break-words">{turn.text}</p>
                                </div>
                            ))}
                            {busy === "chat" && <p role="status" className="flex items-center gap-2" style={{ color: theme.node.muted }}><Spinner />导演正在分析素材…</p>}
                        </div>
                        <div className="shrink-0 rounded-xl border p-2 focus-within:ring-1 focus-within:ring-ring" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <Textarea ref={input} aria-label="给导演的消息" value={text} readOnly={locked} rows={3}
                                className="max-h-28 min-h-12 resize-none overflow-y-auto overscroll-contain border-0 bg-transparent px-1 py-1 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
                                placeholder={assetReady ? "说说你想怎么拍…" : "连接素材后就可以对话"} onChange={(event) => setText(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                        event.preventDefault();
                                        void run("chat");
                                    }
                                }} />
                            <div className="flex flex-wrap items-center justify-between gap-1 pl-1">
                                <span className="text-xs" style={{ color: theme.node.muted }}>Shift + Enter 换行</span>
                                <Button type="button" size="sm" disabled={locked || !text.trim()} onClick={() => void run("chat")}><SendHorizontal />发送</Button>
                            </div>
                        </div>
                    </TabsContent>
                    <TabsContent value="plan" className="min-h-40 data-[state=active]:flex flex-col">
                        <div className="thin-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1 py-3">
                            <label className="block space-y-1.5 text-sm font-medium">
                                <span>创作要求</span>
                                <Textarea className="min-h-24 text-sm leading-relaxed" readOnly={locked}
                                    value={draft.brief} placeholder="对话后会整理到这里，也可直接填写。"
                                    onChange={(event) => { setDraft({ ...draft, brief: event.target.value, preview: undefined }); setNotice(""); }} />
                            </label>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h3 className="text-sm font-medium">Wan3 分段提示词</h3>
                                <Button type="button" size="xs" variant="ghost" disabled={locked || !draft.brief.trim() || !!text.trim()} onClick={() => void run("preview")}>
                                    {busy === "preview" ? <><Spinner />正在分镜…</> : preview ? "重新预览" : "预览提示词"}
                                </Button>
                            </div>
                            {!!text.trim() && <p className="text-xs" style={{ color: theme.node.muted }}>请先发送或清空对话里的草稿。</p>}
                            {!preview && !text.trim() && <p className="text-xs" style={{ color: theme.node.muted }}>按原片时间轴核对剪点、镜头和口播，再采用分段方案。</p>}
                            {preview?.warnings.map((warning, index) => <p key={index} className="text-xs" style={{ color: theme.node.muted }}>{warning}</p>)}
                            {preview?.segments.map((segment) => (
                                <article key={segment.ordinal} className="space-y-2 border-t pt-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                                    <h4 className="flex flex-wrap justify-between gap-1 font-medium"><span>第 {segment.ordinal} 段</span><span className="tabular-nums" style={{ color: theme.node.muted }}>{segment.start_ms / 1000} – {segment.end_ms / 1000} 秒</span></h4>
                                    {segment.issue && <p className="text-destructive">{segment.issue}</p>}
                                    <p className="whitespace-pre-wrap break-words leading-relaxed">{segment.prompt}</p>
                                </article>
                            ))}
                        </div>
                        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
                            {data.approvedPreviewId && <Button type="button" size="xs" variant="ghost" disabled={!!busy || jobActive} onClick={() => void run("reset")}>恢复自动分镜</Button>}
                            <Button type="button" size="sm" disabled={locked || adopted || !!text.trim() || !preview?.preview_id} onClick={() => void run("apply")}><Check />{adopted ? "已采用" : "采用分段方案"}</Button>
                        </footer>
                    </TabsContent>
                    <TabsContent value="settings" className="thin-scrollbar min-h-40 overflow-y-auto overscroll-contain px-1 py-3">
                        <DirectorSettings saving={savingSettings} setSaving={setSavingSettings} onSaved={updateModel} onBack={() => {
                            setTab("chat");
                            requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
                        }} />
                    </TabsContent>
                </Tabs>
                <div data-canvas-no-zoom className="max-h-24 shrink-0 space-y-1 overflow-y-auto overscroll-contain text-[11px]" style={{ color: theme.node.muted }}>
                    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
                    {notice && <p role="status">{notice}</p>}
                    <p>对话和预览可能产生模型费用，不会自动生成视频。</p>
                </div>
            </NodeFrame>
        </section>
    );
}
