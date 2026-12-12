import { Check, Clapperboard, SendHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { api, type DirectorTurn } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput } from "../lib/generation";
import { errorMessage, read, save, type DirectorSession, type GeneratorData } from "../lib/node-data";
import { Spinner } from "./asset-picker";
import { DirectorSettings } from "./director-settings";

export function DirectorDialog({ ctx, disabled, onSettingsSaved }: {
    ctx: CanvasNodeContext;
    disabled: boolean;
    onSettingsSaved: (changed: boolean) => void;
}) {
    const [open, setOpen] = useState(false);
    const [model, setModel] = useState("");
    const [text, setText] = useState("");
    const [draft, setDraft] = useState<DirectorSession>({ context: "", messages: [], brief: "" });
    const [busy, setBusy] = useState<"chat" | "preview" | "apply" | null>(null);
    const [error, setError] = useState("");
    const history = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const settingsVersion = useRef(0);
    const data = read<GeneratorData>(ctx.node);
    const approved = data.approvedPreviewId;
    const preview = draft.preview;
    const { theme } = ctx;

    useEffect(() => {
        if (!open) return;
        let active = true;
        const version = settingsVersion.current;
        setModel("");
        void api.directorChannel.load().then((channels) => {
            if (active && version === settingsVersion.current) setModel(channels?.[0]?.groups[0]?.models[0]?.name ?? "");
        }).catch(() => undefined);
        return () => { active = false; };
    }, [open]);

    useEffect(() => {
        if (open && history.current) history.current.scrollTop = history.current.scrollHeight;
    }, [open, draft.messages, busy]);

    function toggle(value: boolean) {
        if (value && !busy) {
            const request = generationInput(ctx);
            const context = directorContext(request);
            const saved = read<GeneratorData>(ctx.getNode(ctx.node.id)).director;
            if (draft.context !== context) {
                setDraft(saved?.context === context ? saved : { context, messages: [], brief: request.brief });
                setText("");
            } else if (draft.preview && !saved?.preview) {
                setDraft((value) => ({ ...value, preview: undefined }));
            }
            setError("");
        }
        setOpen(value);
    }

    async function run(action: "chat" | "preview" | "apply") {
        if (busy) return;
        setBusy(action);
        setError("");
        try {
            const request = generationInput(ctx);
            if (directorContext(request) !== draft.context) throw new Error("素材或参数已变化，请重新打开导演对话。");
            request.brief = draft.brief.trim();
            let next: DirectorSession;
            if (action === "chat") {
                const messages: DirectorTurn[] = [...draft.messages, { role: "user", text: text.trim() }];
                const result = await api.directorChat({ ...request, messages });
                next = { context: draft.context, messages: [...messages, { role: "assistant", text: result.reply }], brief: result.brief.trim() };
            } else if (action === "preview") {
                next = { ...draft, brief: request.brief, preview: await api.directorPreview(request) };
            } else {
                if (!preview?.preview_id) return;
                await save<GeneratorData>(ctx, { brief: request.brief, director: draft, approvedPreviewId: preview.preview_id });
                setOpen(false);
                return;
            }
            if (directorContext(generationInput(ctx)) !== next.context) throw new Error("素材已变化，本次结果未写入画布。");
            await save<GeneratorData>(ctx, { director: next });
            setDraft(next);
            if (action === "chat") {
                setText("");
                input.current?.focus();
            }
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setBusy(null);
        }
    }

    return (
        <Dialog open={open} onOpenChange={toggle}>
            <DialogTrigger asChild>
                <Button type="button" variant="ghost" size="xs" disabled={disabled} style={{ color: theme.node.text }}>
                    {busy ? <Spinner /> : <Clapperboard />}与导演对话
                </Button>
            </DialogTrigger>
            <DialogContent
                className="flex h-[min(720px,90dvh)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-5xl"
                data-canvas-no-zoom data-canvas-shortcuts-ignore
                onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus(); }}
                onPointerDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
            >
                <header className="border-b px-5 py-4 pr-14">
                    <div className="flex items-center gap-2">
                        <DialogTitle className="flex shrink-0 items-center gap-2"><Clapperboard className="size-5" />SV 电商导演</DialogTitle>
                        <DirectorSettings disabled={!!busy} onSaved={(next, changed) => {
                            settingsVersion.current++;
                            setModel(next);
                            if (changed) {
                                setDraft((value) => ({ ...value, preview: undefined }));
                                setError("");
                            }
                            onSettingsSaved(changed);
                        }} />
                        <span role="status" className="min-w-0 truncate text-xs text-muted-foreground" title={model}>{model ? `当前模型：${model}` : ""}</span>
                    </div>
                    <DialogDescription className="mt-1 text-xs">发送和预览会调用导演模型，可能产生费用。采用方案后，仍需在画布点击生成才会调用 Wan3。</DialogDescription>
                </header>
                <div className="grid min-h-0 flex-1 overflow-y-auto md:grid-cols-[5fr_6fr] md:overflow-hidden">
                    <section className="flex min-h-80 min-w-0 flex-col border-b md:min-h-0 md:border-r md:border-b-0">
                        <div ref={history} role="log" aria-label="导演对话" className="flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm leading-relaxed">
                            {!draft.messages.length && (
                                <div className="space-y-3">
                                    <p className="font-medium">这条视频，你想保留什么、改变什么？</p>
                                    <p className="text-muted-foreground">发送后，导演会查看接入的无声参考视频和商品图。第一张为主图，可以继续追问或逐镜修改。</p>
                                    <button type="button" disabled={!!busy} className="rounded-lg border p-3 text-left text-sm hover:bg-accent" onClick={() => {
                                        setText("请按原片镜头顺序梳理动作，说明商品替换范围、手部遮挡、材质和光影，列出需要我确认的细节。");
                                        input.current?.focus();
                                    }}>从镜头分析和商品替换开始</button>
                                </div>
                            )}
                            {draft.messages.map((turn, index) => (
                                <div key={index} className={turn.role === "user" ? "ml-6 rounded-xl bg-muted px-4 py-3" : ""}>
                                    <p className="mb-1 text-xs font-medium text-muted-foreground">{turn.role === "user" ? "我" : "导演"}</p>
                                    <p className="whitespace-pre-wrap break-words">{turn.text}</p>
                                </div>
                            ))}
                            {busy === "chat" && <p role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner />导演正在分析素材…</p>}
                        </div>
                        <div className="m-4 mt-0 rounded-xl border p-2 focus-within:ring-1 focus-within:ring-ring">
                            <Textarea ref={input} aria-label="给导演的消息" value={text} readOnly={!!busy} rows={3}
                                className="min-h-16 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
                                placeholder="说说你的想法，或补充上一轮的要求" onChange={(e) => setText(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                        e.preventDefault();
                                        if (text.trim()) void run("chat");
                                    }
                                }} />
                            <div className="flex items-center justify-between pl-2">
                                <span className="text-xs text-muted-foreground">Shift + Enter 换行</span>
                                <Button type="button" size="sm" disabled={!!busy || !text.trim()} onClick={() => void run("chat")}><SendHorizontal />发送</Button>
                            </div>
                        </div>
                    </section>
                    <section className="flex min-h-96 min-w-0 flex-col bg-muted/20 md:min-h-0">
                        <div className="flex-1 space-y-4 overflow-y-auto p-5">
                            <label htmlFor={ctx.node.id + "-brief"} className="block text-sm font-medium">创作要求</label>
                            <Textarea id={ctx.node.id + "-brief"} className="min-h-32 bg-background text-sm leading-relaxed" readOnly={!!busy}
                                value={draft.brief} placeholder="对话后会在这里整理最新要求，也可以直接填写或修改。"
                                onChange={(e) => setDraft({ ...draft, brief: e.target.value, preview: undefined })} />
                            <div className="flex items-center justify-between gap-2">
                                <h3 className="text-sm font-medium">Wan3 分段提示词</h3>
                                <Button type="button" size="sm" variant="outline" disabled={!!busy || !draft.brief.trim() || !!text.trim()} onClick={() => void run("preview")}>
                                    {busy === "preview" ? <><Spinner />正在分镜…</> : preview ? "重新预览" : "预览提示词"}
                                </Button>
                            </div>
                            {!preview && <p className="text-sm leading-relaxed text-muted-foreground">{text.trim() ? "有未发送的消息，请先发送或清空。" : "预览会按原片时间轴分析剪点、镜头与口播。核对每段提示词后再采用。"}</p>}
                            {preview?.warnings.map((warning, i) => <p className="text-sm text-muted-foreground" key={i}>{warning}</p>)}
                            {preview?.segments.map((segment) => (
                                <article key={segment.ordinal} className="space-y-3 rounded-xl border bg-background p-4 text-sm">
                                    <h4 className="flex justify-between font-medium"><span>第 {segment.ordinal} 段</span><span className="text-muted-foreground tabular-nums">{segment.start_ms / 1000} – {segment.end_ms / 1000} 秒</span></h4>
                                    {segment.issue && <p className="text-destructive">{segment.issue}</p>}
                                    <p className="whitespace-pre-wrap break-words leading-relaxed">{segment.prompt}</p>
                                </article>
                            ))}
                        </div>
                        <footer className="flex flex-wrap items-center justify-end gap-2 border-t p-4">
                            {approved && <Button size="sm" variant="ghost" disabled={!!busy} onClick={async () => {
                                try { await save<GeneratorData>(ctx, { approvedPreviewId: null }); setOpen(false); }
                                catch (cause) { setError(errorMessage(cause)); }
                            }}>恢复自动分镜</Button>}
                            <Button type="button" size="sm" disabled={!!busy || !!text.trim() || !preview?.preview_id} onClick={() => void run("apply")}><Check />采用分段方案</Button>
                        </footer>
                    </section>
                </div>
                {error && <p role="alert" className="border-t px-5 py-3 text-sm text-destructive">{error}</p>}
            </DialogContent>
        </Dialog>
    );
}
