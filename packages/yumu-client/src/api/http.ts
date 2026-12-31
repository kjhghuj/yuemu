// 后端接口统一入口：所有请求带 /api/v1 前缀，已登录时附带令牌。
import type { YumuAdminApi } from "./admin";
import type { OutputDraft, DirectorInput, DirectorTask, DirectorPreview, DirectorReply, DirectorTurn } from "./types";
import type {
    Asset, Project, RechargeProduct, SiteSettings, Transaction, User, VideoExport, VideoJob, VideoOptions, VideoOutput, VideoQuote, VideoQuoteRequest, VideoRunSummary, Wallet,
} from "./types";

/** 后端返回的业务错误；message 是可直接展示的说明。 */
export class ApiError extends Error {
    constructor(readonly status: number, message: string, readonly code = "") {
        super(message);
        this.name = "ApiError";
    }
}

type ChatUpdate = { type: "status" | "delta"; text: string };

function videoQuery(project?: string, activeOnly?: boolean) {
    const query = new URLSearchParams();
    if (project) query.set("project_id", project);
    if (activeOnly) query.set("active_only", "true");
    return query.size ? "?" + query : "";
}
type ChatEvent = ChatUpdate | ({ type: "done" } & DirectorReply) | { type: "error"; status: number; code: string; message: string };

async function readStream<T>(response: Response, receive: (event: T) => boolean, message: string) {
    const interrupted = new ApiError(502, message);
    if (!response.body) throw interrupted;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) throw interrupted;
            const lines = (buffer + value).split("\n");
            buffer = lines.pop()!;
            for (const line of lines) {
                if (!line.trim()) continue;
                if (receive(JSON.parse(line))) return;
            }
        }
    } catch (error) {
        if (error instanceof ApiError) throw error;
        throw interrupted;
    } finally {
        void reader.cancel().catch(() => undefined);
    }
}

async function readChat(response: Response, update: (event: ChatUpdate) => void): Promise<DirectorReply> {
    let result: DirectorReply | undefined;
    await readStream<ChatEvent>(response, event => {
        if (event.type === "error") throw new ApiError(event.status, event.message, event.code);
        if (event.type === "done") { result = event; return true; }
        update(event);
        return false;
    }, "导演回复中断，请重新发送。");
    return result!;
}

export type YumuApi = {
    service<T>(path: string, body?: unknown): Promise<T>;
    sendCode(email: string): Promise<void>;
    login(email: string, code: string): Promise<{ token: string; user: User }>;
    me(): Promise<User>;
    logout(): Promise<void>;
    listProjects(): Promise<Project[]>;
    createProject(input: { title: string; document?: Project["document"] }): Promise<Project>;
    getProject(id: string): Promise<Project | null>;
    updateProject(id: string, input: { title?: string; document: Project["document"] }): Promise<Project>;
    deleteProject(id: string): Promise<void>;
    /** 申请直传地址、上传文件、确认上传三步的合并入口；尺寸与时长由调用方探测后随 meta 提交。 */
    uploadAsset(meta: { filename: string; content_type: string; size: number; width?: number; height?: number; duration_ms?: number }, file: Blob, signal?: AbortSignal, onProgress?: (fraction: number) => void): Promise<Asset>;
    listAssets(): Promise<Asset[]>;
    getVideoOptions(): Promise<VideoOptions>;
    quoteVideo(request: VideoQuoteRequest): Promise<VideoQuote>;
    prepareDirector(projectId: string, videoAssetId: string, signal?: AbortSignal): Promise<{ accepted: boolean }>;
    directorChat(body: VideoQuoteRequest & { messages: DirectorTurn[]; trace_id?: string; previous_call?: string; image_notes?: string; prior_prompts?: string[] }, update: (event: ChatUpdate) => void, signal?: AbortSignal): Promise<DirectorReply>;
    revisePreview(id: string, body: VideoQuoteRequest & { prompts: string[] }, signal?: AbortSignal): Promise<DirectorPreview>;
    startAnalysis(body: DirectorInput): Promise<DirectorTask>;
    listAnalyses(projectId: string, nodeId: string): Promise<DirectorTask[]>;
    watchAnalysis(id: string, update: (task: DirectorTask) => void, signal: AbortSignal): Promise<void>;
    resumeAnalysis(id: string, version: number): Promise<DirectorTask>;
    createJob(quoteId: string, idempotencyKey: string, previewId?: string | null, recoverOnly?: boolean): Promise<VideoJob>;
    getJob(id: string): Promise<VideoJob>;
    reuseOutput(id: string, project: string): Promise<OutputDraft>;
    listOpenJobs(projectId?: string, activeOnly?: boolean): Promise<VideoJob[]>;
    listVideoRuns(projectId?: string, activeOnly?: boolean): Promise<VideoRunSummary[]>;
    videoRunDownloadUrl(taskId: string): Promise<string>;
    listOutputs(project?: string): Promise<VideoOutput[]>;
    startOutputVariant(id: string, resolution?: string): Promise<VideoExport>;
    getOutputVariant(taskId: string): Promise<VideoExport>;
    outputExportDownloadUrl(taskId: string): Promise<string>;
    outputVariant(id: string): Promise<Blob>;
    outputDownloadUrl(id: string): Promise<string>;
    getWallet(): Promise<Wallet>;
    listTransactions(): Promise<Transaction[]>;
    redeem(code: string): Promise<Wallet>;
    listProducts(): Promise<RechargeProduct[]>;
    getSiteSettings(): Promise<SiteSettings>;
};

