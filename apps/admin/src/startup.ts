// 管理后台启动：只接入悦目助手后端与登录状态，不初始化画布、模型和插件。
import { createHttpApi, createMockApi, getToken, initializeYumu, useAuthStore } from "@infinite-canvas/yumu-client";

export async function startAdmin() {
    const base = import.meta.env.VITE_YUMU_API_BASE?.trim() || "/api/v1";
    const http = createHttpApi(base, getToken, (error) => {
        if (error.status === 401 && error.code === "AUTH_REQUIRED") useAuthStore.getState().expire();
        if (["ADMIN_VERIFICATION_REQUIRED", "ADMIN_LOCKED", "ADMIN_UNAVAILABLE"].includes(error.code)) {
            const { user } = useAuthStore.getState();
            if (user?.admin_verified) useAuthStore.setState({ user: { ...user, admin_verified: false } });
        }
    });
    initializeYumu({ ...(base === "mock" ? createMockApi(getToken) : http), mock: base === "mock", adminMode: true });
    await useAuthStore.getState().restore();
    // 本机留有登录令牌却无法向后台确认时，不进入登录页，避免被误认为已经退出。
    if (getToken() && !useAuthStore.getState().user) throw new Error("YUMU_UNREACHABLE");
}
