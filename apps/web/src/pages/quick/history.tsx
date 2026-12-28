import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CopyPlus, ArrowLeft, ChevronRight, Download, Film, LoaderCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { api, formatFen, JOB_ACTIVE, JOB_POLL_MS, mockMode, useAuthStore, type VideoJob, type VideoOutput } from "@infinite-canvas/yumu-client";
import { DedupDialog } from "canvas-plugin-yumu-ecommerce/components/dedup-dialog";
import { isWatchedJob, notifyFinishedJobs, useJob } from "canvas-plugin-yumu-ecommerce/lib/jobs";
import { formatDuration } from "canvas-plugin-yumu-ecommerce/lib/media";
import { downloadOutput, expiryOf, useOutputUrl } from "canvas-plugin-yumu-ecommerce/lib/outputs";
import { errorMessage } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { useCompactLayout } from "../../hooks/use-compact-layout";

export type RecordItem = VideoOutput | VideoJob;
const day = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });
const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
const labels = { queued: "排队中", generating: "生成中", failed: "生成失败", closed: "已关闭", review: "核账中", completed: "已完成" };

// 已提交并跟踪的任务沿用结果节点订阅，历史中的其他活跃任务共用一次查询。
function batchJob(item: RecordItem): item is VideoJob {
    return !mockMode && "status" in item && JOB_ACTIVE.includes(item.status) && !isWatchedJob(item.job_id);
}

function JobStatus({ task, detail = false }: { task: VideoJob; detail?: boolean }) {
    const { job, error } = useJob(JOB_ACTIVE.includes(task.status) && !batchJob(task) ? task.job_id : null);
    const current = job ?? task;
    return <div className="flex flex-col items-center gap-2 px-2 text-center text-sm">
        {JOB_ACTIVE.includes(current.status) && <LoaderCircle className="size-5 animate-spin" />}
        <span>{labels[current.status]}{current.status === "generating" && " · " + current.progress + "%"}</span>
        {detail && <>
            <p>{error || current.message}</p>
            {current.status === "review" && <p>渠道结果正在核查，请勿重复提交。</p>}
            {!!current.frozen_fen && <p>冻结金额 {formatFen(current.frozen_fen)}</p>}
        </>}
    </div>;
}

export function HistoryRail({ project, selected, select }: {
    project: string; selected?: string; select: (row: RecordItem | undefined) => void;
}) {
    const owner = useAuthStore(s => s.user?.id);
    const origin = useRef<HTMLButtonElement>(null);
    const refreshButton = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
        if (selected || !origin.current) return;
        const target = origin.current.isConnected ? origin.current : refreshButton.current;
        if (target?.getClientRects().length) target.focus();
        origin.current = null;
    }, [selected]);
    const [local, setLocal] = useState(false);
    const [rows, setRows] = useState<RecordItem[]>();
    const [failed, setFailed] = useState(false);
    const revision = useRef(0);
    const tracked = useRef(new Set<string>());
    const refresh = useCallback(async () => {
        const id = ++revision.current;
        for (const key of tracked.current) {
            if (isWatchedJob(key)) tracked.current.delete(key);
        }
        try {
            const jobs = await api.listOpenJobs(local ? project : undefined);
            if (revision.current !== id) return;
            const outputs = await api.listOutputs(local ? project : undefined);
            if (revision.current !== id) return;
            const items = new Map<string, RecordItem>();
            for (const item of [...jobs, ...outputs]) {
                if (!local || item.project_id === project) items.set(item.job_id, item);
            }
            const next = [...items.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
            const finished: Pick<VideoJob, "status" | "message">[] = [];
            for (const row of next) {
                if (!tracked.current.has(row.job_id)) continue;
                if (!("status" in row)) finished.push({ status: "completed", message: null });
                else if (!JOB_ACTIVE.includes(row.status)) finished.push(row);
            }
            tracked.current = new Set(next.filter(batchJob).map(row => row.job_id));
            notifyFinishedJobs(finished);
            setRows(next);
            setFailed(false);
        } catch { if (revision.current === id) setFailed(true); }
    }, [owner, local, project]);
    useEffect(() => {
        tracked.current.clear();
        setRows(undefined);
        setFailed(false);
        void refresh();
        window.addEventListener("yumu:jobs-changed", refresh);
        window.addEventListener("focus", refresh);
        return () => {
            revision.current++;
            window.removeEventListener("yumu:jobs-changed", refresh);
            window.removeEventListener("focus", refresh);
        };
    }, [refresh]);
    useEffect(() => {
        if (rows && selected) select(rows.find(item => item.job_id === selected));
    }, [rows, selected, select]);
    useEffect(() => {
        const snapshot = rows;
        if (!snapshot?.some(batchJob)) return;
        let active = true;
        let timer: number;
        const poll = async () => {
            const id = revision.current;
            try {
                const jobs = await api.listOpenJobs(local ? project : undefined, true);
                if (!active) return;
                if (revision.current === id) {
                    const current = new Map(jobs.map(job => [job.job_id, job]));
                    if (snapshot.some(row => batchJob(row) && !current.has(row.job_id))) {
                        await refresh();
                    } else {
                        setFailed(false);
                        setRows(snapshot.map(row => current.get(row.job_id) ?? row));
                        return;
                    }
                }
            } catch { if (active && revision.current === id) setFailed(true); }
            if (active) timer = window.setTimeout(poll, JOB_POLL_MS);
        };
        timer = window.setTimeout(poll, JOB_POLL_MS);
        return () => { active = false; window.clearTimeout(timer); };
    }, [rows, local, project, refresh]);
    const today = day.format(new Date());
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    return <aside className="thin-scrollbar overflow-y-auto border-l px-4 pb-6 xl:px-6">
        <div className="sticky top-0 z-10 space-y-4 bg-background pt-5 pb-3">
            <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">历史成片</h2>
                <Button ref={refreshButton} variant="ghost" size="icon-sm" aria-label="刷新历史成片" onClick={() => void refresh()}><RefreshCw /></Button>
                <Link className="flex items-center text-xs text-muted-foreground hover:text-foreground" to="/history">查看全部<ChevronRight className="size-4" /></Link>
            </div>
            <div className="grid grid-cols-2 rounded-lg bg-muted p-1">
                {["全部", "当前项目"].map((label, i) => <Button key={label} size="sm" variant="ghost" aria-pressed={local === !!i}
                    className="aria-pressed:bg-background aria-pressed:shadow-xs" onClick={() => setLocal(!!i)}>{label}</Button>)}
            </div>
        </div>
        {failed ? <Button variant="ghost" onClick={() => void refresh()}>读取失败，点击重试</Button>
            : !rows ? <p role="status">正在读取…</p> : !rows.length && <p className="py-16 text-center text-sm text-muted-foreground">生成的作品会出现在这里</p>}
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            {rows?.map((row, index) => {
                const date = day.format(new Date(row.created_at));
                const heading = !index || date !== day.format(new Date(rows[index - 1].created_at));
                const output = "cover_url" in row ? row : null;
                const expired = output && expiryOf(output).expired;
                return <div key={row.job_id} className="contents">
                    {heading && <h3 className="col-span-2 mt-2 text-sm font-semibold">{date === today ? "今天" : date === day.format(yesterday) ? "昨天" : date}</h3>}
                    <button type="button" aria-pressed={selected === row.job_id} className="group scroll-mt-32 text-left" onClick={event => {
                        origin.current = event.currentTarget;
                        select(row);
                    }}>
                        <div className="relative grid aspect-[5/7] place-items-center overflow-hidden rounded-xl bg-muted group-hover:ring-2 group-hover:ring-border group-aria-pressed:ring-2 group-aria-pressed:ring-brand group-aria-pressed:ring-offset-2 group-aria-pressed:ring-offset-background">
                            {"cover_url" in row ? <>
                                {row.cover_url && !expired ? <img loading="lazy" alt="成片预览" src={row.cover_url} className="absolute size-full object-cover" /> : <Film className="text-muted-foreground" />}
                                <span className="absolute right-2 bottom-2 rounded bg-black/65 px-1.5 py-0.5 text-xs text-white">{expired ? "已过期" : formatDuration(row.duration_ms)}</span>
                            </> : <JobStatus task={row} />}
                        </div>
                        <span className="mt-2 block text-xs text-muted-foreground tabular-nums">{time.format(new Date(row.created_at))}</span>
                    </button>
                </div>;
            })}
        </div>
    </aside>;
}

