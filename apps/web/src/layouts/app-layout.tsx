import { X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { Link, Outlet, useLocation, useMatch, useNavigationType } from "react-router-dom";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { ConfirmationDialog } from "@workbench/components/ui/confirmation-dialog";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { mockMode, useAuthStore, useSiteStore } from "@infinite-canvas/yumu-client";
import { AccountMenu } from "../components/account-menu";
import { Brand } from "../components/brand";
import { MainNav } from "../components/main-nav";
import { Notifications } from "../components/notifications";
import { ThemeToggle } from "../components/theme-toggle";
import { WalletBadge } from "../components/wallet-badge";
import { useCompactLayout } from "../hooks/use-compact-layout";

const scrollPositions = new Map<string, number>();

/** 画布沿用站点导航，编辑器独立管理视口和滚动。 */
export default function AppLayout({ hideHeader = false }: { hideHeader?: boolean }) {
    const { pathname, key } = useLocation();
    const owner = useAuthStore(state => state.user?.id);
    const navigation = useNavigationType();
    const home = pathname === "/";
    const canvas = !!useMatch("/canvas/:id");
    const theme = canvasThemes[useThemeStore(s => s.theme)];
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
    const notices = <>
        {mockMode && (
            <p className="border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs text-muted-foreground">演示模式：后端尚未接入，当前使用模拟接口，数据只保存在本浏览器。</p>
        )}
        {announcement && (
            <p className="max-h-[25dvh] shrink-0 overflow-y-auto border-b border-border bg-muted/60 px-4 py-1.5 text-center text-xs wrap-anywhere text-muted-foreground">{announcement.title}　{announcement.body} {announcement.target && <Link className="underline" to={announcement.target}>查看</Link>}
                <button className="ml-2 align-middle" aria-label="关闭横幅" onClick={() => void useSiteStore.getState().mark([announcement.key], "hidden").catch(() => toast.error("关闭失败，请重试"))}><X className="size-4" /></button></p>
        )}
    </>;
    return (
        <div ref={shell} className={cn(
            "h-dvh bg-background text-foreground pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]",
            home ? "overflow-y-auto" : "flex flex-col",
        )}>
            {home && notices}
            {!hideHeader && <header data-canvas-shortcuts-ignore
                style={canvas ? { background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke } : undefined}
                className={cn(
                "grid shrink-0 grid-cols-[auto_auto_1fr] items-center justify-items-start gap-2 px-3 sm:px-6 md:grid-cols-[1fr_auto_1fr]",
                canvas && "border-b lg:px-8",
                home ? "relative z-10 -mb-18 h-18 bg-linear-to-b from-black/30 to-transparent text-white lg:px-8 [&_button]:text-white [&_button:hover]:bg-white/10 [&_button:hover]:text-white [&_[aria-current]]:text-white" : "h-14",
            )}>
                <Brand variant={home || canvas ? "home" : "bar"} />
                <MainNav />
                <div className="flex items-center justify-self-end gap-0.5 sm:gap-1">
                    <ThemeToggle />
                    <Notifications />
                    <div className="flex items-center divide-x divide-current/15 rounded-full border border-current/15 bg-current/5 backdrop-blur-lg">
                        <WalletBadge />
                        <AccountMenu variant={canvas ? "canvas" : "bar"} />
                    </div>
                </div>
            </header>}
            {!home && !canvas && notices}
            <ConfirmationDialog key={owner} />
            {canvas ? <div className="min-h-0 flex-1 overflow-hidden [&>main]:p-0"><Outlet /></div>
                : <main ref={main} className={home ? undefined : "min-h-0 flex-1 overflow-y-auto"}><Outlet /></main>}
        </div>
    );
}
