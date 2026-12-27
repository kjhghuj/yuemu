import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { admin, development, relayRequest, VIDEO_RESOLUTIONS, type Relay } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminList } from "../../components/admin-ui";
import { GenerationDialog } from "./components/generation-dialog";

async function loadCatalog() {
    const channels = admin.generation ? await relayRequest<Relay[]>("/admin/relays") : [];
    const prices = await admin.listPrices();
    return { channels, prices };
}

export default function ModelsPage() {
    const { data, failed, reload } = useAdminList(loadCatalog);
    const opener = useRef<HTMLButtonElement | null>(null);
    const [settings, setSettings] = useState<"limits" | "channels">();
    return (
        <AdminPage title="模型管理" description="核对渠道与模型关联，配置接单限制和成本控制。"
            actions={data && admin.generation && <>
                <Button variant="outline" onClick={e => { opener.current = e.currentTarget; setSettings("limits"); }}>接单限制</Button>
                <Button variant="outline" onClick={e => { opener.current = e.currentTarget; setSettings("channels"); }}>余额与重做费用</Button>
            </>}>
            {settings && data && admin.generation && <GenerationDialog names={Object.fromEntries(data.channels.map(c => [c.id, c.name]))} mode={settings} api={admin.generation} onClose={() => { setSettings(undefined); requestAnimationFrame(() => opener.current?.focus()); }} />}
            <ListState data={data} failed={failed} onRetry={reload}>
                {development && <p className="text-sm text-muted-foreground">开发环境可试用未发布的已关联模型。免费导演不要求设置普通画布售价。</p>}
                {data?.channels.map((channel) => (
                    <Panel key={channel.id} className="space-y-3 p-3 wrap-anywhere sm:p-5">
                        <div className="flex flex-wrap items-center gap-3">
                            <h2 className="font-medium">{channel.name}</h2>
                            <span className="text-sm text-muted-foreground">{!channel.configured ? "未配置密钥" : !channel.enabled ? "渠道停用" : channel.models.length ? "已启用" : "尚未添加模型"}</span>
                            <Link className="ml-auto text-sm underline" to={"/relays?channel=" + channel.id}>管理渠道模型</Link>
                        </div>
                        {channel.models.map((m) => (
                            <div key={m.model} className="flex flex-wrap gap-3 border-t border-border pt-3 text-sm">
                                <span className="break-all">{m.name}{m.public_id && m.name !== m.public_id && " · 公共 ID " + m.public_id}{m.model !== m.name && " · 上游 " + m.model}</span>
                                <span className="text-muted-foreground">{m.capability === "other" ? "待分类" : !m.public_id ? "待关联" :
                                    !data.prices.some(p => p.model_id === m.public_id && p.unit_price_fen != null &&
                                        (m.unit === "second" || m.unit === "video_call"
                                            ? VIDEO_RESOLUTIONS.some(r => r.value === p.resolution && (!m.resolutions?.length || m.resolutions.includes(r.value)))
                                            : p.resolution === m.unit))
                                        ? "未定价" : m.published ? "已发布" : "未发布"}</span>
                                {m.public_id && <Link className="ml-auto underline" to={"/prices?model=" + encodeURIComponent(m.public_id)}>设置售价</Link>}
                            </div>
                        ))}
                    </Panel>
                ))}
            </ListState>
        </AdminPage>
    );
}
