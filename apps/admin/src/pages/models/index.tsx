import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { admin, relayRequest, type Relay } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminList } from "../../components/admin-ui";
import { GenerationDialog } from "./components/generation-dialog";

async function loadCatalog() {
    const channels = admin.generation ? await relayRequest<Relay[]>("/admin/relays") : [];
    const prices = await admin.listPrices();
    return { channels, prices };
}

export default function ModelsPage() {
    const { data, failed, reload } = useAdminList(loadCatalog);
    const [settings, setSettings] = useState<"limits" | "channels">();
    return (
        <AdminPage title="模型管理" description="核对渠道与模型关联，配置接单限制和成本控制。"
            actions={admin.generation && <>
                <Button variant="outline" onClick={() => setSettings("limits")}>接单限制</Button>
                <Button variant="outline" onClick={() => setSettings("channels")}>余额与重做费用</Button>
            </>}>
            {settings && admin.generation && <GenerationDialog mode={settings} api={admin.generation} onClose={() => setSettings(undefined)} />}
            <ListState data={data} failed={failed} onRetry={reload}>
                {data?.channels.map((channel) => (
                    <Panel key={channel.id} className="space-y-3 p-5">
                        <div className="flex flex-wrap items-center gap-3">
                            <h2 className="font-medium">{channel.name}</h2>
                            <span className="text-sm text-muted-foreground">{!channel.configured ? "未配置密钥" : !channel.enabled ? "渠道停用" : channel.models.length ? "已启用" : "尚未添加模型"}</span>
                            <Link className="ml-auto text-sm underline" to={"/relays?channel=" + channel.id}>管理渠道模型</Link>
                        </div>
                        {channel.models.map((m) => (
                            <div key={m.model} className="flex flex-wrap gap-3 border-t border-border pt-3 text-sm">
                                <span className="break-all">{m.name} · {m.public_id || "待关联"} · {m.model}</span>
                                <span className="text-muted-foreground">{m.capability === "other" ? "待分类" : !data.prices.some(p => p.model_id === m.public_id) ? "未定价" : m.published ? "已发布" : "未发布"}</span>
                                <Link className="ml-auto underline" to={"/prices?model=" + encodeURIComponent(m.public_id)}>设置售价</Link>
                            </div>
                        ))}
                    </Panel>
                ))}
            </ListState>
        </AdminPage>
    );
}
