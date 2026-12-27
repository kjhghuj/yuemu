// 成片列表与播放地址：列表短暂缓存，播放与下载按需向后端换取签名地址。
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, formatTime, getToken, useAuthStore, type VideoOutput } from "@infinite-canvas/yumu-client";
import { createCachedList } from "./cached-list";

const listing = createCachedList(() => api.listOutputs(), 30_000);
export const listOutputs = (fresh = false) => listing.read(fresh);
export const useOutputList = listing.useList;

/** 成片到期后无法再下载，按后端返回的到期时间提示。 */
export const expiryOf = (output: VideoOutput) => {
    return { expired: Date.parse(output.expires_at) <= Date.now(), date: formatTime(output.expires_at) };
};

export function saveBlob(blob: Blob, filename: string) {
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** 先读成文件再触发保存；存储未开放跨域读取时，改为在新标签页打开签名地址。 */
export async function downloadOutput(output: VideoOutput, variant = false) {
    const token = getToken();
    let blob: Blob;
    if (variant) {
        blob = await api.outputVariant(output.output_id);
    } else {
        const url = await api.outputDownloadUrl(output.output_id);
        if (token !== getToken()) return;
        try {
            const response = await fetch(url);
            if (!response.ok) throw new Error("DOWNLOAD_FAILED");
            blob = await response.blob();
        } catch {
            if (token === getToken()) window.open(url, "_blank", "noopener");
            return;
        }
    }
    if (token !== getToken()) return;
    saveBlob(blob, "悦目电商视频-" + output.output_id + (variant ? "-去重" : "") + ".mp4");
}

/** undefined 读取中，null 成片不存在或暂时无法读取。 */
export function useOutput(outputId?: string | null) {
    const entry = useSyncExternalStore(listing.subscribe, () => listing.snapshot(outputId), () => null);
    useEffect(() => {
        // 刚生成的成片不在缓存里，需重新读取。
        if (outputId) void listOutputs(!listing.snapshot(outputId)?.value?.some((item) => item.output_id === outputId)).catch(() => undefined);
    }, [outputId]);
    if (!outputId || !entry) return undefined;
    if (entry.failed) return null;
    return entry.value?.find((item) => item.output_id === outputId) ?? (entry.value ? null : undefined);
}

/** undefined 读取中，null 暂时无法播放。 */
export function useOutputUrl(outputId?: string | null, attempt = 0) {
    const owner = useAuthStore(state => state.user?.id);
    const [state, setState] = useState<{ owner?: string; id?: string | null; url?: string | null }>({});
    useEffect(() => {
        let active = true;
        setState({});
        if (owner && outputId) {
            void api.outputDownloadUrl(outputId)
                .then((url) => { if (active) setState({ owner, id: outputId, url }); })
                .catch(() => { if (active) setState({ owner, id: outputId, url: null }); });
        }
        return () => { active = false; };
    }, [owner, outputId, attempt]);
    return state.owner === owner && state.id === outputId ? state.url : undefined;
}
