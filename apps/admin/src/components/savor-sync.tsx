import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { relayRequest } from "@infinite-canvas/yumu-client";

type Report = {
    at?: string;
    daily: boolean;
    matched: number;
    sales: Record<string, Record<string, number>>;
    skipped: string[];
};

const path = "/admin/relays/savorheart/sync";

type Props = { disabled?: boolean; onSync: () => Promise<void> | void; onBusy: (busy: boolean) => void };

export function SavorSync({ disabled, onSync, onBusy }: Props) {
    const [report, setReport] = useState<Report>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        void relayRequest<Report>(path, undefined, "GET", controller.signal)
            .then(value => setReport(current => current ?? value))
            .catch(() => { if (!controller.signal.aborted) setError("无法读取上次同步状态"); });
        return () => controller.abort();
    }, []);
    async function sync() {
        setBusy(true);
        onBusy(true);
        setError("");
        try {
            const result = await relayRequest<Report>(path, {});
            setReport(result);
            try { await onSync(); }
            catch { setError("已同步，请刷新页面查看最新价格。"); }
        } catch (e) {
            setError(e instanceof Error ? e.message : "同步失败，请重试");
        } finally {
            setBusy(false);
            onBusy(false);
        }
    }
    return <section className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" disabled={busy || disabled} onClick={() => void sync()}>
                <RefreshCw className={busy ? "animate-spin" : ""} />{busy ? "正在同步…" : "立即同步赏心价格"}
            </Button>
            <span className="text-muted-foreground">每天同步已启用的赏心官方渠道，自动档按采购价加 20% 定价。立即同步会保存结果，两种同步均保留手动价和停用状态。</span>
        </div>
        {error && <p role="alert">{error}</p>}
        {report?.at && <div role="status">
            <p>上次{report.daily ? "自动" : "手动"}同步 · {new Date(report.at).toLocaleString("zh-CN")} · 采购价匹配 {report.matched} 个模型，售价同步 {Object.keys(report.sales).length} 个公共 ID</p>
            {!!report.skipped.length && <details><summary className="cursor-pointer">未更新 {report.skipped.length} 项</summary>
                {report.skipped.map((text, i) => <p key={i}>{text}</p>)}
            </details>}
        </div>}
    </section>;
}
