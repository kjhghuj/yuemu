import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

/** 窄屏只折叠次要单元格，保留行内输入与确认操作的挂载状态。 */
export function ExpandableRow({ children, className }: { children: ReactNode; className?: string }) {
    const [expanded, setExpanded] = useState(false);
    return (
        <TableRow className={cn(
            "max-lg:grid max-lg:grid-cols-1 max-lg:gap-2 max-lg:px-3 max-lg:py-3",
            "max-lg:[&>td]:min-w-0 max-lg:[&>td]:max-w-full max-lg:[&>td]:p-0 max-lg:[&>td]:text-left max-lg:[&>td]:whitespace-normal max-lg:[&>td]:wrap-anywhere",
            "max-lg:[&>td[data-label]]:before:block max-lg:[&>td[data-label]]:before:text-xs max-lg:[&>td[data-label]]:before:text-muted-foreground max-lg:[&>td[data-label]]:before:content-[attr(data-label)]",
            !expanded && "max-lg:[&>td[data-detail]]:hidden",
            className,
        )}>
            {children}
            <td className="lg:hidden">
                <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
                    className="flex w-full items-center justify-center gap-1 rounded-md py-2 text-xs text-muted-foreground hover:bg-accent">
                    {expanded ? "收起详情" : "展开详情"}<ChevronDown className={cn("size-4", expanded && "rotate-180")} />
                </button>
            </td>
        </TableRow>
    );
}
