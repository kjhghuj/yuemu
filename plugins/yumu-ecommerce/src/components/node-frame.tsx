import { formatDuration } from "../lib/media";
import { Maximize2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { CanvasNodeContext, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import type { VideoJob } from "@infinite-canvas/yumu-client";
import { JOB_STAGES } from "@infinite-canvas/yumu-client";
import { Spinner } from "./asset-picker";

export const QuickView = createContext<null | ((actions: ReactNode) => ReactNode)>(null);

type FrameProps = { ctx: CanvasNodeContext; icon: ReactNode; label: string; status?: ReactNode; children: ReactNode };

/** 品牌按钮只用于「生成」：纯色蓝紫配白字；电光渐变留给进度条与品牌标识，上面不放文字。按钮不可用时保持控件默认的置灰外观。 */
export const primaryAction = "enabled:bg-brand enabled:text-on-brand enabled:hover:bg-brand/90";

/** 节点统一外观：顶部标题栏用于拖动节点与提示状态，内容区的操作不触发节点拖动。 */
export function NodeFrame({ ctx, icon, label, status, children }: FrameProps) {
    const { theme } = ctx;
    if (useContext(QuickView)) return (
        <section className="flex h-full min-h-0 flex-col gap-2 text-sm">
            {label !== "创作设置" && <div className="flex items-center justify-between gap-2">
                <h2 className="shrink-0 font-semibold">{label}</h2>
                <span className="truncate text-xs text-muted-foreground">{status}</span>
            </div>}
            {children}
        </section>
    );
    return (
        <div className="flex h-full w-full flex-col overflow-hidden rounded-[inherit] text-xs" style={{ color: theme.node.text }}>
            <div className="flex h-10 shrink-0 cursor-move items-center gap-2 pl-3 pr-2" title="拖动移动节点">
                <span className="grid size-5 shrink-0 place-items-center" style={{ color: theme.node.muted }}>{icon}</span>
                <span className="font-medium">{label}</span>
                <span className="ml-auto flex min-w-0 items-center gap-1 text-[11px]" style={{ color: theme.node.muted }}
                    onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>{status}</span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3" onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
                {children}
            </div>
        </div>
    );
}

/** 草稿和提交状态由调用方持有，切换编辑区域不重新初始化任务。 */
export function NodeEditor({ title, theme, locked, children, onClose }: {
    title: string; theme: CanvasTheme; locked: boolean; children: ReactNode; onClose?: () => void;
}) {
    const quick = useContext(QuickView);
    const [open, setOpen] = useState(!!onClose);
    const [view, setView] = useState<{ top: number; height: number }>();
    useLayoutEffect(() => {
        const viewport = window.visualViewport;
        if (!open || !viewport) return;
        const update = () => setView({ top: viewport.offsetTop + viewport.height / 2, height: viewport.height });
        update();
        viewport.addEventListener("resize", update);
        viewport.addEventListener("scroll", update);
        return () => {
            viewport.removeEventListener("resize", update);
            viewport.removeEventListener("scroll", update);
        };
    }, [open]);
    // 快速创作已有独立编辑区，弹窗会将确认按钮留在遮罩后。
    if (quick && !onClose) return children;
    return <Dialog open={open} onOpenChange={next => {
        if (locked && !next) return;
        if (!next && onClose) onClose();
        else setOpen(next);
    }}>
        {!onClose && <DialogTrigger className="flex shrink-0 items-center justify-center gap-2 rounded-md py-2 hover:bg-black/5 dark:hover:bg-white/10 lg:hidden lg:any-pointer-coarse:flex">
            <Maximize2 className="size-4" />展开{title}
        </DialogTrigger>}
        {open ? <span hidden data-canvas-editor-open /> : children}
        <DialogContent data-canvas-no-zoom data-canvas-shortcuts-ignore aria-describedby={undefined}
            className="flex h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-[calc(100%-2rem-env(safe-area-inset-left)-env(safe-area-inset-right))] flex-col gap-2 overflow-hidden p-4 text-sm sm:max-w-2xl"
            style={{ top: view?.top, maxHeight: view && view.height - 24, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            onContextMenu={event => event.stopPropagation()}
            onInteractOutside={event => event.preventDefault()}
            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
            onEscapeKeyDown={event => { if (event.isComposing || locked) event.preventDefault(); }}>
            <DialogTitle className="shrink-0 pr-10 text-base">{title}</DialogTitle>
            {open && children}
        </DialogContent>
    </Dialog>;
}

/** 进度全部来自后端任务状态：阶段、分段与百分比，前端不做模拟。 */
export function JobProgress({ job, error, theme }: { job?: VideoJob; error?: string; theme: CanvasTheme }) {
    if (job?.status === "review") return (
        <div className="space-y-1 break-words rounded-xl border p-3 leading-relaxed" style={{ borderColor: theme.node.stroke }} role="status">
            <p className="font-medium">等待人工核查</p>
            <p>{job.message}</p>
            <p style={{ color: theme.node.muted }}>请联系管理员在「视频任务」中处理，暂勿重复提交。</p>
            {error && <p className="text-destructive">{error}</p>}
        </div>
    );
    const elapsed = job?.elapsed_seconds;
    const remaining = job?.average_seconds && elapsed != null ? Math.ceil(job.average_seconds - elapsed) : 0;
    const stage = job?.stage ? JOB_STAGES[job.stage] ?? job.stage : "";
    const title = error ? "暂时无法获取任务状态" : !job ? "正在查询任务…" : job.status === "queued" ? "排队中" : stage;
    const note = error ?? job?.message ?? (job ? "生成在后台进行，可以离开页面，稍后在历史作品中查看。" : " ");
    return (
        <div className="flex flex-col gap-2 rounded-xl border p-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel }} role="status">
            <div className="flex items-center gap-2">
                {error ? null : <Spinner />}
                <span className="font-medium">{title}</span>
                {job?.current_segment && (job.total_segments ?? 0) > 1 ? <span className="ml-auto shrink-0" style={{ color: theme.node.muted }}>第 {job.current_segment} / {job.total_segments} 段</span> : null}
            </div>
            <div className="h-1.5 overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                <div className="h-full rounded-full bg-gradient-to-r from-brand to-electric transition-[width] duration-500 ease-linear" style={{ width: `${Math.min(100, Math.max(0, job?.progress ?? 0))}%` }} />
            </div>
            {elapsed != null && <div className="flex justify-between tabular-nums" style={{ color: theme.node.muted }}>
                <span>已用 {formatDuration(elapsed * 1000)}</span>
                {remaining > 0 && <span>预计剩余 {formatDuration(remaining * 1000)}</span>}
            </div>}
            <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words" style={{ color: error ? "var(--destructive)" : theme.node.muted }}>{note}</span>
                {job ? <span className="shrink-0 tabular-nums" style={{ color: theme.node.muted }}>{Math.min(100, Math.max(0, job.progress))}%</span> : null}
            </div>
        </div>
    );
}
