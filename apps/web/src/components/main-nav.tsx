import { Film, Sparkles, FolderClosed, House, Images, ImagePlus } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { MobileNavDrawer } from "@infinite-canvas/workbench/components/layout/mobile-nav-drawer";

const destinations = [
    { to: "/canvas", title: "我的项目", icon: FolderClosed },
    { to: "/assets", title: "我的素材", icon: Images },
    { to: "/history", title: "历史作品", icon: Film },
];

/** 全站共用同一组入口，窄屏收进抽屉。 */
export function MainNav() {
    const { pathname } = useLocation();
    const home = { to: "/", title: "首页", icon: House };
    const quick = { to: "/quick", title: pathname.startsWith("/quick/") ? "新建快速创作" : "快速创作", icon: Sparkles };
    const drawing = { to: "/product-images", title: "电商作图", icon: ImagePlus };
    const links = [home, quick, drawing, ...destinations];
    const items = links.map(({ icon: Icon, ...link }) => ({
        id: link.to,
        to: link.to,
        title: link.title,
        active: pathname === link.to || pathname.startsWith(link.to + "/"),
        label: <><Icon className="size-4" /><span>{link.title}</span></>,
    }));
    return (
        <>
            <nav aria-label="主导航" className="hidden items-center gap-2 md:flex lg:gap-4 xl:gap-6 2xl:gap-10">
                {links.map((link) => {
                    const active = pathname === link.to || pathname.startsWith(link.to + "/");
                    return (
                        <Link
                            key={link.to}
                            title={link.to === "/quick" ? "新建项目并进入简单模式" : undefined}
                            to={link.to}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                                "inline-flex shrink-0 items-center gap-1.5 rounded-md py-2 text-sm whitespace-nowrap outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                                active ? "font-semibold text-brand" : "opacity-65 hover:opacity-100",
                            )}
                        >
                            <link.icon className={cn("hidden size-[18px] lg:block", active && "fill-current/25")} />
                            <span>{link.title}</span>
                        </Link>
                    );
                })}
            </nav>
            <MobileNavDrawer items={items} />
        </>
    );
}
