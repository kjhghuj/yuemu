import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { DropdownMenu } from "radix-ui";
import { Ellipsis, Puzzle } from "lucide-react";
import type { PluginMenuItem, PluginMenuTarget } from "@infinite-canvas/plugin-sdk";
import { usePluginMenu } from "@workbench/hooks/use-plugin-menu";

export function CanvasToolbarContent({ target, items: defaults, showLabels, compact }: { compact?: boolean; target: PluginMenuTarget; items: PluginMenuItem[]; showLabels: boolean }) {
    const { items, theme, execute, renderItemContent } = usePluginMenu(target, defaults);
    const nodeToolbar = target.location === "canvas.nodeToolbar";
    const pinned = ["builtin:tool", "builtin:undo", "builtin:upload", "builtin:extensions", "builtin:delete", "builtin:appearance"];
    const more = compact ? items.filter(item => item.type === "action" && !pinned.includes(item.id)) : [];
    return <TooltipProvider delayDuration={200} skipDelayDuration={0}>{items.map((item) => {
        if (compact && (item.type === "separator" || more.includes(item))) return null;
        if (item.type === "separator") return <div key={item.id} role="separator" className="mx-1 h-6 w-px shrink-0" style={{ background: theme.toolbar.border }} />;
        if (item.type === "content") return <div key={item.id} className="inline-flex min-w-0 items-center" data-canvas-content={item.id}>{renderItemContent(item)}</div>;
        const button = <button
            type="button"
            data-canvas-action={item.id}
            aria-label={item.tooltip ?? item.title}
            aria-pressed={item.active}
            disabled={item.disabled}
            className={`inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg transition hover:bg-black/5 disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-white/10 [&_svg]:size-4 ${nodeToolbar ? "mx-1 h-9 px-2.5 text-[15px]" : "h-8 min-w-8 px-2 text-xs"}`}
            style={{ color: item.active && target.location === "canvas.zoomControls" ? theme.toolbar.activeText : item.danger ? "var(--destructive)" : theme.toolbar.item, background: item.active ? theme.toolbar.activeBg : undefined }}
            onClick={() => execute(item)}
        >
            {item.icon ?? <Puzzle />}
            {(item.showLabel ?? showLabels) ? <span className={target.location === "canvas.toolbar" ? "max-md:sr-only" : undefined}>{item.title}</span> : null}
        </button>;
        return <Tooltip key={item.id}>
            <TooltipTrigger asChild data-canvas-no-zoom>
                {item.disabled ? <span role="button" tabIndex={0} aria-disabled aria-label={item.tooltip ?? item.title} aria-pressed={item.active} className="inline-flex shrink-0 cursor-not-allowed rounded-lg">{button}</span> : button}
            </TooltipTrigger>
            <TooltipContent side="top" className="z-[1100]" data-canvas-no-zoom>{item.tooltip ?? item.title}</TooltipContent>
        </Tooltip>;
    })}
        {more.length > 0 && <DropdownMenu.Root>
            <DropdownMenu.Trigger className="grid size-9 place-items-center rounded-md hover:bg-black/5 dark:hover:bg-white/10" aria-label="更多画布操作">
                <Ellipsis className="size-4" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content side="top" align="end" sideOffset={12} collisionPadding={12} data-canvas-no-zoom
                    className="z-[1000] max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-40 overflow-y-auto rounded-xl border p-1 shadow-lg"
                    style={{ background: theme.toolbar.panel, color: theme.toolbar.item, borderColor: theme.toolbar.border }}>
                    {more.map(item => item.type === "action" && <DropdownMenu.Item key={item.id} disabled={item.disabled}
                        className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm outline-none data-disabled:opacity-40 data-highlighted:bg-black/5 dark:data-highlighted:bg-white/10 [&_svg]:size-4"
                        style={{ color: item.danger ? "var(--destructive)" : undefined }} onSelect={() => execute(item)}>
                        {item.icon ?? <Puzzle />}{item.title}
                    </DropdownMenu.Item>)}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>}
    </TooltipProvider>;
}
