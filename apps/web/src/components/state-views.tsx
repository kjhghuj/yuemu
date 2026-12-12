import type { ReactNode } from "react";
import { CircleAlert, LoaderCircle } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";

/** 列表页的加载、空与失败状态。 */
export function StateView({ className, children }: { className?: string; children: ReactNode }) {
    return (
        <div className={cn("flex min-h-64 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 text-center text-sm text-muted-foreground", className)}>
            {children}
        </div>
    );
}

export function LoadingView({ className, label = "正在加载…" }: { className?: string; label?: string }) {
    return <StateView className={className}><LoaderCircle className="size-5 animate-spin" aria-hidden /><p role="status">{label}</p></StateView>;
}

export function ErrorView({ className, message, onRetry }: { className?: string; message: string; onRetry?: () => void }) {
    return (
        <StateView className={className}>
            <CircleAlert className="size-5" aria-hidden />
            <p role="alert">{message}</p>
            {onRetry ? <Button variant="outline" size="sm" onClick={onRetry}>重试</Button> : null}
        </StateView>
    );
}
