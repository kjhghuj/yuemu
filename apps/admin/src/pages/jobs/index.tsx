import { ExpandableRow } from "../../components/expandable-row";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { admin, formatFen, formatTime, JOB_POLL_MS } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, StatusBadge, jobMessage, jobSpec, useAdminList } from "../../components/admin-ui";
import { JobDialog } from "./components/job-dialog";

const cell = "whitespace-nowrap";

export default function JobsPage() {
    const { data, failed, reload } = useAdminList(admin.listJobs);
    const [selected, select] = useState<string>();
    const [filter, setFilter] = useState("all");
    const [query, setQuery] = useState("");
    const current = data?.find((job) => job.job_id === selected);
    const search = query.trim().toLowerCase();
    const rows = data?.filter((job) => {
        if (filter === "review" && job.status !== "review") return false;
        if (filter === "pending" && (job.reconciled || !["completed", "failed", "closed"].includes(job.status))) return false;
        if (filter === "refund" && !job.refunded) return false;
        return !search || [job.job_id, job.order_id, job.user_email].some((value) => value?.toLowerCase().includes(search));
    });
    // 有进行中的任务时定时刷新，与前台任务进度的刷新间隔一致。
    const active = data?.some((job) => job.status === "queued" || job.status === "generating") ?? false;
    useEffect(() => {
        if (!active) return;
        const timer = window.setInterval(reload, JOB_POLL_MS);
        return () => window.clearInterval(timer);
    }, [active, reload]);
    return (
        <>
            <AdminPage title="视频任务" description="全部用户的生成任务，按订单查看分段进度和费用。"
                actions={<Button variant="outline" size="sm" onClick={reload}><RefreshCw />刷新</Button>} />
            {admin.jobs && <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <Tabs value={filter} onValueChange={setFilter}>
                    <TabsList>
                        <TabsTrigger value="all">全部</TabsTrigger>
                        <TabsTrigger value="review">待核查</TabsTrigger>
                        <TabsTrigger value="pending">待对账</TabsTrigger>
                        <TabsTrigger value="refund">已退款</TabsTrigger>
                    </TabsList>
                </Tabs>
                <Input type="search" className="sm:max-w-xs" aria-label="搜索视频任务" placeholder="用户邮箱、订单号或任务号"
                    value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>}
            <Panel className="w-full min-w-0">
                <ListState data={rows} failed={failed} onRetry={reload}>
                    <Table className="@max-[60rem]/admin:block">
                        <TableHeader className="@max-[60rem]/admin:hidden">
                            <TableRow>
                                <TableHead className={cell}>创建时间</TableHead>
                                <TableHead className={cell}>用户</TableHead>
                                <TableHead className={cell}>状态</TableHead>
                                <TableHead className={cell}>进度</TableHead>
                                <TableHead className={cell}>规格</TableHead>
                                <TableHead>说明</TableHead>
                                <TableHead className={`${cell} text-right`}>冻结金额</TableHead>
                                {admin.jobs && <TableHead className="text-right">操作</TableHead>}
                            </TableRow>
                        </TableHeader>
                        <TableBody className="@max-[60rem]/admin:block">
                            {rows?.map((job) => (
                                <ExpandableRow key={job.job_id}>
                                    <TableCell data-label="创建时间" className={`${cell} text-muted-foreground`}>{formatTime(job.created_at)}</TableCell>
                                    <TableCell data-label="用户" className={cell}>{job.user_email}</TableCell>
                                    <TableCell data-label="状态" className={cell}><StatusBadge status={job.status} /></TableCell>
                                    <TableCell data-label="进度" data-detail="" className={cell}>
                                        <div className="flex items-center gap-2">
                                            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden>
                                                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${job.progress}%` }} />
                                            </div>
                                            <span className="text-xs tabular-nums text-muted-foreground">{job.progress}%</span>
                                        </div>
                                    </TableCell>
                                    <TableCell data-label="规格" data-detail="" className={`${cell} text-muted-foreground`}>{jobSpec(job) || "—"}</TableCell>
                                    <TableCell data-label="说明" data-detail="" className={`min-w-40 max-w-72 whitespace-normal [overflow-wrap:anywhere] ${job.status === "failed" ? "text-destructive" : ""}`}>
                                        {jobMessage(job)}
                                        {job.current_segment && job.status === "generating" && job.stage !== "video_generation" ? (
                                            <span className="text-xs text-muted-foreground">（第 {job.current_segment}/{job.total_segments} 段）</span>
                                        ) : null}
                                    </TableCell>
                                    <TableCell data-label="冻结金额" data-detail="" className={`${cell} text-right tabular-nums`}>{job.frozen_fen === null ? "—" : formatFen(job.frozen_fen)}</TableCell>
                                    {admin.jobs && <TableCell data-label="操作" data-detail="" className="text-right">
                                        {job.refunded && <span className="mr-2 text-xs text-muted-foreground">已退款</span>}
                                        {job.reconciled && <span className="mr-2 text-xs text-muted-foreground">已对账</span>}
                                        <Button size="sm" variant="outline" onClick={() => select(job.job_id)}>
                                            {job.status === "review" ? "核查" : "详情与账单"}
                                        </Button>
                                    </TableCell>}
                                </ExpandableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
            {current?.order_id && admin.jobs && (
                <JobDialog key={`${current.job_id}:${current.status}:${current.current_segment}`} job={current} orderId={current.order_id} operations={admin.jobs}
                    onClose={() => { select(undefined); reload(); }} />
            )}
        </>
    );
}
