import { workbenchViteConfig } from "../../packages/workbench/vite";

const config = workbenchViteConfig(new URL("./", import.meta.url), "yumu");

// 管理后台独立于客户创作界面，固定部署在 /admin/，开发时由前台开发服务代理到 3001。
export default {
    ...config,
    cacheDir: process.env.YUMU_API_PORT ? 'node_modules/.vite-' + process.env.YUMU_API_PORT : undefined,
    base: "/admin/",
    server: { ...config.server, host: "127.0.0.1", port: 3001, strictPort: true, proxy: { "/api/v1": `http://127.0.0.1:${process.env.YUMU_API_PORT || 8000}` } },
};
