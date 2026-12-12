import { Check, RefreshCw, Settings2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { api } from "@infinite-canvas/yumu-client";
import { errorMessage } from "../lib/node-data";
import { Spinner } from "./asset-picker";

type OnChannelSaved = (model: string, changed: boolean) => void;

export function DirectorSettings({ disabled, onSaved }: { disabled?: boolean; onSaved?: OnChannelSaved }) {
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    return (
        <Dialog open={open} onOpenChange={(value) => { if (!saving) setOpen(value); }}>
            <DialogTrigger asChild>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="导演设置" title="导演设置" disabled={disabled}>
                    <Settings2 className="size-4" />
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl sm:max-w-lg"
                data-canvas-no-zoom data-canvas-shortcuts-ignore
                onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                <header className="space-y-1.5 pr-6">
                    <DialogTitle>导演设置</DialogTitle>
                    <DialogDescription>用于当前账号的导演对话、分镜和审核。Wan3 渠道保持不变。</DialogDescription>
                </header>
                {open && <ChannelForm saving={saving} setSaving={setSaving} close={() => setOpen(false)} onSaved={onSaved} />}
            </DialogContent>
        </Dialog>
    );
}

function ChannelForm({ close, onSaved, saving, setSaving }: {
    close: () => void;
    onSaved?: OnChannelSaved;
    saving: boolean;
    setSaving: (value: boolean) => void;
}) {
    const [saved, setSaved] = useState<ModelChannel>();
    const [endpoint, setEndpoint] = useState("");
    const [key, setKey] = useState("");
    const [model, setModel] = useState("");
    const [models, setModels] = useState<string[]>();
    const [listing, setListing] = useState(false);
    const [reset, setReset] = useState(false);
    const [error, setError] = useState("");
    const current = useRef<AbortController | null>(null);
    const modelId = useId();
    const group = saved?.groups[0];
    const currentModel = group?.models[0]?.name;
    const endpointInput = endpoint.trim();
    const url = URL.canParse(endpointInput) ? new URL(endpointInput) : null;
    const baseUrl = url?.protocol === "https:" && !url.username && !url.password && !/[?#\\]/.test(endpointInput)
        ? url.origin + url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models)$/, "").replace(/\/+$/, "")
        : "";
    const hasPersonalKey = group?.hasApiKey;
    const reuse = hasPersonalKey && baseUrl === saved?.baseUrl;
    const ready = !!baseUrl && (!!key.trim() || reuse);

    useEffect(() => {
        let active = true;
        void api.directorChannel.load().then((channels) => {
            if (!active) return;
            const channel = channels?.[0];
            if (!channel) {
                setError("演示模式没有接入导演服务。");
                return;
            }
            setSaved(channel);
            const personal = channel.groups[0];
            if (personal?.hasApiKey) {
                setEndpoint(channel.baseUrl);
                setModel(personal.models[0]?.name ?? "");
            }
        }, (cause) => { if (active) setError(errorMessage(cause)); });
        return () => { active = false; current.current?.abort(); };
    }, []);

    function clearList() {
        current.current?.abort();
        setListing(false);
        setModels(undefined);
        setError("");
    }

    async function fetchModels(secret: string) {
        if (!saved || !group || !baseUrl || (!secret.trim() && !reuse)) return;
        clearList();
        const request = new AbortController();
        current.current = request;
        setListing(true);
        try {
            const names = await api.directorChannel.listModels(
                { ...saved, baseUrl }, { ...group, apiKey: secret.trim() }, "openai", request.signal,
            );
            if (request.signal.aborted) return;
            setModels(names);
            if (names.length === 1) setModel((value) => value.trim() ? value : names[0]);
        } catch (cause) {
            if (!request.signal.aborted) setError(errorMessage(cause));
        } finally {
            if (!request.signal.aborted) setListing(false);
        }
    }

    async function save() {
        if (!saved || !group || saving || (!reset && (!ready || !model.trim()))) return;
        setSaving(true);
        clearList();
        try {
            const [channel] = await api.directorChannel.save(reset ? [] : [{
                ...saved, baseUrl,
                groups: [{ ...group, apiKey: key.trim(), models: [{ name: model.trim(), capability: "text" }] }],
            }]);
            const next = channel.groups[0].models[0].name;
            onSaved?.(next, reset || !reuse || !!key.trim() || next !== currentModel);
            close();
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setSaving(false);
        }
    }

    if (!saved) return error ? <p role="alert" className="text-sm text-destructive">{error}</p>
        : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />正在读取导演设置…</p>;
    const search = model.trim().toLowerCase();
    const matches = model === currentModel || models?.includes(model) ? models
        : models?.filter((name) => name.toLowerCase().includes(search));
    return (
        <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-y py-3 text-sm">
                <span className="text-muted-foreground">{hasPersonalKey ? "当前个人模型" : "当前平台默认模型"}</span>
                <span className="min-w-0 font-medium break-all">{currentModel}</span>
            </div>
            {reset ? (
                <p className="text-sm">确定清除当前账号的个人密钥和端点，恢复平台默认导演？已提交的任务仍沿用原配置。</p>
            ) : (
                <fieldset className="space-y-4" disabled={saving}>
                    <label className="block space-y-1.5 text-sm font-medium">
                        <span>API 端点</span>
                        <Input type="url" autoComplete="off" spellCheck={false} placeholder="https://api.example.com/v1" value={endpoint}
                            onChange={(event) => {
                                clearList();
                                setEndpoint(event.target.value);
                                setKey("");
                                setModel("");
                            }} />
                    </label>
                    <p className="-mt-2 text-xs leading-relaxed text-muted-foreground">
                        {endpoint.trim() && !baseUrl ? "请填写公网 HTTPS 端点，不含账号、查询参数或片段。" : "填写兼容 OpenAI 的公网 HTTPS 基础地址，包含版本路径。"}
                    </p>
                    <label className="block space-y-1.5 text-sm font-medium">
                        <span>API Key</span>
                        <Input type="password" autoComplete="new-password" value={key} spellCheck={false}
                            placeholder={reuse ? "已加密保存，留空沿用" : "输入此端点的 API Key"}
                            onChange={(event) => { clearList(); setKey(event.target.value); }}
                            onPaste={(event) => {
                                const value = event.clipboardData.getData("text").trim();
                                if (!value) return;
                                event.preventDefault();
                                setKey(value);
                                if (baseUrl) void fetchModels(value);
                                else clearList();
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "Enter" && !event.nativeEvent.isComposing && ready && !listing) {
                                    event.preventDefault();
                                    void fetchModels(key);
                                }
                            }} />
                    </label>
                    <p className="-mt-2 text-xs text-muted-foreground">粘贴密钥或按 Enter 获取模型。保存后，密钥由悦目助手后端加密存储。</p>
                    <div className="flex items-center justify-between gap-2">
                        <label htmlFor={modelId} className="text-sm font-medium">导演模型</label>
                        <Button type="button" size="xs" variant="ghost" disabled={!ready || listing} onClick={() => void fetchModels(key)}>
                            {listing ? <Spinner /> : <RefreshCw />}获取模型
                        </Button>
                    </div>
                    <Input id={modelId} className="-mt-2" value={model} placeholder="搜索模型或手动填写模型 ID" spellCheck={false}
                        onChange={(event) => setModel(event.target.value)} />
                    {listing && <p role="status" className="-mt-2 text-xs text-muted-foreground">正在获取模型列表…</p>}
                    {models && (
                        <div className="-mt-2 max-h-36 overflow-y-auto rounded-lg border p-1" role="group" aria-label="可选模型">
                            {matches?.length ? matches.map((name) => (
                                <button key={name} type="button" aria-pressed={model === name} onClick={() => setModel(name)}
                                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm break-all hover:bg-accent aria-pressed:bg-accent">
                                    {name}{model === name && <Check className="size-4 shrink-0" />}
                                </button>
                            )) : <p className="px-2 py-1.5 text-xs text-muted-foreground">没有匹配的模型，可手动填写模型 ID。</p>}
                        </div>
                    )}
                    <p className="-mt-2 text-xs leading-relaxed text-muted-foreground">请选择支持视频、图片输入和 JSON 输出的模型。导演调用时，该服务会收到创作要求、商品图和无声视频的临时链接，请只使用信任的渠道。</p>
                </fieldset>
            )}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <footer className="flex items-center justify-end gap-2 border-t pt-4">
                {hasPersonalKey && !reset && <Button variant="ghost" className="mr-auto" size="sm" disabled={saving} onClick={() => { clearList(); setReset(true); }}>恢复默认</Button>}
                <Button variant="ghost" size="sm" disabled={saving} onClick={() => reset ? setReset(false) : close()}>取消</Button>
                <Button size="sm" disabled={saving || (!reset && (!ready || !model.trim() || listing))} onClick={() => void save()}>
                    {saving ? <><Spinner />正在保存…</> : reset ? "确认恢复" : "保存设置"}
                </Button>
            </footer>
        </>
    );
}
