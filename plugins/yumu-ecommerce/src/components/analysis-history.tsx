import { QuickView } from "./node-frame";
import { useContext, useState } from "react";
import { Layers, RotateCw } from "lucide-react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { useAnalysis } from "../lib/analysis";
import { errorMessage } from "../lib/node-data";
import { failedShots, restoreAnalysis } from "../lib/restore-analysis";
import { AnalysisDetail } from "./analysis-progress";

const labels = { queued: "排队中", running: "分析中", completed: "可审核", failed: "失败", review: "待核查" };

export function AnalysisHistory({ ctx, analysis, onClose }: {
    ctx: CanvasNodeContext; analysis: ReturnType<typeof useAnalysis>; onClose: () => void;
}) {
    const quick = useContext(QuickView);
    const [selection, select] = useState("");
    const [confirm, setConfirm] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const { tasks, errors } = analysis;
    const task = tasks.find(t => t.id === selection) ?? tasks[0];
    const { theme } = ctx;
    async function run(restore: boolean) {
        setBusy(true);
        setError("");
        try {
            if (restore) {
                await restoreAnalysis(ctx, task);
                onClose();
            } else {
                await analysis.resume(task);
            }
        } catch (e) {
            setError(errorMessage(e));
            void analysis.reload();
        } finally {
            setConfirm("");
            setBusy(false);
        }
    }
    return <>
        {errors.history && <p role="alert">{errors.history}<Button size="xs" variant="ghost" onClick={analysis.reload}><RotateCw />刷新</Button></p>}
        {!task ? <p className="py-4">{analysis.loading ? "正在读取分析记录…" : "暂无分析记录"}</p> : <>
            <select aria-label="选择分析版本" className="w-full shrink-0 rounded-md border p-2 text-sm" value={task.id} disabled={busy}
                style={{ background: theme.node.panel, borderColor: theme.node.stroke }}
                onChange={e => { select(e.target.value); setConfirm(""); setError(""); }}>
                {tasks.map((item, i) => <option key={item.id} value={item.id}>
                    第 {tasks.length - i} 版 · {new Date(item.created_at).toLocaleString()} · {labels[item.status]}
                </option>)}
            </select>
            <p className="line-clamp-2 shrink-0 break-all" title={task.source.brief}>{task.source.brief}</p>
            <p style={{ color: theme.node.muted }}>{task.result?.segments[0]?.parameters.model || task.request.video_choice || "平台默认"} · {task.request.resolution} · {task.request.ratio} · {task.request.image_asset_ids.length} 张商品图</p>
            {task.status === "completed" && task.result ? <>
                <div className="thin-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain">
                    {task.result.segments.map(segment => <article key={segment.ordinal} className="space-y-1 border-t py-2" style={{ borderColor: theme.node.stroke }}>
                        <h4 className="font-medium">第 {segment.ordinal} 段 · {segment.start_ms / 1000} – {segment.end_ms / 1000} 秒</h4>
                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{segment.prompt}</p>
                    </article>)}
                </div>
                {!quick && <><p style={{ color: theme.node.muted }}>保留当前画布。新组需核对素材、重新预览并确认最新报价。</p>
                <Button size="sm" disabled={busy} onClick={() => void run(true)}><Layers />恢复为新节点组</Button></>}
            </> : <AnalysisDetail key={task.id} task={task} theme={theme} error={errors[task.id]} />}
            {!quick && !!failedShots(task).length && <>
                <p style={{ color: theme.node.muted }}>分镜写入新组的创作要求，可修改后重新预览。原组不变。</p>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(true)}><Layers />恢复为可编辑草稿</Button>
            </>}
            {task.status === "review" && (confirm === task.id ? <>
                <p>上次请求可能已被渠道受理，重做可能再次产生渠道成本。请先核对渠道记录。</p>
                <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm("")}>取消</Button>
                    <Button size="sm" disabled={busy} onClick={() => void run(false)}>已核对，确认重做</Button>
                </div>
            </> : <Button size="sm" variant="ghost" onClick={() => setConfirm(task.id)}><RotateCw />重做回执不明的步骤</Button>)}
            {error && <p role="alert" className="text-destructive">{error}</p>}
        </>}
    </>;
}
