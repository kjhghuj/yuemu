import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, PanelsTopLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { CanvasPluginHost } from "@infinite-canvas/plugin-sdk";
import CanvasPage from "@workbench/pages/canvas/project";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { canvasNeighbors } from "@workbench/lib/canvas/graph-index";
import { buildNodeContext } from "@workbench/lib/canvas/plugin-node-context";
import { setPluginCanvas } from "@workbench/lib/plugins/runtime";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { inQuickGroup, quickFlows } from "canvas-plugin-yumu-ecommerce/lib/quick";
import { recordId, type RecordItem } from "canvas-plugin-yumu-ecommerce/lib/video-history";
import { read, usesDirector, type GeneratorData } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { DirectPreview } from "canvas-plugin-yumu-ecommerce/components/direct-preview";
import { QuickView } from "canvas-plugin-yumu-ecommerce/components/node-frame";
import { referenceVideo, productImages, generator, review } from "canvas-plugin-yumu-ecommerce/nodes/index";
import { useReuseOutput } from "../../hooks/use-reuse-output";
import { useCompactLayout } from "../../hooks/use-compact-layout";
import { useVideoProjects } from "../../hooks/use-video-projects";
import { HistoryPreview, HistoryRail } from "./history";
import { ErrorView, LoadingView, StateView } from "../../components/state-views";

export function NewQuickProject() {
    const hydrated = useCanvasStore(s => s.hydrated);
    const error = useCanvasStore(s => s.loadError);
    const { scope, create } = useVideoProjects();
    const started = useRef(false);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!hydrated || error || !scope || scope.signal.aborted || started.current) return;
        started.current = true;
        void create("quick", true).then(id => {
            if (!id && !scope.signal.aborted) setFailed(true);
        });
    }, [hydrated, error, scope, create]);
    if (error) return <ErrorView message="暂时无法读取创作项目" onRetry={() => void useCanvasStore.getState().load()} />;
    if (failed) return <StateView>
        <p role="alert">新项目未能保存，请先到「我的项目」检查是否已创建。</p>
        <Button asChild variant="outline"><Link to="/canvas">返回我的项目</Link></Button>
    </StateView>;
    return <LoadingView label="正在新建项目…" />;
}

export default function QuickPage() {
    const error = useCanvasStore(s => s.loadError);
    if (error) return <ErrorView message="暂时无法读取创作项目" onRetry={() => void useCanvasStore.getState().load()} />;
    return <CanvasPage Editor={Studio} />;
}

const sections = ["创作设置", "AI 导演", "历史成片"] as const;

