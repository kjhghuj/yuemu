import { Cloud, Download, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { ApiError, api, getToken, useAuthStore, type VideoExport, type VideoOutput } from "@infinite-canvas/yumu-client";
import { downloadOutput, saveBlob } from "../lib/outputs";

type Phase =
    | { kind: "select" }
    | { kind: "checking" }
    | { kind: "browser"; stage: string; fraction: number }
    | { kind: "server"; taskId: string; status: "queued" | "running" }
    | { kind: "choice"; reason: string }
    | { kind: "failed"; message: string }
    | { kind: "done"; mode: "browser" | "server" };

// 与成片服务的 _output_canvas 一致，按短边缩放并取最近的偶数像素。
function exportSize(ratio: string, resolution: string) {
    const [x, y] = ratio.split(":").map(Number);
    const edge = parseInt(resolution, 10);
    const pixels = (side: number) => 2 * Math.round(edge * side / (2 * Math.min(x, y)));
    return { width: pixels(x), height: pixels(y) };
}

const savedKey = (owner: string, outputId: string) => `yumu-export:${owner}:${outputId}`;

function savedTask(owner: string, outputId: string) {
    try {
        return localStorage.getItem(savedKey(owner, outputId));
    } catch {
        return null;
    }
}

function setSavedTask(owner: string, outputId: string, taskId: string | null) {
    try {
        if (taskId) localStorage.setItem(savedKey(owner, outputId), taskId);
        else localStorage.removeItem(savedKey(owner, outputId));
    } catch {
        // 浏览器禁用本地存储时只影响关闭后找回服务器任务，不影响本次处理。
    }
}

function abortError() {
    return new DOMException("已取消", "AbortError");
}

function wait(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, ms);
        const stop = () => {
            window.clearTimeout(timer);
            reject(abortError());
        };
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
    });
}

async function saveDownload(url: string, filename: string, signal: AbortSignal) {
    try {
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error("DOWNLOAD_FAILED");
        saveBlob(await response.blob(), filename);
    } catch (error) {
        if (signal.aborted) throw error;
        window.open(url, "_blank", "noopener");
    }
}

