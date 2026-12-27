import { X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { Link, Outlet, useLocation, useNavigationType } from "react-router-dom";
import { environmentName, mockMode, useSiteStore } from "@infinite-canvas/yumu-client";
import { AccountMenu } from "../components/account-menu";
import { Brand } from "../components/brand";
import { MainNav } from "../components/main-nav";
import { Notifications } from "../components/notifications";
import { ThemeToggle } from "../components/theme-toggle";
import { WalletBadge } from "../components/wallet-badge";
import { useCompactLayout } from "../hooks/use-compact-layout";

const scrollPositions = new Map<string, number>();

/** 首页、登录页与各业务页面共用的顶栏布局；创作画布是全屏页面，不经过这里。 */
export default function AppLayout() {
    const { pathname, key } = useLocation();
    const navigation = useNavigationType();
    const home = pathname === "/";
    const mobileStudio = useCompactLayout() && pathname.startsWith("/quick/");
    const shell = useRef<HTMLDivElement>(null);
    const main = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const container = home ? shell.current : main.current;
        if (!container) return;
        const top = navigation === "POP" ? scrollPositions.get(key) ?? 0 : 0;
        container.scrollTop = top;
        const remember = () => scrollPositions.set(key, container.scrollTop);
        container.addEventListener("scroll", remember);
        return () => container.removeEventListener("scroll", remember);
    }, [home, key, navigation]);
    useLayoutEffect(() => {
        const viewport = window.visualViewport;
        const root = shell.current;
        if (!mobileStudio || !viewport || !root) return;
        // 部分软键盘只缩小可视视口，保留双指缩放时的原生滚动。
        const update = (event?: Event) => {
            const resize = viewport.scale === 1 && viewport.height < window.innerHeight;
            root.style.height = resize ? viewport.height + "px" : "";
            root.style.top = resize ? viewport.offsetTop + "px" : "";
            root.style.position = resize ? "fixed" : "";
            root.style.width = resize ? "100%" : "";
            const input = document.activeElement;
            if (event?.type === "resize" && viewport.scale === 1 && input instanceof HTMLTextAreaElement && root.contains(input)) {
                input.scrollIntoView({ block: "nearest" });
            }
        };
        update();
        viewport.addEventListener("resize", update);
        viewport.addEventListener("scroll", update);
        return () => {
            viewport.removeEventListener("resize", update);
            viewport.removeEventListener("scroll", update);
            root.style.height = root.style.top = root.style.position = root.style.width = "";
        };
    }, [mobileStudio]);
    const announcement = useSiteStore(state => state.messages.find(item => item.banner && !item.hidden));
    return (
        <div ref={shell} className={home ? "h-dvh pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] overflow-y-auto bg-background text-foreground" : "flex h-dvh pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] flex-col bg-background text-foreground"}>
            <header className={home && !mockMode && !announcement
                ? "relative z-10 -mb-16 grid h-16 shrink-0 grid-cols-[auto_auto_1fr] items-center gap-2 bg-gradient-to-b from-black/60 to-transparent px-3 text-white sm:px-6 md:grid-cols-[1fr_auto_1fr] [&_button]:text-white"
                : "grid h-14 shrink-0 grid-cols-[auto_auto_1fr] items-center gap-2 px-3 sm:px-6 md:grid-cols-[1fr_auto_1fr]"}>
                <div className="flex items-center gap-3">
                    <Brand />
                    <span className="hidden text-xs opacity-60 lg:inline">{environmentName}</span>
                </div>
                <MainNav />
                <div className="flex items-center justify-self-end gap-0.5 sm:gap-1">
                    <ThemeToggle />
                    <Notifications />
                    <div className="flex items-center divide-x divide-current/15 rounded-full border border-current/15 bg-current/5 backdrop-blur-lg">
                        <WalletBadge />
                        <AccountMenu />
                    </div>
                </div>
            </header>
            {mockMode ? (
                <p className="border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs text-muted-foreground">演示模式：后端尚未接入，当前使用模拟接口，数据只保存在本浏览器。</p>
            ) : null}
            {announcement ? (
                <p className="max-h-[25dvh] shrink-0 overflow-y-auto border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs wrap-anywhere text-muted-foreground">{announcement.title}　{announcement.body} {announcement.target && <Link className="underline" to={announcement.target}>查看</Link>}
                    <button className="ml-2 align-middle" aria-label="关闭横幅" onClick={() => void useSiteStore.getState().mark([announcement.key], "hidden").catch(() => toast.error("关闭失败，请重试"))}><X className="size-4" /></button></p>
            ) : null}
            <main ref={main} className={home ? undefined : "min-h-0 flex-1 overflow-y-auto"}><Outlet /></main>
        </div>
    );
}
