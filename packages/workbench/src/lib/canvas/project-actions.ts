import { PluginError } from "@infinite-canvas/shared/plugins";
import { storage } from "@workbench/services/storage/runtime";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

const deletions = new Map<string, Promise<void>>();

function deleteProject(projectId: string) {
    const pending = deletions.get(projectId);
    if (pending) return pending;
    const store = useCanvasStore.getState();
    store.beginProjectDeletion([projectId]);
    const deletion = (async () => {
        try {
            // 删除项目只需停止现有会话，不加载浏览器模型客户端。
            const { useAgentChatStore } = await import("@workbench/stores/use-agent-chat-store");
            const run = useAgentChatStore.getState().run;
            if (run?.projectId === projectId) {
                run.controller.abort();
                await run.done;
            }
            await useAgentChatStore.getState().flush(projectId);
            await useAgentChatStore.getState().deleteProjectThreads([projectId]);
            await store.deleteProjects([projectId]);
        } catch (error) {
            store.failProjectDeletion([projectId]);
            throw error;
        } finally {
            if (deletions.get(projectId) === deletion) deletions.delete(projectId);
        }
    })();
    deletions.set(projectId, deletion);
    return deletion;
}

export async function createProject(title: string, onCreated?: (id: string) => Promise<unknown>) {
    const store = useCanvasStore.getState();
    if (!store.hydrated) throw new PluginError("PLUGIN_OPERATION_FAILED");
    const created = await storage.projects.createProject?.(title);
    const projectId = store.importProject({ id: created?.id, title: created?.title ?? title, createdAt: created?.createdAt });
    if (onCreated) await onCreated(projectId);
    await useCanvasStore.getState().flush(projectId);
    return projectId;
}

export async function renameProject(projectId: string, title: string) {
    if (!useCanvasStore.getState().hydrated) throw new PluginError("PLUGIN_OPERATION_FAILED");
    if (!useCanvasStore.getState().openProject(projectId)) throw new PluginError("PLUGIN_NOT_FOUND");
    useCanvasStore.getState().renameProject(projectId, title);
    await useCanvasStore.getState().flush(projectId);
}

export async function deleteProjects(projectIds: string[]) {
    const store = useCanvasStore.getState();
    if (!store.hydrated) throw new PluginError("PLUGIN_OPERATION_FAILED");
    const ids = [...new Set(projectIds)];
    if (!ids.length) return;
    if (ids.some((id) => !store.projects.some((project) => project.id === id) && !store.deletedProjects.some((project) => project.id === id))) throw new PluginError("PLUGIN_NOT_FOUND");
    const results = await Promise.allSettled(ids.map(deleteProject));
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
}
