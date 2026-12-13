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
    const [settings, setSettings] = useState<"limits" | "channels">();
    const [draft, setDraft] = useState<{ model: ModelSave; masked: string | null } | null>(null);
    const { busy, run } = useAdminAction();
    const model = draft?.model;
    const valid = Boolean(model?.name.trim() && model.provider.trim() && model.model.trim());
    const patch = (value: Partial<ModelSave>) => setDraft((current) => current && { ...current, model: { ...current.model, ...value } });
    return (
        <AdminPage title="模型管理" description="视频生成使用的云端模型与渠道；密钥只在保存时写入，页面始终只显示脱敏后的末位。">
            {admin.generation && <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setSettings("limits")}>接单限制</Button>
                <Button variant="outline" onClick={() => setSettings("channels")}>余额与重做费用</Button>
                {settings && <GenerationDialog mode={settings} api={admin.generation} onClose={() => setSettings(undefined)} />}
            </div>}
            <ListState data={data} failed={failed} onRetry={reload}>
                <div className="grid w-full min-w-0 gap-4 xl:grid-cols-2">
                    {data?.map((item) => (
                        <Panel key={item.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                            <div className="min-w-0 flex-1 basis-64">
                                <div className="flex items-center gap-2">
                                    <p className="font-medium">{item.name}</p>
                                    {item.enabled ? <Badge variant="secondary">已启用</Badge> : <Badge variant="outline">已停用</Badge>}
                                </div>
                                <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{item.provider} · {item.model}</p>
                                {item.note ? <p className="mt-1 text-sm text-muted-foreground">{item.note}</p> : null}
                                <p className="mt-2 font-mono text-xs text-muted-foreground">密钥 {item.api_key_masked ?? "未配置"}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                                <Switch
                                    aria-label={`启用 ${item.name}`}
                                    checked={item.enabled}
                                    disabled={busy}
                                    onCheckedChange={(enabled) => void run(() => admin.saveModels([{ ...toSave(item), enabled }]), enabled ? "已启用模型" : "已停用模型", reload)}
                                />
                                <Button variant="outline" size="sm" onClick={() => setDraft({ model: toSave(item), masked: item.api_key_masked })}>编辑</Button>
                            </div>
                        </Panel>
                    ))}
                </div>
            </ListState>
            <Dialog open={draft !== null} onOpenChange={(open) => { if (!open) setDraft(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>编辑模型渠道</DialogTitle>
                        <DialogDescription>密钥提交后无法再查看，留空表示保持现有密钥{draft?.masked ? `（${draft.masked}）` : ""}。</DialogDescription>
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
                            <Field label="新密钥" htmlFor="model-key">
                                <Input id="model-key" type="password" autoComplete="new-password" value={model.api_key ?? ""} onChange={(event) => patch({ api_key: event.target.value || undefined })} />
                            </Field>
                            <DialogFooter>
                                <Button variant="outline" onClick={() => setDraft(null)}>取消</Button>
                                <Button disabled={busy || !valid} onClick={() => void run(() => admin.saveModels([model]), "模型配置已保存", () => { setDraft(null); reload(); })}>保存</Button>
                            </DialogFooter>
                        </div>
                    ) : null}
                </DialogContent>
            </Dialog>
        </AdminPage>
    );
}
