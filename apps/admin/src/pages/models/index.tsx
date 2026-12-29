import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { admin, development, relayRequest, VIDEO_RESOLUTIONS, type Relay } from "@infinite-canvas/yumu-client";
import { AdminPage, ListState, Panel, useAdminList } from "../../components/admin-ui";
import { GenerationDialog } from "./components/generation-dialog";

const categories = {
    text: "文本", image: "图片", video: "视频", audio: "音频", "3d": "3D",
    search: "搜索", upscale: "超分", asr: "语音识别", separation: "音频分离",
    extension: "扩展", other: "待分类",
};

async function loadCatalog() {
    const channels = admin.generation ? await relayRequest<Relay[]>("/admin/relays") : [];
    const prices = await admin.listPrices();
    return { channels, prices };
}

export default function ModelsPage() {
    const { data, failed, reload } = useAdminList(loadCatalog);
    const opener = useRef<HTMLButtonElement | null>(null);
    const [settings, setSettings] = useState<"limits" | "channels">();
    const [filter, setFilter] = useState<string>();
    const models = data?.channels.flatMap(channel => channel.models) ?? [];
    const tabs = Object.entries(categories).map(([id, label]) => ({
        id, label, count: models.filter(m => m.capability === id).length,
    })).filter(tab => tab.count);
    const active = filter ?? tabs[0]?.id ?? "all";
    return (
        <AdminPage title="模型管理" description="核对渠道与模型关联，配置接单限制和成本控制。"
            actions={data && admin.generation && <>
                <Button variant="outline" onClick={e => { opener.current = e.currentTarget; setSettings("limits"); }}>接单限制</Button>
                <Button variant="outline" onClick={e => { opener.current = e.currentTarget; setSettings("channels"); }}>余额与重做费用</Button>
            </>}>
            {settings && data && admin.generation && <GenerationDialog names={Object.fromEntries(data.channels.map(c => [c.id, c.name]))} mode={settings} api={admin.generation} onClose={() => { setSettings(undefined); requestAnimationFrame(() => opener.current?.focus()); }} />}
            <div className="grid grid-cols-1 gap-4 sm:gap-5">
                <ListState data={data} failed={failed} onRetry={reload}>
                    {development && <p className="text-sm text-muted-foreground">开发环境可试用未发布的已关联模型。免费导演不要求设置普通画布售价。</p>}
                    {models.length > 0 && (
                        <Tabs value={active} onValueChange={setFilter}>
                            <TabsList aria-label="模型分类" className="h-auto! max-w-full flex-wrap gap-1">
                                <TabsTrigger value="all">全部 {models.length}</TabsTrigger>
                                {tabs.map(({ id, label, count }) => (
                                    <TabsTrigger key={id} value={id}>{label} {count}</TabsTrigger>
                                ))}
                            </TabsList>
                        </Tabs>
                    )}
                    {data?.channels.map((channel) => {
                        const visible = active === "all" ? channel.models : channel.models.filter(m => m.capability === active);
                        if (active !== "all" && !visible.length) return null;
                        return (
                            <Panel key={channel.id} className="divide-y divide-border px-4 wrap-anywhere sm:px-5">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-4">
                                    <h2 className="font-medium">{channel.name}</h2>
                                    <span className="text-sm text-muted-foreground">{!channel.configured ? "未配置密钥" : !channel.enabled ? "渠道停用" : channel.models.length ? "已启用" : "尚未添加模型"}</span>
                                    <Link className="ml-auto text-sm underline" to={"/relays?channel=" + channel.id}>管理渠道模型</Link>
                                </div>
                                {visible.map((m) => (
                                    <div key={m.model} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
                                        {active === "all" && m.capability !== "other" && <span className="text-muted-foreground">{categories[m.capability]}</span>}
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
                        );
                    })}
                </ListState>
            </div>
        </AdminPage>
    );
}
