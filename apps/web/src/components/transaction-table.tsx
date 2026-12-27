import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { formatFen, formatTime, type Transaction } from "@infinite-canvas/yumu-client";

export const transactionLabels: Record<Transaction["type"], string> = { recharge: "充值", consume: "消费", freeze: "冻结", refund: "退款", unfreeze: "解冻" };
/** 让可用余额增加的类型；消费从冻结金额正式扣款，冻结只是转入冻结，不计入入账。 */
export const isIncoming = (type: Transaction["type"]) => type !== "consume" && type !== "freeze";

export function TransactionTable({ transactions, className }: { transactions: Transaction[]; className?: string }) {
    return (
        <div className={cn("rounded-2xl border border-border bg-card", className)}>
            <div className="divide-y md:hidden">
                {transactions.map(item => (
                    <details key={item.id} className="p-3 text-sm wrap-anywhere">
                        <summary className="cursor-pointer">
                            <span className={cn("float-right ml-2 font-medium tabular-nums", isIncoming(item.type) && "text-success")}>
                                {item.type === "freeze" ? "" : isIncoming(item.type) ? "+" : "−"}{formatFen(item.amount_fen)}
                            </span>
                            {transactionLabels[item.type]}
                            <span className="mt-1 block text-xs text-muted-foreground">{formatTime(item.created_at)}</span>
                        </summary>
                        <p className="mt-2">可用余额 {formatFen(item.balance_after_fen)}</p>
                        <p className="select-text text-muted-foreground">{item.note}</p>
                        <p className="mt-1 select-all text-xs text-muted-foreground">流水号 {item.id}</p>
                    </details>
                ))}
                {!transactions.length && <p className="py-10 text-center text-muted-foreground">暂无记录</p>}
            </div>
            <Table className="hidden md:table">
                <TableHeader>
                    <TableRow className="hover:bg-transparent">
                        <TableHead className="pl-4">时间</TableHead>
                        <TableHead>类型</TableHead>
                        <TableHead className="text-right">金额</TableHead>
                        <TableHead className="hidden text-right sm:table-cell">可用余额</TableHead>
                        <TableHead className="hidden pr-4 md:table-cell">说明</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {transactions.length ? (
                        transactions.map((item) => (
                            <TableRow key={item.id}>
                                <TableCell className="pl-4 text-muted-foreground tabular-nums">{formatTime(item.created_at)}</TableCell>
                                <TableCell>{transactionLabels[item.type]}</TableCell>
                                <TableCell className={cn("text-right font-medium tabular-nums", isIncoming(item.type) && "text-success", item.type === "freeze" && "font-normal text-muted-foreground")}>
                                    {item.type === "freeze" ? "" : isIncoming(item.type) ? "+" : "−"}
                                    {formatFen(item.amount_fen)}
                                </TableCell>
                                <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatFen(item.balance_after_fen)}</TableCell>
                                <TableCell className="hidden pr-4 text-muted-foreground md:table-cell">{item.note}</TableCell>
                            </TableRow>
                        ))
                    ) : (
                        <TableRow className="hover:bg-transparent">
                            <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">暂无记录</TableCell>
                        </TableRow>
                    )}
                </TableBody>
            </Table>
        </div>
    );
}
