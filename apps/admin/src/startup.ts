// 管理后台启动：只接入悦目助手后端与登录状态，不初始化画布、模型和插件。
import { loadEnvironment, createHttpApi, createMockApi, getToken, initializeYumu, useAuthStore } from "@infinite-canvas/yumu-client";

export async function startAdmin() {
    const base = import.meta.env.VITE_YUMU_API_BASE?.trim() || "/api/v1";
    await loadEnvironment(base);
    const http = createHttpApi(base, getToken, (error) => {
        if (error.status === 401 && error.code === "AUTH_REQUIRED") useAuthStore.getState().expire();
    });
    initializeYumu({ ...(base === "mock" ? createMockApi(getToken) : http), mock: base === "mock", adminMode: true });
    await useAuthStore.getState().restore();
    // 本机留有登录令牌却无法向后台确认时，不进入登录页，避免被误认为已经退出。
    if (getToken() && !useAuthStore.getState().user) throw new Error("YUMU_UNREACHABLE");
}
