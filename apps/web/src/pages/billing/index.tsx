import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { formatFen, type Transaction } from "@infinite-canvas/yumu-client";
import { PageHeader } from "../../components/page-header";
import { TransactionTable } from "../../components/transaction-table";
import { ErrorView, LoadingView } from "../../components/state-views";
import { WalletStats } from "../../components/wallet-stats";
import { useTransactions } from "../../hooks/use-transactions";

const filters = [{ value: "all", label: "全部" }, { value: "recharge", label: "充值" }, { value: "consume", label: "模型" }, { value: "membership", label: "会员" }, { value: "hold", label: "冻结与退回" }] as const;
type Filter = (typeof filters)[number]["value"];
const match: Record<Filter, (type: Transaction["type"]) => boolean> = {
    all: () => true,
    recharge: (type) => type === "recharge",
    membership: () => true,
    consume: (type) => type === "consume",
    hold: (type) => type === "freeze" || type === "unfreeze" || type === "refund",
};

export default function BillingPage() {
    const { transactions, reload } = useTransactions();
    const [filter, setFilter] = useState<Filter>("all");
    const list = transactions?.filter(item => item.membership_order ? filter === "membership" || filter === "all" : filter !== "membership" && match[filter](item.type)) ?? [];
    // 冻结与解冻只是可用和冻结之间的划转，合计只看真正入账与正式扣款的记录。
    const total = (types: Transaction["type"][]) => list.filter((item) => types.includes(item.type)).reduce((sum, item) => sum + item.amount_fen, 0);

    return (
        <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
            <PageHeader title="消费明细" description="充值、消费、冻结与退回记录，金额以元展示。">
                <Button asChild variant="outline"><Link to="/recharge">充值中心</Link></Button>
            </PageHeader>
            <section className="rounded-2xl border border-border bg-card p-4 sm:p-6">
                <WalletStats />
            </section>
            <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)} className="mt-6">
                <TabsList className="max-w-full justify-start overflow-x-auto [&>button]:shrink-0">
                    {filters.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
                </TabsList>
            </Tabs>
            <p className="mt-3 text-xs text-muted-foreground tabular-nums">
                {transactions ? <>共 {list.length} 笔，入账 {formatFen(total(["recharge", "refund", "unfreeze"]))}，模型消费 {formatFen(list.reduce((sum,t) => sum + (t.type === "consume" && !t.membership_order ? t.amount_fen : 0),0))}，会员消费 {formatFen(list.reduce((sum,t) => sum + (t.type === "consume" && t.membership_order ? t.amount_fen : 0),0))}</> : null}
            </p>
            <div className="mt-3">
                {!transactions ? (
                    transactions === null ? <ErrorView message="记录暂时无法读取，请检查网络后重试。" onRetry={reload} /> : <LoadingView label="正在加载明细…" />
                ) : (
                    <TransactionTable transactions={list} />
                )}
            </div>
        </div>
    );
}
