import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { UserStatusActions } from "@workbench/components/layout/user-status-actions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";

export function CanvasTopBar({ canvasScope }: { canvasScope: ScopeBinding }) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    return <header className="@container relative z-50 flex h-12 shrink-0 items-center justify-between gap-2 px-2 sm:px-3"
        style={{ background: theme.node.panel, color: theme.node.text }}>
        <div className="flex min-w-0 items-center">
            <UserStatusActions variant="canvas" region="canvas-leading" canvasScope={canvasScope} />
        </div>
        <div className="flex shrink-0 items-center">
            <UserStatusActions variant="canvas" canvasScope={canvasScope} />
        </div>
    </header>;
}
