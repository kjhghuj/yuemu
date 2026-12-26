import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, LoaderCircle, Pencil, Plus, Trash2, X } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { formatTime } from "@infinite-canvas/yumu-client";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore, type CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { TYPES } from "canvas-plugin-yumu-ecommerce/lib/types";
import { MARGIN, buildWorkflow, openViewport } from "canvas-plugin-yumu-ecommerce/workflow";
import { PageHeader } from "../../components/page-header";
import { ErrorView, LoadingView, StateView } from "../../components/state-views";

type ProjectCardProps = {
    project: CanvasProject;
    onRename: (id: string, title: string) => Promise<boolean>;
    onDelete: (project: CanvasProject) => void;
};

function ProjectCard({ project, onRename, onDelete }: ProjectCardProps) {
    const navigate = useNavigate();
    const deletion = useCanvasStore((state) => state.projectDeletions[project.id]);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(project.title);
    const groups = project.nodes.filter((node) => node.type === TYPES.generator).length;
    const finishEditing = async () => {
        setEditing(false);
        const title = draft.trim();
        if (title && title !== project.title) await onRename(project.id, title);
    };
    return (
        <article className="group flex min-h-44 flex-col justify-between rounded-2xl border border-border bg-card p-5 transition-colors hover:border-brand/50">
            {editing ? (
                <Input
                    aria-label="项目名称"
                    autoFocus
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => void finishEditing()}
                    onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === "Enter") void finishEditing();
                        if (event.key === "Escape") setEditing(false);
                    }}
                />
            ) : (
                <button type="button" onClick={() => navigate(`/canvas/${encodeURIComponent(project.id)}`)} className="min-w-0 cursor-pointer rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    <h2 className="truncate text-lg font-semibold">{project.title || "未命名项目"}</h2>
                    <p className="mt-2 text-sm text-muted-foreground">
                        {deletion === "pending" ? "正在删除…" : `${groups} 个创作组 · 更新于 ${formatTime(project.updatedAt)}`}
                    </p>
                </button>
            )}
            <div className="mt-6 flex min-h-8 items-center justify-between gap-2">
                <p className="text-xs text-destructive">{deletion === "error" ? "删除未完成，请重试" : null}</p>
                <div className="flex gap-1 md:opacity-0 md:transition-opacity md:group-focus-within:opacity-100 md:group-hover:opacity-100">
                    {editing ? (
                        <>
                            <Button variant="ghost" size="icon-sm" aria-label="保存名称" onClick={() => void finishEditing()}><Check /></Button>
                            <Button variant="ghost" size="icon-sm" aria-label="取消重命名" onClick={() => setEditing(false)}><X /></Button>
                        </>
                    ) : (
                        <>
                            <Button variant="ghost" size="icon-sm" aria-label="重命名" disabled={Boolean(deletion)} onClick={() => { setDraft(project.title); setEditing(true); }}><Pencil /></Button>
                            <Button variant="ghost" size="icon-sm" aria-label={deletion === "error" ? "重试删除" : "删除"} className="hover:text-destructive" disabled={deletion === "pending"} onClick={() => onDelete(project)}><Trash2 /></Button>
                        </>
                    )}
                </div>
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

    return (
        <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
            <PageHeader title="我的项目" description="每个项目是一块独立的创作画布，可以放多组电商视频一起生成。">
                <Button disabled={!hydrated || creating} aria-busy={creating} onClick={() => void create()}>
                    {creating ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}新建项目
                </Button>
            </PageHeader>
            {!hydrated ? (
                loadError ? <ErrorView message="项目暂时无法读取，请检查网络后重试。" onRetry={() => void load()} /> : <LoadingView label="正在加载项目…" />
            ) : projects.length ? (
                <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                    {projects.map((project) => (
                        <ProjectCard key={project.id} project={project} onRename={renameProject} onDelete={setRemoving} />
                    ))}
                </div>
            ) : (
                <StateView>
                    <span className="grid size-12 place-items-center rounded-full bg-muted"><Plus className="size-5" /></span>
                    <p className="text-base font-medium text-foreground">还没有项目</p>
                    <p>新建项目后会自动生成「参考视频、商品图片、创作设置、提示词审核、视频生成」，上传素材即可开始。</p>
                    <Button className="mt-2" disabled={creating} onClick={() => void create()}><Plus className="size-4" />新建项目</Button>
                </StateView>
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
