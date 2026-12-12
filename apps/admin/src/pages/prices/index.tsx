import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { VIDEO_RESOLUTIONS, admin, formatFen } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

const cell = "whitespace-nowrap";

export default function PricesPage() {
    const { data, failed, reload } = useAdminList(admin.listPrices);
    const { busy, run } = useAdminAction();
    const [values, setValues] = useState<Record<string, string>>({});
    useEffect(() => {
        if (data) setValues(Object.fromEntries(data.map((price) => [price.resolution, (price.unit_price_fen / 100).toFixed(2)])));
    }, [data]);
    // 输入以元为单位，保存时换算为分，并提交全部清晰度；有任何改动且取值有效时才能保存。
    const prices = data?.map((price) => ({ resolution: price.resolution, unit_price_fen: Math.round(Number(values[price.resolution]) * 100) }));
    const valid = prices?.every((price) => price.unit_price_fen > 0);
    const changed = prices?.some((price, index) => price.unit_price_fen !== data?.[index].unit_price_fen);
    return (
        <AdminPage title="价格管理" description="各清晰度按有效时长每秒计费，修改后对新的报价生效。">
            <Button disabled={busy || !valid || !changed} onClick={() => void run(() => admin.savePrices(prices ?? []), "价格已保存", reload)}>保存修改</Button>
            <Panel>
                <ListState data={data} failed={failed} onRetry={reload}>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className={cell}>清晰度</TableHead>
                                <TableHead className={cell}>当前单价（元/秒）</TableHead>
                                <TableHead className={cell}>新单价（元/秒）</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {data?.map((price) => {
                                const label = VIDEO_RESOLUTIONS.find((item) => item.value === price.resolution)?.label ?? price.resolution.toUpperCase();
                                const value = values[price.resolution] ?? "";
                                return (
                                    <TableRow key={price.resolution}>
                                        <TableCell className={`${cell} font-medium`}>{label}</TableCell>
                                        <TableCell className={`${cell} tabular-nums text-muted-foreground`}>{formatFen(price.unit_price_fen)}</TableCell>
                                        <TableCell className={cell}>
                                            <Input
                                                className="w-32 tabular-nums"
                                                type="number"
                                                inputMode="decimal"
                                                min="0.01"
                                                step="0.01"
                                                aria-label={`${label} 每秒单价（元）`}
                                                value={value}
                                                aria-invalid={!(Number(value) > 0)}
                                                onChange={(event) => setValues((current) => ({ ...current, [price.resolution]: event.target.value }))}
                                            />
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
        </AdminPage>
    );
}
