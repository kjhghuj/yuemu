// 生成选项来自《前端开发计划》，报价与单价以本次后端报价为准。
import type { VideoJob } from "./api/types";

export const VIDEO_MARKETS = [
    { value: "PH", label: "菲律宾" },
    { value: "MY", label: "马来西亚" },
    { value: "TH", label: "泰国" },
    { value: "VN", label: "越南" },
    { value: "SG", label: "新加坡" },
    { value: "", label: "未指定" },
] as const;
export const VIDEO_LANGUAGES = [
    { value: "en", label: "英语" },
    { value: "zh", label: "中文" },
    { value: "th", label: "泰语" },
    { value: "vi", label: "越南语" },
    { value: "ms", label: "马来语" },
] as const;
export const VIDEO_RESOLUTIONS = [
    { value: "480p", label: "480P" },
    { value: "720p", label: "720P" },
    { value: "1080p", label: "1080P" },
] as const;
export const VIDEO_RATIOS = ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"] as const;
export const DEFAULT_VIDEO_OPTIONS = { market: "PH", language: "en", resolution: "720p", ratio: "9:16" } as const;

/** 参考视频限制来自《后端开发计划》的媒体校验规则，最终以后端校验为准。 */
export const REFERENCE_VIDEO = { extensions: ["mp4", "mov"], mime: ["video/mp4", "video/quicktime"], minDurationMs: 2000, maxDurationMs: 45_000, maxBytes: 512 * 1024 * 1024 } as const;
export const PRODUCT_IMAGES = { extensions: ["jpg", "jpeg", "png", "webp"], count: 6, maxBytes: 30 * 1024 * 1024 } as const;

export const JOB_ACTIVE: readonly VideoJob["status"][] = ["queued", "generating", "review"];

/** 任务步骤代码对应的中文名称，未知步骤直接显示后端说明。 */
export const JOB_STAGES: Record<string, string> = {
    queued: "排队中",
    preparing: "素材准备",
    director_analysis: "导演分析",
    video_generation: "视频生成",
    compositing: "成片生成",
};

/** 金额以分保存和传输，展示时统一换算为两位小数的元。 */
export const formatFen = (fen: number) => `¥${(fen / 100).toFixed(2)}`;

/** 接口返回带时区的时间字符串，统一按本地时间展示到分钟。 */
export const formatTime = (value: string) => new Date(value).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

/** “今日”统计按本地日期比较，接口返回的是带时区的时间字符串。 */
export const isToday = (value: string) => {
    const date = new Date(value);
    const now = new Date();
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
};

/** 任务进行中时的进度刷新间隔，前台生成节点与后台任务列表共用。 */
export const JOB_POLL_MS = 5000;
