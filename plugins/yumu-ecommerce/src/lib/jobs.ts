// 任务状态只来自后端：同一任务同一时刻只有一个轮询，节点订阅后开始查询，到达终态或无人订阅时停止。
import { useCallback, useSyncExternalStore } from "react";
import { ApiError, api, JOB_ACTIVE, JOB_POLL_MS, type VideoJob } from "@infinite-canvas/yumu-client";
import { errorMessage } from "./node-data";

type State = { job?: VideoJob; error?: string };
type Entry = { current: State; listeners: Set<() => void>; timer?: number };

const entries = new Map<string, Entry>();
const EMPTY: State = {};

function publish(entry: Entry, patch: Partial<State>) {
    entry.current = { ...entry.current, ...patch };
    for (const listener of entry.listeners) listener();
}

async function poll(id: string, entry: Entry) {
    try {
        const job = await api.getJob(id);
        if (entries.get(id) !== entry) return;
        publish(entry, { job, error: undefined });
        if (JOB_ACTIVE.includes(job.status)) entry.timer = window.setTimeout(() => void poll(id, entry), JOB_POLL_MS);
    } catch (error) {
        if (entries.get(id) !== entry) return;
        publish(entry, { error: errorMessage(error) });
        // 任务不存在等明确失败不再查询，其余错误按原间隔继续。
        if (!(error instanceof ApiError && error.status === 404)) entry.timer = window.setTimeout(() => void poll(id, entry), JOB_POLL_MS);
    }
}

export function useJob(jobId?: string | null): State {
    // subscribe 必须在重渲染之间保持同一引用：否则每次渲染都会退订再订阅，轮询被清掉后立刻重来，页面随之卡死。
    const subscribe = useCallback((listener: () => void) => {
        if (!jobId) return () => {};
        let entry = entries.get(jobId);
        if (!entry) {
            entry = { current: EMPTY, listeners: new Set() };
            entries.set(jobId, entry);
            void poll(jobId, entry);
        }
        const owned = entry;
        owned.listeners.add(listener);
        return () => {
            owned.listeners.delete(listener);
            if (!owned.listeners.size) {
                window.clearTimeout(owned.timer);
                entries.delete(jobId);
            }
        };
    }, [jobId]);
    const getSnapshot = useCallback(() => (jobId ? (entries.get(jobId)?.current ?? EMPTY) : EMPTY), [jobId]);
    return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);
}
