import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, Clapperboard, Clock3 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import type { DirectorTask } from "@infinite-canvas/yumu-client";
import { active } from "../lib/analysis";
import { formatDuration } from "../lib/media";

type Props = { task: DirectorTask; theme: CanvasTheme; error?: string };
const fullStages = ["素材准备", "画面分析", "分镜创作", "校验"];
const index = { prepare: 0, window: 1, outline: 1, draft: 2, voice: 2, validate: 3 };
const label = { prepare: "正在准备素材", window: "正在分析画面", outline: "正在规划剪点",
    draft: "正在撰写分镜", voice: "正在核对口播", validate: "正在校验方案" };

export function AnalysisProgress({ task, theme, error, compact }: Props & { compact?: boolean }) {
    const [now, setNow] = useState(Date.now);
    const glow = useRef<HTMLSpanElement>(null);
    const running = active(task);
    const stages = task.single_pass ? ["素材准备", "画面与分镜", "校验"] : fullStages;
    const step = index[task.stage];
    const current = task.status === "completed" ? stages.length : task.single_pass && step > 1 ? step - 1 : step;
    const title = error ? "正在恢复连接" : task.status === "queued" ? "等待导演接收" :
        task.status === "completed" ? "分镜已就绪" : task.status === "review" ? "回执待核对" :
        task.status === "failed" ? "分析未完成" : label[task.stage];
    useEffect(() => {
        if (!running) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [running]);
    useEffect(() => {
        if (!running || error || !glow.current) return;
        const animation = glow.current.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(100%)" }],
            { duration: 1800, iterations: Infinity, easing: "ease-in-out" });
        return () => animation.cancel();
    }, [current, running, error]);
    const elapsed = Math.max(0, (task.finished_at ? Date.parse(task.finished_at) : now) - Date.parse(task.created_at));
    return <span className="flex w-full min-w-0 flex-col gap-2 py-1 text-xs">
        <span className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 font-medium" role="status">
                <Clapperboard className="text-brand-ink size-3.5 shrink-0" /><span className="truncate">{title}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1 tabular-nums" style={{ color: theme.node.muted }}>
                <Clock3 className="size-3" />已用 {formatDuration(elapsed)}
            </span>
        </span>
        <span role="progressbar" aria-label="导演分析" aria-valuetext={title} aria-valuemin={0} aria-valuemax={stages.length}
            aria-valuenow={current} className="grid grid-flow-col auto-cols-fr gap-1.5">
            {stages.map((name, i) => <span key={name} className="flex flex-col gap-1.5">
                <span className="relative h-1 overflow-hidden rounded-full" style={{ background: theme.node.stroke }}>
                    {i < current && <span className="bg-brand-ink absolute inset-0" />}
                    {i === current && <span className="bg-brand-ink/35 absolute inset-0">
                        <span ref={glow} className="via-brand-ink absolute inset-0 bg-gradient-to-r from-transparent to-transparent motion-reduce:hidden" />
                    </span>}
                </span>
                {!compact && <span className={i === current ? "text-brand-ink font-medium" : ""} style={i === current ? undefined : { color: theme.node.muted }}>{name}</span>}
            </span>)}
        </span>
    </span>;
}

function timestamp(ms?: number) {
    if (ms == null) return "…";
    const minutes = Math.floor(ms / 60000);
    const seconds = ((ms % 60000) / 1000).toFixed(3).replace(/\.?0+$/, "");
    return String(minutes).padStart(2, "0") + ":" + (ms % 60000 < 10000 ? "0" : "") + seconds;
}

export function AnalysisDetail({ task, theme, error }: Props) {
    const scroller = useRef<HTMLDivElement>(null);
    const [following, follow] = useState(true);
    useLayoutEffect(() => {
        const el = scroller.current;
        if (following && el) el.scrollTop = el.scrollHeight;
    }, [following, task.version]);
    const parts = Object.values(task.parts).sort((a, b) => a.ordinal - b.ordinal);
    const windows = parts.filter(p => p.stage === "window");
    const drafts = parts.filter(p => p.stage === "draft");
    return <div className="flex min-h-0 flex-1 flex-col gap-2 px-1 py-3">
        <AnalysisProgress task={task} theme={theme} error={error} />
        <div ref={scroller} className="thin-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain break-words text-sm leading-relaxed"
            onScroll={e => { const el = e.currentTarget; follow(Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight); }}>
            {active(task) && !windows.length && !drafts.length && <p className="py-3" style={{ color: theme.node.muted }}>{task.status === "queued" ?
                "已在后台排队，关闭面板后仍会继续。" : "正在检查参考视频与商品图…"}</p>}
            {windows.map(p => <div key={p.ordinal} className="space-y-1.5 rounded-xl p-3" style={{ background: theme.node.fill }}>
                <p className="text-xs font-medium" style={{ color: theme.node.muted }}>画面摘要{windows.length > 1 && " · " + p.ordinal}</p>
                <p>{p.summary || (p.complete ? "已完成画面复核" : active(task) ? "等待导演返回画面描述…" : "未收到完整画面描述")}</p>
                {!drafts.length && p.shots?.map((shot, i) => shot.summary && <p key={i} className="text-xs">
                    <span className="mr-2 tabular-nums" style={{ color: theme.node.muted }}>{timestamp(shot.start_ms)}</span>{shot.summary}
                </p>)}
            </div>)}
            {drafts.map(p => <div key={p.ordinal + "/" + p.attempt} className="space-y-2">
                {task.single_pass && p.summary && <p className="text-xs" style={{ color: theme.node.muted }}>{p.summary}</p>}
                {(task.result?.video_mode === "wan3" || drafts.length > 1 || p.attempt > 1) &&
                    <p className="text-xs" style={{ color: theme.node.muted }}>第 {p.ordinal} 段 · 段内时间{p.attempt > 1 && " · 正在修订"}</p>}
                {p.shots?.map((shot, i) => {
                    const writing = !p.complete && i === (p.shots?.length ?? 0) - 1 && active(task) && !error;
                    return <article key={i} className="space-y-1.5 border-t pt-3 pb-1" style={{ borderColor: theme.node.stroke }}>
                        <header className="flex items-center justify-between text-xs">
                            <b className="font-medium">镜头 {String(i + 1).padStart(2, "0")}</b>
                            <span className="tabular-nums" style={{ color: theme.node.muted }}>{timestamp(shot.start_ms)} – {timestamp(shot.end_ms)}</span>
                        </header>
                        <p className="whitespace-pre-wrap">{shot.direction}{shot.replacement && "\n" + shot.replacement}
                            {writing && <span className="bg-brand-ink ml-1 inline-block h-3.5 w-0.5 align-middle motion-safe:animate-pulse" />}
                        </p>
                    </article>;
                })}
            </div>)}
        </div>
        {!following && <Button size="xs" variant="ghost" className="self-center" onClick={() => follow(true)}><ArrowDown />回到最新内容</Button>}
        <p className="text-xs" style={{ color: theme.node.muted }}>{error || task.message || "草稿仅供预览。收起面板后，导演会继续分析。"}</p>
    </div>;
}
