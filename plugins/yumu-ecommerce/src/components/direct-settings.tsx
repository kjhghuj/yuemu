import { Bot, Video } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { api, ApiError, mockMode, startStory, reviseStory, type Story, directVideoModels, formatFen, useAuthStore, type DirectVideoModel } from "@infinite-canvas/yumu-client";
import { directIssue, directMedia, durationIssue, startDirect } from "../lib/direct-video";
import { errorMessage, read, save, type GeneratorData } from "../lib/node-data";
import { TYPES } from "../lib/types";
import { NodeEditor, NodeFrame, primaryAction, QuickView } from "./node-frame";
import { AssetPicker } from "./asset-picker";
import { uploadChecked, useAsset } from "../lib/assets";
import { PromptPresets } from "./prompt-presets";

const modes = { auto: "自动", text: "文生视频", first: "单图首帧", frames: "首尾帧", reference: "全能参考" };

export function DirectSettings({ ctx }: { ctx: CanvasNodeContext }) {
    const quick = useContext(QuickView);
    const userId = useAuthStore(s => s.user?.id);
    const data = read<GeneratorData>(ctx.node);
    const [models, setModels] = useState<DirectVideoModel[]>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const pending = !!data.pendingRunId;
    const audio = useAsset(data.audioId);
    const [audition, setAudition] = useState(false);
    const player = useRef<HTMLAudioElement>(null);
    useEffect(() => {
        const element = player.current;
        if (!element) return;
        const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) element.pause(); });
        observer.observe(element);
        return () => { observer.disconnect(); element.pause(); };
    }, [audio?.url]);
    useEffect(() => {
        const element = player.current;
        if (!audition || !element || !data.seconds || !data.soundtrack) return;
        element.currentTime = data.audioStart ?? 0;
        element.loop = !!data.audioLoop;
        const stop = () => setAudition(false);
        const timer = window.setTimeout(stop, data.seconds * 1000);
        void element.play().catch(stop);
        return () => {
            window.clearTimeout(timer);
            element.pause();
            element.loop = false;
        };
    }, [audition, data.seconds, data.audioStart, data.audioLoop, data.soundtrack, audio?.url]);
    const audioInput = useRef<HTMLInputElement>(null);
    const audioIssue = data.audioId && audio?.status !== "ready" ?
        audio === null ? "音频不存在或已过期，请重新选择。" : audio?.reject_reason || audio?.failure_reason || "音频正在读取或校验中。" : "";
    const review = ctx.getDownstream().find(node => node.type === TYPES.review);
    const patch = (values: Partial<GeneratorData>) => {
        setError("");
        void save<GeneratorData>(ctx, values).catch(e => setError(errorMessage(e)));
    };
    useEffect(() => {
        let active = true;
        const refresh = () => void directVideoModels().then(list => {
            if (active) setModels(list);
        }).catch(e => { if (active) setError(errorMessage(e)); });
        refresh();
        window.addEventListener("yumu:models-changed", refresh);
        window.addEventListener("yumu-routing", refresh);
        return () => {
            active = false;
            window.removeEventListener("yumu:models-changed", refresh);
            window.removeEventListener("yumu-routing", refresh);
        };
    }, [userId]);
    const model = data.directModel ? models?.find(m => m.value === data.directModel) : models?.[0];
    const resolution = data.resolution ?? "";
    const ratio = data.ratio ?? "";
    const range = model?.seconds_by_resolution[resolution] ?? model?.seconds;
    const price = model?.prices[model.unit === "call" ? "call" : resolution];
    const { selection, media, durationMs, issue: mediaIssue } = directMedia(ctx, model);
    const startInvalid = data.soundtrack && audio?.duration_ms && (data.audioStart ?? 0) * 1000 >= audio.duration_ms;
    const issue = (startInvalid ? "音频起点须早于音频结束时间。" : "") || audioIssue || directIssue(ctx) || mediaIssue || (!model ? models && "暂无可用视频模型，请检查模型配置或重新选择。" :
        !model.resolutions.includes(resolution) || !model.ratios.includes(ratio) ? "请选择模型支持的分辨率和比例。" :
        data.seconds != null ? durationIssue(model, resolution, data.seconds) : "");
    const story = data.story;
    const [watch, setWatch] = useState(0);
    const [sending, setSending] = useState(false);
    const [uncertain, setUncertain] = useState<{ id: string; version: number }>();
    useEffect(() => {
        const id = data.storyTask;
        if (!id || sending) return;
        setUncertain(undefined);
        const controller = new AbortController();
        const signal = controller.signal;
        const follow = async () => {
            let result: Story | undefined;
            let problem = "";
            let reviewVersion = 0;
            await api.watchAnalysis(id, task => {
                if (task.status === "review") reviewVersion = task.version;
                if (task.status === "completed" && task.result && "shots" in task.result) result = task.result as unknown as Story;
                else if (task.status === "failed" || task.status === "review") problem = task.message || "分镜未完成，请核对。";
            }, signal);
            if (signal.aborted || read<GeneratorData>(ctx.getNode(ctx.node.id)).storyTask !== id) return;
            if (reviewVersion) {
                setUncertain({ id, version: reviewVersion });
                setError(problem);
                return;
            }
            if (!result && !problem) throw new Error("导演连接已断开，请重新查询。");
            await save<GeneratorData>(ctx, { storyTask: null, ...(result ? { story: result } : {}) }, signal);
            setError(problem);
        };
        void follow().catch(e => { if (!signal.aborted) setError(errorMessage(e)); });
        return () => controller.abort();
    }, [data.storyTask, watch, ctx.node.id, sending]);
    async function draft() {
        if (!model || !data.seconds || !data.brief || !resolution || !ratio) return;
        if (mockMode) return setError("演示模式无法调用导演。");
        setBusy(true);
        setSending(true);
        setError("");
        const taskId = crypto.randomUUID();
        const canvas = ctx.plugin.canvas();
        try {
            await save<GeneratorData>(ctx, { storyTask: taskId });
            await canvas.flush();
            const submission = await startStory({ ...media, previewId: undefined, model, prompt: data.brief, seconds: data.seconds, resolution, ratio },
                { projectId: ctx.getSnapshot().projectId, nodeId: ctx.node.id, taskId }, canvas.signal);
            if (submission.id !== taskId) {
                await save<GeneratorData>(ctx, { storyTask: submission.id });
                await canvas.flush();
            }
        } catch (e) {
            if (e instanceof ApiError && e.status < 500 && !canvas.signal.aborted) patch({ storyTask: null });
            setError(errorMessage(e));
        } finally { setBusy(false); setSending(false); }
    }
    async function generate() {
        setBusy(true);
        setError("");
        try {
            await startDirect(ctx, model);
        } catch (e) {
            if (!(e instanceof ModelExecutionError && e.code === "MODEL_TASK_CANCELLED")) setError(errorMessage(e));
        } finally { setBusy(false); }
    }
    const style = { background: ctx.theme.node.panel, color: ctx.theme.node.text, borderColor: ctx.theme.node.stroke };
    const action = <Button type="button" className={`w-full shrink-0 ${primaryAction}`}
        disabled={busy || (!pending && (!model || !data.brief?.trim() || !data.seconds || (data.directorKind && !story) || !!issue || price == null))}
        onClick={() => void generate()}><Video />{busy ? "正在核对…" : pending ? "核对上次提交" : story ? "按定稿生成视频" : "生成视频"}</Button>;
    return <NodeFrame ctx={ctx} icon={<Video className="size-4" />} label="创作设置">
        <NodeEditor theme={ctx.theme} title="创作设置" locked={busy}>
            <fieldset className="thin-scrollbar grid min-h-0 min-w-0 content-start gap-3 overflow-y-auto overscroll-contain [&_select]:min-w-0 [&_select]:rounded-md [&_select]:border [&_select]:px-2 [&_select]:py-2"
                disabled={busy || pending} data-canvas-no-zoom data-canvas-shortcuts-ignore>
                <div className="flex items-center justify-between">
                    <label className="font-semibold" htmlFor={ctx.node.id + "-brief"}>视频提示词</label>
                    {userId && <PromptPresets key={userId} userId={userId} storage={ctx.storage} brief={data.brief ?? ""} onChange={brief => patch({ brief })} />}
                </div>
                <Textarea id={ctx.node.id + "-brief"} className="min-h-28" placeholder="描述画面、主体动作和镜头变化…" value={data.brief ?? ""} onChange={e => patch({ brief: e.target.value })} />
                <label className="grid gap-1.5">视频模型
                    <select style={style} value={model?.value ?? ""} onChange={e => {
                        const next = models?.find(m => m.value === e.target.value);
                        if (next) patch({ directModel: next.value, resolution: next.resolutions.includes(resolution) ? resolution : next.resolutions[0],
                            ratio: next.ratios.includes(ratio) ? ratio : next.ratios[0] });
                    }}>
                        {!model && <option disabled value="">{models ? "请选择模型" : "正在读取…"}</option>}
                        {models?.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                    </select>
                </label>
                <div className="grid grid-cols-2 gap-3">
                    <label className="grid gap-1.5">分辨率
                        <select style={style} value={resolution} onChange={e => patch({ resolution: e.target.value })}>
                            {!model?.resolutions.includes(resolution) && <option disabled value={resolution}>请选择</option>}
                            {model?.resolutions.map(r => <option key={r} value={r}>{r.toUpperCase()}</option>)}
                        </select>
                    </label>
                    <label className="grid gap-1.5">比例
                        <select style={style} value={ratio} onChange={e => patch({ ratio: e.target.value })}>
                            {!model?.ratios.includes(ratio) && <option disabled value={ratio}>请选择</option>}
                            {model?.ratios.map(r => <option key={r}>{r}</option>)}
                        </select>
                    </label>
                </div>
                <div className="grid min-w-0 gap-1.5">
                    <span>音频（可选）</span>
                    {data.audioId ? <>
                        <div className="flex items-center justify-between gap-2">
                            <span className="truncate">{audio?.filename}</span>
                            <Button type="button" variant="ghost" size="sm" onClick={() => patch({ audioId: null, soundtrack: false, audioLoop: false, audioStart: 0 })}>移除音频</Button>
                        </div>
                        <label className="grid gap-1">音频用途
                            <select style={style} value={data.soundtrack ? "replace" : "reference"}
                                onChange={e => { setAudition(false); patch({ soundtrack: e.target.value === "replace" }); }}>
                                <option value="reference">音频参考 · 交给视频模型</option>
                                <option value="replace">成片原声 · 替换生成音轨</option>
                            </select>
                        </label>
                        {audio?.url && <audio ref={player} controls={!audition} className="w-full" src={audio.url} onPause={() => {
                            if (audition && !player.current?.ended) setAudition(false);
                        }} />}
                        {data.soundtrack && <>
                            <label>起点（秒）
                                <Input type="number" min={0} step="any" value={data.audioStart ?? 0}
                                    onChange={e => { setAudition(false); patch({ audioStart: Number(e.target.value) }); }} />
                            </label>
                            <label className="flex items-center gap-2">
                                <input type="checkbox" checked={!!data.audioLoop} onChange={e => patch({ audioLoop: e.target.checked })} />
                                不足时从头循环，关闭则补静音
                            </label>
                            <Button type="button" variant="ghost" disabled={!audio?.url || !data.seconds || !!startInvalid}
                                onClick={() => setAudition(!audition)}>{audition ? "停止试听" : "按成片时长试听"}</Button>
                            <span>仅保留所选录音，模型生成的口播和配乐会被替换。</span>
                        </>}
                    </> : <div className="flex flex-wrap gap-1">
                        <input type="file" hidden ref={audioInput} accept="audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a" onChange={async e => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            setBusy(true);
                            try {
                                if (!file.type.startsWith("audio/")) throw new Error("请选择音频文件。");
                                const asset = await uploadChecked(file, ctx.plugin.canvas().signal);
                                await save<GeneratorData>(ctx, { audioId: asset.id });
                                setError("");
                            } catch (error) { setError(errorMessage(error)); }
                            finally { setBusy(false); }
                        }} />
                        <Button type="button" size="sm" variant="ghost" onClick={() => audioInput.current?.click()}>上传音频</Button>
                        <AssetPicker kind="audio" onPick={a => patch({ audioId: a.id })} />
                    </div>}
                </div>
                <label className="grid gap-1.5">素材用途
                    <select style={style} value={data.inputMode ?? "auto"} onChange={e => patch({ inputMode: e.target.value as GeneratorData["inputMode"] })}>
                        {Object.entries(modes).map(([key, name]) => <option key={key} value={key}>{key === "auto" ? name + " · " + modes[selection] : name}</option>)}
                    </select>
                </label>
                {selection === "frames" && <span>图片 1 为首帧，图片 2 为尾帧。可在商品图片中调整顺序。</span>}
                {selection === "reference" && <span>参考图片 {media.images.length} 张 · 视频 {media.videos.length} 条 · 音频 {media.audios.length} 条</span>}
                <label className="grid gap-1.5">成片时长（秒）
                    <Input type="number" min={range?.[0] ?? 1} max={range?.[1]} step={1} placeholder={range ? `${range[0]}～${range[1]} 秒` : "输入时长"}
                        value={data.seconds ?? ""} onChange={e => patch({ seconds: e.target.value ? Number(e.target.value) : undefined })} />
                </label>
                {!!durationMs && <Button type="button" variant="ghost" onClick={() => patch({ seconds: Math.ceil(durationMs / 1000) })}>
                    跟随参考视频（{Math.ceil(durationMs / 1000)} 秒）
                </Button>}
                {price != null && <span className="text-muted-foreground">单价 {formatFen(price)} / {model?.unit === "second" ? "秒" : "次"} · 确认前查看本次报价</span>}
                {issue && !pending && <p role="alert">{issue}</p>}
                {!data.directorKind ? <>
                    <Button variant="ghost" type="button" onClick={() => patch({ directorKind: "original" })}><Bot />原创导演</Button>
                    <Button variant="ghost" type="button" onClick={() => patch({ directorKind: "remix" })}><Bot />复刻导演 · 按目标时长重编</Button>
                    {review && !data.audioId && <Button variant="ghost" type="button" onClick={() => patch({ useDirector: true })}><Bot />原片分段复刻</Button>}
                </> : <>
                    <strong>{data.directorKind === "remix" ? "复刻导演" : "原创导演"}</strong>
                    {data.directorKind === "remix" && durationMs && data.seconds && durationMs !== data.seconds * 1000 ?
                        <p>原片 {durationMs / 1000} 秒，成片 {data.seconds} 秒。将重排动作和口播，不保留完整原片音轨，请核对声音方案。</p> : null}
                    {story?.source_scenes && <details>
                        <summary className="cursor-pointer">查看原片镜头</summary>
                        {story.source_scenes.map((s, i) => <p key={i}>{s.start_ms / 1000}～{s.end_ms / 1000} 秒 · {s.summary}</p>)}
                    </details>}
                    {data.storyTask ? <Button type="button" variant="ghost" onClick={() => setWatch(n => n + 1)}>重新查询导演进度</Button> :
                        <Button type="button" variant="outline" disabled={!model || !data.seconds || !data.brief?.trim() || !!issue}
                            onClick={() => void draft()}>{story ? "按当前要求重新分镜" : "生成分镜"}</Button>}
                    {uncertain && uncertain.id === data.storyTask && <Button type="button" variant="outline" onClick={async () => {
                        setBusy(true);
                        try {
                            await api.resumeAnalysis(uncertain.id, uncertain.version);
                            setError("");
                            setWatch(n => n + 1);
                        } catch (e) { setError(errorMessage(e)); }
                        finally { setBusy(false); }
                    }}>回执不明，确认消耗导演额度重做</Button>}
                    {story?.shots.map((shot, i) => <label key={i} className="grid gap-1">
                        镜头 {i + 1} · {shot.start_ms / 1000}～{shot.end_ms / 1000} 秒
                        <Textarea value={shot.direction} disabled={!!data.storyTask} onChange={e => patch({ story: {
                            ...story, edited: true, shots: story.shots.map((row, j) => j === i ? { ...row, direction: e.target.value } : row),
                        } })} />
                    </label>)}
                    {story?.edited && <Button type="button" variant="outline" onClick={async () => {
                        setBusy(true);
                        try { patch({ story: await reviseStory(story, ctx.plugin.canvas().signal) }); }
                        catch (e) { setError(errorMessage(e)); }
                        finally { setBusy(false); }
                    }}>确认修改并更新预览</Button>}
                    <Button type="button" variant="ghost" onClick={() => patch({ directorKind: null, story: null, storyTask: null })}>
                        {story || data.storyTask ? "放弃分镜并恢复直接生成" : "返回直接生成"}
                    </Button>
                </>}
            </fieldset>
        </NodeEditor>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!pending && !issue && (!data.brief?.trim() || !data.seconds) && <p className="text-muted-foreground">填写视频提示词和成片时长即可查看报价。</p>}
        {pending && !busy && <p role="status">上次提交结果待确认，请按原任务编号查询。</p>}
        {quick ? quick(action) : action}
    </NodeFrame>;
}
