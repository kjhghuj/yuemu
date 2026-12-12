import { workbenchViteConfig } from "../../packages/workbench/vite";

const config = workbenchViteConfig(new URL("./", import.meta.url));

// 管理后台独立于客户创作界面，固定部署在 /admin/，开发时由前台开发服务代理到 3001。
export default { ...config, base: "/admin/", server: { ...config.server, port: 3001, strictPort: true } };
