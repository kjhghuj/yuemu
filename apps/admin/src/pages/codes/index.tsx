import { ExpandableRow } from "../../components/expandable-row";
import { useCallback, useMemo, useState } from "react";
import { Download, Plus } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { admin, formatFen, formatTime, type RedeemCode } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

const filters = [
    { value: "", label: "全部" },
    { value: "active", label: "未使用" },
    { value: "used", label: "已使用" },
    { value: "disabled", label: "已停用" },
] as const satisfies readonly { value: "" | RedeemCode["status"]; label: string }[];
const STATUS: Record<RedeemCode["status"], { label: string; variant: "secondary" | "outline" | "destructive" }> = {
    active: { label: "未使用", variant: "secondary" },
    used: { label: "已使用", variant: "outline" },
    disabled: { label: "已停用", variant: "destructive" },
};
const cell = "whitespace-nowrap";

/** 导出为带 BOM 的 CSV，Excel 直接打开不乱码。 */
function exportCodes(codes: RedeemCode[]) {
    const line = (values: (string | number)[]) => values.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",");
    const rows = [["兑换码", "面额（元）", "状态", "批次", "使用时间"].map(String), ...codes.map((code) => [code.code, code.price_fen / 100, STATUS[code.status].label, code.batch_id, code.used_at ? formatTime(code.used_at) : ""])];
    const url = URL.createObjectURL(new Blob([`\ufeff${rows.map(line).join("\n")}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `悦目助手兑换码-${codes[0].batch_id}.csv`;
    link.click();
    URL.revokeObjectURL(url);
}

export default function CodesPage() {
    const [status, setStatus] = useState<"" | RedeemCode["status"]>("");
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [creating, setCreating] = useState(false);
    const [issued, setIssued] = useState<RedeemCode[]>([]);
    const [confirming, setConfirming] = useState(false);
    const [price, setPrice] = useState("");
    const [count, setCount] = useState("10");
    const { data, failed, reload } = useAdminList(useCallback(() => admin.listCodes(status), [status]));
    const { busy, run } = useAdminAction();
    const keyword = search.trim().toLowerCase();
    const rows = useMemo(() => data?.filter((code) => !keyword || code.id.toLowerCase().includes(keyword) || code.batch_id.includes(keyword)), [data, keyword]);
    // 只能停用未使用的兑换码，已使用的保留记录。
    const chosen = rows?.filter((code) => code.status === "active" && selected.has(code.id)) ?? [];
    const priceFen = Math.round(Number(price) * 100);
    const amount = Number(count);
    const valid = [10, 50, 100].includes(Number(price)) && Number.isInteger(amount) && amount >= 1 && amount <= 500;
    const disable = (codes: RedeemCode[], after?: () => void) => run(() => admin.disableCodes(codes.map((code) => code.id)), `已停用 ${codes.length} 个兑换码`, after);

    return (
        <>
            <AdminPage title="兑换码管理" description="批量生成充值兑换码并导出售卖；未使用的兑换码可以停用，停用后无法再兑换。" />
            <div className="flex flex-wrap items-center gap-3">
                <Tabs value={status} onValueChange={(value) => setStatus(value as typeof status)}>
                    <TabsList>
                        {filters.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
                    </TabsList>
                </Tabs>
                <Input className="w-full sm:w-64" placeholder="搜索库存编号或批次" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="搜索库存编号或批次" />
                <Button onClick={() => setCreating(true)}><Plus />批量生成</Button>
            </div>
            {chosen.length ? (
                <p className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                    已选择 {chosen.length} 个未使用的兑换码
                    <Button variant="destructive" size="sm" disabled={busy} onClick={() => setConfirming(true)}>停用选中</Button>
                    <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>取消选择</Button>
                </p>
            ) : null}
            <Panel className="mt-4">
                <ListState data={rows} failed={failed} onRetry={reload}>
                    <Table className="@max-[60rem]/admin:block">
                        <TableHeader className="@max-[60rem]/admin:hidden">
                            <TableRow>
                                <TableHead className="w-10" aria-label="选择" />
                                <TableHead className={cell}>库存编号</TableHead>
                                <TableHead className={cell}>面额</TableHead>
                                <TableHead className={cell}>状态</TableHead>
                                <TableHead className={cell}>生成时间</TableHead>
                                <TableHead className={cell}>使用时间</TableHead>
                                <TableHead className={`${cell} text-right`}>操作</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody className="@max-[60rem]/admin:block">
                            {rows?.map((code) => (
                                <ExpandableRow key={code.id}>
                                    <TableCell data-label="选择">
                                        <input
                                            type="checkbox"
                                            aria-label={`选择 ${code.id}`}
                                            className="size-4 accent-primary disabled:invisible"
                                            disabled={code.status !== "active"}
                                            checked={selected.has(code.id)}
                                            onChange={(event) => setSelected((current) => {
                                                const next = new Set(current);
                                                if (event.target.checked) next.add(code.id);
                                                else next.delete(code.id);
                                                return next;
                                            })}
                                        />
                                    </TableCell>
                                    <TableCell data-label="库存编号" className={`${cell} font-mono text-xs`}>{code.id}</TableCell>
                                    <TableCell data-label="面额" className={`${cell} tabular-nums`}>{formatFen(code.price_fen)}</TableCell>
                                    <TableCell data-label="状态" className={cell}><Badge variant={STATUS[code.status].variant}>{STATUS[code.status].label}</Badge></TableCell>
                                    <TableCell data-label="生成时间" data-detail="" className={`${cell} text-muted-foreground`}>{formatTime(code.created_at)}</TableCell>
                                    <TableCell data-label="使用时间" data-detail="" className={`${cell} text-muted-foreground`}>{code.used_at ? formatTime(code.used_at) : "—"}</TableCell>
                                    <TableCell data-label="操作" data-detail="" className={`${cell} text-right`}>
                                        {code.status === "active" ? (
                                            <Button variant="outline" size="sm" disabled={busy} onClick={() => void disable([code], reload)}>停用</Button>
                                        ) : null}
                                    </TableCell>
                                </ExpandableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
            <Dialog open={creating} onOpenChange={(open) => { if (!open) setCreating(false); }}>
                <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>批量生成兑换码</DialogTitle>
                        <DialogDescription>面额可选 10、50 或 100 元，每批 1 至 500 张。生成后请立即导出，后台不保存明文。</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-4">
                        <div className="grid gap-2">
                            <Label htmlFor="code-price">面额（元）</Label>
                            <Input id="code-price" type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="50" value={price} onChange={(event) => setPrice(event.target.value)} />
                        </div>
                        <div className="grid gap-2">
                            <Label htmlFor="code-count">数量</Label>
                            <Input id="code-count" type="number" inputMode="numeric" min="1" step="1" value={count} onChange={(event) => setCount(event.target.value)} />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setCreating(false)}>取消</Button>
                        <Button
                            disabled={busy || !valid}
                            onClick={() => void run(async () => {
                                const created = await admin.createCodes(priceFen, amount);
                                setIssued(created);
                                setSelected(new Set());
                                setSearch("");
                                setStatus("");
                            }, `已生成 ${amount} 个兑换码`, () => { setCreating(false); reload(); })}
                        >
                            生成
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <AlertDialog open={issued.length > 0}>
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto" onEscapeKeyDown={(event) => event.preventDefault()}>
                    <AlertDialogHeader>
                        <AlertDialogTitle>请保存本批 {issued.length} 张兑换码</AlertDialogTitle>
                        <AlertDialogDescription>
                            明文仅在本次生成后提供。请下载并检查文件再关闭，刷新或离开页面后无法找回。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <Button variant="outline" onClick={() => setIssued([])}>已保存，关闭</Button>
                        <Button onClick={() => exportCodes(issued)}><Download />下载本批 CSV</Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog open={confirming} onOpenChange={setConfirming}>
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
                    <AlertDialogHeader>
                        <AlertDialogTitle>停用 {chosen.length} 个兑换码？</AlertDialogTitle>
                        <AlertDialogDescription>停用后这些兑换码无法再兑换，已经使用的兑换码不受影响。</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={busy}
                            onClick={(event) => {
                                event.preventDefault();
                                void disable(chosen, () => { setConfirming(false); setSelected(new Set()); reload(); });
                            }}
                        >
                            确认停用
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    );
}
