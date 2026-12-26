import { CanvasRuns } from "./components/canvas-runs";
import { SavorPrices } from "./components/savor-prices";
import { useEffect, useState } from "react";
import { Check, Plus, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { development, loadRouting, saveRouting, type RelayRouting, relayRequest, type Relay, type RelayModel } from "@infinite-canvas/yumu-client";

const types = { text: "文本", image: "图片", video: "视频", audio: "音频", other: "待分类", "3d": "3D", search: "联网搜索", upscale: "超分", asr: "语音识别", separation: "音频分离", extension: "其他专用入口" };
const newModel = (model: string): RelayModel => ({
    model, name: model, capability: "other", price: 0, cost: 0, unit: "call", published: false,
});

export default function RelaysPage() {
    const [rows, setRows] = useState<Relay[]>([]);
    const [usage, setUsage] = useState<{ model: string; calls: number; estimate: number | null; unknown: number }[]>([]);
    const [routing, setRouting] = useState<RelayRouting>();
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
    useEffect(() => { void run(async () => {
        const rows = await relayRequest<Relay[]>("/admin/relays");
        setRows(rows);
        const requested = new URLSearchParams(location.search).get("channel");
        setIndex(Math.max(0, rows.findIndex((item) => item.id === requested)));
        setRouting(await loadRouting());
    }); }, []);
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
                <h1 className="text-xl font-semibold">渠道管理</h1>
                <p className="mt-1 text-sm text-muted-foreground">分别配置渠道密钥与模型。开发环境可以试用已分类的模型，测试和生产只提供已发布模型。</p>
            </div>
            <details className="text-sm" onToggle={e => {
                if (e.currentTarget.open) void run(async () => setUsage(await relayRequest<typeof usage>("/admin/relays/director-usage")));
            }}>
                <summary className="cursor-pointer">导演调用成本（含未下单，按采购价估算，不计入用户账单）</summary>
                {!usage.length && !busy && <p>暂无调用记录</p>}
                {usage.map(item => <p key={item.model}>{item.model} · {item.calls} 次 · 已知成本 {item.estimate ?? 0} 分 · {item.unknown} 次待核对</p>)}
            </details>
            {routing && <fieldset disabled={busy} className="space-y-2">
                <legend className="text-sm font-medium">电商导演与视频生成</legend>
                <p className="text-xs text-muted-foreground">先保存渠道，再选择支持视频理解的文本模型和支持参考视频的生成模型。测试与生产仅列出已验证导演能力的文本模型。选择中转站后使用对应渠道的模型售价，每张电商订单按次或按原片秒数结算。</p>
                <div className="flex flex-wrap items-end gap-4">
                    {(["glm", "wan"] as const).map((role) => <label key={role} className="grid gap-1 text-sm">
                        {role === "glm" ? "导演" : "视频"}
                        <select className="h-9 max-w-xs rounded-md border border-input bg-background px-2" value={routing[role]}
                            onChange={(e) => setRouting({ ...routing, [role]: e.target.value })}>
                            <option value="">未指定默认模型</option>
                            {routing[role] && !routing.choices.some((c) => c.role === role && c.id === routing[role]) &&
                                <option disabled value={routing[role]}>已停用，请重新选择</option>}
                            {routing.choices.filter((c) => c.role === role).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                    </label>)}
                    {routing.wan && <select aria-label="视频处理方式" className="h-9 rounded-md border border-input bg-background px-2" value={routing.video_mode}
                        onChange={(e) => setRouting({ ...routing, video_mode: e.target.value as RelayRouting["video_mode"] })}>
                        <option value="happywan">整片生成</option><option value="wan3">分段生成</option>
                    </select>}
                    <Button variant="outline" onClick={() => void run(async () => {
                        setRouting(await saveRouting(routing));
                        setNotice("已保存电商模型。旧预览需要重新确认。");
                    })}>保存电商模型</Button>
                </div>
            </fieldset>}
            <CanvasRuns />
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
                        setRouting(await loadRouting());
                        setNotice("已保存。画布重新获得焦点后更新模型列表。");
                    })}><Check />保存当前渠道</Button>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Input className="max-w-xs sm:mr-auto" placeholder="搜索模型 ID 或名称" value={filter} onChange={(e) => setFilter(e.target.value)} />
                    <Input className="max-w-56" placeholder="手动填写模型 ID" value={modelId} onChange={(e) => setModelId(e.target.value)} />
                    <Button variant="outline" disabled={!modelId.trim()} onClick={() => add([modelId.trim()])}><Plus />添加</Button>
                </div>
                {row.provider === "savorheart" && <SavorPrices models={row.models} />}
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
                                    {m.capability === "video" && <details className="text-xs">
                                        <summary>电商视频参数</summary>
                                        <select aria-label="生成方式" className="bg-background" value={m.video_mode ?? ""}
                                            onChange={e => change(m, { video_mode: e.target.value as RelayModel["video_mode"] || null })}>
                                            <option value="">跟随平台</option><option value="happywan">全片</option><option value="wan3">分段</option>
                                        </select>
                                        <p>不勾选时使用平台全部选项</p>
                                        {(["resolutions", "ratios"] as const).map(key => <div key={key} className="flex max-w-48 flex-wrap gap-1">
                                            {(key === "resolutions" ? ["480p", "720p", "1080p"] : ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"]).map(value => {
                                                const active = m[key] ?? [];
                                                return <label key={value}><input type="checkbox" checked={active.includes(value)}
                                                    onChange={e => change(m, { [key]: e.target.checked ? [...active, value] : active.filter(x => x !== value) })} />{value}</label>;
                                            })}
                                        </div>)}
                                    </details>}
                                    {m.capability === "text" && <label className="flex items-center gap-1 text-xs">
                                        <Switch checked={!!m.director_verified} onCheckedChange={(director_verified) => change(m, { director_verified })} />
                                        已验证导演能力
                                    </label>}
                                    {development && m.capability === "text" && <label className="flex items-center gap-1 text-xs">
                                        <Switch checked={!!m.director_upload} onCheckedChange={(director_upload) => change(m, { director_upload })} />
                                        导演令牌支持直传
                                    </label>}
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
                                <td><Switch aria-label={"发布 " + m.name} checked={m.published} disabled={!(["text", "image", "video", "audio"].includes(m.capability))} onCheckedChange={(published) => change(m, { published })} /></td>
                            </tr>)}</tbody>
                    </table>
                    {!row.models.length && <p className="py-8 text-center text-sm text-muted-foreground">填写密钥后拉取列表，或手动添加模型。</p>}
                </div>
            </fieldset>}
        </section>
    );
}
