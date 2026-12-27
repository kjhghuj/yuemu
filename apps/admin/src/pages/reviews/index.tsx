import { useEffect, useState } from "react";
import { Film, LoaderCircle } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { admin, formatFen, formatTime, type AdminVideoOutput } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, jobSpec, useAdminAction, useAdminList } from "../../components/admin-ui";

const filters = [
    { value: "pending", label: "待审核" },
    { value: "approved", label: "已通过" },
    { value: "rejected", label: "已驳回" },
] as const satisfies readonly { value: AdminVideoOutput["review"]; label: string }[];
const REVIEW: Record<AdminVideoOutput["review"], { label: string; variant: "secondary" | "outline" | "destructive" }> = {
    pending: { label: "待审核", variant: "secondary" },
    approved: { label: "已通过", variant: "outline" },
    rejected: { label: "已驳回", variant: "destructive" },
};

export default function ReviewsPage() {
    const [filter, setFilter] = useState<(typeof filters)[number]["value"]>("pending");
    const [preview, setPreview] = useState<AdminVideoOutput | null>(null);
    const [rejecting, setRejecting] = useState<AdminVideoOutput | null>(null);
    const { data, failed, reload } = useAdminList(admin.listOutputs);
    const { busy, run } = useAdminAction();
    const rows = data?.filter((output) => output.review === filter && Date.parse(output.expires_at) > Date.now());
    const review = (output: AdminVideoOutput, approved: boolean, after?: () => void) =>
        run(() => admin.reviewOutput(output.output_id, approved), approved ? "已通过审核" : "已驳回", after);
    return (
        <>
            <AdminPage title="成片审核" description="仅展示保留期内的成片。驳回后，成片从用户的历史作品中隐藏。" />
            <Tabs value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
                <TabsList>
                    {filters.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
                </TabsList>
            </Tabs>
            {rows === undefined ? (
                <Panel className="mt-4"><ListState data={rows} failed={failed} onRetry={reload} /></Panel>
            ) : !rows.length ? (
                <Panel className="mt-4"><ListState data={rows} onRetry={reload} failed={false} /></Panel>
            ) : (
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {rows.map((output) => (
                        <Panel key={output.output_id} className="flex flex-col overflow-hidden">
                            <button
                                type="button"
                                aria-label={`预览 ${output.user_email} 的成片`}
                                onClick={() => setPreview(output)}
                                className="relative block aspect-video w-full cursor-pointer bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring-inset"
                            >
                                {output.cover_url
                                    ? <img src={output.cover_url} alt="" className="size-full object-cover" />
                                    : <Film className="absolute inset-0 m-auto size-8 text-muted-foreground" aria-hidden />}
                                <span className="absolute right-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white">{jobSpec(output)}</span>
                            </button>
                            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                                <div className="min-w-0">
                                    <p className="truncate text-sm font-medium">{output.user_email}</p>
                                    <p className="text-xs text-muted-foreground">{formatTime(output.created_at)} · 费用 {formatFen(output.charged_fen)}</p>
                                </div>
                                <Badge variant={REVIEW[output.review].variant}>{REVIEW[output.review].label}</Badge>
                            </div>
                            <div className="mt-auto flex flex-wrap gap-2 border-t border-border px-4 py-3">
                                {output.review !== "approved" ? (
                                    <Button size="sm" disabled={busy} onClick={() => void review(output, true, reload)}>通过</Button>
                                ) : null}
                                {output.review !== "rejected" ? (
                                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setRejecting(output)}>驳回</Button>
                                ) : null}
                            </div>
                        </Panel>
                    ))}
                </div>
            )}
            <Dialog open={preview !== null} onOpenChange={(open) => { if (!open) setPreview(null); }}>
                <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto p-3 sm:max-w-3xl" aria-describedby={undefined}>
                    <DialogTitle className="sr-only">成片预览</DialogTitle>
                    {preview ? <Preview output={preview} /> : null}
                </DialogContent>
            </Dialog>
            <AlertDialog open={rejecting !== null} onOpenChange={(open) => { if (!open) setRejecting(null); }}>
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]">
                    <AlertDialogHeader>
                        <AlertDialogTitle>驳回这条成片？</AlertDialogTitle>
                        <AlertDialogDescription>驳回后该成片不再对用户展示，已扣除的费用不会自动退回。</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={busy}
                            onClick={(event) => {
                                event.preventDefault();
                                if (!rejecting) return;
                                const target = rejecting;
                                void review(target, false, () => { setRejecting(null); reload(); });
                            }}
                        >
                            确认驳回
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}

/** 审核预览：打开时按需换取播放地址，成片文件不经过管理后台服务器。 */
function Preview({ output }: { output: AdminVideoOutput }) {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        let cancelled = false;
        setUrl(null);
        admin.outputUrl(output.output_id).then(
            (value) => { if (!cancelled) setUrl(value); },
            () => { if (!cancelled) setUrl(""); },
        );
        return () => { cancelled = true; };
    }, [output.output_id]);
    return (
        <div className="grid min-h-[min(16rem,80dvh)] place-items-center overflow-hidden rounded-lg bg-black">
            {url === null ? <LoaderCircle className="size-6 animate-spin text-white" aria-label="正在加载成片" />
                : url === "" ? <p role="alert" className="px-6 text-center text-sm text-white">成片暂时无法播放，请稍后重试。</p>
                : <video key={url} src={url} controls playsInline className="max-h-[80dvh] w-full" />}
        </div>
    );
}
