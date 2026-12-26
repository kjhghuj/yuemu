import { useState } from "react";
import { api, formatFen, type MemberPlan, type MemberRule, type MemberTerms } from "@infinite-canvas/yumu-client";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { AdminPage, ListState, useAdminAction, useAdminList } from "../../components/admin-ui";

const url = "/admin/membership/plans";
type Model = Pick<MemberRule, "model" | "spec" | "unit"> & { base: number; cost: number | null };
const load = () => api.service<{ plans: MemberPlan[]; models: Model[]; days: number[] }>(url);
const blank: MemberTerms = { name: "", badge: "皇冠", color: "#b47a27", rank: 0, duration: 1, unit: "月", price: 0, rules: [] };
const describe = (t: MemberTerms) => t.name + " · " + t.duration + t.unit + " · " + formatFen(t.price);

export default function MembershipPage() {
    const { data, failed, reload } = useAdminList(load);
    const { busy, run } = useAdminAction();
    const [terms, set] = useState(blank);
    const [source, setSource] = useState<MemberPlan>();
    const [tier, setTier] = useState<string>();
    const patch = (values: Partial<MemberTerms>) => set({ ...terms, ...values });
    function edit(row?: MemberPlan, extra = false) {
        setSource(extra ? undefined : row);
        setTier(row?.tier);
        set(row?.terms ?? blank);
    }
    function save(publish: boolean) {
        if (publish && !window.confirm([source && "原套餐 " + describe(source.terms), "发布 " + describe(terms),
            "同等级在售套餐将同步名称、标识和模型权益。已购期次和已发会员码保持原版本。"].filter(Boolean).join("\n"))) return;
        void run(() => api.service(url, { tier, previous: source?.id, terms, publish }),
            publish ? "已发布新版本" : "草稿已保存", () => { edit(); reload(); });
    }
    function stop(item: MemberPlan, whole: boolean) {
        if (window.confirm("确认停售" + (whole ? "该等级的全部套餐" : describe(item.terms)) + "？"))
            void run(() => api.service(url + "/" + item.id + "/stop?whole=" + whole, {}), "已停售", reload);
    }
    return <AdminPage title="会员套餐" description="同一等级可设置多种期限。所有金额以分填写，折扣以万分比填写，9500 表示 95 折。">
        <ListState data={data} failed={failed} onRetry={reload}>
            <div className="grid gap-4 rounded-xl border p-5 text-sm [&_select]:rounded-md [&_select]:border [&_select]:bg-popover [&_select]:p-2">
                <h2 className="font-semibold">{source ? "编辑版本" : tier ? "新增同等级套餐" : "新建等级"}</h2>
                <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                    <label>等级名称<Input value={terms.name} onChange={e => patch({name:e.target.value})} /></label>
                    <label>展示顺序<Input type="number" value={terms.rank} onChange={e => patch({rank:+e.target.value})} /></label>
                    <label>标识<div className="flex gap-1"><input type="color" value={terms.color} onChange={e => patch({color:e.target.value})} />
                        <select value={terms.badge} onChange={e => patch({badge:e.target.value as MemberTerms["badge"]})}>{["皇冠","星标","钻石"].map(x => <option key={x}>{x}</option>)}</select></div></label>
                    <label>期限<Input type="number" min={1} value={terms.duration || ""} onChange={e => patch({duration:+e.target.value})} /></label>
                    <label>单位<select className="block" value={terms.unit} onChange={e => patch({unit:e.target.value as MemberTerms["unit"]})}>{["天","月","年"].map(x => <option key={x}>{x}</option>)}</select></label>
                    <label>售价（分）<Input type="number" min={1} value={terms.price || ""} onChange={e => patch({price:+e.target.value})} /></label>
                </div>
                <p>勾选专属后，只有包含该专属规格权益的会员可以调用。优惠只取最低价。</p>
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
                <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => save(false)}>保存草稿</Button>
                    <Button disabled={busy} variant="outline" onClick={() => save(true)}>确认发布</Button>
                    <Button variant="ghost" onClick={() => edit()}>新建等级</Button></div>
            </div>
            {data?.plans.map(item => <div key={item.id} className="flex flex-wrap items-center gap-2 border-b py-3 text-sm">
                <span className="mr-auto">{describe(item.terms)} · {item.state}</span>
                <Button variant="outline" onClick={() => edit(item)}>编辑</Button>
                <Button variant="ghost" onClick={() => edit(item,true)}>新增期限</Button>
                {item.state === "在售" && <><Button variant="ghost" onClick={() => stop(item,false)}>停售套餐</Button><Button variant="ghost" onClick={() => stop(item,true)}>停售等级</Button></>}
            </div>)}
        </ListState>
    </AdminPage>;
}
