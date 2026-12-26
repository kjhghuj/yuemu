import { Popover } from "radix-ui";
import { Wallet, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import { development, formatFen, useAuthStore, useWalletStore } from "@infinite-canvas/yumu-client";
import { WalletStats } from "./wallet-stats";

/** 顶部余额与充值入口；余额在报价、发起任务和兑换后由接口客户端刷新。窄屏只显示图标，悬停可见余额。 */
export function WalletBadge({ variant = "bar" }: { variant?: "bar" | "canvas" }) {
    const signedIn = useAuthStore((state) => state.user !== null);
    const availableFen = useWalletStore((state) => state.availableFen);
    if (!signedIn) return null;
    const balance = development ? "无限余额" : formatFen(availableFen);
    if (variant === "bar") return (
        <Popover.Root>
            <Popover.Trigger title={`可用余额 ${balance}`} aria-label={`余额详情，${balance}`}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-l-full px-2.5 text-sm font-medium outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-ring">
                <Zap className="size-4 fill-current" />
                <span className="hidden whitespace-nowrap tabular-nums lg:inline">{balance}</span>
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content align="end" sideOffset={8} collisionPadding={12} aria-label="余额详情"
                    className="z-50 max-h-[var(--radix-popover-content-available-height)] w-96 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-lg">
                    <WalletStats />
                    <div className="mt-4 flex items-center justify-between border-t pt-3 text-sm">
                        <Popover.Close asChild><Link className="hover:underline" to="/billing">账单明细</Link></Popover.Close>
                        <Popover.Close asChild><Link className="font-medium text-brand-ink hover:underline" to="/recharge">充值中心</Link></Popover.Close>
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    );
    return (
        <Link
            to="/recharge"
            title={`可用余额 ${balance}，前往充值`}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm outline-none transition hover:bg-black/5 focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:hover:bg-white/10"
        >
            <Wallet className="size-4 @xl:hidden" />
            <span className="hidden font-medium tabular-nums @2xl:inline">{balance}</span>
            <span className="sr-only @xl:not-sr-only @xl:font-medium @xl:text-brand-ink">充值</span>
        </Link>
    );
}
