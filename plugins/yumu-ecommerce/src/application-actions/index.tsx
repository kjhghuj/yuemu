import type { PluginApplicationActions } from "@infinite-canvas/plugin-sdk";

/** 文档、版本、GitHub 与 Agent 属于开源版；个人中心从头像菜单进入。画布顶栏只保留主题切换与快捷键。 */
const closed = new Set(["builtin:docs", "builtin:config", "builtin:version", "builtin:github", "builtin:agent"]);

export const statusActions: PluginApplicationActions = {
    transform: ({ target, items }) => target.region === "status" ? items.filter((item) => !closed.has(item.id)) : [...items],
};
