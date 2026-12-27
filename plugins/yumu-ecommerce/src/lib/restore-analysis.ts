import type { CanvasNodeContext, CanvasNodeData } from "@infinite-canvas/plugin-sdk";
import type { DirectorTask, OutputDraft, Asset } from "@infinite-canvas/yumu-client";
import { listAssets } from "./assets";
import { directorContext, generationSettings, imageNotes, requestedLanguage } from "./generation";
import { write, type GeneratorData, type ProductImagesData, type ReferenceVideoData } from "./node-data";

export function failedShots(task: DirectorTask) {
    if (task.status !== "failed" || task.stage !== "validate") return [];
    return Object.values(task.parts)
        .filter(part => part.stage === "draft" && part.complete)
        .sort((a, b) => a.ordinal - b.ordinal)
        .flatMap(part => (part.shots ?? []).filter(s => s.direction && s.replacement).map((s, i) =>
            `第${part.ordinal}段镜头${i + 1}（段内 ${s.start_ms}–${s.end_ms} ms）${s.direction}\n${s.replacement}`));
}

export async function restoreAnalysis(ctx: CanvasNodeContext, task: DirectorTask) {
    const { request, result } = task;
    const shots = failedShots(task);
    if (!shots.length && (task.status !== "completed" || !result?.preview_id)) throw new Error("当前分析没有可恢复的分镜。");
    const { signal } = ctx.scope;
    const [{ insertGroup }, assets] = await Promise.all([import("../commands/add-group"), listAssets(true)]);
    signal.throwIfAborted();
    const canvas = ctx.plugin.canvas();
    if (canvas.getSnapshot().projectId !== request.project_id) throw new Error("请回到原画布恢复分析。");
    await insertGroup(canvas, signal, undefined, nodes => fillWorkflow(nodes, assets, { request, source: task.source, preview: result }, shots));
}

export function fillWorkflow([reference, products, generator, review]: CanvasNodeData[], assets: Asset[],
    { request, source, preview: result, prompts }: Pick<OutputDraft, "request" | "source" | "preview"> & { prompts?: string[] },
    shots: string[] = []) {
    const available = new Map(assets.filter(a => a.status === "ready" && Date.parse(a.expires_at) > Date.now()).map(a => [a.id, a]));
    const video = available.get(request.video_asset_id);
    const images = request.image_asset_ids.map((id, i) => {
        const image = available.get(id);
        const purpose = source.purposes[i];
        return image ? { assetId: id, purpose, filename: image.filename, width: image.width, height: image.height }
            : { lid: crypto.randomUUID(), purpose, error: "原图已失效，请补齐并核对顺序" };
    });
    const { market, language, resolution, ratio } = request;
    const original = source.generator_brief.trim();
    const brief = source.brief === original + "\n不生成口播，保留环境音。" ? original : source.brief;
    const settings = {
        market, resolution, ratio,
        language: shots.length ? requestedLanguage(brief) ?? language : language,
        brief: shots.length ? [brief, "以下为待复核的分镜草稿，以创作要求和实际素材为准。", ...shots].join("\n") : source.generator_brief,
        directorChoice: request.director_choice, videoChoice: request.video_choice,
    };
    const context = directorContext({ ...request, ...generationSettings(settings), imageNotes: imageNotes(images) });
    reference.metadata = write<ReferenceVideoData>(reference, video ? {
        assetId: video.id, filename: video.filename, durationMs: video.duration_ms ?? undefined,
        width: video.width, height: video.height, bytes: video.size,
    } : { error: "参考视频已失效，请重新上传" });
    products.metadata = write<ProductImagesData>(products, { images });
    generator.metadata = write<GeneratorData>(generator, settings);
    if (shots.length) return;
    if (!result?.preview_id) {
        if (prompts) review.metadata = write<GeneratorData>(review, {
            director: { context: "", messages: [], brief: source.brief, restored: true, edits: prompts },
        });
        return;
    }
    review.metadata = write<GeneratorData>(review, {
        director: {
            context, messages: [], brief: source.brief, restored: true, revised: true,
            preview: { ...result, estimated_fen: null }, edits: result.segments.map(s => s.prompt ?? ""),
        },
    });
}
