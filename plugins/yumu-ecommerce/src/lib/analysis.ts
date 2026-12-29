import { useCallback, useSyncExternalStore } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { api, ApiError, JOB_POLL_MS, useAuthStore, type DirectorInput, type DirectorTask } from "@infinite-canvas/yumu-client";
import { directorContext, generationInput, requestedLanguage, withImageNotes } from "./generation";
import { errorMessage, read, saveNode, type GeneratorData, type ProductImagesData } from "./node-data";
import { TYPES } from "./types";
import { enableJobSound, playJobSound } from "./jobs";

type View = { tasks: DirectorTask[]; errors: Record<string, string>; loading: boolean };
type Entry = { key: string; submitted?: Map<string, number>; view: View; listeners: Set<() => void>; streams: Map<string, AbortController>; pending?: DirectorInput };
const empty: View = { tasks: [], errors: {}, loading: true };
const entries = new Map<string, Entry>();
const requested = new Set<string>();
const starting = new Map<string, Promise<void>>();
export const active = (task: DirectorTask) => task.status === "queued" || task.status === "running";

function release(entry: Entry) {
    if (entry.listeners.size || entry.streams.size) return;
    if (!starting.has(entry.key) && entries.get(entry.key) === entry) entries.delete(entry.key);
}

function clear(entry: Entry) {
    for (const stream of entry.streams.values()) stream.abort();
    entry.streams.clear();
}
useAuthStore.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id) return;
    entries.forEach(clear);
    entries.clear();
    requested.clear();
    starting.clear();
});

function update(entry: Entry, patch: Partial<View>) {
    entry.view = { ...entry.view, ...patch };
    entry.listeners.forEach(notify => notify());
}

function merge(entry: Entry, tasks: DirectorTask[], submittedId?: string) {
    const all = new Map(entry.view.tasks.map(t => [t.id, t]));
    const errors = { ...entry.view.errors };
    for (const task of tasks) {
        const start = entry.submitted?.get(task.id);
        if (start != null && !active(task)) {
            console.debug("director", task.id, task.status, performance.now() - start);
            entry.submitted?.delete(task.id);
        }
        const previous = all.get(task.id);
        if ((previous?.version ?? 0) > task.version) continue;
        if (task.status === "completed" && task.result?.preview_id && (previous ? active(previous) : task.id === submittedId)) {
            playJobSound("director");
        }
        all.set(task.id, task);
        delete errors[task.id];
    }
    update(entry, { tasks: [...all.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)), errors });
}

