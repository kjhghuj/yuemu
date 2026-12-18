import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { admin, formatTime } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminList } from "../../components/admin-ui";

export default function LogsPage() {
    const { data, failed, reload } = useAdminList(admin.listLogs);
    return (
        <AdminPage title="操作日志" description="管理员在后台执行的操作记录。">
            <Panel>
                <ListState data={data} failed={failed} onRetry={reload}>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="whitespace-nowrap">时间</TableHead>
                                <TableHead className="whitespace-nowrap">管理员</TableHead>
                                <TableHead className="whitespace-nowrap">操作</TableHead>
                                <TableHead>对象</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {data?.map((log) => (
                                <TableRow key={log.id}>
                                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatTime(log.created_at)}</TableCell>
                                    <TableCell className="whitespace-nowrap">{log.admin_email}</TableCell>
                                    <TableCell className="whitespace-nowrap">{log.action}</TableCell>
                                    <TableCell className="min-w-40 max-w-96 font-mono text-xs whitespace-normal text-muted-foreground [overflow-wrap:anywhere]">{log.target || "—"}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
        </AdminPage>
    );
}
