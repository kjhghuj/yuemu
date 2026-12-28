import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, LoaderCircle, LogOut } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Label } from "@infinite-canvas/plugin-sdk/ui/label";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { JOB_ACTIVE, JOB_STAGES, ApiError, useAuthStore, type AdminVideoJob } from "@infinite-canvas/yumu-client";

/** 客户创作界面的地址：后台固定部署在前台的 /admin/ 下。 */
export const frontUrl = import.meta.env.BASE_URL.replace(/admin\/$/, "");

export function AdminLogoutButton() {
    const [busy, setBusy] = useState(false);
    async function logout() {
        setBusy(true);
        try {
            await useAuthStore.getState().logout();
            toast.success("已退出管理后台", { position: "bottom-center" });
        } catch {
            if (useAuthStore.getState().user) toast.error("退出失败，请重试。");
            else toast.warning("已在本机退出，未能确认服务器会话是否已注销。", { position: "bottom-center" });
        } finally {
            setBusy(false);
        }
    }
    return (
        <Button variant="ghost" size="sm" className="hover:text-destructive has-[>svg]:px-1" disabled={busy} onClick={logout} title="退出登录">
            {busy ? <LoaderCircle className="animate-spin" /> : <LogOut />}
            <span>退出<span className="max-[359px]:sr-only">登录</span></span>
        </Button>
    );
}

/** 管理列表的读取状态：读取条件变化后不再展示旧数据，刷新失败时保留上一次的结果。load 的引用需要保持稳定，条件变化时用 useCallback。 */
export function useAdminList<T>(load: () => Promise<T>) {
    const [state, setState] = useState<{ load: () => Promise<T>; data?: T; failed: boolean }>();
    const reload = useCallback(() => {
        setState((current) => ({ load, data: current?.load === load ? current.data : undefined, failed: false }));
        void load().then(
            (data) => setState((current) => (current?.load === load ? { load, data, failed: false } : current)),
            () => setState((current) => (current?.load === load ? { load, data: current.data, failed: true } : current)),
        );
    }, [load]);
    useEffect(() => reload(), [reload]);
    const current = state?.load === load ? state : undefined;
    return { data: current?.data, failed: current?.failed ?? false, reload };
}

/** 统一处理管理操作的忙碌状态与提示，失败时展示后端返回的说明。 */
export function useAdminAction() {
    const [busy, setBusy] = useState(false);
    const run = async (action: () => Promise<unknown>, done: string, after?: () => void) => {
        setBusy(true);
        try {
            await action();
            toast.success(done, workbenchMessageOptions.success);
            after?.();
        } catch (error) {
            toast.error(error instanceof ApiError ? error.message : "网络异常，请稍后重试。", workbenchMessageOptions.error);
        } finally {
            setBusy(false);
        }
    };
    return { busy, run };
}

export function AdminPage({ title, description, actions, children }: {
    title: string; description?: string; actions?: ReactNode; children?: ReactNode;
}) {
    return (
        <>
            <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                <div className="min-w-0 flex-1 basis-80">
                    <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                    {description && <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>}
                </div>
                {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
            </header>
            {children}
        </>
    );
}

export function Panel({ className, children }: { className?: string; children: ReactNode }) {
    return <section className={cn("min-w-0 rounded-xl border border-border bg-card", className)}>{children}</section>;
}

/** 表单字段：标签、控件与补充说明；一组按钮等没有单一控件时省略 htmlFor。 */
export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
    return (
        <div className="grid min-w-0 grid-cols-1 gap-2">
            {htmlFor ? <Label htmlFor={htmlFor}>{label}</Label> : <p className="text-sm font-medium">{label}</p>}
            {children}
            {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        </div>
    );
}

export function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
    return (
        <Panel className="p-4">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="mt-2 text-xl font-semibold tabular-nums tracking-tight [overflow-wrap:anywhere] 2xl:text-2xl">{value}</p>
            {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
        </Panel>
    );
}

/** 列表内容的加载、失败与空状态；刷新失败时保留上一次的结果并提示重试。 */
export function ListState({ data, failed, onRetry, children }: { data: unknown; failed: boolean; onRetry: () => void; children?: ReactNode }) {
    if (data === undefined) {
        return failed
            ? <StateBlock role="alert" icon={<CircleAlert className="size-5" />} text="数据暂时无法读取，请检查网络后重试。"><Button variant="outline" size="sm" onClick={onRetry}>重试</Button></StateBlock>
            : <StateBlock role="status" icon={<LoaderCircle className="size-5 animate-spin" />} text="正在加载…" />;
    }
    return (
        <>
            {failed ? (
                <p role="alert" className="flex flex-wrap items-center gap-2 px-5 py-3 text-sm text-destructive">
                    刷新失败，以下为上一次读取的结果。<Button variant="outline" size="xs" onClick={onRetry}>重试</Button>
                </p>
            ) : null}
            {Array.isArray(data) && !data.length ? <StateBlock text="暂无数据" /> : children}
        </>
    );
}

function StateBlock({ role, icon, text, children }: { role?: "alert" | "status"; icon?: ReactNode; text: string; children?: ReactNode }) {
    return (
        <div className="flex min-h-64 flex-col items-center justify-center gap-3 px-6 py-10 text-center text-sm text-muted-foreground">
            {icon}
            <p role={role}>{text}</p>
            {children}
        </div>
    );
}

const neutral = "bg-secondary text-secondary-foreground";
const JOB_STATUS: Record<AdminVideoJob["status"], { label: string; className: string }> = {
    review: { label: "待核查", className: neutral },
    queued: { label: "排队中", className: neutral },
    generating: { label: "生成中", className: "bg-info/10 text-info" },
    completed: { label: "已完成", className: "bg-success/10 text-success" },
    failed: { label: "失败", className: "bg-destructive/10 text-destructive" },
    closed: { label: "已关闭", className: neutral },
};

export function StatusBadge({ status }: { status: AdminVideoJob["status"] }) {
    const item = JOB_STATUS[status];
    return <span className={cn("inline-flex h-5 items-center rounded-4xl px-2 text-xs font-medium whitespace-nowrap", item.className)}>{item.label}</span>;
}

/** 任务的规格摘要：清晰度、时长与分段。 */
export function jobSpec(job: { resolution: string | null; duration_ms: number | null; total_segments?: number | null }) {
    const duration = job.duration_ms === null ? "" : `${Math.floor(job.duration_ms / 60_000)}:${String(Math.floor(job.duration_ms / 1000) % 60).padStart(2, "0")}`;
    return [job.resolution?.toUpperCase(), duration, job.total_segments ? `${job.total_segments} 段` : ""].filter(Boolean).join(" · ");
}

/** 任务的当前说明：步骤名称优先用中文，失败时直接展示失败原因。 */
export function jobMessage(job: AdminVideoJob) {
    if (job.status === "failed" || job.status === "closed" || job.status === "review") return job.message ?? "";
    return job.stage ? (JOB_STAGES[job.stage] ?? job.stage) : (job.message ?? "");
}

export { JOB_ACTIVE };
