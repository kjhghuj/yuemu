import { development, environment } from "@infinite-canvas/yumu-client";
import { Wallet } from "lucide-react";
import { formatFen, useWalletStore } from "@infinite-canvas/yumu-client";

/** 可用余额与冻结金额；充值中心、消费明细和个人中心共用。 */
export function WalletStats() {
    const availableFen = useWalletStore((state) => state.availableFen);
    const frozenFen = useWalletStore((state) => state.frozenFen);
    return (
        <dl className="grid gap-4 wrap-anywhere sm:grid-cols-2 sm:gap-6">
            <div>
                <dt className="flex items-center gap-1.5 text-sm text-muted-foreground"><Wallet className="size-4" />{environment === "test" ? "测试余额（虚拟）" : "可用余额"}</dt>
                <dd className="mt-2 text-2xl sm:text-3xl font-semibold tabular-nums">{development ? "无限余额" : formatFen(availableFen)}</dd>
            </div>
            <div>
                <dt className="text-sm text-muted-foreground">冻结金额</dt>
                <dd className="mt-2 text-2xl sm:text-3xl font-semibold tabular-nums">{formatFen(frozenFen)}</dd>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">{development ? "开发环境不冻结或扣减平台余额。" : "生成时冻结报价，交付后结算，明确失败后退回。回执不明时由管理员核查。"}</p>
            </div>
        </dl>
    );
}
