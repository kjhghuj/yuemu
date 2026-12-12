import { useEffect } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { admin, formatFen, formatTime, JOB_POLL_MS } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, StatusBadge, jobMessage, jobSpec, useAdminList } from "../../components/admin-ui";

const cell = "whitespace-nowrap";

export default function JobsPage() {
    const { data, failed, reload } = useAdminList(admin.listJobs);
    // 有进行中的任务时定时刷新，与前台任务进度的刷新间隔一致。
    const active = data?.some((job) => job.status === "queued" || job.status === "generating") ?? false;
    useEffect(() => {
        if (!active) return;
        const timer = window.setInterval(reload, JOB_POLL_MS);
        return () => window.clearInterval(timer);
    }, [active, reload]);
    return (
        <AdminPage title="视频任务" description="全部用户的生成任务；失败原因与分段进度直接来自任务状态。">
            <Button variant="outline" size="sm" onClick={reload}><RefreshCw />刷新</Button>
            <Panel>
                <ListState data={data} failed={failed} onRetry={reload}>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className={cell}>创建时间</TableHead>
                                <TableHead className={cell}>用户</TableHead>
                                <TableHead className={cell}>状态</TableHead>
                                <TableHead className={cell}>进度</TableHead>
                                <TableHead className={cell}>规格</TableHead>
                                <TableHead>说明</TableHead>
                                <TableHead className={`${cell} text-right`}>冻结金额</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {data?.map((job) => (
                                <TableRow key={job.job_id}>
                                    <TableCell className={`${cell} text-muted-foreground`}>{formatTime(job.created_at)}</TableCell>
                                    <TableCell className={cell}>{job.user_email}</TableCell>
                                    <TableCell className={cell}><StatusBadge status={job.status} /></TableCell>
                                    <TableCell className={cell}>
                                        <div className="flex items-center gap-2">
                                            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden>
                                                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${job.progress}%` }} />
                                            </div>
                                            <span className="text-xs tabular-nums text-muted-foreground">{job.progress}%</span>
                                        </div>
                                    </TableCell>
                                    <TableCell className={`${cell} text-muted-foreground`}>{jobSpec(job) || "—"}</TableCell>
                                    <TableCell className={job.status === "failed" ? "text-destructive" : undefined}>
                                        {jobMessage(job)}
                                        {job.current_segment && job.status === "generating" && job.stage !== "video_generation" ? (
                                            <span className="text-xs text-muted-foreground">（第 {job.current_segment}/{job.total_segments} 段）</span>
                                        ) : null}
                                    </TableCell>
                                    <TableCell className={`${cell} text-right tabular-nums`}>{job.frozen_fen === null ? "—" : formatFen(job.frozen_fen)}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
        </AdminPage>
    );
}
