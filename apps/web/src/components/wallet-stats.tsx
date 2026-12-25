import { development } from "@infinite-canvas/yumu-client";
import { Wallet } from "lucide-react";
import { formatFen, useWalletStore } from "@infinite-canvas/yumu-client";

/** 可用余额与冻结金额；充值中心、消费明细和个人中心共用。 */
export function WalletStats() {
    const availableFen = useWalletStore((state) => state.availableFen);
    const frozenFen = useWalletStore((state) => state.frozenFen);
    return (
        <dl className="grid gap-6 sm:grid-cols-2">
            <div>
                <dt className="flex items-center gap-1.5 text-sm text-muted-foreground"><Wallet className="size-4" />可用余额</dt>
                <dd className="mt-2 text-3xl font-semibold tabular-nums">{development ? "无限余额" : formatFen(availableFen)}</dd>
            </div>
            <div>
                <dt className="text-sm text-muted-foreground">冻结金额</dt>
                <dd className="mt-2 text-3xl font-semibold tabular-nums">{formatFen(frozenFen)}</dd>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">生成中的任务会暂时冻结费用，完成后结算，失败或超时自动退回。</p>
            </div>
        </dl>
    );
}
