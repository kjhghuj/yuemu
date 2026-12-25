// 演示模式不连接渠道，商业版禁止第三方插件安装。
// 前端不保存任何模型密钥，所有生成请求只发往悦目助手后端。
import { DEFAULT_PLUGIN_REGISTRY, PluginError, type InstalledPlugin, type PluginAdapter } from "@infinite-canvas/shared/plugins";
import type { ChannelAdapter } from "@infinite-canvas/workbench/services/channels/runtime";
import type { NetworkAdapter } from "@infinite-canvas/workbench/services/network/runtime";

/** 没有任何渠道和模型，设置中的密钥也不会被保存。 */
export const closedChannels: ChannelAdapter = {
    load: async () => [],
    save: async (channels) => channels,
    listModels: async () => [],
};

/** 纯 Web 直连外部地址，不经过本地代理。 */
export const directNetwork: NetworkAdapter = { kind: "browser", url: (url) => url };

/** 只提供随应用打包的官方插件；市场、安装、更新、停用与卸载入口全部拒绝。 */
export function createYumuPlugins(records: InstalledPlugin[]): PluginAdapter {
    const rejected = () => Promise.reject(new PluginError("PLUGIN_INSTALL_FAILED"));
    return {
        list: async () => records,
        config: async () => ({ registry: DEFAULT_PLUGIN_REGISTRY }),
        index: rejected,
        configure: rejected,
        install: rejected,
        installPackage: rejected,
        inspectPackage: () => { throw new PluginError("PLUGIN_INSTALL_FAILED"); },
        remove: rejected,
        enable: rejected,
        source: rejected,
        asset: async () => "",
    };
}