export function DedupDialog({ output, onClose }: { output: VideoOutput; onClose: () => void }) {
    const token = getToken();
    const owner = useAuthStore((state) => state.user?.id) ?? "";
    const session = useRef({ token, owner });
    const abortRef = useRef<AbortController | null>(null);
    const [phase, setPhase] = useState<Phase>({ kind: "select" });
    const [resolution, setResolution] = useState(output.resolution);
    const [mode, setMode] = useState<"auto" | "server">("auto");
    const [attempt, setAttempt] = useState(0);
    const [busy, setBusy] = useState(false);
    const variantId = `${output.output_id}:${resolution}`;
    const targetResolution = resolution === output.resolution ? undefined : resolution;
    const filename = `悦目电商视频-${output.output_id}-去重-${resolution}.mp4`;

    useEffect(() => useAuthStore.subscribe((state, previous) => {
        if (state.user?.id === previous.user?.id) return;
        abortRef.current?.abort();
        onClose();
    }), [onClose]);

    useEffect(() => {
        if (!attempt) return;
        const controller = new AbortController();
        abortRef.current = controller;
        let active = true;
        let serverTouched = false;
        const { token: expectedToken, owner: expectedOwner } = session.current;
        const stillValid = () => active && !controller.signal.aborted && getToken() === expectedToken
            && (useAuthStore.getState().user?.id ?? "") === expectedOwner;
        const runServer = async (initial: VideoExport) => {
            if ((initial.resolution ?? output.resolution) !== resolution) {
                setSavedTask(expectedOwner, variantId, null);
                setPhase({ kind: "failed", message: "服务器返回的分辨率与所选规格不符，请更新服务后重试。" });
                return;
            }
            let current = initial;
            setPhase(current.status === "ready" ? { kind: "checking" } : { kind: "server", taskId: current.task_id, status: current.status === "queued" ? "queued" : "running" });
            while (current.status === "queued" || current.status === "running") {
                await wait(1500, controller.signal);
                if (!stillValid()) return;
                current = await api.getOutputVariant(current.task_id);
                if (!stillValid()) return;
                if (current.status === "queued" || current.status === "running") {
                    setPhase({ kind: "server", taskId: current.task_id, status: current.status });
                }
            }
            if (current.status === "failed") {
                setSavedTask(expectedOwner, variantId, null);
                if (stillValid()) setPhase({ kind: "failed", message: current.error || "服务器处理失败，请重试或下载原视频。" });
                return;
            }
            const url = current.download_url ?? await api.outputExportDownloadUrl(current.task_id);
            if (!stillValid()) return;
            await saveDownload(url, filename, controller.signal);
            if (stillValid()) setPhase({ kind: "done", mode: "server" });
        };
        const run = async () => {
            try {
                setPhase({ kind: "checking" });
                if (mode === "auto") {
                    const saved = savedTask(expectedOwner, variantId);
                    if (saved) {
                        serverTouched = true;
                        try {
                            const task = await api.getOutputVariant(saved);
                            if (!stillValid()) return;
                            if (task.status === "queued" || task.status === "running" || task.status === "ready") {
                                await runServer(task);
                                return;
                            }
                            setSavedTask(expectedOwner, variantId, null);
                        } catch (error) {
                            if (error instanceof ApiError && error.status === 404) setSavedTask(expectedOwner, variantId, null);
                            else throw error;
                        }
                    }
                } else {
                    serverTouched = true;
                    const task = await api.startOutputVariant(output.output_id, targetResolution);
                    if (!stillValid()) return;
                    setSavedTask(expectedOwner, variantId, task.task_id);
                    await runServer(task);
                    return;
                }

                setPhase({ kind: "browser", stage: "读取原片", fraction: 0.02 });
                const url = await api.outputDownloadUrl(output.output_id);
                if (!stillValid()) return;
                const response = await fetch(url, { signal: controller.signal });
                if (!response.ok) throw new Error("原片读取失败");
                const blob = await response.blob();
                if (!stillValid()) return;
                const { deduplicateInBrowser } = await import("../lib/dedup-browser");
                const size = targetResolution ? exportSize(output.ratio, targetResolution) : undefined;
                const result = await deduplicateInBrowser(blob, size, controller.signal, (progress) => {
                    if (stillValid()) setPhase({ kind: "browser", ...progress });
                });
                if (!stillValid()) return;
                saveBlob(result, filename);
                setPhase({ kind: "done", mode: "browser" });
            } catch (error) {
                if (!active || controller.signal.aborted) return;
                if (!stillValid()) return;
                if (serverTouched) {
                    const message = error instanceof ApiError ? error.message : "服务器处理暂时不可用，请稍后重试。";
                    setPhase({ kind: "failed", message });
                    return;
                }
                const reason = error instanceof Error && error.name === "DedupUnsupportedError"
                    ? error.message
                    : "当前设备处理失败，可能资源不足或编码器不可用";
                setPhase({ kind: "choice", reason });
            }
        };
        void run();
        return () => {
            active = false;
            controller.abort();
        };
    }, [attempt, filename, mode, output.output_id, output.ratio, output.resolution, resolution, targetResolution, variantId]);

    const chooseServer = () => {
        setMode("server");
        setAttempt((value) => value + 1);
    };
    const startDownload = () => {
        setMode("auto");
        setAttempt((value) => value + 1);
    };
    const downloadOriginal = async () => {
        setBusy(true);
        try {
            await downloadOutput(output);
            onClose();
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
                <DialogTitle>去重下载{phase.kind !== "select" && " · " + resolution.toUpperCase()}</DialogTitle>
                <DialogDescription>原片 {output.resolution.toUpperCase()} · {output.ratio}，优先在当前设备处理，原片保持不变。</DialogDescription>
                <div className="mt-1 flex flex-col gap-4">
                    {phase.kind === "select" ? (
                        <>
                            <fieldset>
                                <legend className="mb-2 text-sm font-medium">输出分辨率</legend>
                                <div className="grid grid-cols-3 gap-2">
                                    {["480p", "720p", "1080p"].map(value => {
                                        const { width, height } = exportSize(output.ratio, value);
                                        return <label key={value} className="cursor-pointer rounded-lg border py-3 text-center has-checked:border-foreground has-checked:bg-accent has-focus-visible:ring-2 has-focus-visible:ring-ring">
                                            <input type="radio" className="sr-only" name="resolution" value={value} checked={resolution === value} onChange={() => setResolution(value)} />
                                            <span className="block text-sm font-semibold">{value.toUpperCase()}</span>
                                            <span className="text-xs tabular-nums text-muted-foreground">{width}×{height}</span>
                                        </label>;
                                    })}
                                </div>
                            </fieldset>
                            {parseInt(resolution, 10) > parseInt(output.resolution, 10) && <p className="text-xs text-muted-foreground">放大画面不会增加原片细节。</p>}
                            <div className="flex justify-end gap-2">
                                <Button type="button" variant="ghost" onClick={onClose}>取消</Button>
                                <Button type="button" onClick={startDownload}><Download />开始去重下载</Button>
                            </div>
                        </>
                    ) : phase.kind === "checking" ? (
                        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" />正在准备去重处理…</p>
                    ) : phase.kind === "browser" ? (
                        <div className="flex flex-col gap-2">
                            <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />{phase.stage}…</p>
                            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${Math.round(phase.fraction * 100)}%` }} />
                            </div>
                            <p className="text-xs text-muted-foreground">本地处理不会自动转交服务器。取消或关闭窗口将停止本次处理，不触发下载。</p>
                        </div>
                    ) : phase.kind === "server" ? (
                        <div className="flex flex-col gap-2">
                            <p role="status" className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin" />{phase.status === "queued" ? "服务器排队中…" : "服务器正在生成去重副本…"}</p>
                            <p className="text-xs text-muted-foreground">关闭窗口后服务器仍会继续处理，稍后选择相同分辨率下载即可继续查看。</p>
                        </div>
                    ) : phase.kind === "choice" ? (
                        <div className="flex flex-col gap-3">
                            <p role="alert" className="rounded-lg border border-border bg-muted/50 p-3 text-sm">当前设备无法完成本地去重：{phase.reason}。你可以交由服务器排队处理，或直接下载原片。</p>
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" onClick={chooseServer}><Cloud />服务器排队处理</Button>
                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void downloadOriginal()}><Download />下载原片</Button>
                                <Button type="button" size="sm" variant="ghost" onClick={onClose}>关闭</Button>
                            </div>
                        </div>
                    ) : phase.kind === "failed" ? (
                        <div className="flex flex-col gap-3">
                            <p role="alert" className="rounded-lg border border-border bg-muted/50 p-3 text-sm">{phase.message}</p>
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" onClick={chooseServer}><Cloud />重试服务器处理</Button>
                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void downloadOriginal()}><Download />下载原片</Button>
                                <Button type="button" size="sm" variant="ghost" onClick={onClose}>关闭</Button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-3">
                            <p role="status" className="rounded-lg border border-border bg-muted/50 p-3 text-sm">去重视频已生成并开始下载。</p>
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" onClick={onClose}>关闭</Button>
                                <Button type="button" size="sm" variant="ghost" onClick={startDownload}>再次下载</Button>
                            </div>
                        </div>
                    )}
                    {(phase.kind === "done" || phase.kind === "choice" || phase.kind === "failed") && (
                        <Button type="button" size="sm" variant="ghost" className="self-start" disabled={busy} onClick={() => {
                            setAttempt(0);
                            setPhase({ kind: "select" });
                        }}>重新选择分辨率</Button>
                    )}
                    {(phase.kind === "checking" || phase.kind === "browser") ? (
                        <div><Button type="button" size="sm" variant="outline" onClick={onClose}>取消并关闭</Button></div>
                    ) : phase.kind === "server" ? (
                        <div><Button type="button" size="sm" variant="outline" onClick={onClose}>关闭（服务器任务继续）</Button></div>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    );
}
