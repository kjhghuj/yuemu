import type { ReactNode } from "react";

/** 业务页面的统一页头：标题、说明与右侧操作。 */
export function PageHeader({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
    return (
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
            <div>
                <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
            </div>
            {children}
        </header>
    );
}
