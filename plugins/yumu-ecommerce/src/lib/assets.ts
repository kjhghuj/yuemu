// 云端素材读取与上传：素材地址是带有效期的签名链接，一分钟内复用同一次读取。
import { useEffect, useSyncExternalStore } from "react";
import { api, getToken, PRODUCT_IMAGES, REFERENCE_VIDEO, useAuthStore, type Asset } from "@infinite-canvas/yumu-client";
import { createCachedList } from "./cached-list";
import { checkImage, checkVideo, probeImage, probeVideo } from "./media";

const listing = createCachedList(() => api.listAssets(), 60_000);
export const listAssets = (fresh = false) => listing.read(fresh, true);
const refresh = () => void listAssets(true).catch(() => undefined);

function useAssets(key?: string | null) {
    const owner = useAuthStore(state => state.user?.id);
    const entry = useSyncExternalStore(listing.subscribe, () => listing.snapshot(key), () => null);
    const unavailable = entry?.failed && key !== "list" && !entry.value?.some(item => item.id === key);
    useEffect(() => {
        if (!key) return;
        const cached = listing.snapshot(key);
        const missing = key !== "list" && cached?.value && !cached.value.some(item => item.id === key);
        if (!cached?.loading) void listAssets(Boolean(missing)).catch(() => undefined);
    }, [key, owner]);
    useEffect(() => {
        if (!entry || entry.loading) return;
        const pending = entry.value?.some(item => item.status === "uploaded" || item.status === "checking");
        if (!pending && !unavailable) return;
        const timer = window.setTimeout(() => {
            if (listing.snapshot(key) === entry) refresh();
        }, 5000);
        return () => window.clearTimeout(timer);
    }, [entry, key, unavailable]);
    if (unavailable) return undefined;
    return entry?.value ?? (entry?.failed ? null : undefined);
}

export function useAssetList() {
    return { list: useAssets("list"), refresh };
}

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
    if (file.type.startsWith("audio/")) {
        if (!["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a"].includes(file.type))
            throw new Error("请选择 MP3、WAV 或 M4A 音频。");
        if (file.size > PRODUCT_IMAGES.maxBytes) throw new Error("音频不能超过 30 MiB，请缩小文件。");
        const media = await probeVideo(file);
        checkSession();
        return uploadAsset(file, { filename: file.name, content_type: file.type, duration_ms: media.durationMs }, signal, onProgress);
    }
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
    const assets = useAssets(assetId);
    if (!assetId || !assets) return undefined;
    return assets.find(item => item.id === assetId) ?? null;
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
