import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { resolveDirectVideo, submitDirectVideo, type DirectVideoModel } from "@infinite-canvas/yumu-client";
import { resultOps } from "./generation";
import { read, save, usesDirector, write, type GeneratorData, type ProductImagesData, type ReferenceVideoData } from "./node-data";
import { TYPES } from "./types";

export function directIssue(ctx: CanvasNodeContext) {
    const settings = ctx.getNode(ctx.node.id);
    const reviews = ctx.getDownstream().filter(n => n.type === TYPES.review);
    if (!settings || reviews.length > 1 || usesDirector(settings, reviews[0])) return "请回到 AI 导演核对当前方案。";
    if (reviews.length && ctx.getConnections().filter(c => c.toNodeId === reviews[0].id).length !== 1) {
        return "请检查提示词审核节点的输入连线。";
    }
    for (const source of ctx.getUpstream()) {
        if (source.type === TYPES.referenceVideo) {
            const video = read<ReferenceVideoData>(source);
            if (!video.assetId && !video.uploading && !video.error) continue;
        }
        if (source.type === TYPES.productImages && !read<ProductImagesData>(source).images?.length) continue;
        return "已接入参考素材，请切换到 AI 导演或移除素材。";
    }
    return "";
}

export function durationIssue(model: DirectVideoModel, resolution: string, seconds?: number) {
    const span = model.seconds_by_resolution[resolution] ?? model.seconds;
    if (!seconds || !Number.isSafeInteger(seconds) || seconds <= 0) return "请输入成片秒数（正整数）。";
    return span && (seconds < span[0] || seconds > span[1]) ? `所选模型支持 ${span[0]}～${span[1]} 秒，请调整时长或更换模型。` : "";
}

const submissions = new Map<string, Promise<void>>();
export function startDirect(ctx: CanvasNodeContext, model?: DirectVideoModel) {
    const key = ctx.getSnapshot().projectId + "/" + ctx.node.id;
    const active = submissions.get(key);
    if (active) return active;
    const submission = submit(ctx, model).finally(() => submissions.delete(key));
    submissions.set(key, submission);
    return submission;
}

async function submit(ctx: CanvasNodeContext, model?: DirectVideoModel) {
    const nodeId = ctx.node.id;
    const current = () => read<GeneratorData>(ctx.getNode(nodeId));
    const data = current();
    const taskId = data.pendingRunId || crypto.randomUUID();
    const run = { taskId, nodeId, projectId: ctx.getSnapshot().projectId };
    const canvas = ctx.plugin.canvas();
    const clear = async () => {
        if (current().pendingRunId === taskId) await save<GeneratorData>(ctx, { pendingRunId: null });
    };
    if (data.pendingRunId) {
        // 未知回执只按原任务号核对，不再发起付费请求。
        if (!await resolveDirectVideo(run, canvas.signal)) {
            await clear();
            throw new Error("已确认上次未建单，请重新报价。");
        }
    } else {
        if (!model || (data.directModel && model.value !== data.directModel)) throw new Error("请重新选择可用的视频模型。");
        const { seconds, ratio, resolution } = data;
        const prompt = data.brief?.trim();
        if (!prompt || !seconds || !ratio || !resolution) throw new Error("请填写提示词并核对视频参数。");
        const check = () => {
            const latest = current();
            const issue = directIssue(ctx) || durationIssue(model, resolution, seconds);
            if (issue) throw new Error(issue);
            if (latest.brief?.trim() !== prompt || latest.seconds !== seconds || latest.ratio !== ratio ||
                latest.resolution !== resolution || latest.directModel !== data.directModel ||
                !model.resolutions.includes(resolution) || !model.ratios.includes(ratio)) {
                throw new Error("创作设置已变化，请重新确认。");
            }
        };
        check();
        let requested = false;
        try {
            await submitDirectVideo({ model, prompt, seconds, resolution, ratio }, {
                ...run, signal: canvas.signal,
                async beforeSubmit() {
                    check();
                    await save<GeneratorData>(ctx, { pendingRunId: taskId });
                    await canvas.flush();
                    check();
                    if (current().pendingRunId !== taskId) throw new Error("项目已变化，请重新确认。");
                },
                onTaskSubmission() { requested = true; },
                onTerminal() { requested = false; },
            });
        } catch (error) {
            if (!requested && !canvas.signal.aborted) await clear();
            throw error;
        }
    }
    canvas.signal.throwIfAborted();
    const node = ctx.getNode(nodeId);
    if (!node || current().pendingRunId !== taskId) throw new Error("生成任务已提交，请到历史成片查看。");
    const source = ctx.getDownstream().find(n => n.type === TYPES.review) ?? node;
    await ctx.transact([
        { type: "update_node", id: nodeId, metadata: write<GeneratorData>(node, { pendingRunId: null, runId: taskId }) },
        ...resultOps(ctx, source, { run }),
    ]);
    window.dispatchEvent(new Event("yumu:jobs-changed"));
}