function watch(entry: Entry, task: DirectorTask) {
    if (!active(task) || entry.streams.has(task.id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    entry.streams.set(task.id, controller);
    const connect = async () => {
        if (signal.aborted) return;
        try {
            await api.watchAnalysis(task.id, value => {
                if (!signal.aborted) merge(entry, [value]);
            }, signal);
        } catch (error) {
            if (signal.aborted) return;
            const stop = error instanceof ApiError && [401, 403, 404].includes(error.status);
            update(entry, { errors: { ...entry.view.errors, [task.id]: stop ? error.message : "连接中断，正在恢复分析进度…" } });
            if (!stop) {
                window.setTimeout(connect, JOB_POLL_MS);
                return;
            }
        }
        if (entry.streams.get(task.id) === controller) entry.streams.delete(task.id);
        release(entry);
    };
    void connect();
}

async function load(entry: Entry, project: string, node: string) {
    try {
        const rows = await api.listAnalyses(project, node);
        if (entries.get(entry.key) !== entry) return;
        merge(entry, rows);
        const errors = { ...entry.view.errors };
        delete errors.history;
        update(entry, { loading: false, errors });
        entry.view.tasks.forEach(task => watch(entry, task));
    } catch (error) {
        update(entry, { loading: false, errors: { ...entry.view.errors, history: errorMessage(error) } });
    }
}

function entryFor(key: string) {
    let entry = entries.get(key);
    if (!entry) {
        entry = { key, listeners: new Set(), streams: new Map(), view: empty };
        entries.set(key, entry);
    }
    return entry;
}

function baseline(data: Partial<GeneratorData>) {
    const d = data.director;
    return JSON.stringify([data.jobId, data.submittedPreviewId, d?.context, d?.brief, d?.preview?.preview_id, d?.edits, d?.messages.length]);
}

export function matches(ctx: CanvasNodeContext, task: DirectorTask) {
    const node = ctx.getNode(task.node_id);
    const data = read<GeneratorData>(node);
    return !!node && data.analysisId === task.id && !data.pendingKey && task.source.context === directorContext(generationInput(ctx, task.node_id))
        && task.source.baseline === baseline(data);
}

export function useAnalysis(ctx: CanvasNodeContext, node: string) {
    const project = ctx.getSnapshot().projectId;
    const key = project + "/" + node;
    const subscribe = useCallback((listener: () => void) => {
        if (!node) return () => {};
        const entry = entryFor(key);
        entry.listeners.add(listener);
        if (entry.listeners.size === 1) void load(entry, project, node);
        return () => {
            entry.listeners.delete(listener);
            release(entry);
        };
    }, [key, project, node]);
    const snapshot = useCallback(() => entries.get(key)?.view ?? empty, [key]);
    const view = useSyncExternalStore(subscribe, snapshot);
    const data = read<GeneratorData>(node ? ctx.getNode(node) : null);
    const selected = view.tasks.find(t => t.id === data.analysisId);
    const task = selected && (matches(ctx, selected) || (selected.result?.preview_id &&
        selected.result.preview_id === data.director?.preview?.preview_id &&
        data.director?.context === directorContext(generationInput(ctx, node)))) ? selected : undefined;
    return {
        ...view, task, creating: starting.has(key), running: !!task && active(task),
        reload: () => load(entryFor(key), project, node),
        async resume(item: DirectorTask) {
            enableJobSound();
            const entry = entryFor(key);
            const resumed = await api.resumeAnalysis(item.id, item.version);
            if (entries.get(key) !== entry) return;
            merge(entry, [resumed]);
            watch(entry, resumed);
        },
    };
}

// 画布会卸载视野外的节点。先记录本次打开意图，节点进入视野后只消费一次。
export const consumeReview = (id: string) => requested.delete(id);

export function revealReview(ctx: CanvasNodeContext, nodeId: string) {
    const rect = typeof document !== "undefined" && document.querySelector("[data-canvas-container]")?.getBoundingClientRect();
    const node = ctx.getNode(nodeId);
    if (!rect || !node) return;
    const canvas = ctx.plugin.canvas();
    const { x, y, k } = canvas.getSnapshot().viewport;
    const cx = (node.position.x + node.width / 2) * k;
    const cy = (node.position.y + node.height / 2) * k;
    if (cx + x < 0 || cx + x > rect.width || cy + y < 0 || cy + y > rect.height) {
        canvas.setViewport({ x: rect.width / 2 - cx, y: rect.height / 2 - cy, k });
    }
}

export async function openReview(ctx: CanvasNodeContext, nodeId: string, analysisId?: string) {
    const openReview = crypto.randomUUID();
    requested.add(openReview);
    try {
        await saveNode<GeneratorData>(ctx, nodeId, { openReview, ...(analysisId && { analysisId }) });
        revealReview(ctx, nodeId);
    } catch (error) {
        requested.delete(openReview);
        throw error;
    }
}

export function startAnalysis(ctx: CanvasNodeContext, nodeId: string, brief: string, open: boolean) {
    const input = generationInput(ctx, nodeId);
    if (input.assetIssue) throw new Error(input.assetIssue);
    const target = requestedLanguage(brief);
    if (target && target !== input.language) {
        throw new Error("创作要求中的字幕或口播语言与所选语言不一致，请先核对创作设置。");
    }
    enableJobSound();
    const key = input.project_id + "/" + nodeId;
    const prior = starting.get(key);
    if (prior) return prior;
    const entry = entryFor(key);
    const data = read<GeneratorData>(ctx.getNode(nodeId));
    const nodes = ctx.getNodes();
    const upstream = (id: string, type: string) => nodes.find(n => n.type === type &&
        ctx.getConnections().some(c => c.toNodeId === id && c.fromNodeId === n.id));
    const generator = upstream(nodeId, TYPES.generator) ?? ctx.getNode(nodeId);
    const settings = read<GeneratorData>(generator);
    const images = read<ProductImagesData>(upstream(generator?.id ?? nodeId, TYPES.productImages)).images;
    const source = {
        context: directorContext(input), baseline: baseline(data), brief, generator_brief: settings.brief ?? "",
        purposes: images?.filter(i => i.assetId).map(i => i.purpose ?? "") ?? [],
    };
    const request = withImageNotes({ ...input, brief });
    const id = entry.pending && JSON.stringify(entry.pending.source) === JSON.stringify(source)
        ? entry.pending.id : crypto.randomUUID();
    const started = performance.now();
    const body = { id, request, node_id: nodeId, source };
    entry.pending = body;
    const action = (async () => {
        const canvas = ctx.plugin.canvas();
        if (open) await openReview(ctx, nodeId, id);
        else await saveNode<GeneratorData>(ctx, nodeId, { analysisId: id });
        await canvas.flush();
        canvas.signal.throwIfAborted();
        const latest = generationInput(ctx, nodeId);
        if (directorContext(latest) !== source.context) {
            throw new Error(latest.assetIssue || "保存期间素材或设置已变化，请重新设计。");
        }
        const task = await api.startAnalysis(body);
        entry.pending = undefined;
        if (entries.get(key) !== entry) return;
        if (task.id !== id && read<GeneratorData>(ctx.getNode(nodeId)).analysisId === id) {
            await saveNode<GeneratorData>(ctx, nodeId, { analysisId: task.id });
        }
        (entry.submitted ??= new Map()).set(task.id, started);
        merge(entry, [task], id);
        watch(entry, task);
    })().catch(async error => {
        if (error instanceof ApiError && (error.status < 500 || error.code === "DIRECTOR_COST_MISSING")) {
            entry.pending = undefined;
            if (entries.get(key) === entry && read<GeneratorData>(ctx.getNode(nodeId)).analysisId === id) {
                await saveNode<GeneratorData>(ctx, nodeId, { analysisId: data.analysisId });
            }
        }
        update(entry, { errors: { ...entry.view.errors, [id]: errorMessage(error) } });
        void load(entry, input.project_id, nodeId);
        throw error;
    }).finally(() => {
        if (starting.get(key) === action) starting.delete(key);
        release(entry);
        if (entry.listeners.size) update(entry, {});
    });
    starting.set(key, action);
    update(entry, {});
    return action;
}
