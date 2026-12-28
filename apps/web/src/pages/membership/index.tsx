import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Crown, Gem, Star } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { confirmAction } from "@workbench/services/confirmation";
import { api, ApiError, formatFen, getToken, useAuthStore, useWalletStore, useSiteStore, type MemberOrder, type MemberPart,
    type MemberEntry, type MemberPlan, type MemberTerms, type MemberReceipt } from "@infinite-canvas/yumu-client";

type Account = { last_order?: string; unsubscribed: boolean; current?: MemberTerms; ends?: string; credit: number; plans: MemberPlan[]; orders: MemberOrder[]; entries: MemberEntry[] };
type Intent = { plan?: string; code?: string };
type Preview = { terms: MemberTerms; start: string; end: string; parts: MemberPart[]; receipt: MemberReceipt;
    intent: Intent; request: string };
const date = (s: string) => new Date(s).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"});
const icons = { 皇冠: Crown, 钻石: Gem, 星标: Star };

function Benefits({ terms }: { terms: MemberTerms }) {
    const Icon = icons[terms.badge];
    return <div className="space-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Icon style={{color:terms.color}} className="size-5" />{terms.name}</h2>
        {terms.rules.map(r => <p key={r.model + r.spec} className="break-words text-sm text-muted-foreground">
            {r.model} · {r.spec} {r.exclusive && "会员专属"} {r.discount < 10000 && r.discount / 1000 + " 折"}
            {r.price != null && " 专属价 " + formatFen(r.price) + (r.unit === "second" ? "/秒" : r.unit === "image" ? "/张" : "/次")}
        </p>)}
    </div>;
}

