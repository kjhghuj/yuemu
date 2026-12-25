import { Outlet } from "react-router-dom";
import { environmentName, mockMode, useSiteStore } from "@infinite-canvas/yumu-client";
import { AccountMenu } from "../components/account-menu";
import { Brand } from "../components/brand";
import { MainNav } from "../components/main-nav";
import { ThemeToggle } from "../components/theme-toggle";
import { WalletBadge } from "../components/wallet-badge";

/** 首页、登录页与各业务页面共用的顶栏布局；创作画布是全屏页面，不经过这里。 */
export default function AppLayout() {
    const announcement = useSiteStore((state) => state.settings?.announcement);
    return (
        <div className="flex h-dvh flex-col bg-background text-foreground">
            <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/90 px-3 backdrop-blur-xl sm:gap-5 sm:px-6">
                <div className="flex min-w-0 items-center gap-4 sm:gap-6">
                    <Brand />
                    <span className="text-xs text-muted-foreground">{environmentName}</span>
                    <MainNav />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                    <WalletBadge />
                    <ThemeToggle />
                    <AccountMenu />
                </div>
            </header>
            {mockMode ? (
                <p className="border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs text-muted-foreground">演示模式：后端尚未接入，当前使用模拟接口，数据只保存在本浏览器。</p>
            ) : null}
            {announcement ? (
                <p className="border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs text-muted-foreground">{announcement}</p>
            ) : null}
            <main className="min-h-0 flex-1 overflow-y-auto"><Outlet /></main>
        </div>
    );
}
