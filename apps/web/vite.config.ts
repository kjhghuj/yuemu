import { workbenchViteConfig } from "../../packages/workbench/vite";

const config = workbenchViteConfig(new URL("./", import.meta.url));

// 管理后台是独立应用：开发时把 /admin 转给它自己的开发服务（apps/admin，端口 3001）。
export default { ...config, server: { ...config.server, proxy: { "/admin": { target: "http://localhost:3001", ws: true } } } };
