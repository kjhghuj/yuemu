import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@infinite-canvas/yumu-client";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { listAssets } from "canvas-plugin-yumu-ecommerce/lib/assets";
import { errorMessage } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { fillWorkflow } from "canvas-plugin-yumu-ecommerce/lib/restore-analysis";
import { buildWorkflow, MARGIN, openViewport } from "canvas-plugin-yumu-ecommerce/workflow";

export function useReuseOutput() {
    const navigate = useNavigate();
    const { createProject, scope } = useCanvasProjectActions("reuse");
    const [copying, setCopying] = useState(false);
    const running = useRef(false);
    const pending = useRef(new Map<string, string>());
    async function reuse(outputId: string) {
        if (!scope || running.current) return;
        running.current = true;
        setCopying(true);
        try {
            await useCanvasStore.getState().flush();
            scope.signal.throwIfAborted();
            const id = pending.current.get(outputId) ?? await createProject("同款视频草稿");
            if (!id) return;
            pending.current.set(outputId, id);
            const [draft, assets] = await Promise.all([api.reuseOutput(outputId, id), listAssets(true)]);
            scope.signal.throwIfAborted();
            if (draft.issue && (!draft.request.director_choice || !draft.request.video_choice)) {
                draft.request.director_choice ||= "unavailable";
                draft.request.video_choice ||= "unavailable";
            }
            const workflow = buildWorkflow({ x: MARGIN, y: MARGIN });
            fillWorkflow(workflow.nodes, assets, draft);
            const store = useCanvasStore.getState();
            store.updateProject(id, { ...workflow, viewport: openViewport(workflow.nodes, { width: innerWidth, height: innerHeight }) });
            await store.flush(id);
            scope.signal.throwIfAborted();
            pending.current.delete(outputId);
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
