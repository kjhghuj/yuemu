import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CopyPlus, ArrowLeft, ChevronRight, Download, Film, LoaderCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { formatFen, mockMode } from "@infinite-canvas/yumu-client";
import { DedupDialog } from "canvas-plugin-yumu-ecommerce/components/dedup-dialog";
import { isFinished, recordId, useVideoHistory, type RecordItem } from "canvas-plugin-yumu-ecommerce/lib/video-history";
import { VideoStatus } from "../../components/video-status";
import { formatDuration } from "canvas-plugin-yumu-ecommerce/lib/media";
import { downloadOutput, expiryOf, useOutputUrl } from "canvas-plugin-yumu-ecommerce/lib/outputs";
import { errorMessage } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { useCompactLayout } from "../../hooks/use-compact-layout";

const day = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });
const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });
export function HistoryRail({ project, inGroup, selected, select }: {
    project: string; inGroup?: (row: RecordItem) => boolean;
    selected?: string; select: (row: RecordItem | undefined) => void;
}) {
    const origin = useRef<HTMLButtonElement>(null);
    const refreshButton = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
        if (selected || !origin.current) return;
        const target = origin.current.isConnected ? origin.current : refreshButton.current;
        if (target?.getClientRects().length) target.focus();
        origin.current = null;
    }, [selected]);
    const [local, setLocal] = useState(true);
    const { rows: history, failed, refresh } = useVideoHistory(local ? project : undefined);
    const rows = local && inGroup ? history?.filter(inGroup) : history;
    useEffect(() => {
        if (rows && selected) select(rows.find(item => recordId(item) === selected));
    }, [rows, selected, select]);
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
                {["全部", inGroup ? "当前创作组" : "当前项目"].map((label, i) => <Button key={label} size="sm" variant="ghost" aria-pressed={local === !!i}
                    className="aria-pressed:bg-background aria-pressed:shadow-xs" onClick={() => { select(undefined); setLocal(!!i); }}>{label}</Button>)}
            </div>
        </div>
        {failed ? <Button variant="ghost" onClick={() => void refresh()}>{rows ? "部分记录未更新" : "读取失败"}，点击重试</Button>
            : !rows ? <p role="status">正在读取…</p> : !rows.length && <p className="py-16 text-center text-sm text-muted-foreground">生成的作品会出现在这里</p>}
        <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            {rows?.map((row, index) => {
                const date = day.format(new Date(row.created_at));
                const heading = !index || date !== day.format(new Date(rows[index - 1].created_at));
                const output = isFinished(row) ? row : null;
                const expired = output && expiryOf(output).expired;
                return <div key={recordId(row)} className="contents">
                    {heading && <h3 className="col-span-2 mt-2 text-sm font-semibold">{date === today ? "今天" : date === day.format(yesterday) ? "昨天" : date}</h3>}
                    <button type="button" aria-pressed={selected === recordId(row)} className="group scroll-mt-32 text-left" onClick={event => {
                        origin.current = event.currentTarget;
                        select(row);
                    }}>
                        <div className="relative grid aspect-[5/7] place-items-center overflow-hidden rounded-xl bg-muted group-hover:ring-2 group-hover:ring-border group-aria-pressed:ring-2 group-aria-pressed:ring-brand group-aria-pressed:ring-offset-2 group-aria-pressed:ring-offset-background">
                            {isFinished(row) ? <>
                                {row.cover_url && !expired ? <img loading="lazy" alt="成片预览" src={row.cover_url} className="absolute size-full object-cover" /> : <Film className="text-muted-foreground" />}
                                <span className="absolute right-2 bottom-2 rounded bg-black/65 px-1.5 py-0.5 text-xs text-white">{expired ? "已过期" : formatDuration(row.duration_ms)}</span>
                            </> : <VideoStatus task={row} />}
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
    const output = isFinished(item) ? item : null;
    const director = output && "output_id" in output ? output : null;
    const expired = output && expiryOf(output).expired;
    const [attempt, retry] = useState(0);
    const url = useOutputUrl(expired ? null : output, attempt);
    const [dedup, setDedup] = useState(false);
    const [busy, setBusy] = useState(false);
    return <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <header className="flex items-center gap-3">
            <h2 className="text-lg font-semibold">成片预览</h2>
            <span className="hidden rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground lg:inline">历史成片</span>
            <Button autoFocus={compact} variant="ghost" className="ml-auto" onClick={back}><ArrowLeft />{compact ? "返回列表" : "返回当前创作"}</Button>
        </header>
        <div className="grid min-h-48 flex-1 grid-rows-[minmax(0,1fr)] place-items-center overflow-hidden">
            {!isFinished(item) ? <VideoStatus task={item} detail /> : expired ? "成片已过期" : url ?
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
                {director && !mockMode && <Button variant="outline" disabled={!!expired} onClick={() => setDedup(true)}>去重下载</Button>}
                {director && <Button variant="outline" disabled={copying || !director.can_reuse} onClick={() => void reuse(director.output_id)}>
                    <CopyPlus />{!director.can_reuse ? "无完整方案" : copying ? "正在创建草稿…" : "使用同款"}
                </Button>}
            </div>
            {director && dedup && <DedupDialog output={director} onClose={() => setDedup(false)} />}
        </>}
        <p className="mt-3 rounded-xl border bg-background p-5 text-sm text-muted-foreground">{"taskId" in item ? item.model : "AI 导演"}　{director?.can_reuse ? "使用同款后可在新草稿中修改方案。" : "返回当前创作可继续编辑。"}</p>
    </div>;
}
