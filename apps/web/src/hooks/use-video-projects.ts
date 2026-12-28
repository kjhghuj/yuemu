import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { MARGIN, buildWorkflow, openViewport } from "canvas-plugin-yumu-ecommerce/workflow";

export function useVideoProjects() {
    const navigate = useNavigate();
    const { scope, createProject, renameProject, deleteProjects, creating } = useCanvasProjectActions("projects");
    const create = useCallback(async (mode: "canvas" | "quick", replace = false) => {
        const title = `电商视频项目 ${useCanvasStore.getState().projects.length + 1}`;
        const id = await createProject(title, async id => {
            const workflow = buildWorkflow({ x: MARGIN, y: MARGIN });
            useCanvasStore.getState().updateProject(id, { ...workflow, viewport: openViewport(workflow.nodes, { width: innerWidth, height: innerHeight }) });
        });
        if (id) navigate(`/${mode}/${encodeURIComponent(id)}`, { replace });
        return id;
    }, [createProject, navigate]);
    return { scope, create, creating, renameProject, deleteProjects };
}
