import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAuthStore } from "@infinite-canvas/yumu-client";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { confirmAction } from "@workbench/services/confirmation";

/** 退出登录：先把未保存的画布写回云端，再清除登录状态并回到品牌首页。 */
export function useLogout() {
    const navigate = useNavigate();
    const [busy, setBusy] = useState(false);
    const logout = async () => {
        const { user } = useAuthStore.getState();
        if (!user || busy) return;
        setBusy(true);
        try {
            const saved = await useCanvasStore.getState().flush().then(() => true, () => false);
            if (user !== useAuthStore.getState().user) return;
            const unsaved = !saved || Object.values(useCanvasStore.getState().saveStatus).some(status => status !== "saved");
            if (unsaved && !await confirmAction({
                title: "退出登录", description: "画布尚未保存完成，继续退出可能丢失修改。",
                confirmText: "仍要退出", destructive: true,
            })) return;
            if (user !== useAuthStore.getState().user) return;
            await useAuthStore.getState().logout();
            toast.success("已退出登录", { position: "bottom-center" });
        } catch {
            if (useAuthStore.getState().user) toast.error("退出失败，请重试。");
            else toast.warning("已在本机退出，未能确认服务器会话是否已注销。", { position: "bottom-center" });
        } finally {
            setBusy(false);
        }
        if (!useAuthStore.getState().user) navigate("/", { replace: true });
    };
    return { logout, busy };
}
