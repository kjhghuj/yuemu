import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";
import { useAuthStore, useSiteStore } from "@infinite-canvas/yumu-client";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { router } from "./router";

document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

// 画布项目属于当前账号：切换或退出账号时清空内存里的项目，登录后重新读取云端项目。
let projectOwner: string | undefined;
function syncProjects(owner: string | undefined) {
    if (owner === projectOwner) return;
    projectOwner = owner;
    useSiteStore.getState().openInbox(owner);
    const store = useCanvasStore.getState();
    store.reset();
    if (owner) void store.load();
}
syncProjects(useAuthStore.getState().user?.id);
useAuthStore.subscribe((state) => syncProjects(state.user?.id));
window.addEventListener("focus", () => {
    const site = useSiteStore.getState();
    void (window.location.pathname === "/" ? site.load() : site.refresh());
});
window.addEventListener("yumu:video-ready", () => {
    toast.success("视频已生成，可在结果节点或历史作品中查看。", workbenchMessageOptions.success);
});
window.addEventListener("yumu:video-failed", event => {
    toast.error((event as CustomEvent<string | null>).detail || "视频生成失败。", workbenchMessageOptions.error);
});

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <AppProviders>
            <RouterProvider router={router} />
        </AppProviders>
    </React.StrictMode>,
);
