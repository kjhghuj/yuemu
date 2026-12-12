// 后端接口的运行时入口；启动时由入口注入 HTTP 或模拟实现。
import type { YumuAdminApi } from "./admin";
import { ApiError, type YumuApi } from "./http";

export { ApiError, createHttpApi, type YumuApi } from "./http";
export type * from "./types";
export type { YumuAdminApi } from "./admin";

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
    tokenKey = `yumu${options.adminMode ? "-admin" : ""}${mockMode ? "-mock" : ""}-token`;
}
