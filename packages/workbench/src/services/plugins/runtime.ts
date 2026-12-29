import { PluginError, type PluginAdapter } from "@infinite-canvas/shared/plugins";
import { network } from "@workbench/services/network/runtime";

export let plugins: PluginAdapter;

export function initializePlugins(adapter: PluginAdapter) {
    if (plugins) throw new Error("PLUGINS_ALREADY_INITIALIZED");
    plugins = adapter;
}

/** 软件源和插件包必须来自确认框所示地址，本地转发也不跟随跳转。 */
export async function fetchPluginResource(url: string, signal?: AbortSignal) {
    const response = await fetch(network.url(url, "plugin"), { signal, redirect: "manual", credentials: "omit" });
    if (!response.ok) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
    return response;
}
