import { ExpandableRow } from "../../components/expandable-row";
import { useState } from "react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { admin, formatFen, formatTime, useAuthStore, type AdminUser } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

const cell = "whitespace-nowrap";

export default function UsersPage() {
    const me = useAuthStore((state) => state.user);
    const { data, failed, reload } = useAdminList(admin.listUsers);
    const [target, setTarget] = useState<AdminUser | null>(null);
    const { busy, run } = useAdminAction();
    return (
        <AdminPage title="用户管理" description="查看用户余额与账号状态；停用后该用户无法登录和使用，余额保持不变。">
            <Panel>
                <ListState data={data} failed={failed} onRetry={reload}>
                    <Table className="@max-[60rem]/admin:block">
                        <TableHeader className="@max-[60rem]/admin:hidden">
                            <TableRow>
                                <TableHead className={cell}>用户</TableHead>
                                <TableHead className={cell}>可用余额</TableHead>
                                <TableHead className={cell}>冻结金额</TableHead>
                                <TableHead className={cell}>状态</TableHead>
                                <TableHead className={cell}>注册时间</TableHead>
                                <TableHead className={`${cell} text-right`}>操作</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody className="@max-[60rem]/admin:block">
                            {data?.map((user) => (
                                <ExpandableRow key={user.id}>
                                    <TableCell data-label="用户" className={cell}>
                                        <p className="@max-[60rem]/admin:wrap-anywhere @min-[60rem]/admin:max-w-64 @min-[60rem]/admin:truncate font-medium" title={user.nickname || user.email}>{user.nickname || user.email}</p>
                                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                            <span className="@max-[60rem]/admin:wrap-anywhere @min-[60rem]/admin:max-w-64 @min-[60rem]/admin:truncate" title={user.email}>{user.email}</span>
                                            {user.is_admin ? <Badge variant="secondary">管理员</Badge> : null}
                                            {user.membership && <Badge variant="secondary">{user.membership}</Badge>}
                                        </p>
                                        <p className="select-all text-xs text-muted-foreground">{user.id}</p>
                                    </TableCell>
                                    <TableCell data-label="可用余额" data-detail="" className={`${cell} tabular-nums`}>{formatFen(user.available_fen)}</TableCell>
                                    <TableCell data-label="冻结金额" data-detail="" className={`${cell} tabular-nums`}>{formatFen(user.frozen_fen)}</TableCell>
                                    <TableCell data-label="状态" className={cell}>
                                        <Badge variant={user.disabled ? "destructive" : "secondary"}>{user.disabled ? "已停用" : "正常"}</Badge>
                                    </TableCell>
                                    <TableCell data-label="注册时间" data-detail="" className={`${cell} text-muted-foreground`}>{formatTime(user.created_at)}</TableCell>
                                    <TableCell data-label="操作" data-detail="" className={`${cell} text-right`}>
                                        {user.id === me?.id ? (
                                            <span className="text-xs text-muted-foreground" title="不能停用当前登录的账号">当前账号</span>
                                        ) : user.is_admin ? (
                                            <span className="text-xs text-muted-foreground">受保护账号</span>
                                        ) : user.disabled ? (
                                            <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(() => admin.setUserDisabled(user.id, false), `已启用 ${user.email}`, reload)}>启用</Button>
                                        ) : (
                                            <Button variant="outline" size="sm" disabled={busy} onClick={() => setTarget(user)}>停用</Button>
                                        )}
                                    </TableCell>
                                </ExpandableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
            <AlertDialog open={target !== null} onOpenChange={(open) => { if (!open) setTarget(null); }}>
                <AlertDialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]">
                    <AlertDialogHeader>
                        <AlertDialogTitle>停用账号？</AlertDialogTitle>
                        <AlertDialogDescription>停用「{target?.email}」后，该用户无法登录和使用悦目助手，余额保持不变，可以随时恢复。</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={busy}
                            onClick={(event) => {
                                event.preventDefault();
                                if (!target) return;
                                const email = target.email;
                                void run(() => admin.setUserDisabled(target.id, true), `已停用 ${email}`, () => { setTarget(null); reload(); });
                            }}
                        >
                            确认停用
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </AdminPage>
    );
}
