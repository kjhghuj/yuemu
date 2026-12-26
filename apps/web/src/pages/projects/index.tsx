import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowDownWideNarrow, Check, EllipsisVertical, Grid3X3, Images, List, LoaderCircle, Minus, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useAsset, usablePreviewUrl } from "canvas-plugin-yumu-ecommerce/lib/assets";
import { read, type ProductImagesData } from "canvas-plugin-yumu-ecommerce/lib/node-data";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { formatTime } from "@infinite-canvas/yumu-client";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore, type CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { TYPES } from "canvas-plugin-yumu-ecommerce/lib/types";
import { MARGIN, buildWorkflow, openViewport } from "canvas-plugin-yumu-ecommerce/workflow";
import { ErrorView, LoadingView, StateView } from "../../components/state-views";

type ProjectCardProps = {
    list: boolean;
    project: CanvasProject;
    onRename: (id: string, title: string) => Promise<boolean>;
    onDelete: (project: CanvasProject) => void;
};

const menuItem = "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-accent [&_svg]:size-4";

function ProjectCard({ project, onRename, onDelete, list }: ProjectCardProps) {
    const deletion = useCanvasStore((state) => state.projectDeletions[project.id]);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(project.title);
    const [failed, setFailed] = useState("");
    const title = project.title || "未命名项目";
    const groups = project.nodes.filter(node => node.type === TYPES.generator).length;
    const image = project.nodes.filter(node => node.type === TYPES.productImages)
        .flatMap(node => read<ProductImagesData>(node).images ?? []).find(item => item.assetId);
    const asset = useAsset(image?.assetId);
    const cover = usablePreviewUrl(image?.previewUrl) || asset?.url;
    const pending = deletion === "pending";
    const trigger = useRef<HTMLButtonElement>(null);

    const stopEditing = () => {
        setEditing(false);
        requestAnimationFrame(() => trigger.current?.focus());
    };
    return (
        <article className={`group relative min-w-0 rounded-2xl border border-border/70 bg-card p-3 text-card-foreground transition-colors hover:border-foreground/30 ${list ? "flex items-center gap-4" : ""}`}>
            {!editing && !pending && (
                <Link to={`/canvas/${encodeURIComponent(project.id)}`} aria-label={`打开项目：${title}`}
                    className="absolute inset-0 z-10 rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            )}
            <div className={`relative grid aspect-video shrink-0 place-items-center overflow-hidden rounded-xl bg-gradient-to-b from-foreground/10 to-foreground/5 ${list ? "w-20 sm:w-32" : "mb-2.5 w-full"}`}>
                <Images aria-hidden className="size-8 -rotate-6 text-muted-foreground/30" strokeWidth={1.5} />
                {cover && cover !== failed && <img src={cover} loading="lazy" alt="" onError={() => setFailed(cover)}
                    className="absolute inset-0 size-full bg-muted object-cover motion-safe:transition-transform motion-safe:group-hover:scale-[1.03]" />}
            </div>
            <div className="min-w-0 flex-1">
                {editing ? (
                    <form className="flex items-center" onSubmit={async event => {
                        event.preventDefault();
                        const name = draft.trim();
                        if (name && (name === project.title || await onRename(project.id, name))) stopEditing();
                    }}>
                        <Input className="h-8 min-w-0" aria-label="项目名称" autoFocus value={draft}
                            onChange={event => setDraft(event.target.value)}
                            onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) stopEditing(); }} />
                        <Button type="submit" size="icon-sm" variant="ghost" aria-label="保存名称" disabled={!draft.trim()}><Check /></Button>
                        <Button type="button" size="icon-sm" variant="ghost" aria-label="取消重命名" onClick={stopEditing}><X /></Button>
                    </form>
                ) : (
                    <div className="flex items-center justify-between gap-1">
                        <h2 className="truncate text-sm font-semibold">{title}</h2>
                        <DropdownMenu.Root>
                            <DropdownMenu.Trigger asChild>
                                <Button ref={trigger} size="icon-sm" variant="ghost" disabled={pending} aria-label={`${title}的更多操作`}
                                    className="relative z-20 -my-1.5 -mr-1.5 text-muted-foreground [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100">
                                    <EllipsisVertical />
                                </Button>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                                <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-32 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
                                    <DropdownMenu.Item className={menuItem} disabled={Boolean(deletion)} onSelect={() => { setDraft(project.title); setEditing(true); }}>
                                        <Pencil />重命名
                                    </DropdownMenu.Item>
                                    <DropdownMenu.Item className={menuItem + " text-destructive"} onSelect={() => onDelete(project)}>
                                        <Trash2 />{deletion === "error" ? "重试删除" : "删除"}
                                    </DropdownMenu.Item>
                                </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                    </div>
                )}
                <p className="mt-1 truncate text-xs text-muted-foreground" title={formatTime(project.updatedAt)}>
                    {pending ? "正在删除…" : deletion === "error" ? "删除未完成，请重试" : `更新于 ${formatTime(project.updatedAt)} · ${groups} 个创作组`}
                </p>
            </div>
        </article>
    );
}

