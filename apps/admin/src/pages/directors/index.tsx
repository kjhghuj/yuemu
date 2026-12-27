import { useState } from "react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { VIDEO_LANGUAGES, VIDEO_MARKETS, admin, type DirectorInfo } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

export default function DirectorsPage() {
    const { data, failed, reload } = useAdminList(admin.listDirectors);
    const [draft, setDraft] = useState<DirectorInfo | null>(null);
    const { busy, run } = useAdminAction();
    const valid = Boolean(draft?.name.trim() && draft.prompt.trim());
    const patch = (value: Partial<DirectorInfo>) => setDraft((current) => current && { ...current, ...value });
    const toggle = (key: "languages" | "markets", value: string) =>
        setDraft((current) => current && ({ ...current, [key]: current[key].includes(value) ? current[key].filter((item) => item !== value) : [...current[key], value] }));
    return (
        <AdminPage title="导演管理" description="导演决定成片的提示词与剪辑规则，并限定适用的语言与市场。">
            <ListState data={data} failed={failed} onRetry={reload}>
                <div className="grid min-w-0 grid-cols-1 gap-4">
                    {data?.map((director) => (
                        <Panel key={director.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                            <div className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
                                <p className="font-medium">{director.name}</p>
                                {director.note ? <p className="mt-1 text-sm text-muted-foreground">{director.note}</p> : null}
                                <p className="mt-2 line-clamp-2 text-sm text-muted-foreground" title={director.prompt}>{director.prompt}</p>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {director.languages.map((code) => <Badge key={code} variant="secondary">{code}</Badge>)}
                                    {director.markets.map((code) => <Badge key={code} variant="outline">{code}</Badge>)}
                                </div>
                            </div>
                            <div className="flex max-w-full flex-wrap items-center gap-3">
                                <Switch
                                    aria-label={`启用 ${director.name}`}
                                    checked={director.enabled}
                                    disabled={busy}
                                    onCheckedChange={(enabled) => void run(() => admin.saveDirectors([{ ...director, enabled }]), enabled ? "已启用导演" : "已停用导演", reload)}
                                />
                                <Button variant="outline" size="sm" onClick={() => setDraft(director)}>编辑</Button>
                            </div>
                        </Panel>
                    ))}
                </div>
            </ListState>
            <Dialog open={draft !== null} onOpenChange={(open) => { if (!open) setDraft(null); }}>
                <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-xl">
                    <DialogHeader>
                        <DialogTitle>编辑导演</DialogTitle>
                        <DialogDescription>提示词与剪辑规则会用于成片生成，修改后对新的生成任务生效。</DialogDescription>
                    </DialogHeader>
                    {draft ? (
                        <div className="grid gap-4">
                            <Field label="名称" htmlFor="director-name">
                                <Input id="director-name" value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
                            </Field>
                            <Field label="说明" htmlFor="director-note">
                                <Input id="director-note" value={draft.note ?? ""} placeholder="选填，便于区分不同导演" onChange={(event) => patch({ note: event.target.value || null })} />
                            </Field>
                            <Field label="提示词" htmlFor="director-prompt">
                                <Textarea id="director-prompt" rows={4} value={draft.prompt} onChange={(event) => patch({ prompt: event.target.value })} />
                            </Field>
                            <Field label="适用语言" hint="不限制时留空。">
                                <div role="group" aria-label="适用语言" className="flex flex-wrap gap-2">
                                    {VIDEO_LANGUAGES.map(({ value, label }) => (
                                        <Chip key={value} active={draft.languages.includes(value)} onClick={() => toggle("languages", value)}>{label}</Chip>
                                    ))}
                                </div>
                            </Field>
                            <Field label="适用市场" hint="不限制时留空。">
                                <div role="group" aria-label="适用市场" className="flex flex-wrap gap-2">
                                    {VIDEO_MARKETS.filter(({ value }) => value).map(({ value, label }) => (
                                        <Chip key={value} active={draft.markets.includes(value)} onClick={() => toggle("markets", value)}>{label}</Chip>
                                    ))}
                                </div>
                            </Field>
                            <Field label="剪辑规则" htmlFor="director-rules">
                                <Textarea id="director-rules" rows={3} value={draft.edit_rules} onChange={(event) => patch({ edit_rules: event.target.value })} />
                            </Field>
                            <DialogFooter>
                                <Button variant="outline" onClick={() => setDraft(null)}>取消</Button>
                                <Button disabled={busy || !valid} onClick={() => draft && void run(() => admin.saveDirectors([draft]), "导演配置已保存", () => { setDraft(null); reload(); })}>保存</Button>
                            </DialogFooter>
                        </div>
                    ) : null}
                </DialogContent>
            </Dialog>
        </AdminPage>
    );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
    return (
        <button
            type="button"
            aria-pressed={active}
            onClick={onClick}
            className={cn(
                "cursor-pointer rounded-full border px-3 py-1 text-sm transition outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                active ? "border-transparent bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
        >
            {children}
        </button>
    );
}
