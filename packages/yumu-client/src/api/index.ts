// 后端接口的运行时入口；启动时由入口注入 HTTP 或模拟实现。
import type { YumuAdminApi } from "./admin";
import { ApiError, type YumuApi } from "./http";

export { ApiError, createHttpApi, type YumuApi } from "./http";
export type * from "./types";
export type { YumuAdminApi } from "./admin";

const environments = ["development", "test", "production"] as const;
export let apiBase = "/api/v1";
export let environment: typeof environments[number] = "production";
export let development = false;

export async function loadEnvironment(base: string) {
    if (base === "mock") return;
    apiBase = base.replace(/\/+$/, "");
    const response = await fetch(`${base}/environment`, { cache: "no-store" });
    if (!response.ok) throw new Error("无法读取运行环境");
    const data = await response.json();
    if (data.managed_models !== true) throw new Error("请更新悦目助手服务端");
    environment = data.environment;
    if (!environments.includes(environment)) throw new Error("未知运行环境");
    development = environment === "development";
}

export let api: YumuApi;
export let admin: YumuAdminApi;
/** 仅显式选择 mock 时展示演示提示。 */
export let mockMode = false;
export let tokenKey: string;

export function initializeYumu(options: { api: YumuApi; admin: YumuAdminApi; mock: boolean; adminMode?: boolean }) {
    if (api) throw new Error("YUMU_ALREADY_INITIALIZED");
    api = options.api;
    admin = options.admin;
    mockMode = options.mock;
    tokenKey = `yumu-${environment}${options.adminMode ? "-admin" : ""}${mockMode ? "-mock" : ""}-token`;
}
