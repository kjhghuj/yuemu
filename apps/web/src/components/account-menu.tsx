import { Crown, Star, ChevronDown, Copy, Gem, Headset, LogOut, ReceiptText, ShieldCheck, User } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Link } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { development, useAuthStore, useSiteStore } from "@infinite-canvas/yumu-client";
import { useCopyText } from "@workbench/hooks/use-copy-text";
import { canvasThemes } from "@infinite-canvas/workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { useLogout } from "../hooks/use-logout";

/** 登录后的头像菜单；未登录时显示登录入口。画布顶栏里的菜单沿用画布配色。 */
export function AccountMenu({ variant = "bar" }: { variant?: "bar" | "canvas" }) {
    const user = useAuthStore((state) => state.user);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const logout = useLogout();
    const copy = useCopyText();
    const member = useSiteStore(state => state.member);
    const Badge = member?.badge === "皇冠" ? Crown : member?.badge === "星标" ? Star : Gem;
    const support = useSiteStore((state) => state.settings?.support_contact);
    if (!user) return <Button asChild variant="ghost" className="rounded-full px-4 hover:bg-current/10 hover:text-inherit"><Link to="/login">注册 / 登录</Link></Button>;
    const canvas = variant === "canvas";
    const itemClassName = cn(
        "flex cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-sm outline-none [&_svg]:size-4 [&_svg]:opacity-70",
        canvas ? "data-highlighted:bg-black/5 dark:data-highlighted:bg-white/10" : "data-highlighted:bg-accent",
    );
    return (
        <>
            {!canvas && <Link to="/membership" className="hidden max-w-40 items-center gap-1 px-2 text-xs xl:flex"><Badge className="size-3.5" style={{color:member?.color}} /><span className="truncate">{member ? member.name + " · 续费" : "开通会员"}</span></Link>}
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
                <button
                    type="button"
                    aria-label="账户菜单"
                    title={user.nickname || user.email}
                    data-canvas-shortcuts-ignore
                    className={cn(
                        "grid size-8 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-full text-sm font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                        canvas ? !user.avatar_url && "bg-primary text-primary-foreground" : "flex w-auto items-center gap-1 rounded-l-none px-2.5 hover:bg-current/10",
                    )}
                >
                    {user.avatar_url
                        ? <img src={user.avatar_url} alt="" className={canvas ? "size-full object-cover" : "size-5 rounded-full object-cover"} />
                        : canvas ? (user.nickname || user.email).slice(0, 1).toUpperCase() : <User className="size-4" />}
                    {!canvas && <ChevronDown className="size-3" />}
                </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="end"
                    sideOffset={8}
                    data-canvas-shortcuts-ignore
                    className={cn("workbench-dialog z-[1000] max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto rounded-xl border p-1 shadow-lg", !canvas && "border-border bg-popover text-popover-foreground")}
                    style={canvas ? { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text } : undefined}
                >
                    <div className="px-2.5 py-1.5">
                        <p className="truncate text-sm font-medium">{user.nickname || user.email}</p>
                        <p className="truncate text-xs opacity-60">{user.email}</p>
                    </div>
                    <DropdownMenu.Item asChild className={itemClassName}>
                        <Link to="/membership" target={canvas ? "_blank" : undefined} rel="noopener"><Badge style={{color:member?.color}} />{member ? member.name + " · 续费" : "开通会员"}</Link>
                    </DropdownMenu.Item>
                    {!canvas && <DropdownMenu.Item className={itemClassName} onSelect={() => void copy(user.id, "账号 ID 已复制")}>
                        <Copy /><span className="truncate" title={user.id}>ID {user.id}</span>
                    </DropdownMenu.Item>}
                    <DropdownMenu.Separator className="my-1 border-t border-current/15" />
                    <DropdownMenu.Item asChild className={itemClassName}>
                        <Link to="/account"><User />个人中心</Link>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item asChild className={itemClassName}>
                        <Link to="/billing"><ReceiptText />账单明细</Link>
                    </DropdownMenu.Item>
                    {user.is_admin ? (
                        <DropdownMenu.Item asChild className={itemClassName}>
                            <a href={`${import.meta.env.BASE_URL}admin/`}><ShieldCheck />管理后台</a>
                        </DropdownMenu.Item>
                    ) : null}
                    {!canvas && support && <DropdownMenu.Item className={itemClassName} onSelect={() => void copy(support, "客服联系方式已复制")}>
                        <Headset />复制客服联系方式
                    </DropdownMenu.Item>}
                    {!development && <DropdownMenu.Separator className="my-1 border-t border-current/15" />}
                    {!development && <DropdownMenu.Item className={cn(itemClassName, "text-destructive")} onSelect={() => void logout()}>
                        <LogOut />退出登录
                    </DropdownMenu.Item>}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
        </>
    );
}
