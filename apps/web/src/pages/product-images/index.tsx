import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ImagePlus, LoaderCircle, Sparkles, X } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { ModelExecutionError, type ModelTask } from "@infinite-canvas/shared/model-http";
import { mockMode, relayRequest, useAuthStore, useSiteStore, useWalletStore } from "@infinite-canvas/yumu-client";
import { studioCall } from "@infinite-canvas/yumu-client/adapters/models";
import { models } from "@workbench/services/api/models/runtime";
import { storage } from "@workbench/services/storage/runtime";
import { loadChannelConfig, useConfigStore } from "@workbench/stores/use-config-store";
import { Results, usePreview, type ImageBusy } from "./results";

const scenes = {
    封面图: "Shopee 封面优先展示商品、品名和核心卖点，左下角为活动标签留白。",
    副图: "讲清一个功能或使用场景，展示实物细节。",
    详情图: "从上到下展示卖点、细节和参数，适合手机阅读。",
};
type Scene = keyof typeof scenes;
type Source = { file: File; storageKey: string };
const accept = "image/png,image/jpeg,image/webp";
const imageLimit = 10;
const source = (file: File): Source => ({ file, storageKey: "product-input:" + crypto.randomUUID() });

function Thumb({ item, title, remove }: { item: Source; title: string; remove: () => void }) {
    const url = usePreview(item.file);
    return <div className="relative size-24 overflow-hidden rounded-xl border">
        {url && <img src={url} className="size-full object-contain" alt={title} />}
        <span className="absolute bottom-0 left-0 bg-background/90 px-2 text-xs">{title}</span>
        <Button type="button" size="icon-sm" variant="secondary" className="absolute top-0 right-0" aria-label={"移除" + title} onClick={remove}><X /></Button>
    </div>;
}

