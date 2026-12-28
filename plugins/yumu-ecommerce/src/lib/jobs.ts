// 任务只轮询一次。提交后跟踪到终态，切换画布或节点离开视野不影响提醒。
import { useCallback, useSyncExternalStore } from "react";
import { ApiError, api, JOB_ACTIVE, JOB_POLL_MS, useAuthStore, useSiteStore, useWalletStore, type VideoJob } from "@infinite-canvas/yumu-client";
import { errorMessage } from "./node-data";

type State = { job?: VideoJob; error?: string };
type Entry = { current: State; listeners: Set<() => void>; timer?: number; watching: boolean };

const entries = new Map<string, Entry>();
const EMPTY: State = {};

let chime: AudioContext | undefined;

// 在用户点击提交时解锁音频，浏览器禁用声音时仍保留画布提示。
export function enableJobSound() {
    try {
        chime ??= new AudioContext();
        if (chime.state === "suspended") void chime.resume().catch(() => undefined);
    } catch {
        // 浏览器可能不支持 Web Audio。
    }
}

const tones = {
    completed: [659, 880],
    failed: [440, 294],
    director: [1047],
};

export function playJobSound(event: keyof typeof tones) {
    if (chime?.state !== "running") return;
    const start = chime.currentTime;
    for (const [index, frequency] of tones[event].entries()) {
        const offset = index * 0.16;
        const tone = chime.createOscillator();
        const gain = chime.createGain();
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start + offset);
        gain.gain.linearRampToValueAtTime(0.12, start + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.5);
        tone.connect(gain).connect(chime.destination);
        tone.start(start + offset);
        tone.stop(start + offset + 0.5);
    }
}

useAuthStore.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id) return;
    for (const entry of entries.values()) window.clearTimeout(entry.timer);
    entries.clear();
});

function publish(entry: Entry, patch: Partial<State>) {
    entry.current = { ...entry.current, ...patch };
    for (const listener of entry.listeners) listener();
}

export function notifyFinishedJobs(jobs: Pick<VideoJob, "status" | "message">[]) {
    if (!jobs.length) return;
    void useWalletStore.getState().refresh();
    void useSiteStore.getState().refresh();
    const failed = jobs.find(job => job.status === "failed");
    if (failed) {
        window.dispatchEvent(new CustomEvent("yumu:video-failed", { detail: failed.message }));
        playJobSound("failed");
    } else if (jobs.some(job => job.status === "completed")) {
        window.dispatchEvent(new Event("yumu:video-ready"));
        playJobSound("completed");
    }
}

async function poll(id: string, entry: Entry) {
    try {
        const job = await api.getJob(id);
        if (entries.get(id) !== entry) return;
        publish(entry, { job, error: undefined });
        if (!JOB_ACTIVE.includes(job.status)) {
            window.dispatchEvent(new Event("yumu:jobs-changed"));
            if (entry.watching) {
                entry.watching = false;
                notifyFinishedJobs([job]);
            }
            if (!entry.listeners.size) entries.delete(id);
            return;
        }
        entry.watching = true;
    } catch (error) {
        if (entries.get(id) !== entry) return;
        publish(entry, { error: errorMessage(error) });
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
            entry.watching = false;
            if (!entry.listeners.size) entries.delete(id);
            return;
        }
    }
    entry.timer = window.setTimeout(() => void poll(id, entry), JOB_POLL_MS);
}

function getEntry(id: string, job?: VideoJob) {
    let entry = entries.get(id);
    if (!entry) {
        entry = { current: job ? { job } : EMPTY, listeners: new Set(), watching: !!job };
        entries.set(id, entry);
        void poll(id, entry);
    }
    return entry;
}

export const isWatchedJob = (id: string) => !!entries.get(id)?.watching;

export function watchJob(job: VideoJob) {
    if (JOB_ACTIVE.includes(job.status)) getEntry(job.job_id, job);
    else if (job.status === "failed") notifyFinishedJobs([job]);
    window.dispatchEvent(new Event("yumu:jobs-changed"));
}

export function useJob(jobId?: string | null): State {
    const subscribe = useCallback((listener: () => void) => {
        if (!jobId) return () => {};
        const owned = getEntry(jobId);
        owned.listeners.add(listener);
        return () => {
            owned.listeners.delete(listener);
            if (!owned.listeners.size && !owned.watching && entries.get(jobId) === owned) {
                window.clearTimeout(owned.timer);
                entries.delete(jobId);
            }
        };
    }, [jobId]);
    const getSnapshot = useCallback(() => (jobId ? (entries.get(jobId)?.current ?? EMPTY) : EMPTY), [jobId]);
    return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);
}
