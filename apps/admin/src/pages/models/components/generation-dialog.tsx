import { useCallback, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { VIDEO_RESOLUTIONS, type ChannelSettings, type GenerationSettings } from "@infinite-canvas/yumu-client";
import { Field, ListState, useAdminAction, useAdminList } from "../../../components/admin-ui";

type Props = { names: Record<string, string>; mode: "limits" | "channels"; api: GenerationSettings; onClose: () => void };

export function GenerationDialog({ mode, api, onClose, names }: Props) {
    const channels = Object.keys(names);
    const { busy, run } = useAdminAction();
    const load = useCallback(async () => mode === "limits" ? api.limits() : api.channels(), [api, mode]);
    const { data, failed, reload } = useAdminList(load);
    const [enabled, setEnabled] = useState<Partial<Record<string, boolean>>>({});
    const title = mode === "limits" ? "接单限制" : "余额与重做费用";
    const limits = data && "site_concurrency" in data ? data : undefined;
    const settings = data && "balances" in data ? data : undefined;
    const retry = enabled.retry ?? !!settings?.wan_retry;
    const save = (form: FormData) => {
        const number = (key: string) => Number(form.get(key));
        if (limits) return api.saveLimits({
            site_concurrency: number("site"), user_concurrency: number("user"),
            daily_budget_fen: form.get("budget") === "" ? null : number("budget"),
            director_daily_chats: number("directorChats"),
            director_daily_analyses: number("directorAnalyses"),
            director_chat_concurrency: number("chatConcurrency"),
            director_analysis_concurrency: number("analysisConcurrency"),
            director_daily_budget_fen: number("directorBudget"),
            paused_resolutions: VIDEO_RESOLUTIONS.filter(({ value }) => !form.has(value)).map(({ value }) => value),
        });
        const balances: ChannelSettings["balances"] = {};
        for (const key of channels) {
            if (form.has(key)) balances[key] = { balance_fen: number(key), alert_fen: number(key + "-alert") };
        }
        return api.saveChannels({
            balances,
            wan_retry: retry ? {
                max_job_fen: number("max"),
                unit_price_fen: Object.fromEntries(VIDEO_RESOLUTIONS.map(({ value }) => [value, number(value)])),
            } : null,
        });
    };
    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
            <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{mode === "limits"
                        ? "清晰度与预算影响新报价和新订单。并发设置用于调度排队任务。"
                        : "余额由人工录入，达到或低于告警线时仅在概览提醒。关闭后保存会清除对应配置。"}</DialogDescription>
                </DialogHeader>
                <ListState data={data} failed={failed} onRetry={reload}>
                    <form className="grid grid-cols-1 gap-5" onSubmit={(event) => {
                        event.preventDefault();
                        const form = new FormData(event.currentTarget);
                        void run(() => save(form), title + "已保存", onClose);
                    }}>
                        {limits && <>
                            <div className="grid grid-cols-2 gap-3">
                                <Field label="全站并发" htmlFor="site">
                                    <Input id="site" name="site" type="number" min="1" required defaultValue={limits.site_concurrency} />
                                </Field>
                                <Field label="每账号并发" htmlFor="user">
                                    <Input id="user" name="user" type="number" min="1" required defaultValue={limits.user_concurrency} />
                                </Field>
                            </div>
                            <Field label="每日模型预算（分）" htmlFor="budget" hint="按北京时间当日已核对的模型成本判断。留空不限，填 0 暂停接单。">
                                <Input id="budget" name="budget" type="number" min="0" placeholder="不限" defaultValue={limits.daily_budget_fen ?? ""} />
                            </Field>
                            <Field label="开放清晰度" hint="全部关闭会暂停所有清晰度的接单。">
                                <div className="flex flex-wrap gap-4">
                                    {VIDEO_RESOLUTIONS.map(({ value, label }) => (
                                        <label key={value} className="flex items-center gap-2 text-sm">
                                            <Switch name={value} defaultChecked={!limits.paused_resolutions.includes(value)} />{label}
                                        </label>
                                    ))}
                                </div>
                            </Field>
                            <fieldset className="grid gap-3 border-t pt-4">
                                <legend className="pr-3 text-sm font-medium">免费导演</legend>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="每账号每日对话次数" htmlFor="directorChats">
                                        <Input id="directorChats" name="directorChats" type="number" min="0" required defaultValue={limits.director_daily_chats} />
                                    </Field>
                                    <Field label="每账号每日分析次数" htmlFor="directorAnalyses">
                                        <Input id="directorAnalyses" name="directorAnalyses" type="number" min="0" required defaultValue={limits.director_daily_analyses} />
                                    </Field>
                                    <Field label="每账号同时对话数" htmlFor="chatConcurrency">
                                        <Input id="chatConcurrency" name="chatConcurrency" type="number" min="1" required defaultValue={limits.director_chat_concurrency} />
                                    </Field>
                                    <Field label="每账号分析数（含排队）" htmlFor="analysisConcurrency">
                                        <Input id="analysisConcurrency" name="analysisConcurrency" type="number" min="1" required defaultValue={limits.director_analysis_concurrency} />
                                    </Field>
                                </div>
                                <Field label="全站导演每日采购预算（分）" htmlFor="directorBudget" hint="北京时间零点重置。主动重做计一次分析。每次调用按采购价预占，缺价或余额不足时暂停调用，不扣用户钱包。">
                                    <Input id="directorBudget" name="directorBudget" type="number" min="0" required defaultValue={limits.director_daily_budget_fen} />
                                </Field>
                            </fieldset>
                        </>}
                        {settings && <>
                            {channels.map((key) => {
                                const balance = settings.balances[key];
                                const active = enabled[key] ?? !!balance;
                                return (
                                    <section key={key} className="grid gap-3">
                                        <label className="flex items-center justify-between text-sm font-medium">
                                            {names[key]} 余额告警
                                            <Switch checked={active} onCheckedChange={(value) => setEnabled({ ...enabled, [key]: value })} />
                                        </label>
                                        {active && <div className="grid grid-cols-2 gap-3">
                                            <Field label="当前余额（分）" htmlFor={key}>
                                                <Input id={key} name={key} type="number" required defaultValue={balance?.balance_fen} />
                                            </Field>
                                            <Field label="告警线（分）" htmlFor={key + "-alert"}>
                                                <Input id={key + "-alert"} name={key + "-alert"} type="number" min="0" required defaultValue={balance?.alert_fen} />
                                            </Field>
                                        </div>}
                                    </section>
                                );
                            })}
                            <section className="grid gap-3 border-t pt-4">
                                <label className="flex items-center justify-between text-sm font-medium">
                                    视频生成重做费用控制
                                    <Switch checked={retry} onCheckedChange={(value) => setEnabled({ ...enabled, retry: value })} />
                                </label>
                                {retry && <>
                                    <Field label="每个任务的重做预算（分）" htmlFor="max" hint="按各段重做秒数累计，预计超出时终止任务并全额解冻。仅影响新订单。">
                                        <Input id="max" name="max" type="number" min="0" required defaultValue={settings.wan_retry?.max_job_fen} />
                                    </Field>
                                    <Field label="采购单价（分/秒）">
                                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                            {VIDEO_RESOLUTIONS.map(({ value, label }) => (
                                                <Field key={value} label={label} htmlFor={value}>
                                                    <Input id={value} name={value} type="number" min="1" required defaultValue={settings.wan_retry?.unit_price_fen[value]} />
                                                </Field>
                                            ))}
                                        </div>
                                    </Field>
                                </>}
                            </section>
                        </>}
                        <DialogFooter>
                            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
                            <Button type="submit" disabled={busy}>保存设置</Button>
                        </DialogFooter>
                    </form>
                </ListState>
            </DialogContent>
        </Dialog>
    );
}
