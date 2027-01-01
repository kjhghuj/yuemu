import { ArrowUp, Bot, Check, ChevronLeft, ChevronRight, Copy, Film, History, Images, ListVideo, MessageSquare, Settings2, Sparkles, X } from "lucide-react";
import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactElement, type Ref } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { api, useAuthStore, development, loadRouting, formatFen, JOB_ACTIVE, type DirectorTurn, type VideoOptions } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput, reusableDraft, startJob, withImageNotes } from "../lib/generation";
import { videoSpecs } from "../lib/video-choices";
import { enableJobSound, type useJob } from "../lib/jobs";
import { errorMessage, read, save, type DirectorSession, type GeneratorData } from "../lib/node-data";
import { TYPES } from "../lib/types";
import { PromptEditor } from "./prompt-editor";
import { Spinner } from "./asset-picker";
import { revealReview, startAnalysis, useAnalysis } from "../lib/analysis";
import { AnalysisHistory } from "./analysis-history";
import { AnalysisDetail, AnalysisProgress } from "./analysis-progress";
import { DirectorSettings } from "./director-settings";
import { NodeEditor, primaryAction, QuickView } from "./node-frame";

export function DirectorPopover({ ctx, children, openPlan }: {
    ctx: CanvasNodeContext;
    children: ReactElement;
    openPlan?: Ref<() => void>;
}) {
    const [open, setOpen] = useState<"chat" | "plan" | null>(null);
    useImperativeHandle(openPlan, () => () => setOpen("plan"), []);
    useEffect(() => {
        if (!open) return;
        const resize = () => { if (window.matchMedia("(min-width: 64rem) and (pointer: fine)").matches) revealReview(ctx, ctx.node.id); };
        window.addEventListener("resize", resize);
        return () => window.removeEventListener("resize", resize);
    }, [ctx, open]);
    const request = open ? generationInput(ctx) : null;
    const context = request ? directorContext(request) : "";
    return (
        <Popover open={!!open} onOpenChange={(value) => setOpen(value ? "chat" : null)}>
            <PopoverTrigger asChild>{children}</PopoverTrigger>
            {/* 锚点在触发器之后挂载，避免 Radix 首次渲染时用临时按钮锚点覆盖节点位置。 */}
            <PopoverAnchor className="pointer-events-none absolute inset-0" />
            {open && request && <DirectorConversation key={context + (read<GeneratorData>(ctx.node).openReview ?? "")} ctx={ctx} request={request} context={context}
                initialTab={open} onClose={() => setOpen(null)} />}
        </Popover>
    );
}

function ChatProgress({ status }: { status: string }) {
    const [start] = useState(Date.now);
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [start]);
    return (
        <span className="flex flex-wrap items-center gap-2 text-xs font-medium">
            <Spinner />{status}
            <span className="tabular-nums">已用 {seconds} 秒</span>
        </span>
    );
}

type Unsent = {
    text: string;
    step: number;
    freeChat: boolean;
    answers: Record<number, { option?: string; note?: string }>;
    questions: NonNullable<DirectorTurn["questions"]>;
    context: string;
};
const unsent = new Map<string, Unsent>();
type Action = "chat" | "preview" | "replan" | "submit" | "next";

