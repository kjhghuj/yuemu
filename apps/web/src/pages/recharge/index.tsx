import { ExternalLink, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ApiError, api, environment, formatFen, getToken, mockMode, useWalletStore, type RechargeProduct } from "@infinite-canvas/yumu-client";
import { PageHeader } from "../../components/page-header";
import { TransactionTable } from "../../components/transaction-table";
import { ErrorView, LoadingView } from "../../components/state-views";
import { WalletStats } from "../../components/wallet-stats";
import { useTransactions } from "../../hooks/use-transactions";

const records = [{ value: "recharge", label: "充值记录" }, { value: "spend", label: "消费记录" }] as const;
type Record = (typeof records)[number]["value"];

export default function RechargePage() {
    const location = useLocation();
    useEffect(() => {
        if (location.hash === "#redeem-code") document.getElementById("redeem-code")?.focus();
    }, [location]);
    const { transactions, reload } = useTransactions();
    const [products, setProducts] = useState<RechargeProduct[] | null>();
    const [record, setRecord] = useState<Record>("recharge");
    const [code, setCode] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const loadProducts = useCallback(() => {
        void api.listProducts().then(setProducts, () => setProducts(null));
    }, []);
    useEffect(() => {
        loadProducts();
    }, [loadProducts]);

    // 兑换后余额以接口返回为准：顶部余额、充值记录随即更新，回到画布时报价按新余额重新获取。
    const redeem = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            const token = getToken();
            const wallet = await api.redeem(code);
            if (getToken() !== token) return;
            useWalletStore.getState().apply(wallet);
            setCode("");
            reload();
            toast.success("兑换成功，余额已更新", workbenchMessageOptions.success);
        } catch (cause) {
            setError(cause instanceof ApiError ? cause.message : "网络异常，请稍后重试。");
        } finally {
            setBusy(false);
        }
    };

    const list = transactions?.filter((item) => (record === "recharge" ? item.type === "recharge" : item.type !== "recharge")) ?? [];

    return (
        <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
            <PageHeader title="充值中心" description={environment === "test" ? "测试余额仅在本环境有效。请使用测试后台创建的兑换码，模型仍会真实计费。" :
                environment === "development" ? "开发环境无需充值，调用模型仍会产生渠道费用。" : "购买兑换码后在这里兑换，余额用于支付生成费用。"} />
            <section className="rounded-2xl border border-border bg-card p-6">
                <WalletStats />
            </section>

            <div className="mt-5 grid grid-cols-1 gap-5 wrap-anywhere lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start">
                {environment === "production" && <section className="rounded-2xl border border-border bg-card p-6">
                    <h2 className="font-medium">购买兑换码</h2>
                    <p className="mt-1 text-sm text-muted-foreground">前往链动小铺购买，付款后把兑换码填到右侧兑换。</p>
                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                        {products === null ? (
                            <ErrorView className="sm:col-span-3" message="兑换码商品暂时无法读取，请检查网络后重试。" onRetry={loadProducts} />
                        ) : !products ? (
                            <LoadingView className="sm:col-span-3" label="正在加载…" />
                        ) : products.length ? (
                            products.map((product) => (
                                <a
                                    key={product.id}
                                    href={product.purchase_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="group flex flex-col rounded-2xl border border-border bg-background p-5 outline-none transition-colors hover:border-brand/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                                >
                                    <p className="text-2xl font-semibold tabular-nums">{formatFen(product.price_fen)}</p>
                                    <p className="mt-1 text-sm text-muted-foreground">{product.name}</p>
                                    <span className="mt-5 inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-brand text-sm font-medium text-on-brand transition group-hover:bg-brand/90">
                                        购买兑换码
                                        <ExternalLink className="size-3.5" />
                                    </span>
                                </a>
                            ))
                        ) : (
                            <p className="py-8 text-center text-sm text-muted-foreground sm:col-span-3">暂时没有可购买的兑换码，请联系客服。</p>
                        )}
                    </div>
                </section>}
                <section className="rounded-2xl border border-border bg-card p-6">
                    <h2 className="font-medium">兑换余额</h2>
                    <form onSubmit={redeem} className="mt-4 grid gap-3">
                        <div className="flex items-center justify-between"><Label htmlFor="redeem-code">充值码</Label>
                            <Link className="text-sm underline" to="/membership">兑换会员码</Link>
                        </div>
                        <Input id="redeem-code" value={code} onChange={(event) => setCode(event.target.value)} placeholder="请粘贴兑换码" autoComplete="off" />
                        <Button type="submit" disabled={busy || !code.trim()}>
                            {busy ? <LoaderCircle className="size-4 animate-spin" /> : null}
                            立即兑换
                        </Button>
                        {mockMode ? <p className="text-xs text-muted-foreground">演示模式可使用兑换码 DEMO-10、DEMO-50 或 DEMO-100。</p> : null}
                        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
                    </form>
                </section>
            </div>

            <section className="mt-8">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <Tabs value={record} onValueChange={(value) => setRecord(value as Record)}>
                        <TabsList>
                            {records.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
                        </TabsList>
                    </Tabs>
                    <Link to="/billing" className="text-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">查看全部明细</Link>
                </div>
                {!transactions ? (
                    transactions === null ? <ErrorView message="记录暂时无法读取，请检查网络后重试。" onRetry={reload} /> : <LoadingView label="正在加载记录…" />
                ) : (
                    <TransactionTable transactions={list} />
                )}
            </section>
        </div>
    );
}
