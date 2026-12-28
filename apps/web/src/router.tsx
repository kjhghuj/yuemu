import { useEffect, type ReactNode } from "react";
import { createBrowserRouter, Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuthStore, useWalletStore } from "@infinite-canvas/yumu-client";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import AppLayout from "./layouts/app-layout";
import AccountPage from "./pages/account";
import AssetsPage from "./pages/assets";
import BillingPage from "./pages/billing";
import CanvasEntry from "./pages/canvas/entry";
import HistoryPage from "./pages/history";
import HomePage from "./pages/home";
import MembershipPage from "./pages/membership";
import LoginPage from "./pages/login";
import NotFoundPage from "./pages/not-found";
import QuickPage, { NewQuickProject } from "./pages/quick";
import ProjectsPage from "./pages/projects";
import ProductImages from "./pages/product-images";
import RechargePage from "./pages/recharge";

/** 需要登录的页面：未登录时转到登录页，登录后回到原页面；进入时与后台对齐一次余额。 */
function RequireAuth({ children }: { children: ReactNode }) {
    const user = useAuthStore((state) => state.user);
    const location = useLocation();
    useEffect(() => { if (user) void useWalletStore.getState().refresh(); }, [user]);
    useEffect(() => {
        if (!user) return;
        // 画布保存在云端：切到后台时补存一次；仍有未保存内容时，离开页面交给浏览器确认。
        const flush = () => void useCanvasStore.getState().flush().catch(() => undefined);
        const hidden = () => { if (document.visibilityState === "hidden") flush(); };
        const leave = (event: BeforeUnloadEvent) => {
            flush();
            if (Object.values(useCanvasStore.getState().saveStatus).some((status) => status !== "saved")) event.preventDefault();
        };
        window.addEventListener("beforeunload", leave);
        document.addEventListener("visibilitychange", hidden);
        return () => {
            window.removeEventListener("beforeunload", leave);
            document.removeEventListener("visibilitychange", hidden);
        };
    }, [user]);
    if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}${location.hash}` }} />;
    return children;
}

export const router = createBrowserRouter([
    {
        element: <AppLayout />,
        children: [
            { path: "/", element: <HomePage /> },
        ],
    },
    {
        element: <AppLayout hideHeader />,
        children: [
            { path: "/login", element: <LoginPage /> },
            { path: "/register", element: <LoginPage register /> },
        ],
    },
    {
        // 创作画布占满整屏，导航、余额与头像通过扩展点挂在画布顶栏。
        element: <RequireAuth><div className="h-dvh overflow-hidden bg-background text-foreground"><Outlet /></div></RequireAuth>,
        children: [{ path: "/canvas/:id", element: <CanvasEntry /> }],
    },
    {
        element: <RequireAuth><AppLayout /></RequireAuth>,
        children: [
            { path: "/canvas", element: <ProjectsPage /> },
            { path: "/quick", element: <NewQuickProject /> },
            { path: "/quick/:id", element: <QuickPage /> },
            { path: "/product-images", element: <ProductImages /> },
            { path: "/assets", element: <AssetsPage /> },
            { path: "/history", element: <HistoryPage /> },
            { path: "/recharge", element: <RechargePage /> },
            { path: "/billing", element: <BillingPage /> },
            { path: "/membership", element: <MembershipPage /> },
            { path: "/account", element: <AccountPage /> },
        ],
    },
    { path: "*", element: <NotFoundPage /> },
]);
