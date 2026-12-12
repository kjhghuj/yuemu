import { type ReactNode, useLayoutEffect } from "react";
import { TooltipProvider } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { Toaster } from "@workbench/components/ui/sonner";
import { useThemeStore } from "@workbench/stores/use-theme-store";

/** 后台不加载画布与插件，只保留提示、悬停提示与主题；没有主题插件参与，直接使用基础主题。 */
export function Providers({ children }: { children: ReactNode }) {
    const theme = useThemeStore((state) => state.baseTheme);
    useLayoutEffect(() => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        document.documentElement.style.colorScheme = theme;
    }, [theme]);
    return (
        <TooltipProvider>
            {children}
            <Toaster theme={theme} />
        </TooltipProvider>
    );
}
