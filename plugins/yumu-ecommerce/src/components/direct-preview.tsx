import { Download, Play, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { ModelTask } from "@infinite-canvas/shared/model-http";
import { retrySoundtrack, waitDirectVideo } from "@infinite-canvas/yumu-client";
import { downloadOutput, useOutputUrl } from "../lib/outputs";
import { errorMessage, type VideoRun } from "../lib/node-data";
import { Spinner } from "./asset-picker";

export function DirectPreview({ run }: { run: VideoRun }) {
    const { projectId, nodeId, taskId } = run;
    const [refresh, setRefresh] = useState(0);
    const [task, setTask] = useState<ModelTask>();
    const [error, setError] = useState("");
    const [playing, setPlaying] = useState(false);
    const [downloading, setDownloading] = useState(false);
    const complete = task?.status === "completed" && !task.message;
    const url = useOutputUrl(complete && playing ? run : null, refresh);
    useEffect(() => {
        const controller = new AbortController();
        setError("");
        setTask(undefined);
        void waitDirectVideo({ projectId, nodeId, taskId }, controller.signal).then(value => {
            if (!controller.signal.aborted) setTask(value);
        }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
        return () => controller.abort();
    }, [projectId, nodeId, taskId, refresh]);
    return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center" role="status">
        {error ? <p className="text-destructive">{error}</p> : !task ? <><Spinner />视频生成中，可稍后返回查看</> :
            !complete ? <p>{task.message || (task.status === "paused" ? "任务待核对，请勿重复提交。" : "生成未完成。")}</p> :
            !playing ? <Button variant="ghost" onClick={() => setPlaying(true)}><Play />查看成片</Button> :
            url === null ? <p>成片暂时无法读取，请重新查询。</p> :
            !url ? <><Spinner />正在读取成片…</> : <>
                <video autoPlay playsInline controls src={url} className="min-h-0 w-full flex-1 rounded-xl object-contain" onError={() => setError("播放地址已失效，请重新查询。")} />
                <Button disabled={downloading} variant="ghost" onClick={async () => {
                    setDownloading(true);
                    try { await downloadOutput(run); } catch (e) { setError(errorMessage(e)); } finally { setDownloading(false); }
                }}><Download />下载成片</Button>
            </>}
        {task?.status === "paused" && task.stage === "soundtrack" && <Button variant="ghost" onClick={async () => {
            try {
                await retrySoundtrack(taskId);
                setRefresh(n => n + 1);
                window.dispatchEvent(new Event("yumu:jobs-changed"));
            } catch (e) { setError(errorMessage(e)); }
        }}>仅重试原声合成</Button>}
        {(error || url === null || task?.status === "paused") && <Button variant="ghost" onClick={() => setRefresh(n => n + 1)}><RefreshCw />重新查询</Button>}
    </div>;
}
