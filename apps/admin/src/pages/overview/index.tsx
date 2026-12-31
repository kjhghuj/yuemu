import { admin, formatFen, type AdminOverview } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, StatCard, useAdminList } from "../../components/admin-ui";

export default function OverviewPage() {
    const { data, failed, reload } = useAdminList(admin.overview);
    return (
        <AdminPage title="数据概览" description="按北京时间统计今日收支，模型成本以已核对的账单为准。">
            <ListState data={data} failed={failed} onRetry={reload}>
                {data ? <SummaryView overview={data} /> : null}
            </ListState>
        </AdminPage>
    );
}

function SummaryView({ overview }: { overview: AdminOverview }) {
    const rate = overview.today_success_rate == null ? "—" : `${Math.round(overview.today_success_rate * 100)}%`;
    const profit = overview.today_gross_profit_fen;
    const pending = overview.today_unreconciled_count ?? 0;
    const director = overview.today_director_fen;
    const budget = overview.director_daily_budget_fen;
    const estimates = [
        overview.today_direct_video_fen != null && `另计直接生成预估 ${formatFen(overview.today_direct_video_fen)}`,
        director != null && budget != null && `另计免费导演预估 ${formatFen(director)} / ${formatFen(budget)}`,
    ].filter(Boolean).join("，");
    const alerts = [
        director != null && budget != null && director >= budget && "免费导演今日预算已用尽，已暂停新调用",
        overview.budget_reached && "今日预算已用尽，已暂停接单",
        overview.low_balance_channels?.length && `渠道余额不足（${overview.low_balance_channels.join("、")}）`,
        overview.job_statuses?.review && `${overview.job_statuses.review} 个任务待核查`,
        overview.delayed_count && `${overview.delayed_count} 个任务延迟`,
        overview.expired_leases && `${overview.expired_leases} 个任务租约过期`,
    ].filter(Boolean);
    return (
        <>
            {alerts.length > 0 && <p role="alert" className="mb-4 text-sm text-destructive">{alerts.join("，")}</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                <StatCard label="今日充值收入" value={formatFen(overview.today_recharge_fen)} />
                <StatCard label="今日消费" value={formatFen(overview.today_consume_fen)} hint={`今日退款 ${formatFen(overview.today_refund_fen ?? 0)}`} />
                <StatCard label="模型成本" value={formatFen(overview.today_cost_fen)} hint={estimates} />
                <StatCard label="视频订单毛利" value={profit == null ? "待核算" : formatFen(profit)} hint={pending ? `${pending} 笔订单待对账` : "按已核对视频订单计算"} />
                <StatCard label="任务成功率" value={rate} hint="按今日结束的任务统计" />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard label="用户" value={String(overview.user_count)} />
                <StatCard label="项目" value={String(overview.project_count)} />
                <StatCard label="视频任务" value={String(overview.job_count)} />
                <StatCard label="成片" value={String(overview.output_count)} />
            </div>
        </>
    );
}
