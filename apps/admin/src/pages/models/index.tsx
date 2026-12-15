import { useState } from "react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { admin, type ModelInfo, type ModelSave } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";
import { GenerationDialog } from "./components/generation-dialog";

const toSave = ({ api_key_masked: _masked, ...model }: ModelInfo): ModelSave => model;

export default function ModelsPage() {
    const { data, failed, reload } = useAdminList(admin.listModels);
    const [keys, setKeys] = useState<Record<string, string>>({});
    const [settings, setSettings] = useState<"limits" | "channels">();
    const [model, setModel] = useState<ModelSave | null>(null);
    const { busy, run } = useAdminAction();
    const valid = Boolean(model?.name.trim() && model.provider.trim() && model.model.trim());
    const patch = (value: Partial<ModelSave>) => setModel((current) => current && { ...current, ...value });
    return (
        <AdminPage title="模型管理" description="配置视频生成使用的模型、渠道与接单规则。">
            {admin.generation && <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setSettings("limits")}>接单限制</Button>
                <Button variant="outline" onClick={() => setSettings("channels")}>余额与重做费用</Button>
                {settings && <GenerationDialog mode={settings} api={admin.generation} onClose={() => setSettings(undefined)} />}
            </div>}
            <ListState data={data} failed={failed} onRetry={reload}>
                {admin.generation && data && (
                    <Panel className="w-full space-y-4 p-5">
                        <div>
                            <h2 className="font-medium">生成服务密钥</h2>
                            <p className="mt-1 text-sm text-muted-foreground">密钥加密保存，留空保留原值。补齐后，等待密钥的任务会自动继续，可能产生模型费用。</p>
                        </div>
                        <div className="grid gap-4 lg:grid-cols-2">
                            {data.map((item) => (
                                <Field key={item.id} label={item.id === "glm" ? "智谱 GLM · 导演分析" : "SavorHeart Wan3 · 视频生成"}
                                    htmlFor={`key-${item.id}`} hint={item.api_key_masked ? `已配置 ${item.api_key_masked}` : "未配置"}>
                                    <Input id={`key-${item.id}`} type="password" autoComplete="new-password" disabled={busy}
                                        placeholder={`请输入 ${item.provider} API Key`} value={keys[item.id] ?? ""}
                                        onChange={(event) => setKeys({ ...keys, [item.id]: event.target.value })} />
                                </Field>
                            ))}
                        </div>
                        <Button disabled={busy || !data.some((item) => keys[item.id]?.trim())} onClick={() => {
                            const changes = data.filter((item) => keys[item.id]?.trim())
                                .map((item) => ({ ...toSave(item), api_key: keys[item.id].trim() }));
                            void run(() => admin.saveModels(changes), "密钥已保存", () => { setKeys({}); reload(); });
                        }}>保存密钥</Button>
                    </Panel>
                )}
                <div className="mt-4 grid w-full min-w-0 gap-4 xl:grid-cols-2">
                    {data?.map((item) => (
                        <Panel key={item.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                            <div className="min-w-0 flex-1 basis-64">
                                <div className="flex items-center gap-2">
                                    <p className="font-medium">{item.name}</p>
                                    {item.enabled ? <Badge variant="secondary">已启用</Badge> : <Badge variant="outline">已停用</Badge>}
                                </div>
                                <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{item.provider} · {item.model}</p>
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
                                <Button variant="outline" size="sm" onClick={() => setModel(toSave(item))}>编辑</Button>
                            </div>
                        </Panel>
                    ))}
                </div>
            </ListState>
            <Dialog open={model !== null} onOpenChange={(open) => { if (!open) setModel(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>编辑模型渠道</DialogTitle>
                        <DialogDescription>{admin.generation ? "可修改名称和说明。密钥请在模型管理页单独保存。" : "密钥留空表示保持原值。"}</DialogDescription>
                    </DialogHeader>
                    {model ? (
                        <div className="grid gap-4">
                            <Field label="名称" htmlFor="model-name">
                                <Input id="model-name" value={model.name} onChange={(event) => patch({ name: event.target.value })} />
                            </Field>
                            <Field label="渠道" htmlFor="model-provider">
                                <Input id="model-provider" value={model.provider} readOnly={!!admin.generation} onChange={(event) => patch({ provider: event.target.value })} />
                            </Field>
                            <Field label="模型标识" htmlFor="model-id">
                                <Input id="model-id" value={model.model} className="font-mono" readOnly={!!admin.generation} onChange={(event) => patch({ model: event.target.value })} />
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
