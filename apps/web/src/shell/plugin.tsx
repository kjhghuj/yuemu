// 画布顶栏的站点导航、余额与账户菜单。创作画布沿用上游的画布与独立顶栏，
// 这些内容通过官方扩展点挂进画布顶栏，画布页不再单独叠一条应用顶栏。
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { quickFlow } from "canvas-plugin-yumu-ecommerce/lib/quick";
import { contribute, definePlugin, type PluginApplicationActions } from "@infinite-canvas/plugin-sdk";
import { applicationActions } from "@infinite-canvas/plugin-sdk/builtin";
import { AccountMenu } from "../components/account-menu";
import { Brand } from "../components/brand";
import { MainNav } from "../components/main-nav";
import { WalletBadge } from "../components/wallet-badge";

function CanvasNav({ scope }: { scope: ScopeBinding }) {
    const navigate = useNavigate();
    const [switching, setSwitching] = useState(false);
    async function openSimple() {
        const { projectId, signal } = scope;
        if (!projectId || signal.aborted || switching) return;
        setSwitching(true);
        try {
            const store = useCanvasStore.getState();
            await store.flush(projectId);
            if (signal.aborted) return;
            const project = store.openProject(projectId);
            if (!project || !quickFlow(project.nodes, project.connections)) {
                toast.info("简单模式需要一组完整的创作流程。多组或连线不完整时，请继续使用专业画布。");
                return;
            }
            navigate("/quick/" + encodeURIComponent(projectId));
        } catch {
            if (!signal.aborted) toast.error("项目保存失败，请重试。");
        } finally {
            if (!signal.aborted) setSwitching(false);
        }
    }
    return (
        <div className="flex shrink-0 items-center gap-1 @3xl:gap-3">
            <div className="hidden @md:contents"><Brand variant="canvas" /></div>
            <MainNav variant="canvas" />
            <Button variant="ghost" size="sm" disabled={switching} onClick={() => void openSimple()}
                className="px-1 text-xs text-inherit hover:bg-black/5 hover:text-inherit has-[>svg]:px-1 dark:hover:bg-white/10 @md:text-sm @md:has-[>svg]:px-2">
                <Sparkles className="hidden @md:block" />简单模式
            </Button>
            <span aria-hidden className="mx-1 hidden h-4 w-px shrink-0 bg-current/15 @xl:block" />
        </div>
    );
}

const actions: PluginApplicationActions = {
    transform: ({ target, items }) => {
        if (target.variant !== "canvas") return [...items];
        if (target.region === "canvas-leading") {
            return [{ id: "yumu-shell:nav", type: "content", title: "悦目助手导航", content: <CanvasNav scope={target.canvasScope!} /> }, ...items];
        }
        return [
            ...items,
            { id: "yumu-shell:wallet", type: "content", title: "账户余额", content: <WalletBadge variant="canvas" /> },
            { id: "yumu-shell:account", type: "content", title: "账户菜单", content: <AccountMenu variant="canvas" /> },
        ];
    },
};

export default definePlugin({
    contributions: [contribute(applicationActions, { id: "yumu-shell:application-actions", value: actions })],
});
