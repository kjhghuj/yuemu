import { ExpandableRow } from "../../components/expandable-row";
import { useCallback, useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { admin, formatFen, formatTime } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminList } from "../../components/admin-ui";

type Row = { id: string; created_at: string; email: string; amount: number; note: string | null; extra: string };

const filters = [
    { value: "recharges", label: "充值记录" },
    { value: "codes", label: "兑换明细" },
] as const;

export default function RechargesPage() {
    const [filter, setFilter] = useState<(typeof filters)[number]["value"]>("recharges");
    const { data, failed, reload } = useAdminList(useCallback(async () => {
        const [recharges, codes] = await Promise.all([admin.listRecharges(), admin.listCodes("used")]);
        return {
            recharges: recharges.map((item): Row => ({ id: item.id, created_at: item.created_at, email: item.user_email, amount: item.amount_fen, note: item.note, extra: `到账后 ${formatFen(item.balance_after_fen)}` })),
            codes: codes.map((item): Row => ({ id: item.id, created_at: item.used_at ?? item.created_at, email: item.used_by ?? "", amount: item.price_fen, note: `库存编号 ${item.id}`, extra: "" })),
        };
    }, []));
    const rows = data?.[filter];
    return (
        <>
            <AdminPage title="充值管理" description="用户的每一笔充值入账，以及兑换码的使用去向。" />
            <Tabs value={filter} onValueChange={(value) => setFilter(value as typeof filter)}>
                <TabsList>
                    {filters.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
                </TabsList>
            </Tabs>
            <Panel className="mt-4">
                <ListState data={rows} failed={failed} onRetry={reload}>
                    <Table className="@max-[60rem]/admin:block">
                        <TableHeader className="@max-[60rem]/admin:hidden">
                            <TableRow>
                                <TableHead className="whitespace-nowrap">{filter === "recharges" ? "时间" : "兑换时间"}</TableHead>
                                <TableHead className="whitespace-nowrap">用户</TableHead>
                                <TableHead className="whitespace-nowrap">金额</TableHead>
                                <TableHead className="whitespace-nowrap">{filter === "recharges" ? "说明" : "兑换码"}</TableHead>
                                <TableHead className="whitespace-nowrap">{filter === "recharges" ? "到账后余额" : ""}</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody className="@max-[60rem]/admin:block">
                            {rows?.map((row) => (
                                <ExpandableRow key={row.id}>
                                    <TableCell data-label="时间" data-detail="" className="whitespace-nowrap text-muted-foreground">{formatTime(row.created_at)}</TableCell>
                                    <TableCell data-label="用户" className="whitespace-nowrap">{row.email}</TableCell>
                                    <TableCell data-label="金额" className="whitespace-nowrap tabular-nums">+{formatFen(row.amount)}</TableCell>
                                    <TableCell data-label="明细" data-detail="" className="min-w-40 max-w-72 whitespace-normal [overflow-wrap:anywhere]">{row.note || "—"}</TableCell>
                                    <TableCell data-label={row.extra ? "余额" : undefined} data-detail="" className="whitespace-nowrap tabular-nums text-muted-foreground">{row.extra}</TableCell>
                                </ExpandableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
        </>
    );
}
