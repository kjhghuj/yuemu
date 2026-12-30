// 云端存储：项目保存在悦目助手后端，设备偏好、缩略图等仍保存在本机。
import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import { canvasDocumentSchema, type CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import { createBrowserStorage } from "@infinite-canvas/workbench/services/storage/browser";
import { apiBase, mockMode } from "../api";
import { getToken } from "../stores/auth";
import { api, ApiError, type Project } from "../api";
import { useAuthStore } from "../stores/auth";

/** 云端保存失败的提示不涉及本地程序与目录。 */
class CloudStorageError extends StorageError {
    constructor(error?: unknown) {
        const tooLarge = error instanceof ApiError && error.code === "PROJECT_BODY_LIMIT";
        super(tooLarge ? "STORAGE_INVALID" : "STORAGE_UNAVAILABLE");
        this.message = tooLarge ? error.message : "网络异常，暂时无法保存或读取，请检查网络后重试。";
    }
}

const toDocument = ({ id, title, created_at, updated_at, document }: Project): CanvasDocument =>
    document ?? { schemaVersion: 1, id, title, createdAt: created_at, updatedAt: updated_at, nodes: [], connections: [] };

export function createYumuStorage(): StorageAdapter {
    const local = createBrowserStorage();
    function media(collection: "media" | "images"): StorageAdapter["media"] {
        const store = local[collection];
        async function request(key: string, blob?: Blob) {
            const token = getToken();
            const response = await fetch(apiBase + "/canvas-media/" + encodeURIComponent(key), {
                method: blob ? "PUT" : "GET", body: blob,
                headers: token ? { Authorization: "Bearer " + token } : {},
            });
            if (!response.ok || token !== getToken()) throw new CloudStorageError();
            return response;
        }
        return {
            async getItem<T>(key: string) {
                if (mockMode) return store.getItem<T>(key);
                return await (await request(key)).blob() as T;
            },
            async setItem<T>(key: string, value: T) {
                if (mockMode) return store.setItem(key, value);
                if (!(value instanceof Blob)) throw new StorageError("STORAGE_INVALID");
                await request(key, value);
                return value;
            },
            removeItem: (key) => store.removeItem(key),
            clear: () => store.clear(),
            iterate: (iterator) => store.iterate(iterator),
        };
    }
    // 登录状态由 HTTP 层处理，存储错误交给画布显示。
    async function guard<T>(run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } catch (error) {
            throw error instanceof StorageError ? error : new CloudStorageError(error);
        }
    }
    // 未登录时不读取项目，画布按空列表处理。
    const signedIn = () => Boolean(useAuthStore.getState().user);
    // 项目在服务端已不存在时同样视为删除成功。
    async function remove(key: string) {
        await guard(() => api.deleteProject(key).catch((error: unknown) => { if (!(error instanceof ApiError && error.status === 404)) throw error; }));
    }
    return {
        ...local,
        images: media("images"), media: media("media"),
        projects: {
            persistViewport: true,
            async createProject(title) {
                const project = await guard(() => api.createProject({ title }));
                return { id: project.id, title: project.title, createdAt: project.created_at, updatedAt: project.updated_at };
            },
            async iterate<T, R>(iterator: (value: T, key: string, index: number) => R) {
                if (!signedIn()) return;
                for (const [index, project] of (await guard(() => api.listProjects())).entries()) {
                    await iterator(toDocument(project) as T, project.id, index);
                }
            },
            async getItem<T>(key: string): Promise<T | null> {
                if (!signedIn()) return null;
                const project = await guard(() => api.getProject(key));
                return (project ? toDocument(project) : null) as T | null;
            },
            async setItem(key, value) {
                const parsed = canvasDocumentSchema.safeParse(value);
                if (!parsed.success || parsed.data.id !== key) throw new StorageError("STORAGE_INVALID");
                await guard(() => api.updateProject(key, { title: parsed.data.title, document: parsed.data }));
                return value;
            },
            removeItem: remove,
            async clear() {
                for (const project of await guard(() => api.listProjects())) await remove(project.id);
            },
            async deleteProject(key, deletion) {
                await remove(key);
                return { key, value: null, deletedAt: deletion.deletedAt ?? new Date().toISOString() };
            },
        },
    };
}
