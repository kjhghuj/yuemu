// 模拟后端：后端未就绪时在浏览器内演示完整流程。
// 数据保存在 IndexedDB，刷新后保留；任务进度按创建时间推算，不依赖定时器，刷新页面仍能读到同一进度。
import localforage from "localforage";
import { nanoid } from "nanoid";
import type { AdminLog, AdminOverview, AdminSiteSettings, AdminTransaction, AdminUser, AdminVideoJob, DirectorInfo, Price, YumuAdminApi } from "../api/admin";
import type { Asset, OutputDraft, DirectorTask, Project, RedeemCode, Transaction, User, VideoJob, VideoOutput, VideoQuote, VideoQuoteRequest, Wallet } from "../api/types";
import { ApiError, type YumuApi } from "../api/http";
import { isToday, JOB_STAGES, VIDEO_LANGUAGES, VIDEO_MARKETS, VIDEO_RATIOS, VIDEO_RESOLUTIONS } from "../constants";

type MockUser = User & { disabled: boolean; created_at: string };
type MockProject = Project & { owner: string };
type MockAsset = Asset & { owner: string };
type MockTransaction = Transaction & { owner: string };
type MockOutput = VideoOutput & { owner: string; review: "pending" | "approved" | "rejected" };
type MockQuote = { request: VideoQuoteRequest; quote: VideoQuote; userId: string; createdAt: number; used: boolean };
type MockJob = {
    draft?: OutputDraft;
    data: VideoJob;
    userId: string;
    idempotencyKey: string;
    createdAt: number;
    settled: boolean;
    /** 结算时间与模型调用成本，用于后台统计毛利。 */
    settledAt: string | null;
    costFen: number;
    totalFen: number;
    videoAssetId: string;
    durationMs: number;
    resolution: string;
    ratio: string;
    segments: number;
};
type MockState = {
    users: MockUser[];
    codes: Record<string, string>;
    tokens: Record<string, string>;
    projects: Record<string, MockProject>;
    assets: Record<string, MockAsset>;
    quotes: Record<string, MockQuote>;
    jobs: Record<string, MockJob>;
    outputs: Record<string, MockOutput>;
    wallets: Record<string, Wallet>;
    transactions: MockTransaction[];
    redeemCodes: RedeemCode[];
    site: AdminSiteSettings;
    prices: Price[];
    models: { model: string; video_mode: "wan3" | "happywan" }[];
    /** 模型密钥明文只留在模拟后端，接口只返回脱敏文本。 */
    directors: DirectorInfo[];
    logs: AdminLog[];
};

const STAGES = ["preparing", "director_analysis", "video_generation", "compositing"];
/** 排队 3 秒后开始生成，首段 10 秒、之后每段 6 秒。 */
const QUEUE_MS = 3000;
/** 模型调用成本按生成费用的六成估算。 */
const COST_RATE = 0.6;
const videoTypes = ["video/mp4", "video/quicktime"], imageTypes = ["image/jpeg", "image/png", "image/webp"];
function fail(status: number, message: string): never { throw new ApiError(status, message); }
const newCode = (priceFen: number, batchId: string): RedeemCode => ({
    id: nanoid(10), code: `YM${priceFen / 100}-${nanoid(4).toUpperCase()}-${nanoid(4).toUpperCase()}`,
    price_fen: priceFen, batch_id: batchId, status: "active", used_by: null, used_at: null, created_at: new Date().toISOString(),
});

