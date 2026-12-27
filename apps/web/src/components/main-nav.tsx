import { Film, Sparkles, FolderClosed, House, Images, ImagePlus } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { MobileNavDrawer } from "@infinite-canvas/workbench/components/layout/mobile-nav-drawer";
import { useCompactLayout } from "../hooks/use-compact-layout";

const destinations = [
    { to: "/canvas", title: "我的项目", icon: FolderClosed },
    { to: "/assets", title: "我的素材", icon: Images },
    { to: "/history", title: "历史作品", icon: Film },
];

/** 站点主导航：宽屏横向展示，窄屏收进抽屉。画布顶栏沿用画布的扁平按钮反馈。 */
export function MainNav({ variant = "bar" }: { variant?: "bar" | "canvas" }) {
    const { pathname } = useLocation();
    const home = { to: "/", title: "首页", icon: House };
    const quick = { to: "/quick", title: "快速创作", icon: Sparkles };
    const compact = useCompactLayout();
    const pages = compact && variant !== "canvas"
        ? destinations.map(link => link.to === "/canvas" ? { ...link, title: "专业画布" } : link)
        : destinations;
    const drawing = { to: "/product-images", title: "电商作图", icon: ImagePlus };
    const links = variant === "canvas" ? pages : [pathname === "/" && !compact ? home : quick, drawing, ...pages];
    const items = (variant === "canvas" ? pages : [home, quick, drawing, ...pages]).map(({ icon: Icon, ...link }) => ({
        id: link.to,
        to: link.to,
        title: link.title,
        active: pathname === link.to || pathname.startsWith(link.to + "/"),
        label: <><Icon className="size-4" /><span>{link.title}</span></>,
    }));
    return (
        <>
            <nav aria-label="主导航" className={cn("hidden items-center md:flex", variant === "canvas" ? "gap-0.5" : "gap-3 lg:gap-5 xl:gap-10")}>
                {links.map((link) => {
                    const active = pathname === link.to || pathname.startsWith(link.to + "/");
                    return (
                        <Link
                            key={link.to}
                            title={variant === "canvas" ? link.title : undefined}
                            to={link.to}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                                "inline-flex shrink-0 items-center whitespace-nowrap text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                                variant === "canvas"
                                    ? cn("gap-1.5 rounded-md px-2 py-1.5 hover:bg-black/5 dark:hover:bg-white/10", active ? "font-medium" : "opacity-70 hover:opacity-100")
                                    : cn("gap-1.5 rounded-md py-2", active ? "font-semibold text-brand" : "opacity-65 hover:opacity-100"),
                            )}
                        >
                            <link.icon className={variant === "canvas" ? "size-4" : cn("hidden size-[18px] lg:block", active && "fill-current/25")} />
                            <span className={variant === "canvas" ? "sr-only @4xl:not-sr-only" : undefined}>{link.title}</span>
                        </Link>
                    );
                })}
            </nav>
            <MobileNavDrawer items={items} />
        </>
    );
}
