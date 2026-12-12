import { useNavigate } from "react-router-dom";
import { useAuthStore } from "@infinite-canvas/yumu-client";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

/** 退出登录：先把未保存的画布写回云端，再清除登录状态并回到品牌首页。 */
export function useLogout() {
    const navigate = useNavigate();
    return async () => {
        await useCanvasStore.getState().flush().catch(() => undefined);
        // 先退出再回首页：登录守卫会把未登录的页面带到登录页，这里显式回到品牌首页。
        await useAuthStore.getState().logout();
        navigate("/", { replace: true });
    };
}
