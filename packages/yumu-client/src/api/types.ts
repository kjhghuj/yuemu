// 悦目助手后端接口类型。
// 接口文档只约定了各端点路径和视频报价、任务状态的字段；其余响应结构由前端先行约定，联调时统一在本文件对齐。
import type { CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { ModelTask } from "@infinite-canvas/shared/model-http";

export type User = { id: string; email: string; nickname: string; avatar_url: string | null; is_admin: boolean };

/** 云端项目；document 为画布文档，服务端未返回时按空画布处理。 */
export type Project = { id: string; title: string; version: number; document: CanvasDocument | null; created_at: string; updated_at: string };

export type Asset = {
    id: string;
    kind: "video" | "image" | "audio";
    filename: string;
    content_type: string;
    size: number;
    width: number;
    height: number;
    duration_ms: number | null;
    /** uploaded 已上传待校验；checking 校验中；failed 校验服务失败可重新确认；rejected 校验未通过。 */
    status: "uploaded" | "checking" | "ready" | "rejected" | "failed";
    reject_reason: string | null;
    /** 校验服务失败时的说明，与素材内容被拒绝的 reject_reason 分开。 */
    failure_reason?: string | null;
    /** 带有效期的签名访问地址，每次读取列表都会刷新。 */
    url: string;
    created_at: string;
    expires_at: string;
};

type VideoOption = { value: string; label: string };
type ModelChoice = VideoOption & { series?: string; variant?: string; seconds_by_resolution?: Record<string, [number, number]>; model_id?: string; seconds?: [number, number] | null; video_mode?: "wan3" | "happywan" | null; prices: Record<string, number>; unit: string; resolutions: string[]; ratios: string[] };
export type VideoOptions = {
    default_director?: string;
    default_video?: string;
    prices?: Record<string, number>;
    directors?: ModelChoice[];
    videos?: ModelChoice[];
    video_mode: "wan3" | "happywan";
    model_id: string;
    min_duration_ms: number;
    max_duration_ms: number;
    priced_resolutions: string[];
    markets: readonly VideoOption[];
    languages: readonly VideoOption[];
    resolutions: readonly VideoOption[];
    ratios: readonly string[];
};

export type VideoQuoteRequest = {
    director_choice?: string;
    video_choice?: string;
    project_id: string;
    video_asset_id: string;
    image_asset_ids: string[];
    /** 投放市场代码，未指定时为空字符串。 */
    market: string;
    language: string;
    resolution: string;
    ratio: string;
    brief: string;
};

export type DirectorQuestion = { question: string; options: string[] };
export type DirectorTurn = { role: "user" | "assistant"; text: string; questions?: DirectorQuestion[] };
export type DirectorReply = { call_id?: string; reply: string; brief: string; questions: DirectorQuestion[] };
type MemberPrice = { base: number; saving: number; total: number; version: string | null; period: string | null };
export type DirectorPreview = {
    pricing?: MemberPrice | null;
    video_mode: "wan3" | "happywan";
    estimated_fen: number | null;
    preview_id: string | null;
    warnings: string[];
    segments: {
        ordinal: number;
        start_ms: number;
        end_ms: number;
        prompt: string | null;
        issue: string | null;
        parameters: { model: string; seconds: number; resolution: string; aspect_ratio: string };
    }[];
};

export type DirectorInput = {
    id: string;
    node_id: string;
    request: VideoQuoteRequest;
    source: {
        context: string; baseline: string; brief: string; generator_brief: string;
        purposes: string[];
    };
};
export type OutputDraft = {
    request: VideoQuoteRequest;
    prompts: string[];
    source: Pick<DirectorInput["source"], "brief" | "generator_brief" | "purposes">;
    preview: DirectorPreview | null;
    issue: string | null;
};
export type DirectorPart = {
    stage: "window" | "outline" | "draft" | "voice";
    ordinal: number; attempt: number; complete: boolean;
    summary?: string;
    shots?: { start_ms?: number; end_ms?: number; direction?: string; replacement?: string; summary?: string }[];
};
export type DirectorTask = DirectorInput & {
    single_pass?: boolean;
    status: "queued" | "running" | "review" | "failed" | "completed";
    stage: "prepare" | DirectorPart["stage"] | "validate";
    version: number;
    parts: Record<string, DirectorPart>;
    result: DirectorPreview | null;
    message: string | null;
    created_at: string;
    finished_at: string | null;
};

export type VideoQuote = {
    model_id: string;
    video_mode: "wan3" | "happywan";
    quote_id: string;
    duration_ms: number;
    billable_seconds: number;
    billing_unit?: "second" | "call";
    unit_price_fen: number;
    total_fen: number;
    pricing?: MemberPrice;
    available_balance_fen: number;
    can_generate: boolean;
    expires_in: number;
};

/** review 等待人工核查，仍需查询后续处理结果。closed 为超时关闭并解冻。 */
export type VideoJob = {
    elapsed_seconds?: number | null;
    average_seconds?: number | null;
    job_id: string;
    status: "queued" | "generating" | "review" | "completed" | "failed" | "closed";
    progress: number;
    /** 当前处理步骤代码，具体说明见 message。 */
    stage: string | null;
    current_segment: number | null;
    total_segments: number | null;
    message: string | null;
    frozen_fen: number | null;
    quote_id: string | null;
    project_id: string | null;
    created_at: string;
    output_id: string | null;
    duration_ms: number | null;
    resolution: string | null;
    charged_fen: number | null;
    available_balance_fen: number | null;
    retention_days: number | null;
};

export type VideoRunSummary = {
    taskId: string;
    project_id: string;
    node_id: string;
    status: ModelTask["status"];
    message: string | null;
    model: string;
    amount: number;
    charged_fen: number;
    created_at: string;
    duration_ms: number;
    resolution: string;
    ratio: string;
    cover_url: string | null;
    expires_at: string | null;
    retention_days: number;
};

export type VideoOutput = {
    can_reuse: boolean;
    output_id: string;
    job_id: string;
    project_id: string | null;
    cover_url: string | null;
    duration_ms: number;
    resolution: string;
    ratio: string;
    charged_fen: number;
    created_at: string;
    expires_at: string;
    retention_days: number;
};

export type VideoExport = {
    task_id: string;
    resolution: string | null;
    status: "queued" | "running" | "ready" | "failed";
    error: string | null;
    download_url: string | null;
};

export type Wallet = { available_fen: number; frozen_fen: number };

/** amount_fen 为正数：freeze 从可用余额转入冻结，unfreeze 退回可用余额，consume 在生成成功后从冻结金额正式扣款，refund 为结算后的退款入账。 */
export type Transaction = {
    membership_order?: string | null;
    id: string;
    type: "recharge" | "consume" | "freeze" | "refund" | "unfreeze";
    amount_fen: number;
    balance_after_fen: number;
    created_at: string;
    note: string | null;
    job_id: string | null;
};

export type RechargeProduct = { id: string; name: string; price_fen: number; purchase_url: string };

/** 兑换码：active 未使用，used 已兑换，disabled 已停用。 */
export type RedeemCode = { id: string; code: string; price_fen: number; batch_id: string; status: "active" | "used" | "disabled"; used_by: string | null; used_at: string | null; created_at: string };

export type SiteSettings = { logo_url: string | null; support_contact: string | null };

export type MemberRule = { model: string; spec: string; unit: string; discount: number; price: number | null; exclusive: boolean };
export type MemberTerms = { name: string; badge: "皇冠" | "星标" | "钻石"; color: string; rank: number;
    price: number; unit: "天" | "月" | "年"; duration: number; rules: MemberRule[] };
export type MemberPlan = { id: string; tier: string; package: string; state: string; terms: MemberTerms };


export type MemberPart = { id: string; basis: number; amount: number; start: string; end: string; remaining: number };
export type MemberReceipt = { plan: string; source: string; operation: string; previous: string | null; basis: number;
    cash: number; used: number; before: number; offset: number; after: number; wallet: number };
export type MemberOrder = { id: string; owner: string; email: string; terms: MemberTerms; starts: string; ends: string;
    state: string; receipt: MemberReceipt & { parts: MemberPart[] }; batch?: string; residual: number; saved: number;
    pending: number; unsubscribed_at?: string | null };
export type MemberEntry = { purchase: string; movement?: string; kind: string; delta: number; balance: number; created: string };
