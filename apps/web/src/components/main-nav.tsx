import { Film, FolderClosed, House, Images } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { MobileNavDrawer } from "@infinite-canvas/workbench/components/layout/mobile-nav-drawer";

const destinations = [
    { to: "/canvas", title: "我的项目", icon: FolderClosed },
    { to: "/assets", title: "我的素材", icon: Images },
    { to: "/history", title: "历史作品", icon: Film },
];

/** 站点主导航：宽屏横向展示，窄屏收进抽屉。画布顶栏沿用画布的扁平按钮反馈。 */
export function MainNav({ variant = "bar" }: { variant?: "bar" | "canvas" }) {
    const { pathname } = useLocation();
    const links = variant === "canvas" ? destinations : [{ to: "/", title: "首页", icon: House }, ...destinations];
    const items = links.map(({ icon: Icon, ...link }) => ({
        id: link.to,
        to: link.to,
        title: link.title,
        active: pathname === link.to,
        label: <><Icon className="size-4" /><span>{link.title}</span></>,
    }));
    return (
        <>
            <nav aria-label="主导航" className={cn("hidden items-center md:flex", variant === "canvas" ? "gap-0.5" : "gap-4 lg:gap-10 xl:gap-14")}>
                {links.map((link) => {
                    const active = pathname === link.to;
                    return (
                        <Link
                            key={link.to}
                            to={link.to}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                                "inline-flex shrink-0 items-center whitespace-nowrap text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                                variant === "canvas"
                                    ? cn("rounded-md px-2.5 py-1.5 hover:bg-black/5 dark:hover:bg-white/10", active ? "font-medium" : "opacity-70 hover:opacity-100")
                                    : cn("gap-1.5 rounded-md py-2", active ? "font-semibold" : "opacity-65 hover:opacity-100"),
                            )}
                        >
                            {variant === "bar" && <link.icon className={cn("size-[18px]", active && "fill-current/25")} />}
                            {link.title}
                        </Link>
                    );
                })}
            </nav>
            <MobileNavDrawer items={items} />
        </>
    );
}