export function HistoryPreview({ item, back, reuse, copying }: {
    item: RecordItem; back: () => void; reuse: (id: string) => Promise<void>; copying: boolean;
}) {
    const compact = useCompactLayout();
    const output = "cover_url" in item ? item : null;
    const expired = output && expiryOf(output).expired;
    const [attempt, retry] = useState(0);
    const url = useOutputUrl(expired ? null : output?.output_id, attempt);
    const [dedup, setDedup] = useState(false);
    const [busy, setBusy] = useState(false);
    return <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <header className="flex items-center gap-3">
            <h2 className="text-lg font-semibold">成片预览</h2>
            <span className="hidden rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground lg:inline">历史成片</span>
            <Button autoFocus={compact} variant="ghost" className="ml-auto" onClick={back}><ArrowLeft />{compact ? "返回列表" : "返回当前创作"}</Button>
        </header>
        <div className="grid min-h-48 flex-1 grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden">
            {"status" in item ? <JobStatus task={item} detail /> : expired ? "成片已过期" : url ?
                <video className="h-full min-h-0 max-w-full rounded-xl object-contain" controls playsInline autoPlay src={url} poster={item.cover_url ?? undefined} /> :
                url === null ? <Button variant="outline" onClick={() => retry(value => value + 1)}><RefreshCw />重新获取播放地址</Button>
                    : <p role="status">正在加载…</p>}
        </div>
        {output && <>
            <p className="text-center text-sm text-muted-foreground">{output.resolution.toUpperCase()} · {output.ratio} · {formatDuration(output.duration_ms)} · {formatFen(output.charged_fen)} · 保留至 {expiryOf(output).date}</p>
            <div className="flex flex-wrap justify-center gap-2">
                <Button variant="outline" disabled={!!expired || busy} onClick={async () => {
                    setBusy(true);
                    try { await downloadOutput(output); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
                }}><Download />下载原片</Button>
                {!mockMode && <Button variant="outline" disabled={!!expired} onClick={() => setDedup(true)}>去重下载</Button>}
                <Button variant="outline" disabled={copying || !output.can_reuse} onClick={() => void reuse(output.output_id)}>
                    <CopyPlus />{!output.can_reuse ? "无完整方案" : copying ? "正在创建草稿…" : "使用同款"}
                </Button>
            </div>
            {dedup && <DedupDialog output={output} onClose={() => setDedup(false)} />}
        </>}
        <p className="mt-3 rounded-xl border bg-background p-5 text-sm text-muted-foreground">AI 导演　{output?.can_reuse ? "使用同款后可在新草稿中修改方案。" : "返回当前创作可继续编辑。"}</p>
    </div>;
}