function seed(): MockState {
    const batch = nanoid(8);
    return {
        users: [], codes: {}, tokens: {}, projects: {}, assets: {}, quotes: {}, jobs: {}, outputs: {}, wallets: {}, transactions: [], logs: [],
        site: {
            logo_url: null, support_contact: "kefu@example.com",
            products: [1000, 5000, 10000].map((price) => ({ id: `product-${price}`, name: `${price / 100} 元兑换码`, price_fen: price, purchase_url: `https://example.com/yumu/buy/${price / 100}` })),
        },
        redeemCodes: [1000, 5000, 10000].flatMap((price) => [0, 1, 2].map(() => newCode(price, batch))),
        prices: VIDEO_RESOLUTIONS.map(({ value }, i) => ({ model_id: "happywan", mode: "manual" as const, resolution: value, unit_price_fen: [16, 20, 22][i] })),
        models: [{ model: "happywan", video_mode: "happywan" }],
        directors: [{ id: "default", name: "通用电商导演", enabled: true, note: "默认导演", prompt: "突出商品卖点，保持参考视频的节奏与动作，画面明亮干净。", languages: ["en", "zh", "th", "vi", "ms"], markets: ["PH", "MY", "TH", "VN", "SG"], edit_rules: "不改变商品外观与颜色；不添加无法核实的价格与促销信息。" }],
    };
}

