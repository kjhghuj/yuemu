import { createPortal } from "react-dom";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PanelsTopLeft } from "lucide-react";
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
import { quickFlow } from "canvas-plugin-yumu-ecommerce/lib/quick";
import { QuickView } from "canvas-plugin-yumu-ecommerce/components/node-frame";
import { referenceVideo, productImages, generator, review } from "canvas-plugin-yumu-ecommerce/nodes/index";
import { useReuseOutput } from "../../hooks/use-reuse-output";
import { HistoryPreview, HistoryRail, type RecordItem } from "./history";
import { ErrorView } from "../../components/state-views";

export default function QuickPage() {
    const error = useCanvasStore(s => s.loadError);
    if (error) return <ErrorView message="暂时无法读取创作项目" onRetry={() => void useCanvasStore.getState().load()} />;
    return <CanvasPage Editor={Studio} />;
}

function Studio({ session }: { session: CanvasSession }) {
    const navigate = useNavigate();
    const { reuse, copying } = useReuseOutput();
    const [selected, select] = useState<RecordItem>();
    const editor = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (selected) editor.current?.querySelectorAll("video, audio").forEach(media => (media as HTMLMediaElement).pause());
    }, [selected]);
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
    const flow = quickFlow(nodes, connections);
    if (!flow) return <div className="grid h-full place-content-center justify-items-center gap-4">
        <p>无法确定唯一的创作流程，请在专业画布中编辑。</p>
        <Button asChild><Link to={canvas}>打开专业画布</Link></Button>
    </div>;
    async function openCanvas() {
        try {
            await session.flush();
            if (!session.signal.aborted) navigate(canvas);
        } catch { toast.error("项目保存失败，请重试。"); }
    }
    const context = (node: typeof nodes[number]) => buildNodeContext(host, node, theme, 1);
    const Video = referenceVideo.Content!;
    const Products = productImages.Content!;
    const Settings = generator.Content!;
    const Director = review.Content!;
    return <QuickView.Provider value={buttons => actions ? createPortal(buttons, actions) : buttons}>
        <div inert={copying} aria-busy={copying} className="grid h-full min-w-[980px] grid-cols-[clamp(320px,25vw,395px)_minmax(0,1fr)_clamp(240px,21vw,360px)] grid-rows-[minmax(0,1fr)] border-t">
            <aside className="flex min-h-0 flex-col border-r">
                <div className="thin-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 xl:px-6">
                    <div className="flex items-center justify-between">
                        <h1 className="text-lg font-semibold">创作设置</h1>
                        <Button size="sm" variant="ghost" onClick={() => void openCanvas()}><PanelsTopLeft />专业画布</Button>
                    </div>
                    <div className="h-56"><Video ctx={context(flow.video)} /></div>
                    <div className="[&_.grid-cols-3]:grid-cols-4"><Products ctx={context(flow.images)} /></div>
                    <div><Settings ctx={context(flow.settings)} /></div>
                </div>
                {selected && <Button className="mx-5 my-4" variant="outline" onClick={() => select(undefined)}>返回当前创作</Button>}
                <div hidden={!!selected} ref={setActions} className="shrink-0 bg-background px-5 pb-4 xl:px-6 [&_button]:h-11 [&_button]:w-full [&_button]:text-sm" />
            </aside>
            <div className="flex min-w-0 flex-col p-5 xl:p-7" style={{ background: theme.canvas.background }}>
                <div ref={editor} inert={!!selected} className={selected ? "hidden" : "min-h-0 flex-1"}>
                    <Director ctx={context(flow.review)} />
                </div>
                {selected && <HistoryPreview reuse={reuse} copying={copying} key={selected.job_id} item={selected} back={() => select(undefined)} />}
            </div>
            <HistoryRail project={session.projectId} selected={selected?.job_id} select={select} />
        </div>
    </QuickView.Provider>;
}
