import { Play } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { useSiteStore } from "@infinite-canvas/yumu-client";

/** 站点标识：后台配置了 Logo 时使用 Logo，否则使用品牌图标。画布顶栏里要给项目名称让出宽度，窄一档才显示文字。 */
export function Brand({ variant = "bar" }: { variant?: "bar" | "canvas" | "home" }) {
    const logo = useSiteStore((state) => state.settings?.logo_url);
    const home = variant === "home";
    return (
        <Link
            to="/"
            aria-label="悦目助手"
            title="悦目助手"
            className={cn(
                "inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md text-base font-medium tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                home && "text-lg font-semibold tracking-normal",
                variant === "canvas" && "px-1.5 py-1 transition hover:bg-black/5 dark:hover:bg-white/10",
            )}
        >
            {logo ? (
                <img src={logo} alt="" className={home ? "size-8 object-contain" : "size-6 object-contain"} />
            ) : (
                <span aria-hidden className={cn("grid size-5 shrink-0 place-items-center rounded-md bg-gradient-to-br from-brand to-electric text-white", home && "size-7 rounded-[9px]")}>
                    <Play className={home ? "size-4 fill-current" : "size-3 fill-current"} />
                </span>
            )}
            <span className={variant === "canvas" ? "hidden @5xl:inline" : home ? "hidden min-[374px]:inline" : "hidden min-[420px]:inline"}>悦目助手</span>
        </Link>
    );
}