export default function ProductImages() {
    const owner = useAuthStore(s => s.user?.id);
    const { key, search } = useLocation();
    const linkedTask = new URLSearchParams(search).get("taskId");
    const [scene, setScene] = useState<Scene>("封面图");
    const [ratio, setRatio] = useState("1:1");
    const [language, setLanguage] = useState("英文");
    const [product, setProduct] = useState("");
    const [brief, setBrief] = useState("");
    const [photos, setPhotos] = useState<Source[]>([]);
    const [logo, setLogo] = useState<Source>();
    const [selectionError, setSelectionError] = useState("");
    const [busy, setBusy] = useState<ImageBusy>("");
    const [error, setError] = useState("");
    const [submitted, setSubmitted] = useState<{ key: string; id: string }>();
    const [recovered, setRecovered] = useState<string>();
    const taskId = submitted?.key === key ? submitted.id : linkedTask ?? recovered;
    const [unresolved, setUnresolved] = useState(true);
    const [notice, setNotice] = useState("");
    const pendingKey = "product-submission:" + owner;
    const uploaded = useRef(new Set<string>());
    const running = useRef<AbortController | null>(null);
    const results = useRef<HTMLDivElement>(null);
    const ready = useConfigStore(() => !!studioCall("image") && !!studioCall("text"));

    useEffect(() => {
        if (linkedTask !== null) results.current?.scrollIntoView({ block: "start" });
    }, [key, linkedTask]);

    function selectFiles(files: File[], isLogo = false) {
        if (!files.length) return;
        const count = photos.length + (isLogo ? 1 : files.length + Number(!!logo));
        if (count > imageLimit || files.some(file => !accept.split(",").includes(file.type))) {
            setSelectionError(count > imageLimit
                ? `含 Logo 最多 ${imageLimit} 张，本次未添加，请减少图片后重选。`
                : "请选择 JPG、PNG 或 WebP 图片，本次未添加。");
            return;
        }
        setSelectionError("");
        if (isLogo) setLogo(source(files[0]));
        else setPhotos([...photos, ...files.map(source)]);
    }

    const resolve = useCallback(async (signal: AbortSignal, navigationKey?: string) => {
        try {
            const id = await storage.state.getItem<string>(pendingKey);
            signal.throwIfAborted();
            if (id) {
                const task = await relayRequest<ModelTask | null>("/product-images/" + encodeURIComponent(id) + "/resolve", {}, "POST", signal);
                signal.throwIfAborted();
                await storage.state.removeItem(pendingKey);
                if (signal.aborted) return;
                if (task) {
                    if (navigationKey) setSubmitted({ key: navigationKey, id: task.taskId });
                    else setRecovered(task.taskId);
                    setError("");
                    void useSiteStore.getState().refresh();
                }
                setNotice(task ? "已恢复原任务，请查看作图记录。" : "原任务未建单，编号已关闭。可重新报价。");
                void useWalletStore.getState().refresh();
            }
            if (!signal.aborted) setUnresolved(false);
        } catch {
            if (!signal.aborted) {
                setUnresolved(true);
                setNotice("暂时无法核实提交状态，可继续编辑，核实前请勿重复提交。");
            }
        }
    }, [pendingKey]);

    useEffect(() => {
        const controller = new AbortController();
        setUnresolved(true);
        void resolve(controller.signal);
        return () => { controller.abort(); running.current?.abort(); };
    }, [resolve]);

    async function retryResolve() {
        if (running.current) return;
        running.current = new AbortController();
        setBusy("正在核实原任务…");
        await resolve(running.current.signal, key);
        running.current = null;
        setBusy("");
    }

    async function run(trigger: HTMLButtonElement) {
        if (running.current || unresolved || !photos.length || photos.length + Number(!!logo) > imageLimit) return;
        const controller = new AbortController();
        const { signal } = controller;
        running.current = controller;
        setError("");
        setNotice("");
        setBusy("正在获取图片报价…");
        const id = crypto.randomUUID();
        let saved = false;
        let accepted = false;
        const inputs = logo ? [...photos, logo] : photos;
        const images = inputs.map(({ storageKey }) => ({ storageKey }));
        const references = logo ? `前${photos.length}张为商品图，最后一张是店铺 Logo，原样放左上角。`
            : scene === "封面图" && photos.length > 1 ? "首图是主商品。仅当末张明确为独立店铺标识时才用作左上角 Logo，其余图片用于核对商品。"
            : "所有参考图都是商品图，不添加店铺 Logo。";
        const format = `制作一张 ${ratio} ${scene}。` + (language === "无文案" ? "不添加任何营销文字或标题。" : `图中文字使用${language}。`);
        const briefPrompt = [
            format, references, product.trim() && "商品名称或型号为" + product.trim(),
            brief.trim() && "用户要求与已确认卖点\n" + brief.trim(),
        ].filter(Boolean).join("\n\n");
        try {
            await loadChannelConfig();
            signal.throwIfAborted();
            const call = studioCall("image");
            if (!call || !studioCall("text")) throw new Error("商品图服务暂不可用，请联系管理员核对作图配置。");
            function progress(task: ModelTask) {
                if (signal.aborted || task.status !== "running") return;
                const stage = task.stage ?? "analysis";
                setBusy(value => typeof value !== "string" && value.stage === stage && value.updatedAt === task.updatedAt
                    ? value : { stage, updatedAt: task.updatedAt, photo: photos[0].file });
            }
            const options = {
                taskId: id, target: { page: "image" as const, recordId: id }, signal,
                async beforeSubmit() {
                    setBusy("正在上传商品素材…");
                    results.current?.scrollIntoView({ block: "start" });
                    for (const { storageKey, file } of inputs) {
                        signal.throwIfAborted();
                        if (uploaded.current.has(storageKey)) continue;
                        await storage.images.setItem(storageKey, file);
                        uploaded.current.add(storageKey);
                    }
                    signal.throwIfAborted();
                    await storage.state.setItem(pendingKey, id);
                    saved = true;
                    signal.throwIfAborted();
                    setBusy("正在提交任务…");
                    await relayRequest("/product-images/" + id + "/prepare", images.map(image => image.storageKey), "POST", signal);
                },
                onTaskProgress: progress,
                onTaskSubmission(receipt: Promise<ModelTask>) {
                    void receipt.then(task => {
                        if (signal.aborted || task?.taskId !== id || task.target?.page !== "image" || task.target.recordId !== id) return;
                        accepted = true;
                        setSubmitted({ key, id });
                        progress(task);
                    }, () => {});
                },
            };
            await models.generateImages({ call, images, options: { count: 1, ratio, scene }, prompt: briefPrompt }, options);
            if (!signal.aborted) results.current?.scrollIntoView({ block: "start" });
        } catch (cause) {
            if (cause instanceof ModelExecutionError && cause.code === "MODEL_TASK_CANCELLED") {
                // 报价时整个表单被禁用，等按钮恢复后再还原键盘焦点。
                requestAnimationFrame(() => { if (!signal.aborted) trigger.focus({ preventScroll: true }); });
            } else if (!signal.aborted) {
                setError(cause instanceof Error ? cause.message : "请求失败，请先刷新作图记录核对状态。");
            }
        } finally {
            if (saved && !signal.aborted) {
                if (accepted) {
                    void useSiteStore.getState().refresh();
                    try { await storage.state.removeItem(pendingKey); }
                    catch { setUnresolved(true); setNotice("任务已建立，请核实本地记录。"); }
                } else {
                    setBusy("正在核实原任务…");
                    await resolve(signal, key);
                }
            }
            running.current = null;
            if (!signal.aborted) setBusy("");
        }
    }

    return <div className="mx-auto max-w-6xl px-4 py-5 sm:px-8 sm:py-8">
        <h1 className="mb-6 text-2xl font-semibold">电商作图</h1>
        <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-12">
            <fieldset disabled={!!busy} className="min-w-0 space-y-5">
                <div>
                    <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
                        {(Object.keys(scenes) as Scene[]).map(name => <Button variant="ghost" key={name} aria-pressed={scene === name}
                            className="h-11 aria-pressed:bg-background aria-pressed:text-brand-ink aria-pressed:shadow-xs"
                            onClick={() => { if (scene !== name) { setScene(name); setRatio(name === "详情图" ? "3:4" : "1:1"); } }}>{name}</Button>)}
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">{scenes[scene]}</p>
                </div>
                <div className="space-y-2">
                    <h2 className="text-sm font-medium">商品实拍图</h2>
                    <div className="flex flex-wrap gap-2">
                        {photos.map((item, i) => <Thumb key={item.storageKey} item={item} title={i ? "参考 " + (i + 1) : "主商品"}
                            remove={() => { setPhotos(photos.filter(p => p !== item)); setSelectionError(""); }} />)}
                        <label className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-sm hover:bg-accent focus-within:ring-2 focus-within:ring-ring ${photos.length ? "size-24" : "h-36 w-full"}`}>
                            <ImagePlus className="size-6 text-brand-ink" />{photos.length ? "添加图片" : "选择商品图，可多选"}
                            <input type="file" className="sr-only" accept={accept} multiple onChange={e => {
                                selectFiles(Array.from(e.target.files ?? []));
                                e.target.value = "";
                            }} />
                        </label>
                        {logo && <Thumb item={logo} title="店铺标识" remove={() => { setLogo(undefined); setSelectionError(""); }} />}
                    </div>
                    {selectionError && <p role="alert" className="text-sm text-destructive">{selectionError}</p>}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        首张决定商品外观，支持 JPG、PNG、WebP。含 Logo 已选 {photos.length + Number(!!logo)}/{imageLimit} 张。
                        <label className="cursor-pointer rounded-md py-2 text-brand-ink focus-within:ring-2 focus-within:ring-ring">
                            {logo ? "更换" : "添加"}店铺 Logo
                            <input type="file" className="sr-only" accept={accept} onChange={e => {
                                selectFiles(Array.from(e.target.files ?? []), true);
                                e.target.value = "";
                            }} />
                        </label>
                    </div>
                </div>
                <label className="grid gap-2 text-sm font-medium">商品名称或型号
                    <Input value={product} placeholder="选填，例如无线游戏鼠标" onChange={e => setProduct(e.target.value)} />
                </label>
                <div className="grid grid-cols-2 gap-3 text-sm font-medium">
                    <label className="grid gap-2">图片语言
                        <select className="h-10 rounded-md border bg-background px-3" value={language} onChange={e => setLanguage(e.target.value)}>
                            {["英文", "简体中文", "马来语", "菲律宾语", "泰语", "印尼语", "越南语", "无文案"].map(value => <option key={value}>{value}</option>)}
                        </select>
                    </label>
                    <label className="grid gap-2">画幅
                        <select className="h-10 rounded-md border bg-background px-3" value={ratio} onChange={e => setRatio(e.target.value)}>
                            {["1:1", "3:4", "9:16"].map(value => <option key={value}>{value}</option>)}
                        </select>
                    </label>
                </div>
                <label className="grid gap-2 text-sm font-medium">卖点与设计要求
                    <Textarea rows={3} value={brief} onChange={e => setBrief(e.target.value)}
                        placeholder="选填，例如突出 PAW3311，保留鼠标颜色，使用白底，去掉旧边框" />
                </label>
                <div className="space-y-3">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                        {mockMode ? "演示模式不调用真实模型。" : !ready ? "商品图服务暂不可用，请联系管理员核对作图配置。"
                            : "每次生成一张图片，确认价格后开始制作。"}
                    </p>
                    <Button className="h-11 w-full bg-brand text-on-brand hover:bg-brand/90" disabled={unresolved || !photos.length || !ready}
                        onClick={e => void run(e.currentTarget)}>
                        {busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
                        {busy ? "制作中…" : "生成" + scene}
                    </Button>
                    {notice && <p role="status" className="text-sm">{notice}</p>}
                    {unresolved && notice && <Button variant="outline" onClick={() => void retryResolve()}>核实原任务</Button>}
                    {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
                </div>
            </fieldset>
            <div ref={results} className="min-w-0"><Results key={`${owner}:${key}:${taskId}`} taskId={taskId} busy={busy} /></div>
        </div>
    </div>;
}