export default function MembershipPage() {
    const user = useAuthStore(s => s.user);
    const [account, setAccount] = useState<Account>();
    const [owner, setOwner] = useState(user?.id);
    const location = useLocation();
    useEffect(() => {
        if (account && location.hash === "#redeem-member") document.getElementById("redeem-member")?.focus();
    }, [account, location]);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState<Preview>();
    const [error, setError] = useState("");
    const [revision, reload] = useState(0);
    useEffect(() => {
        let active = true;
        if (owner !== user?.id) {
            setAccount(undefined);
            setCode("");
            setPreview(undefined);
            setOwner(user?.id);
        }
        setError("");
        void api.service<Account>("/membership/me").then(value => {
            if (active) setAccount(value);
        }, () => { if (active) setError("会员信息读取失败"); });
        return () => { active = false; };
    }, [user?.id, revision, owner]);
    async function run(fn: () => Promise<void>) {
        const token = getToken();
        setBusy(true);
        try { await fn(); }
        catch (e) { if (token === getToken()) toast.error(e instanceof Error ? e.message : "请稍后重试"); }
        finally { setBusy(false); }
    }
    function estimate(intent: Intent) {
        void run(async () => {
            const token = getToken();
            setPreview(undefined);
            const result = await api.service<Preview>("/membership/preview", intent);
            if (token !== getToken() || user?.id !== useAuthStore.getState().user?.id) return;
            setCode(intent.code ?? "");
            setPreview({ ...result, intent, request: crypto.randomUUID() });
            document.getElementById("membership-top")?.scrollIntoView();
        });
    }
    async function confirm(p: Preview) {
        const token = getToken();
        try {
            await api.service("/membership/confirm", { ...p.intent, request:p.request, receipt:p.receipt });
        } catch (e) {
            if (token !== getToken()) return;
            if (e instanceof ApiError && e.status < 500) {
                if (e.status === 409) reload(n => n + 1);
                throw e;
            }
            const result = await api.service<{id:string|null}>("/membership/requests/" + p.request);
            if (!result.id) throw new Error("尚未查到订单，请用当前确认页重试");
        }
        if (token !== getToken()) return;
        setPreview(undefined);
        setCode("");
        reload(n => n + 1);
        void useWalletStore.getState().refresh();
        void useSiteStore.getState().refresh();
        toast.success("会员权益已更新");
    }
    if (error) return <Button variant="ghost" onClick={() => reload(n => n + 1)}>{error}，点击重试</Button>;
    if (!account || owner !== user?.id) return <p className="p-6">正在读取会员信息…</p>;
    const r = preview?.receipt;
    return <div id="membership-top" className="mx-auto max-w-5xl space-y-6 px-4 py-8 text-sm sm:px-8">
        <h1 className="text-2xl font-semibold">会员中心</h1>
        {preview && r && <section className="space-y-3 rounded-xl border border-primary p-5" aria-label="确认会员订单">
            <h2 className="font-semibold">{r.source}{r.operation} · {user?.email}</h2>
            <Benefits terms={preview.terms} />
            <p className="break-all">套餐版本 {r.plan} · {formatFen(preview.terms.price)} / {preview.terms.duration}{preview.terms.unit} · 折算基数 {formatFen(r.basis)}</p>
            {r.previous && <p>原到期时间 {date(r.previous)}</p>}
            <p>预计有效期 {date(preview.start)} 至 {date(preview.end)}（北京时间）</p>
            {preview.parts.map(part => <p key={part.id} className="break-all text-destructive">
                {part.id} · {date(part.start)} 至 {date(part.end)} · 剩余 {(part.remaining / 3600).toFixed(2)} 小时
                · 基数 {formatFen(part.basis)} · 抵扣 {formatFen(part.amount)} {!part.basis && "赠送期将失效，抵扣为零"}
            </p>)}
            {preview.parts.length > 0 && <p>折算合计后按分取整，明细逐项显示可能有尾差。换级后原期次结清。</p>}
            <p>换级结清 {formatFen(r.offset)} · 专用余额 {formatFen(r.before)} · 共抵扣 {formatFen(r.used)} · 专用余额结余 {formatFen(r.after)}</p>
            <p>会员购买或兑换后不支持退款。退订后权益保留至已购最后一期到期。续费、换级或兑换新会员码将恢复续费提醒。</p>
            <p className="font-medium">钱包支付 {formatFen(r.cash)} · 支付后余额 {formatFen(r.wallet)}</p>
            {r.wallet < 0 ? <Button asChild><Link to="/recharge" target="_blank" rel="noopener">还差 {formatFen(-r.wallet)}，去充值</Link></Button> :
                <Button disabled={busy} onClick={() => void run(() => confirm(preview))}>确认{r.operation}</Button>}
            <Button variant="ghost" disabled={busy} onClick={() => estimate(preview.intent)}>重新试算</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>取消</Button>
        </section>}
        <section className="space-y-3 rounded-xl bg-muted/60 p-5">
            {account.current ? <Benefits terms={account.current} /> : <h2>普通用户</h2>}
            {account.ends && account.last_order && <div className="space-y-2">
                <p>{account.unsubscribed ? "已退订，续费提醒已关闭。权益保留至 " : "有效期至 "}{date(account.ends)}（北京时间）</p>
                <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
                    const subscribed = account.unsubscribed;
                    if (!await confirmAction({
                        title: subscribed ? "重新订阅" : "退订会员",
                        description: subscribed ? "重新订阅将恢复续费提醒，不扣款，不延长有效期。"
                            : "退订后不退款，已购权益保留至 " + date(account.ends!) + "（北京时间），不再发送续费提醒。",
                        confirmText: subscribed ? "确认订阅" : "确认退订",
                    })) return;
                    void run(async () => {
                        try {
                            await api.service("/membership/subscription", { last_order: account.last_order, subscribed });
                            if (owner === useAuthStore.getState().user?.id) toast.success(subscribed ? "已恢复续费提醒" : "已退订，已购权益继续有效");
                        } finally {
                            reload(n => n + 1);
                        }
                    });
                }}>{account.unsubscribed ? "重新订阅" : "退订会员"}</Button>
            </div>}
            <p>会员专用余额 {formatFen(account.credit)} · 仅抵扣会员费，手动续费</p>
            <div className="flex flex-wrap gap-2"><Input id="redeem-member" className="max-w-xs" placeholder="输入会员码" autoComplete="off" disabled={busy} value={code} onChange={e => {setCode(e.target.value); setPreview(undefined);}} />
                <Button disabled={busy || !code.trim()} variant="outline" onClick={() => estimate({code:code.trim()})}>预览兑换</Button>
                <Button variant="ghost" asChild><Link to="/recharge#redeem-code">兑换充值码</Link></Button></div>
        </section>
        <p>电商视频与普通画布共用权益，普通价、折后价和专属价取最低。换级立即生效，原有各期结清，抵扣余款留在会员专用余额。</p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{account.plans.map(plan => <section key={plan.id} className="flex min-w-0 flex-col gap-4 rounded-xl border p-4 wrap-anywhere sm:p-5">
            <Benefits terms={plan.terms} />
            <Button disabled={busy} variant="outline" className="mt-auto h-auto whitespace-normal" onClick={() => estimate({plan:plan.id})}>
                {formatFen(plan.terms.price)} / {plan.terms.duration}{plan.terms.unit} · 预览
            </Button>
        </section>)}</div>
        {!account.plans.length && <p>暂无在售套餐，已购权益和有效会员码仍可使用。</p>}
        <h2 className="text-lg font-semibold">会员订单</h2>
        {account.orders.map(o => <details key={o.id} className="break-words border-b pb-3">
            <summary className="cursor-pointer">{o.terms.name} · {o.receipt.source}{o.receipt.operation} · {o.state} · 已省 {formatFen(o.saved)} · {date(o.ends)} 到期</summary>
            <p className="my-2"><span className="select-all break-all">{o.id}</span> · 钱包支付 {formatFen(o.receipt.cash)} · 抵扣 {formatFen(o.receipt.used)} · {date(o.starts)} 生效</p>
            <Benefits terms={o.terms} />
        </details>)}
        <h2 className="text-lg font-semibold">专用余额流水</h2>
        {account.entries.map(e => <p key={e.purchase + e.kind}>{date(e.created)} · {e.kind} {formatFen(e.delta)} · 结余 {formatFen(e.balance)}</p>)}
    </div>;
}
