import { useEffect, useRef, type ComponentType } from "react";
import {
    ReceiptText, Crown, Megaphone, Clapperboard, Coins, Cpu, Network, ExternalLink, LayoutDashboard, LogOut, Moon, ScanEye, ScrollText, Settings2, Sun, Ticket, Users, Wallet, WandSparkles,
} from "lucide-react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { development, environmentName, mockMode, useAuthStore } from "@infinite-canvas/yumu-client";
import { MobileNavDrawer } from "@workbench/components/layout/mobile-nav-drawer";
import { frontUrl } from "../components/admin-ui";

const nav = [
    { to: "overview", label: "数据概览", icon: LayoutDashboard },
    { to: "users", label: "用户管理", icon: Users },
    { to: "recharges", label: "充值管理", icon: Wallet },
    { to: "codes", label: "兑换码管理", icon: Ticket },
    { to: "jobs", label: "视频任务", icon: Clapperboard },
    { to: "reviews", label: "成片审核", icon: ScanEye },
    { to: "relays", label: "渠道管理", icon: Network },
    { to: "models", label: "模型管理", icon: Cpu },
    { to: "directors", label: "导演管理", icon: WandSparkles },
    { to: "prices", label: "价格管理", icon: Coins },
    { to: "notices", label: "公告管理", icon: Megaphone },
    { to: "membership", label: "会员套餐", icon: Crown },
    { to: "member-orders", label: "会员订单", icon: ReceiptText },
    { to: "site", label: "网站设置", icon: Settings2 },
    { to: "logs", label: "操作日志", icon: ScrollText },
] satisfies { to: string; label: string; icon: ComponentType<{ className?: string }> }[];

/** 管理后台独立于客户创作界面：窄屏时导航收进抽屉，宽屏时固定在左侧。 */
export default function AdminLayout() {
    const user = useAuthStore((state) => state.user);
    const dark = useThemeStore((state) => state.baseTheme === "dark");
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const navigation = useRef<HTMLElement>(null);
    useEffect(() => {
        const nav = navigation.current;
        if (!nav) return;
        const observer = new ResizeObserver(() => {
            if (nav.clientHeight) nav.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
        });
        observer.observe(nav);
        return () => observer.disconnect();
    }, [pathname]);
    const toggleTheme = () => useThemeStore.getState().setTheme(dark ? "light" : "dark");
    const logout = async () => {
        await useAuthStore.getState().logout();
        navigate("/login", { replace: true });
    };
    const themeTitle = dark ? "切换为浅色主题" : "切换为深色主题";
    return (
        <div className="flex h-dvh pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] flex-col bg-background text-foreground md:flex-row">
            <aside className="flex min-h-0 w-full shrink-0 flex-col border-b border-border bg-background md:w-52 md:border-r md:border-b-0 lg:w-60">
                <div className="flex items-center justify-between gap-3 px-4 py-2 md:py-4">
                    <MobileNavDrawer desktopNav={navigation} items={nav.map(({ to, label, icon: Icon }) => ({
                        id: to, to, title: label, active: pathname === "/" + to,
                        label: <><Icon /><span>{label}</span></>,
                    }))} />
                    <Link to="overview" className="flex min-w-0 items-center gap-2 rounded-md text-base font-medium tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-md bg-gradient-to-br from-brand to-electric text-white">
                            <Clapperboard className="size-3.5" />
                        </span>
                        <span className="truncate">悦目助手 <span className="text-muted-foreground">{environmentName}后台</span></span>
                    </Link>
                    <div className="flex shrink-0 items-center gap-1 md:hidden">
                        <Button variant="ghost" size="icon-sm" asChild><a href={frontUrl} title="返回前台" aria-label="返回前台"><ExternalLink /></a></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={themeTitle} onClick={toggleTheme}>{dark ? <Sun /> : <Moon />}</Button>
                        {!development && <Button variant="ghost" size="icon-sm" aria-label="退出登录" onClick={() => void logout()}><LogOut /></Button>}
                    </div>
                </div>
                <nav ref={navigation} aria-label="管理导航" className="hidden min-h-0 gap-1 md:flex px-3 py-2 md:flex-col md:overflow-y-auto md:py-3">
                    {nav.map(({ to, label, icon: Icon }) => (
                        <NavLink
                            key={to}
                            to={to}
                            className={({ isActive }) => cn(
                                "flex shrink-0 items-center gap-2.5 rounded-md px-3 py-2 text-sm whitespace-nowrap text-muted-foreground transition outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4",
                                isActive && "bg-accent font-medium text-accent-foreground",
                            )}
                        >
                            <Icon aria-hidden />
                            {label}
                        </NavLink>
                    ))}
                </nav>
                <div className="mt-auto hidden border-t border-border px-4 py-4 md:block">
                    <p className="truncate text-sm font-medium" title={user?.email ?? undefined}>{user?.nickname || user?.email}</p>
                    <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
                    <div className="mt-3 flex items-center gap-1">
                        <Button variant="ghost" size="sm" className="px-2.5" asChild><a href={frontUrl}><ExternalLink />返回前台</a></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={themeTitle} onClick={toggleTheme}>{dark ? <Sun /> : <Moon />}</Button>
                        {!development && <Button variant="ghost" size="icon-sm" aria-label="退出登录" onClick={() => void logout()}><LogOut /></Button>}
                    </div>
                </div>
            </aside>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {mockMode ? <p className="border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs text-muted-foreground">演示模式：后端尚未接入，当前使用模拟接口，数据只保存在本浏览器。</p> : null}
                <main key={pathname} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
                    <div className="@container/admin mx-auto max-w-screen-2xl"><Outlet /></div>
                </main>
            </div>
        </div>
    );
}
