import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { admin, formatFen, type AdminSiteSettings } from "@infinite-canvas/yumu-client";
import { AdminPage, Field, ListState, Panel, useAdminAction, useAdminList } from "../../components/admin-ui";

export default function SitePage() {
    const { data, failed, reload } = useAdminList(admin.getSite);
    const { busy, run } = useAdminAction();
    const [form, setForm] = useState<AdminSiteSettings | null>(null);
    useEffect(() => {
        if (data) setForm(structuredClone(data));
    }, [data]);
    const dirty = JSON.stringify(form) !== JSON.stringify(data);
    return (
        <AdminPage title="网站设置" description="前台展示的 Logo、公告、客服联系方式，以及各充值商品的购买链接。">
            <Button disabled={busy || !form || !dirty} onClick={() => form && void run(() => admin.saveSite(form), "网站设置已保存", reload)}>保存设置</Button>
            <Panel className="max-w-3xl">
                <ListState data={form} failed={failed} onRetry={reload}>
                    {form ? (
                        <div className="grid gap-6 px-5 py-5">
                            <Field label="Logo 地址" htmlFor="site-logo" hint="留空时前台显示品牌图标，建议使用正方形图片。">
                                <Input id="site-logo" type="url" placeholder="https://example.com/logo.png" value={form.logo_url ?? ""} onChange={(event) => setForm({ ...form, logo_url: event.target.value || null })} />
                            </Field>
                            <Field label="公告" htmlFor="site-announcement" hint="显示在前台顶部，留空时不显示。">
                                <Textarea id="site-announcement" rows={3} value={form.announcement ?? ""} onChange={(event) => setForm({ ...form, announcement: event.target.value || null })} />
                            </Field>
                            <Field label="客服联系方式" htmlFor="site-support">
                                <Input id="site-support" value={form.support_contact ?? ""} onChange={(event) => setForm({ ...form, support_contact: event.target.value || null })} />
                            </Field>
                            <Field label="充值商品购买链接" hint="用户在充值中心点击购买时打开的地址。">
                                <div className="grid gap-3">
                                    {form.products.map((product, index) => (
                                        <div key={product.id} className="grid gap-2 sm:grid-cols-[10rem_1fr] sm:items-center">
                                            <p className="text-sm">
                                                <span className="font-medium">{product.name}</span>
                                                <span className="ml-2 text-muted-foreground">{formatFen(product.price_fen)}</span>
                                            </p>
                                            <Input
                                                type="url"
                                                aria-label={`${product.name} 购买链接`}
                                                placeholder="https://"
                                                value={product.purchase_url}
                                                onChange={(event) => setForm({ ...form, products: form.products.map((item, at) => (at === index ? { ...item, purchase_url: event.target.value } : item)) })}
                                            />
                                        </div>
                                    ))}
                                </div>
                            </Field>
                        </div>
                    ) : null}
                </ListState>
            </Panel>
        </AdminPage>
    );
}