function Studio({ session }: { session: CanvasSession }) {
    const navigate = useNavigate();
    const [params, setParams] = useSearchParams();
    const { reuse, copying } = useReuseOutput();
    const [selected, select] = useState<RecordItem>();
    const selectedId = selected && recordId(selected);
    const [section, setSection] = useState<typeof sections[number]>("创作设置");
    const compact = useCompactLayout();
    const studio = useRef<HTMLDivElement>(null);
    const directorButton = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
        studio.current?.querySelectorAll<HTMLMediaElement>("video, audio").forEach(media => {
            if (!media.getClientRects().length) media.pause();
        });
    }, [compact, section, selectedId]);
    const [actions, setActions] = useState<HTMLDivElement | null>(null);
    const { nodes, connections } = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const theme = canvasThemes[useThemeStore(s => s.theme)];
    const host = useMemo<CanvasPluginHost>(() => ({
        canvas: session,
        isGenerating: () => false, isExpanded: () => false,
        setExpanded() {}, openPanel() {}, closePanel() {},
        getUpstream: id => canvasNeighbors(session.getSnapshot(), id, "upstream", "connection"),
        getDownstream: id => canvasNeighbors(session.getSnapshot(), id, "downstream", "connection"),
    }), [session]);
    useLayoutEffect(() => {
        setPluginCanvas(session);
        return () => setPluginCanvas(null);
    }, [session]);
    const canvas = "/canvas/" + encodeURIComponent(session.projectId);
    const groups = quickFlows(nodes, connections);
    const flow = groups.length === 1 ? groups[0] : groups.find(item => item.review.id === params.get("group"));
    const runId = read<GeneratorData>(flow?.settings).runId;
    const lastRun = useRef({ group: flow?.review.id, runId });
    useLayoutEffect(() => {
        if (compact && runId && lastRun.current.group === flow?.review.id && lastRun.current.runId !== runId) {
            setSection("AI 导演");
            directorButton.current?.focus();
        }
        lastRun.current = { group: flow?.review.id, runId };
    }, [compact, flow?.review.id, runId]);
    const chooseGroup = (group: string) => {
        select(undefined);
        setParams({ group }, { replace: true });
    };
    if (!flow) return <section className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-3 p-6">
        {groups.length ? <>
            <h1 className="text-xl font-semibold">选择要编辑的创作组</h1>
            {groups.map(({ review, settings }, index) => (
                <Button key={review.id} variant="outline" className="h-12 justify-start" onClick={() => chooseGroup(review.id)}>
                    创作组 {index + 1}
                    <span className="truncate text-muted-foreground">{read<GeneratorData>(settings).brief || "未填写创作要求"}</span>
                </Button>
            ))}
        </> : <p>创作组连线不完整或共用了素材节点，请在专业画布中调整。</p>}
        <Button asChild variant="ghost"><Link to={canvas}>返回专业画布</Link></Button>
    </section>;
    const groupId = flow.review.id;
    const director = usesDirector(flow.settings, flow.review);
    async function openCanvas() {
        try {
            await session.flush();
            if (!session.signal.aborted) navigate(groups.length === 1 ? canvas : canvas + "?" + new URLSearchParams({ group: groupId }));
        } catch { toast.error("项目保存失败，请重试。"); }
    }
    const context = (node: typeof nodes[number]) => buildNodeContext(host, node, theme, 1);
    const Video = referenceVideo.Content!;
    const Products = productImages.Content!;
    const Settings = generator.Content!;
    const Director = review.Content!;
    const footer = <div hidden={!!selected || (compact && section !== (director ? "AI 导演" : "创作设置"))} ref={setActions}
        className="max-h-[40dvh] shrink-0 overflow-y-auto bg-background px-4 pb-3 empty:hidden lg:px-5 lg:pb-4 xl:px-6 [&_button]:h-11 [&_button]:w-full [&_button]:text-sm" />;
    return <QuickView.Provider value={buttons => actions ? createPortal(buttons, actions) : buttons}>
        <div ref={studio} inert={copying} aria-busy={copying} className="grid h-full grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] border-t max-lg:[&_textarea]:text-base lg:grid-cols-[clamp(320px,25vw,395px)_minmax(0,1fr)_clamp(240px,21vw,360px)] lg:grid-rows-[minmax(0,1fr)]">
            <nav aria-label="快速创作" className="grid grid-cols-3 border-b lg:hidden">
                {sections.map(name => <Button key={name} variant="ghost" ref={name === "AI 导演" ? directorButton : undefined}
                    aria-pressed={(selected ? "历史成片" : section) === name}
                    className="h-11 rounded-none border-b-2 border-transparent text-muted-foreground aria-pressed:border-brand aria-pressed:text-brand"
                    onClick={() => { select(undefined); setSection(name); }}>{name === "AI 导演" && !director && runId ? "成片预览" : name}</Button>)}
            </nav>
            <aside className="contents lg:flex lg:min-h-0 lg:flex-col lg:border-r">
                <div className={`flex min-h-0 flex-1 flex-col ${selected || section !== "创作设置" ? "max-lg:hidden" : ""}`}>
                    <div className="flex shrink-0 items-center justify-between px-4 py-4 lg:px-5 xl:px-6">
                        {groups.length === 1 ? <h1 className="text-lg font-semibold">创作设置</h1> :
                            <select aria-label="切换创作组" className="min-w-0 rounded-md bg-background py-1 text-base font-semibold"
                                value={groupId} onChange={event => chooseGroup(event.target.value)}>
                                {groups.map(({ review }, i) => <option key={review.id} value={review.id}>创作组 {i + 1}</option>)}
                            </select>}
                        <Button size="sm" variant="ghost" onClick={() => void openCanvas()}><PanelsTopLeft />专业画布</Button>
                    </div>
                    <div key={groupId} className="thin-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4 lg:px-5 xl:px-6">
                        {!director && <div><Settings ctx={context(flow.settings)} /></div>}
                        {flow.video && <div className="h-56"><Video ctx={context(flow.video)} /></div>}
                        {flow.images && <div className="sm:[&_.grid-cols-3]:grid-cols-4"><Products ctx={context(flow.images)} /></div>}
                        {director && <div><Settings ctx={context(flow.settings)} /></div>}
                    </div>
                </div>
                {director && !selected && section === "创作设置" && <Button className="mx-4 my-2 h-11 lg:hidden" onClick={() => {
                    setSection("AI 导演");
                    directorButton.current?.focus();
                }}>
                    下一步，进入 AI 导演<ArrowRight />
                </Button>}
                {selected && <Button className="mx-5 my-4 max-lg:hidden" variant="outline" onClick={() => select(undefined)}>返回当前创作</Button>}
                {!compact && footer}
            </aside>
            <div className={`flex min-h-0 min-w-0 flex-col p-3 lg:p-5 xl:p-7 ${!selected && section !== "AI 导演" ? "max-lg:hidden" : ""}`} style={{ background: theme.canvas.background }}>
                <div inert={!!selected} className={selected ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
                    {!director && runId
                        ? !selected && (!compact || section === "AI 导演") && <DirectPreview key={runId} run={{ projectId: session.projectId, nodeId: flow.settings.id, taskId: runId }} />
                        : <Director key={groupId} ctx={context(flow.review)} />}
                </div>
                {selected && <HistoryPreview reuse={reuse} copying={copying} key={selectedId} item={selected} back={() => {
                    setSection("历史成片");
                    select(undefined);
                }} />}
            </div>
            {compact && footer}
            <div className={selected || section !== "历史成片" ? "hidden lg:contents" : "contents"}>
                <HistoryRail key={groupId} project={session.projectId} selected={selectedId} select={select}
                    inGroup={groups.length > 1 ? inQuickGroup(flow, host.getDownstream(groupId)) : undefined} />
            </div>
        </div>
    </QuickView.Provider>;
}
