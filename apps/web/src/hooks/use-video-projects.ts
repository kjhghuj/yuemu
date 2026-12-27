import { useNavigate } from "react-router-dom";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { MARGIN, buildWorkflow, openViewport } from "canvas-plugin-yumu-ecommerce/workflow";

export function useVideoProjects() {
    const navigate = useNavigate();
    const { createProject, renameProject, deleteProjects, creating } = useCanvasProjectActions("projects");
    const create = async (mode: "canvas" | "quick" = "canvas") => {
        const id = await createProject(`电商视频项目 ${useCanvasStore.getState().projects.length + 1}`);
        if (!id) return;
        const workflow = buildWorkflow({ x: MARGIN, y: MARGIN });
        useCanvasStore.getState().updateProject(id, { ...workflow, viewport: openViewport(workflow.nodes, { width: innerWidth, height: innerHeight }) });
        navigate(`/${mode}/${encodeURIComponent(id)}`);
    };
    return { create, creating, renameProject, deleteProjects };
}
