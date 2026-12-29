import { useEffect, useState } from "react";
import { Bookmark, Pencil, Plus, Trash2 } from "lucide-react";
import type { PluginStorage } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";

type Preset = { name: string; text: string };

export function PromptPresets({ userId, storage, brief, onChange }: {
    userId: string;
    storage: PluginStorage;
    brief: string;
    onChange: (brief: string) => void;
}) {
    const key = "prompt-presets-" + userId;
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState<Preset[]>();
    const [query, setQuery] = useState("");
    const [draft, setDraft] = useState<Preset & { originalName?: string }>();
    const [removing, setRemoving] = useState<string>();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        if (!open) return;
        let active = true;
        void storage.get<Preset[]>(key).then(value => {
            if (active) setItems(value ?? []);
        }, () => {
            if (active) setError("无法读取提示词预设，请关闭后重试。");
        });
        return () => { active = false; };
    }, [open, storage, key]);

    function edit(next?: typeof draft) {
        setDraft(next);
        setRemoving(undefined);
        setError("");
    }

    async function update(next: Preset[]) {
        setSaving(true);
        setError("");
        try {
            await storage.set(key, next);
            setItems(next);
            if (draft) setQuery("");
            edit();
        } catch {
            setError("未能保存更改，请重试。");
        } finally {
            setSaving(false);
        }
    }

    const keyword = query.trim().toLowerCase();
    const matches = items?.filter(item => item.name.toLowerCase().includes(keyword) || item.text.toLowerCase().includes(keyword));
    const name = draft?.name.trim() ?? "";
    const duplicate = name !== draft?.originalName && items?.some(item => item.name === name);
    const canSave = !!name && !!draft?.text.trim() && !duplicate;
    return <Dialog open={open} onOpenChange={next => {
        if (saving) return;
        setOpen(next);
        setItems(undefined);
        setQuery("");
        edit();
    }}>
        <DialogTrigger asChild>
            <Button type="button" variant="ghost" size="sm"><Bookmark />提示词预设</Button>
        </DialogTrigger>
        <DialogContent data-canvas-no-zoom data-canvas-shortcuts-ignore className="max-h-[85dvh] grid-cols-1 overflow-y-auto sm:max-w-xl">
            <DialogTitle>{draft ? draft.originalName ? "编辑提示词预设" : "新建提示词预设" : "提示词预设"}</DialogTitle>
            <DialogDescription>预设仅保存在当前浏览器，登录同一账号可跨项目使用。</DialogDescription>
            <fieldset disabled={saving} className="grid min-w-0 gap-3 text-sm">
                {error && <p role="alert" className="text-destructive">{error}</p>}
                {draft ? <form className="grid min-w-0 gap-3" onSubmit={event => {
                    event.preventDefault();
                    if (!canSave || !items) return;
                    const preset = { name, text: draft.text };
                    void update(draft.originalName
                        ? items.map(item => item.name === draft.originalName ? preset : item)
                        : [preset, ...items]);
                }}>
                    <label className="grid gap-1.5">预设名称
                        <Input autoFocus placeholder="例如：商品细节特写" value={draft.name}
                            onChange={event => setDraft({ ...draft, name: event.target.value })} />
                    </label>
                    {duplicate && <p role="alert" className="text-destructive">已有同名预设，请换个名称。</p>}
                    <label className="grid gap-1.5">提示词内容
                        <Textarea className="min-h-40 max-h-[40dvh] overflow-y-auto" placeholder="输入提示词" value={draft.text}
                            onChange={event => setDraft({ ...draft, text: event.target.value })} />
                    </label>
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={() => edit()}>取消</Button>
                        <Button type="submit" variant="ghost" disabled={!canSave}>{saving ? "保存中…" : "保存预设"}</Button>
                    </div>
                </form> : <>
                    <div className="flex flex-wrap items-center gap-2">
                        <Input type="search" className="min-w-36 flex-1" aria-label="搜索预设" placeholder="搜索名称或提示词" value={query}
                            onChange={event => { setQuery(event.target.value); setRemoving(undefined); }} />
                        {brief.trim() && <Button type="button" variant="ghost" disabled={!items} onClick={() => edit({ name: "", text: brief })}>保存当前要求</Button>}
                        <Button type="button" variant="ghost" disabled={!items} onClick={() => edit({ name: "", text: "" })}><Plus />新建预设</Button>
                    </div>
                    {!items && !error && <p role="status">正在读取…</p>}
                    {matches?.length === 0 && <p role="status" className="text-muted-foreground">{keyword ? "没有匹配的预设" : "暂无提示词预设"}</p>}
                    {items && matches?.map(item => <div key={item.name} className="min-w-0 border-t pt-3">
                        <div className="flex items-center gap-1">
                            <strong className="mr-auto truncate" title={item.name}>{item.name}</strong>
                            {removing === item.name ? <>
                                <Button type="button" variant="ghost" size="sm" onClick={() => setRemoving(undefined)}>取消</Button>
                                <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => void update(items.filter(p => p !== item))}>确认删除</Button>
                            </> : <>
                                <Button type="button" variant="ghost" size="sm" onClick={() => {
                                    onChange(brief.trim() ? brief + "\n" + item.text : item.text);
                                    setOpen(false);
                                }}>{brief.trim() ? "追加" : "填入"}</Button>
                                <Button type="button" variant="ghost" size="icon-sm" title="编辑" aria-label={"编辑预设 " + item.name} onClick={() => edit({ ...item, originalName: item.name })}><Pencil /></Button>
                                <Button type="button" variant="ghost" size="icon-sm" title="删除" aria-label={"删除预设 " + item.name} onClick={() => setRemoving(item.name)}><Trash2 /></Button>
                            </>}
                        </div>
                        <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all text-muted-foreground">{item.text}</p>
                    </div>)}
                </>}
            </fieldset>
        </DialogContent>
    </Dialog>;
}