export function createMockApi(getToken: () => string | null): { api: YumuApi; admin: YumuAdminApi } {
    const db = localforage.createInstance({ name: "yumu-mock", storeName: "yumu-mock" });
    const objectUrls = new Map<string, string>();
    let state: MockState;
    const ready = (async () => (state = (await db.getItem<MockState>("state")) ?? seed()))();
    const save = () => void db.setItem("state", state).catch((error) => console.error("[yumu-mock] 保存演示数据失败", error));
    const now = () => new Date().toISOString();

    async function objectUrl(key: string) {
        let url = objectUrls.get(key);
        if (!url) {
            const blob = await db.getItem<Blob>(key);
            if (!blob) return null;
            url = URL.createObjectURL(blob);
            objectUrls.set(key, url);
        }
        return url;
    }
    async function currentUser(admin = false) {
        const userId = state.tokens[getToken() ?? ""];
        const user = state.users.find((item) => item.id === userId);
        if (!user) fail(401, "请先登录");
        if (user.disabled) fail(403, "账号已被停用，请联系客服");
        if (admin && !user.is_admin) fail(403, "没有权限执行这项操作");
        return user;
    }
    const emailOf = (owner: string) => state.users.find((item) => item.id === owner)?.email ?? "";
    const owned = <T extends { owner: string }>(items: Record<string, T>, owner: string) => Object.values(items).filter((item) => item.owner === owner);
    const publicAsset = async ({ owner: _owner, ...asset }: MockAsset): Promise<Asset> => ({ ...asset, url: (await objectUrl(`asset:${asset.id}`)) ?? "" });
    function addTransaction(owner: string, type: Transaction["type"], amountFen: number, note: string, jobId: string | null = null) {
        state.transactions.unshift({ id: `tx_${nanoid(10)}`, type, amount_fen: amountFen, balance_after_fen: state.wallets[owner].available_fen, created_at: now(), note, job_id: jobId, owner });
    }
    const addLog = (user: MockUser, action: string, target: string | null = null) => { state.logs.unshift({ id: (state.logs[0]?.id ?? 0) + 1, admin_email: user.email, action, target, created_at: now() }); };

    /** 到达时间后一次性结算：生成成片、解冻并扣款；重复调用没有副作用。 */
    async function advance(entry: MockJob): Promise<VideoJob> {
        const job = entry.data;
        const elapsed = Date.now() - entry.createdAt;
        const generatingMs = (10 + entry.segments * 6) * 1000;
        if (!entry.settled && elapsed >= QUEUE_MS + generatingMs) {
            const outputId = `out_${nanoid(10)}`;
            // 第二、第四……个成片标记为待人工审核，便于演示异常视频处理。
            state.outputs[outputId] = {
                can_reuse: !!entry.draft, output_id: outputId, job_id: job.job_id, project_id: job.project_id, owner: entry.userId, cover_url: null, duration_ms: entry.durationMs,
                resolution: entry.resolution, ratio: entry.ratio, charged_fen: entry.totalFen, created_at: now(),
                expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), retention_days: 30,
                review: Object.keys(state.outputs).length % 2 === 1 ? "pending" : "approved",
            };
            await db.setItem(`output:${outputId}`, await db.getItem(`asset:${entry.videoAssetId}`));
            const wallet = state.wallets[entry.userId];
            wallet.frozen_fen -= entry.totalFen;
            addTransaction(entry.userId, "consume", entry.totalFen, "视频生成费用", job.job_id);
            Object.assign(job, {
                status: "completed", progress: 100, stage: null, current_segment: null, message: "生成完成", output_id: outputId,
                duration_ms: entry.durationMs, resolution: entry.resolution, charged_fen: entry.totalFen, available_balance_fen: wallet.available_fen, retention_days: 30,
            });
            entry.settled = true;
            entry.settledAt = now();
            save();
        }
        if (entry.settled) return job;
        if (elapsed < QUEUE_MS) return job;
        const ratio = (elapsed - QUEUE_MS) / generatingMs;
        const stage = STAGES[Math.min(STAGES.length - 1, Math.floor(ratio * STAGES.length))];
        const segment = Math.min(entry.segments, 1 + Math.floor(ratio * entry.segments));
        return {
            ...job, status: "generating", progress: Math.min(99, Math.floor(ratio * 100)), stage, current_segment: segment,
            message: stage === "video_generation" ? `正在生成第 ${segment}/${entry.segments} 段` : JOB_STAGES[stage],
        };
    }
    async function settleDue() {
        for (const entry of Object.values(state.jobs)) await advance(entry);
    }

    async function videoInputs(request: VideoQuoteRequest) {
        await ready;
        const user = await currentUser();
        const asset = (id: string) => state.assets[id]?.owner === user.id ? state.assets[id] : undefined;
        const video = asset(request.video_asset_id);
        const images = request.image_asset_ids.map(asset);
        if (!video || video.kind !== "video" || video.status !== "ready") fail(422, "参考视频不可用，请重新上传");
        if (!images.length || images.length > 6) fail(422, "请添加 1～6 张商品图片");
        if (images.some((item) => !item || item.kind !== "image" || item.status !== "ready")) fail(422, "商品图片不可用，请重新上传");
        const duration = video.duration_ms ?? 30_000;
        const seconds = Math.ceil(duration / 1000);
        const { model, video_mode } = state.models[0];
        const price = state.prices.find((item) => item.model_id === model && item.resolution === request.resolution);
        return { user, duration, seconds, model, video_mode, price };
    }

    async function mockPreview(body: VideoQuoteRequest) {
        const { duration, seconds, model, video_mode, price } = await videoInputs(body);
        return { video_mode, estimated_fen: price?.unit_price_fen ? seconds * price.unit_price_fen : null, preview_id: nanoid(),
            warnings: ["演示预览，未调用真实导演模型。"], segments: [{
                ordinal: 1, start_ms: 0, end_ms: duration, issue: null,
                prompt: "0.000s–" + (duration / 1000).toFixed(3) + "s 展示商品外观\n" + body.brief,
                parameters: { model, seconds, resolution: body.resolution, aspect_ratio: body.ratio },
            }] };
    }
    const analyses = new Map<string, DirectorTask>();
    const previewKey = (userId: string, id: string) => "preview:" + userId + ":" + id;
    const api: YumuApi = {
        async service<T>(path: string, body?: unknown): Promise<T> {
            await ready;
            if (path === "/announcements") return [] as T;
            await currentUser(path.startsWith("/admin/"));
            const terms = { name:"体验会员", color:"#b47a27", badge:"皇冠", price:2900, duration:1, unit:"月", rank:1,
                rules:[{model:"示例视频",spec:"720p",unit:"second",discount:9500,price:null,exclusive:false}] };
            const plans = [{id:"example",tier:"demo",package:"demo",state:"在售",terms}];
            const sample: Record<string, unknown> = {
                "/membership/me": { current:null, credit:0, plans, orders:[], entries:[] },
                "/admin/membership/plans": {plans, models:[], days:[7,3,1,0]},
                "/admin/membership/orders": {orders:[], entries:[], stock:[], batches:[]},
                "/admin/announcements": {tiers:{demo:terms.name}, items:[]},
            };
            if (body === undefined && path in sample) return sample[path] as T;
            throw new ApiError(503, "演示模式仅预览布局，请连接服务后操作。");
        },
        async sendCode(email) {
            await ready;
            state.codes[email] = "123456";
            save();
        },
        async login(email, code) {
            await ready;
            if (state.codes[email] !== code) fail(422, "验证码不正确，请重新获取");
            let user = state.users.find((item) => item.email === email);
            if (!user) {
                user = { id: `u_${nanoid(10)}`, email, nickname: email.split("@")[0], avatar_url: null, is_admin: email.startsWith("admin"), disabled: false, created_at: now() };
                state.users.push(user);
                state.wallets[user.id] = { available_fen: 2000, frozen_fen: 0 };
                addTransaction(user.id, "recharge", 2000, "新用户赠送");
            }
            const token = nanoid(32);
            state.tokens[token] = user.id;
            save();
            return { token, user: publicUser(user) };
        },
        async me() {
            await ready;
            return publicUser(await currentUser());
        },
        async logout() {
            await ready;
            delete state.tokens[getToken() ?? ""];
            save();
        },
        async listProjects() {
            await ready;
            return owned(state.projects, (await currentUser()).id).map(({ owner: _owner, ...project }) => project).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        },
        async createProject(input) {
            await ready;
            const user = await currentUser();
            const time = now();
            const project: MockProject = { id: `p_${nanoid(12)}`, version: 1, owner: user.id, title: input.title, document: input.document ?? null, created_at: time, updated_at: time };
            state.projects[project.id] = project;
            save();
            return project;
        },
        async getProject(id) {
            await ready;
            const project = state.projects[id];
            return project && project.owner === (await currentUser()).id ? project : null;
        },
        async updateProject(id, input) {
            await ready;
            const user = await currentUser();
            const project = state.projects[id];
            if (!project || project.owner !== user.id) fail(404, "项目不存在或已被删除");
            project.version++;
            if (input.title !== undefined) project.title = input.title;
            if (input.document !== undefined) project.document = input.document;
            project.updated_at = now();
            save();
            return project;
        },
        async deleteProject(id) {
            await ready;
            if (!owned(state.projects, (await currentUser()).id).some((item) => item.id === id)) fail(404, "项目不存在或已被删除");
            delete state.projects[id];
            save();
        },
        async uploadAsset(meta, file) {
            await ready;
            const user = await currentUser();
            const video = meta.content_type.startsWith("video/");
            const audio = meta.content_type.startsWith("audio/");
            if (!audio && !(video ? videoTypes : imageTypes).includes(meta.content_type)) fail(422, video ? "只支持 MP4、MOV 格式的视频" : "只支持 JPG、PNG、WebP 格式的图片");
            if (video && meta.size > 512 * 1024 * 1024) fail(422, "视频不能超过 512 MB");
            if (!video && meta.size > 30 * 1024 * 1024) fail(422, "图片或音频不能超过 30 MiB");
            if (video && meta.duration_ms !== undefined && (meta.duration_ms < 2000 || meta.duration_ms > 45_000)) fail(422, "视频时长需在 2 秒到 45 秒之间");
            let { width, height } = meta;
            if (!video && !audio && !width) {
                const bitmap = await createImageBitmap(file).catch(() => null);
                width = bitmap?.width ?? 0;
                height = bitmap?.height ?? 0;
                bitmap?.close();
            }
            const asset: MockAsset = {
                id: `a_${nanoid(12)}`, owner: user.id, kind: video ? "video" : audio ? "audio" : "image", filename: meta.filename, content_type: meta.content_type, size: meta.size,
                width: width ?? 0, height: height ?? 0, duration_ms: meta.duration_ms ?? null, status: "ready", reject_reason: null, url: "",
                created_at: now(), expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
            };
            await db.setItem(`asset:${asset.id}`, file);
            state.assets[asset.id] = asset;
            save();
            return publicAsset(asset);
        },
        async listAssets() {
            await ready;
            return Promise.all(owned(state.assets, (await currentUser()).id).map(publicAsset));
        },
        async getVideoOptions() {
            await ready;
            const { model, video_mode } = state.models[0];
            return { model_id: model, video_mode: video_mode ?? "happywan", min_duration_ms: 2000,
                max_duration_ms: video_mode === "wan3" ? 44997 : 45000,
                prices: Object.fromEntries(state.prices.flatMap(p => p.model_id === model && p.unit_price_fen != null
                    ? [[p.resolution, p.unit_price_fen]] : [])),
                priced_resolutions: state.prices.filter((p) => p.model_id === model && p.unit_price_fen != null).map((p) => p.resolution),
                markets: VIDEO_MARKETS, languages: VIDEO_LANGUAGES, resolutions: VIDEO_RESOLUTIONS, ratios: VIDEO_RATIOS };
        },
        async prepareDirector() { return { accepted: true }; },
        async directorChat(body) {
            return { reply: "已记录你的要求。", brief: [body.brief, body.messages.at(-1)?.text].join("\n"), questions: [] };
        },
        async startAnalysis(input) {
            const existing = analyses.get(input.id);
            if (existing) return existing;
            const result = await mockPreview(input.request);
            const task: DirectorTask = { ...input, result, status: "completed", stage: "validate", version: 1,
                parts: {}, message: null, created_at: now(), finished_at: now() };
            const { brief, generator_brief, purposes } = input.source;
            await db.setItem<OutputDraft>(previewKey((await currentUser()).id, result.preview_id), { request: input.request, source: { brief, generator_brief, purposes },
                preview: result, prompts: result.segments.map(s => s.prompt), issue: null });
            analyses.set(input.id, task);
            return task;
        },
        async listAnalyses(projectId, nodeId) {
            return [...analyses.values()].filter(t => t.request.project_id === projectId && t.node_id === nodeId).reverse();
        },
        async watchAnalysis(id, update) { update(analyses.get(id)!); },
        async resumeAnalysis(id) { return analyses.get(id)!; },
        async revisePreview(_id, { prompts, ...body }) {
            const plan = await mockPreview(body);
            const preview = { ...plan, segments: plan.segments.map((segment, i) => ({ ...segment, prompt: prompts[i] })) };
            const owner = (await currentUser()).id;
            const draft = await db.getItem<OutputDraft>(previewKey(owner, _id));
            if (draft) await db.setItem(previewKey(owner, plan.preview_id), { ...draft, request: body, prompts, preview });
            return preview;
        },
        async quoteVideo(request) {
            const { user, duration, seconds, model, video_mode, price } = await videoInputs(request);
            if (!price?.unit_price_fen) fail(422, "该模型当前清晰度尚未定价");
            const wallet = state.wallets[user.id];
            const totalFen = seconds * price.unit_price_fen;
            const quote: VideoQuote = { model_id: model, video_mode: video_mode ?? "happywan", quote_id: nanoid(12), duration_ms: duration, billable_seconds: seconds, unit_price_fen: price.unit_price_fen, total_fen: totalFen, available_balance_fen: wallet.available_fen, can_generate: wallet.available_fen >= totalFen, expires_in: 600 };
            state.quotes[quote.quote_id] = { request, quote, userId: user.id, createdAt: Date.now(), used: false };
            save();
            return quote;
        },
        async createJob(quoteId, idempotencyKey, previewId, recoverOnly) {
            if (!previewId) fail(422, "请先审核提示词");
            await ready;
            const user = await currentUser();
            const existing = Object.values(state.jobs).find((item) => item.userId === user.id && item.idempotencyKey === idempotencyKey);
            if (existing && existing.data.quote_id !== quoteId) fail(409, "提交编号已用于其他报价");
            if (existing) return { ...existing.data };
            if (recoverOnly) {
                if (state.quotes[quoteId]?.userId === user.id) delete state.quotes[quoteId];
                save();
                throw new ApiError(409, "未查到上次订单，请按当前素材重新核价并确认。", "JOB_NOT_SUBMITTED");
            }
            const draft = await db.getItem<OutputDraft>(previewKey(user.id, previewId));
            const entry = state.quotes[quoteId];
            if (!entry || entry.userId !== user.id) fail(404, "报价已失效，请重新获取报价");
            if (!draft || draft.request.project_id !== entry.request.project_id) fail(409, "请在当前项目重新确认定稿");
            if (entry.used || Date.now() - entry.createdAt > entry.quote.expires_in * 1000) fail(409, "报价已使用或已过期，请重新获取报价");
            const wallet = state.wallets[user.id];
            if (wallet.available_fen < entry.quote.total_fen) fail(422, "余额不足，请先充值");
            const durationMs = entry.quote.duration_ms;
            if (entry.quote.model_id !== state.models[0].model) fail(409, "模型已切换，请重新报价");
            const price = state.prices.find(p => p.model_id === entry.quote.model_id && p.resolution === entry.request.resolution);
            if (price?.unit_price_fen !== entry.quote.unit_price_fen) fail(409, "售价已调整，请重新确认报价。");
            const segments = entry.quote.video_mode === "happywan" ? 1 : Math.floor(durationMs / 15_000) + 1;
            entry.used = true;
            wallet.available_fen -= entry.quote.total_fen;
            wallet.frozen_fen += entry.quote.total_fen;
            const job: VideoJob = {
                job_id: `job_${nanoid(12)}`, status: "queued", progress: 0, stage: null, current_segment: null, total_segments: segments, message: "排队中", frozen_fen: entry.quote.total_fen,
                quote_id: quoteId, project_id: entry.request.project_id, created_at: now(), output_id: null, duration_ms: null, resolution: null, charged_fen: null, available_balance_fen: null, retention_days: null,
            };
            addTransaction(user.id, "freeze", entry.quote.total_fen, "生成任务冻结", job.job_id);
            state.jobs[job.job_id] = {
                draft, data: job, userId: user.id, idempotencyKey, createdAt: Date.now(), settled: false, settledAt: null, totalFen: entry.quote.total_fen, costFen: Math.round(entry.quote.total_fen * COST_RATE),
                videoAssetId: entry.request.video_asset_id, durationMs, resolution: entry.request.resolution, ratio: entry.request.ratio, segments,
            };
            save();
            return { ...job };
        },
        async reuseOutput(id, project) {
            await ready;
            const user = await currentUser();
            const output = state.outputs[id];
            if (!output || output.owner !== user.id || output.review === "rejected" || state.projects[project]?.owner !== user.id) {
                fail(404, "作品或目标项目不可用");
            }
            const draft = state.jobs[output.job_id]?.draft;
            if (!draft?.preview) fail(422, "该成片缺少完整方案");
            const preview = { ...draft.preview, preview_id: nanoid(), estimated_fen: null };
            const copy = { ...draft, preview, request: { ...draft.request, project_id: project } };
            await db.setItem(previewKey(user.id, preview.preview_id), copy);
            return copy;
        },
        async listVideoRuns() { return []; },
        async videoRunDownloadUrl() { throw new ApiError(404, "演示模式没有直接生成的成片。"); },
        async listOpenJobs(projectId) {
            await ready;
            const user = await currentUser();
            return Object.values(state.jobs).filter(entry => entry.userId === user.id && entry.data.status !== "completed"
                && (!projectId || entry.data.project_id === projectId)).map(entry => ({ ...entry.data }));
        },
        async getJob(id) {
            await ready;
            const user = await currentUser();
            const entry = state.jobs[id];
            if (!entry || entry.userId !== user.id) fail(404, "任务不存在");
            return { ...(await advance(entry)) };
        },
        async listOutputs(projectId) {
            await ready;
            const userId = (await currentUser()).id;
            await settleDue();
            return owned(state.outputs, userId).filter(item => item.review !== "rejected" && (!projectId || item.project_id === projectId))
                .map(({ owner: _owner, review: _review, ...output }) => ({ ...output, can_reuse: !!state.jobs[output.job_id]?.draft })).sort((a, b) => b.created_at.localeCompare(a.created_at));
        },
        async startOutputVariant() { throw new ApiError(503, "演示模式不提供视频转码，请下载原视频。"); },
        async getOutputVariant() { throw new ApiError(503, "演示模式不提供视频转码，请下载原视频。"); },
        async outputExportDownloadUrl() { throw new ApiError(503, "演示模式不提供视频转码，请下载原视频。"); },
        async outputVariant() { throw new ApiError(503, "演示模式不提供视频转码，请下载原视频。"); },
        async outputDownloadUrl(id) {
            await ready;
            const output = owned(state.outputs, (await currentUser()).id).find((item) => item.output_id === id);
            if (!output || output.review === "rejected" || Date.parse(output.expires_at) <= Date.now()) fail(404, "成片不存在或已过期");
            return (await objectUrl(`output:${id}`)) ?? fail(404, "成片文件已过期");
        },
        async getWallet() {
            await ready;
            const userId = (await currentUser()).id;
            await settleDue();
            return { ...state.wallets[userId] };
        },
        async listTransactions() {
            await ready;
            const userId = (await currentUser()).id;
            await settleDue();
            return state.transactions.filter((item) => item.owner === userId).map(({ owner: _owner, ...transaction }) => transaction);
        },
        async redeem(code) {
            await ready;
            const user = await currentUser();
            const demo = /^DEMO-(10|50|100)$/i.exec(code);
            const record = demo ? undefined : state.redeemCodes.find((item) => item.code.toUpperCase() === code.toUpperCase());
            if (record && record.status !== "active") fail(422, "兑换码已被使用或已停用");
            const priceFen = demo ? Number(demo[1]) * 100 : record?.price_fen ?? 0;
            if (!priceFen) fail(422, "兑换码无效，请核对后重试");
            if (record) Object.assign(record, { status: "used", used_by: user.email, used_at: now() });
            const wallet = state.wallets[user.id];
            wallet.available_fen += priceFen;
            addTransaction(user.id, "recharge", priceFen, "兑换充值");
            save();
            return { ...wallet };
        },
        async listProducts() {
            await ready;
            return state.site.products;
        },
        async getSiteSettings() {
            await ready;
            return state.site;
        },
    };
    const publicUser = ({ disabled: _disabled, created_at: _created, ...user }: MockUser): User => user;

    const admin: YumuAdminApi = {
        async overview() {
            await ready;
            await currentUser(true);
            await settleDue();
            const sum = (type: Transaction["type"]) => state.transactions.filter((item) => item.type === type && isToday(item.created_at)).reduce((value, item) => value + item.amount_fen, 0);
            const finished = Object.values(state.jobs).filter((item) => item.settledAt && isToday(item.settledAt));
            const cost = finished.reduce((value, item) => value + item.costFen, 0);
            return {
                user_count: state.users.length, project_count: Object.keys(state.projects).length, job_count: Object.keys(state.jobs).length, output_count: Object.keys(state.outputs).length,
                today_recharge_fen: sum("recharge"), today_consume_fen: sum("consume"),
                today_cost_fen: cost,
                today_gross_profit_fen: sum("consume") - sum("refund") - cost,
                today_success_rate: finished.length ? finished.filter((item) => item.data.status === "completed").length / finished.length : null,
            };
        },
        async listUsers() {
            await ready;
            await currentUser(true);
            return state.users.map((user) => ({ user, wallet: state.wallets[user.id] })).map(({ user, wallet }) => ({ ...user, available_fen: wallet.available_fen, frozen_fen: wallet.frozen_fen }));
        },
        async setUserDisabled(id, disabled) {
            await ready;
            const actor = await currentUser(true);
            const user = state.users.find((item) => item.id === id);
            if (!user) fail(404, "用户不存在");
            user.disabled = disabled;
            addLog(actor, disabled ? "停用用户" : "启用用户", user.email);
            save();
        },
        async listRecharges() {
            await ready;
            await currentUser(true);
            return state.transactions.filter((item) => item.type === "recharge").map((item) => ({ ...item, user_email: emailOf(item.owner) }));
        },
        async listCodes(status) {
            await ready;
            await currentUser(true);
            return state.redeemCodes.filter((item) => !status || item.status === status);
        },
        async createCodes(priceFen, count) {
            await ready;
            const actor = await currentUser(true);
            if (!(priceFen > 0) || !Number.isInteger(count) || count < 1 || count > 500) fail(422, "请填写正确的面额和数量（1～500）");
            const batch = nanoid(8);
            const codes = Array.from({ length: count }, () => newCode(priceFen, batch));
            state.redeemCodes.unshift(...codes);
            addLog(actor, "生成兑换码", `${priceFen / 100} 元 × ${count}`);
            save();
            return codes;
        },
        async disableCodes(ids) {
            await ready;
            const actor = await currentUser(true);
            const codes = state.redeemCodes.filter((item) => ids.includes(item.id));
            if (!codes.length) fail(404, "兑换码不存在");
            for (const code of codes) if (code.status === "active") code.status = "disabled";
            addLog(actor, "停用兑换码", `${codes.length} 个`);
            save();
        },
        async listJobs() {
            await ready;
            await currentUser(true);
            await settleDue();
            return Object.values(state.jobs).map((entry) => ({ ...entry.data, user_id: entry.userId, user_email: emailOf(entry.userId) })).sort((a, b) => b.created_at.localeCompare(a.created_at));
        },
        async listOutputs() {
            await ready;
            await currentUser(true);
            await settleDue();
            return Object.values(state.outputs).map(({ owner, ...output }) => ({ ...output, user_email: emailOf(owner) }));
        },
        async outputUrl(id) {
            await ready;
            await currentUser(true);
            if (!state.outputs[id]) fail(404, "成片不存在");
            return (await objectUrl(`output:${id}`)) ?? fail(404, "成片文件已过期");
        },
        async reviewOutput(id, approved) {
            await ready;
            const actor = await currentUser(true);
            const output = state.outputs[id];
            if (!output) fail(404, "成片不存在");
            output.review = approved ? "approved" : "rejected";
            addLog(actor, approved ? "成片审核通过" : "成片审核驳回", id);
            save();
        },
        async listPrices() {
            await ready;
            await currentUser(true);
            return state.prices;
        },
        async savePrices(prices) {
            await ready;
            const actor = await currentUser(true);
            state.prices = [...state.prices.filter(item => !prices.some(p =>
                p.model_id === item.model_id && p.resolution === item.resolution)), ...prices];
            addLog(actor, "修改价格");
            save();
            return prices;
        },
        async listDirectors() {
            await ready;
            await currentUser(true);
            return state.directors;
        },
        async saveDirectors(directors) {
            await ready;
            const actor = await currentUser(true);
            state.directors = directors;
            addLog(actor, "修改导演");
            save();
            return directors;
        },
        async getSite() {
            await ready;
            await currentUser(true);
            return state.site;
        },
        async saveSite(settings) {
            await ready;
            const actor = await currentUser(true);
            state.site = settings;
            addLog(actor, "修改网站设置");
            save();
            return settings;
        },
        async listLogs() {
            await ready;
            await currentUser(true);
            return state.logs;
        },
    };
    return { api, admin };
}
