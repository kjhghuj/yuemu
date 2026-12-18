import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { VIDEO_RESOLUTIONS, admin, formatFen } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

async function loadPrices() {
    const [prices, models] = await Promise.all([admin.listPrices(), admin.listModels()]);
    const video = models.find((item) => item.id === "wan");
    const current = video?.model ?? "happywan";
    const ids = new Set([current, ...Object.values(video?.video_models ?? {}), ...prices.map((row) => row.model_id)]);
    return { prices, current, ids: [...ids] };
}

export default function PricesPage() {
    const { data, failed, reload } = useAdminList(loadPrices);
    const { busy, run } = useAdminAction();
    const [params] = useSearchParams();
    const [selected, setSelected] = useState<string | undefined>(params.get("model") ?? undefined);
    const [draft, setDraft] = useState<Record<string, string>>({});
    const model = (selected ?? data?.current ?? "").trim();
    const rows = VIDEO_RESOLUTIONS.map(({ value: resolution }) => {
        const saved = data?.prices.find((p) => p.model_id === model && p.resolution === resolution)?.unit_price_fen ?? null;
        const value = draft[resolution] ?? (saved === null ? "" : (saved / 100).toFixed(2));
        const fen = value === "" ? null : Math.round(Number(value) * 100);
        const valid = fen === null || (/^\d+(\.\d{1,2})?$/.test(value) && Number.isSafeInteger(fen) && fen > 0);
        return { resolution, saved, value, fen, valid };
    });
    const valid = /^\S+$/.test(model) && rows.every((row) => row.valid);
    const changed = rows.some((row) => row.fen !== row.saved);
    const save = () => run(async () => {
        await admin.savePrices(rows.map(({ resolution, fen }) => ({ model_id: model, resolution, unit_price_fen: fen })));
    }, "价格已保存", () => { setDraft({}); reload(); });

    return (
        <AdminPage title="价格管理" description="按模型和清晰度设置每秒售价。原片时长向上取整，修改仅对新报价生效。">
            <ListState data={data} failed={failed} onRetry={reload}>
                <Panel className="space-y-5 p-3 sm:p-5">
                    <div className="max-w-lg [overflow-wrap:anywhere]">
                        <Field label="视频模型 ID" htmlFor="price-model" hint={`当前使用 ${data?.current ?? ""}，可选择或手动输入其他模型 ID。`}>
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
                    <Table className="table-fixed">
                        <TableHeader><TableRow>
                            <TableHead className="w-1/4">清晰度</TableHead>
                            <TableHead>当前售价<span className="hidden sm:inline">（元/秒）</span></TableHead>
                            <TableHead className="w-2/5">新售价<span className="hidden sm:inline">（元/秒）</span></TableHead>
                        </TableRow></TableHeader>
                        <TableBody>{rows.map(({ resolution, saved, value, valid }) => (
                            <TableRow key={resolution}>
                                <TableCell>{resolution}</TableCell>
                                <TableCell className="tabular-nums break-all whitespace-normal">{saved === null ? "未定价" : formatFen(saved)}</TableCell>
                                <TableCell><Input className="max-w-44" inputMode="decimal" disabled={busy} placeholder="未定价"
                                    aria-invalid={!valid} aria-label={`${resolution} 每秒售价（元）`} value={value}
                                    onChange={(event) => setDraft({ ...draft, [resolution]: event.target.value })} /></TableCell>
                            </TableRow>
                        ))}</TableBody>
                    </Table>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                        <p className="min-w-0 flex-1 basis-72 text-xs leading-relaxed text-muted-foreground">单位为元/秒，请输入正数，最多两位小数。清空后保存将取消该档定价，仅允许预览提示词。</p>
                        <Button className="w-full sm:w-auto" disabled={busy || !valid || !changed} onClick={() => void save()}>保存价格</Button>
                    </div>
                </Panel>
            </ListState>
        </AdminPage>
    );
}
