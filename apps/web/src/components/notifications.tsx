import { useState } from "react";
import { Bell, Gift, X } from "lucide-react";
import { Dialog, DropdownMenu } from "radix-ui";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useAuthStore, useSiteStore } from "@infinite-canvas/yumu-client";

const iconButton = "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-full outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-ring";

export function Notifications() {
    const user = useAuthStore(state => state.user);
    const { messages, failed, refresh, mark } = useSiteStore();
    const [tab, setTab] = useState("全部");
    const [detail, setDetail] = useState("");
    const [snapshot, setSnapshot] = useState<string[]>([]);
    if (!user) return null;
    const unread = messages.filter(row => !row.seen).length;
    const list = messages.filter(row => tab === "全部" || row.category === tab);
    const read = (keys: string[]) => void mark(keys, "seen").catch(() => toast.error("消息已失效或保存失败，请重试"));
    return <>
        <DropdownMenu.Root>
            <DropdownMenu.Trigger className={iconButton} title="兑换" aria-label="兑换"><Gift className="size-4" /></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content className="z-50 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg" sideOffset={8}>
                    <DropdownMenu.Item asChild><Link className="block rounded px-3 py-2 outline-none data-highlighted:bg-accent" to="/recharge#redeem-code">兑换充值码</Link></DropdownMenu.Item>
                    <DropdownMenu.Item asChild><Link className="block rounded px-3 py-2 outline-none data-highlighted:bg-accent" to="/membership#redeem-member">兑换会员码</Link></DropdownMenu.Item>
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <Dialog.Root key={user.id} onOpenChange={open => {
            setDetail("");
            setSnapshot([]);
            if (open) void refresh().then(() => {
                if (user.id === useAuthStore.getState().user?.id) setSnapshot(useSiteStore.getState().messages.map(m => m.key));
            });
        }}>
            <Dialog.Trigger className={iconButton} aria-label={`消息通知，${unread} 条未读`}>
                <Bell className="size-4" />
                {unread > 0 && <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-destructive px-1 text-[10px] text-background">{unread}</span>}
            </Dialog.Trigger>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-40 bg-foreground/10" />
                <Dialog.Content aria-describedby={undefined} className="fixed inset-x-0 bottom-0 z-50 max-h-[min(80dvh,calc(100dvh-4rem))] pb-[max(1rem,env(safe-area-inset-bottom))] wrap-anywhere overflow-auto rounded-t-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg sm:inset-auto sm:right-4 sm:top-16 sm:w-96 sm:rounded-xl">
                    <div className="flex items-center gap-3">
                        <Dialog.Title className="mr-auto font-semibold">消息中心</Dialog.Title>
                        <button disabled={!snapshot.length} onClick={() => read(list.filter(r => !r.seen && snapshot.includes(r.key)).map(r => r.key))}>全部已读</button>
                        <Dialog.Close className={iconButton} aria-label="关闭"><X className="size-4" /></Dialog.Close>
                    </div>
                    <div className="my-3 flex flex-wrap gap-2">{["全部","公告","作品","账户","会员"].map(name =>
                        <button key={name} className="rounded px-2 py-1 hover:bg-accent aria-pressed:bg-accent" aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>)}</div>
                    {failed ? <button onClick={() => void refresh().then(() => setSnapshot(useSiteStore.getState().messages.map(m => m.key)))}>读取失败，点击重试</button> : !list.length && <p className="py-8 text-center text-muted-foreground">暂无消息</p>}
                    {list.map(row => <section key={row.key} className="border-t py-3">
                        <button className="w-full text-left" aria-expanded={detail === row.key} onClick={() => {
                            setDetail(detail === row.key ? "" : row.key);
                            read([row.key]);
                        }}>
                            <strong>{!row.seen && "未读 · "}{row.title}</strong>
                            <small className="block text-muted-foreground">{row.category} · {new Date(row.created).toLocaleString()}</small>
                        </button>
                        {detail === row.key && <div className="mt-2 whitespace-pre-wrap break-words leading-6">{row.body}
                            {row.target && <Dialog.Close asChild><Link className="ml-2 underline" to={row.target}>查看</Link></Dialog.Close>}
                        </div>}
                    </section>)}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    </>;
}
