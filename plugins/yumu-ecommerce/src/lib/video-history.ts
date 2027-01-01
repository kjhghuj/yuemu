import { useCallback, useEffect, useRef, useState } from "react";
import { api, JOB_ACTIVE, JOB_POLL_MS, mockMode, useAuthStore, type VideoJob, type VideoOutput, type VideoRunSummary } from "@infinite-canvas/yumu-client";
import { isWatchedJob, notifyFinishedJobs } from "./jobs";
import type { FinishedVideo } from "./outputs";

export type RecordItem = VideoOutput | VideoJob | VideoRunSummary;
export const recordId = (row: RecordItem) => "taskId" in row ? "run:" + row.taskId : "job:" + row.job_id;
export const isFinished = (row: RecordItem): row is FinishedVideo =>
    !("status" in row) || ("taskId" in row && row.status === "completed" && !!row.expires_at);

export function mergeRecords(jobs: VideoJob[], outputs: VideoOutput[], runs: VideoRunSummary[], project?: string) {
    const items = new Map<string, RecordItem>();
    for (const row of [...jobs, ...outputs, ...runs]) {
        if (!project || row.project_id === project) items.set(recordId(row), row);
    }
    return [...items.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export async function loadHistory(project?: string) {
    const [director, direct] = await Promise.allSettled([
        // 先读未完成订单，再读成片。同一订单若恰好完成，由成片覆盖任务。
        api.listOpenJobs(project).then(async jobs => ({ jobs, outputs: await api.listOutputs(project) })),
        api.listVideoRuns(project),
    ]);
    if (director.status === "rejected" && direct.status === "rejected") throw director.reason;
    return {
        rows: mergeRecords(
            director.status === "fulfilled" ? director.value.jobs : [],
            director.status === "fulfilled" ? director.value.outputs : [],
            direct.status === "fulfilled" ? direct.value : [], project,
        ),
        partial: director.status === "rejected" || direct.status === "rejected",
    };
}

// 已被结果节点跟踪的导演任务由 useJob 刷新，其余任务按来源批量核对。
export function batchJob(item: RecordItem) {
    if (!("status" in item)) return false;
    if ("taskId" in item) return item.status === "running" || item.status === "paused";
    return !mockMode && JOB_ACTIVE.includes(item.status) && !isWatchedJob(item.job_id);
}

export function useVideoHistory(project?: string) {
    const owner = useAuthStore(s => s.user?.id);
    const [snapshot, setSnapshot] = useState<{ owner?: string; project?: string; rows: RecordItem[] }>();
    const rows = snapshot && snapshot.owner === owner && snapshot.project === project ? snapshot.rows : undefined;
    const [failed, setFailed] = useState(false);
    const revision = useRef(0);
    const tracked = useRef(new Set<string>());
    const refresh = useCallback(async () => {
        const id = ++revision.current;
        try {
            const { rows: next, partial } = await loadHistory(project);
            if (revision.current !== id) return;
            if (partial && !next.length) {
                setFailed(true);
                return;
            }
            const finished: Pick<VideoJob, "status" | "message">[] = [];
            for (const row of next) {
                if (!tracked.current.has(recordId(row))) continue;
                if (isFinished(row)) finished.push({ status: "completed", message: null });
                else if (row.status === "failed") finished.push({ status: row.status, message: row.message });
            }
            tracked.current = new Set(next.filter(batchJob).map(recordId));
            notifyFinishedJobs(finished);
            setSnapshot({ owner, project, rows: next });
            setFailed(partial);
        } catch { if (revision.current === id) setFailed(true); }
    }, [owner, project]);
    useEffect(() => {
        tracked.current.clear();
        setSnapshot(undefined);
        setFailed(false);
        void refresh();
        window.addEventListener("yumu:jobs-changed", refresh);
        window.addEventListener("focus", refresh);
        return () => {
            revision.current++;
            window.removeEventListener("yumu:jobs-changed", refresh);
            window.removeEventListener("focus", refresh);
        };
    }, [refresh]);
    useEffect(() => {
        if (!rows) return;
        const pending = rows.filter(batchJob);
        if (!pending.length) return;
        let active = true;
        let timer: number;
        const poll = async () => {
            const id = revision.current;
            try {
                const [jobs, runs] = await Promise.all([
                    pending.some(row => "job_id" in row) ? api.listOpenJobs(project, true) : [],
                    pending.some(row => "taskId" in row) ? api.listVideoRuns(project, true) : [],
                ]);
                if (!active) return;
                if (revision.current === id) {
                    const current = new Map([...jobs, ...runs].map(row => [recordId(row), row]));
                    if (pending.some(row => !current.has(recordId(row)))) {
                        await refresh();
                    } else {
                        setSnapshot({ owner, project, rows: rows.map(row => current.get(recordId(row)) ?? row) });
                        return;
                    }
                }
            } catch { if (active && revision.current === id) setFailed(true); }
            if (active) timer = window.setTimeout(poll, JOB_POLL_MS);
        };
        timer = window.setTimeout(poll, JOB_POLL_MS);
        return () => { active = false; window.clearTimeout(timer); };
    }, [rows, owner, project, refresh]);
    return { rows, failed, refresh };
}
