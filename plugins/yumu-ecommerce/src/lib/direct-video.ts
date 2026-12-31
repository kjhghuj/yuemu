import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { resolveDirectVideo, submitDirectVideo, type DirectVideoModel } from "@infinite-canvas/yumu-client";
import { imageNotes, resultOps } from "./generation";
import { read, save, usesDirector, write, type GeneratorData, type ProductImagesData, type ReferenceVideoData } from "./node-data";
import { TYPES } from "./types";

export function directIssue(ctx: CanvasNodeContext) {
    const settings = ctx.getNode(ctx.node.id);
    const reviews = ctx.getDownstream().filter(n => n.type === TYPES.review);
    if (!settings || reviews.length > 1 || usesDirector(settings, reviews[0])) return "请回到 AI 导演核对当前方案。";
    if (reviews.length && ctx.getConnections().filter(c => c.toNodeId === reviews[0].id).length !== 1) {
        return "请检查提示词审核节点的输入连线。";
    }
    if (read<GeneratorData>(settings).storyTask) return "请等待分镜完成或核对导演任务。";
    if (read<GeneratorData>(settings).story?.edited) return "请先确认修改后的分镜。";
    return directMedia(ctx).issue;
}

export function directMedia(ctx: CanvasNodeContext, model?: DirectVideoModel) {
    const data = read<GeneratorData>(ctx.getNode(ctx.node.id));
    const sources = ctx.getUpstream();
    const pictures = sources.filter(n => n.type === TYPES.productImages);
    const clips = sources.filter(n => n.type === TYPES.referenceVideo);
    const slots = read<ProductImagesData>(pictures[0]).images ?? [];
    const clip = read<ReferenceVideoData>(clips[0]);
    const images = slots.map(i => i.assetId ?? "");
    const videos = clip.assetId ? [clip.assetId] : [];
    const soundtrack = data.audioId && data.soundtrack ? data.audioId : null;
    const audioStart = soundtrack ? data.audioStart ?? 0 : 0;
    const audioLoop = !!soundtrack && !!data.audioLoop;
    const audios = data.audioId && !soundtrack ? [data.audioId] : [];
    const automatic = audios.length ? "reference" : !videos.length && !images.length ? "text" :
        !videos.length && images.length <= 2 && model?.referenceModes.includes("frames") ?
            images.length === 1 ? "first" : "frames" : "reference";
    const selection = data.inputMode && data.inputMode !== "auto" ? data.inputMode : automatic;
    const frames = selection === "first" || selection === "frames";
    const mode = frames ? "frames" as const : "reference" as const;
    const invalid = slots.findIndex(i => !i.assetId || i.error);
    let issue = "";
    if (pictures.length > 1 || clips.length > 1 || sources.length !== pictures.length + clips.length)
        issue = "请只连接一个商品图片节点和一个参考视频节点，均可留空。";
    else if (clip.uploading || slots.some(i => i.uploading)) issue = "请等待参考素材上传完成。";
    else if (data.directorKind === "original" && videos.length) issue = "原创导演请移除参考视频，或选择复刻。";
    else if (data.directorKind === "remix" && !videos.length && !clip.error) issue = "请为复刻导演添加参考视频。";
    else if (clip.error) issue = "参考视频不可用，请移除或重新上传。";
    else if (invalid >= 0) issue = "第 " + (invalid + 1) + " 张图片不可用，请移除或重新上传。";
    else if (audioStart < 0 || !Number.isFinite(audioStart)) issue = "请检查音频起点。";
    else if (audios.length && selection !== "reference") issue = "音频参考需要全能参考模式。";
    else if (audios.length && model && !model.referenceModes.includes("audio")) issue = "当前模型不支持音频参考，请更换模型或移除音频。";
    else if (selection === "text" && (images.length || videos.length)) issue = "已接入素材，请切换模式或移除素材。";
    else if (frames && (videos.length || images.length !== (selection === "first" ? 1 : 2)))
        issue = selection === "first" ? "首帧模式只接受一张图片。" : "首尾帧模式需要按顺序提供两张图片，不接入视频。";
    else if (selection === "reference" && !images.length && !videos.length) issue = "请添加参考素材或切换到自动模式。";
    else if (model && selection !== "text" && !model.referenceModes.includes(mode)) issue = "当前模型不支持所选素材用途，请调整模式或更换模型。";
    const directorKind = data.directorKind ?? undefined;
    const previewId = data.story?.preview_id;
    return { issue, selection, durationMs: clip.durationMs, media: { directorKind, previewId, selection: data.inputMode ?? "auto", images, videos, audios, soundtrack, audioStart, audioLoop, mode, notes: imageNotes(slots) } };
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
        if (data.directorKind && !data.story) throw new Error("请先生成并审核分镜。");
        const { media } = directMedia(ctx, model);
        const check = () => {
            const latest = current();
            const next = directMedia(ctx, model);
            const issue = directIssue(ctx) || next.issue || durationIssue(model, resolution, seconds);
            if (issue) throw new Error(issue);
            if (latest.inputMode !== data.inputMode || JSON.stringify(media) !== JSON.stringify(next.media) ||
                latest.brief?.trim() !== prompt || latest.seconds !== seconds || latest.ratio !== ratio ||
                latest.resolution !== resolution || latest.directModel !== data.directModel ||
                !model.resolutions.includes(resolution) || !model.ratios.includes(ratio)) {
                throw new Error("创作设置已变化，请重新确认。");
            }
        };
        check();
        let requested = false;
        try {
            await submitDirectVideo({ ...media, model, prompt, seconds, resolution, ratio }, {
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
