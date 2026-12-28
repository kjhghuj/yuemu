// 站点导航由 AppLayout 提供，画布工具栏只保留项目操作。
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { PanelsTopLeft } from "lucide-react";
import { toast } from "sonner";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { quickFlow } from "canvas-plugin-yumu-ecommerce/lib/quick";
import { contribute, definePlugin, type PluginApplicationActions } from "@infinite-canvas/plugin-sdk";
import { applicationActions } from "@infinite-canvas/plugin-sdk/builtin";

function SimpleModeButton({ scope }: { scope: ScopeBinding }) {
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
        <Button variant="ghost" size="sm" disabled={switching} onClick={() => void openSimple()} title="切换当前项目到简单模式"
            className="text-inherit hover:bg-black/5 hover:text-inherit has-[>svg]:px-2 dark:hover:bg-white/10">
            <PanelsTopLeft />简单模式
        </Button>
    );
}

const actions: PluginApplicationActions = {
    transform: ({ target, items }) => {
        if (target.variant !== "canvas") return [...items];
        if (target.region === "status") return items.filter(item => item.id !== "builtin:theme");
        return [...items, { id: "yumu-shell:simple", type: "content", title: "简单模式", content: <SimpleModeButton scope={target.canvasScope!} /> }];
    },
};

export default definePlugin({
    contributions: [contribute(applicationActions, { id: "yumu-shell:application-actions", value: actions })],
});
