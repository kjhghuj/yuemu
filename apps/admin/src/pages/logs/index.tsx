import { ExpandableRow } from "../../components/expandable-row";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@infinite-canvas/plugin-sdk/ui/table";
import { admin, formatTime } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminList } from "../../components/admin-ui";

export default function LogsPage() {
    const { data, failed, reload } = useAdminList(admin.listLogs);
    return (
        <AdminPage title="操作日志" description="管理员在后台执行的操作记录。">
            <Panel>
                <ListState data={data} failed={failed} onRetry={reload}>
                    <Table className="@max-[60rem]/admin:block">
                        <TableHeader className="@max-[60rem]/admin:hidden">
                            <TableRow>
                                <TableHead className="whitespace-nowrap">时间</TableHead>
                                <TableHead className="whitespace-nowrap">管理员</TableHead>
                                <TableHead className="whitespace-nowrap">操作</TableHead>
                                <TableHead>对象</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody className="@max-[60rem]/admin:block">
                            {data?.map((log) => (
                                <ExpandableRow key={log.id}>
                                    <TableCell data-label="时间" className="whitespace-nowrap text-muted-foreground">{formatTime(log.created_at)}</TableCell>
                                    <TableCell data-label="管理员" data-detail="" className="whitespace-nowrap">{log.admin_email}</TableCell>
                                    <TableCell data-label="操作" className="whitespace-nowrap">{log.action}</TableCell>
                                    <TableCell data-label="对象" data-detail="" className="min-w-40 max-w-96 font-mono text-xs whitespace-normal text-muted-foreground [overflow-wrap:anywhere]">{log.target || "—"}</TableCell>
                                </ExpandableRow>
                            ))}
                        </TableBody>
                    </Table>
                </ListState>
            </Panel>
        </AdminPage>
    );
}