export default function ProjectsPage() {
    const navigate = useNavigate();
    const hydrated = useCanvasStore((state) => state.hydrated);
    const loadError = useCanvasStore((state) => state.loadError);
    const load = useCanvasStore((state) => state.load);
    const projects = useCanvasStore((state) => state.projects);
    const { createProject, renameProject, deleteProjects, creating } = useCanvasProjectActions("projects");
    const [removing, setRemoving] = useState<CanvasProject | null>(null);
    const busy = useRef(false);

    // 新建的项目自带一组已连接的电商视频节点，并按窗口大小留出完整视野。
    const create = async () => {
        const id = await createProject(`电商视频项目 ${projects.length + 1}`);
        if (!id) return;
        const workflow = buildWorkflow({ x: MARGIN, y: MARGIN });
        useCanvasStore.getState().updateProject(id, { ...workflow, viewport: openViewport(workflow.nodes, { width: innerWidth, height: innerHeight }) });
        navigate(`/canvas/${encodeURIComponent(id)}`);
    };
    const remove = async () => {
        if (!removing || busy.current) return;
        busy.current = true;
        const removed = await deleteProjects([removing.id]);
        busy.current = false;
        if (removed) setRemoving(null);
    };

    const [list, setList] = useState(false);
    const [size, setSize] = useState(1);
    const [search, setSearch] = useState<string | null>(null);
    const [sort, setSort] = useState("最近更新");
    const query = search?.trim().toLowerCase();
    const visible = projects.filter(project => !query || (project.title || "未命名项目").toLowerCase().includes(query))
        .sort((a, b) => sort === "项目名称" ? a.title.localeCompare(b.title, "zh-CN", { numeric: true })
            : Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const columns = ["lg:grid-cols-5 xl:grid-cols-6", "lg:grid-cols-4 xl:grid-cols-5", "lg:grid-cols-3 xl:grid-cols-4"][size];
    const iconButton = "size-10 rounded-full border border-border bg-card text-muted-foreground";

    return (
        <div className="mx-auto w-full max-w-[1476px] px-4 py-8 sm:px-6">
            <header className="mb-8 flex flex-wrap items-center justify-between gap-4 sm:mb-10">
                <h1 className="text-lg font-semibold">我的项目</h1>
                <div className="flex flex-wrap items-center gap-2">
                    {!list && <div className="hidden h-10 items-center rounded-full border bg-card px-1 lg:flex">
                        <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label="缩小卡片" disabled={size === 0} onClick={() => setSize(size - 1)}><Minus /></Button>
                        <input type="range" min={0} max={2} value={size} aria-label="卡片大小" className="w-24 cursor-pointer accent-foreground" onChange={e => setSize(e.target.valueAsNumber)} />
                        <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label="放大卡片" disabled={size === 2} onClick={() => setSize(size + 1)}><Plus /></Button>
                    </div>}
                    {search === null ? (
                        <Button variant="ghost" size="icon" className={iconButton} aria-label="搜索项目" onClick={() => setSearch("")}><Search /></Button>
                    ) : (
                        <div className="relative">
                            <Input autoFocus className="h-10 w-44 rounded-full pr-9" placeholder="搜索项目" aria-label="搜索项目" value={search}
                                onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Escape") setSearch(null); }} />
                            <Button className="absolute top-1 right-1 rounded-full" variant="ghost" size="icon-sm" aria-label="关闭搜索" onClick={() => setSearch(null)}><X /></Button>
                        </div>
                    )}
                    <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                            <Button variant="ghost" size="icon" className={iconButton} aria-label="项目排序" title={sort}><ArrowDownWideNarrow /></Button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                            <DropdownMenu.Content align="end" sideOffset={4} className="z-50 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
                                {["最近更新", "项目名称"].map(item => <DropdownMenu.Item key={item} className={menuItem} onSelect={() => setSort(item)}>
                                    <Check className={sort === item ? "" : "invisible"} />{item}
                                </DropdownMenu.Item>)}
                            </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                    <div className="flex h-10 items-center rounded-full border bg-card p-0.5">
                        {[Grid3X3, List].map((Icon, index) => (
                            <Button key={index} size="icon" variant="ghost" aria-label={index ? "列表视图" : "网格视图"}
                                className="h-full w-12 rounded-full text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
                                aria-pressed={list === Boolean(index)} onClick={() => setList(Boolean(index))}><Icon /></Button>
                        ))}
                    </div>
                    <Button className="h-10 rounded-full px-5" disabled={!hydrated || creating} aria-busy={creating} onClick={() => void create()}>
                        {creating ? <LoaderCircle className="animate-spin" /> : <Plus />}新建
                    </Button>
                </div>
            </header>
            {!hydrated ? (
                loadError ? <ErrorView message="项目暂时无法读取，请检查网络后重试。" onRetry={() => void load()} /> : <LoadingView label="正在加载项目…" />
            ) : query && !visible.length ? (
                <StateView><p>没有匹配的项目</p><Button variant="ghost" onClick={() => setSearch("")}>清空搜索</Button></StateView>
            ) : (
                <div className={list ? "grid gap-3" : `grid gap-4 min-[440px]:grid-cols-2 md:grid-cols-3 ${columns}`}>
                    {!query && <button type="button" disabled={creating} onClick={() => void create()}
                        className={`flex cursor-pointer items-center justify-center gap-2 rounded-2xl border border-dashed border-foreground/25 bg-card text-sm text-muted-foreground transition-colors hover:border-foreground/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring ${list ? "py-5" : "min-h-44 flex-col"}`}>
                        {creating ? <LoaderCircle className="size-5 animate-spin" /> : <Plus className="size-5" strokeWidth={1.5} />}新建项目
                    </button>}
                    {visible.map(project => <ProjectCard key={project.id} project={project} list={list} onRename={renameProject} onDelete={setRemoving} />)}
                </div>
            )}

            <AlertDialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>删除项目？</AlertDialogTitle>
                        <AlertDialogDescription>「{removing?.title || "未命名项目"}」及其中的画布内容会一并删除，删除后无法恢复。</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={(event) => { event.preventDefault(); void remove(); }}>删除</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
