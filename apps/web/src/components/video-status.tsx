import { LoaderCircle } from "lucide-react";
import { formatFen, JOB_ACTIVE, type VideoJob, type VideoRunSummary } from "@infinite-canvas/yumu-client";
import { useJob } from "canvas-plugin-yumu-ecommerce/lib/jobs";
import { batchJob } from "canvas-plugin-yumu-ecommerce/lib/video-history";

const labels = {
    queued: "排队中", generating: "生成中", failed: "生成失败", closed: "已关闭", review: "核账中", completed: "已完成",
    running: "生成中", paused: "核账中", cancelled: "已取消", interrupted: "已中断",
};

export function VideoStatus({ task, detail = false }: { task: VideoJob | VideoRunSummary; detail?: boolean }) {
    const { job, error } = useJob("job_id" in task && JOB_ACTIVE.includes(task.status) && !batchJob(task) ? task.job_id : null);
    const current = job ?? task;
    const checking = current.status === "review" || current.status === "paused";
    const frozen = "taskId" in current ? checking ? current.amount : null : current.frozen_fen;
    return <div className="flex flex-col items-center gap-2 px-2 text-center text-sm">
        {(current.status === "running" || current.status === "queued" || current.status === "generating") && <LoaderCircle className="size-5 animate-spin" />}
        <span>{labels[current.status]}{current.status === "generating" && " · " + current.progress + "%"}</span>
        {detail && <>
            <p>{error || current.message}</p>
            {checking && <p>渠道结果正在核查，请勿重复提交。</p>}
            {!!frozen && <p>冻结金额 {formatFen(frozen)}</p>}
        </>}
    </div>;
}
