import { LogOut, ShieldCheck, User } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Link } from "react-router-dom";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { development, useAuthStore } from "@infinite-canvas/yumu-client";
import { canvasThemes } from "@infinite-canvas/workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { useLogout } from "../hooks/use-logout";

/** 登录后的头像菜单；未登录时显示登录入口。画布顶栏里的菜单沿用画布配色。 */
export function AccountMenu({ variant = "bar" }: { variant?: "bar" | "canvas" }) {
    const user = useAuthStore((state) => state.user);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const logout = useLogout();
    if (!user) return <Button asChild variant="outline" size="sm"><Link to="/login">登录</Link></Button>;
    const canvas = variant === "canvas";
    const itemClassName = cn(
        "flex cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-sm outline-none [&_svg]:size-4 [&_svg]:opacity-70",
        canvas ? "data-highlighted:bg-black/5 dark:data-highlighted:bg-white/10" : "data-highlighted:bg-accent",
    );
    return (
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
                <button
                    type="button"
                    aria-label="账户菜单"
                    title={user.nickname || user.email}
                    data-canvas-shortcuts-ignore
                    className={cn(
                        "grid size-8 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-full text-sm font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                        !user.avatar_url && "bg-primary text-primary-foreground",
                    )}
                >
                    {user.avatar_url
                        ? <img src={user.avatar_url} alt="" className="size-full object-cover" />
                        : (user.nickname || user.email).slice(0, 1).toUpperCase()}
                </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="end"
                    sideOffset={8}
                    data-canvas-shortcuts-ignore
                    className={cn("workbench-dialog z-[1000] min-w-48 rounded-md border p-1 shadow-lg", !canvas && "border-border bg-popover text-popover-foreground")}
                    style={canvas ? { background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text } : undefined}
                >
                    <div className="px-2.5 py-1.5">
                        <p className="truncate text-sm font-medium">{user.nickname || user.email}</p>
                        <p className="truncate text-xs opacity-60">{user.email}</p>
                    </div>
                    <DropdownMenu.Separator className="my-1 border-t border-current/15" />
                    <DropdownMenu.Item asChild className={itemClassName}>
                        <Link to="/account"><User />个人中心</Link>
                    </DropdownMenu.Item>
                    {user.is_admin ? (
                        <DropdownMenu.Item asChild className={itemClassName}>
                            <a href={`${import.meta.env.BASE_URL}admin/`}><ShieldCheck />管理后台</a>
                        </DropdownMenu.Item>
                    ) : null}
                    <DropdownMenu.Separator className="my-1 border-t border-current/15" />
                    {!development && <DropdownMenu.Item className={cn(itemClassName, "text-destructive")} onSelect={() => void logout()}>
                        <LogOut />退出登录
                    </DropdownMenu.Item>}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}
