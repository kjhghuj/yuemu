import { useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { confirmAction } from "@workbench/services/confirmation";
import { api, formatFen, type MemberOrder, type MemberEntry } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, useAdminAction, useAdminList } from "../../components/admin-ui";

type Batch = { batch:string; plan:string; value:number; issuer:string; issued:number; used:number };
const load = () => api.service<{orders:MemberOrder[]; stock:{batch:string;inventory:string;used_by?:string;disabled:boolean}[]; entries:MemberEntry[]; batches:Batch[]}>("/admin/membership/orders");
const date = (value:string) => new Date(value).toLocaleString();

export default function MemberOrdersPage() {
    const { data, failed, reload } = useAdminList(load);
    const { busy, run } = useAdminAction();
    const [source, filter] = useState("");
    const [search, query] = useState("");
    return <AdminPage title="会员订单" description="会员不支持退款。退订只停止续费提醒，已购权益保留至最后一期到期。">
        <ListState data={data} failed={failed} onRetry={reload}>
            <div className="flex flex-wrap gap-2">
                <Input className="max-w-sm" value={search} onChange={e => query(e.target.value)} placeholder="邮箱、账号、订单或批次编号" />
                {["","钱包","会员码"].map(x => <Button key={x} variant={source === x ? "default" : "outline"} onClick={() => filter(x)}>{x || "全部"}</Button>)}
            </div>
            {data?.orders.filter(o => (!source || o.receipt.source === source) &&
                [o.email,o.owner,o.id,o.batch].some(x => x?.includes(search.trim()))).map(o =>
                <details key={o.id} className="space-y-2 wrap-anywhere border-b py-4 text-sm">
                    <summary className="cursor-pointer">{o.email} · {o.terms.name} · {o.receipt.source}{o.receipt.operation} · {o.state} · {formatFen(o.receipt.cash)}</summary>
                    <p>订单 {o.id} · 版本 {o.receipt.plan} {o.batch && " · 会员码批次 " + o.batch}</p>
                    <p>{date(o.starts)} 至 {date(o.ends)} · 原价 {formatFen(o.terms.price)} · 折算基数 {formatFen(o.receipt.basis)}</p>
                    <p>普通钱包 {formatFen(o.receipt.cash)} · 专用余额及换级抵扣 {formatFen(o.receipt.used)} · 剩余价值 {formatFen(o.residual)} · 已享优惠 {formatFen(o.saved)} · 在途 {o.pending} 笔</p>
                    {o.receipt.parts.map(p => <p key={p.id}>原订单 {p.id} · 折算 {formatFen(p.amount)}</p>)}
                    {data.entries.filter(e => e.purchase === o.id).map(e => <p key={e.kind}>{e.kind} · 专用余额变动 {formatFen(e.delta)} · 结余 {formatFen(e.balance)} · 钱包流水 {e.movement ?? "无"}</p>)}
                    {data.orders.filter(next => next.owner === o.owner && next.starts > o.starts).map(next => <p key={next.id}>后续订单 {next.id} · {next.state}</p>)}
                    {o.unsubscribed_at && <p>该期于 {date(o.unsubscribed_at)} 退订，已购期限不变。</p> }
                </details>)}
            <h2 className="mt-6 font-semibold">发码记录</h2>
            {data?.batches.map(b => <details className="wrap-anywhere border-b py-3 text-sm" key={b.batch}><summary className="cursor-pointer">批次 {b.batch} · 套餐版本 {b.plan} · 发放人 {b.issuer} · 每张折算 {formatFen(b.value)} · 已核销 {b.used} / {b.issued}</summary>
                {data.stock.filter(code => code.batch === b.batch).map(code => <p key={code.inventory} className="my-2">
                    库存 {code.inventory} · {code.used_by ? "核销账号 " + code.used_by : code.disabled ? "已停用" :
                        <Button variant="outline" disabled={busy} onClick={async () => {
                            if (!await confirmAction({
                                title: "停用会员码", description: "将停用库存编号为 " + code.inventory + " 的未核销会员码。",
                                confirmText: "确认停用", destructive: true,
                            })) return;
                            void run(() => api.service("/admin/membership/codes/" + code.inventory + "/disable", {}), "已停用", reload);
                        }}>停用</Button>}
                </p>)}
            </details>)}
        </ListState>
    </AdminPage>;
}
