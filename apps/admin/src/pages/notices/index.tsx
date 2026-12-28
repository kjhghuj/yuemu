import { useState } from "react";
import { api } from "@infinite-canvas/yumu-client";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { confirmAction } from "@workbench/services/confirmation";
import { AdminPage, ListState, useAdminAction, useAdminList } from "../../components/admin-ui";

const blank = { title: "", body: "", audience: "全站", accounts: [] as string[], tier: null as string | null,
    target: "", start: null as string | null, end: null as string | null, banner: true, pinned: false };
type Row = typeof blank & { id: string; status: string; reads: number };
const path = "/admin/announcements";
const load = () => api.service<{ tiers: Record<string, string>; items: Row[] }>(path);
function local(value: string | null) {
    if (!value) return "";
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function NoticesPage() {
    const { data, failed, reload } = useAdminList(load);
    const { busy, run } = useAdminAction();
    const [form, set] = useState<typeof blank & { id?: string }>(blank);
    const [accounts, setAccounts] = useState("");
    const [records, setRecords] = useState<{key:string;email:string;title:string;created:string;seen:boolean}[]>();
    const edit = (item: typeof form) => {
        set(item);
        setAccounts(item.accounts.join(", "));
    };
    async function save(publish: boolean) {
        if (publish && !await confirmAction({
            title: form.id ? "发布并替换原公告" : "发布公告", confirmText: "确认发布",
            description: [form.title, form.audience, form.audience === "指定用户" ? accounts : data?.tiers[form.tier ?? ""],
                local(form.start) || "立即", local(form.end) || "长期", form.target].filter(Boolean).join("\n"),
        })) return;
        void run(() => api.service(path, { ...form, publish, replaces: form.id,
            accounts: form.audience === "指定用户" ? accounts.split(/[,，\s]+/).filter(Boolean) : [],
            tier: form.audience === "指定等级" ? form.tier : null }),
            publish ? "公告已发布" : "已存草稿", () => { edit(blank); reload(); });
    }
    return <AdminPage title="公告管理" description="正文使用纯文本。预约时间按当前设备时区填写。">
        <div className="grid grid-cols-1 gap-4 rounded-xl border p-3 text-sm wrap-anywhere sm:p-5 [&_select]:max-w-full">
            <Input placeholder="公告标题" aria-label="公告标题" value={form.title} onChange={e => set({ ...form, title: e.target.value })} />
            <Textarea placeholder="公告正文" aria-label="公告正文" value={form.body} onChange={e => set({ ...form, body: e.target.value })} />
            <div className="flex flex-wrap items-center gap-4 [&_select]:rounded-md [&_select]:border [&_select]:bg-popover [&_select]:p-2">
                <select aria-label="受众" value={form.audience} onChange={e => set({ ...form, audience: e.target.value })}>
                    {["全站","已登录","非会员","有效会员","指定等级","指定用户"].map(x => <option key={x}>{x}</option>)}
                </select>
                {form.audience === "指定等级" && <select aria-label="会员等级" value={form.tier ?? ""} onChange={e => set({ ...form, tier: e.target.value || null })}>
                    <option value="">选择等级</option>{Object.entries(data?.tiers ?? {}).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>}
                {form.audience === "指定用户" && <Input placeholder="用户编号，多个用逗号分隔" value={accounts} onChange={e => setAccounts(e.target.value)} />}
                <select aria-label="跳转目标" value={form.target} onChange={e => set({ ...form, target: e.target.value })}>
                    {Object.entries({"":"不跳转","/membership":"会员中心","/account":"账号","/billing":"账单","/recharge":"充值","/history":"作品","/canvas":"项目"}).map(([url, name]) => <option key={url} value={url}>{name}</option>)}
                </select>
                {(["start","end"] as const).map(k => <label key={k}>{k === "start" ? "生效" : "到期"}
                    <Input type="datetime-local" value={local(form[k])} onChange={e => set({ ...form, [k]: e.target.value ? new Date(e.target.value).toISOString() : null })} /></label>)}
                {(["banner","pinned"] as const).map(k => <label key={k}><input type="checkbox" checked={form[k]} onChange={e => set({ ...form, [k]: e.target.checked })} /> {k === "banner" ? "顶部横幅" : "置顶"}</label>)}
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">{["桌面预览","手机预览"].map(label => <div key={label} className="min-w-0 rounded-lg bg-muted p-3 text-center">
                <small>{label}</small><strong className="block break-words">{form.title}</strong><p className="whitespace-pre-wrap break-words">{form.body}</p>
            </div>)}</div>
            <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => save(true)}>发布公告</Button>
                <Button variant="outline" disabled={busy} onClick={() => save(false)}>保存草稿</Button>
                <Button variant="ghost" onClick={() => edit(blank)}>清空</Button></div>
        </div>
        <ListState data={data} failed={failed} onRetry={reload}>{data?.items.map(row => <div key={row.id} className="flex flex-wrap items-center gap-3 border-b py-3 text-sm">
            <strong className="mr-auto">{row.title}</strong>{row.audience} · {row.status} · {row.reads} 人已读
            {row.status !== "已撤回" && <><Button variant="outline" onClick={() => edit(row)}>编辑</Button>
                <Button disabled={busy} variant="ghost" onClick={async () => {
                    if (!await confirmAction({ title: "撤回公告", description: row.title, confirmText: "确认撤回", destructive: true })) return;
                    void run(() => api.service(path + "/" + row.id + "/withdraw", {}), "已撤回", reload);
                }}>撤回</Button></>}
        </div>)}</ListState>
        <details className="my-5 space-y-3 text-sm">
            <summary className="cursor-pointer font-semibold">查询个人消息记录</summary>
            <form className="flex flex-wrap gap-2" onSubmit={e => {
                e.preventDefault();
                const input = new FormData(e.currentTarget);
                const query = new URLSearchParams({ account:String(input.get("account")), event:String(input.get("event")) });
                void run(async () => setRecords(await api.service<NonNullable<typeof records>>("/admin/messages?" + query)), "查询完成");
            }}>
                <Input className="max-w-xs" name="account" placeholder="完整账号邮箱" />
                <Input className="max-w-xs" name="event" placeholder="业务编号或事件类型" />
                <Button disabled={busy}>查询</Button>
            </form>
            {records?.length === 0 && <p>没有匹配的消息</p>}
            {records?.map(r => <p key={r.email + r.key} className="break-words">{new Date(r.created).toLocaleString()} · {r.email} · {r.title} · {r.seen ? "已读" : "未读"} · {r.key}</p>)}
        </details>
    </AdminPage>;
}
