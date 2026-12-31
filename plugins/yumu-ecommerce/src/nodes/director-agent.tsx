import { Bot, MessageSquare, MoveUpRight } from "lucide-react";
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasNodeContentProps, CanvasNodeDefinition, Position } from "@infinite-canvas/plugin-sdk";
import { AnalysisProgress } from "../components/analysis-progress";
import { consumeReview, matches, useAnalysis } from "../lib/analysis";
import { DirectorConversation, DirectorPopover } from "../components/director-panel";
import { NodeFrame, QuickView } from "../components/node-frame";
import { directorContext, generationInput } from "../lib/generation";
import { useJob } from "../lib/jobs";
import { save, saveNode, errorMessage, read, usesDirector, type GeneratorData } from "../lib/node-data";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { TYPES } from "../lib/types";

function DirectorAgentContent({ ctx }: CanvasNodeContentProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const start = useRef<Position | null>(null);
    const { theme, node } = ctx;
    const quick = useContext(QuickView);
    const request = generationInput(ctx);
    const openPlan = useRef<() => void>(null);
    const { openReview: command, director: session, jobId } = read<GeneratorData>(node);
    const generation = useJob(quick ? jobId : null);
    useEffect(() => {
        if (command && consumeReview(command)) openPlan.current?.();
    }, [command]);
    const { task, running, errors } = useAnalysis(ctx, node.id);
    const [writeError, setWriteError] = useState("");
    const applying = useRef<string | null>(null);
    useEffect(() => {
        if (!task || task.status !== "completed" || !task.result?.preview_id || applying.current === task.id) return;
        const latest = read<GeneratorData>(ctx.getNode(node.id));
        if (latest.analysisId !== task.id || latest.appliedAnalysisId === task.id || !matches(ctx, task)) return;
        applying.current = task.id;
        const { context, brief } = task.source;
        const messages = latest.director?.context === context ? latest.director.messages : [];
        void save<GeneratorData>(ctx, {
            director: { context, messages, brief, preview: task.result },
            appliedAnalysisId: task.id,
        }, ctx.scope.signal).then(() => setWriteError("")).catch(error => {
            applying.current = null;
            if (!ctx.scope.signal.aborted) setWriteError(errorMessage(error));
        });
    }, [task, node.id, ctx]);
    if (node.type === TYPES.review) {
        const settings = ctx.getUpstream().find(n => n.type === TYPES.generator);
        const creation = read<GeneratorData>(settings);
        if (settings && !usesDirector(settings, node)) {
            if (creation.directorKind || creation.story || creation.storyTask) return (
                <NodeFrame ctx={ctx} icon={<Bot className="size-4" />} label="导演分镜">
                    <div className="thin-scrollbar min-h-0 space-y-3 overflow-auto">
                        <p>在创作设置中编辑分镜并确认生成。</p>
                        {creation.storyTask && <p>导演正在分镜…</p>}
                        {creation.story?.shots.map((s, i) => <p key={i} className="whitespace-pre-wrap">
                            <strong>{s.start_ms / 1000}～{s.end_ms / 1000} 秒</strong> {s.direction}
                        </p>)}
                    </div>
                </NodeFrame>
            );
            return <NodeFrame ctx={ctx} icon={<Bot className="size-4" />} label="AI 导演">
                <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center leading-relaxed">
                    <p style={{ color: theme.node.muted }}>当前为直接生成模式。可在创作设置中选择导演。</p>
                    <Button variant="ghost" disabled={!!creation.pendingRunId}
                        onClick={() => void saveNode<GeneratorData>(ctx, settings.id, { directorKind: "original" }).catch(e => setWriteError(errorMessage(e)))}>启用原创导演</Button>
                    {writeError && <p role="alert" className="text-destructive">{writeError}</p>}
                </div>
            </NodeFrame>;
        }
        const context = directorContext(request);
        const conversation = <>
            {writeError && <p role="alert" className="text-destructive">{writeError}</p>}
            <DirectorConversation key={context} ctx={ctx} request={request} context={context}
                initialTab={quick ? "chat" : "plan"} openPlan={openPlan} generation={quick && jobId ? generation : undefined} />
        </>;
        if (quick) return <section className="flex h-full min-h-0 flex-col text-sm">{conversation}</section>;
        return (
            <NodeFrame ctx={ctx} icon={<Bot className="size-4" />} label={node.title}
                status={<span>{request.resolution} · {request.ratio}</span>}>
                {conversation}
            </NodeFrame>
        );
    }
    const current = session?.context === directorContext(request) ? session : undefined;
    const ready = request.video_asset_id && request.image_asset_ids.length;
    return (
        <DirectorPopover ctx={ctx} openPlan={openPlan}>
            <button type="button" aria-label={`打开${node.title}对话`}
                className="group/agent flex h-full w-full cursor-pointer flex-col gap-2 overflow-hidden rounded-[inherit] p-3 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset"
                style={{ color: theme.node.text }}
                onPointerDown={() => { start.current = node.position; }}
                onClick={(event) => {
                    // 画布拖动结束也会触发 click，只有原地单击才切换对话。
                    const end = ctx.getNode(node.id)?.position;
                    if (event.detail && start.current && (end?.x !== start.current.x || end?.y !== start.current.y)) event.preventDefault();
                }}>
                <span className="flex w-full items-center gap-2 text-sm font-medium">
                    <Bot className="size-4 shrink-0" /><span className="truncate">{node.title}</span>
                    <MoveUpRight className="ml-auto size-4 shrink-0 opacity-60 group-hover/agent:opacity-100" />
                </span>
                {task && (running || task.status !== "completed") ?
                    <AnalysisProgress task={task} compact theme={theme} error={errors[task.id]} /> :
                <span className="flex min-h-0 w-full flex-1 overflow-y-auto gap-2 rounded-xl px-3" style={{ background: theme.node.panel }}>
                    <MessageSquare className="size-4 shrink-0" />
                    <span className="whitespace-pre-wrap break-all leading-5">{(session?.restored && !current ? session.edits?.join("\n") : current?.edits?.join("\n")) || current?.preview?.segments.map(s => s.prompt || s.issue).join("\n") || current?.messages.at(-1)?.text || "点击与导演对话或审核提示词"}</span>
                </span>}
                <span className="truncate" style={{ color: theme.node.muted }}>
                    {writeError || (session?.restored && !current ? "请补齐素材并核对设置，原稿已保留" : running ? "查看实时分镜" : current?.preview?.video_mode === "happywan" ? "已预览全片方案" : current?.preview ? `已预览 ${current.preview.segments.length} 段分镜` : ready ? `参考视频 · ${request.image_asset_ids.length} 张商品图` : "请连接参考视频和商品图")}
                </span>
            </button>
        </DirectorPopover>
    );
}

export const directorAgent: CanvasNodeDefinition = {
    type: TYPES.directorAgent,
    title: "导演 Agent",
    icon: <Bot className="size-4" />,
    description: "接入参考视频和商品图，与导演对话、确认提示词并提交生成",
    defaultSize: { width: 304, height: 152 },
    hidePanel: true,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: DirectorAgentContent,
};
