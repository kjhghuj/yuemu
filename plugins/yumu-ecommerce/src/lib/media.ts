// 上传前的本机检查：格式、时长与大小不符合要求时直接提示，不发起上传；最终以后端校验为准。
import { PRODUCT_IMAGES, REFERENCE_VIDEO } from "@infinite-canvas/yumu-client";

export const formatSize = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
export const formatDuration = (durationMs: number) => {
    const seconds = Math.round(durationMs / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const extensionOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

export function checkVideo(file: File) {
    if (!REFERENCE_VIDEO.mime.includes(file.type as never) && !REFERENCE_VIDEO.extensions.includes(extensionOf(file.name) as never)) return "只支持 MP4、MOV 格式的视频";
    if (file.size > REFERENCE_VIDEO.maxBytes) return "视频不能超过 512 MB";
    return "";
}
export function checkImage(file: File) {
    if (!file.type.startsWith("image/") || !PRODUCT_IMAGES.extensions.includes(extensionOf(file.name) as never)) return "只支持 JPG、PNG、WebP 格式的图片";
    if (file.size > PRODUCT_IMAGES.maxBytes) return "图片不能超过 30 MB";
    return "";
}

/** 读取视频时长与分辨率。 */
export function probeVideo(blob: Blob): Promise<{ width: number; height: number; durationMs: number }> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const video = document.createElement("video");
        const finish = (error?: string) => {
            URL.revokeObjectURL(url);
            if (error) reject(new Error(error));
            else resolve({ width: video.videoWidth, height: video.videoHeight, durationMs: Math.round(video.duration * 1000) });
        };
        video.preload = "metadata";
        video.onloadedmetadata = () => (Number.isFinite(video.duration) ? finish() : finish("无法读取媒体时长，请更换文件"));
        video.onerror = () => finish("无法读取媒体文件，请确认文件未损坏");
        video.src = url;
    });
}

export function probeImage(blob: Blob): Promise<{ width: number; height: number }> {
    return new Promise((resolve) => {
        const image = new Image();
        const url = URL.createObjectURL(blob);
        image.onload = () => {
            URL.revokeObjectURL(url);
            resolve({ width: image.naturalWidth, height: image.naturalHeight });
        };
        image.onerror = () => {
            URL.revokeObjectURL(url);
            resolve({ width: 0, height: 0 });
        };
        image.src = url;
    });
}
