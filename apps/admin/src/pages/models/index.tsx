import { useState } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { admin, type ModelInfo, type ModelSave, type VideoMode } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";
import { GenerationDialog } from "./components/generation-dialog";

const toSave = ({ api_key_masked: _masked, default_endpoint: _endpoint, default_model: _model, video_models: _models, ...model }: ModelInfo): ModelSave => model;
type Connection = Partial<Pick<ModelSave, "endpoint" | "model" | "api_key" | "video_mode">> & { candidates?: string[] };
const modes = { happywan: "HappyWan 全片生成", wan3: "Wan3 智能分段" };

export default function ModelsPage() {
    const { data, failed, reload } = useAdminList(admin.listModels);
    const { data: prices } = useAdminList(admin.listPrices);
    const [drafts, setDrafts] = useState<Record<string, Connection>>({});
    const [settings, setSettings] = useState<"limits" | "channels">();
    const [model, setModel] = useState<ModelSave | null>(null);
    const [editModels, setEditModels] = useState<string[]>();
    const { busy, run } = useAdminAction();
    const valid = Boolean(model?.name.trim() && model.provider.trim() && model.model.trim());
    const patch = (value: Partial<ModelSave>) => setModel((current) => current && { ...current, ...value });
    const change = (id: string, values: Connection) => setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...values } }));
    const connections = (data ?? []).map((item) => {
        const draft = drafts[item.id];
        const endpoint = draft?.endpoint ?? item.endpoint ?? "";
        const modelId = draft?.model ?? item.model;
        const key = draft?.api_key ?? "";
        const moved = endpoint.trim().replace(/\/+$/, "") !== item.endpoint;
        const mode = draft?.video_mode ?? item.video_mode;
        const candidates = draft?.candidates?.filter((id) => !mode || (mode === "happywan" ? /^happywan/i : /^wan-?3/i).test(id));
        const dirty = moved || mode !== item.video_mode || modelId.trim() !== item.model || !!key.trim();
        const priced = prices?.filter((price) => price.model_id === modelId.trim()).map((price) => price.resolution);
        return { item, endpoint, modelId, key, moved, dirty, mode, candidates, priced };
    });
    const video = connections.find(({ item }) => item.id === "wan");
    const changes = connections.filter((row) => row.dirty);
    const editingDirector = admin.generation && model?.id === "glm";
    const directorDirty = changes.some(({ item }) => item.id === "glm");
    const canSave = changes.length > 0 && changes.every(({ endpoint, modelId, moved, key }) =>
        endpoint.trim() && modelId.trim() && (!moved || key.trim()));
    return (
        <AdminPage title="模型管理" description="配置视频生成使用的模型、渠道与接单规则。"
            actions={admin.generation && <>
                <Button variant="outline" onClick={() => setSettings("limits")}>接单限制</Button>
                <Button variant="outline" onClick={() => setSettings("channels")}>余额与重做费用</Button>
            </>}>
            {settings && admin.generation && <GenerationDialog mode={settings} api={admin.generation} onClose={() => setSettings(undefined)} />}
            <ListState data={data} failed={failed} onRetry={reload}>
                {admin.generation && data && (
                    <Panel className="space-y-4 p-4 sm:p-5">
                        <div>
                            <h2 className="font-medium">模型端点与密钥</h2>
                            <p className="mt-1 text-sm text-muted-foreground">填写含版本路径的公网 HTTPS 基础地址。模型服务会收到创作素材，请只使用可信端点。</p>
                        </div>
                        {video && <fieldset disabled={busy} aria-label="视频生成模式" className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-b pb-4">
                            <span className="text-sm font-medium">视频生成模式</span>
                            <div className="flex flex-wrap gap-2">
                                {(Object.keys(modes) as VideoMode[]).map((value) => (
                                    <Button key={value} type="button" size="sm" aria-pressed={video.mode === value}
                                        variant={video.mode === value ? "default" : "outline"}
                                        onClick={() => video.mode !== value && change("wan", { video_mode: value, model: video.item.video_models?.[value] })}>
                                        {modes[value]}
                                    </Button>
                                ))}
                            </div>
                            <p className="text-xs text-muted-foreground">{video.mode === "happywan" ? "2～45 秒，整片生成" : "2 秒至不足 45 秒，自动分段"} · 共用视频端点和密钥</p>
                        </fieldset>}
                        <div className="grid grid-cols-1 gap-y-4 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                            {connections.map(({ item, endpoint, modelId, key, moved, mode, candidates, priced }) => (
                                <fieldset key={item.id} disabled={busy} className="min-w-0 space-y-4 pb-4 last:pb-0 lg:pb-0 lg:first:pr-5 lg:last:pl-5">
                                    <div className="flex items-center justify-between gap-2">
                                        <h3 className="text-sm font-medium">{item.id === "glm" ? "导演大模型" : "视频生成模型"}</h3>
                                        <Button size="sm" variant="ghost"
                                            onClick={() => change(item.id, { endpoint: item.default_endpoint, model: item.default_model, video_mode: mode ? "happywan" : null, api_key: "", candidates: undefined })}>恢复默认</Button>
                                    </div>
                                    <Field label="服务端点" htmlFor={`endpoint-${item.id}`}
                                        hint={item.id === "glm" ? "自动追加 /chat/completions，需支持多模态和 JSON 回复。" : "自动追加 /videos，使用 SavorHeart 视频协议。"}>
                                        <Input id={`endpoint-${item.id}`} type="url" autoComplete="off" spellCheck={false} placeholder={item.default_endpoint}
                                            value={endpoint} onChange={(event) => change(item.id, { endpoint: event.target.value, api_key: "", candidates: undefined })} />
                                    </Field>
                                    <Field label="API Key" htmlFor={`key-${item.id}`}
                                        hint={moved ? "端点已更改，请重新填写对应密钥。" : item.api_key_masked ? `已配置 ${item.api_key_masked}，留空保留原值。` : "未配置"}>
                                        <Input id={`key-${item.id}`} type="password" autoComplete="new-password" placeholder="输入对应端点的密钥"
                                            value={key} onChange={(event) => change(item.id, { api_key: event.target.value, candidates: undefined })} />
                                    </Field>
                                    <Field label="模型 ID" htmlFor={`model-${item.id}`} hint={candidates ? candidates.length ? "选择下方模型或手动填写，保存配置后生效。" : "没有匹配的模型，可手动填写完整 ID。" : undefined}>
                                        <div className="flex gap-2">
                                            <Input id={`model-${item.id}`} spellCheck={false} placeholder={item.default_model} value={modelId}
                                                onChange={(event) => change(item.id, { model: event.target.value })} />
                                            <Button variant="outline" disabled={!endpoint.trim() || (!key.trim() && (moved || !item.api_key_masked))}
                                                onClick={() => void run(async () => {
                                                    change(item.id, { candidates: undefined });
                                                    const ids = await admin.discoverModels({ id: item.id, endpoint: endpoint.trim(), api_key: key.trim() || undefined });
                                                    change(item.id, { candidates: ids });
                                                }, "已获取模型列表")}>{item.id === "glm" ? "获取模型列表" : "获取模型"}</Button>
                                        </div>
                                        {candidates && modelId.trim() && !candidates.includes(modelId.trim()) && (
                                            <p role="status" className="text-xs text-muted-foreground">渠道列表中没有当前 ID，请核对模型名称和令牌权限。</p>
                                        )}
                                        {!!candidates?.length && <ModelChoices key={item.id + mode} ids={candidates} onPick={(model) => change(item.id, { model })} />}
                                    </Field>
                                    {mode && priced && modelId.trim() && <div className="flex flex-wrap justify-between gap-2 text-xs">
                                        <span className="text-muted-foreground">{priced.length ? `已定价 · ${priced.join(" / ")}` : "未定价 · 仅可预览提示词"}</span>
                                        <Link className="underline underline-offset-4" to={`/prices?model=${encodeURIComponent(modelId.trim())}`}>价格管理</Link>
                                    </div>}
                                </fieldset>
                            ))}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                            <p className="text-xs text-muted-foreground">个人导演设置优先。补齐密钥后，等待配置的任务会自动继续，可能产生费用。</p>
                            <Button disabled={busy || !canSave} onClick={() => {
                                const updates = changes.map(({ item, endpoint, modelId, key, mode }) => ({
                                    ...toSave(item), video_mode: mode, endpoint: endpoint.trim(), model: modelId.trim(), api_key: key.trim() || undefined,
                                    name: item.id === "glm" && item.name === item.model ? modelId.trim() : item.name,
                                }));
                                void run(() => admin.saveModels(updates), "模型端点与密钥已保存", () => { setDrafts({}); reload(); });
                            }}>保存配置</Button>
                        </div>
                    </Panel>
                )}
                <div className="mt-4 grid w-full min-w-0 gap-4 xl:grid-cols-2">
                    {data?.map((item) => (
                        <Panel key={item.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                            <div className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
                                <div className="flex items-center gap-2">
                                    <p className="font-medium">{item.video_mode ? modes[item.video_mode] : item.name}</p>
                                    {item.enabled ? <Badge variant="secondary">已启用</Badge> : <Badge variant="outline">已停用</Badge>}
                                </div>
                                <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{item.endpoint !== item.default_endpoint ? "自定义端点" : item.provider} · {item.model}</p>
                                {item.note ? <p className="mt-1 text-sm text-muted-foreground">{item.note}</p> : null}
                                {!admin.generation && <p className="mt-2 font-mono text-xs text-muted-foreground">密钥 {item.api_key_masked ?? "未配置"}</p>}
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                                <Switch
                                    aria-label={`启用 ${item.name}`}
                                    checked={item.enabled}
                                    disabled={busy}
                                    onCheckedChange={(enabled) => void run(() => admin.saveModels([{ ...toSave(item), enabled }]), enabled ? "已启用模型" : "已停用模型", reload)}
                                />
                                <Button variant="outline" size="sm" onClick={() => {
                                    setEditModels(undefined);
                                    if (item.id === "glm" && !directorDirty) change("glm", { model: undefined });
                                    setModel(toSave(item));
                                }}>编辑</Button>
                            </div>
                        </Panel>
                    ))}
                </div>
            </ListState>
            <Dialog open={model !== null} onOpenChange={(open) => { if (!open) setModel(null); }}>
                <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>编辑模型渠道</DialogTitle>
                        <DialogDescription>{!admin.generation ? "密钥留空表示保持原值。" : model?.id === "glm"
                            ? "使用已保存的导演端点和密钥获取模型，选择后点击保存，对平台新请求生效。"
                            : "可修改名称和说明。端点、模型 ID 和密钥请在页面顶部配置。"}</DialogDescription>
                    </DialogHeader>
                    {model ? (
                        <div className="grid gap-4">
                            <Field label="名称" htmlFor="model-name">
                                <Input id="model-name" value={model.name} onChange={(event) => patch({ name: event.target.value })} />
                            </Field>
                            <Field label={admin.generation ? "默认渠道" : "渠道"} htmlFor="model-provider">
                                <Input id="model-provider" value={model.provider} readOnly={!!admin.generation} onChange={(event) => patch({ provider: event.target.value })} />
                            </Field>
                            <Field label="模型标识" htmlFor="model-id">
                                <Input id="model-id" value={model.model} className="font-mono" readOnly={!!admin.generation} onChange={(event) => patch({ model: event.target.value })} />
                                {editingDirector && (
                                    <Button type="button" size="sm" variant="outline" disabled={busy || directorDirty}
                                        onClick={() => void run(async () => {
                                            setEditModels(await admin.discoverModels({ id: "glm", endpoint: model.endpoint }));
                                        }, "已获取导演模型列表")}>获取模型列表</Button>
                                )}
                                {editingDirector && directorDirty &&
                                    <p className="text-xs text-muted-foreground">请先保存页面顶部的导演渠道更改。</p>}
                                {editingDirector && editModels && <ModelChoices ids={editModels} onPick={(id) => {
                                    patch({ model: id, name: model.name === model.model ? id : model.name });
                                }} />}
                            </Field>
                            <Field label="说明" htmlFor="model-note">
                                <Input id="model-note" value={model.note ?? ""} onChange={(event) => patch({ note: event.target.value || null })} />
                            </Field>
                            {!admin.generation && <Field label="新密钥" htmlFor="model-key">
                                <Input id="model-key" type="password" autoComplete="new-password" value={model.api_key ?? ""} onChange={(event) => patch({ api_key: event.target.value || undefined })} />
                            </Field>}
                            <DialogFooter>
                                <Button variant="outline" onClick={() => setModel(null)}>取消</Button>
                                <Button disabled={busy || !valid} onClick={() => void run(() => admin.saveModels([model]), "模型配置已保存", () => { setModel(null); reload(); })}>保存</Button>
                            </DialogFooter>
                        </div>
                    ) : null}
                </DialogContent>
            </Dialog>
        </AdminPage>
    );
}

function ModelChoices({ ids, onPick }: { ids: string[]; onPick: (model: string) => void }) {
    const [query, setQuery] = useState("");
    const matches = ids.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase()));
    return (
        <div className="grid min-w-0 gap-1">
            <Input type="search" aria-label="搜索模型" placeholder="搜索模型" value={query} onChange={(event) => setQuery(event.target.value)} />
            <div className="max-h-40 overflow-auto">
                {matches.map((id) => <Button key={id} variant="ghost" size="sm" className="flex h-auto w-full justify-start py-2 text-left font-mono break-all whitespace-normal" onClick={() => onPick(id)}>{id}</Button>)}
                {!matches.length && <p className="text-xs text-muted-foreground">没有匹配项</p>}
            </div>
        </div>
    );
}
