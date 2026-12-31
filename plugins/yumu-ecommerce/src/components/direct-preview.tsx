import { Download, Play, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { ModelTask } from "@infinite-canvas/shared/model-http";
import { directVideoBlob, waitDirectVideo } from "@infinite-canvas/yumu-client";
import { errorMessage, type VideoRun } from "../lib/node-data";
import { Spinner } from "./asset-picker";

export function DirectPreview({ run }: { run: VideoRun }) {
    const { projectId, nodeId, taskId } = run;
    const [refresh, setRefresh] = useState(0);
    const [task, setTask] = useState<ModelTask>();
    const [error, setError] = useState("");
    const [playing, setPlaying] = useState(false);
    const [url, setUrl] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        setError("");
        setTask(undefined);
        void waitDirectVideo({ projectId, nodeId, taskId }, controller.signal).then(value => {
            if (!controller.signal.aborted) setTask(value);
        }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
        return () => controller.abort();
    }, [projectId, nodeId, taskId, refresh]);
    useEffect(() => {
        if (task?.status !== "completed" || !playing) return;
        let active = true;
        let src = "";
        void directVideoBlob(task).then(blob => {
            if (active) setUrl(src = URL.createObjectURL(blob));
        }).catch(e => { if (active) setError(errorMessage(e)); });
        return () => {
            active = false;
            if (src) URL.revokeObjectURL(src);
        };
    }, [task, playing]);

    const complete = task?.status === "completed";
    return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center" role="status">
        {error ? <p className="text-destructive">{error}</p> : !task ? <><Spinner />视频生成中，可稍后返回查看</> :
            !complete ? <p>{task.message || (task.status === "paused" ? "任务待核对，请勿重复提交。" : "生成未完成。")}</p> :
            !playing ? <Button variant="ghost" onClick={() => setPlaying(true)}><Play />查看成片</Button> :
            !url ? <><Spinner />正在读取成片…</> : <>
                <video autoPlay playsInline controls src={url} className="min-h-0 w-full flex-1 rounded-xl object-contain" />
                <Button asChild variant="ghost"><a href={url} download={`悦目视频-${taskId}.mp4`}><Download />下载成片</a></Button>
            </>}
        {(error || task?.status === "paused") && <Button variant="ghost" onClick={() => setRefresh(n => n + 1)}><RefreshCw />重新查询</Button>}
    </div>;
}
