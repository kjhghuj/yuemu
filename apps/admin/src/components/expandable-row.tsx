import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

/** 窄屏只折叠次要单元格，保留行内输入与确认操作的挂载状态。 */
export function ExpandableRow({ children, className }: { children: ReactNode; className?: string }) {
    const [expanded, setExpanded] = useState(false);
    return (
        <TableRow onFocusCapture={event => {
            if (event.target.closest("td[data-detail]")) setExpanded(true);
        }} className={cn(
            "@max-[60rem]/admin:grid @max-[60rem]/admin:grid-cols-1 @max-[60rem]/admin:gap-2 @max-[60rem]/admin:px-3 @max-[60rem]/admin:py-3",
            "@max-[60rem]/admin:[&>td]:min-w-0 @max-[60rem]/admin:[&>td]:max-w-full @max-[60rem]/admin:[&>td]:p-0 @max-[60rem]/admin:[&>td]:text-left @max-[60rem]/admin:[&>td]:whitespace-normal @max-[60rem]/admin:[&>td]:wrap-anywhere",
            "@max-[60rem]/admin:[&>td[data-label]]:before:block @max-[60rem]/admin:[&>td[data-label]]:before:text-xs @max-[60rem]/admin:[&>td[data-label]]:before:text-muted-foreground @max-[60rem]/admin:[&>td[data-label]]:before:content-[attr(data-label)]",
            !expanded && "@max-[60rem]/admin:[&>td[data-detail]]:hidden",
            className,
        )}>
            {children}
            <td className="@min-[60rem]/admin:hidden">
                <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
                    className="flex w-full items-center justify-center gap-1 rounded-md py-2 text-xs text-muted-foreground hover:bg-accent">
                    {expanded ? "收起详情" : "展开详情"}<ChevronDown className={cn("size-4", expanded && "rotate-180")} />
                </button>
            </td>
        </TableRow>
    );
}
