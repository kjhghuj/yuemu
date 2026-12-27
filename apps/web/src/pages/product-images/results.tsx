import { useEffect, useState } from "react";
import { Download, ImageIcon, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { formatFen, formatTime, mockMode, relayRequest, useWalletStore } from "@infinite-canvas/yumu-client";
import type { ModelTask } from "@infinite-canvas/shared/model-http";
import { storage } from "@workbench/services/storage/runtime";

type Run = ModelTask & { amount: number; ratio?: string; poll: number };
const labels = { running: "处理中", completed: "已完成", paused: "核账中", failed: "失败", cancelled: "已取消", interrupted: "已中断" };

export function usePreview(blob?: Blob) {
    const [url, setUrl] = useState("");
    useEffect(() => {
        if (!blob) return;
        const src = URL.createObjectURL(blob);
        setUrl(src);
        return () => URL.revokeObjectURL(src);
    }, [blob]);
    return url;
}

function Output({ assetKey }: { assetKey: string }) {
    const [blob, setBlob] = useState<Blob>();
    const [error, setError] = useState(false);
    const [attempt, retry] = useState(0);
    const url = usePreview(blob);
    useEffect(() => {
        let active = true;
        setError(false);
        storage.images.getItem<Blob>(assetKey).then(value => {
            if (active && value) setBlob(value);
            else if (active) setError(true);
        }).catch(() => { if (active) setError(true); });
        return () => { active = false; };
    }, [assetKey, attempt]);
    if (error) return <Button variant="outline" onClick={() => retry(attempt + 1)}>重新读取图片</Button>;
    if (!url) return <p role="status">正在读取原图…</p>;
    return <>
        <a href={url} target="_blank" rel="noreferrer" aria-label="查看原图"><img src={url} alt="电商作图成品" className="mx-auto max-h-[62dvh] rounded-lg object-contain" /></a>
        <Button asChild><a href={url} download={`商品图-${assetKey.slice(7)}.${blob?.type.split("/")[1] || "png"}`}><Download />下载原图</a></Button>
        <p className="text-xs text-muted-foreground">发布前请核对颜色、型号、图中文字和店铺标识。</p>
    </>;
}

export function Results({ taskId, busy }: { taskId: string; busy: string }) {
    const [runs, setRuns] = useState<Run[]>([]);
    const [selected, select] = useState("");
    const [attempt, retry] = useState(0);
    const [error, setError] = useState(false);
    useEffect(() => { select(taskId); }, [taskId]);
    useEffect(() => {
        if (mockMode || busy) return;
        const controller = new AbortController();
        let timer: number | undefined;
        async function load() {
            try {
                const rows = await relayRequest<Run[]>("/product-images", undefined, "GET", controller.signal);
                if (controller.signal.aborted) return;
                setError(false);
                setRuns(rows);
                const pending = rows.find(row => row.status === "running");
                if (pending) timer = window.setTimeout(load, pending.poll * 1000);
                else if (timer) void useWalletStore.getState().refresh();
            } catch {
                if (!controller.signal.aborted) setError(true);
            }
        }
        void load();
        return () => { controller.abort(); window.clearTimeout(timer); };
    }, [attempt, busy, taskId]);
    const current = selected ? runs.find(row => row.taskId === selected) : runs[0];
    const result = current?.result;
    return <section className="min-w-0 space-y-4">
        <div className="flex items-center justify-between">
            <h2 className="font-semibold">作图记录</h2>
            <Button variant="ghost" size="sm" disabled={mockMode || !!busy} onClick={() => retry(attempt + 1)}><RefreshCw />刷新</Button>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">记录读取失败，请刷新核对任务后再提交。</p>}
        <div className="flex min-h-56 flex-col items-center justify-center gap-4 rounded-2xl bg-muted/50 p-4 text-sm">
            {busy ? <p role="status">{busy}</p> : !current ? <>
                <ImageIcon className="size-10 text-muted-foreground" />
                <p>{selected ? "正在核对本次任务。如未显示，请刷新记录并核对提交状态。" : "分析方案和成图将在这里展示"}</p>
            </> : <>
                <p className="text-xs text-muted-foreground">{formatTime(current.createdAt)} · {current.model} · {current.ratio || "商品分析"} · 报价 {formatFen(current.amount)}</p>
                {Array.isArray(result) && result[0] ? <Output key={result[0].key} assetKey={result[0].key} />
                    : typeof result === "string" ? <p className="w-full whitespace-pre-wrap break-words select-text">{result}</p>
                    : <p role="status">{current.message || labels[current.status]}</p>}
            </>}
        </div>
        <div className="max-h-64 divide-y overflow-y-auto">
            {runs.map(row => <Button key={row.taskId} disabled={!!busy} variant="ghost" aria-pressed={row === current}
                className="h-11 w-full justify-between text-xs aria-pressed:bg-accent" onClick={() => select(row.taskId)}>
                <span>{row.action === "text" ? "商品分析" : "商品图 · " + row.ratio}</span>
                <span>{formatTime(row.createdAt)}</span><span>{labels[row.status]}</span>
            </Button>)}
        </div>
    </section>;
}
