import { ExpandableRow } from "../../components/expandable-row";
import { CanvasRuns } from "./components/canvas-runs";
import { ChannelPrices, type Price } from "./components/channel-prices";
import { useEffect, useState, type ReactNode } from "react";
import { Check, Plus, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { confirmAction } from "@workbench/services/confirmation";
import { ApiError, development, formatFen, loadRouting, saveRouting, type RelayRouting, relayRequest, type Relay, type RelayModel } from "@infinite-canvas/yumu-client";

type ModelUpdate = {
    models: RelayModel[];
    total: number;
    linked: number;
    classified: number;
    filled: number;
    missing: string[];
    price_error: string;
    prices: Price[];
};

const types = { text: "文本模型（分析）", video: "视频模型", image: "画图模型" };
const roles = { analysis: "文本模型 · 商品分析", glm: "文本模型 · 视频导演", wan: types.video, image: types.image };
const newModel = (model: string): RelayModel => ({
    model, public_id: "", name: model, capability: "other", cost: null, unit: "call", published: false,
});

export default function RelaysPage() {
    const [rows, setRows] = useState<Relay[]>([]);
    const [active, setActive] = useState<string[]>([]);
    const [usage, setUsage] = useState<{ model: string; calls: number; estimate: number | null; unknown: number }[]>([]);
    const [routing, setRouting] = useState<RelayRouting>();
    const [index, setIndex] = useState(0);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<ReactNode>();
    const [filter, setFilter] = useState("");
    const [modelId, setModelId] = useState("");
    const row = rows[index];
    async function run(action: () => Promise<void>) {
        setBusy(true);
        setNotice("");
        try { await action(); }
        catch (error) {
            const message = development && error instanceof ApiError && error.code === "HTTP_404"
                ? "开发后端尚未加载此接口，请重启悦目助手开发环境后重试。"
                : error instanceof Error ? error.message : "操作失败";
            setNotice(<span role="alert" className="text-destructive">{message}</span>);
        }
        finally { setBusy(false); }
    }
    useEffect(() => { void run(async () => {
        const rows = await relayRequest<Relay[]>("/admin/relays");
        setRows(rows);
        setActive(rows.filter(r => r.enabled).map(r => r.id));
        const requested = new URLSearchParams(location.search).get("channel");
        setIndex(Math.max(0, rows.findIndex((item) => item.id === requested)));
        setRouting(await loadRouting());
    }); }, []);
    const patch = (values: Partial<Relay>) => setRows((all) => all.map((item, i) => i === index ? { ...item, ...values } : item));
    const change = (model: RelayModel, values: Partial<RelayModel>) =>
        patch({ models: row.models.map((item) => item === model ? { ...item, ...values } : item) });
    function addModel() {
        const id = modelId.trim();
        if (row.models.some(m => m.model === id)) {
            setNotice("该模型已在当前渠道中。");
        } else {
            patch({ models: [newModel(id), ...row.models] });
            setNotice("已添加模型，请填写公共 ID 并确认分类后保存。");
        }
        setFilter("");
        setModelId("");
    }
    async function updateModels() {
        const withPrices = !!row.pricing_url.trim();
        setNotice(<span className="flex items-center gap-2"><RefreshCw className="size-4 animate-spin" />
            {withPrices ? "正在更新模型和采购价…" : "正在更新模型…"}
        </span>);
        const result = await relayRequest<ModelUpdate>("/admin/relays/" + row.id + "/update-models", row);
        const added = result.models.length - row.models.length;
        const changed = added || result.linked || result.classified || result.filled;
        if (changed) {
            patch({ models: result.models });
            setFilter("");
        }
        setNotice(<div className="space-y-2">
            <p>渠道返回 {result.total} 个模型，新增 {added} 个，识别 {result.classified} 个模型的能力，补填 {result.linked} 个公共 ID。
                {!withPrices ? "未配置价格 API，已跳过价格更新。" : result.price_error
                    ? <span role="alert" className="text-destructive">{result.price_error}已保留原价。</span>
                    : <>更新了 {result.filled} 个模型的采购价。</>}
                {changed ? "请核对后保存当前渠道。" : "本次未修改渠道。"}
            </p>
            {!!result.missing.length && <details>
                <summary className="cursor-pointer">{result.missing.length} 个模型未匹配到唯一采购价，展开核对</summary>
                {result.missing.join("、")}
            </details>}
            {!!result.prices.length && <ChannelPrices prices={result.prices} />}
        </div>);
    }
    return (
        <section className="mx-auto w-full max-w-6xl space-y-5 wrap-anywhere [&_select]:max-w-full">
            <div>
                <h1 className="text-xl font-semibold">渠道管理</h1>
                <p className="mt-1 text-sm text-muted-foreground">分别配置渠道密钥与模型。开发环境可以试用已分类的模型，测试和生产只提供已发布模型。</p>
            </div>
            <details className="text-sm" onToggle={e => {
                if (e.currentTarget.open) void run(async () => setUsage(await relayRequest<typeof usage>("/admin/relays/director-usage")));
            }}>
                <summary className="cursor-pointer">导演调用成本（含未下单，按采购价估算，不计入用户账单）</summary>
                {!usage.length && !busy && <p>暂无调用记录</p>}
                {usage.map(item => <p key={item.model}>{item.model} · {item.calls} 次 · 已知成本 {formatFen(item.estimate ?? 0)} · {item.unknown} 次待核对</p>)}
            </details>
            {routing && <fieldset disabled={busy} className="min-w-0 space-y-2">
                <legend className="text-sm font-medium">电商创作默认模型</legend>
                <p className="text-xs text-muted-foreground">先保存渠道，再选择模型。商品分析请选择支持读图的文本模型。视频导演单独设置，测试与生产须验证导演能力。画图使用赏心 gpt-image-2.6-flare，按次生成单图。</p>
                <div className="flex flex-wrap items-end gap-4">
                    {(Object.keys(roles) as (keyof typeof roles)[]).map((role) => <label key={role} className="grid min-w-0 max-w-full grid-cols-1 gap-1 text-sm">
                        {roles[role]}
                        <select className="h-9 max-w-xs rounded-md border border-input bg-background px-2" value={routing[role]}
                            onChange={(e) => setRouting({ ...routing, [role]: e.target.value })}>
                            <option value="">未指定默认模型</option>
                            {routing[role] && !routing.choices.some((c) => c.role === role && c.id === routing[role]) &&
                                <option disabled value={routing[role]}>已停用，请重新选择</option>}
                            {routing.choices.filter((c) => c.role === role).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                    </label>)}
                    <Button variant="outline" onClick={() => void run(async () => {
                        setRouting(await saveRouting(routing));
                        setNotice("已保存电商模型。变更所用模型后需重新预览。");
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
            {!row && notice}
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
                <div className="grid gap-3 @min-[48rem]/admin:grid-cols-3">
                    <label className="space-y-2 text-sm">服务地址
                        <Input value={row.endpoint} onChange={(e) => patch({ endpoint: e.target.value })} />
                    </label>
                    <label className="space-y-2 text-sm">API Key
                        <Input autoComplete="new-password" type="password" value={row.key || ""} placeholder={row.configured ? "已配置，留空沿用" : "填写渠道密钥"} onChange={(e) => patch({ key: e.target.value })} />
                    </label>
                    <label className="space-y-2 text-sm">价格 API（可选）
                        <Input type="url" value={row.pricing_url} placeholder="留空只更新模型" onChange={e => patch({ pricing_url: e.target.value })} />
                        <span className="block text-xs text-muted-foreground">支持赏心格式的公开 HTTPS 价目表，不发送渠道密钥。</span>
                    </label>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <label className="mr-auto flex items-center gap-2 text-sm"><Switch checked={row.enabled} onCheckedChange={(enabled) => patch({ enabled })} />启用渠道</label>
                    <span className="text-xs text-muted-foreground">保存后默认按采购价加价 20%，保留手动售价和停用设置。</span>
                    <Button variant="outline" onClick={() => void run(updateModels)}><RefreshCw />更新模型</Button>
                    <Button onClick={() => void run(async () => {
                        if (!row.enabled && active.includes(row.id) && !await confirmAction({
                            title: "停用渠道", description: "保存后，未提交的排队订单将终止并全额解冻，已提交的任务继续核查。",
                            confirmText: "停用并保存", destructive: true,
                        })) return;
                        const saved = await relayRequest<Relay[]>("/admin/relays/" + row.id, row, "PUT");
                        setActive(saved.filter(r => r.enabled).map(r => r.id));
                        setRows((all) => all.map((item) => item.id === row.id ? saved.find((v) => v.id === row.id)! : item));
                        setRouting(await loadRouting());
                        setNotice("已保存。画布重新获得焦点后更新模型列表。");
                    })}><Check />保存当前渠道</Button>
                </div>
                <div role="status" className="text-sm empty:hidden">{notice}</div>
                <div className="flex flex-wrap gap-2">
                    <Input className="max-w-xs sm:mr-auto" placeholder="搜索模型 ID 或名称" value={filter} onChange={(e) => setFilter(e.target.value)} />
                    <Input className="max-w-56" placeholder="手动填写模型 ID" value={modelId} onChange={(e) => setModelId(e.target.value)} />
                    <Button variant="outline" disabled={!modelId.trim()} onClick={addModel}><Plus />添加</Button>
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm @max-[60rem]/admin:block @min-[60rem]/admin:min-w-[960px]">
                        <thead className="text-muted-foreground @max-[60rem]/admin:hidden"><tr>{["上游 ID", "公共 ID", "发布名称", "能力", "单位", "单位采购价（元）", "发布"].map((s) => <th key={s} className="py-3 font-medium">{s}</th>)}</tr></thead>
                        <tbody className="@max-[60rem]/admin:block">{row.models.filter((m) => (m.model + m.name + (m.public_id ?? "")).toLowerCase().includes(filter.toLowerCase())).map((m) =>
                            <ExpandableRow key={m.model} className="border-t border-border @min-[60rem]/admin:[&>td]:py-2 @min-[60rem]/admin:[&>td]:pr-2">
                                <td data-label="上游 ID" className="max-w-56 break-all">{m.model}</td>
                                <td data-label="公共 ID" data-detail=""><Input aria-label="公共模型 ID" placeholder="待关联" value={m.public_id ?? ""} onChange={e => change(m, { public_id: e.target.value.trim() })} /></td>
                                <td data-label="发布名称" data-detail=""><Input aria-label="发布名称" value={m.name} onChange={(e) => change(m, { name: e.target.value })} /></td>
                                <td data-label="能力" data-detail=""><select className="bg-background" aria-label="模型能力" value={m.capability} onChange={(e) => {
                                    const capability = e.target.value as RelayModel["capability"];
                                    change(m, { capability, video_mode: null, unit: capability === "image" ? "image" : capability === "video" ? "second" : "call", published: false });
                                }}>
                                    <option value="other">待分类</option>
                                    {!(m.capability in types) && m.capability !== "other" && <option disabled value={m.capability}>普通画布 · {m.capability}</option>}
                                    {Object.entries(types).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
                                </select>
                                    {m.capability === "video" && <details className="text-xs">
                                        <summary>电商视频参数</summary>
                                        <select aria-label="生成方式" className="bg-background" value={m.video_mode ?? ""}
                                            onChange={e => change(m, { video_mode: e.target.value as RelayModel["video_mode"] || null })}>
                                            <option value="">仅普通画布</option><option value="happywan">全片</option><option value="wan3">分段</option>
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
                                    {row.provider !== "zhipu" && m.capability === "text" && <label className="flex items-center gap-1 text-xs">
                                        <Switch checked={!!m.director_upload} onCheckedChange={(director_upload) => change(m, { director_upload })} />
                                        导演令牌支持直传
                                    </label>}
                                    {row.provider === "beeftv" && m.capability === "audio" &&
                                        <select className="bg-background" aria-label="音频操作" value={m.audio_mode || "synthesize"}
                                            onChange={(e) => change(m, { audio_mode: e.target.value as RelayModel["audio_mode"] })}>
                                            <option value="synthesize">语音合成</option><option value="generate">音乐生成</option>
                                        </select>}
                                </td>
                                <td data-label="单位" data-detail=""><select className="bg-background" aria-label="计费单位" value={m.unit} onChange={(e) => change(m, { unit: e.target.value as RelayModel["unit"] })}>
                                    <option value="call">次</option>{m.capability === "image" && <option value="image">张</option>}{m.capability === "video" && <><option value="second">秒</option><option value="video_call">次（分辨率）</option></>}
                                </select></td>
                                <td data-label="单位采购价（元）" data-detail="">{(m.unit === "second" || m.unit === "video_call" ? (m.resolutions?.length ? m.resolutions : ["480p", "720p", "1080p"]) : [""]).map(spec => {
                                    const fen = spec ? m.costs?.[spec] : m.cost;
                                    return <label key={spec} className="flex items-center gap-1 text-xs">{spec}
                                        <Input className="w-24" aria-label={spec + "采购价（元）"} type="number" inputMode="decimal" min="0" step="0.01"
                                            placeholder="待核对" value={fen == null ? "" : fen / 100}
                                            onChange={e => {
                                                if (!e.target.validity.valid) return;
                                                const value = e.target.value ? Math.round(e.target.valueAsNumber * 100) : null;
                                                const auto_costs = m.auto_costs?.filter(key => key !== (spec || m.unit));
                                                if (!spec) return change(m, { cost: value, auto_costs });
                                                const costs = { ...m.costs };
                                                if (value === null) delete costs[spec];
                                                else costs[spec] = value;
                                                change(m, { costs, auto_costs });
                                            }} />
                                    </label>;
                                })}</td>
                                <td data-label="发布"><Switch aria-label={"发布 " + m.name} checked={m.published} disabled={!(["text", "image", "video", "audio"].includes(m.capability))} onCheckedChange={(published) => change(m, { published })} /></td>
                            </ExpandableRow>)}</tbody>
                    </table>
                    {!row.models.length && <p className="py-8 text-center text-sm text-muted-foreground">填写密钥后点击「更新模型」，或手动添加模型。</p>}
                </div>
            </fieldset>}
        </section>
    );
}
