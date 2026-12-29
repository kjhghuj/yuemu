import { workbenchViteConfig } from "../../packages/workbench/vite";

const config = workbenchViteConfig(new URL("./", import.meta.url), "yumu");

// 管理后台是独立应用：开发时把 /admin 转给它自己的开发服务（apps/admin，端口 3001）。
export default {
    ...config,
    cacheDir: process.env.YUMU_API_PORT ? 'node_modules/.vite-' + process.env.YUMU_API_PORT : undefined,
    server: {
        ...config.server,
        proxy: {
            "/api/v1": `http://127.0.0.1:${process.env.YUMU_API_PORT || 8000}`,
            "/admin": { target: `http://127.0.0.1:${process.env.YUMU_ADMIN_PORT || 3001}`, ws: true },
        },
    },
};
