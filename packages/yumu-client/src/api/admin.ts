// 管理后台接口类型。文档只说明后台按模块划分并由后端鉴权，以下路径与结构由前端先行约定，联调时统一对齐。
import type { RedeemCode, RechargeProduct, SiteSettings, Transaction, User, VideoJob, VideoOutput } from "./types";

export type AdminOverview = {
    user_count: number;
    project_count: number;
    job_count: number;
    output_count: number;
    today_recharge_fen: number;
    today_consume_fen: number;
    /** 今日生成任务消耗的模型调用成本。 */
    today_cost_fen: number;
    today_direct_video_fen?: number;
    today_director_fen?: number;
    director_daily_budget_fen?: number;
    today_gross_profit_fen?: number | null;
    today_success_rate?: number | null;
    today_unreconciled_count?: number;
    today_refund_fen?: number;
    low_balance_channels?: string[];
    budget_reached?: boolean;
    job_statuses?: Record<string, number>;
    delayed_count?: number;
    expired_leases?: number;
};
export type AdminUser = User & { membership?: string | null; available_fen: number; frozen_fen: number; created_at: string; disabled: boolean };
export type AdminTransaction = Transaction & { user_email: string };
export type AdminVideoJob = Omit<VideoJob, "status"> & {
    expired?: boolean;
    channel?: string;
    model_id?: string;
    quote_fen?: number;
    status: VideoJob["status"] | "review";
    user_id: string;
    user_email: string;
    order_id?: string;
    lease_expires_at?: string | null;
    step_failures?: number;
    reconciled?: boolean;
    refunded?: boolean;
};
type Attempt = {
    id: string;
    number: number;
    task_id: string | null;
    status: string;
    message: string | null;
    estimated_fen: number | null;
    estimated_retry_fen: number | null;
    review: { decision: string; technical?: string[] } | null;
};
export type JobDetails = {
    review_messages: (string | null)[];
    segments: { id: string; ordinal: number; start_ms: number; end_ms: number; attempts: Attempt[] }[];
};
export type JobDecision = { action: "release" }
    | { action: "resume_task"; attempt_id: string; task_id: string };
export type OrderCosts = { director_fen: number; storage_fen: number; platform_fen: number; attempts: Record<string, number> };
export type OrderReport = {
    order_id: string;
    status: string;
    finished_at: string | null;
    pricing?: { base: number; saving: number; total: number } | null;
    charged_fen: number;
    refunded_fen: number;
    costs: OrderCosts | null;
    total_cost_fen: number | null;
    gross_profit_fen: number | null;
};
export type JobOperations = {
    details(id: string): Promise<JobDetails>;
    review(id: string, body: JobDecision): Promise<void>;
    order(id: string): Promise<OrderReport>;
    reconcile(id: string, costs: OrderCosts): Promise<OrderReport>;
    refund(id: string, reason: string): Promise<OrderReport>;
};
export type AdminVideoOutput = VideoOutput & { user_email: string; review: "pending" | "approved" | "rejected" };
export type Price = { mode: "auto" | "manual" | "disabled"; model_id: string; resolution: string; unit_price_fen: number | null };
export type GenerationLimits = {
    site_concurrency: number;
    user_concurrency: number;
    daily_budget_fen: number | null;
    director_daily_chats: number;
    director_daily_analyses: number;
    director_chat_concurrency: number;
    director_analysis_concurrency: number;
    director_daily_budget_fen: number;
    paused_resolutions: string[];
};
export type ChannelSettings = {
    balances: Partial<Record<string, { balance_fen: number; alert_fen: number }>>;
    wan_retry: { max_job_fen: number; unit_price_fen: Record<string, number> } | null;
};
export type GenerationSettings = {
    limits(): Promise<GenerationLimits>;
    saveLimits(body: GenerationLimits): Promise<GenerationLimits>;
    channels(): Promise<ChannelSettings>;
    saveChannels(body: ChannelSettings): Promise<ChannelSettings>;
};
export type VideoMode = "wan3" | "happywan";
/** 导演配置：提示词、适用的语言与市场、剪辑规则。 */
export type DirectorInfo = { id: string; name: string; enabled: boolean; note: string | null; prompt: string; languages: string[]; markets: string[]; edit_rules: string };
/** 网站设置含充值商品的购买链接；前台只读取其中的 Logo、公告与客服。 */
export type AdminSiteSettings = SiteSettings & { products: RechargeProduct[] };
export type AdminLog = { id: number; admin_email: string; action: string; target: string | null; created_at: string };

export type YumuAdminApi = {
    overview(): Promise<AdminOverview>;
    listUsers(): Promise<AdminUser[]>;
    setUserDisabled(id: string, disabled: boolean): Promise<void>;
    listRecharges(): Promise<AdminTransaction[]>;
    listCodes(status: "" | RedeemCode["status"]): Promise<RedeemCode[]>;
    createCodes(priceFen: number, count: number): Promise<RedeemCode[]>;
    disableCodes(ids: string[]): Promise<void>;
    listJobs(): Promise<AdminVideoJob[]>;
    jobs?: JobOperations;
    listOutputs(): Promise<AdminVideoOutput[]>;
    /** 成片播放地址，审核预览时按需换取。 */
    outputUrl(id: string): Promise<string>;
    reviewOutput(id: string, approved: boolean): Promise<void>;
    listPrices(): Promise<Price[]>;
    savePrices(prices: Price[], unit: string): Promise<Price[]>;
    generation?: GenerationSettings;
    listDirectors(): Promise<DirectorInfo[]>;
    saveDirectors(directors: DirectorInfo[]): Promise<DirectorInfo[]>;
    getSite(): Promise<AdminSiteSettings>;
    saveSite(settings: AdminSiteSettings): Promise<AdminSiteSettings>;
    listLogs(): Promise<AdminLog[]>;
};
