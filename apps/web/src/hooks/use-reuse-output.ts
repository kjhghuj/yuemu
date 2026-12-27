import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, useAuthStore } from "@infinite-canvas/yumu-client";
import { usePluginViewScope } from "@workbench/hooks/use-plugin-view-scope";
import { storage } from "@workbench/services/storage/runtime";
import { createProject } from "@workbench/lib/canvas/project-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { listAssets } from "canvas-plugin-yumu-ecommerce/lib/assets";
import { errorMessage } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { fillWorkflow } from "canvas-plugin-yumu-ecommerce/lib/restore-analysis";
import { buildWorkflow, MARGIN, openViewport } from "canvas-plugin-yumu-ecommerce/workflow";

export function useReuseOutput() {
    const navigate = useNavigate();
    const owner = useAuthStore(s => s.user?.id);
    const scope = usePluginViewScope("reuse:" + owner);
    const [copying, setCopying] = useState(false);
    const running = useRef(false);
    async function reuse(outputId: string) {
        if (!scope || !owner || running.current) return;
        const key = "yumu:reuse:" + owner + ":" + outputId;
        running.current = true;
        setCopying(true);
        try {
            await useCanvasStore.getState().flush();
            scope.signal.throwIfAborted();
            const store = useCanvasStore.getState();
            const previous = await storage.state.getItem<string>(key);
            scope.signal.throwIfAborted();
            const existing = previous && store.openProject(previous);
            if (existing && (existing.nodes.length || existing.connections.length || existing.title !== "同款视频草稿")) {
                await store.flush(existing.id);
                await storage.state.removeItem(key);
                scope.signal.throwIfAborted();
                toast.info("已打开上次创建的项目，保留现有内容。");
                navigate("/quick/" + encodeURIComponent(existing.id));
                return;
            }
            const assets = await listAssets(true);
            scope.signal.throwIfAborted();
            const id = existing ? existing.id : await createProject("同款视频草稿", id => storage.state.setItem(key, id));
            scope.signal.throwIfAborted();
            const empty = existing || store.openProject(id);
            if (!empty) throw new Error("同款项目已移除，请重试。");
            const draft = await api.reuseOutput(outputId, id);
            scope.signal.throwIfAborted();
            if (draft.issue && (!draft.request.director_choice || !draft.request.video_choice)) {
                draft.request.director_choice ||= "unavailable";
                draft.request.video_choice ||= "unavailable";
            }
            const workflow = buildWorkflow({ x: MARGIN, y: MARGIN });
            fillWorkflow(workflow.nodes, assets, draft);
            if (store.openProject(id) !== empty) throw new Error("同款项目已变化，请重试。");
            store.updateProject(id, { ...workflow, viewport: openViewport(workflow.nodes, { width: innerWidth, height: innerHeight }) });
            await store.flush(id);
            scope.signal.throwIfAborted();
            await storage.state.removeItem(key);
            scope.signal.throwIfAborted();
            if (draft.issue) toast.warning(draft.issue);
            navigate("/quick/" + encodeURIComponent(id));
        } catch (error) {
            if (!scope.signal.aborted) toast.error(errorMessage(error));
        } finally {
            running.current = false;
            setCopying(false);
        }
    }
    return { copying, reuse };
}
