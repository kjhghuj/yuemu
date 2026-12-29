import { SavorSync } from "../../components/savor-sync";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { VIDEO_RESOLUTIONS, admin, formatFen, relayRequest, type Price, type Relay } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

type Suggestion = { model: string; variant: string; group: string; ratio: number; rates: Record<string, number>; prices: Record<string, number> };

async function loadPrices() {
    const prices = await admin.listPrices();
    const channels = admin.generation ? await relayRequest<Relay[]>("/admin/relays") : [];
    const units = new Map<string, string>();
    if (!admin.generation) units.set("happywan", "second");
    for (const row of channels) {
        for (const m of row.models) if (m.public_id) units.set(m.public_id, m.unit);
    }
    const ids = [...units.keys()];
    return { prices, current: ids[0], ids, units };
}

export default function PricesPage() {
    const { data, failed, reload } = useAdminList(loadPrices);
    const { busy: saving, run } = useAdminAction();
    const [syncing, setSyncing] = useState(false);
    const busy = saving || syncing;
    const [params] = useSearchParams();
    const [selected, setSelected] = useState<string | undefined>(params.get("model") ?? undefined);
    const [draft, setDraft] = useState<Record<string, string | null>>({});
    const model = (selected ?? data?.current ?? "").trim();
    const [suggestions, setSuggestions] = useState<{ id: string; items: Suggestion[] }>();
    const unit = data?.units.get(model);
    const label = unit === "second" ? "秒" : unit === "image" ? "张" : "次";
    const bySize = unit === "second" || unit === "video_call";
    const specs = bySize ? VIDEO_RESOLUTIONS.map(item => item.value) : unit ? [unit] : [];
    const rows = specs.map(resolution => {
        const price = data?.prices.find(p => p.model_id === model && p.resolution === resolution);
        const saved = price?.unit_price_fen ?? null;
        const input = draft[resolution] === null && price?.mode === "auto" ? undefined : draft[resolution];
        const value = input === undefined ? (saved === null ? "" : (saved / 100).toFixed(2)) : input ?? "";
        const mode: Price["mode"] = input === undefined ? price?.mode ?? "auto"
            : input === null ? "auto" : value ? "manual" : "disabled";
        const fen = value === "" ? null : Math.round(Number(value) * 100);
        const valid = fen === null || (/^\d+(\.\d{1,2})?$/.test(value) && Number.isSafeInteger(fen) && fen > 0);
        const changed = input !== undefined && (mode !== (price?.mode ?? "auto") || mode === "manual" && fen !== saved);
        return { resolution, saved, value, fen, valid, mode, changed, savedMode: price?.mode ?? "auto" };
    });
    const valid = !!unit && /^\S+$/.test(model) && rows.every(row => row.valid);
    const updates = rows.filter(row => row.changed);
    const changed = updates.length > 0;
    const save = () => run(async () => {
        if (!unit || !changed) return;
        await admin.savePrices(updates.map(({ resolution, fen, mode }) => ({
            model_id: model, resolution, unit_price_fen: fen, mode,
        })), unit);
    }, "价格已保存", () => { setDraft({}); reload(); });

    return (
        <AdminPage title="价格管理" description="平台售价默认按采购价加价 20%，四舍五入到分。同一公共模型跨渠道共用售价。按秒计费时，时长向上取整。">
            <ListState data={data} failed={failed} onRetry={reload}>
                <Panel className="space-y-5 p-3 sm:p-5">
                    <div className="max-w-lg [overflow-wrap:anywhere]">
                        <Field label="公共模型 ID" htmlFor="price-model" hint={`在渠道管理中关联模型后设置售价。`}>
                            <Input id="price-model" disabled={busy} spellCheck={false}
                                value={selected ?? data?.current ?? ""} onChange={(event) => { setSelected(event.target.value); setDraft({}); }} />
                            <div className="flex flex-wrap gap-1">
                                {data?.ids.map((id) => <Button key={id} size="sm" className="max-w-full" title={id} variant={id === model ? "secondary" : "ghost"}
                                    disabled={busy} aria-pressed={id === model} onClick={() => {
                                        if (model !== id) { setSelected(id); setDraft({}); }
                                    }}><span className="truncate">{id}</span></Button>)}
                            </div>
                        </Field>
                    </div>
                    {admin.generation && <SavorSync onBusy={setSyncing} disabled={busy || changed} onSync={() => {
                        setDraft({});
                        setSuggestions(undefined);
                        reload();
                    }} />}
                    {admin.generation && changed && <p className="text-sm">请先保存或撤销售价修改，再同步赏心价格。</p>}
                    {admin.generation && unit && <div className="grid justify-items-start gap-2 text-sm">
                        <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
                            const items = await relayRequest<Suggestion[]>("/admin/relays/savorheart/suggestions?public_id=" + encodeURIComponent(model));
                            setSuggestions({ id: model, items });
                        }, "已核对赏心价目表")}>查看赏心建议价</Button>
                        {suggestions?.id === model && !suggestions.items.length && <p>无匹配的赏心模型或计费规则，请手动定价。</p>}
                        {suggestions?.id === model && suggestions.items.map((s, i) => (
                            <div key={i} className="flex flex-wrap items-center gap-2">
                                <span>{s.model} · {s.variant} · {s.group} × {s.ratio} · 加价 20%</span>
                                {rows.filter(r => s.prices[r.resolution] != null).map(r => <span key={r.resolution}>{bySize ? r.resolution : label} 基价 {s.rates[r.resolution]}，建议 {formatFen(s.prices[r.resolution])}</span>)}
                                <Button size="sm" disabled={busy} variant="outline" onClick={() => setDraft({ ...draft, ...Object.fromEntries(
                                    rows.filter(r => r.mode !== "disabled" && s.prices[r.resolution] != null).map(r =>
                                        [r.resolution, (s.prices[r.resolution] / 100).toFixed(2)])
                                ) })}>填入草稿</Button>
                            </div>
                        ))}
                    </div>}
                    <Table className="table-fixed max-sm:[&_th]:whitespace-normal max-sm:[&_td]:px-1">
                        <TableHeader><TableRow>
                            <TableHead className="w-1/4">规格</TableHead>
                            <TableHead>当前售价<span className="hidden sm:inline">（元/{label}）</span></TableHead>
                            <TableHead className="w-2/5">新售价<span className="hidden sm:inline">（元/{label}）</span></TableHead>
                        </TableRow></TableHeader>
                        <TableBody>{rows.map(({ resolution, saved, value, valid, mode, savedMode, changed }) => (
                            <TableRow key={resolution}>
                                <TableCell>{bySize ? resolution : "按" + label}</TableCell>
                                <TableCell className="tabular-nums break-all whitespace-normal">{saved === null ? "未定价" : formatFen(saved)}
                                    <div className="text-xs text-muted-foreground">{savedMode === "disabled" ? "已停用" : savedMode === "manual" ? "手动" : "自动"}</div>
                                </TableCell>
                                <TableCell><Input className="min-w-0 max-w-44" inputMode="decimal" disabled={busy} placeholder="未定价"
                                    aria-invalid={!valid} aria-label={`${resolution} 单位售价（元）`} value={value}
                                    onChange={(event) => setDraft({ ...draft, [resolution]: event.target.value })} />
                                    <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
                                        {changed && <span>{mode === "auto" ? "将恢复自动" : mode === "disabled" ? "将停用" : "将设为手动"}</span>}
                                        {admin.generation && mode !== "auto" && <Button size="sm" variant="ghost" disabled={busy}
                                            onClick={() => setDraft({ ...draft, [resolution]: null })}>恢复自动</Button>}
                                        {mode === "auto" && value && <Button size="sm" variant="ghost" disabled={busy}
                                            onClick={() => setDraft({ ...draft, [resolution]: value })}>锁定现价</Button>}
                                        {mode !== "disabled" && <Button size="sm" variant="ghost" disabled={busy}
                                            onClick={() => setDraft({ ...draft, [resolution]: "" })}>停用</Button>}
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}</TableBody>
                    </Table>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                        <p className="min-w-0 flex-1 basis-72 text-xs leading-relaxed text-muted-foreground">单位为元/{label}，请输入正数，最多两位小数。清空后保存将停用该档。恢复自动并保存后，按已启用渠道的采购价立即计算。缺少正采购价或渠道间价格不一致时，请手动定价。</p>
                        {changed && <Button variant="outline" disabled={busy} onClick={() => setDraft({})}>撤销修改</Button>}
                        <Button className="w-full sm:w-auto" disabled={busy || !valid || !changed} onClick={() => void save()}>保存价格</Button>
                    </div>
                </Panel>
            </ListState>
        </AdminPage>
    );
}
