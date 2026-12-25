// 悦目助手启动：项目保存在云端，模型由后端管理，关闭第三方插件，只随应用打包官方电商视频插件。
import ecommerce from "canvas-plugin-yumu-ecommerce/package.json";
import { readPluginPackage } from "@infinite-canvas/shared/plugins";
import { closeLocalMedia } from "@infinite-canvas/workbench/lib/canvas/local-media";
import { initializeModels } from "@infinite-canvas/workbench/services/api/models/runtime";
import { initializeChannels } from "@infinite-canvas/workbench/services/channels/runtime";
import { initializeNetwork } from "@infinite-canvas/workbench/services/network/runtime";
import { initializePlugins } from "@infinite-canvas/workbench/services/plugins/runtime";
import { createBrowserStorageInspection } from "@infinite-canvas/workbench/services/storage-inspection/browser";
import { initializeStorageInspection } from "@infinite-canvas/workbench/services/storage-inspection/runtime";
import { prepareBrowserStorage } from "@infinite-canvas/workbench/services/storage/browser-stores";
import { initializeStorage } from "@infinite-canvas/workbench/services/storage/runtime";
import { createBrowserWorkspaceConfig } from "@infinite-canvas/workbench/services/workspace-config/browser";
import { initializeWorkspaceConfig } from "@infinite-canvas/workbench/services/workspace-config/runtime";
import { loadWorkspaceConfig } from "@workbench/stores/use-workspace-config-store";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import {
    loadEnvironment, createHttpApi, createMockApi, createYumuPlugins, createYumuStorage, directNetwork,
    getToken, initializeYumu, useAuthStore, useSiteStore, useWalletStore,
} from "@infinite-canvas/yumu-client";

export async function startYumuWeb() {
    // 侧边栏页签、拖入与粘贴入口在画布模块加载时读取该开关，必须最先关闭。
    closeLocalMedia();
    await prepareBrowserStorage();
    initializeStorage(createYumuStorage());
    initializeStorageInspection(createBrowserStorageInspection());
    initializeWorkspaceConfig(createBrowserWorkspaceConfig());
    await loadWorkspaceConfig();
    initializeNetwork(directNetwork);
    // 模型脚本库在导入时读取存储，必须等存储初始化后再加载。
    const { loadChannelConfig } = await import("@workbench/stores/use-config-store");
    const { managedChannels, managedModels } = await import("@infinite-canvas/yumu-client/adapters/models");
    initializeChannels(managedChannels);
    initializeModels(managedModels);

    const base = import.meta.env.VITE_YUMU_API_BASE?.trim() || "/api/v1";
    await loadEnvironment(base);
    const http = createHttpApi(base, getToken, (error) => {
        if (error.status === 401 && error.code === "AUTH_REQUIRED") useAuthStore.getState().expire();
    });
    initializeYumu(base === "mock" ? { ...createMockApi(getToken), mock: true } : { ...http, mock: false });

    const bundled = [
        { name: "@infinite-canvas/web", version: __APP_VERSION__, infiniteCanvas: { id: "yumu-shell", name: "悦目助手", client: "client.js" } },
        ecommerce,
    ].map((value) => ({ package: readPluginPackage(value), registry: "", enabled: true, installedAt: "" }));
    const { registerBundledPlugin, ensurePluginsLoaded } = await import("@infinite-canvas/workbench/lib/plugins/manager");
    const [shell, plugin] = bundled;
    registerBundledPlugin(shell.package, () => import("./shell/plugin"));
    registerBundledPlugin(plugin.package, () => import("canvas-plugin-yumu-ecommerce/client"));
    initializePlugins(createYumuPlugins(bundled));
    // 等官方插件注册完成再渲染界面：否则直接打开画布时，顶栏会先闪出开源版的文档、版本、GitHub 与 Agent 入口。
    await ensurePluginsLoaded().catch((error) => console.error("[plugins] startup failed", error));
    const started = () => bundled.every(({ package: pkg }) => usePluginStore.getState().states[pkg.infiniteCanvas.id]?.status !== "starting");
    if (!started()) {
        await new Promise<void>((resolve) => {
            const unsubscribe = usePluginStore.subscribe(() => {
                if (started()) {
                    unsubscribe();
                    resolve();
                }
            });
        });
    }

    await useAuthStore.getState().restore();
    // 本机留有登录令牌却无法向后台确认时，不进入未登录界面，避免被误认为已经退出。
    if (getToken() && !useAuthStore.getState().user) throw new Error("YUMU_UNREACHABLE");
    await loadChannelConfig();
    const refresh = () => void loadChannelConfig().catch((error) => console.error("[yumu] 模型列表更新失败", error));
    useAuthStore.subscribe((state, previous) => { if (state.user?.id !== previous.user?.id) refresh(); });
    window.addEventListener("focus", refresh);
    void useSiteStore.getState().load();
    void useWalletStore.getState().refresh();
}
