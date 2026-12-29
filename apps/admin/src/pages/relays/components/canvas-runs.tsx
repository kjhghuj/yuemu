import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { confirmAction } from "@workbench/services/confirmation";
import { formatFen, relayRequest } from "@infinite-canvas/yumu-client";

const labels = { queued: "排队", submitting: "提交中", waiting: "查询中", completed: "已交付", review: "待核查", failed: "失败", cancelled: "已取消" };
type Run = {
    id: string;
    owner: string;
    upstream: string | null;
    channel: string;
    resume: "local" | "remote" | null;
    model: string;
    status: keyof typeof labels;
    created: string;
    amount: number;
    cost: number | null;
    charged: number;
    message: string | null;
};

export function CanvasRuns() {
    const [items, setItems] = useState<Run[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function refresh(task?: Run, action?: "release" | "resume") {
        const upstream = task?.upstream || (task?.resume === "local" ? task.id : undefined);
        if (task && action === "resume") {
            if (!upstream || !await confirmAction({
                title: "恢复原任务查询", description: "仅继续查询原任务，交付成功后按原报价结算。", confirmText: "确认恢复",
            })) return;
        }
        if (task && action === "release" && !await confirmAction({
            title: "终止任务并解冻", description: "请确认已核查渠道结果。终止后将解冻余额，无法继续交付。",
            confirmText: "终止并解冻", destructive: true,
        })) return;
        setBusy(true);
        setError("");
        try {
            if (task) await relayRequest("/admin/canvas-runs/" + task.id + "/" + action, { upstream });
            setItems(await relayRequest<Run[]>("/admin/canvas-runs"));
        } catch (e) {
            setError(e instanceof Error ? e.message : "查询失败");
        } finally {
            setBusy(false);
        }
    }
    return <details className="border-y border-border py-3 text-sm" onToggle={(e) => { if (e.currentTarget.open) void refresh(); }}>
        <summary className="cursor-pointer font-medium">画布生成记录与异常核查</summary>
        <Button disabled={busy} variant="ghost" className="my-2" onClick={() => void refresh()}><RefreshCw />刷新记录</Button>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!busy && !error && !items.length && <p>暂无画布生成记录</p>}
        {items.map((r) => <article key={r.id} className="space-y-1 break-all border-t border-border py-3">
            <div className="flex flex-wrap gap-3"><strong>{labels[r.status]}</strong>{r.channel} · {r.model}
                <span className="ml-auto">{new Date(r.created).toLocaleString()}</span></div>
            <p>预计采购 {r.cost == null ? "待核对" : formatFen(r.cost)}　报价 {formatFen(r.amount)}　实收 {formatFen(r.charged)}　预计毛利 {r.status === "completed" && r.cost != null ? formatFen(r.charged - r.cost) : "待核对"}</p>
            <p className="text-xs text-muted-foreground">用户 {r.owner}　画布任务 {r.id}　回执编号 {r.upstream || "未收到"}</p>
            {r.message && <p>{r.message}</p>}
            {r.status === "review" && <div className="flex gap-2">
                {!r.resume && !r.upstream && <span>请在服务器核对交付记录。视频任务补录回执后可刷新续查。</span>}
                {r.resume &&
                    <Button disabled={busy} variant="outline" onClick={() => void refresh(r, "resume")}>恢复原任务查询</Button>}
                <Button disabled={busy} variant="ghost" onClick={() => void refresh(r, "release")}>终止并解冻</Button>
            </div>}
        </article>)}
    </details>;
}
