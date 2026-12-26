import { useEffect, useState } from "react";
import { Check, Plus, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { relayRequest, type Relay, type RelayModel } from "@infinite-canvas/yumu-client";

const types = { text: "文本", image: "图片", video: "视频", audio: "音频", other: "其他 / 待分类" };
const newModel = (model: string): RelayModel => ({
    model, name: model, capability: "other", price: 0, cost: 0, unit: "call", published: false,
});

export default function RelaysPage() {
    const [rows, setRows] = useState<Relay[]>([]);
    const [index, setIndex] = useState(0);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [filter, setFilter] = useState("");
    const [modelId, setModelId] = useState("");
    const row = rows[index];
    async function run(action: () => Promise<void>) {
        setBusy(true);
        setNotice("");
        try { await action(); }
        catch (error) { setNotice(error instanceof Error ? error.message : "操作失败"); }
        finally { setBusy(false); }
    }
    useEffect(() => { void run(async () => setRows(await relayRequest<Relay[]>("/admin/relays"))); }, []);
    const patch = (values: Partial<Relay>) => setRows((all) => all.map((item, i) => i === index ? { ...item, ...values } : item));
    const change = (model: RelayModel, values: Partial<RelayModel>) =>
        patch({ models: row.models.map((item) => item === model ? { ...item, ...values } : item) });
    const add = (ids: string[]) => {
        const existing = new Set(row.models.map((m) => m.model));
        const added = ids.filter((id) => id && !existing.has(id)).map(newModel);
        patch({ models: [...added, ...row.models] });
        setFilter("");
        setModelId("");
        setNotice("新增 " + added.length + " 个模型。请确认分类和价格后保存。");
    };
    return (
        <section className="mx-auto w-full max-w-6xl space-y-5">
            <div>
                <h1 className="text-xl font-semibold">模型中转站</h1>
                <p className="mt-1 text-sm text-muted-foreground">分别配置渠道密钥与模型。开发环境可以试用已分类的模型，测试和生产只提供已发布模型。</p>
            </div>
            <nav className="flex flex-wrap gap-4 border-b border-border">
                {rows.map((item, i) => (
                    <button key={item.id} disabled={busy} aria-pressed={index === i} className="border-b-2 border-transparent py-2 text-sm text-muted-foreground aria-pressed:border-primary aria-pressed:text-foreground"
                        onClick={() => { setIndex(i); setFilter(""); setNotice(""); setModelId(""); }}>
                        {item.name} · {item.models.length}
                    </button>
                ))}
            </nav>
            <p role="status" className="text-sm">{notice}</p>
            {row && <fieldset disabled={busy} className="min-w-0 space-y-5">
                <div className="flex flex-wrap items-end gap-3">
                    <label className="space-y-2 text-sm">分组名
                        <Input value={row.name} onChange={(e) => patch({ name: e.target.value })} />
                    </label>
                    <Button variant="outline" onClick={() => void run(async () => {
                        const created = await relayRequest<Relay>("/admin/relays?provider=" + row.provider, {});
                        setRows([...rows, created]);
                        setIndex(rows.length);
                        setFilter("");
                        setModelId("");
                    })}><Plus />为本站新增密钥分组</Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-2 text-sm">服务地址
                        <Input value={row.endpoint} onChange={(e) => patch({ endpoint: e.target.value })} />
                    </label>
                    <label className="space-y-2 text-sm">API Key
                        <Input autoComplete="new-password" type="password" value={row.key || ""} placeholder={row.configured ? "已配置，留空沿用" : "填写渠道密钥"} onChange={(e) => patch({ key: e.target.value })} />
                    </label>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <label className="mr-auto flex items-center gap-2 text-sm"><Switch checked={row.enabled} onCheckedChange={(enabled) => patch({ enabled })} />启用渠道</label>
                    <Button variant="outline" onClick={() => void run(async () => add(await relayRequest<string[]>("/admin/relays/" + row.id + "/discover", row)))}>
                        <RefreshCw />拉取模型
                    </Button>
                    <Button onClick={() => void run(async () => {
                        const saved = await relayRequest<Relay[]>("/admin/relays/" + row.id, row, "PUT");
                        setRows((all) => all.map((item) => item.id === row.id ? saved.find((v) => v.id === row.id)! : item));
                        setNotice("已保存。画布重新获得焦点后更新模型列表。");
                    })}><Check />保存当前渠道</Button>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Input className="max-w-xs sm:mr-auto" placeholder="搜索模型 ID 或名称" value={filter} onChange={(e) => setFilter(e.target.value)} />
                    <Input className="max-w-56" placeholder="手动填写模型 ID" value={modelId} onChange={(e) => setModelId(e.target.value)} />
                    <Button variant="outline" disabled={!modelId.trim()} onClick={() => add([modelId.trim()])}><Plus />添加</Button>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[780px] text-left text-sm">
                        <thead className="text-muted-foreground"><tr>{["模型 ID", "发布名称", "能力", "单位", "采购价（分）", "售价（分）", "发布"].map((s) => <th key={s} className="py-3 font-medium">{s}</th>)}</tr></thead>
                        <tbody>{row.models.filter((m) => (m.model + m.name).toLowerCase().includes(filter.toLowerCase())).map((m) =>
                            <tr key={m.model} className="border-t border-border [&>td]:py-2 [&>td]:pr-2">
                                <td className="max-w-56 break-all">{m.model}</td>
                                <td><Input aria-label="发布名称" value={m.name} onChange={(e) => change(m, { name: e.target.value })} /></td>
                                <td><select className="bg-background" aria-label="模型能力" value={m.capability} onChange={(e) => {
                                    const capability = e.target.value as RelayModel["capability"];
                                    change(m, { capability, unit: capability === "image" ? "image" : capability === "video" ? "second" : "call", published: false });
                                }}>{Object.entries(types).map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select>
                                    {row.provider === "beeftv" && m.capability === "audio" &&
                                        <select className="bg-background" aria-label="音频操作" value={m.audio_mode || "synthesize"}
                                            onChange={(e) => change(m, { audio_mode: e.target.value as RelayModel["audio_mode"] })}>
                                            <option value="synthesize">语音合成</option><option value="generate">音乐生成</option>
                                        </select>}
                                </td>
                                <td><select className="bg-background" aria-label="计费单位" value={m.unit} onChange={(e) => change(m, { unit: e.target.value as RelayModel["unit"] })}>
                                    <option value="call">次</option>{m.capability === "image" && <option value="image">张</option>}{m.capability === "video" && <option value="second">秒</option>}
                                </select></td>
                                {(["cost", "price"] as const).map((key) => <td key={key}><Input className="w-24" aria-label={key === "cost" ? "采购价" : "售价"} type="number" min="0" value={m[key]} onChange={(e) => change(m, { [key]: Number(e.target.value) })} /></td>)}
                                <td><Switch aria-label={"发布 " + m.name} checked={m.published} disabled={m.capability === "other"} onCheckedChange={(published) => change(m, { published })} /></td>
                            </tr>)}</tbody>
                    </table>
                    {!row.models.length && <p className="py-8 text-center text-sm text-muted-foreground">填写密钥后拉取列表，或手动添加模型。</p>}
                </div>
            </fieldset>}
        </section>
    );
}
