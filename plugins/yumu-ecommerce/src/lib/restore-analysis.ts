import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import type { DirectorTask } from "@infinite-canvas/yumu-client";
import { listAssets } from "./assets";
import { directorContext, generationSettings, imageNotes } from "./generation";
import { write, type GeneratorData, type ProductImagesData, type ReferenceVideoData } from "./node-data";

export async function restoreAnalysis(ctx: CanvasNodeContext, task: DirectorTask) {
    const { request, source, result } = task;
    if (task.status !== "completed" || !result?.preview_id) throw new Error("仅可恢复已校验的完整分镜。");
    const { signal } = ctx.scope;
    const [{ insertGroup }, assets] = await Promise.all([import("../commands/add-group"), listAssets(true)]);
    signal.throwIfAborted();
    const canvas = ctx.plugin.canvas();
    if (canvas.getSnapshot().projectId !== request.project_id) throw new Error("请回到原画布恢复分析。");
    const available = new Map(assets.filter(a => a.status === "ready" && Date.parse(a.expires_at) > Date.now()).map(a => [a.id, a]));
    const video = available.get(request.video_asset_id);
    const images = request.image_asset_ids.map((id, i) => {
        const image = available.get(id);
        const purpose = source.purposes[i];
        return image ? { assetId: id, purpose, filename: image.filename, width: image.width, height: image.height }
            : { lid: crypto.randomUUID(), purpose, error: "原图已失效，请补齐并核对顺序" };
    });
    const { market, language, resolution, ratio } = request;
    const settings = {
        market, language, resolution, ratio, brief: source.generator_brief,
        directorChoice: request.director_choice, videoChoice: request.video_choice,
        voice: source.voice, voiceStyle: source.voice_style, customVoice: source.custom_voice,
    };
    const context = directorContext({ ...request, ...generationSettings(settings, true), imageNotes: imageNotes(images) });
    await insertGroup(canvas, signal, undefined, ([reference, products, generator, review]) => {
        reference.metadata = write<ReferenceVideoData>(reference, video ? {
            assetId: video.id, filename: video.filename, durationMs: video.duration_ms ?? undefined,
            width: video.width, height: video.height, bytes: video.size,
        } : { error: "参考视频已失效，请重新上传" });
        products.metadata = write<ProductImagesData>(products, { images });
        generator.metadata = write<GeneratorData>(generator, settings);
        review.metadata = write<GeneratorData>(review, {
            director: {
                context, messages: [], brief: source.brief, restored: true, revised: true,
                preview: { ...result, estimated_fen: null }, edits: result.segments.map(s => s.prompt ?? ""),
            },
        });
    });
}
