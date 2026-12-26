import { ShieldX } from "lucide-react";
import { createBrowserRouter, Link, Navigate, useLocation } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { frontUrl } from "./components/admin-ui";
import { useAuthStore } from "@infinite-canvas/yumu-client";
import AdminLayout from "./layouts/admin-layout";
import CodesPage from "./pages/codes";
import DirectorsPage from "./pages/directors";
import JobsPage from "./pages/jobs";
import LoginPage from "./pages/login";
import LogsPage from "./pages/logs";
import RelaysPage from "./pages/relays";
import ModelsPage from "./pages/models";
import OverviewPage from "./pages/overview";
import PricesPage from "./pages/prices";
import RechargesPage from "./pages/recharges";
import ReviewsPage from "./pages/reviews";
import NoticesPage from "./pages/notices";
import MembershipPage from "./pages/membership";
import MemberOrdersPage from "./pages/member-orders";
import SitePage from "./pages/site";
import UsersPage from "./pages/users";

/** 管理页面统一经过后端鉴权：未登录去登录页；已登录但不是管理员时不展示任何数据。 */
function RequireAdmin() {
    const user = useAuthStore((state) => state.user);
    const location = useLocation();
    if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
    if (!user.is_admin) {
        return (
            <div className="grid min-h-dvh place-items-center px-4 text-center">
                <div>
                    <ShieldX className="mx-auto size-8 text-muted-foreground" aria-hidden />
                    <h1 className="mt-3 text-lg font-semibold">没有权限</h1>
                    <p className="mt-1 text-sm text-muted-foreground">当前账号 {user.email} 不是管理员，无法进入管理后台。</p>
                    <div className="mt-5 flex justify-center gap-2">
                        <Button variant="outline" asChild><Link to="/login" state={{ from: location.pathname }}>切换账号</Link></Button>
                        <Button asChild><a href={frontUrl}>返回悦目助手</a></Button>
                    </div>
                </div>
            </div>
        );
    }
    return <AdminLayout />;
}

export const router = createBrowserRouter(
    [
        { path: "/login", element: <LoginPage /> },
        {
            element: <RequireAdmin />,
            children: [
                { index: true, element: <Navigate to="overview" replace /> },
                { path: "overview", element: <OverviewPage /> },
                { path: "users", element: <UsersPage /> },
                { path: "recharges", element: <RechargesPage /> },
                { path: "codes", element: <CodesPage /> },
                { path: "jobs", element: <JobsPage /> },
                { path: "reviews", element: <ReviewsPage /> },
                { path: "relays", element: <RelaysPage /> },
                { path: "models", element: <ModelsPage /> },
                { path: "directors", element: <DirectorsPage /> },
                { path: "prices", element: <PricesPage /> },
                { path: "notices", element: <NoticesPage /> },
                { path: "membership", element: <MembershipPage /> },
                { path: "member-orders", element: <MemberOrdersPage /> },
                { path: "site", element: <SitePage /> },
                { path: "logs", element: <LogsPage /> },
                { path: "*", element: <Navigate to="overview" replace /> },
            ],
        },
    ],
    { basename: import.meta.env.BASE_URL.replace(/\/$/, "") },
);