const statusMessages: Record<number, string> = {
    400: "请求有误，请检查后重试。",
    401: "登录已失效，请重新登录。",
    403: "没有权限执行这项操作。",
    404: "内容不存在或已被删除。",
    409: "操作与当前状态冲突，请刷新后重试。",
    422: "提交的内容不符合要求。",
    429: "操作太频繁，请稍后再试。",
};

/** 直传使用 XHR，以便向上层报告上传进度。 */
function putFile(url: string, file: Blob, headers: Record<string, string> | undefined, signal: AbortSignal | undefined, onProgress: ((fraction: number) => void) | undefined) {
    return new Promise<void>((resolve, reject) => {
        const upload = new XMLHttpRequest();
        const failed = () => reject(new ApiError(upload.status || 0, "素材上传失败，请检查网络后重试。", "UPLOAD_FAILED"));
        upload.open("PUT", url);
        for (const [key, value] of Object.entries(headers ?? {})) upload.setRequestHeader(key, value);
        upload.upload.onprogress = (event) => {
            if (event.lengthComputable) onProgress?.(event.loaded / event.total);
        };
        upload.onload = () => (upload.status >= 200 && upload.status < 300 ? resolve() : failed());
        upload.onerror = failed;
        upload.onabort = () => reject(new DOMException("Aborted", "AbortError"));
        const abort = () => upload.abort();
        signal?.addEventListener("abort", abort, { once: true });
        upload.onloadend = () => signal?.removeEventListener("abort", abort);
        upload.send(file);
    });
}

