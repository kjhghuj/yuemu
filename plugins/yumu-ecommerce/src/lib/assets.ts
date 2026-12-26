// 云端素材读取与上传：素材地址是带有效期的签名链接，一分钟内复用同一次读取。
import { useEffect, useSyncExternalStore } from "react";
import { api, getToken, REFERENCE_VIDEO, useAuthStore, type Asset } from "@infinite-canvas/yumu-client";
import { createCachedList } from "./cached-list";
import { checkImage, checkVideo, probeImage, probeVideo } from "./media";

const listing = createCachedList(() => api.listAssets(), 60_000);
export const listAssets = (fresh = false) => listing.read(fresh);
export const useAssetList = listing.useList;

export async function uploadAsset(file: Blob, meta: { filename: string; content_type: string; width?: number; height?: number; duration_ms?: number }, signal?: AbortSignal, onProgress?: (fraction: number) => void) {
    const asset = await api.uploadAsset({ ...meta, size: file.size }, file, signal, onProgress);
    listing.invalidate();
    // 后台校验完成前，用浏览器预探测的信息维持本地预览与节点尺寸；可用性仍以服务端状态为准。
    return {
        ...asset,
        width: asset.width || meta.width || 0,
        height: asset.height || meta.height || 0,
        duration_ms: asset.duration_ms ?? meta.duration_ms ?? null,
    };
}

/** 校验格式与大小、读取媒体信息后直传云存储；不符合要求时抛出可直接展示的说明，最终以后端校验为准。 */
export async function uploadChecked(file: File, signal?: AbortSignal, onProgress?: (fraction: number) => void) {
    const token = getToken();
    const checkSession = () => {
        signal?.throwIfAborted();
        if (token !== getToken()) throw new Error("登录状态已变化，请重新上传素材。");
    };
    if (file.type.startsWith("video/")) {
        const problem = checkVideo(file);
        if (problem) throw new Error(problem);
        const media = await probeVideo(file);
        checkSession();
        if (media.durationMs < REFERENCE_VIDEO.minDurationMs || media.durationMs > REFERENCE_VIDEO.maxDurationMs) throw new Error("视频时长需在 2 秒到 45 秒之间");
        return uploadAsset(
            file,
            {
                filename: file.name,
                content_type: file.type || "video/mp4",
                width: media.width,
                height: media.height,
                duration_ms: media.durationMs,
            },
            signal,
            onProgress,
        );
    }
    const problem = checkImage(file);
    if (problem) throw new Error(problem);
    const size = await probeImage(file);
    checkSession();
    return uploadAsset(
        file,
        {
            filename: file.name,
            content_type: file.type || "image/jpeg",
            width: size.width,
            height: size.height,
        },
        signal,
        onProgress,
    );
}

/** undefined 读取中，null 素材不存在或暂时无法读取。 */
export function useAsset(assetId?: string | null) {
    const entry = useSyncExternalStore(listing.subscribe, () => listing.snapshot(assetId), () => null);
    useEffect(() => {
        // 缓存里没有这个素材时重新读取，刚上传或刚选入的素材才能立即显示。
        if (assetId) void listAssets(!listing.snapshot(assetId)?.value?.some((item) => item.id === assetId)).catch(() => undefined);
    }, [assetId]);
    if (!assetId || !entry) return undefined;
    if (entry.failed) return null;
    return entry.value?.find((item) => item.id === assetId) ?? (entry.value ? null : undefined);
}

// 上传后的本地预览地址只在创建它的会话内有效；刷新后一律改用签名链接。
const sessionUrls = new Set<string>();
useAuthStore.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id) return;
    for (const url of sessionUrls) URL.revokeObjectURL(url);
    sessionUrls.clear();
});
export const createPreviewUrl = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    sessionUrls.add(url);
    return url;
};
export const usablePreviewUrl = (url?: string) => (url && sessionUrls.has(url) ? url : undefined);
