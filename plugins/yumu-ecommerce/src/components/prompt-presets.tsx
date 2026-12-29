import { useEffect, useState } from "react";
import { Bookmark, Trash2 } from "lucide-react";
import type { PluginStorage } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";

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
    const [name, setName] = useState("");
    const [removing, setRemoving] = useState<Preset>();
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

    async function update(next: Preset[]) {
        setSaving(true);
        setError("");
        try {
            await storage.set(key, next);
            setItems(next);
            if (!removing) setName("");
            setRemoving(undefined);
        } catch {
            setError("未能保存更改，请重试。");
        } finally {
            setSaving(false);
        }
    }

    const duplicate = items?.some(item => item.name === name.trim());
    return <Dialog open={open} onOpenChange={next => {
        if (saving) return;
        setOpen(next);
        setItems(undefined);
        setRemoving(undefined);
        setName("");
        setError("");
    }}>
        <DialogTrigger asChild>
            <Button type="button" variant="ghost" size="sm"><Bookmark />提示词预设</Button>
        </DialogTrigger>
        <DialogContent data-canvas-no-zoom data-canvas-shortcuts-ignore className="max-h-[85dvh] overflow-y-auto">
            <DialogTitle>提示词预设</DialogTitle>
            <DialogDescription>预设仅保存在当前浏览器，登录同一账号可跨项目使用。</DialogDescription>
            <fieldset disabled={saving} className="grid min-w-0 gap-3 text-sm">
                {brief.trim() ? <form className="flex gap-2" onSubmit={event => {
                    event.preventDefault();
                    if (items && name.trim() && !duplicate) void update([{ name: name.trim(), text: brief }, ...items]);
                }}>
                    <Input aria-label="预设名称" placeholder="预设名称" value={name} onChange={event => {
                        setName(event.target.value);
                        setRemoving(undefined);
                    }} />
                    <Button type="submit" variant="ghost" disabled={!items || !name.trim() || duplicate || !!removing}>保存当前要求</Button>
                </form> : <p>在「创作要求」中输入提示词后，即可保存为预设。</p>}
                {duplicate && <p role="alert">已有同名预设，请换个名称。</p>}
                {error && <p role="alert" className="text-destructive">{error}</p>}
                {!items && !error && <p role="status">正在读取…</p>}
                {items?.length === 0 && <p className="text-muted-foreground">暂无提示词预设</p>}
                {items?.map(item => <div key={item.name} className="min-w-0 border-t pt-3">
                    <div className="flex items-center gap-1">
                        <strong className="mr-auto truncate">{item.name}</strong>
                        {removing === item ? <>
                            <Button type="button" variant="ghost" size="sm" onClick={() => setRemoving(undefined)}>取消</Button>
                            <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => void update(items.filter(p => p !== item))}>确认删除</Button>
                        </> : <>
                            <Button type="button" variant="ghost" size="sm" onClick={() => {
                                onChange(brief.trim() ? brief + "\n" + item.text : item.text);
                                setOpen(false);
                            }}>{brief.trim() ? "追加" : "填入"}</Button>
                            <Button type="button" variant="ghost" size="icon-sm" aria-label={"删除预设 " + item.name} onClick={() => setRemoving(item)}><Trash2 /></Button>
                        </>}
                    </div>
                    <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all text-muted-foreground">{item.text}</p>
                </div>)}
            </fieldset>
        </DialogContent>
    </Dialog>;
}
