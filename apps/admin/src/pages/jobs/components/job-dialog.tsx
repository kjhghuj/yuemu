import { useCallback, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { formatFen, formatTime, type AdminVideoJob, type JobOperations } from "@infinite-canvas/yumu-client";
import { Field, ListState, StatusBadge, jobMessage, useAdminAction, useAdminList } from "../../../components/admin-ui";

const statuses: Record<string, string> = {
    submitting: "提交中", submitted: "已提交", unknown: "提交结果未知", completed: "已返回", failed: "失败",
};
const costFields = { director_fen: "导演", storage_fen: "存储", platform_fen: "平台" };
const money = (fen: number | null) => fen === null ? "待核算" : formatFen(fen);

type Props = { job: AdminVideoJob; orderId: string; operations: JobOperations; onClose: () => void };

export function JobDialog({ job, orderId, operations, onClose }: Props) {
    const { busy, run } = useAdminAction();
    const [preview, setPreview] = useState("");
    const [played, setPlayed] = useState(false);
    const [task, setTask] = useState("");
    const [reason, setReason] = useState("");
    const [confirm, setConfirm] = useState<"release" | "refund" | "resume" | "approve">();
    const load = useCallback(async () => {
        const [details, order] = await Promise.all([operations.details(job.job_id), operations.order(orderId)]);
        return { ...details, order };
    }, [job.job_id, operations, orderId]);
    const { data, failed, reload } = useAdminList(load);
    const segment = data?.segments.find((item) => item.ordinal === job.current_segment);
    const last = segment?.attempts.at(-1);
    const order = data?.order;
    const attempts = data?.segments.flatMap((item) => item.attempts) ?? [];
    const actions = {
        release: { label: "终止并全额解冻", execute: () => operations.review(job.job_id, { action: "release" }) },
        refund: { label: `退回余额 ${formatFen(order?.charged_fen ?? 0)}`, execute: () => operations.refund(orderId, reason.trim()) },
        resume: { label: "绑定任务号并续查", execute: () => operations.review(job.job_id, {
            action: "resume_task", attempt_id: last!.id, task_id: last?.task_id || task.trim(),
        }) },
        approve: { label: "片尾可裁切，审核通过", execute: () => operations.review(job.job_id, {
            action: "approve_segment", attempt_id: last!.id,
        }) },
    };
    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
            <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto [overflow-wrap:anywhere] sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-3">任务详情 <StatusBadge status={job.status} /></DialogTitle>
                    <DialogDescription className="break-all">{job.user_email} · {formatTime(job.created_at)}<br />订单 {orderId}<br />任务 {job.job_id}</DialogDescription>
                </DialogHeader>
                <ListState data={data} failed={failed} onRetry={reload}>
                    {data && order && <fieldset disabled={busy || !!confirm} className="grid min-w-0 grid-cols-1 gap-4 text-sm">
                        <div className="space-y-1">
                            <p>{jobMessage(job)}</p>
                            <p className="break-all">渠道 {job.channel} · 上游模型 {job.upstream_model} · 公共模型 {job.model_id}</p>
                            <p>报价 {money(job.quote_fen ?? null)} · 冻结 {money(job.frozen_fen)}</p>
                            {!attempts.length && <p>尚无视频渠道提交记录</p>}
                            {job.lease_expires_at && <p>租约到期 {formatTime(job.lease_expires_at)}</p>}
                            {!!job.step_failures && <p>当前步骤失败 {job.step_failures} 次</p>}
                            {data.review_messages.map((message, i) => message && <p key={i}>第 {i + 1} 段 · {message}</p>)}
                        </div>
                        <form className="grid grid-cols-1 gap-3" onSubmit={(event) => {
                            event.preventDefault();
                            const fields = new FormData(event.currentTarget);
                            const fen = (name: string) => Number(fields.get(name));
                            void run(() => operations.reconcile(orderId, {
                                director_fen: fen("director_fen"), storage_fen: fen("storage_fen"), platform_fen: fen("platform_fen"),
                                attempts: Object.fromEntries(attempts.map(({ id }) => [id, fen(id)])),
                            }), "订单成本已核对", onClose);
                        }}>
                            {data.segments.map((item) => (
                                <section key={item.id} className="space-y-2 border-t pt-3">
                                    <h3 className="font-medium">第 {item.ordinal} 段 · {item.start_ms / 1000} – {item.end_ms / 1000} 秒</h3>
                                    {item.attempts.map((attempt) => (
                                        <div key={attempt.id} className="flex flex-wrap items-center gap-3">
                                            <div className="min-w-0 flex-1 basis-48 break-all text-xs text-muted-foreground">
                                                <p>第 {attempt.number} 次 · {statuses[attempt.status] ?? attempt.status} · {attempt.task_id ?? "无供应商任务号"}</p>
                                                {attempt.message && <p>{attempt.message}</p>}
                                                {attempt.review?.technical?.map((text, i) => <p key={i}>{text}</p>)}
                                                {attempt.review?.manual_approval && <p>人工审核通过</p>}
                                                <p>渠道采购估算 {attempt.estimated_fen == null ? "待核对" : formatFen(attempt.estimated_fen)}</p>
                                                {attempt.estimated_retry_fen != null && <p>预计重做费用 {formatFen(attempt.estimated_retry_fen)}</p>}
                                            </div>
                                            {order.finished_at && <Input className="w-32" type="number" required min="0" step="1"
                                                name={attempt.id} defaultValue={order.costs?.attempts[attempt.id]} placeholder="成本（分）"
                                                aria-label={`第 ${item.ordinal} 段第 ${attempt.number} 次费用（分）`} />}
                                        </div>
                                    ))}
                                </section>
                            ))}
                            <div className="grid grid-cols-2 gap-2 border-t pt-3 tabular-nums sm:grid-cols-4">
                                <span>已扣 {money(order.charged_fen)}</span><span>已退 {money(order.refunded_fen)}</span>
                                <span>成本 {money(order.total_cost_fen)}</span><span>毛利 {money(order.gross_profit_fen)}</span>
                            </div>
                            {order.finished_at && <>
                                <p className="text-xs text-muted-foreground">按供应商账单逐笔填入整数分，包含失败和重做。免费项目请填 0。</p>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                    {Object.entries(costFields).map(([name, label]) => (
                                        <Field key={name} htmlFor={name} label={label + "（分）"}>
                                            <Input id={name} name={name} type="number" required min="0" step="1"
                                                defaultValue={order.costs?.[name as keyof typeof costFields]} />
                                        </Field>
                                    ))}
                                </div>
                                <Button type="submit">{order.costs ? "更新核算成本" : "保存核算成本"}</Button>
                            </>}
                        </form>
                        {job.status === "review" && <>
                            {job.expired && <p role="alert">已超过任务处理期限，请核对供应商账单及交付记录后再解冻。</p>}
                            {!job.expired && last?.status === "submitted" && last.task_id &&
                                <Button onClick={() => setConfirm("resume")}>继续查询原任务</Button>}
                            {!job.expired && last?.status === "unknown" && <>
                                <Field label="供应商任务号" htmlFor="provider-task" hint="请先核对供应商记录，续查不会重新提交。">
                                    <Input id="provider-task" value={task} onChange={(e) => setTask(e.target.value)} />
                                </Field>
                                <Button disabled={!task.trim()} onClick={() => setConfirm("resume")}>{actions.resume.label}</Button>
                            </>}
                            {!job.expired && segment?.saved && last?.review?.decision === "review" && <>
                                <Button variant="outline" onClick={() => void run(async () => {
                                    setPreview(await operations.segmentUrl(job.job_id, segment.id));
                                }, "已获取片段")}>预览第 {segment.ordinal} 段</Button>
                                {preview && <video className="max-h-64 w-full" src={preview} controls onPlaying={() => setPlayed(true)}
                                    onError={() => { setPlayed(false); setPreview(""); }} />}
                                <Button disabled={!played} onClick={() => setConfirm("approve")}>{actions.approve.label}</Button>
                            </>}
                            <Button variant="destructive" onClick={() => setConfirm("release")}>{actions.release.label}</Button>
                        </>}
                        {order.status === "settled" && !order.refunded_fen && order.charged_fen > 0 && <>
                            <Field label="全额退款原因" htmlFor="refund-reason">
                                <Input id="refund-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                            </Field>
                            <Button variant="destructive" disabled={!reason.trim()} onClick={() => setConfirm("refund")}>全额退款</Button>
                        </>}
                    </fieldset>}
                </ListState>
                {confirm && <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t bg-background py-3">
                    <p className="mr-auto break-all text-sm">{job.user_email} · 操作后无法撤销</p>
                    <Button variant="outline" autoFocus disabled={busy} onClick={() => setConfirm(undefined)}>取消</Button>
                    <Button variant={confirm === "release" || confirm === "refund" ? "destructive" : "default"} disabled={busy}
                        onClick={() => void run(actions[confirm].execute, "操作成功", onClose)}>确认{actions[confirm].label}</Button>
                </div>}
            </DialogContent>
        </Dialog>
    );
}