export function createHttpApi(baseUrl: string, getToken: () => string | null, onError?: (error: ApiError) => void): { api: YumuApi; admin: YumuAdminApi } {
    const base = baseUrl.replace(/\/+$/, "");

    async function requestResponse(method: string, path: string, body?: unknown, signal?: AbortSignal) {
        const token = getToken();
        const response = await fetch(base + path, {
            method,
            signal,
            credentials: "include",
            headers: {
                ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) {
            if (response.status === 413 && path.startsWith("/videos/director/")) {
                throw new ApiError(413, "导演请求超过 1 MiB，请精简内容后重试。", "DIRECTOR_BODY_LIMIT");
            }
            const projectTooLarge = response.status === 413 && (
                (method === "POST" && path === "/projects") || (method === "PUT" && path.startsWith("/projects/"))
            );
            const error = projectTooLarge
                ? new ApiError(413, "画布内容超过 4 MiB，未能保存。请精简画布后重试。", "PROJECT_BODY_LIMIT")
                : await toApiError(response);
            if ((token || projectTooLarge) && token === getToken()) onError?.(error);
            throw error;
        }
        return response;
    }
    async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
        const response = await requestResponse(method, path, body, signal);
        return response.status === 204 ? (undefined as T) : response.json();
    }
    const param = (value: string) => encodeURIComponent(value);

    const api: YumuApi = {
        service: (path, body) => request(body === undefined ? "GET" : "POST", path, body),
        sendCode: (email) => request("POST", "/auth/send-code", { email }),
        login: (email, code) => request("POST", "/auth/login", { email, code }),
        me: () => request("GET", "/auth/me"),
        logout: () => request("POST", "/auth/logout"),
        listProjects: () => request("GET", "/projects"),
        createProject: (input) => request("POST", "/projects", input),
        getProject: async (id) => {
            try {
                return await request<Project>("GET", `/projects/${param(id)}`);
            } catch (error) {
                if (error instanceof ApiError && error.status === 404) return null;
                throw error;
            }
        },
        updateProject: (id, input) => request("PUT", `/projects/${param(id)}`, input),
        deleteProject: (id) => request("DELETE", `/projects/${param(id)}`),
        async uploadAsset(meta, file, signal, onProgress) {
            const token = getToken();
            const checkSession = () => {
                signal?.throwIfAborted();
                if (token !== getToken()) throw new Error("登录状态已变化，请重新上传素材。");
            };
            const { asset_id, upload_url, headers } = await request<{ asset_id: string; upload_url: string; headers?: Record<string, string> }>("POST", "/assets/upload-url", meta, signal);
            // 云存储签名直传；存储服务需允许来自本站的跨域 PUT。
            checkSession();
            await putFile(upload_url, file, headers, signal, onProgress);
            checkSession();
            const asset = await request<Asset>("POST", "/assets/complete", { asset_id }, signal);
            checkSession();
            return asset;
        },
        listAssets: () => request("GET", "/assets"),
        getVideoOptions: () => request("GET", "/videos/options"),
        quoteVideo: (body) => request("POST", "/videos/quote", body),
        prepareDirector: (projectId, videoAssetId, signal) => request("POST", "/videos/director/prepare", {
            project_id: projectId, video_asset_id: videoAssetId,
        }, signal),
        directorChat: async (body, update, signal) => readChat(await requestResponse("POST", "/videos/director/chat", body, signal), update),
        revisePreview: (id, body, signal) => request("POST", "/videos/director/preview/" + encodeURIComponent(id) + "/revision", body, signal),
        startAnalysis: body => request("POST", "/videos/director/tasks", body),
        listAnalyses: (projectId, nodeId) => request("GET", "/videos/director/tasks?" + new URLSearchParams({ project_id: projectId, node_id: nodeId })),
        resumeAnalysis: (id, version) => request("POST", "/videos/director/tasks/" + param(id) + "/resume?version=" + version),
        async watchAnalysis(id, update, signal) {
            const response = await requestResponse("GET", "/videos/director/tasks/" + param(id) + "/events", undefined, signal);
            await readStream<DirectorTask>(response, task => {
                update(task);
                return task.status !== "queued" && task.status !== "running";
            }, "连接中断，正在恢复导演进度…");
        },
        createJob: (quoteId, idempotencyKey, previewId, recoverOnly) => request("POST", "/videos/jobs", {
            quote_id: quoteId, idempotency_key: idempotencyKey, preview_id: previewId, recover_only: recoverOnly,
        }),
        getJob: (id) => request("GET", `/videos/jobs/${param(id)}`),
        reuseOutput: (id, project) => request("POST", "/videos/director/reuse/" + param(id) + "?project_id=" + param(project)),
        listOpenJobs: (project, activeOnly) => request("GET", "/videos/jobs" + videoQuery(project, activeOnly)),
        listVideoRuns: (project, activeOnly) => request("GET", "/videos/runs" + videoQuery(project, activeOnly)),
        videoRunDownloadUrl: async id => (await request<{ url: string }>("GET", "/videos/runs/" + param(id) + "/download")).url,
        listOutputs: project => request("GET", "/videos/outputs" + videoQuery(project)),
        startOutputVariant: (id, resolution) => request("POST", `/videos/outputs/${param(id)}/variant` + (resolution ? "?resolution=" + param(resolution) : "")),
        getOutputVariant: (taskId) => request("GET", `/videos/exports/${param(taskId)}`),
        outputExportDownloadUrl: async (taskId) => (await request<{ url: string }>("GET", `/videos/exports/${param(taskId)}/download`)).url,
        async outputVariant(id) {
            let task = await api.startOutputVariant(id);
            while (task.status === "queued" || task.status === "running") {
                await new Promise(resolve => setTimeout(resolve, 1500));
                task = await api.getOutputVariant(task.task_id);
            }
            if (task.status === "failed") throw new ApiError(422, task.error || "处理失败，请重试或下载原视频。", "EXPORT_FAILED");
            const url = task.download_url ?? await api.outputExportDownloadUrl(task.task_id);
            const response = await fetch(url);
            if (!response.ok) throw new ApiError(503, "导出文件暂时无法下载，请稍后重试。", "EXPORT_DOWNLOAD_FAILED");
            return response.blob();
        },
        outputDownloadUrl: async (id) => (await request<{ url: string }>("GET", `/videos/outputs/${param(id)}/download`)).url,
        getWallet: () => request("GET", "/wallet"),
        listTransactions: () => request("GET", "/wallet/transactions"),
        redeem: (code) => request("POST", "/wallet/redeem", { code: code.trim() }),
        listProducts: () => request("GET", "/wallet/products"),
        getSiteSettings: () => request("GET", "/site"),
    };

    const admin: YumuAdminApi = {
        overview: () => request("GET", "/admin/overview"),
        listUsers: () => request("GET", "/admin/users"),
        setUserDisabled: (id, disabled) => request("POST", `/admin/users/${param(id)}/disabled`, { disabled }),
        listRecharges: () => request("GET", "/admin/recharges"),
        listCodes: (status) => request("GET", `/admin/codes${status ? `?status=${param(status)}` : ""}`),
        createCodes: (priceFen, count) => request("POST", "/admin/codes", { price_fen: priceFen, count }),
        disableCodes: (ids) => request("POST", "/admin/codes/disable", { ids }),
        listJobs: () => request("GET", "/admin/videos/jobs"),
        jobs: {
            details: (id) => request("GET", `/admin/videos/jobs/${param(id)}`),
            review: (id, body) => request("POST", `/admin/videos/jobs/${param(id)}/review`, body),
            order: (id) => request("GET", `/admin/orders/${param(id)}`),
            reconcile: (id, costs) => request("PUT", `/admin/orders/${param(id)}/costs`, costs),
            refund: (id, reason) => request("POST", `/admin/orders/${param(id)}/refund`, { reason }),
        },
        listOutputs: () => request("GET", "/admin/videos/outputs"),
        outputUrl: async (id) => (await request<{ url: string }>("GET", `/admin/videos/outputs/${param(id)}/url`)).url,
        reviewOutput: (id, approved) => request("POST", `/admin/videos/outputs/${param(id)}/review`, { approved }),
        listPrices: () => request("GET", "/admin/prices"),
        savePrices: (prices, unit) => request("PUT", "/admin/prices", { prices, unit }),
        generation: {
            limits: () => request("GET", "/admin/limits"),
            saveLimits: (body) => request("PUT", "/admin/limits", body),
            channels: () => request("GET", "/admin/channels"),
            saveChannels: (body) => request("PUT", "/admin/channels", body),
        },
        listDirectors: () => request("GET", "/admin/directors"),
        saveDirectors: (directors) => request("PUT", "/admin/directors", { directors }),
        getSite: () => request("GET", "/admin/site"),
        saveSite: (settings) => request("PUT", "/admin/site", settings),
        listLogs: () => request("GET", "/admin/logs"),
    };
    return { api, admin };
}

/** 优先展示后端 detail 中的文字说明（字符串或 {code, message}），没有时按状态码提示。 */
export async function toApiError(response: Response) {
    let message = "";
    let code = "";
    try {
        const data: unknown = await response.json();
        const detail = typeof data === "object" && data ? (data as { detail?: unknown; code?: unknown }).detail : undefined;
        if (typeof detail === "string") message = detail;
        else if (detail && typeof detail === "object" && "message" in detail) {
            const value = detail as { code?: unknown; message?: unknown };
            message = String(value.message ?? "");
            code = typeof value.code === "string" ? value.code : "";
        } else if (typeof data === "object" && data && "code" in data) {
            code = typeof (data as { code?: unknown }).code === "string" ? (data as { code: string }).code : "";
        }
    } catch {
        // 非 JSON 响应，按状态码提示。
    }
    return new ApiError(response.status, message || statusMessages[response.status] || "服务暂时不可用，请稍后重试。", code);
}
