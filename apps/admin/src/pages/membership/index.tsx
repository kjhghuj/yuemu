import { useState } from "react";
import { api, formatFen, type MemberPlan, type MemberRule, type MemberTerms } from "@infinite-canvas/yumu-client";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { confirmAction, promptInput } from "@workbench/services/confirmation";
import { AdminPage, ListState, useAdminAction, useAdminList } from "../../components/admin-ui";

const url = "/admin/membership/plans";
type Model = Pick<MemberRule, "model" | "spec" | "unit"> & { base: number; cost: number | null };
const load = () => api.service<{ plans: MemberPlan[]; models: Model[]; days: number[] }>(url);
const blank: MemberTerms = { name: "", badge: "皇冠", color: "#b47a27", rank: 0, duration: 1, unit: "月", price: 0, rules: [] };
const describe = (t: MemberTerms) => t.name + " · " + t.duration + t.unit + " · " + formatFen(t.price);

export default function MembershipPage() {
    const { data, failed, reload } = useAdminList(load);
    const { busy, run } = useAdminAction();
    const [codes, setCodes] = useState<string[]>([]);
    const [terms, set] = useState(blank);
    const [source, setSource] = useState<MemberPlan>();
    const [tier, setTier] = useState<string>();
    const patch = (values: Partial<MemberTerms>) => set({ ...terms, ...values });
    function edit(row?: MemberPlan, extra = false) {
        setSource(extra ? undefined : row);
        setTier(row?.tier);
        set(row?.terms ?? blank);
    }
    async function save(publish: boolean) {
        const rules = (t: MemberTerms) => t.rules.map(r =>
            [r.model, r.spec, r.discount / 1000 + " 折", r.price == null ? "" : formatFen(r.price), r.exclusive ? "专属" : ""].filter(Boolean).join(" ")
        ).join("、") || "无模型优惠";
        if (publish && !await confirmAction({
            title: "发布会员套餐", confirmText: "确认发布",
            description: [source && "原套餐 " + describe(source.terms) + " · " + rules(source.terms),
                "发布 " + describe(terms) + " · " + rules(terms),
                "同等级在售套餐将同步名称、标识和模型权益。已购期次和已发会员码保持原版本。"].filter(Boolean).join("\n"),
        })) return;
        void run(() => api.service(url, { tier, previous: source?.id, terms, publish }),
            publish ? "已发布新版本" : "草稿已保存", () => { edit(); reload(); });
    }
    async function stop(item: MemberPlan, whole: boolean) {
        if (!await confirmAction({
            title: "停售会员套餐", description: whole ? "将停售「" + item.terms.name + "」等级的全部套餐。" : describe(item.terms),
            confirmText: "确认停售", destructive: true,
        })) return;
        void run(() => api.service(url + "/" + item.id + "/stop?whole=" + whole, {}), "已停售", reload);
    }
    function simulate() {
        void run(async () => {
            const value = await api.service<{ start:string; end:string; accounts:number; total:number; covered:number }>(
                "/admin/membership/simulation", terms);
            const date = (s:string) => new Date(s).toLocaleString("zh-CN",{ timeZone:"Asia/Shanghai" });
            await confirmAction({
                title: "期限与本月试算", notice: true, confirmText: "知道了",
                description: [`现在开通（北京时间） ${date(value.start)} 至 ${date(value.end)}`,
                    `本月已结算且未退款的适用账号 ${value.accounts} 个，按历史原价合计可省 ${formatFen(value.total)}。`,
                    `其中 ${value.covered} 个账号的节省金额达到该套餐售价。未按期限外推。`].join("\n"),
            });
        }, "已完成试算");
    }
    async function issue(plan: MemberPlan) {
        const count = Number(await promptInput({ title: "发码数量", description: describe(plan.terms), confirmText: "下一步" }, "1"));
        if (!Number.isSafeInteger(count) || count < 1) return;
        const input = await promptInput({ title: "每张折算价值（分）", description: "留空按原价，填 0 为赠送。", confirmText: "下一步" });
        if (input == null) return;
        const value = input.trim() ? Number(input) : null;
        if (value != null && (!Number.isSafeInteger(value) || value < 0)) return;
        if (!await confirmAction({
            title: "发放会员码", confirmText: "确认发放",
            description: describe(plan.terms) + "，共 " + count + " 张，每张折算 " + formatFen(value ?? plan.terms.price) + "。",
        })) return;
        void run(async () => {
            const result = await api.service<{codes:string[];inventory:string[]}>(url.replace("/plans","/codes"), {plan:plan.id, count, value});
            setCodes(result.codes.map((code,i) => result.inventory[i] + "," + code));
        }, "会员码已生成，请立即保存");
    }
    return <AdminPage title="会员套餐" description="同一等级可设置多种期限。所有金额以分填写，折扣以万分比填写，9500 表示 95 折。">
        <ListState data={data} failed={failed} onRetry={reload}>
            <div className="grid grid-cols-1 gap-4 rounded-xl border p-3 text-sm wrap-anywhere sm:p-5 [&_select]:rounded-md [&_select]:border [&_select]:bg-popover [&_select]:p-2">
                <h2 className="font-semibold">{source ? "编辑版本" : tier ? "新增同等级套餐" : "新建等级"}</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 [&>label]:min-w-0">
                    <label>等级名称<Input value={terms.name} onChange={e => patch({name:e.target.value})} /></label>
                    <label>展示顺序<Input type="number" value={terms.rank} onChange={e => patch({rank:+e.target.value})} /></label>
                    <label>标识<div className="flex gap-1"><input type="color" value={terms.color} onChange={e => patch({color:e.target.value})} />
                        <select value={terms.badge} onChange={e => patch({badge:e.target.value as MemberTerms["badge"]})}>{["皇冠","星标","钻石"].map(x => <option key={x}>{x}</option>)}</select></div></label>
                    <label>期限<Input type="number" min={1} value={terms.duration || ""} onChange={e => patch({duration:+e.target.value})} /></label>
                    <label>单位<select className="block" value={terms.unit} onChange={e => patch({unit:e.target.value as MemberTerms["unit"]})}>{["天","月","年"].map(x => <option key={x}>{x}</option>)}</select></label>
                    <label>售价（分）<Input type="number" min={1} value={terms.price || ""} onChange={e => patch({price:+e.target.value})} /></label>
                </div>
                {terms.rules.filter(r => !data?.models.some(m => m.model === r.model && m.spec === r.spec && m.unit === r.unit)).map(r =>
                    <p key={r.model + r.spec}>{r.model} · {r.spec} 已不可用 <Button variant="outline" onClick={() => patch({rules:terms.rules.filter(x => x !== r)})}>移除此规则</Button></p>)}
                <p>勾选专属后，该模型的所有规格仅限拥有其专属权益的会员调用。优惠只取最低价。</p>
                {data?.models.map(m => {
                    const idx = terms.rules.findIndex(r => r.model === m.model && r.spec === m.spec && r.unit === m.unit);
                    const rule = terms.rules[idx];
                    const actual = rule ? Math.min(m.base, rule.price ?? m.base, Math.round(m.base * rule.discount / 10000)) : m.base;
                    const update = (value: Partial<MemberRule>) => patch({rules: terms.rules.map((r,i) => i === idx ? {...r,...value} : r)});
                    return <div key={JSON.stringify(m)} className="flex flex-wrap items-center gap-4 border-t pt-3">
                        <label className="mr-auto"><input type="checkbox" checked={!!rule} onChange={e => patch({rules: e.target.checked ?
                            [...terms.rules, {model:m.model,spec:m.spec,unit:m.unit,discount:10000,price:null,exclusive:false}] : terms.rules.filter(r => r !== rule)})} /> {m.model} · {m.spec} · {m.unit}</label>
                        {rule && <><label>折扣<Input className="w-28" type="number" value={rule.discount || ""} onChange={e => update({discount:+e.target.value})} /></label>
                            <label>专属价（分）<Input className="w-28" type="number" value={rule.price ?? ""} onChange={e => update({price:e.target.value ? +e.target.value : null})} /></label>
                            <label><input type="checkbox" checked={rule.exclusive} onChange={e => update({exclusive:e.target.checked})} /> 专属</label></>}
                        <span>原价 {formatFen(m.base)} · 单位试算 {formatFen(actual)} · 成本 {m.cost == null ? "未知" : formatFen(m.cost)}</span>
                        {(m.cost == null || actual < m.cost) && <span className="text-destructive">请复核成本</span>}
                    </div>;
                })}
                <div className="flex flex-wrap gap-2"><Button disabled={busy} variant="outline" onClick={simulate}>预览期限与本月试算</Button>
                    <Button disabled={busy} onClick={() => save(false)}>保存草稿</Button>
                    <Button disabled={busy} variant="outline" onClick={() => save(true)}>确认发布</Button>
                    <Button variant="ghost" onClick={() => edit()}>新建等级</Button></div>
            </div>
            {data && <form className="my-4 flex flex-wrap items-center gap-3" onSubmit={e => {
                e.preventDefault();
                const text = String(new FormData(e.currentTarget).get("days")).trim();
                const days = text ? text.split(/[,，\s]+/).map(Number) : [];
                void run(() => api.service("/admin/membership/reminders", days), "提醒设置已保存", reload);
            }}>
                <label>提前提醒天数（逗号分隔，0 为到期，留空关闭）<Input key={String(data.days)} name="days" defaultValue={data.days.join(",")} /></label>
                <Button disabled={busy} variant="outline">保存提醒</Button>
            </form>}
            {codes.length > 0 && <section className="my-4"><p>会员码仅显示一次，请立即复制保存。</p>
                <textarea readOnly className="w-full rounded-md border bg-background p-3" value={codes.join("\n")} onFocus={e => e.target.select()} />
                <Button variant="outline" onClick={() => {
                    const url = URL.createObjectURL(new Blob(["\uFEFF库存编号,会员码\n", codes.join("\n")], {type:"text/csv;charset=utf-8"}));
                    const file = document.createElement("a");
                    file.href = url;
                    file.download = "会员码.csv";
                    file.click();
                    URL.revokeObjectURL(url);
                }}>导出本批次</Button>
                <Button variant="ghost" onClick={() => setCodes([])}>隐藏</Button></section>}
            {data?.plans.map(item => <div key={item.id} className="flex flex-wrap items-center gap-2 border-b py-3 text-sm">
                <span className="mr-auto">{describe(item.terms)} · {item.state}</span>
                <Button variant="outline" onClick={() => edit(item)}>编辑</Button>
                <Button variant="ghost" onClick={() => edit(item,true)}>新增期限</Button>
                {item.state === "在售" && <><Button disabled={busy} variant="outline" onClick={() => issue(item)}>生成会员码</Button><Button variant="ghost" onClick={() => stop(item,false)}>停售套餐</Button><Button variant="ghost" onClick={() => stop(item,true)}>停售等级</Button></>}
            </div>)}
        </ListState>
    </AdminPage>;
}