export function DirectorConversation({ ctx, openPlan, onClose, request, context, generation, initialTab }: {
    initialTab: "chat" | "plan";
    ctx: CanvasNodeContext;
    request: ReturnType<typeof generationInput>;
    context: string;
    generation?: ReturnType<typeof useJob>;
    onClose?: () => void;
    openPlan?: Ref<() => void>;
}) {
    const quick = useContext(QuickView);
    const inline = ctx.node.type === TYPES.review;
    const [mobile] = useState(() => window.matchMedia("(max-width: 63.999rem), (pointer: coarse)").matches);
    const data = read<GeneratorData>(ctx.node);
    const [draft, setDraft] = useState<DirectorSession>(() => reusableDraft(data.director, request)
        ?? { context, messages: [], brief: request.brief });
    const analysis = useAnalysis(ctx, ctx.node.id);
    const creativeBrief = inline && !draft.messages.length && !draft.preview
        ? read<GeneratorData>(ctx.getUpstream().find(node => node.type === TYPES.generator)).brief?.trim() ?? ""
        : draft.brief;
    const applied = useRef(data.appliedAnalysisId);
    const [editing, setEditing] = useState(false);
    useEffect(() => {
        if (applied.current === data.appliedAnalysisId) return;
        applied.current = data.appliedAnalysisId;
        if (data.director?.context === context && data.director.preview) {
            setDraft(data.director);
            setVideo({ video_mode: data.director.preview.video_mode, model_id: data.director.preview.segments[0].parameters.model });
            setEditing(false);
        }
    }, [data.appliedAnalysisId, data.director, context]);
    const [full, setFull] = useState(inline && !quick);
    const owner = useAuthStore(s => s.user?.id);
    const draftKey = JSON.stringify([owner, request.project_id, ctx.node.id]);
    const [saved, setSaved] = useState(() => unsent.get(draftKey));
    const planTab = quick ? "chat" : "plan";
    const [tab, setTab] = useState<string>(initialTab);
    useImperativeHandle(openPlan, () => () => setTab(planTab), [planTab]);
    const [savingSettings, setSavingSettings] = useState(false);
    const [model, setModel] = useState("");
    const [text, setText] = useState(saved?.text ?? "");
    const [step, setStep] = useState(saved?.step ?? 0);
    const [answers, setAnswers] = useState<Unsent["answers"]>(saved?.answers ?? {});
    const [freeChat, setFreeChat] = useState(saved?.freeChat ?? false);
    const [sent, setSent] = useState("");
    const [partial, setPartial] = useState("");
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState<Action | "check" | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const history = useRef<HTMLDivElement>(null);
    const planStart = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const questionTitle = useRef<HTMLLegendElement>(null);
    const running = useRef<AbortController | null>(null);
    const settingsVersion = useRef(0);
    const assetReady = !!request.video_asset_id && request.image_asset_ids.length > 0;
    const retry = !!data.pendingPreviewId && !!data.pendingKey && !!data.pendingQuoteId;
    const job = generation?.job;
    const jobActive = !!generation && !retry && (!job || JOB_ACTIVE.includes(job.status));
    const questions = draft.messages.at(-1)?.questions ?? [];
    const stale = saved && Object.keys(answers).length && (saved.context !== context
        || JSON.stringify(saved.questions) !== JSON.stringify(questions)) ? saved : undefined;
    useLayoutEffect(() => {
        if (sent) return;
        if (saved && !Object.keys(answers).length) setSaved(undefined);
        if (!text && !Object.keys(answers).length) unsent.delete(draftKey);
        else unsent.set(draftKey, { text, step, freeChat, answers, questions: stale?.questions ?? questions, context: stale?.context ?? context });
    }, [draftKey, text, step, freeChat, answers, questions, context, stale, sent, saved]);
    const [options, setOptions] = useState<VideoOptions>();
    const [optionsError, setOptionsError] = useState("");
    const issue = request.assetIssue || (options ? videoSpecs(options, request.video_choice || options.default_video || "",
        request.director_choice || options.default_director || "", request.resolution, request.ratio, request.durationMs).issue
        : optionsError || "正在读取模型规格…");
    const designing = !!quick && (analysis.creating || analysis.running);
    const locked = !!stale || analysis.creating || designing || !!busy || jobActive || retry || !assetReady || !!issue;
    const [video, setVideo] = useState<Pick<VideoOptions, "video_mode" | "model_id"> | undefined>(() => draft.preview && ({
        video_mode: draft.preview.video_mode, model_id: draft.preview.segments[0].parameters.model,
    }));
    useEffect(() => {
        let current = true;
        const refresh = () => void api.getVideoOptions().then((options) => {
            if (!current) return;
            setOptions(options);
            const chosen = options.videos?.find(v => v.value === (request.video_choice || options.default_video));
            if (chosen?.model_id && chosen.video_mode) {
                setVideo({ model_id: chosen.model_id, video_mode: chosen.video_mode });
            } else if (!request.video_choice) {
                setVideo(options);
            } else {
                setVideo(undefined);
            }
        }).catch(e => { if (current) { setOptions(undefined); setOptionsError(errorMessage(e)); } });
        refresh();
        window.addEventListener("focus", refresh);
        window.addEventListener("yumu-routing", refresh);
        return () => {
            current = false;
            window.removeEventListener("focus", refresh);
            window.removeEventListener("yumu-routing", refresh);
        };
    }, [request.video_choice]);
    const preview = draft.preview;
    const modelChanged = !!preview && (draft.context !== context || preview.video_mode !== video?.video_mode
        || preview.segments.some(s => s.parameters?.model !== video?.model_id));
    const prompts = draft.edits ?? preview?.segments.map(s => s.prompt ?? "") ?? [];
    function editPrompt(index: number, value: string) {
        const next = { ...draft, edits: prompts.map((text, i) => i === index ? value : text) };
        setDraft(next);
        setNotice("");
        void save<GeneratorData>(ctx, { director: next }).catch(e => setError(errorMessage(e)));
    }
    const whole = (preview?.video_mode ?? video?.video_mode) === "happywan";
    const target = video?.model_id ?? "视频";
    const submitted = !!preview?.preview_id && data.submittedPreviewId === preview.preview_id;
    const keepPrompts = !!preview?.preview_id;
    const { theme } = ctx;
    const scope = ctx.scope.signal;
    const currentQuestion = !stale && !freeChat && !sent && !(quick && preview) ? questions[step] : undefined;
    const answer = answers[step];
    const lastQuestion = step === questions.length - 1;
    const replies = (stale?.questions ?? questions).map(({ question }, i) => {
        const value = [answers[i]?.option, answers[i]?.note?.trim()].filter(Boolean).join("，");
        return value ? `${question} ${value}` : "";
    });
    const message = currentQuestion ? replies.filter(Boolean).join("\n") : text.trim();

    async function copy(value: string, label: string) {
        setNotice("");
        setError("");
        try {
            await navigator.clipboard.writeText(value);
            setNotice(`已复制${label}。`);
        } catch {
            setError("无法访问剪贴板，请选中内容手动复制。");
        }
    }

    useLayoutEffect(() => () => running.current?.abort(), []);
    useLayoutEffect(() => {
        questionTitle.current?.focus({ preventScroll: true });
    }, [currentQuestion, step]);
    useEffect(() => {
        let active = true;
        const version = settingsVersion.current;
        if (!inline && development) void loadRouting().then((route) => {
            if (active && version === settingsVersion.current) setModel(route.choices.find((c) => c.id === route.glm)?.label || "");
        }).catch(() => undefined);
        return () => { active = false; };
    }, []);
    useEffect(() => {
        const log = history.current;
        if (tab !== "chat" || !log) return;
        // 新方案从开头读，流式回复则跟随最新文字。
        const position = () => { log.scrollTop = planStart.current?.offsetTop ?? log.scrollHeight; };
        if (log.clientHeight) {
            position();
            return;
        }
        // 隐藏时收到回复，等对话区重新参与布局再定位。
        const observer = new ResizeObserver(() => {
            if (!log.clientHeight) return;
            position();
            observer.disconnect();
        });
        observer.observe(log);
        return () => observer.disconnect();
    }, [tab, draft.messages, sent, partial, status, designing, preview?.preview_id]);

    async function run(action: Action, withoutVoice = false) {
        if (scope.aborted || running.current || (locked && !(action === "submit" && retry))) return;
        if (action === "chat" && (!message || (currentQuestion && (!lastQuestion || replies.includes(""))))) return;
        if ((action === "preview" || action === "replan") && (!draft.brief.trim() || message || (quick && currentQuestion))) return;
        if (action === "submit") {
            if (!retry && (modelChanged || analysis.running || draft.edits || !preview?.preview_id || message || submitted)) return;
            enableJobSound();
        }
        if (action === "chat") {
            input.current?.focus({ preventScroll: true });
            setSent(message);
            setStatus("正在提交要求…");
            setText("");
        }
        const controller = new AbortController();
        const signal = AbortSignal.any([scope, controller.signal]);
        running.current = controller;
        const started = performance.now();
        const traceId = crypto.randomUUID();
        const mark = (stage: string) => console.debug("director", traceId, stage, performance.now() - started);
        setBusy(quick && action === "submit" && (retry || preview?.estimated_fen == null) ? "check" : action);
        setError("");
        setNotice("");
        let chatSaved = false;
        try {
            signal.throwIfAborted();
            if (action === "submit" && retry) {
                await startJob(ctx);
                if (!quick) setNotice("已确认提交，可在结果节点查看进度。");
                return;
            }
            const current = generationInput(ctx);
            if (directorContext(current) !== context) throw new Error("素材或参数已变化，请按当前配置重新规划。");
            const brief = withoutVoice ? draft.brief.trim() + "\n不生成口播。" : draft.brief.trim();
            if (action === "submit" && preview?.preview_id) {
                const quote = await api.quoteVideo(withImageNotes({ ...current, brief }));
                signal.throwIfAborted();
                const latest = read<GeneratorData>(ctx.getNode(ctx.node.id));
                if (latest.pendingKey || latest.jobId !== data.jobId || latest.director?.edits || latest.director?.preview?.preview_id !== preview.preview_id
                    || directorContext(generationInput(ctx)) !== context || quote.model_id !== preview.segments[0].parameters.model
                    || quote.video_mode !== preview.video_mode) throw new Error("素材、模型或方案有变化，请重新预览。");
                if (quote.total_fen !== preview.estimated_fen || quote.pricing?.period !== preview.pricing?.period
                    || quote.pricing?.base !== preview.pricing?.base) {
                    setDraft({ ...draft, preview: { ...preview, estimated_fen: quote.total_fen, pricing: quote.pricing } });
                    setNotice(`${preview.estimated_fen != null ? "原报价 " + formatFen(preview.estimated_fen) + "，" : ""}最新报价为 ${formatFen(quote.total_fen)}，请确认后再提交。`);
                    return;
                }
                if (!quote.can_generate) throw new Error(`余额不足，当前可用 ${formatFen(quote.available_balance_fen)}，请先充值。`);
                await startJob(ctx, ctx.node.id, quote, draft);
                if (!quick) setNotice("已提交到后台，进度见结果节点。可以继续制作下一条视频。");
                return;
            }
            if (action === "next") {
                const next = { context, messages: [], brief: "" };
                await save<GeneratorData>(ctx, { director: next, brief: "" }, signal);
                setDraft(next);
                setText("");
                setAnswers({});
                setStep(0);
                setFreeChat(false);
                setTab("chat");
                return;
            }
            let next: DirectorSession;
            if (action === "chat") {
                const priorPrompts = preview || draft.edits ? prompts : draft.priorPrompts;
                const messages: DirectorTurn[] = [...draft.messages, { role: "user", text: message }];
                let first = true;
                const { durationMs: _duration, assetIssue: _issue, imageNotes, ...chat } = current;
                const result = await api.directorChat({
                    ...chat, brief: creativeBrief, messages: messages.slice(-21), trace_id: traceId,
                    previous_call: currentQuestion || draft.restored || draft.preview || priorPrompts ? undefined : draft.callId,
                    image_notes: imageNotes, prior_prompts: priorPrompts,
                }, (event) => {
                    if (signal.aborted) return;
                    if (event.type === "status") setStatus(event.text);
                    else {
                        if (first && event.text) {
                            first = false;
                            mark("first_reply");
                        }
                        setStatus("导演正在回复…");
                        setPartial((value) => value + event.text);
                    }
                }, signal);
                signal.throwIfAborted();
                mark("reply");
                setPartial(result.reply);
                setStatus("正在保存…");
                const reply: DirectorTurn = { role: "assistant", text: result.reply, questions: result.questions };
                next = { context, messages: [...messages, reply], brief: result.brief.trim(), callId: result.call_id, priorPrompts };
            } else {
                const body = withImageNotes({ ...current, brief });
                const revised = action === "preview" && keepPrompts && !withoutVoice;
                if (!revised || !preview?.preview_id) {
                    setEditing(false);
                    await startAnalysis(ctx, ctx.node.id, brief, false);
                    return;
                }
                const plan = await api.revisePreview(preview.preview_id, { ...body, prompts }, signal);
                next = { ...draft, context, brief, edits: undefined, restored: false, revised, preview: plan };
            }
            signal.throwIfAborted();
            if (directorContext(generationInput(ctx)) !== context) throw new Error("素材或参数已变化，本次结果未保存到项目。");
            const latest = read<GeneratorData>(ctx.getNode(ctx.node.id));
            if (JSON.stringify(latest.director) !== JSON.stringify(data.director) || latest.pendingKey || latest.jobId !== data.jobId) throw new Error("方案已更改或已提交生成，本次导演结果未保存到项目。");
            await save<GeneratorData>(ctx, { director: next }, signal);
            if (signal.aborted) return;
            if (next.preview) {
                setVideo({ video_mode: next.preview.video_mode, model_id: next.preview.segments[0].parameters.model });
                if (quick) setEditing(false);
            }
            setDraft(next);
            if (action === "chat") {
                mark("saved");
                chatSaved = true;
                setSent("");
                setPartial("");
                setAnswers({});
                setStep(0);
                setFreeChat(false);
                if (quick && !next.messages.at(-1)?.questions?.length) {
                    setBusy("preview");
                    setEditing(false);
                    await startAnalysis(ctx, ctx.node.id, next.brief, false);
                }
            }
        } catch (cause) {
            if (!signal.aborted) {
                if (action === "chat" && !chatSaved) {
                    mark("error");
                    setText(text);
                }
                setError(errorMessage(cause));
            }
        } finally {
            if (signal.aborted && action === "chat") mark("cancelled");
            running.current = null;
            if (!signal.aborted) {
                setSent("");
                setPartial("");
                setStatus("");
                setBusy(null);
            }
        }
    }

    async function updateModel(next: string, changed: boolean) {
        if (scope.aborted) return;
        settingsVersion.current++;
        setModel(next);
        setError("");
        setNotice(changed ? "默认模型已调整，原稿已保留。使用新模型前请重新预览。" : "导演设置已保存。");
    }

    const designLabel = modelChanged ? "保留原稿并重新核价" : draft.edits ? (draft.restored && quick ? "确认方案并重新核价" : "保存修改并重新核价")
        : submitted && !quick ? "已提交 · 重新核价"
        : submitted ? (job?.status === "failed" ? "按原方案重试" : "按此方案再做一条")
        : !quick ? "生成提示词"
        : data.director?.preview || data.director?.restored ? "按新设置生成方案" : "让导演出方案";
    const generating = quick && (jobActive || busy === "submit");
    const progress = jobActive ? job : undefined;
    const progressLabel = jobActive && !job
        ? (generation?.error ? "暂时无法读取进度" : "正在读取进度…")
        : `${progress?.status === "review" ? "等待核查" : "生成中"} ${Math.min(100, Math.max(0, progress?.progress ?? 0))}%`;
    const actions = generating ? (
        <div className="space-y-1 pt-2" role="status">
            <Button type="button" disabled aria-busy="true" className="w-full bg-muted text-muted-foreground tabular-nums disabled:opacity-100">
                <Spinner />{progressLabel}
            </Button>
            {jobActive && generation?.error && <p className="text-xs text-destructive">进度查询失败，请勿重复提交。{generation.error}</p>}
        </div>
    ) : (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
            {!retry && submitted && job && <p role="status" className={`w-full text-xs ${job.status === "failed" ? "text-destructive" : ""}`}>
                {job.status === "completed" ? "视频已生成，可在「历史成片」查看。" : job.message || "生成未完成，请重新确认方案。"}
            </p>}
            {stale && <div className="w-full text-xs">
                <p role="status">创作条件或问题已变化，旧选答已保留。恢复原条件可继续作答。</p>
                <Button size="xs" variant="ghost" onClick={() => {
                    setText([text, ...replies].filter(Boolean).join("\n"));
                    setAnswers({});
                    setStep(0);
                    setFreeChat(true);
                    setTab("chat");
                }}>转为未发文字</Button>
                <Button size="xs" variant="ghost" onClick={() => { setAnswers({}); setStep(0); }}>清空旧选答</Button>
            </div>}
            {!retry && issue && <p role="status" className="w-full text-xs">{issue}</p>}
            {inline && !retry && (designing || !preview?.preview_id || draft.edits || submitted || modelChanged) ?
                <Button size="sm" className={quick ? primaryAction + " w-full" : "w-full"} disabled={locked || analysis.running || !!message || (!preview && !creativeBrief.trim())} onClick={() => void run("preview")}>
                    {(busy === "preview" || designing) && <Spinner />}
                    {designing ? "正在设计方案…" : designLabel}
                </Button> : <>
            {(draft.edits || submitted || modelChanged) && !retry && <Button size="sm" disabled={locked || !!message} onClick={() => void run("preview")}>重新预览并核对</Button>}
            {submitted ? <Button type="button" size="sm" disabled={locked} onClick={() => void run("next")}>新对话，制作下一条</Button> :
                <Button type="button" size="sm" className={primaryAction} onClick={() => void run("submit")}
                    disabled={!!busy || (!retry && (modelChanged || analysis.running || !!draft.edits || locked || !!message || !preview?.preview_id))}>
                    {busy === "submit" || busy === "check" ? <Spinner /> : <Sparkles />}
                    {busy === "check" ? (retry ? "正在核实订单…" : "正在获取报价…")
                        : busy === "submit" ? "正在提交…" : retry ? "核实上次订单" : preview?.preview_id && preview.estimated_fen == null ? "获取最新报价"
                        : quick && preview?.estimated_fen != null ? "确认生成视频" : `确认并生成视频${preview?.estimated_fen != null ? " · " + formatFen(preview.estimated_fen) : ""}`}
                </Button>}
            </>}
        </footer>
    );
    const analysisError = data.analysisId && analysis.errors[data.analysisId];
    const analysisNotice = <>
        {analysisError && analysisError !== error && <p role="alert">{analysisError}</p>}
        {analysis.task?.message && <p className="py-2 text-xs text-destructive" role="alert">{analysis.task.message}
            <Button size="xs" variant="ghost" onClick={() => setTab("history")}>查看历史</Button></p>}
    </>;
    const originalPlan = (data.director?.restored || (quick && data.director?.preview)) && data.director && !reusableDraft(data.director, request) && <details className="text-xs">
        <summary className="cursor-pointer">{quick ? "设置或素材已变化，查看原方案" : "素材失效或设置已变更，请补齐后重新分镜。查看恢复原稿"}</summary>
        <p className="whitespace-pre-wrap break-words">{(data.director.edits ?? data.director.preview?.segments.map(s => s.prompt))?.join("\n")}</p>
    </details>;
    const replan = inline && keepPrompts && <Button type="button" size="xs" variant="ghost" disabled={locked || analysis.running || !!message}
        onClick={() => void run("replan")}>重新分镜并替换原稿</Button>;
    const plan = <>
        {modelChanged && <p role="status">模型或输出规格已变化。重新核价即可沿用以下提示词。</p>}
        {!quick && replan}
        {preview?.preview_id && <details className="break-all text-xs" style={{ color: theme.node.muted }}>
            <summary className="cursor-pointer">核对素材与参数 · 主图及辅图 {request.image_asset_ids.length} 张</summary>
            <p>预览编号 {preview.preview_id}</p>
            <p>参考视频 {request.video_asset_id}</p>
            {request.image_asset_ids.map((id, i) => <p key={id}>{i ? "辅图 " + i : "主图"} · {id}</p>)}
            <p>{request.market || "未指定市场"} · 默认语言 {request.language} · {request.resolution} · {request.ratio}</p>
            <p>导演 {request.director_choice || model || "平台默认"} · 视频 {preview.segments[0]?.parameters.model ?? target}</p>
            {quick && replan}
        </details>}
        {preview?.warnings.map((warning, index) => <p key={index} className="text-xs" style={{ color: theme.node.muted }}>{warning}</p>)}
        {preview?.segments.some((segment) => segment.issue?.includes("口播")) &&
            <Button type="button" size="sm" variant="ghost" disabled={locked || !!message} onClick={() => void run("preview", true)}>
                明确不生成口播并重新预览
            </Button>}
        {!inline && preview?.preview_id && <div className="flex items-center gap-2">
            <Button size="xs" variant="ghost" aria-pressed={!full} onClick={() => setFull(false)}>分镜模式</Button>
            <Button size="xs" variant="ghost" aria-pressed={full} onClick={() => setFull(true)}>完整提示词</Button>
            {draft.edits && <span role="status">已修改，请重新预览</span>}
        </div>}
        {preview?.segments.map((segment, index) => (
            <article key={segment.ordinal} className="space-y-2 border-t pt-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-medium">{!quick && inline && whole ? target : whole ? "全片" : `第 ${segment.ordinal} 段`}</h4>
                    <span className="mr-auto text-xs tabular-nums" style={{ color: theme.node.muted }}>
                        原片 {(segment.start_ms / 1000).toFixed(3)} – {(segment.end_ms / 1000).toFixed(3)} 秒
                    </span>
                    {segment.prompt && (!quick || editing) && <Button type="button" size="sm" variant="ghost" disabled={!!busy}
                        onClick={() => void copy(prompts[index], whole ? "全片提示词" : `第 ${segment.ordinal} 段提示词`)}><Copy />复制提示词</Button>}
                </div>
                {segment.issue && <p className="text-destructive">{segment.issue}</p>}
                {segment.prompt && <>
                    {!quick && !full && <div className="rounded-xl px-3 py-2 text-xs" style={{ background: theme.canvas.background }}>
                        <div className="flex items-center justify-between gap-2">
                            <span className="font-medium">建议参数</span>
                            <Button type="button" size="xs" variant="ghost" disabled={!!busy} title="复制 JSON 参数"
                                onClick={() => void copy(JSON.stringify(segment.parameters, null, 2), whole ? "全片参数" : `第 ${segment.ordinal} 段参数`)}><Copy />复制参数</Button>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 py-1 tabular-nums">
                            <span className="min-w-0 break-all">{segment.parameters.model}</span>
                            <span>{segment.parameters.aspect_ratio}</span><span>{segment.parameters.resolution}</span>
                            <span>有效 {((segment.end_ms - segment.start_ms) / 1000).toFixed(3)} 秒</span>
                            <span>请求 {segment.parameters.seconds} 秒</span>
                        </div>
                    </div>}
                    {preview.preview_id ? <PromptEditor value={prompts[index]} full={full} disabled={locked}
                        onChange={quick && !editing ? undefined : value => editPrompt(index, value)} /> : <p>{segment.prompt}</p>}
                </>}
            </article>
        ))}
    </>;
    const content = (
        <>
                {!inline && !mobile && <header className="flex items-center gap-2">
                    <Bot className="size-4 shrink-0" />
                    <h2 className="truncate text-sm font-medium">{ctx.node.title}</h2>
                    <span className="ml-auto truncate" style={{ color: theme.node.muted }}>{request.director_choice || model || "平台默认"}</span>
                    <Button type="button" size="icon-sm" variant="ghost" title="关闭对话（Esc）" aria-label="关闭导演对话" disabled={savingSettings || busy === "submit"} onClick={onClose}><X /></Button>
                </header>}
                <Tabs data-canvas-no-zoom value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0 overflow-y-auto overscroll-contain select-text">
                    <TabsList variant="line" aria-label="导演工作区" className="w-full shrink-0 justify-start overflow-x-auto overflow-y-hidden border-b [&>button]:flex-none [&>button]:px-2" style={{ borderColor: theme.node.stroke }}>
                        {inline && !quick && <TabsTrigger value="plan"><ListVideo />正文</TabsTrigger>}
                        <TabsTrigger value="chat" disabled={savingSettings}>{quick ? <><Bot />导演对话</> : <><MessageSquare />对话</>}</TabsTrigger>
                        {!inline && <TabsTrigger value="plan" disabled={savingSettings}><ListVideo />{whole ? "全片提示词" : "分镜"}</TabsTrigger>}
                        <TabsTrigger value="history" disabled={savingSettings}><History />{quick ? "分析记录" : "历史"}</TabsTrigger>
                        {quick && <span className="ml-auto shrink-0 pl-2 text-xs">{request.resolution} · {request.ratio}</span>}
                        {!inline && development && <TabsTrigger value="settings" disabled={!!busy}><Settings2 />设置</TabsTrigger>}
                    </TabsList>
                    <TabsContent value="chat" className="min-h-48 data-[state=active]:flex flex-col">
                        <div ref={history} role="log" aria-label="导演对话" className="thin-scrollbar relative min-h-20 flex-1 space-y-4 overflow-y-auto overscroll-contain px-1 py-4 text-sm leading-relaxed">
                            {quick && originalPlan}
                            {quick && !draft.messages.length && !sent && !preview && !designing && <div className="space-y-2">
                                <p className="font-medium">你好，我是你的 AI 导演。</p>
                                <p>{!assetReady ? "先在「创作设置」添加参考视频和商品图，再告诉我想突出什么。"
                                    : creativeBrief ? `我收到了你的创作要求。点击「${designLabel}」，也可以直接发消息补充细节。`
                                    : "素材已就绪。告诉我你想怎么拍，比如「开头给商品一个特写，再展示使用效果」。"}</p>
                                <p className="text-xs text-muted-foreground">方案会发到这里，你可以直接回复修改意见。确认报价后才会生成视频。</p>
                            </div>}
                            {inline && !draft.messages.length && !sent && creativeBrief && (!quick || !preview) && (
                                <p className="whitespace-pre-wrap break-words" style={{ color: theme.node.muted }}>{creativeBrief}</p>
                            )}
                            {draft.messages.concat(sent ? [{ role: "user", text: sent }] : []).map((turn, index) => (
                                <div key={index} className={turn.role === "user" ? "ml-auto w-fit max-w-[90%] rounded-xl rounded-tr-sm px-3 py-2" : "pr-2"} style={turn.role === "user" ? { background: theme.node.fill } : undefined}>
                                    <p className="mb-1 text-xs font-medium" style={{ color: theme.node.muted }}>{turn.role === "user" ? "我" : "导演"}</p>
                                    <p className="whitespace-pre-wrap break-words">{turn.text}</p>
                                </div>
                            ))}
                            {sent && <div className="pr-2" aria-busy="true">
                                <div className="mb-1" style={{ color: theme.node.muted }}>
                                    <ChatProgress status={status} />
                                </div>
                                <p className="whitespace-pre-wrap break-words">{partial}</p>
                            </div>}
                            {!preview && draft.priorPrompts && <details className="py-2 text-xs">
                                <summary className="cursor-pointer">{quick ? "查看修改前的方案" : "查看修改前正文"}</summary>
                                <p className="whitespace-pre-wrap break-words">{draft.priorPrompts.join("\n\n")}</p>
                            </details>}
                            {quick && !sent && <>
                                {designing ? analysis.task && analysis.running ? (
                                    <AnalysisProgress task={analysis.task} theme={theme} error={analysis.errors[analysis.task.id]} />
                                ) : <p role="status" className="flex items-center gap-2"><Spinner />正在准备视频方案…</p> : <>
                                    {analysisNotice}
                                    {preview && <div ref={planStart} className="space-y-3 rounded-2xl rounded-tl-sm p-4" style={{ background: theme.node.panel }}>
                                        <div className="flex items-center gap-2">
                                            <Bot className="size-4" /><h3 className="flex-1 font-semibold">导演的视频方案</h3>
                                            {keepPrompts && <Button variant="ghost" size="xs" disabled={locked} onClick={() => setEditing(!editing)}>
                                                {editing ? "结束编辑" : "手动编辑"}
                                            </Button>}
                                        </div>
                                        {plan}
                                        <p className="text-xs text-muted-foreground">想调整镜头、字幕或口播？直接发消息告诉我。</p>
                                    </div>}
                                </>}
                            </>}
                            {!quick && !sent && !currentQuestion && (preview || creativeBrief.trim()) && <div className="flex flex-wrap items-center gap-2">
                                <Button type="button" variant="ghost" size="sm" className="border"
                                    style={{ borderColor: theme.node.stroke }} disabled={!!busy || (!preview && (locked || !!message))}
                                    onClick={() => {
                                        setTab("plan");
                                        if (!preview && !analysis.running) void run("preview");
                                    }}>
                                    <ListVideo />{inline ? (preview ? "返回正文" : "按对话生成提示词") : preview ? `查看 ${target} 提示词和参数` : `输出 ${target} 提示词`}
                                </Button>
                                {!inline && !preview && <span className="text-xs" style={{ color: theme.node.muted }}>
                                    {message ? "请先发送本轮修改" : whole ? "全片一次生成，可复制完整时间轴和参数" : "可复制分镜正文和建议参数"}
                                </span>}
                            </div>}
                        </div>
                        {currentQuestion ? <div className="flex max-h-[70%] min-h-44 shrink-0 flex-col gap-2 rounded-2xl border p-3"
                            style={{ borderColor: theme.node.stroke, background: theme.canvas.background }}>
                            <div className="flex items-center justify-between gap-2" style={{ color: theme.node.muted }}>
                                <span role="status" className="tabular-nums">待确认 · 第 {step + 1} / {questions.length} 题</span>
                                {jobActive ? <span>生成中，已暂停</span> : !assetReady ? <span>{quick ? "请先添加素材" : "请连接素材"}</span> :
                                    <Button type="button" variant="ghost" size="xs" disabled={locked} onClick={() => setFreeChat(true)}>自由对话</Button>}
                            </div>
                            <div key={step} className="thin-scrollbar min-h-0 space-y-2 overflow-y-auto overscroll-contain p-1">
                                <fieldset disabled={locked} className="min-w-0 space-y-1">
                                    <legend ref={questionTitle} tabIndex={-1} className="mb-2 w-full text-sm font-medium leading-relaxed outline-none [overflow-wrap:anywhere]">{currentQuestion.question}</legend>
                                    {currentQuestion.options.map((option, i) => {
                                        const selected = answer?.option === option;
                                        return <Button key={i} type="button" variant="ghost" size="sm" aria-pressed={selected}
                                            className="h-auto w-full justify-start gap-2 px-2 py-2 text-left font-normal whitespace-normal"
                                            style={{ background: selected ? theme.toolbar.activeBg : undefined }}
                                            onClick={() => setAnswers({ ...answers, [step]: { ...answer, option: selected ? undefined : option } })}>
                                            <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full border" style={{ borderColor: selected ? theme.node.text : theme.node.muted }}>
                                                {selected && <Check className="size-3" />}
                                            </span>
                                            <span className="min-w-0 [overflow-wrap:anywhere]">{option}</span>
                                        </Button>;
                                    })}
                                </fieldset>
                                <Textarea ref={input} aria-label="本题回答或补充" value={answer?.note ?? ""} readOnly={locked} rows={2}
                                    className="max-h-28 min-h-12 resize-none overflow-y-auto overscroll-contain text-sm"
                                    placeholder={answer?.option ? "补充这个选项的细节（选填）" : "也可以直接输入自己的回答"}
                                    onChange={(event) => setAnswers({ ...answers, [step]: { ...answer, note: event.target.value } })} />
                            </div>
                            <div className="flex items-center justify-end gap-2">
                                {step > 0 && <Button type="button" variant="ghost" size="sm" disabled={locked}
                                    onClick={() => setStep(step - 1)}><ChevronLeft />上一步</Button>}
                                <Button type="button" size="sm" className={`rounded-lg ${primaryAction}`} disabled={locked || !replies[step]}
                                    onClick={() => lastQuestion ? void run("chat") : setStep(step + 1)}>
                                    {lastQuestion ? <><Check />确定并发送</> : <>下一步<ChevronRight /></>}
                                </Button>
                            </div>
                        </div> : <div className="shrink-0 rounded-2xl border p-3 focus-within:ring-1 focus-within:ring-ring" style={{ borderColor: theme.node.stroke, background: theme.canvas.background }}>
                            <p className="mb-2 flex items-center gap-2" style={{ color: theme.node.muted }}>
                                {jobActive ? "视频生成期间，导演操作已暂停" : assetReady ? <>
                                    <Film className="size-3.5" />参考视频
                                    <Images className="ml-2 size-3.5" />{request.image_asset_ids.length} 张商品图
                                </> : quick ? "请在创作设置中添加参考视频和商品图" : "请连接参考视频和商品图"}
                            </p>
                            <Textarea ref={input} aria-label="给导演的消息" value={text} readOnly={locked} rows={3}
                                className="max-h-28 min-h-12 resize-none overflow-y-auto overscroll-contain border-0 bg-transparent px-1 py-1 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
                                placeholder={jobActive ? "生成结束后可以继续修改" : !assetReady ? (quick ? "添加素材后就可以对话" : "连接素材后就可以对话") : sent ? "正在等待导演回复…"
                                    : designing ? "导演正在设计方案…" : quick && preview ? "告诉导演你想怎么改…" : "说说你想怎么拍…"} onChange={(event) => setText(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                        event.preventDefault();
                                        void run("chat");
                                    }
                                }} />
                            <div className="flex flex-wrap items-center justify-between gap-1 pl-1">
                                <span className="text-xs" style={{ color: theme.node.muted }}>{quick && message ? "发送后，导演会按你的要求更新方案" : "Shift + Enter 换行"}</span>
                                {freeChat && !sent && <Button type="button" variant="ghost" size="xs" disabled={locked || !!text.trim()}
                                    onClick={() => setFreeChat(false)}>继续回答</Button>}
                                <Button type="button" size="icon-sm" className="rounded-full" aria-label="发送" title="发送（Enter）" disabled={locked || !message} onClick={() => void run("chat")}><ArrowUp /></Button>
                            </div>
                        </div>}
                    </TabsContent>
                    {!quick && <TabsContent value="plan" className="min-h-40 data-[state=active]:flex flex-col">
                        {analysis.creating && !analysis.running ? <div role="status" className="flex items-center gap-2 py-4"><Spinner />正在保存项目并提交导演分析…</div> :
                        analysis.task && analysis.running && !editing ? <>
                            <AnalysisDetail task={analysis.task} theme={theme} error={analysis.errors[analysis.task.id]} />
                            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setEditing(true)}>修改要求，保留本次分析</Button>
                        </> : <>
                        {analysisNotice}
                        {analysis.running && <Button variant="ghost" size="xs" onClick={() => setEditing(false)}>返回实时分镜</Button>}
                        <div className="thin-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-1 py-3">
                            {originalPlan}
                            {inline ? <>
                                {!preview && <p className="whitespace-pre-wrap break-words leading-5" style={{ color: theme.node.muted }}>
                                    {!assetReady ? "请先连接创作设置、参考视频和商品图。" : creativeBrief || "请在创作设置中填写要求，或与导演对话。"}
                                </p>}
                                {!!message && <p>请先发送或清空对话草稿。</p>}
                            </> : <>
                            <label className="block space-y-1.5 text-sm font-medium">
                                <span>创作要求</span>
                                <Textarea className="max-h-44 min-h-24 overflow-y-auto text-sm leading-relaxed" readOnly={locked || !!draft.edits}
                                    value={draft.brief} placeholder="对话后会整理到这里，也可直接填写。"
                                    onChange={(event) => { const next = { ...draft, brief: event.target.value, edits: undefined, preview: undefined };
                                        setDraft(next);
                                        void save<GeneratorData>(ctx, { director: next }).catch(e => setError(errorMessage(e)));
                                        setNotice(""); }} />
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                                <h3 className="mr-auto text-sm font-medium">{target} {whole ? "全片" : "分镜"}提示词</h3>
                                {preview?.preview_id && <Button type="button" size="xs" variant="ghost" disabled={!!busy} onClick={() => void copy(
                                    preview.segments.map((s, i) => `${whole ? "全片" : `第 ${s.ordinal} 段`}\n\n${prompts[i]}\n\n建议参数\n${JSON.stringify(s.parameters, null, 2)}`).join("\n\n"),
                                    "全部提示词和参数",
                                )}><Copy />复制全部</Button>}
                                {keepPrompts && <Button type="button" size="xs" variant="ghost" disabled={locked || !!message} onClick={() => void run("replan")}>
                                    {busy === "replan" ? "正在重新分镜…" : "重新分镜并替换原稿"}
                                </Button>}
                                <Button type="button" size="xs" variant="ghost" disabled={locked || !draft.brief.trim() || !!message} onClick={() => void run("preview")}>
                                    {busy === "preview" ? <><Spinner />正在分镜…</> : preview ? "重新预览" : `输出 ${target} 提示词`}
                                </Button>
                            </div>
                            {!!message && !sent && <p className="text-xs" style={{ color: theme.node.muted }}>请先发送或清空对话里的草稿和选项。</p>}
                            {!preview && !message && <p className="text-xs" style={{ color: theme.node.muted }}>
                                根据原片整理商品替换、文字清除、字幕、声音和画面约束。
                            </p>}
                            {preview && <p className="text-xs leading-relaxed" style={{ color: theme.node.muted }}>
                                {whole ? "全片一次生成，@视频1 为完整参考视频，@图1 为商品主图。" : "每段单独使用。视频 1 为对应片段，图片 1 为商品主图，段内时间从零开始。"}
                                {draft.restored ? "历史方案需重新预览并核对最新报价。" : preview.estimated_fen == null ? "预览时未定价，可在后台「价格管理」设置后获取报价。" : `${preview.pricing?.saving ? "原价 " + formatFen(preview.pricing.base) + "，会员优惠 " + formatFen(preview.pricing.saving) + "，" : ""}预计费用 ${formatFen(preview.estimated_fen)}，以提交前报价为准。`}
                            </p>}
                            </>}
                            {plan}
                        </div>
                        {actions}
                        </>}
                    </TabsContent>}
                    <TabsContent value="history" className="min-h-48 flex-col gap-2 py-3 text-xs data-[state=active]:flex">
                        <AnalysisHistory ctx={ctx} analysis={analysis} onClose={onClose ?? (() => setTab(planTab))} />
                    </TabsContent>
                    {!inline && <TabsContent value="settings" className="thin-scrollbar min-h-40 overflow-y-auto overscroll-contain px-1 py-3">
                        <DirectorSettings saving={savingSettings} setSaving={setSavingSettings} onSaved={updateModel} onBack={() => {
                            setTab("chat");
                            requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
                        }} />
                    </TabsContent>}
                </Tabs>
                {quick && (generating || (tab === "chat" && (retry || !currentQuestion))) && quick(<>
                    {!generating && !designing && !modelChanged && preview?.estimated_fen != null && !draft.edits && !submitted && <div className="flex items-center justify-between py-2">
                        本次费用<strong className="text-xl tabular-nums">{formatFen(preview.estimated_fen)}</strong>
                    </div>}
                    {actions}
                </>)}
                <div data-canvas-no-zoom className="max-h-24 shrink-0 space-y-1 overflow-y-auto overscroll-contain text-[11px]" style={{ color: theme.node.muted }}>
                    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
                    {notice && <p role="status">{notice}</p>}
                    {!inline && <p>{analysis.running && tab === "plan" ? "分析已交给后台，可随时关闭面板或离开项目。" : busy === "chat" ? "视频分析可能需要几分钟。关闭对话会中断接收，已提交的分析可能仍在运行。" : retry ? "正在确认上次提交，请到提示词页重试，不会重复扣费。" : submitted ? "保持网页打开，成片就绪时会播放提示音。" : "导演对话和预览免费，确认生成后将提交提示词、参考视频和全部商品图。"}</p>}
                </div>
        </>
    );
    if (inline) return (
        <div data-canvas-shortcuts-ignore data-canvas-no-zoom className="flex min-h-0 flex-1 flex-col gap-1"
            onKeyDown={event => event.stopPropagation()}>
            <NodeEditor title="提示词审核" theme={theme} locked={savingSettings || busy === "submit"}>
                {content}
            </NodeEditor>
        </div>
    );
    if (mobile && onClose) return (
        <NodeEditor title={ctx.node.title} theme={theme} locked={savingSettings || busy === "submit"} onClose={onClose}>
            {content}
        </NodeEditor>
    );
    return (
        <PopoverContent aria-label="导演 Agent 对话" data-canvas-shortcuts-ignore data-canvas-no-zoom
            side="right" sideOffset={14} collisionPadding={12} sticky="always" updatePositionStrategy="always"
            className="flex flex-col overflow-hidden rounded-[20px] p-0 shadow-lg max-lg:max-h-[calc(100dvh-24px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] data-[side=right]:translate-x-[min(0px,calc(var(--radix-popover-content-available-width)-100%))] data-[side=left]:translate-x-[max(0px,calc(100%-var(--radix-popover-content-available-width)))]"
            style={{
                width: "min(664px, 100vw - 24px, max(352px, var(--radix-popover-content-available-width, 352px)))",
                height: "min(790px, 100dvh - 24px)", background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text,
            }}
            onOpenAutoFocus={(event) => {
                if (initialTab === "plan") return;
                event.preventDefault();
                (questionTitle.current ?? input.current)?.focus({ preventScroll: true });
            }}
            onEscapeKeyDown={(event) => { if (savingSettings || busy === "submit" || event.isComposing) event.preventDefault(); }}
            onInteractOutside={(event) => {
                const target = event.target;
                if (savingSettings || busy === "chat" || busy === "submit" || (target instanceof Element && target.closest("[data-node-id]")?.getAttribute("data-node-id") === ctx.node.id)) event.preventDefault();
            }}
            onKeyDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}>
            <div className="flex min-h-0 flex-1 flex-col gap-2 p-4 text-xs">
                {content}
            </div>
        </PopoverContent>
    );
}
