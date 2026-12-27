import { ChevronRight, Headset, LogOut, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { development, useAuthStore, useSiteStore } from "@infinite-canvas/yumu-client";
import { PageHeader } from "../../components/page-header";
import { WalletStats } from "../../components/wallet-stats";
import { useLogout } from "../../hooks/use-logout";

export default function AccountPage() {
    const user = useAuthStore((state) => state.user);
    const support = useSiteStore((state) => state.settings?.support_contact);
    const logout = useLogout();
    const [busy, setBusy] = useState(false);
    const signOut = async () => {
        setBusy(true);
        await logout();
    };
    const row = "flex items-center gap-3 py-4 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

    return (
        <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
            <PageHeader title="个人中心" description="账号信息、余额与登录状态。" />
            <section className="flex flex-col gap-5 rounded-2xl border border-border bg-card p-4 sm:p-6 sm:flex-row sm:items-center">
                <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-full bg-primary text-2xl font-semibold text-primary-foreground">
                    {user?.avatar_url ? <img src={user.avatar_url} alt="" className="size-full object-cover" /> : (user?.nickname || user?.email || "").slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                        <span className="break-all">{user?.nickname || user?.email}</span>
                        {user?.is_admin ? <Badge variant="secondary">管理员</Badge> : null}
                    </p>
                    <p className="mt-1 break-all text-sm text-muted-foreground">{user?.email}</p>
                    <p className="mt-1 text-xs text-muted-foreground">使用邮箱验证码登录，无需设置密码。</p>
                </div>
            </section>

            <section className="mt-5 rounded-2xl border border-border bg-card p-4 sm:p-6">
                <h2 className="font-medium">账户余额</h2>
                <div className="mt-4">
                    <WalletStats />
                </div>
                <div className="mt-5 flex flex-wrap gap-2">
                    <Button asChild variant="outline" size="sm"><Link to="/recharge">充值中心</Link></Button>
                    <Button asChild variant="outline" size="sm"><Link to="/billing">消费明细</Link></Button>
                </div>
            </section>

            {user?.is_admin || support ? (
                <ul className="mt-5 rounded-2xl border border-border bg-card px-4 sm:px-6">
                    {user?.is_admin ? (
                        <li>
                            <a href={`${import.meta.env.BASE_URL}admin/`} className={cn(row, "hover:text-brand-ink")}>
                                <ShieldCheck className="size-4 opacity-70" />
                                管理后台
                                <ChevronRight className="ml-auto size-4 opacity-50" />
                            </a>
                        </li>
                    ) : null}
                    {support ? (
                        <li className={row}>
                            <Headset className="size-4 opacity-70" />
                            客服：{support}
                        </li>
                    ) : null}
                </ul>
            ) : null}

            {!development && <section className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 sm:p-6">
                <div>
                    <h2 className="font-medium">退出登录</h2>
                    <p className="mt-1 text-sm text-muted-foreground">画布内容保存到云端后退出，下次需要重新验证邮箱。</p>
                </div>
                <Button variant="outline" className="hover:text-destructive" disabled={busy} onClick={() => void signOut()}>
                    <LogOut />
                    退出登录
                </Button>
            </section>}
        </div>
    );
}
