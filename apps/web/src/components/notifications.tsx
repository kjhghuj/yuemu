import { Bell, Gift, X } from "lucide-react";
import { Popover } from "radix-ui";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useAuthStore, useSiteStore } from "@infinite-canvas/yumu-client";

const iconButton = "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-full outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-ring";

export function Notifications() {
    const signedIn = useAuthStore((state) => !!state.user);
    const { inbox, settings, markRead } = useSiteStore();
    if (!signedIn) return null;
    const announcement = settings?.announcement;
    const unread = inbox.videos + Number(!!announcement && announcement !== inbox.lastRead);
    return (
        <>
            <Link className={iconButton} to="/recharge#redeem-code" title="兑换余额" aria-label="兑换余额">
                <Gift className="size-4" />
            </Link>
            <Popover.Root>
                <Popover.Trigger className={iconButton} title="消息通知" aria-label={unread ? `消息通知，${unread} 条未读` : "消息通知"}>
                    <Bell className="size-4" />
                    {unread > 0 && <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-background">{unread}</span>}
                </Popover.Trigger>
                <Popover.Portal>
                    <Popover.Content aria-label="消息通知" align="end" sideOffset={8} collisionPadding={12}
                        className="z-50 max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg">
                        <div className="flex items-center gap-2">
                            <h2 className="mr-auto font-semibold">消息通知</h2>
                            {unread > 0 && <button className="cursor-pointer text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => void markRead().catch(() => toast.error("已读状态仅本次有效"))}>全部已读</button>}
                            <Popover.Close className={iconButton} aria-label="关闭"><X className="size-4" /></Popover.Close>
                        </div>
                        {inbox.videos > 0 && <Popover.Close asChild>
                            <Link to="/history" className="mt-2 block rounded-lg bg-accent p-3">{inbox.videos} 条视频已生成，查看历史作品</Link>
                        </Popover.Close>}
                        {announcement ? <section className="mt-2 border-t pt-3">
                            <h3 className="font-medium">系统公告</h3>
                            <p className="mt-1 whitespace-pre-wrap break-words leading-6 text-muted-foreground">{announcement}</p>
                        </section> : !inbox.videos && <p className="py-6 text-center text-muted-foreground">暂无消息</p>}
                    </Popover.Content>
                </Popover.Portal>
            </Popover.Root>
        </>
    );
}
