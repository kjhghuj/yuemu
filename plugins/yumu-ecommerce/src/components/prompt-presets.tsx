import { useEffect, useRef, useState } from "react";
import { Bookmark, Plus, Save, Search, Trash2 } from "lucide-react";
import type { PluginStorage } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";

type Preset = { name: string; text: string };
const blank = { name: "", text: "" };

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
    const [original, setOriginal] = useState(blank);
    const [draft, setDraft] = useState(blank);
    const [pending, setPending] = useState<Preset | "close" | "delete">();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const nameInput = useRef<HTMLInputElement>(null);
    const dirty = original.name !== draft.name || original.text !== draft.text;

    function select(item: Preset) {
        setOriginal(item);
        setDraft(item);
        setPending(undefined);
        setError("");
    }

    function switchTo(next: Preset | "close") {
        if (saving) return;
        if (dirty) setPending(next);
        else if (next === "close") setOpen(false);
        else {
            select(next);
            if (!next.name) nameInput.current?.focus();
        }
    }

    useEffect(() => {
        if (!open) return;
        let active = true;
        void storage.get<Preset[]>(key).then(value => {
            if (!active) return;
            setItems(value ?? []);
            select(brief.trim() ? { name: "", text: brief } : value?.[0] ?? blank);
        }, () => {
            if (active) setError("无法读取提示词预设，请关闭后重试。");
        });
        return () => { active = false; };
    }, [open, storage, key, brief]);

    async function update(next: Preset[], selected: Preset) {
        setSaving(true);
        setError("");
        try {
            await storage.set(key, next);
            setItems(next);
            setQuery("");
            select(selected);
        } catch {
            setError("未能保存更改，请重试。");
        } finally {
            setSaving(false);
        }
    }

    const keyword = query.trim().toLowerCase();
    const matches = items?.filter(item => item.name.toLowerCase().includes(keyword) || item.text.toLowerCase().includes(keyword));
    const name = draft.name.trim();
    const duplicate = name !== original.name && items?.some(item => item.name === name);
    const canSave = dirty && !!name && !!draft.text.trim() && !duplicate;
    return <Dialog open={open} onOpenChange={next => {
        if (!next) return switchTo("close");
        setItems(undefined);
        setQuery("");
        select(blank);
        setOpen(true);
    }}>
        <DialogTrigger asChild>
            <Button type="button" variant="ghost" size="sm"><Bookmark />提示词预设</Button>
        </DialogTrigger>
        <DialogContent data-canvas-no-zoom data-canvas-shortcuts-ignore className="max-h-[90dvh] grid-cols-1 gap-0 overflow-y-auto p-0 sm:max-w-4xl">
            <header className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b py-4 pl-5 pr-14">
                <DialogTitle>提示词预设</DialogTitle>
                <DialogDescription className="text-xs">仅保存在当前浏览器，同一账号可跨项目使用。</DialogDescription>
            </header>
            <fieldset disabled={saving || !items} className="grid min-w-0 grid-cols-1 text-sm md:grid-cols-[14rem_minmax(0,1fr)]">
                <section className="flex min-w-0 flex-col gap-3 border-b p-4 md:border-r md:border-b-0 md:py-5">
                    <div className="relative">
                        <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
                        <Input type="search" className="h-8 pl-8 shadow-none" aria-label="搜索预设" placeholder="搜索名称或提示词"
                            value={query} onChange={event => setQuery(event.target.value)} />
                    </div>
                    <div aria-label="预设名称列表" className="thin-scrollbar max-h-28 space-y-1 overflow-y-auto overscroll-contain md:h-0 md:max-h-none md:flex-1">
                        {!items && !error && <p role="status">正在读取…</p>}
                        {matches?.length === 0 && <p role="status" className="p-2 text-muted-foreground">{keyword ? "没有匹配的预设" : "暂无提示词预设"}</p>}
                        {matches?.map(item => <Button key={item.name} type="button" variant="ghost" title={item.name}
                            aria-pressed={original.name === item.name} onClick={() => { if (original.name !== item.name) switchTo(item); }}
                            className="w-full justify-start px-2.5 font-normal focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:font-medium">
                            <span className="truncate">{item.name}</span>
                        </Button>)}
                    </div>
                </section>
                <form className="flex min-w-0 flex-col gap-3 p-4 md:p-5" onSubmit={event => {
                    event.preventDefault();
                    if (!canSave || !items || pending) return;
                    const preset = { name, text: draft.text };
                    void update(original.name ? items.map(item => item.name === original.name ? preset : item) : [preset, ...items], preset);
                }}>
                    <div className="flex flex-wrap items-center gap-2">
                        <Input ref={nameInput} className="h-8 min-w-36 flex-1 shadow-none" aria-label="预设名称" placeholder="输入预设名称"
                            value={draft.name} onChange={event => { setDraft({ ...draft, name: event.target.value }); setPending(undefined); }} />
                        <Button type="submit" variant="ghost" size="sm" disabled={!canSave || !!pending}><Save />{saving ? "保存中…" : "保存当前提示词"}</Button>
                        <Button type="button" variant="ghost" size="sm" onClick={() => switchTo(blank)}><Plus />新建</Button>
                    </div>
                    {duplicate && <p role="alert" className="text-destructive">已有同名预设，请换个名称。</p>}
                    <Textarea aria-label="提示词内容" className="field-sizing-fixed h-[42dvh] min-h-44 resize-none overflow-y-auto leading-6 shadow-none md:h-[min(48dvh,28rem)]"
                        placeholder="在这里输入提示词…" value={draft.text}
                        onChange={event => { setDraft({ ...draft, text: event.target.value }); setPending(undefined); }} />
                    {error && <p role="alert" className="text-destructive">{error}</p>}
                    {pending ? <div className="flex flex-wrap items-center gap-2">
                        <span role="alert" className="mr-auto break-all">{pending === "delete" ? "删除「" + original.name + "」？" : "放弃未保存的修改？"}</span>
                        <Button autoFocus type="button" variant="ghost" size="sm" onClick={() => setPending(undefined)}>取消</Button>
                        <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => {
                            if (pending === "close") setOpen(false);
                            else if (pending === "delete" && items) {
                                const next = items.filter(item => item.name !== original.name);
                                void update(next, next[0] ?? blank);
                            } else if (typeof pending === "object") select(pending);
                        }}>{pending === "delete" ? "确认删除" : "放弃修改"}</Button>
                    </div> : <div className="flex flex-wrap items-center gap-1">
                        {original.name && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => setPending("delete")}><Trash2 />删除</Button>}
                        {dirty && <Button type="button" variant="ghost" size="sm" onClick={() => select(original)}>取消修改</Button>}
                        <div className="ml-auto flex flex-wrap gap-1">
                            {brief.trim() && <Button type="button" variant="ghost" size="sm" onClick={() => switchTo({ name: "", text: brief })}>从创作要求新建</Button>}
                            <Button type="button" variant="ghost" size="sm" disabled={!draft.text.trim() || dirty || !original.name} onClick={() => {
                                onChange(brief.trim() ? brief + "\n" + draft.text : draft.text);
                                setOpen(false);
                            }}>{brief.trim() ? "追加到创作要求" : "填入创作要求"}</Button>
                        </div>
                    </div>}
                </form>
            </fieldset>
        </DialogContent>
    </Dialog>;
}
