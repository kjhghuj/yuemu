import { useCallback } from "react";
import { admin, formatFen, isToday, JOB_ACTIVE } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, StatCard, useAdminList } from "../../components/admin-ui";

type Summary = {
    overview: Awaited<ReturnType<typeof admin.overview>>;
    /** 今日结束的任务数与其中成功的数量；进行中的任务不计入成功率。 */
    finished: number;
    succeeded: number;
    running: number;
};

export default function OverviewPage() {
    // 读取函数需要保持同一引用，否则每次渲染都会重新读取。
    const { data, failed, reload } = useAdminList(useCallback(async (): Promise<Summary> => {
        const [overview, jobs] = await Promise.all([admin.overview(), admin.listJobs()]);
        const finished = jobs.filter((job) => isToday(job.created_at) && !JOB_ACTIVE.includes(job.status));
        return { overview, finished: finished.length, succeeded: finished.filter((job) => job.status === "completed").length, running: jobs.filter((job) => isToday(job.created_at) && JOB_ACTIVE.includes(job.status)).length };
    }, []));
    return (
        <AdminPage title="数据概览" description="今日收支与平台数据，模型成本来自生成任务的实际调用。">
            <ListState data={data} failed={failed} onRetry={reload}>
                {data ? <SummaryView summary={data} /> : null}
            </ListState>
        </AdminPage>
    );
}

function SummaryView({ summary: { overview, finished, succeeded, running } }: { summary: Summary }) {
    const rate = finished ? `${Math.round((succeeded / finished) * 100)}%` : "—";
    return (
        <>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                <StatCard label="今日充值收入" value={formatFen(overview.today_recharge_fen)} />
                <StatCard label="今日消费" value={formatFen(overview.today_consume_fen)} hint="用户生成视频实际扣款" />
                <StatCard label="模型成本" value={formatFen(overview.today_cost_fen)} />
                <StatCard label="今日毛利" value={formatFen(overview.today_consume_fen - overview.today_cost_fen)} hint="消费 − 模型成本" />
                <StatCard label="任务成功率" value={rate} hint={finished ? `今日完成 ${finished} 个，进行中 ${running} 个` : "今日还没有结束的任务"} />
            </div>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatCard label="用户" value={String(overview.user_count)} />
                <StatCard label="项目" value={String(overview.project_count)} />
                <StatCard label="视频任务" value={String(overview.job_count)} />
                <StatCard label="成片" value={String(overview.output_count)} />
            </div>
        </>
    );
}
