import { development } from "@infinite-canvas/yumu-client";
import { Wallet, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { formatFen, useAuthStore, useWalletStore } from "@infinite-canvas/yumu-client";

/** 顶部余额与充值入口；余额在报价、发起任务和兑换后由接口客户端刷新。窄屏只显示图标，悬停可见余额。 */
export function WalletBadge({ variant = "bar" }: { variant?: "bar" | "canvas" }) {
    const signedIn = useAuthStore((state) => state.user !== null);
    const availableFen = useWalletStore((state) => state.availableFen);
    if (!signedIn) return null;
    return (
        <Link
            to="/recharge"
            title={`可用余额 ${development ? "无限余额" : formatFen(availableFen)}，前往充值`}
            className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm outline-none transition focus-visible:ring-[3px] focus-visible:ring-ring/50",
                variant === "canvas" ? "hover:bg-black/5 dark:hover:bg-white/10" : "rounded-l-full rounded-r-none hover:bg-current/10",
            )}
        >
            {variant === "canvas" ? <Wallet className="size-4 @xl:hidden" /> : <Zap className="size-4 fill-current" />}
            <span className={cn("hidden font-medium tabular-nums", variant === "canvas" ? "@2xl:inline" : "sm:inline")}>{development ? "无限余额" : formatFen(availableFen)}</span>
            <span className={variant === "canvas" ? "sr-only @xl:not-sr-only @xl:font-medium @xl:text-brand-ink" : "text-xs font-medium opacity-80"}>充值</span>
        </Link>
    );
}
