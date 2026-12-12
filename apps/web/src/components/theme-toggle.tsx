import { Moon, Sun } from "lucide-react";
import { useThemeStore } from "@workbench/stores/use-theme-store";

export function ThemeToggle() {
    const dark = useThemeStore((state) => state.theme === "dark");
    const title = dark ? "切换为浅色主题" : "切换为深色主题";
    return (
        <button
            type="button"
            aria-label={title}
            title={title}
            onClick={() => useThemeStore.getState().setTheme(dark ? "light" : "dark")}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>
    );
}
